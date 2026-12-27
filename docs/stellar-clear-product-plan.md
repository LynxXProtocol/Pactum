# Stellar Clear Product Plan — Trust & Language Rules

This document is the source of truth for what Stellar Clear may claim when it
explains or reviews a Stellar transaction. It covers the transaction explanation
model (issue #348) and the transparent warning layer (issue #349), and it is
referenced by the warning engine and review page.

## Product purpose

Stellar Clear helps a person see what a transaction asks them to authorize before
any wallet signs or submits it. A transaction can decode correctly and still
contain details a person should review carefully: an issuer Stellar Clear does
not recognize, an expired envelope, a missing expiry, a network mismatch, an
operation that cannot be explained, or a memo requirement that could not be
verified.

Stellar Clear **describes observations**. It does not decide whether a
transaction is safe, legitimate, or worth signing.

## Out of scope

- Claiming that any recipient, issuer, asset, or transaction is legitimate,
  safe, trusted, or guaranteed.
- Financial advice or recommendations to buy, sell, invest, sign, or submit.
- Automatically blocking, signing, or submitting transactions.
- A custodial exchange directory, recipient-risk score, or full recipient-risk
  service.

## Trust and language rules

1. **No safety guarantee.** Never describe an asset, issuer, recipient, or
   transaction as "safe", "legitimate", "trusted", "guaranteed", "risk-free",
   or "verified as" anything.
2. **Recognition is not endorsement.** Matching the recognized-asset issuer
   source means only that Stellar Clear can name the entry. The UI must say
   "recognized by Stellar Clear" and never "safe" or "approved".
3. **No financial advice.** Warnings state what was observed and what Stellar
   Clear could not verify. They do not recommend a course of action.
4. **Show the source of truth.** Every warning carries a non-empty
   `sourceOfTruth`: a versioned source identifier, an envelope field, a
   decoder bound, a supplier declaration, or the selected network setting.
5. **Separate observation from uncertainty.** When Stellar Clear cannot verify
   something, say so plainly and explain the consequence without predicting or
   guaranteeing an outcome.
6. **No silent action.** The review page is presentational. It does not block,
   sign, submit, or auto-approve anything.

### Approved uncertainty language

These strings are defined in `UNCERTAINTY_LANGUAGE` in
`frontend/src/lib/wallet-adapters/transaction-warnings.ts` and must be reused
verbatim rather than paraphrased into softer or stronger wording.

| Situation                                                                       | Approved wording                                                                                                              |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Issuer appears in the recognized-asset issuer source                            | `Issuer recognized by Stellar Clear`                                                                                          |
| Classic asset issuer is not in the recognized-asset issuer source               | `Issuer not recognized by Stellar Clear`                                                                                      |
| Asset identifier is not in the recognized-asset issuer source and has no issuer | `Asset not recognized by Stellar Clear`                                                                                       |
| Global qualification attached to issuer/asset/operation warnings                | `Stellar Clear does not provide any safety, legitimacy, or trust guarantee for any asset, issuer, recipient, or transaction.` |

Unknown classic issuers must use `Issuer not recognized by Stellar Clear`.
Unknown contract assets or assets without an issuer must use
`Asset not recognized by Stellar Clear`. Neither warning may be shortened to
"unknown asset" alone or rephrased as a risk score.

### Memo language

Memo guidance must distinguish two separate facts:

- **Known requirement (`status: 'known'`)** — a supplied configuration or
  recipient-service source _declares_ that a memo is required. Stellar Clear
  reports the declaration as supplied and states that it has **not
  independently verified** the requirement. If a memo is present, Stellar Clear
  may say the transaction includes a memo of a given type, but must also say it
  has not verified whether that memo satisfies the requirement.
- **Unverified requirement (`status: 'unverified'` or no declaration)** —
  Stellar Clear states that it **could not verify** whether the recipient
  requires a memo, and that a missing or incorrect required memo may prevent
  funds from reaching the intended recipient.

Memo messaging must never say or imply that a memo is "verified", "valid",
"correct", or "accepted by the recipient".

### Timing, network, and decode language

- **Expired envelope** — show the expiry timestamp from the envelope time bounds
  and state that the Stellar network rejects expired transactions.
- **Missing or unusable expiry** — state that Stellar Clear cannot determine
  when the transaction expires and cannot verify how long it remains valid. Do
  not tell the person to treat it as valid.
- **Network mismatch** — state which network the transaction was prepared for,
  which network is currently selected, and that a transaction prepared for one
  Stellar network is not valid on another.
- **Unsupported network** — state that the network is not supported and that the
  transaction effects cannot be reviewed here.
- **Malformed, oversized, or excessive operations** — state what could not be
  decoded or reviewed. Malformed and oversized warnings say not to sign a
  transaction that cannot be reviewed. Excessive-operation warnings direct the
  person to review the full transaction in a wallet that lists every operation.
- **Unsupported operations** — state that Stellar Clear cannot verify the
  operation's effects and include the no-safety-guarantee qualification.

## Recognized-asset issuer source

The recognized-asset issuer source is implemented in
`frontend/src/lib/wallet-adapters/recognized-assets.ts` and documented in
[`stellar-clear-recognized-assets.md`](./stellar-clear-recognized-assets.md).

- Current version: `stellar-clear-recognized-assets.v1`.
- The version identifier is surfaced verbatim as `sourceOfTruth` on every
  issuer/asset warning and in `TransactionWarningReport.recognizedAssetSourceVersion`.
- Any change to entries or fields must bump the version and update the
  documented entry table.
- Lookups match the exact canonical asset identifier (`native`, `CODE:ISSUER`,
  or contract ID) as an own property; there is no fuzzy code-only matching.
- Presence means "Stellar Clear can name this entry", never "this asset is
  safe".

## Warning catalog

The warning model version is `stellar-clear-transaction-warnings.v1`. Warning
identifiers are stable and are listed in `TRANSACTION_WARNING_IDS`; new states
add a new identifier instead of repurposing an existing one.

| Warning id                    | Default severity                             | Trigger                                                                     | Source of truth                                                          |
| ----------------------------- | -------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `malformed-transaction`       | critical                                     | Envelope cannot be decoded or is truncated                                  | Stellar Clear decoder                                                    |
| `oversized-transaction`       | critical                                     | Envelope exceeds decode size bound                                          | Stellar Clear decode bounds                                              |
| `too-many-operations`         | warning                                      | Operation count exceeds review bound                                        | Stellar Clear decode bounds                                              |
| `unsupported-network`         | critical                                     | Transaction targets an unsupported network                                  | Stellar Clear supported network list                                     |
| `network-mismatch`            | critical                                     | Prepared network differs from the selected network                          | Selected network setting                                                 |
| `expired-transaction`         | critical                                     | Envelope `maxTime` is in the past                                           | Stellar transaction envelope time bounds                                 |
| `missing-time-bounds`         | warning                                      | No usable `maxTime` in the envelope time bounds                             | Stellar transaction envelope time bounds                                 |
| `unsupported-operation`       | warning                                      | Operation kind or host function cannot be explained                         | Stellar / Soroban operation decoder                                      |
| `unknown-issuer`              | warning                                      | Classic asset issuer is not in the recognized-asset issuer source           | Recognized-asset source version                                          |
| `unknown-asset`               | warning                                      | Asset identifier is not in the recognized-asset issuer source               | Recognized-asset source version                                          |
| `recognized-issuer`           | info                                         | Classic asset issuer appears in the supplied recognized-asset issuer source | Recognized-asset source version                                          |
| `memo-requirement-known`      | warning when memo missing, info when present | A supplied source declares a memo requirement                               | Supplied declaration source (or `Supplied memo requirement declaration`) |
| `memo-requirement-unverified` | info                                         | No memo requirement source was supplied                                     | `Memo requirement (unverified)`                                          |

Every warning object returned by `buildTransactionWarnings`,
`buildTransactionWarningsForError`, or `buildTransactionWarningsFromEnvelope`
contains `id`, `severity`, `headline`, `explanation`, and `sourceOfTruth`, plus
optional `operationIndex` and `assetId` when the warning is scoped.

## Review page rendering contract

`frontend/src/features/stellar-clear/TransactionReviewPage.tsx` renders a
`TransactionWarningReport` consistently:

- Every card exposes `data-warning-id` and `data-severity`.
- Severity is shown as text (`Critical`, `Warning`, `Information`), never by
  colour alone.
- Each card shows the headline, explanation, and source of truth, plus asset
  identifier and operation index when present.
- An empty report shows an explicit no-warning state that still states it is
  not a safety or legitimacy guarantee.
- A persistent disclaimer states that warnings are not financial advice, do not
  guarantee safety or legitimacy, and that Stellar Clear does not block, sign,
  or submit transactions.
- The page renders no signing, submission, or blocking controls.

## Fixtures and coverage

- Deterministic fixtures for every warning state live in
  `frontend/src/features/stellar-clear/fixtures.ts` and are generated through
  the real warning builder.
- UI tests in
  `frontend/src/features/stellar-clear/TransactionReviewPage.test.tsx` render
  every fixture and assert the stable identifier, severity text, headline,
  explanation fragments, source of truth, optional asset/operation context, and
  understandable copy.
- Unit tests in
  `frontend/src/lib/wallet-adapters/transaction-warnings.test.ts` cover every
  warning state, the recognized-asset issuer source, deterministic reports, and
  language guards.

## Security and language review record

- **Review date:** 2026-12-19
- **Scope:** every warning identifier in `TRANSACTION_WARNING_IDS`, both
  known-memo outcomes, the unverified-memo state, recognised/unknown issuer and
  asset states, and the review page disclaimer.
- **Result:** Passed. No warning headline or explanation is phrased as
  financial advice, a recommendation, or a safety/legitimacy/trust guarantee.
  Unknown assets and issuers use the approved uncertainty language, and the
  memo copy distinguishes supplied declarations from independently verified
  facts. Automated tests fail if affirmative safety or advice wording is
  introduced.
