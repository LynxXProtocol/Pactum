# Verifiable Reputation Export — zero-knowledge Trust Score threshold proofs

A Pactum user can prove to a third party — a DAO gating voting rights, a marketplace
gating a listing — that their Trust Score exceeds some threshold, **without revealing
the score and without revealing which Stellar address is theirs**.

The proof is generated entirely in the user's browser. Nothing secret is sent to the
Pactum backend, and the backend is never told which address a given proof is about.

- Circuit: [`zk/circuits/trust_threshold.circom`](../zk/circuits/trust_threshold.circom)
- Library: [`zk/src`](../zk/src)
- Tests: [`zk/test`](../zk/test)

---

## 1. What is being proven

> "There exists an address in reputation snapshot `root` whose Trust Score is strictly
> greater than `threshold`, and I know the private data behind it — proven for context
> `contextId`."

| Signal                        | Visibility          | Meaning                                                                        |
| ----------------------------- | ------------------- | ------------------------------------------------------------------------------ |
| `root`                        | **public**          | Merkle root of the reputation snapshot the claim is made against               |
| `threshold`                   | **public**          | The bar cleared (e.g. `800`)                                                   |
| `contextId`                   | **public**          | Verifier/session binding, so a proof for one DAO is not valid at another       |
| `aboveThreshold`              | **public (output)** | Always `1` — the circuit is unsatisfiable otherwise                            |
| `score`                       | _private_           | The exact Trust Score                                                          |
| `addrHi`, `addrLo`            | _private_           | The 32-byte ed25519 public key behind the `G...` address, as two 128-bit limbs |
| `pathElements`, `pathIndices` | _private_           | The Merkle authentication path, which would otherwise identify the leaf        |

Leaking any of the private signals defeats the feature, so the split is asserted in
tests rather than left to review: `circuit.test.ts` checks that exactly four public
signals are emitted and that the score is not among them.

---

## 2. The reputation snapshot

The registry contract stores only outcome counts per address
([`contracts/registry/src/reputation.rs`](../contracts/registry/src/reputation.rs)):
`fulfilled_count`, `late_count`, `breached_count`. There was no Trust Score and no
Merkle tree before this change; both are defined here.

**Legacy Trust Score** ([`zk/src/score.ts`](../zk/src/score.ts)) — a 0..1000 integer.
This model (`legacy-contract-outcomes-v0`) summarizes only the legacy fulfilled / late /
breached counters. It is **not** the PACT-005 paid-history completion policy
(`pact-005.v1`, see [`docs/paid-history-reputation.md`](paid-history-reputation.md)):
paid receipts, refunds, split resolutions, cancellations, self-dealing exclusion,
minimum history, and repeated-counterparty limits are not represented by this score.
Keep presenting it as a legacy score and do not equate it with paid-history eligibility.

```
total = fulfilled + late + breached
score = total == 0 ? 0 : floor((fulfilled * 1000 + late * 500) / total)
```

An address with no settled commitments scores 0. Scoring an empty history as perfect
would let a freshly created address clear any threshold, which is the one failure mode
a reputation system cannot have. Integer floor division keeps the indexer and the
browser bit-identical; a single point of disagreement changes the leaf and invalidates
every proof.

**Tree** ([`zk/src/tree.ts`](../zk/src/tree.ts)) — a depth-16 Poseidon binary tree
(65,536 addresses per snapshot), one leaf per address:

```
leaf  = Poseidon(addrHi, addrLo, score)
node  = Poseidon(left, right)
```

Entries are sorted ascending by address, then padded to capacity with the empty leaf
`0`. The ordering is what lets two independent rebuilds of the same entry set agree
without the snapshot carrying explicit indices.

Poseidon rather than SHA-256/Keccak because the circuit recomputes one hash per level:
Poseidon costs a few hundred R1CS constraints, SHA-256 costs tens of thousands. At
depth 16 that is the difference between a circuit that proves in a browser tab and one
that does not. **The existing registry contract does not commit to a reputation tree at
all**, so there was no ZK-hostile hash to work around — but note the consequence in
§6: the snapshot root is currently produced by the indexer, not by the contract.

---

## 3. Browser-local proving flow (AC #3)

The privacy-critical step is **how the user obtains their Merkle path**. Asking the
backend "what is the path for `GABC…`?" would hand it the exact address the proof is
meant to hide, and would let it correlate that request with the proof it later sees.

