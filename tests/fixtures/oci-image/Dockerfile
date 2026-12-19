# Small, deterministic container image with a known vulnerable dependency.
# Trivy image scans the installed npm tree and must report lodash 4.17.15.
FROM node:24.24.0-alpine3.25
WORKDIR /app
RUN npm init -y >/dev/null && npm install --no-audit --no-fund --loglevel=error lodash@4.17.15
