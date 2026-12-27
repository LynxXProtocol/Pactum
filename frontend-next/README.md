# Pactum Next.js application

The Next.js app is the sole frontend runtime. It imports the shared UI,
dashboard and wizard source directly, with one wallet context and query client.

Install dependencies from the repository root with `npm ci`, then run
`npm run dev -w @pactum/next-frontend` and open http://localhost:3000.
Build with `npm run build -w @pactum/next-frontend`.

Configure public values in `frontend-next/.env.local` or the deployment
environment. Set `NEXT_PUBLIC_API_URL` to the reachable backend origin and
configure `NEXT_PUBLIC_PACTUM_CONTRACT_ID`,
`NEXT_PUBLIC_SOROBAN_RPC_URL` and `NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE`
for the selected network. Public values are embedded at build time.
The API, database and indexer remain separate services.

For Vercel select `frontend-next` as the root directory and Next.js as the
framework. Enable source files outside the root directory for the shared
workspaces. Install from the repository lockfile and build the shared domain
and settlement packages before building Next.js.
