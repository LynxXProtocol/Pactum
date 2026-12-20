# Holder-Bound Private Reputation Claims (Issue #516 / PACT-145)

## Narrow Claim Statement (`pactum:reputation:min-fulfilled:v1`)

> "The holder of private secret `holderSecret` corresponding to committed `holderCommitment = SHA256("pactum:holder-commit:v1|" || holderSecret || salt)` has a reputation leaf in authenticated snapshot `snapshotRoot` (version `snapshotVersion`) with `fulfilledCount >= minFulfilled` and `breachedCount <= maxBreached`, bound to `verifierChallenge` and anti-replay nullifier `claimNullifier`."

## What Remains Public vs. Private

- **Public**: `snapshotRoot`, `snapshotVersion`, `minFulfilled`, `maxBreached`, `verifierChallenge`, `claimNullifier`, `holderCommitment` (in the prototype binding), and Merkle depth.
- **Private (local to prover)**: `holderSecret`, `salt`, exact `fulfilledCount`, exact `breachedCount`, and underlying agreement terms/counterparties.

## Anonymity Limits, Recovery & Compromised-Secret Behavior

- **Anonymity limits**: The anonymity set is bounded by the number of committed holders in `snapshotRoot` meeting the requested threshold. Small snapshots or narrow thresholds shrink the effective anonymity set.
- **Compromised secret**: If `holderSecret` is leaked, an attacker can forge claims for snapshots containing the old `holderCommitment`. Recovery requires registering a new `holderCommitment` from a fresh `(holderSecret', salt')` in the next `snapshotVersion` and raising `minAcceptedSnapshotVersion` on verifiers so stale snapshots are rejected.
- **Replay protection**: Verifiers MUST supply a fresh `verifierChallenge` and track `claimNullifier` per `(verifierChallenge, snapshotVersion)`.

