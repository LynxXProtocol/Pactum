# Build from the repository root.
FROM node:22.24.0-alpine AS build
WORKDIR /app
COPY . .
RUN npm ci --include=optional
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

FROM node:22.24.0-alpine AS runtime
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