So the backend must not answer that question. It publishes the **entire snapshot**, and
the browser derives its own path locally:

```
   Pactum indexer                      User's browser                    Verifier (DAO)
        │                                     │                                │
        │  GET /api/zk/snapshot               │                                │
        │◄────────────────────────────────────┤   (no address in the request)  │
        │  { root, depth, entries[] }         │                                │
        ├────────────────────────────────────►│                                │
        │                                     │ 1. rebuild tree locally        │
        │                                     │ 2. find own leaf index         │
        │                                     │ 3. read own path               │
        │                                     │ 4. groth16.fullProve(...)      │
        │                                     │                                │
        │                                     │  { proof, publicSignals }      │
        │                                     ├───────────────────────────────►│
        │                                     │                                │ verify
```

The snapshot response is identical for every caller, so the request itself carries no
information about who is asking. Everything after the download happens offline; the
address, the score and the path never leave the tab.

The snapshot file itself is produced by
[`zk/scripts/publish-snapshot.mjs`](../zk/scripts/publish-snapshot.mjs), which takes the
indexer's outcome counts and emits exactly the JSON shown above. Serving it over HTTP
is a one-line static route; §8 explains why that route is not in `backend/` yet.

```bash
node scripts/publish-snapshot.mjs counts.json snapshot.json
#   entries: 3 (capacity 65536)
#   root:    10104520719155325621983760922782806614057829659195131317450358052553319104185
```

```ts
import {
  buildPoseidonHash,
  buildSnapshot,
  findLeafIndex,
  merklePath,
  generateTrustThresholdProof,
} from '@pactum/zk-reputation';

// 1. Fetch the public snapshot. Note: no address is sent.
const snapshotData = await fetch('/api/zk/snapshot').then((r) => r.json());

// 2. Rebuild the tree in the browser and locate your own leaf.
const hash = await buildPoseidonHash();
const snapshot = buildSnapshot(hash, snapshotData.entries);
const index = findLeafIndex(snapshotData.entries, myAddress);
const path = merklePath(snapshot, index);

// 3. Prove. `wasm` and `zkey` are static assets fetched from any host.
const { proof, publicSignals } = await generateTrustThresholdProof(
  { address: myAddress, score: myScore, threshold: 800, contextId: 424242n, path },
  { wasm: '/zk/trust_threshold.wasm', zkey: '/zk/trust_threshold_final.zkey' },
);

// 4. Send only these two values to the DAO.
```

The user never types or uploads a secret key. The address alone is enough to build the
proof — the circuit proves knowledge of a leaf preimage, not control of the key (see
§5 for what that does and does not buy).

### Snapshot size

At depth 16 a full snapshot is at most 65,536 entries — roughly 4 MB of JSON, and the
in-browser rebuild is ~131,000 Poseidon hashes (a few seconds with the WASM backend).
For larger deployments the snapshot should be served as a compact binary and cached; a
"give me the path for my address" endpoint would be smaller but would destroy the
privacy property, so it is deliberately not offered.

### 3.1 Worker integration, consent and cancellation (PACT-148)

The flow above is packaged for the browser as a worker-backed prover. The pieces:

| Module                                                                                    | Runs in | Role                                                               |
| ----------------------------------------------------------------------------------------- | ------- | ------------------------------------------------------------------ |
| [`zk/src/localProofClient.ts`](../zk/src/localProofClient.ts)                             | page    | Consent check, device check, one worker per job, cancellation      |
| [`zk/src/proverWorker.ts`](../zk/src/proverWorker.ts)                                     | worker  | Message handler and production deps (fetch, SubtleCrypto, snarkjs) |
| [`zk/src/localProver.ts`](../zk/src/localProver.ts)                                       | worker  | The pipeline, artifact manifest, network guard, typed errors       |
| [`frontend/src/workers/zkProver.worker.ts`](../frontend/src/workers/zkProver.worker.ts)   | worker  | Vite worker entry: three lines wiring the handler to `self`        |
| [`frontend/src/lib/localReputationProof.ts`](../frontend/src/lib/localReputationProof.ts) | page    | App entry point, consent disclosure text, per-error user guidance  |

