FROM --platform=$BUILDPLATFORM golang:1.25-alpine AS build
ARG TARGETOS
ARG TARGETARCH
ARG VERSION=dev
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY server ./server
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH \
    go build -trimpath -ldflags="-s -w -X main.buildVersion=${VERSION}" -o /out/kubemanager-server ./server

FROM --platform=$BUILDPLATFORM alpine:3.22 AS tools
ARG TARGETARCH
ARG KUBECTL_VERSION=v1.36.7
ARG HELM_VERSION=v3.22.1
RUN apk add --no-cache ca-certificates curl tar
RUN set -eu; \
    case "$TARGETARCH" in amd64|arm64) ;; *) echo "unsupported architecture: $TARGETARCH" >&2; exit 1;; esac; \
    mkdir -p /out; \
    kubectl_url="https://dl.k8s.io/release/${KUBECTL_VERSION}/bin/linux/${TARGETARCH}/kubectl"; \
    curl -fsSL "$kubectl_url" -o /out/kubectl; \
    curl -fsSL "$kubectl_url.sha256" -o /tmp/kubectl.sha256; \
    printf '%s  /out/kubectl\n' "$(cat /tmp/kubectl.sha256)" | sha256sum -c -; \
    helm_archive="helm-${HELM_VERSION}-linux-${TARGETARCH}.tar.gz"; \
    curl -fsSL "https://get.helm.sh/${helm_archive}" -o "/tmp/${helm_archive}"; \
    curl -fsSL "https://get.helm.sh/${helm_archive}.sha256sum" -o "/tmp/${helm_archive}.sha256sum"; \
    printf '%s  %s\n' "$(cut -d ' ' -f 1 "/tmp/${helm_archive}.sha256sum")" "/tmp/${helm_archive}" | sha256sum -c -; \
    tar -xzf "/tmp/${helm_archive}" -C /tmp "linux-${TARGETARCH}/helm"; \
    mv "/tmp/linux-${TARGETARCH}/helm" /out/helm; \
    chmod 0755 /out/kubectl /out/helm

FROM alpine:3.22
LABEL org.opencontainers.image.source="https://github.com/carlo-zhang/kubemananger"
RUN apk add --no-cache ca-certificates openssh-client-default openssl bind-tools curl iputils busybox-extras jq yq-go \
    && addgroup -S -g 65532 kubemanager \
    && adduser -S -D -H -u 65532 -h /tmp -s /sbin/nologin -G kubemanager kubemanager
COPY --from=tools /out/kubectl /usr/local/bin/kubectl
COPY --from=tools /out/helm /usr/local/bin/helm
COPY --from=build /out/kubemanager-server /app/kubemanager-server
COPY dist /app/web
COPY LICENSE NOTICE /app/
WORKDIR /app
USER 65532:65532
ENV HOME=/tmp
EXPOSE 8080
ENTRYPOINT ["/app/kubemanager-server"]
