# Payment Pacts Backup & Projection Recovery Runbook (Issue #513)

## Recovery Targets

- **RPO (Recovery Point Objective)**: `300s` (5 minutes) via PostgreSQL WAL archiving + scheduled manifest snapshots.
- **RTO (Recovery Time Objective)**: `1800s` (30 minutes) for clean-environment restore, projection rebuild, and unsettled-funds reconciliation.

## Recoverable vs. Unrecoverable Data

| Data Category | Recoverable? | Source of Truth |
|---|---|---|
| On-chain pact escrow & settlement state | Yes (100%) | Canonical Stellar/Soroban ledger events |
| Payment projections (`pact_projections`) | Yes (100%) | Deterministic rebuild via `rebuildPaymentProjectionFromEvents` |
| Encrypted evidence blobs | Yes (if backed up + KMS key available) | Manifest-verified ciphertext blobs + KMS/vault key dependency |
| Uncommitted ephemeral UI drafts / unsent webhooks | No | Re-created by caller; never invented during recovery |
| Plaintext secrets if KMS key is destroyed | No | Cannot be recovered; rotate credentials and re-encrypt new evidence |

## Clean-Environment Restore & Rollback Procedure

1. Provision a clean database instance and verify required KMS/vault key IDs exist (never commit credentials).
2. Run `verifyAndRestoreBackup` against the backup manifest (`manifestSha256`, DB checksum, evidence blob checksums, key dependency presence). Restore fails closed on any mismatch.
3. Replay approved canonical Soroban events from the checkpoint ledger via `rebuildPaymentProjectionFromEvents`.
4. Run `reconcileUnsettledFunds` against on-chain escrow balances and verify `clean === true` before re-enabling traffic.
5. **Rollback**: Keep the pre-recovery snapshot read-only; if reconciliation reports `discrepancies`, halt worker traffic, inspect the delta, and do not switch DNS/routing until resolved.

