# syntax=docker/dockerfile:1
#
# Build context is the REPOSITORY ROOT (see docker-compose.yml):
#   docker build -f backend/Dockerfile .
# Dependencies come from the one root workspace lockfile, scoped to the
# backend workspace — the same locked graph CI installs. There is no
# `npm install` fallback: a drifted lockfile fails the build explicitly.
# See docs/reproducible-installs.md.

# ── Build stage ──────────────────────────────────────────────────────────────
FROM node:26.15.1-alpine AS builder
RUN npm install -g npm@10.9.9

WORKDIR /app

# Workspace manifests first, so the install layer is cached until a
# package.json or the root lockfile changes. npm needs every workspace
# manifest present to resolve the workspace graph from the root lockfile.
COPY package.json package-lock.json .npmrc ./
COPY backend/package.json ./backend/
COPY frontend/package.json ./frontend/
COPY frontend-next/package.json ./frontend-next/
COPY frontend-dashboard-remote/package.json ./frontend-dashboard-remote/
COPY frontend-wizard-remote/package.json ./frontend-wizard-remote/
COPY sdk/js/package.json ./sdk/js/
COPY packages/cli/package.json ./packages/cli/
COPY packages/wallet/package.json ./packages/wallet/
COPY packages/domain/package.json ./packages/domain/
COPY packages/settlement/package.json ./packages/settlement/
COPY evm/package.json ./evm/
COPY zk/package.json ./zk/
RUN npm ci -w backend -w packages/domain -w packages/settlement --include-workspace-root=false

COPY packages/domain ./packages/domain
COPY packages/settlement ./packages/settlement
COPY backend ./backend
RUN npm run build -w backend

# ── Runtime stage ─────────────────────────────────────────────────────────────
FROM node:26.15.1-alpine
RUN npm install -g npm@10.9.9

WORKDIR /app

COPY package.json package-lock.json .npmrc ./
COPY backend/package.json ./backend/
COPY frontend/package.json ./frontend/
COPY frontend-next/package.json ./frontend-next/
COPY frontend-dashboard-remote/package.json ./frontend-dashboard-remote/
COPY frontend-wizard-remote/package.json ./frontend-wizard-remote/
COPY sdk/js/package.json ./sdk/js/
COPY packages/cli/package.json ./packages/cli/
COPY packages/wallet/package.json ./packages/wallet/
COPY packages/domain/package.json ./packages/domain/
COPY packages/settlement/package.json ./packages/settlement/
COPY evm/package.json ./evm/
COPY zk/package.json ./zk/
RUN npm ci -w backend --include-workspace-root=false --omit=dev

# Copy compiled output and migrations from the build stage
COPY --from=builder /app/backend/dist ./backend/dist
COPY --from=builder /app/packages/domain/dist ./packages/domain/dist
COPY --from=builder /app/packages/settlement/dist ./packages/settlement/dist

WORKDIR /app/backend

EXPOSE 3000 9090

USER node

CMD ["npm", "start"]
