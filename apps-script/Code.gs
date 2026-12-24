// Gayatri Enclave WhatsApp agent: the only custom code in the prototype.
// Paste into Extensions > Apps Script of the project Sheet, then run setup() once.

const TZ = 'Asia/Kolkata';
const TABS = {
  Facts: ['home', 'price_line', 'possession_line', 'approved'],
  Slots: ['slot_id', 'date', 'time', 'status', 'phone_1', 'phone_2'],   // two buyers per slot
  Leads: ['phone', 'name', 'source', 'consent', 'created_at', 'stage', 'home', 'buyer_type',
          'budget', 'timeline', 'last_reply_at', 'followups_sent', 'opted_out', 'slot_id',
          'visit_at', 'day_reminder', 'hour_reminder', 'missed_sent'],
  Log: ['at', 'phone', 'what', 'detail']
};

const WEEKEND_DAYS = 10;   // offer Saturday and Sunday slots within this many days before any weekday

// ---------- one-time setup ----------
function setup() {
  const book = SpreadsheetApp.getActive();
  Object.keys(TABS).forEach(name => {
    const sh = book.getSheetByName(name) || book.insertSheet(name);
    sh.getRange('A:Z').setNumberFormat('@');            // keep phones and dates as text
    if (sh.getLastRow() === 0) sh.appendRow(TABS[name]);
  });
  if (sheet_('Facts').getLastRow() === 1)
    ['1 BHK', '2 BHK', '3 BHK'].forEach(h => sheet_('Facts').appendRow([h, '', '', 'no']));
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('tick').timeBased().everyMinutes(30).create();
  ScriptApp.newTrigger('dailyCheck').timeBased().atHour(9).everyDays(1).create();
}

