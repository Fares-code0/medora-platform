# Operator tools: migrations and seeds. Build context: backend/
# Never serves requests, and holds no secret.
FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json prisma.config.ts ./
COPY src/config/database-tls.ts ./src/config/database-tls.ts
COPY prisma/schema ./prisma/schema
RUN npm ci
COPY . .
RUN npx prisma generate && chown -R node:node /app
USER node
