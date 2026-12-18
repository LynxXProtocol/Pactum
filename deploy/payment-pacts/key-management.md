# Sponsor and resolver key management (PACT-134)

Privileged signing power for Payment Pacts is split into two scoped roles,
implemented by `backend/src/kms/scopedSigning.ts`:

| Role       | May sign                            | May never sign      |
| ---------- | ----------------------------------- | ------------------- |
| `sponsor`  | `fee_sponsorship` authorizations    | dispute resolutions |
| `resolver` | `dispute_resolution` authorizations | fee sponsorship     |

Each role has its own ES256 keypair lineage. Private keys never leave the
signing service: application code and ordinary jobs receive signed,
short-lived authorization tokens; verifiers receive public JWKS only.
A token minted for one role never verifies for the other, and every
sign/verify/rotation decision is audit-logged (role, operation, key
version — never payload contents or key material).

## Where keys live

- **Local/testnet:** keypairs are generated in-process per deployment,
  exactly like the existing `KmsService` JWT signer. Restarting the
  process rotates the keys; outstanding authorizations are short-lived
  (5 minutes by default), so this is safe.
- **Production:** back the same interface with a cloud KMS/HSM signer.
  The sponsor and resolver keys must be separate KMS keys with separate
  IAM principals: the fee-sponsorship job can use only the sponsor key,
  the dispute-resolution path only the resolver key. Neither key may be
  present in frontend bundles, CI variables for unrelated jobs, or
  developer machines.

## Rotation procedure

Rotation is versioned with an overlap window (24h by default):

1. Call `rotate(role)` (or the KMS equivalent: create a new key version
   and point the signer at it). The new version immediately becomes the
   only signing key; the previous version moves to `retiring`.
2. Publish the updated public JWKS (`publicJwks(role)`) so verifiers
   accept both versions during the overlap.
3. Monitor the audit log for `verify_denied` spikes; authorizations
   signed before rotation keep verifying until the overlap ends.
4. After the overlap, the old version is `retired` automatically and
   verification against it fails closed. In KMS, schedule the old key
   version for deletion only after this point.
5. Rotate sponsor and resolver independently; rotating one never disturbs
   the other. Rotate immediately on suspected compromise, and shorten the
   overlap to zero by retiring the old version explicitly in that case —
   outstanding authorizations are short-lived, so the blast radius is
   minutes, not days.

## Unauthorized-sign behavior

- Wrong operation for the role → `SIGNING_FORBIDDEN` (403), audit
  `sign_denied`, no token issued.
- Cross-role, expired, tampered, or retired-key token →
  `SIGNING_VERIFICATION_FAILED` (403), audit `verify_denied`.
- Unknown role → `SIGNING_UNKNOWN_ROLE` (400).

These paths are covered by `backend/src/kms/scopedSigning.test.ts`
(scope separation, cross-role rejection, expiry, rotation overlap and
retirement, JWKS hygiene, audit redaction).
