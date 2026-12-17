FROM node:24.24.0-trixie-slim
ENV NODE_ENV=production
WORKDIR /app

ARG GITLEAKS_VERSION=8.30.1
ARG TRIVY_VERSION=0.77.0
ARG SEMGREP_VERSION=1.189.0

RUN apt-get update \
 && apt-get install -y --no-install-recommends git python3 python3-pip ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*

RUN curl -fsSL "https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/gitleaks_${GITLEAKS_VERSION}_linux_x64.tar.gz" \
      | tar -xz -C /usr/local/bin gitleaks \
 && curl -fsSL "https://github.com/aquasecurity/trivy/releases/download/v${TRIVY_VERSION}/trivy_${TRIVY_VERSION}_Linux-64bit.tar.gz" \
      | tar -xz -C /usr/local/bin trivy \
 && pip install --no-cache-dir --break-system-packages semgrep==${SEMGREP_VERSION}

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

COPY tsconfig.json ./
COPY packages ./packages
COPY apps/worker ./apps/worker

ENV GITLEAKS_BIN=/usr/local/bin/gitleaks \
    TRIVY_BIN=/usr/local/bin/trivy \
    SEMGREP_BIN=/usr/local/bin/semgrep

CMD ["node", "apps/worker/src/main.ts"]
