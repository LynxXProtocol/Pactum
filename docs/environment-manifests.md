# Validated environment manifests (PACT-018 / issue #400)

The backend API and indexer validate chain, RPC, contract, asset, and provider
settings at startup through `backend/src/config/networks/`. Invalid or
disagreeing settings fail closed: the process logs redacted diagnostics and
exits non-zero before any route, RPC client, or indexer loop is created.

## Scope and current gap

Before this change:

- `backend/src/index.ts` read `SOROBAN_RPC_URL`, `SOROBAN_CONTRACT_ID`,
  `SOROBAN_NETWORK_PASSPHRASE`, and `ORACLE_PRIVATE_KEY` separately and
  silently built a client from whatever was present. It never checked that the
  passphrase, RPC host, and contract belonged to the same network.
- `backend/src/workers/indexer.ts` defaulted the RPC URL to testnet and allowed
  an undefined contract ID/passphrase, so wrong-network or partial settings
  started and failed later during RPC calls.
- No validation existed for asset identifiers, provider identifiers, API
  identifiers, ports, or embedded RPC credentials.

This change adds the validation module and wires it into both entrypoints. It
does not change the Soroban contract, the SDK, or the REST API surface.

## Modes and variables

| Variable | Required | Notes |
| --- | --- | --- |
| `PACTUM_NETWORK` | Recommended | `testnet`, `mainnet`, or `local` (e2e sandbox only). If unset, inferred from `SOROBAN_NETWORK_PASSPHRASE` for compatibility with existing `.env` files. |
| `SOROBAN_NETWORK_PASSPHRASE` | Yes | Must equal the passphrase for the selected mode. |
| `SOROBAN_RPC_URL` | Yes | Absolute `http(s)` URL, no embedded credentials. Host must be a known host for `testnet`/`mainnet` unless `PACTUM_ALLOW_CUSTOM_RPC=true`. |
| `SOROBAN_CONTRACT_ID` | Yes | 56-character contract address starting with `C`. `REGISTRY_CONTRACT_ID` is accepted as a compatible fallback. |
| `PACTUM_ASSET_IDENTIFIERS` | No | Comma-separated `native` or `CODE:ISSUER`. Defaults to `native`. Must belong to the selected network. |
| `PACTUM_PROVIDERS` | No | Comma-separated identifiers from `soroban-rpc`, `horizon`, `oracle`, `discord`, `slack`. Defaults to `soroban-rpc`. |
| `PACTUM_API_ID` | No | Lowercase slug, 3-63 chars. Defaults to `pactum-api`. |
| `PACTUM_API_BASE_URL` | No | Absolute `http(s)` URL without credentials. |
| `PORT`, `METRICS_PORT` | No | Integer 1-65535 when set. |

Presets live in `backend/src/config/networks/manifests.ts`:

- **testnet**: `Test SDF Network ; September 2015`, host
  `soroban-testnet.stellar.org` (or `rpc-testnet.stellar.org`), assets
  `native` and testnet USDC issuer
  `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`.
- **mainnet**: `Public Global Stellar Network ; September 2015`, host
  `mainnet.sorobanrpc.com` (or `soroban-mainnet.stellar.org`), assets `native`
  and mainnet USDC issuer
  `GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN`.
- **local**: `Standalone Network ; February 2017`, any HTTP(S) RPC host, asset
  `native`. Used by `docker-compose.e2e.yml`.

The canonical testnet registry contract
`CBADTVTJ6IN332HIKZ7LWUYMYTLPZYCEBV3X2HS47VHR5UDBHQ3GAA7E` is rejected in
`mainnet` and `local` modes.

## Failure codes

`loadNetworkManifest` collects every issue and throws `EnvironmentManifestError`:

- `missing_variable` — required variable or mode missing.
- `unknown_network_mode` — mode/passphrase not one of the known networks.
- `network_passphrase_mismatch` — passphrase does not match the mode.
- `rpc_network_mismatch` / `rpc_host_not_allowed` — RPC host belongs to another
  network or is not an approved host.
- `contract_network_mismatch` — known contract belongs to another network.
- `asset_network_mismatch` — asset issuer is not registered for the mode.
- `unknown_provider` — provider identifier is not in the known registry.
- `invalid_identifier` — malformed URL, contract, API id, port, asset, or
  embedded credentials in a URL.

