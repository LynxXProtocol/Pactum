# Payment Pacts staging deployment (PACT-133)

A reproducible full-stack staging environment: API, UI, indexer worker,
TimescaleDB, Redis, and S3-compatible object storage (encrypted evidence
blobs), running the real product dependencies in isolation against pinned
Stellar **testnet** configuration.

## Isolation rules

- **Testnet only.** `PACTUM_NETWORK`, the Soroban RPC endpoint, and the
  network passphrase are pinned to testnet values in
  `docker-compose.staging.yml`. They are not configurable from the env file.
- **Staging-only credentials and data.** Every secret comes from
  `.env.staging` (never committed); the database name must identify itself
  as staging; volumes and the network carry the `pactum-staging` prefix so
  staging can never share a data store with the root compose stack or
  production.
- **Pinned images.** Every image is pinned to an exact tag.
- `validate-staging.mjs` enforces all of the above and fails closed:
  mainnet markers, unchanged placeholders, missing variables,
  production-shaped database identity, shared secrets, unpinned images,
  or a missing service all stop bring-up.

## Bring-up (clean environment)

From the repository root:

```bash
cp deploy/payment-pacts/staging/.env.staging.example .env.staging
# Fill in staging-only secrets and the testnet contract id.

node deploy/payment-pacts/staging/validate-staging.mjs --env .env.staging
# Expected: [staging] validation passed: testnet-pinned, staging-isolated, images pinned

docker compose --env-file .env.staging \
  -f deploy/payment-pacts/staging/docker-compose.staging.yml up -d --build
```

Startup order is enforced by healthchecks and one-shot jobs, so no manual
database edits are needed: Postgres becomes healthy → `migrate` applies
the schema and exits → object-storage bucket is created → API waits for
migration + Redis + bucket → indexer waits for migration + Redis → UI
waits for the API `/ready` healthcheck.

Default host ports are `3300` (API) and `3380` (UI), distinct from the
root compose defaults, so both stacks can run side by side.

## Smoke check: funded pact end to end

1. `curl -fsS http://127.0.0.1:3300/ready` returns `200`.
2. Open `http://127.0.0.1:3380`, connect a testnet wallet funded from
   Friendbot, and create a payment pact with a second testnet account.
3. Fund the pact; the indexer worker projects the escrow events and the
   pact appears as funded in the UI without touching the database.
4. Upload delivery evidence as the seller; confirm the object lands in the
   staging evidence bucket as ciphertext and the buyer can read it through
   the authorized short-lived link.
5. Release the pact as the buyer and confirm the terminal state in the UI.

Record the commands, expected output, and observed output with the change
or release evidence; use synthetic/testnet data only.

## Teardown and rollback

```bash
# Stop the stack, keep staging data:
docker compose --env-file .env.staging \
  -f deploy/payment-pacts/staging/docker-compose.staging.yml down

# Full reset (destroys staging volumes only; production is unreachable
# from this compose project by construction):
docker compose --env-file .env.staging \
  -f deploy/payment-pacts/staging/docker-compose.staging.yml down -v
```

Rollback of a bad staging deploy is `down` + checkout of the previous
known-good revision + `up -d --build`; schema migrations are additive, and
the staging database can always be reset with `down -v` because it holds
no production data. If validation fails after an env change, do not bypass
it — fix the env file; the failure modes it catches (mainnet config,
placeholder secrets, shared credentials) are exactly the ones that must
never reach a running stack.

## Validation

```bash
node --test deploy/payment-pacts/staging/validate-staging.test.mjs
node deploy/payment-pacts/staging/validate-staging.mjs --env .env.staging
```
