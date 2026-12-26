# Multi-stage build (RM M1.6; hardened further at M35.1).
#
# Node 24 is the version the roadmap fixes, and the frontend's `engines`
# field agrees. Alpine keeps the runtime image small; the build stage
# needs the full toolchain, the runtime stage does not.

# ── Stage 1: dependencies ──────────────────────────────────────────────
FROM node:24-alpine AS deps
WORKDIR /app

# Copied separately so a source-only change reuses the cached install.
#
# `npm ci` runs the `postinstall` script, which is `prisma generate`, so the
# Prisma schema and `prisma.config.ts` must be in the stage before the
# install or the step exits 1 on a clean checkout (#135, OPS-01). Only the
# schema is copied: a migration-only or source-only change still reuses
# this layer. `prisma.config.ts` applies the database TLS policy (#342) from
# `src/config/database-tls.ts`, a Node-built-ins-only module, so that one file
# is copied with it.
COPY package.json package-lock.json prisma.config.ts ./
COPY src/config/database-tls.ts ./src/config/database-tls.ts
COPY prisma/schema ./prisma/schema
RUN npm ci

# ── Stage 2: build ─────────────────────────────────────────────────────
FROM node:24-alpine AS build
WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY . .
# The generator writes the client into `src/generated/prisma` (gitignored,
# and excluded by `.dockerignore`), not into `node_modules`, so the deps
# stage's copy does not reach this stage. Generating again here, from the
# schema that is being built, makes the image independent of whatever a
# developer's working tree holds. It reads no database and runs no
# migration.
RUN npx prisma generate
RUN npm run build

# Drop dev dependencies from the tree that gets copied forward.
RUN npm prune --omit=dev

# ── Stage 3: runtime ───────────────────────────────────────────────────
FROM node:24-alpine AS runtime
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000

# The image ships a `node` user; running as root in a container that
# handles PHI is an avoidable privilege (MG §14).
USER node

COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/package.json ./package.json

EXPOSE 3000

# Uses the readiness probe, so an unhealthy dependency takes the
# container out of rotation rather than leaving it serving errors.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://localhost:'+(process.env.PORT||3000)+'/api/v1/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/main.js"]
