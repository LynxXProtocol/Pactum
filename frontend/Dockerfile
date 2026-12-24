# syntax=docker/dockerfile:1
#
# Build context is the REPOSITORY ROOT (see docker-compose.yml):
#   docker build -f frontend/Dockerfile .
# Dependencies come from the one root workspace lockfile, scoped to the
# frontend workspace — the same locked graph CI installs for the host and
# both Module Federation remotes. No `npm install` fallback.
# See docs/reproducible-installs.md.

FROM node:22.24.0-alpine AS build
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
RUN npm ci -w frontend -w packages/domain --include-workspace-root=false --include=optional

COPY packages/domain ./packages/domain
COPY packages/wallet ./packages/wallet
COPY zk ./zk
COPY frontend ./frontend
RUN npm run build -w packages/domain
ARG VITE_API_URL=
ENV VITE_API_URL=$VITE_API_URL
# Module Federation remote endpoints are explicit build inputs only:
# frontend/.env* is excluded from the build context (.dockerignore), so a
# developer-local override can never leak into the image. Empty values keep
# the vite.config.ts localhost defaults.
ARG VITE_DASHBOARD_REMOTE_URL=
ENV VITE_DASHBOARD_REMOTE_URL=$VITE_DASHBOARD_REMOTE_URL
ARG VITE_WIZARD_REMOTE_URL=
ENV VITE_WIZARD_REMOTE_URL=$VITE_WIZARD_REMOTE_URL
RUN npm run build -w frontend

FROM nginx:1.27.5-alpine AS runtime
COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/frontend/dist /usr/share/nginx/html
EXPOSE 80

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=5 \
  CMD wget -q -O /dev/null http://127.0.0.1/ || exit 1

CMD ["nginx", "-g", "daemon off;"]