```ts
import {
  LOCAL_PROOF_CONSENT_DISCLOSURE,
  grantLocalProofConsent,
  proveTrustThresholdLocally,
} from './lib/localReputationProof';

// Show LOCAL_PROOF_CONSENT_DISCLOSURE; on the user's "Generate proof" click:
const consent = grantLocalProofConsent({ threshold: 800, contextId: daoContextId });
const controller = new AbortController(); // wire controller.abort() to a Cancel button
const { proof, publicSignals, diagnostics } = await proveTrustThresholdLocally({
  address: connectedAddress,
  threshold: 800,
  contextId: daoContextId,
  consent,
  signal: controller.signal,
  onProgress: (stage) => setStage(stage),
});
```

**Consent.** No worker is started without a `LocalProofConsent` whose
`disclosureVersion` equals `CONSENT_DISCLOSURE_VERSION`
(`pact-148.local-proof-consent.v1`). A grant is bound to one threshold and one
`contextId`, expires after 10 minutes, and is single-use per client. Changing the
disclosure text means bumping the version, which invalidates every outstanding grant.

**Cancellation.** Aborting the signal rejects the promise with `CANCELLED` at once,
posts `cancel` to the worker (which stops at the next stage boundary), and then
terminates the worker, because `groth16.fullProve` cannot be interrupted
cooperatively. Every job uses a fresh worker that is terminated when it settles, so the
address and the proving key do not outlive the job.

**No witness upload.** All worker network access goes through
`createWitnessSafeFetch`: only `GET`, no body, `credentials: 'omit'`, caller headers
dropped, and only to URLs fixed before the address is used — the manifest URL, the
snapshot URL, and the two artifact URLs the manifest names. A request with a query
string, a body, or another method is refused before it reaches the network with
`NETWORK_POLICY_VIOLATION`, and a configured snapshot/manifest URL that contains the
address is refused outright. `diagnostics.requests` lists every request made (method
and URL only), which is the in-app equivalent of the network panel.

**Artifact versioning.** `npm run build:circuit` now also writes
`build/artifact-manifest.json` (`npm run build:manifest` regenerates it alone):

```json
{
  "manifestVersion": "pactum-zk-artifacts/v1",
  "circuit": "trust_threshold",
  "circuitVersion": "1.0.0",
  "treeDepth": 16,
  "publicSignals": ["aboveThreshold", "root", "threshold", "contextId"],
  "wasm": { "url": "trust_threshold_js/trust_threshold.wasm", "sha256": "<64 hex>" },
  "zkey": { "url": "trust_threshold_final.zkey", "sha256": "<64 hex>" }
}
```

Serve it next to the artifacts; artifact URLs resolve relative to the manifest URL. The
prover accepts manifest schema `v1` and circuit `trust_threshold@1` (any `1.x.y`), and
refuses any other depth or public-signal layout. Downloaded bytes must match the pinned
SHA-256. Configure the frontend with `VITE_ZK_SNAPSHOT_URL` and
`VITE_ZK_ARTIFACT_MANIFEST_URL`; without them local proving fails with
`ARTIFACT_UNAVAILABLE` instead of guessing a location.

**Failure codes.** Every failure is a `LocalProofError` with a stable `code`. Messages
may include public values (URLs, versions, snapshot root, threshold) but never the
address, score, leaf index or path; prover exceptions, which can quote witness values,
are replaced with a fixed message.

| Code                           | When                                                                               |
| ------------------------------ | ---------------------------------------------------------------------------------- |
| `CONSENT_REQUIRED`             | No grant, wrong disclosure version, wrong claim, expired, or already used          |
| `UNSUPPORTED_DEVICE`           | Missing `Worker`, `WebAssembly`, `BigInt`, `SubtleCrypto` or `fetch`               |
| `MISSING_CREDENTIALS`          | No connected wallet, invalid address, or address not in the snapshot               |
| `UNSUPPORTED_PROTOCOL`         | Page and worker disagree on `pactum-local-prover/v1`                               |
| `UNSUPPORTED_ARTIFACT_VERSION` | Manifest schema, circuit, major version, depth or signal layout unknown            |
| `ARTIFACT_UNAVAILABLE`         | URLs not configured, or a download failed (URL and HTTP status included)           |
| `ARTIFACT_INTEGRITY`           | Malformed manifest, or artifact bytes do not match the pinned SHA-256              |
| `SNAPSHOT_INVALID`             | Malformed snapshot, wrong depth, or entries rebuild to a different root            |
| `THRESHOLD_NOT_MET`            | Score does not strictly exceed the threshold (checked before downloading the zkey) |
| `NETWORK_POLICY_VIOLATION`     | The worker attempted a request outside the download-only allowlist                 |
| `CANCELLED`                    | The caller aborted                                                                 |
| `PROVER_FAILED`                | Groth16 proving failed, or wrong number of public signals                          |
| `WORKER_FAILED`                | The worker crashed (commonly out of memory on low-end devices)                     |

