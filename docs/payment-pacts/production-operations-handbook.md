# Production operations handbook (Payment Pacts)

**Issue:** #385 / `PACT-135`
**Version:** `pact-135.v1`
**Status:** stable
**Audience:** the operator who is on call for a Payment Pacts deployment. This is the entry
point for bringing the stack up, triaging an alert, rotating a signing key, restoring from
backup, and answering a dispute.
**Policy:** no credentials, secrets, private data, or environment-specific hostnames appear in
this document. Every procedure below cites the artifact that implements it, so the handbook
cannot drift into claims the code does not support.

This handbook is an index and a decision procedure, not a second implementation. Where an
artifact already owns a procedure, this page states the entry point, the exact command, and
where the runbook continues. Where a dependency has not landed in this tree yet, the section
says so instead of describing behaviour that does not exist.

## 0. Ownership and escalation at a glance

The repository commits no pager configuration and no on-call rotation: ownership is defined by
responsibility, and the contact channel is the one published in
[`CONTRIBUTING.md`](../../CONTRIBUTING.md) (Discord) with the private advisory channel and
response targets in [`SECURITY.md`](../../SECURITY.md). Fill in the names behind each role in
your deployment's own manifest; do not put them in this file.

| Role                       | Owns                                              | First artifact to open                                                                                                                                                   | Contact                                            |
| -------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| Duty operator              | startup, alerts, first 15 minutes of any incident | sections 1, 2, 6                                                                                                                                                         | operational channel                                |
| Release maintainer         | rollback, artifact provenance, deploy decisions   | [`deploy/payment-pacts/staging/README.md`](../../deploy/payment-pacts/staging/README.md), [`docs/security/production-hardening.md`](../security/production-hardening.md) | operational channel                                |
| Security maintainer        | key compromise, credential rotation, disclosure   | [`deploy/payment-pacts/key-management.md`](../../deploy/payment-pacts/key-management.md), [`SECURITY.md`](../../SECURITY.md)                                             | private advisory, 48h ack / 72h triage / 14d patch |
| Resolver operator          | dispute freeze and allocation                     | section 5, [`packages/settlement/src/dispute.ts`](../../packages/settlement/src/dispute.ts)                                                                              | operational channel                                |
| Storage and recovery owner | backup manifests, restore drills                  | [`deploy/payment-pacts/BACKUP_AND_RECOVERY.md`](../../deploy/payment-pacts/BACKUP_AND_RECOVERY.md)                                                                       | operational channel                                |

Severity, and who must be pulled in, follows the layer matrix in [`SECURITY.md`](../../SECURITY.md):
contracts and settlement are critical, the API and indexer are high, the frontend and SDK are
low to medium. A critical-severity incident (funds at risk, authority bypass, key compromise)
pages the security maintainer immediately and in parallel with the duty operator; it does not
wait for triage.
