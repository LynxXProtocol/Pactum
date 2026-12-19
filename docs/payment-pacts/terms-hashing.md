# Immutable pact terms hashing and version comparison

**Contract version:** `pact-terms.v1` (issue #429 / PACT-078)

Both parties to a Payment Pact agree to one canonical document. The digest is
computed only from the supported terms schema:

- `title`
- `description`
- `amountMinor`
- `currency`
- `dueAt`
- optional `metadata` (string, finite number, or boolean values)

Unknown fields, non-finite numbers, invalid addresses and malformed timestamps
are rejected before hashing. Object and metadata keys are sorted, and `dueAt`
is normalised to a UTC ISO-8601 instant. Omitted metadata and `{}` hash
identically.

## Hash encoding

```
sha256(JSON.stringify({
  domain: "pactum.payment-pact.terms",
  version: "pact-terms.v1",
  terms: canonicalTerms
}))
```

The lowercase hex digest is stored in `terms_hash` alongside
`terms_hash_version`. Domain and version separation prevents a terms digest
from being confused with delivery, wallet, policy or other protocol digests,
and lets a future schema change introduce a new version rather than silently
reinterpreting old digests. Unknown versions fail closed.

### Compatibility

Rows written before this contract have no `terms_hash_version` column value.
They are verified with the previous canonical JSON hash only for compatibility;
all new versions, invitations and acceptances are written as `pact-terms.v1`.
The additive migration is `backend/src/db/migrations/014_pact_terms_immutability.sql`.

## Version comparison

`GET /pacts/:pactId/versions/compare?from=1&to=2` (aliases `fromVersion` /
`toVersion`; also mounted under `/api/pacts`) is available to the seller,
buyer and configured resolver only. It returns:

- `termsHashEqual` and `storedTermsHashEqual` for canonical and stored digests;
- `changes` with `field`, `kind`, `material`, `before` and `after`;
- `partyChanges` for `seller`, `buyer` and `resolver` snapshots;
- `materialChange`, true when amount, asset/currency, deadline or a party
  changed;
- `identical`, true only when the canonical terms and party snapshots match.

Malformed version query parameters return `400`, unauthorized callers `403`,
missing pacts or versions `404`, and a stored document whose digest no longer
matches its frozen snapshot `409 TERMS_HASH_MISMATCH` or `409 PARTIES_CHANGED`.

## Acceptance invariants

Accepting an invitation verifies the invitation digest, the pinned version
digest, the current draft digest, canonical term equality and the party snapshot
before freezing the version. After acceptance, edits to amount, currency,
deadline, parties or resolver are rejected with `409 PACT_FROZEN`; changing a
party in a draft also invalidates invitations issued against the old snapshot.
Errors and logs never include raw invitation tokens or private terms payloads.
