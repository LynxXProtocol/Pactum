# Isolated deterministic payment-pact fixtures

Repeatable buyer/seller/resolver roles and payment pacts in every supported
contract state, using synthetic data and throwaway Stellar test-only keys. The
fixtures are plain JSON plus a versioned manifest. They make no network calls,
carry no private keys, and never touch unrelated files in the output directory.

PACT-051 / #415 adds pinned artifact verification for authorization and funds
conservation under `artifacts/`, `local-host-provider.mjs`, and
`verify-artifacts.mjs`. See [ARTIFACT_VERIFICATION.md](ARTIFACT_VERIFICATION.md)
for commands, scenario coverage, pinned hashes, and compatibility assumptions.

This is test scaffolding for PACT-023 / issue #403. It does not implement
PACT-014 (typed clients from the ABI, #392) or PACT-018 (validated environment
manifests, #400); see [Compatibility and dependencies](#compatibility-and-dependencies).

## Layout

| Path                                  | Purpose                                                                                                                                         |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `fixtures.js`                         | Deterministic fixture builder, canonical JSON, manifest, and isolated writer/store. Dependency-free (Node builtins plus committed public keys). |
| `cli.js`                              | `generate` / `check` CLI with exit codes `0`, `1`, and `2`.                                                                                     |
| `roles.js`                            | Committed public keys for the buyer, seller, and resolver roles on testnet and futurenet.                                                       |
| `fixtures/`                           | Canonical committed testnet fixtures: `fixtures.json` and `fixtures.manifest.json`.                                                             |
| `package.json`                        | Module type and convenience `generate` / `check` scripts.                                                                                       |
| `../../sdk/js/tests/fixtures.test.ts` | CI-covered tests for states, determinism, network qualification, secret hygiene, isolation, and CLI failures.                                   |

The toolkit is dependency-free; the SDK is used only by the key-derivation
assertion in the test.

## Quick start

From the repository root:

```bash
node tests/payment-pacts/cli.js generate --out tests/payment-pacts/fixtures
node tests/payment-pacts/cli.js check --out tests/payment-pacts/fixtures
```

Or from this directory (no install needed):

```bash
npm run generate
npm run check
```

Generate futurenet fixtures without committing them:

```bash
node tests/payment-pacts/cli.js generate --out /tmp/pactum-fixtures --network futurenet
node tests/payment-pacts/cli.js check --out /tmp/pactum-fixtures --network futurenet
```

Run the tests:

```bash
npm --prefix sdk/js run build
npm --prefix sdk/js test
```

The SDK CI job runs `npm run build` and `npm test`, so
`sdk/js/tests/fixtures.test.ts` is CI-covered.

## Fixture model

Every pact uses the same three roles and native XLM:

- `buyer` / `seller` / `resolver` public keys from `roles.js`.
- `amount` is a decimal string in stroops (for example, `"25000000"` is 2.5 XLM).
- `termsDigest` is a 64-character lowercase sha256 hex digest of a synthetic
  terms label. No private agreement content is stored.
- `counters` mirrors the registry's single-milestone counters
  (`milestoneCount: 1`, `voteThreshold: 0`, and the attested/late lanes).
- `oracle`, `schemaId`, and `attestors` are null/empty for the simple two-party path.
- `history` records the deterministic events used to reach the state.

Supported states come from `contracts/registry/src/commitments.rs` and the SDK
enum in `sdk/js/src/types.ts`: `Pending` (0), `Fulfilled` (1), `Late` (2),
`Breached` (3), and `Disputed` (4).

| ID suffix        | Status      | Scenario            | Setup                                                                        |
| ---------------- | ----------- | ------------------- | ---------------------------------------------------------------------------- |
| `pending:0001`   | `Pending`   | `created`           | Created, never attested.                                                     |
| `fulfilled:0002` | `Fulfilled` | `attested`          | Attested `Fulfilled` before the due time.                                    |
| `late:0003`      | `Late`      | `attested-late`     | Attested `Late` after the due time.                                          |
| `breached:0004`  | `Breached`  | `attested-breached` | Attested `Breached` after the due time.                                      |
| `disputed:0005`  | `Disputed`  | `disputed`          | Attested `Fulfilled`, disputed, still unresolved.                            |
| `breached:0006`  | `Breached`  | `resolved_dispute`  | Attested `Fulfilled`, disputed, then resolved by the resolver as `Breached`. |

The sixth fixture is an edge case: it exercises the resolver role and the
dispute-to-resolution path while keeping the five supported statuses covered.

Common fields: `id`, `network`, `status`, `scenario`, `buyer`, `seller`,
`resolver`, `asset`, `amount`, `termsDigest`, `termsLabel`, `createdAt`,
`dueAt`, `attestedAt`, `disputedAt`, `disputeWindowEndsAt`, `resolvedAt`,
`resolution`, `snapshotAt`, `counters`, `oracle`, `schemaId`, `attestors`, and
`history`. `resolution` is null unless the dispute was resolved. All timestamps
are fixed unix seconds; the base is `2026-01-01T00:00:00Z`.

## IDs, networks, and manifests

Fixture IDs are network-qualified:

```text
pactum:<network>:<status-lowercase>:<4-digit-index>
```

For example: `pactum:testnet:fulfilled:0002`. Futurenet fixtures use
`pactum:futurenet:...`, so the same scenario index cannot collide across
networks. The manifest also carries the full sha256 fingerprint of the network
passphrase.

`fixtures.manifest.json` contains `schemaVersion`, generator name/version,
network, network fingerprint, fixture count, statuses, and a sha256 of
`fixtures.json`. Both files are canonical JSON (two-space indent, trailing
newline, fixed key order, no timestamps or absolute paths). The manifest schema
is versioned; consumers can ignore unknown fields.

The committed set is testnet only. Futurenet is supported, generated on demand,
and covered by tests.

## Determinism and isolation

The builder is deterministic: fixed seeds/labels/timestamps, no random values,
no generation time, and no absolute paths. Two builds produce byte-identical
`fixtures.json` and `fixtures.manifest.json`.

The writer protects unrelated data:

- If the output directory does not exist, it is created.
- If it has no manifest and contains any unrelated entry, generation fails with
  `OUT_DIR_NOT_EMPTY` and writes nothing.
- If it has a valid manifest, managed files are verified against the manifest
  before any write. A modified managed file fails with
  `MANAGED_FILE_MODIFIED` and is left untouched.
- Unmanaged files are never modified or removed. On a no-op change, the writer
  returns before writing, so managed files are not rewritten either.
- Updates stage new files and back up managed files, then commit and roll back
  on failure.

`check` compares both files byte-for-byte with the canonical output and exits
nonzero on missing, malformed, schema-mismatched, generator-mismatched,
network-mismatched, or drifted fixtures. It never writes.

## Security and test-only keys

The committed fixtures contain only public keys, IDs, synthetic terms labels,
and digests. They contain no secret keys, seeds, mnemonics, tokens, or private
agreement data. The secret-key scan in the test rejects Stellar `S...` keys and
`secret`/`seed`/`private`/`mnemonic` field names.

Role keys are derived deterministically from public salt material:

```text
fingerprint = sha256(network passphrase)
seed        = sha256("pactum-fixture-key-v1\0" + fingerprint + "\0" + role)
publicKey   = Ed25519 public key of seed
```

The derivation is reproducible by design so fixtures are stable. That also means
these throwaway keys are publicly derivable; they are test-only and must never
be used on mainnet or anywhere funds are at risk. If a deployment needs
non-derivable test keys, replace `roles.js` and regenerate; the fixture format
and writer do not change.

The fixtures are off-chain snapshots. They do not submit transactions, require
funding, or assert a specific contract deployment.

## Compatibility and dependencies

- Additive only: no existing SDK, contract, backend, CLI, or fixture API is
  changed. The new test is CI-covered and does not alter existing tests.
- Fixture statuses and the SDK enum order are asserted in
  `sdk/js/tests/fixtures.test.ts`.
- `schemaVersion: 1` is explicit. Changes to the fixture shape should bump it
  and document migration; the writer refuses unknown manifest schemas rather
  than guessing.
- PACT-014 / #392 (typed clients from the ABI) is not present. Fixtures use
  plain JSON and, only in the key-derivation assertion, `@stellar/stellar-sdk`.
  Typed-client consumers can read the public keys and IDs without changing them.
- PACT-018 / #400 (validated environment manifests) is not present. This
  fixture manifest is scoped, versioned, and separate from the environment
  manifest system; it does not replace it.
- The registry contract ID and any deployment are intentionally not asserted.
  Consumers can supply their own testnet/futurenet contract configuration.

## Regenerating fixtures

After changing `fixtures.js` or `roles.js`:

```bash
node tests/payment-pacts/cli.js generate --out tests/payment-pacts/fixtures
node tests/payment-pacts/cli.js check --out tests/payment-pacts/fixtures
npm --prefix sdk/js run build
npm --prefix sdk/js test
```

Commit both `fixtures.json` and `fixtures.manifest.json`. The manifest has no
timestamps, so regeneration is a no-op when nothing changed. If futurenet roles
change, also regenerate a futurenet directory and run its `check` in the test
or locally; the committed set remains testnet.

## Validation evidence

Observed on Windows with Node v24.21.0:

```text
$ npm --prefix sdk/js run build
... build success ...

$ npm --prefix sdk/js test
Test Files  5 passed (5)
       Tests  45 passed (45)
```

`sdk/js/tests/fixtures.test.ts` alone: 18 tests passed, including 18 in both
the node and jsdom SDK test runs (the fixture test pins the node environment).

Repeated-run isolation:

```bash
tmp=$(mktemp -d)
node tests/payment-pacts/cli.js generate --out "$tmp"
printf 'sentinel\n' > "$tmp/keep-me.txt"
node tests/payment-pacts/cli.js generate --out "$tmp"
node tests/payment-pacts/cli.js check --out "$tmp"
```

Observed:

```text
Verified 6 fixtures for testnet (fingerprint cee0302d...ecd472).
Managed files: fixtures.json, fixtures.manifest.json
Preserved 1 unrelated file(s): keep-me.txt
States: Pending, Fulfilled, Late, Breached, Disputed
OK: 6 fixtures match the canonical output for testnet (fingerprint cee0302d...ecd472).
```

The sha256 of `fixtures.json` and `fixtures.manifest.json` was unchanged before
and after the second run, and `keep-me.txt` still contained `sentinel`.

Occupied directory without a manifest:

```bash
mkdir "$occ"
printf 'keep me\n' > "$occ/unrelated.txt"
node tests/payment-pacts/cli.js generate --out "$occ"
```

Observed: exit code `1`,
`ERROR [OUT_DIR_NOT_EMPTY]: ... contains unrelated entries: unrelated.txt ...`,
with `unrelated.txt` intact and no managed files created.

Externally modified managed file:

```bash
node tests/payment-pacts/cli.js generate --out "$mod"
printf '{"tampered":true}\n' > "$mod/fixtures.json"
node tests/payment-pacts/cli.js generate --out "$mod"
```

Observed: exit code `1`,
`ERROR [MANAGED_FILE_MODIFIED]: fixtures.json was modified outside the fixture
writer...`, and `fixtures.json` still contained `{"tampered":true}`.

Futurenet:

```bash
node tests/payment-pacts/cli.js generate --out "$fut" --network futurenet
node tests/payment-pacts/cli.js check --out "$fut" --network futurenet
```

Observed: `OK: 6 fixtures match the canonical output for futurenet`, with all
IDs prefixed `pactum:futurenet:`.

The test suite also covers futurenet generation/checking, usage exit code `2`,
unsupported-network exit code `1` with no writes, JSON summaries without
secret material, drift detection without writes, and cross-network manifest
rejection.

## Workload and resource budget checks (PACT-140 / #464)

See [`docs/payment-pacts/workload-and-resource-budgets.md`](../../docs/payment-pacts/workload-and-resource-budgets.md) for the measured pilot limits, saturation/degradation contracts, and dependency interface assumptions.

```bash
npm --prefix tests/payment-pacts run test:budget
npm --prefix tests/payment-pacts run budget:measure
npm --prefix tests/payment-pacts run budget:report
```
