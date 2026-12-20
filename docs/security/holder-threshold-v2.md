# Holder threshold proof v2

## Statement and wire format

The prover knows nonzero field elements `holderSecret` and `salt` opening the
public holder commitment. A leaf for that commitment, the private fulfilled
and breached counts, and the public snapshot version belongs to the specified
depth-16 Poseidon root. The counts are unsigned 32-bit integers and satisfy
`fulfilled >= minFulfilled` and `breached <= maxBreached`.

The circuit uses BN254 Poseidon with domain tags 14701 (holder), 14702 (leaf)
and 14703 (nullifier). The leaf inputs are tag, holder commitment, fulfilled,
breached and version. Internal nodes hash their ordered children with Poseidon(2).
The nullifier hashes the tag, secret, salt, version and context ID. Public signals
are ordered as `claimNullifier, root, snapshotVersion, holderCommitment,
minFulfilled, maxBreached, contextId`. The holder commitment is public and
linkable across claims. Counts, secret, salt and path remain private.

This is a new version. The SHA-256 prototype in #516 and the existing public
score circuit have different statements and roots. Their proofs, keys and
snapshots cannot be substituted for v2 artifacts.

## Authority and replay boundary

The verifier must obtain the root and exact version from the authenticated
snapshot authority defined by PACT-146 (#517), check its freshness and schema,
and establish the holder commitment through its authorized enrollment flow.
The deterministic fixture in the integration test supplies synthetic values
only. It establishes no production root authority.

Use `deriveHolderContextV2` with verifier-owned network, registry, eligibility
definition, root, version, thresholds and a fresh unpredictable session nonce.
The verifier passes the resulting context and exact policy to
`verifyHolderThresholdV2` with a pinned, reviewed v2 verification key. Never
accept a key, policy, root or session nonce solely because a prover supplied it.

The verifier calls `consumeNullifier` only after cryptographic verification.
Implement it as an atomic, durable insert-if-absent for the context and
nullifier across all verifier instances. A failed or unavailable store rejects
the claim. Couple any granted benefit to that same durable transaction or an
idempotent outbox. Retain consumption records for the entire session lifetime.
Session issuance and expiry, revocation, snapshot freshness and enrollment
remain responsibilities of the integrating authority.

Generate secret and salt with a cryptographically secure random source, keep
them local and never log witness values. Field nonzero checks cannot establish
entropy. A stolen opening permits impersonation until the holder is re-enrolled
and old snapshots are rejected. Public commitments, roots, thresholds and
session timing can reduce anonymity.

## Validation and artifacts

With the repository dependencies installed and Circom 2.2.x on PATH, run

```sh
node --test zk/test/holder-threshold-v2.test.ts
npm --prefix zk run test:holder-threshold-v2
```

The second command compiles the depth-16 circuit and a depth-2 test fixture,
creates disposable local test keys, prints circuit hashes and runs real
Groth16 verification plus hostile witness, policy mismatch, malformed proof
and concurrent replay tests. Set `CIRCOM_BIN` to select a compiler and
`HOLDER_V2_KEEP_ARTIFACTS=1` to retain test outputs for inspection.

The test ceremony and fixture keys are unsuitable for deployment. Production
requires reviewed circuit parameters, an independently verified ceremony and
pinned artifact hashes, an approved snapshot authority, and a durable replay
store. Do not enable production verification until those gates are met.

## Recovery

Disable v2 acceptance if authority, key integrity or replay storage is in doubt.
Rotate affected holder commitments and publish a fresh authenticated snapshot
when an opening is compromised. Revoke compromised keys and pin a reviewed new
circuit version before resuming. Existing v1 callers remain unchanged.

### Recorded local validation

Circom 2.2.2 (circom2 0.2.22), circomlib 2.0.5 and snarkjs 0.8.0,
using default compiler optimization, produced these SHA-256 values.

- Depth-16 R1CS: `f440c41449136f915da81ed4f999cab3c89d229b4ca7d98f57396b566810e764`
- Depth-16 WASM: `49e5a0712cc8214df9fa6d65a88c20b25bf23cddcaf0f57d2d3c07406acaa256`
- Depth-2 fixture R1CS: `7587478353686ac313ad52f58eaad438755ab2e3b69364b0d24bf05c3af3a688`

These identify the locally tested compilation, not approved deployment
artifacts. Different compiler versions or flags may produce different hashes.
The full Groth16 round trip uses the depth-2 fixture; the depth-16 circuit is
compiled and exercised through witness generation.
