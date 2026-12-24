# Gayatri Enclave WhatsApp agent

Layout:
- `whatomate/`: Git submodule referencing https://github.com/shridarpatil/whatomate (GNU AGPL v3; runs the chat)
- `apps-script/Code.gs`: the only custom code; paste into the project Google Sheet's Apps Script
- `flows/`: `ge_main.json`, `ge_person.json`, `ge_stop.json`; replace `YOUR_SCRIPT_URL` and `YOUR_SECRET`
- `templates.md`: six WhatsApp templates, keyword rules, AI prompt, Nginx rule

Clone with `--recurse-submodules` to populate `whatomate/`, or run `git submodule update --init --recursive` after cloning.

Run order follows the design doc's nine steps:
1. Run Whatomate (`cd whatomate; cp config.example.toml docker/config.toml; cp docker/.env.example docker/.env; make docker-up`). It needs a public https address, and you must change the default admin password.
2. Connect the Meta test number and webhook.
3. Create the Sheet, paste `Code.gs`, set the 4 script properties (SECRET, WHATOMATE_URL, WHATOMATE_KEY, SLACK_URL), run `setup`, deploy as a web app.
4. Fill in Facts (approved only after client sign-off) and Slots.
5. Submit templates, then 6. load flows, 7. add keywords and the AI prompt, 8. add the `message.incoming` webhook, 9. add the Make HTTP module.

Still unproven on real accounts (see "Prove these before building further" in the design): template button to flow trigger, Whatomate following Google's redirect, the Claude model name, and STOP mid-flow.
