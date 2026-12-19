# Deployment and ABI Manifests (`config/networks/`)

Canonical, versioned per-environment deployment and ABI manifests for Pactum's
Soroban contracts (PACT-052). App deployments, SDK callers, and CI checks use
these manifests so contract selection is reproducible, diagnosable, and
fail-closed on unreviewed mainnet deployments or ABI drift.

## Layout

| Path | Purpose |
| --- | --- |
| `local.json` | Local standalone sandbox (`Standalone Network ; February 2017`). Contract IDs are null and injected at runtime via `.env.e2e`. |
| `futurenet.json` | Stellar Futurenet (`Test SDF Future Network ; October 2022`). |
| `testnet.json` | Public Stellar Testnet (`Test SDF Network ; September 2015`). Pins the public `registry` contract ID (`CBADTVTJ6IN332HIKZ7LWUYMYTLPZYCEBV3X2HS47VHR5UDBHQ3GAA7E`). |
| `mainnet.json` | Stellar Public Network (`Public Global Stellar Network ; September 2015`). All `contractId` values are **excluded (`null`)** until artifact review is signed off. |
| `abi/*.abi.json` | Deterministically extracted ABI manifests (methods, parameter/return types, `#[contracterror]` codes, and `abiHash`) for `registry`, `timelock`, `state_channel`, `fraud_verifier`, and `pact_bridge`. |
| `validate.mjs` | Zero-dependency validator, ABI extractor, client drift checker, and deployment selector CLI. |
| `index.mjs` / `index.d.ts` | Library entry point exporting `resolveContractDeployment`, `validateManifests`, and `ManifestError`. |
| `validate.test.mjs` | Automated `node:test` coverage for schema validation, ABI drift, mainnet review gating, client drift, secret hygiene, and CLI exit codes. |

## Manifest rules (`schemaVersion: 1`)

1. **Network identity**: Each manifest pins `networkPassphrase`, `networkFingerprint`
   (`sha256(networkPassphrase)` matching `tests/payment-pacts/fixtures/fixtures.manifest.json`),
   and `rpcUrl` (`https://` required for non-local environments).
2. **Contract pinning**: Each deployable contract (`registry`, `timelock`,
   `state_channel`, `fraud_verifier`, `pact_bridge`) records:
   - `contractId`: `null` or a valid 56-character Soroban StrKey (`C...`)
   - `crate` / `crateVersion`: verified against `contracts/Cargo.toml`
   - `codeHash`: `null` or `"sha256:<64-lowercase-hex>"`
   - `abiVersion`: semver string
   - `abiHash`: `"sha256:<64-lowercase-hex>"` matching `config/networks/abi/<name>.abi.json`
   - `storageSchemaVersion`: contract storage schema version where applicable (`2` for `registry`)
   - `artifactReview`: `{ status, signedOff, reviewedBy, reviewedAt, evidence, notes }`
3. **No unverifiable claims**: Live testnet `codeHash` values are intentionally
   `null` until the reproducible build/verification pipeline (PACT-045) and
   artifact review sign-off (PACT-051) attest the deployed Wasm digest.
4. **Mainnet exclusion gate (fail-closed)**: `mainnet.json` **cannot** carry a
   non-null `contractId` unless `artifactReview.status === "approved"`,
   `artifactReview.signedOff === true`, `codeHash` is a valid `sha256:<64-hex>`
   digest, and `reviewedBy`, ISO `reviewedAt`, and `evidence` are populated.
   Any violation fails validation with `MAINNET_CONTRACT_UNREVIEWED`.
5. **Secret hygiene**: Manifests and ABI files are scanned for Stellar secret
   keys (`S...`) and forbidden field names (`secret`, `privateKey`, `seed`,
   `mnemonic`, `token`, `password`, etc.). Violations fail with
   `SECRET_MATERIAL_DETECTED` and never echo the offending value.
6. **Client & compose drift check**: Verifies `docker-compose.yml`,
   `backend/.env.example`, `frontend/.env.example`, `sdk/js/src/networks.ts`,
   `frontend/src/lib/soroban.ts`, `frontend-dashboard-remote/src/lib/soroban.ts`,
   and `frontend-wizard-remote/src/lib/soroban.ts` remain aligned with the
   pinned `testnet` `registry` contract ID.

## Commands

```bash
# Validate manifests, ABI hashes, mainnet gate, secrets, and client drift
npm run check:manifests

# Run manifest validator test suite
npm run test:manifests

# Deterministically regenerate ABI manifests after intentional contract changes
npm run generate:abi

# Select a deployment from CLI (JSON output, diagnosable errors, no secrets)
node config/networks/validate.mjs select --env testnet --contract registry --json

# Verify mainnet fails closed before review sign-off
node config/networks/validate.mjs select --env mainnet --contract registry --json
```

Exit codes: `0` success, `1` validation/drift/policy failure, `2` usage error.

## Dependencies and compatibility assumptions

- **PACT-045** (not present in this repo): Expected to produce reproducible
  Wasm build artifacts and verified `sha256:<hex>` `codeHash` digests. This
  module records the `codeHash` field and validates its format without
  duplicating build/reproducibility tooling.
- **PACT-051** (not present in this repo): Expected to define the formal
  artifact review sign-off workflow. This module enforces the `artifactReview`
  gate (`status`, `signedOff`, `reviewedBy`, `reviewedAt`, `evidence`) and
  excludes mainnet contract IDs until that contract is satisfied.
- **Backward compatibility**: `@pactum/sdk` continues to export
  `DEFAULT_CONTRACT_ID` (now derived from `config/networks/testnet.json`) and
  keeps `resolveNetwork()` signature unchanged. Calling `new PactumClient({
  network: 'mainnet' })` without an explicit `contractId` now fails closed
  instead of silently routing mainnet traffic to the testnet contract ID.
