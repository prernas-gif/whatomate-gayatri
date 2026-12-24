# Self-contained build: clones the whatomate submodule directly since
# Railway's GitHub-based builds do not fetch git submodule contents.
# Pinned to the commit this repo's .gitmodules submodule pointed to.

FROM --platform=$BUILDPLATFORM alpine/git:latest AS source
WORKDIR /src
RUN git clone --depth 1 https://github.com/shridarpatil/whatomate.git . \
 && git fetch --depth 1 origin 428033e20c6924cfe4166baa914b99127a715a6e \
 && git checkout 428033e20c6924cfe4166baa914b99127a715a6e

# Frontend build stage
FROM --platform=$BUILDPLATFORM node:22-alpine AS frontend-builder
WORKDIR /app/frontend
COPY --from=source /src/frontend/package.json /src/frontend/package-lock.json ./
RUN npm ci
COPY --from=source /src/frontend/ .
RUN npm run build

# Go build stage
FROM --platform=$BUILDPLATFORM golang:1.26.0-alpine AS builder
ARG TARGETOS
ARG TARGETARCH
WORKDIR /app
RUN apk add --no-cache git ca-certificates
COPY --from=source /src/go.mod /src/go.sum ./
RUN go mod download
COPY --from=source /src/ .
COPY --from=frontend-builder /app/frontend/dist/ ./internal/frontend/dist/
RUN CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} go build -a -installsuffix cgo -o whatomate ./cmd/whatomate

# Piper TTS download stage
FROM --platform=$BUILDPLATFORM debian:bookworm-slim AS piper-dl
ARG TARGETARCH
RUN apt-get update && apt-get install -y --no-install-recommends wget ca-certificates && rm -rf /var/lib/apt/lists/*
RUN case "${TARGETARCH}" in \
      amd64) PIPER_ARCH=x86_64 ;; \
      arm64) PIPER_ARCH=aarch64 ;; \
      *) echo "unsupported TARGETARCH: ${TARGETARCH}" >&2; exit 1 ;; \
    esac \
    && wget -q "https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_linux_${PIPER_ARCH}.tar.gz" -O /tmp/piper.tar.gz \
    && tar xf /tmp/piper.tar.gz -C /tmp \
    && rm /tmp/piper.tar.gz
RUN mkdir -p /tmp/piper-models \
    && wget -q https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium/en_US-lessac-medium.onnx \
       -O /tmp/piper-models/en_US-lessac-medium.onnx \
    && wget -q https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium/en_US-lessac-medium.onnx.json \
       -O /tmp/piper-models/en_US-lessac-medium.onnx.json

# Final stage
FROM debian:bookworm-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates tzdata espeak-ng opus-tools ffmpeg \
    && rm -rf /var/lib/apt/lists/*
COPY --from=builder /app/whatomate .
COPY --from=source /src/config.example.toml ./config.toml
COPY --from=piper-dl /tmp/piper/piper /usr/local/bin/piper
COPY --from=piper-dl /tmp/piper/lib*.so* /usr/local/lib/
COPY --from=piper-dl /tmp/piper/espeak-ng-data /usr/share/espeak-ng-data
RUN ldconfig
COPY --from=piper-dl /tmp/piper-models /opt/piper/models
RUN mkdir -p /app/uploads /app/audio
EXPOSE 8080
ENTRYPOINT ["./whatomate"]
CMD ["server", "-config", "config.toml", "-migrate"]
