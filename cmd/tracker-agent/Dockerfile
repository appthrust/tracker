# syntax=docker/dockerfile:1
FROM --platform=$BUILDPLATFORM docker.io/golang:1.27.3 AS builder
WORKDIR /src
ARG TARGETOS
ARG TARGETARCH
COPY go.mod ./
COPY cmd/internal/ergorun ./cmd/internal/ergorun
COPY cmd/tracker-agent ./cmd/tracker-agent
RUN --network=none CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} go build -trimpath -ldflags='-s -w' -o /tracker-agent ./cmd/tracker-agent

FROM scratch
COPY --from=builder /tracker-agent /tracker-agent
USER 1000:1000
ENTRYPOINT ["/tracker-agent"]