## Redacted diagnostics

`toRedactedDiagnostics` and `formatRedactedManifest` render only:

- mode, network passphrase, public contract ID, API identifier, asset and
  provider lists;
- RPC and API URLs with userinfo, query string, and fragment removed;
- names of configuration environment variables, with sensitive names marked
  `(redacted)`.

Secret values (private keys, tokens, passwords, seed phrases) are never read
into the manifest or echoed in errors. `formatManifestError` returns only the
error code and issue list.

Minimum payload shape (emitted as text in the structured log `manifest` field
by the API, and as a stdout block by the indexer):

```json
{
  "mode": "testnet",
  "networkPassphrase": "Test SDF Network ; September 2015",
  "rpcUrl": "https://soroban-testnet.stellar.org:443",
  "contractId": "CBADTVTJ6IN332HIKZ7LWUYMYTLPZYCEBV3X2HS47VHR5UDBHQ3GAA7E",
  "apiId": "pactum-api",
  "apiBaseUrl": null,
  "assets": ["native", "USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5"],
  "providers": ["soroban-rpc", "horizon"],
  "configuredEnv": ["PACTUM_NETWORK", "SOROBAN_CONTRACT_ID", "SOROBAN_NETWORK_PASSPHRASE", "SOROBAN_RPC_URL"]
}
```

## Compatibility assumptions

- The API keeps the legacy degraded startup when **no** network configuration
  variables are set at all: it warns and starts, and the TTL monitor is
  skipped as before. Set `REQUIRE_NETWORK_MANIFEST=true` to force validation
  even with an empty environment.
- Any Soroban/network variable being set triggers strict validation, so partial
  configuration fails closed.
- `PACTUM_NETWORK` is optional when `SOROBAN_NETWORK_PASSPHRASE` matches a
  known preset; explicit mode is recommended.
- `REGISTRY_CONTRACT_ID` remains valid as a fallback for `SOROBAN_CONTRACT_ID`
  for the relayer callers.
- `PACTUM_ALLOW_CUSTOM_RPC=true` allows a non-preset RPC host for testnet or
  mainnet while still enforcing passphrase, contract, asset, and provider
  checks.
- `docker-compose.yml` sets `PACTUM_NETWORK=${PACTUM_NETWORK:-testnet}` and
  `docker-compose.e2e.yml` sets `PACTUM_NETWORK=local`.

## Fixtures, tests, and observed results

Fixtures: `backend/tests/fixtures/networks/*.json`

| Fixture | Expected result |
| --- | --- |
| `valid-testnet.json` | Manifest loads; mode `testnet`; assets `native` + testnet USDC; providers `soroban-rpc,horizon`. |
| `valid-mainnet.json` | Manifest loads; mode `mainnet`; API base URL retained. |
| `wrong-network-rpc.json` | Fails with `network_passphrase_mismatch` and `rpc_network_mismatch`. |
| `wrong-network-contract.json` | Fails with `contract_network_mismatch`. |
| `wrong-network-asset.json` | Fails with `asset_network_mismatch`. |
| `missing-variable.json` | Fails with `missing_variable` for `SOROBAN_NETWORK_PASSPHRASE` and `SOROBAN_CONTRACT_ID`. |
| `invalid-identifiers.json` | Fails with `invalid_identifier` and `unknown_provider`; secret URL credentials never appear in diagnostics. |

Commands (from `backend/`):

```bash
npm ci --ignore-scripts
npm run test:config
npm run build
```

`npm test` runs `test:config` first, so CI's backend test job covers it.

Observed results (clean install of `backend/package-lock.json` with
`npm ci --ignore-scripts`):

- `npm run test:config` — `tests 16`, `pass 16`, `fail 0`.
- `npm run build` — TypeScript build and migration copy passed.
- Wrong-network indexer smoke test (`node dist/workers/indexer.js` with
  `PACTUM_NETWORK=mainnet` and the canonical testnet contract) — exited `1`
  with `ENVIRONMENT_MANIFEST_INVALID` and a single `contract_network_mismatch`
  issue on `SOROBAN_CONTRACT_ID`, with no secrets in the output.
