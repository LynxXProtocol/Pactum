# Build from the repository root.
FROM node:26.15.1-alpine AS build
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
RUN npm ci --include=optional
COPY . .
RUN npm run build -w packages/domain && npm run build -w packages/settlement
ARG NEXT_PUBLIC_API_URL=http://localhost:3000
ARG NEXT_PUBLIC_PACTUM_CONTRACT_ID
ARG NEXT_PUBLIC_SOROBAN_RPC_URL
ARG NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL \
    NEXT_PUBLIC_PACTUM_CONTRACT_ID=$NEXT_PUBLIC_PACTUM_CONTRACT_ID \
    NEXT_PUBLIC_SOROBAN_RPC_URL=$NEXT_PUBLIC_SOROBAN_RPC_URL \
    NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE=$NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE
RUN npm run build -w @pactum/next-frontend

FROM node:26.15.1-alpine AS runtime
RUN npm install -g npm@10.9.9
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/frontend-next ./frontend-next
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/frontend ./frontend
COPY --from=build /app/frontend-dashboard-remote ./frontend-dashboard-remote
COPY --from=build /app/frontend-wizard-remote ./frontend-wizard-remote
COPY --from=build /app/packages ./packages
EXPOSE 3000
CMD ["node", "node_modules/next/dist/bin/next", "start", "frontend-next", "-p", "3000"]