**Compatibility.** Additive only: `generateTrustThresholdProof`,
`verifyTrustThresholdProof`, the snapshot format and the public-signal layout are
unchanged, and `fetchVerifiedReputation` (backend state proofs about a public address)
is untouched. The backend gains no new route; `GET /api/zk/snapshot` remains the
documented interface from §8.

---

## 4. Verification (AC #2): off-chain

Verification runs **off-chain**, via
[`verifyTrustThresholdProof`](../zk/src/verify.ts). This is one of the two options
AC #2 allows, and §6 explains why the on-chain option was not taken.

Checking the pairing equation is only half the job. A Groth16 proof asserts "these
public signals satisfy the circuit" — it says nothing about whether those signals are
the ones you care about. A verifier that calls `groth16.verify` and stops there will
accept a valid proof made against a stale root, with a threshold of `0`, or for a
different DAO. `verifyTrustThresholdProof` checks both halves:

```ts
const result = await verifyTrustThresholdProof({
  proof,
  publicSignals,
  verificationKey,
  expectedRoot: currentSnapshotRoot, // must be a snapshot you trust and consider fresh
  minThreshold: 800n, // proven threshold must be at least this
  expectedContextId: myDaoContextId, // must be bound to you
});
if (!result.valid) reject(result.reason);
```

It also refuses a proof whose `aboveThreshold` output is not `1` — belt and braces,
since the circuit already constrains it.

The same checks are available as a command, so a verifier can run one without writing
any code — [`zk/scripts/verify-proof.mjs`](../zk/scripts/verify-proof.mjs). All three
of `--root`, `--min-threshold` and `--context` are mandatory rather than optional,
because a verifier that omits them gets a green light on proofs it should refuse:

```bash
node scripts/verify-proof.mjs \
  --proof build/proof.json --public build/public.json \
  --vkey build/verification_key.json \
  --root 21410093271894211894845596911524635249692642074391825172857944299267266190964 \
  --min-threshold 800 --context 424242
# ACCEPTED
#   proven threshold: > 800
```

It exits `0` on acceptance, `1` on rejection (printing which check failed) and `2` on
bad usage.

`npm run demo` plays all three roles — indexer, browser, DAO — end to end, including a
replay attempt at a second DAO that is correctly refused.

---

## 5. Security properties

### What this achieves

- **Score secrecy.** The exact Trust Score is a private witness. A verifier learns only
  that it exceeds the threshold.
- **Address secrecy, within the snapshot.** The proof does not reveal which leaf was
  used. The anonymity set is every address in the snapshot.
- **Soundness of the comparison.** Both operands are range-checked to 32 bits with
  `Num2Bits` _before_ `GreaterThan` is applied. This is load-bearing: `GreaterThan(n)`
  works by inspecting the sign bit of `in[1] - in[0] + 2^n`, and an operand at or above
  `2^n` wraps the field modulus and can make a low score compare as high. A comparator
  applied directly to unchecked field elements is the classic soundness bug in circuits
  like this one; `circuit.test.ts` asserts that a `2^32` score is rejected.
- **Membership binding.** The score is committed inside the leaf, so a prover cannot
  keep a valid path and substitute a higher score — the leaf changes and inclusion
  fails. Tested.
- **Unsatisfiability below the threshold.** The circuit constrains `aboveThreshold === 1`
  rather than merely outputting the boolean. A circuit that only outputs it still
  produces a perfectly valid proof when the answer is `0`, and any verifier that forgets
  to read the public signal accepts it.
- **Path well-formedness.** Each `pathIndices[i]` is constrained to `{0, 1}`. An
  unconstrained direction bit would let a prover synthesise orderings that are neither
  of the two legitimate ones.
- **Context binding.** `contextId` is a public input forced into the constraint system,
  so a proof accepted by one verifier is not valid at another.

### What this does _not_ achieve

