FROM node:22-alpine AS web
WORKDIR /web
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM node:22-alpine AS api
RUN apk add --no-cache openssl
WORKDIR /app
COPY backend/package*.json ./
COPY backend/prisma ./prisma/
RUN npm ci
COPY backend/tsconfig.json ./
COPY backend/src ./src/
RUN npx --no-install prisma generate && npm run build && npm prune --omit=dev

FROM node:22-alpine
RUN apk add --no-cache openssl
WORKDIR /app
ENV NODE_ENV=production \
    WEB_DIST_DIR=/app/web \
    QUEUE_DRIVER=database
COPY --from=api /app/package*.json ./
COPY --from=api /app/node_modules ./node_modules/
COPY --from=api /app/dist ./dist/
COPY --from=api /app/prisma/schema.prisma ./prisma/schema.prisma
COPY backend/scripts/create-hosted-user.ts ./scripts/create-hosted-user.ts
COPY --from=web /web/dist ./web/
USER node
EXPOSE 4000
CMD ["node", "dist/index.js"]