// ---------- every request arrives here ----------
function doPost(e) {
  let out;
  try {
    const b = JSON.parse(e.postData.contents);
    const key = b.key || (e.parameter && e.parameter.key);
    if (!prop_('SECRET') || key !== prop_('SECRET')) out = { ok: 'no', error: 'wrong key' };
    else if (b.event === 'message.incoming') out = incoming_(b.data || {});
    else if (b.action === 'new_lead') out = newLead_(b);
    else if (b.action === 'price') out = price_(b);
    else if (b.action === 'slots') out = slots_();
    else if (b.action === 'book') out = book_(b);
    else if (b.action === 'save') out = save_(b);
    else if (b.action === 'stop') out = stop_(b);
    else out = { ok: 'no', error: 'unknown action' };
  } catch (err) {
    out = { ok: 'no', error: String(err) };
    log_('', 'error', String(err));
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

// ---------- actions ----------
function newLead_(b) {
  const phone = phone_(b.phone);
  if (!phone) return { ok: 'no', error: 'bad phone' };
  if (b.consent !== 'yes') { log_(phone, 'skipped', 'no WhatsApp consent'); return { ok: 'no', error: 'no consent' }; }
  const isNew = locked_(() => {
    if (find_('Leads', 'phone', phone)) return false;
    add_('Leads', { phone: phone, name: b.name || '', source: b.source || '', consent: 'yes',
                    created_at: stamp_(now_()), stage: 'new', followups_sent: '0' });
    return true;
  });
  if (!isNew) return { ok: 'yes', duplicate: 'yes' };
  if (!send_(phone, 'ge_first_reply', { '1': name_(b.name) }))
    slack_('First WhatsApp message failed. Please call this lead.', phone);
  return { ok: 'yes', duplicate: 'no' };
}

function price_(b) {
  const f = find_('Facts', 'home', home_(b.home));
  const ready = f && f.approved === 'yes' && f.price_line && f.possession_line;
  return ready ? { ready: 'yes', price_line: f.price_line, possession_line: f.possession_line }
               : { ready: 'no', price_line: '', possession_line: '' };
}

function slots_() {
  const now = now_().getTime(), from = now + 3 * 3600e3;   // nothing sooner than 3 hours away
  const free = rows_('Slots').filter(s => hasRoom_(s) && when_(s).getTime() > from)
                             .sort((a, b) => when_(a) - when_(b));
  const near = free.filter(s => weekend_(s) && when_(s).getTime() < now + WEEKEND_DAYS * 864e5);
  const first = near[0] || free[0];
  if (!first) return { has_slots: 'no' };
  const second = near.find(s => s.date !== first.date) ||   // one Saturday and one Sunday if possible
                 near.find(s => s !== first) || free.find(s => s !== first);
  if (!second) return { has_slots: 'no' };
  const two = [first, second].sort((a, b) => when_(a) - when_(b));
  return { has_slots: 'yes', slot1_id: two[0].slot_id, slot1: label_(two[0]),
           slot2_id: two[1].slot_id, slot2: label_(two[1]) };
}

function book_(b) {
  const phone = phone_(b.phone);
  const out = locked_(() => {                             // one booking at a time
    const s = find_('Slots', 'slot_id', b.slot_id);
    if (!s) return { booked: 'no' };
    const mine = s.phone_1 === phone || s.phone_2 === phone;
    if (!mine && !hasRoom_(s)) return { booked: 'no' };     // both places are taken
    const lead = find_('Leads', 'phone', phone) || add_('Leads', { phone: phone, created_at: stamp_(now_()) });
    if (lead.slot_id && lead.slot_id !== s.slot_id) {     // moving a visit frees the old slot
      const old = find_('Slots', 'slot_id', lead.slot_id);
      if (old) {
        const c = { [old.phone_1 === phone ? 'phone_1' : 'phone_2']: '' };
        if (old.status === 'full') c.status = 'open';
        set_('Slots', old, c);
      }
    }
    if (!mine) {
      set_('Slots', s, { [s.phone_1 ? 'phone_2' : 'phone_1']: phone });
      if (s.phone_1 && s.phone_2) set_('Slots', s, { status: 'full' });
    }
    set_('Leads', lead, { stage: 'visit_booked', home: home_(b.home), budget: b.budget || '',
      timeline: b.timeline || '', buyer_type: 'buyer', slot_id: s.slot_id, visit_at: s.date + ' ' + s.time,
      day_reminder: '', hour_reminder: '', missed_sent: '' });
    return { booked: 'yes', visit: label_(s) };
  });
  if (out.booked === 'yes') slack_('Site visit booked: ' + out.visit, phone);
  return out;
}

function save_(b) {
  const phone = phone_(b.phone);
  locked_(() => {
    const lead = find_('Leads', 'phone', phone) || add_('Leads', { phone: phone, created_at: stamp_(now_()) });
    const change = { stage: b.stage };
    ['buyer_type', 'budget', 'timeline'].forEach(k => { if (filled_(b[k])) change[k] = b[k]; });
    if (filled_(b.home)) change.home = home_(b.home);
    set_('Leads', lead, change);
  });
  if (b.stage === 'needs_person') slack_('A buyer needs a call back.', phone);
  if (b.stage === 'channel_partner') slack_('Channel partner enquiry.', phone);
  return { ok: 'yes' };
}

function stop_(b) {
  locked_(() => {
    const phone = phone_(b.phone);
    const lead = find_('Leads', 'phone', phone) || add_('Leads', { phone: phone, created_at: stamp_(now_()) });
    set_('Leads', lead, { opted_out: 'yes', stage: 'stopped' });
  });
  return { ok: 'yes' };
}

function incoming_(d) {
  const phone = phone_(d.contact_phone);
  const text = typeof d.content === 'string' ? d.content : JSON.stringify(d.content || '');
  locked_(() => {
    const lead = find_('Leads', 'phone', phone) ||
      add_('Leads', { phone: phone, name: d.contact_name || '', source: 'whatsapp',
                      created_at: stamp_(now_()), stage: 'new', followups_sent: '0' });
    set_('Leads', lead, { last_reply_at: stamp_(now_()) });
  });
  if (/^\W*(stop|unsubscribe|band karo)\b/i.test(text)) stop_({ phone: phone });
  return { ok: 'yes' };
}

// ---------- runs every 30 minutes ----------
function tick() {
  const now = now_(), hour = Number(Utilities.formatDate(now, TZ, 'H'));
  if (hour < 9 || hour >= 20) return;                     // quiet hours
  rows_('Leads').forEach(l => {
    if (l.opted_out === 'yes' || l.consent !== 'yes' && !l.last_reply_at) return;
    const go = (tpl, params, change) => { set_('Leads', l, change); send_(l.phone, tpl, params); };

    if (l.stage === 'visit_booked' && l.visit_at) {
      const at = date_(l.visit_at), left = (at - now) / 3600e3;
      const s = { date: l.visit_at.slice(0, 10), time: l.visit_at.slice(11) };
      const p = { '1': name_(l.name), '2': day_(s), '3': time_(s) };
      const tomorrow = Utilities.formatDate(new Date(now.getTime() + 864e5), TZ, 'yyyy-MM-dd');
      if (!l.hour_reminder && left > 0.5 && left <= 2.5) go('ge_visit_reminder', p, { hour_reminder: 'sent' });
      else if (!l.day_reminder && s.date === tomorrow) go('ge_visit_reminder', p, { day_reminder: 'sent' });
      return;
    }
    if (l.stage === 'missed') {                            // the site team sets this in the Sheet
      if (!l.missed_sent) go('ge_visit_missed', { '1': name_(l.name) }, { missed_sent: 'sent' });
      return;
    }
    if (l.stage !== 'new' || l.last_reply_at) return;      // any reply ends the follow-ups
    const days = (now - date_(l.created_at)) / 864e5, sent = Number(l.followups_sent || 0);
    const next = [[1, 'ge_day_1'], [3, 'ge_day_3'], [6, 'ge_day_6']][sent];
    if (next && days >= next[0]) go(next[1], { '1': name_(l.name) }, { followups_sent: String(sent + 1) });
  });
}

// ---------- runs every morning; no Slack message by 10 am means something is wrong ----------
function dailyCheck() {
  const now = now_().getTime(), bad = [];
  const room = rows_('Slots').filter(s => hasRoom_(s) && when_(s).getTime() > now);
  const near = room.filter(s => weekend_(s) && when_(s).getTime() < now + WEEKEND_DAYS * 864e5);
  if (near.length < 2) bad.push('Fewer than two weekend slots with room');
  if (room.length < 2) bad.push('Fewer than two slots in total: buyers cannot book');
  if (!rows_('Facts').some(f => f.approved === 'yes')) bad.push('No approved price or possession facts');
  const failed = rows_('Log').filter(l => (l.what === 'failed' || l.what === 'error') && now - date_(l.at).getTime() < 864e5);
  if (failed.length) bad.push(failed.length + ' failed sends or errors in 24 hours: see the Log tab');
  try {
    const r = UrlFetchApp.fetch(prop_('WHATOMATE_URL'), { muteHttpExceptions: true });
    if (r.getResponseCode() >= 400) bad.push('Whatomate returned ' + r.getResponseCode());
  } catch (err) { bad.push('Whatomate did not answer'); }
  post_(bad.length ? '*Daily check: action needed*\n- ' + bad.join('\n- ') : 'Daily check passed.');
  return bad;
}

// ---------- talking to Whatomate and Slack ----------
function send_(phone, template, params) {
  try {
    const r = UrlFetchApp.fetch(prop_('WHATOMATE_URL') + '/api/messages/template', {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { 'X-API-Key': prop_('WHATOMATE_KEY') },
      payload: JSON.stringify({ phone_number: phone, template_name: template, template_params: params })
    });
    const ok = r.getResponseCode() >= 200 && r.getResponseCode() < 300;
    log_(phone, ok ? 'sent' : 'failed', template + ' ' + r.getResponseCode());
    return ok;
  } catch (err) { log_(phone, 'failed', template + ' ' + err); return false; }
}

function slack_(title, phone) {
  const l = find_('Leads', 'phone', phone) || {};
  post_('*' + title + '*\n' + plain_(l.name || 'No name') + ' | +' + phone + '\nHome: ' + (l.home || '-') +
        ' | Budget: ' + plain_(l.budget || '-') + ' | Timeline: ' + plain_(l.timeline || '-'));
}

function post_(text) {
  try {
    if (prop_('SLACK_URL')) UrlFetchApp.fetch(prop_('SLACK_URL'), { method: 'post',
      contentType: 'application/json', muteHttpExceptions: true, payload: JSON.stringify({ text: text }) });
  } catch (err) { log_('', 'failed', 'slack ' + err); }
}

// ---------- small helpers ----------
function now_() { return new Date(); }
function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k) || ''; }
function sheet_(n) { return SpreadsheetApp.getActive().getSheetByName(n); }
function rows_(n) {
  const v = sheet_(n).getDataRange().getValues(), head = v[0];
  return v.slice(1).map((r, i) => head.reduce((o, h, c) => { o[h] = String(r[c]).trim(); return o; }, { _row: i + 2 }));
}
function find_(n, col, val) { return rows_(n).find(r => r[col] === String(val)); }
function add_(n, o) { sheet_(n).appendRow(TABS[n].map(h => clean_(o[h]))); return Object.assign({ _row: sheet_(n).getLastRow() }, o); }
function set_(n, row, o) {
  Object.keys(o).forEach(k => { sheet_(n).getRange(row._row, TABS[n].indexOf(k) + 1).setValue(clean_(o[k])); row[k] = clean_(o[k]); });
}
function locked_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { const r = fn(); SpreadsheetApp.flush(); return r; } finally { lock.releaseLock(); }
}
function log_(phone, what, detail) { sheet_('Log').appendRow([stamp_(now_()), phone, what, detail]); }
function phone_(p) {
  let d = String(p || '').replace(/\D/g, '').replace(/^0+/, '');
  if (d.length === 10) d = '91' + d;
  return d.length >= 11 && d.length <= 15 ? d : '';
}
function filled_(v) { return v && String(v).indexOf('{{') < 0; }
function home_(h) { const m = String(h || '').match(/[123]/); return m ? m[0] + ' BHK' : ''; }
function name_(n) { return String(n || '').trim().split(/\s+/)[0] || 'there'; }
function stamp_(d) { return Utilities.formatDate(d, TZ, 'yyyy-MM-dd HH:mm'); }
function date_(s) { return new Date(s.replace(' ', 'T') + ':00+05:30'); }
function when_(s) { return date_(s.date + ' ' + s.time); }
function day_(s) { return Utilities.formatDate(when_(s), TZ, 'EEE d MMM'); }
function time_(s) { return Utilities.formatDate(when_(s), TZ, 'h:mm a'); }
function clean_(v) { return String(v || '').replace(/^[\s=+\-@]+/, '').slice(0, 200); }  // no formulas from outside
function plain_(v) { return String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function hasRoom_(s) { return s.status === 'open' && !(s.phone_1 && s.phone_2); }
function weekend_(s) { return /Sat|Sun/.test(Utilities.formatDate(when_(s), TZ, 'EEE')); }
function label_(s) { return day_(s) + ', ' + time_(s); }
