# User storage

Wallet sign-in establishes an authenticated session. The first successful sign-in
creates a private profile row keyed by the primary Stellar address. Subsequent
sign-ins reuse that row. Linked wallets share the verified primary identity.
Freighter supports the message signature used for sign-in. Wallets without
message signing support cannot currently access private storage.

The dashboard and commitment list read indexed records for the signed-in wallet.
The API independently restricts reads and exports to verified participants.
Encrypted terms are uploaded after chain confirmation and are accessible only
to participants. Public chain data remains public. The indexer must ingest
confirmed events before commitments appear in the dashboard.

## Deployment

- Provision persistent PostgreSQL/TimescaleDB storage and backups. Run the
  repository's database migrations with `npm run migrate:up --workspace=backend`
  against the intended database before accepting traffic.
- Set a unique, persistent `AUTH_SESSION_SECRET` of at least 16 characters
  in the backend environment. Keep it secret and consistent across replicas.
- Configure the backend database, Stellar network, contract ID and RPC, and
  run the indexer. Backfill existing chain history if needed using the
  backend's `backfill:commitments` command and its documented options.
- Set `VITE_API_URL` at frontend build time to the reachable API origin for
  the host and both remotes, or use a same-origin reverse proxy. Use HTTPS
  in production and restrict API CORS to your frontend origin.
- Verify with two separate wallets that each sees only its own indexed
  commitments and that cross-wallet exports return 403.

Local indexer mode stores data in the browser. Use the cloud indexer with the
persistent backend for multi-user deployment. Browser session tokens are
kept in session storage and expire according to the backend session TTL.
