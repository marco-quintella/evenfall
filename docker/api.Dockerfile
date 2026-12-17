FROM node:26.15.0-alpine3.25
ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

COPY tsconfig.json ./
COPY packages ./packages
COPY apps/api ./apps/api
COPY apps/web/public ./apps/web/public

EXPOSE 8080
CMD ["node", "apps/api/src/main.ts"]