- **It does not prove control of the address.** The circuit proves knowledge of a leaf
  preimage — an address and a score. Every leaf preimage is _public_ (the snapshot is
  published), so **anyone can generate a proof for anyone else's high-scoring address.**
  This is the single most important limitation. The proof establishes "some address in
  this snapshot scores above the bar", not "_I_ am that address". Closing this requires
  proving an ed25519 signature over `contextId` inside the circuit — expensive in
  Circom — or a registration step in which the user commits `Poseidon(secret)` on-chain
  and proves knowledge of `secret`. Both are out of scope here.
- **No nullifier / no double-claim protection.** Deliberately omitted. The obvious
  construction, `nullifier = Poseidon(address, contextId)`, is _brute-forceable_: the
  set of addresses is public, so a verifier can hash every candidate against the
  published nullifier and recover exactly the address the proof was meant to hide.
  Publishing such a nullifier would defeat the whole feature. A sound nullifier needs
  the same secret-commitment machinery as the point above.
- **Anonymity is only as large as the qualifying set.** If three addresses in the
  snapshot clear 800, the proof narrows its author to those three. Verifiers should
  treat a high threshold on a small snapshot as near-identifying.
- **Snapshot freshness is the verifier's problem.** Nothing in the proof says the root
  is current. A user can keep proving against an old snapshot in which they scored well.
  Verifiers must pin `expectedRoot` to a snapshot they consider fresh; a root-with-
  expiry published on-chain would make this enforceable rather than advisory.
- **Trusted setup.** See below.
- **Unaudited.** The circuit, the tree construction and the verifier wiring have had no
  external cryptographic review. Do not use this to gate anything of value as-is.

### Trusted setup

Groth16 needs a per-circuit trusted setup. `zk/scripts/build-circuit.mjs` runs one with
**fixed, published entropy strings**, which makes local and CI builds reproducible —
and makes the resulting proving key **completely insecure for production**: the toxic
waste is in the repository, so anyone can forge a proof for any statement.

Before any real deployment: run a multi-party phase-1 ceremony (or start from a
published powers-of-tau file), run a multi-party phase-2 contribution over this
circuit's r1cs, apply a random beacon, and publish the transcript so contributors can
verify their contribution is included. The circuit is ~10k constraints, so the ceremony
is cheap; only the coordination is real work.

---

## 6. Why off-chain verification, and what on-chain would take

AC #2 allows either. Off-chain was chosen because of a curve mismatch, not because
Soroban is incapable:

- **Soroban exposes BLS12-381 only.** `soroban-sdk` 22.0.11 — the version this repo
  pins — provides `env.crypto().bls12_381()` with `g1_add`, `g1_msm`, `g2_add`,
  `g2_msm`, `pairing_check` and `Fr` arithmetic. That is _exactly_ the primitive set a
  Groth16 verifier needs, and it is genuinely usable.
- **Circom's ecosystem is BN254.** Soroban has no BN254 host functions, so an on-chain
  verifier would require moving the circuit to BLS12-381 (`circom -p bls12381`).
- **The blocker is Poseidon, not the pairing.** `circomlib`'s Poseidon round constants
  and MDS matrix were generated for the BN254 scalar field. Reusing those numbers over
  BLS12-381's field yields _a_ permutation, but not one whose security analysis carries
  over — the MDS property and the round count would have to be re-derived and
  re-justified. Shipping that quietly is precisely the "plausible-looking but silently
  insecure" outcome to avoid, so this change stays on BN254 with the standard,
  widely-reviewed parameters.

The migration path, if on-chain verification is wanted later:

1. Generate Poseidon parameters for the BLS12-381 scalar field with the reference Grain
   LFSR generator, validating the generator by reproducing circomlib's published BN254
   constants first.
2. Recompile with `circom -p bls12381`; snarkjs supports the curve
   (`powersoftau new bls12-381 …` was verified to work).
3. Write a `contracts/zk_verifier` Soroban contract implementing the Groth16 check
   `e(A, B) = e(α, β) · e(vk_x, γ) · e(C, δ)` — one `g1_msm` over the public inputs to
   build `vk_x`, then a single `pairing_check` over four pairs.
4. Budget the resource cost against Soroban's per-transaction limits before committing;
   `pairing_check` is the expensive host function here.

---

## 7. Performance

Measured on a 4-core container, depth 16, ~10k constraints:

| Step                            | Cost                                               |
| ------------------------------- | -------------------------------------------------- |
| Circuit compile + Groth16 setup | ~2 min (one-off, needs `circom`)                   |
| Proof generation                | **~1.0 s**                                         |
| Off-chain verification          | ~10 ms                                             |
| Proving key (`.zkey`)           | 6.5 MB — downloaded once by the browser, cacheable |
| Witness generator (`.wasm`)     | 2.2 MB                                             |
| Proof                           | ~800 bytes                                         |

Proving is fast enough to run inline in a browser tab without a worker, though a
verifier-facing UI should still use one to avoid blocking the main thread.

---

## 7.1 Strict verification and replay policy (PACT-149)

The base verifier (§4) checks the narrow threshold statement, the expected
root, and the context binding. `zk/src/replayPolicy.ts` adds the strict
policy layer a production verifier should run in front of it —
`verifyTrustThresholdProofStrict`:

- **Only the narrow statement.** Public signals must be exactly
  `[aboveThreshold, root, threshold, contextId]`, each a canonical decimal
  field element (no `0x`, signs, or leading zeros), `aboveThreshold` a
  boolean, and `threshold` inside the provable score range. Malformed
  signals are rejected before any pairing check, so a proof cannot smuggle
  a wider claim through signal encoding.
- **Audience/context binding.** An explicit `audience` is required and the
  proof's `contextId` must match the expected context; a proof minted for
  one audience does not verify for another.
- **Obsolete roots rejected.** The proof's root must be in the verifier's
  accepted-root set and unexpired. Unknown roots and roots past their
  expiry (superseded snapshots) fail closed, even if the proof itself is
  cryptographically valid.
- **Replay rejected.** Accepted proofs are fingerprinted (SHA-256 over the
  proof and public signals) in a `ReplayGuard`; presenting the same proof
  again — to any audience — is rejected. A *rejected* presentation does not
  burn the fingerprint, so an honest retry after fixing the context still
  works. Entries expire after a configurable TTL and the guard is
  size-capped (oldest evicted), bounding memory.

Failure modes are all fail-closed with a reason string that contains no
proof material or personal data. Operator recovery: none needed for
rejections (they are the policy working); if honest proofs are rejected as
replays after a verifier restart, the in-memory guard was reset — persist
fingerprints alongside the accepted-root set if cross-restart replay
protection is required.

Validation: `node --test zk/test/replayPolicy.test.ts` (policy layer with
an injected verifier; the pairing check itself is covered by the circuit
suite).

## 8. What is not included

- **HTTP endpoints in `backend/`.** The snapshot publisher and the verifier both ship
  as libraries plus runnable CLIs, but no Express route was added. The backend does not
  currently typecheck on `main` — `tsconfig.json` sets `moduleResolution: node`, which
  the pinned TypeScript 7 has removed, and `backend/src/routes/commitments.ts` imports
  `zod`, which is not in `backend/package.json`. Both are pre-existing and unrelated to
  this change. Adding routes on top of a package that cannot be compiled would mean
  shipping code that nobody, including CI, can verify. Wiring `GET /api/zk/snapshot`
  and `POST /api/zk/verify` is a small job once that is fixed; the request and response
  shapes are fully specified in §3 and §4.
- **A frontend proving UI.** The worker-backed prover, consent disclosure and error
  guidance exist (§3.1), but no React component renders them yet.
- **A Soroban verifier contract.** See §6 for the reasoning and the migration path.
- **A nullifier / double-claim guard.** See §5 for why a naive one is worse than none.

---

## 9. Building and testing

```bash
cd zk
npm install

# Unit tests (score, strkey, tree, verifier semantics) — no circom needed.
npm test

# Browser-local prover only: consent, cancellation, versioning, network inspection.
node --test test/localProver.test.ts

# Compile the circuit, run the Groth16 setup, write build/artifact-manifest.json.
# Needs `circom` on PATH.
npm run build:circuit

# Full circuit suite: above/below threshold, boundary, invalid path, range checks.
npm run test:circuit

# End-to-end walkthrough of the whole flow.
npm run demo
```

`circom` is not on npm. Build it from source once:

```bash
git clone --depth 1 https://github.com/iden3/circom.git
cd circom && cargo build --release && cp target/release/circom ~/.local/bin/
```

The circuit tests **skip** when `build/` is absent rather than failing, so `npm test`
works on a machine without circom. CI builds the circuit so they actually run.
