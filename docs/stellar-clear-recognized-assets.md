# Stellar Clear Recognized-Asset Issuer Source

This document describes the versioned recognized-asset issuer source used by
Stellar Clear warnings (issue #349). The executable source of truth is
`RECOGNIZED_ASSET_SOURCE` in
`frontend/src/lib/wallet-adapters/recognized-assets.ts`.

## What this source is

The source is a small, publicly documented, versioned allow-list of asset
identifiers that Stellar Clear can name in review warnings. It is intentionally
minimal.

**Presence in this source is not an endorsement, a safety rating, a legitimacy
claim, or a trust guarantee.** It only means the transaction's canonical asset
identifier exactly matched an entry in the published version. Absence is the
default state and is reported as "Issuer not recognized by Stellar Clear" for
classic assets with an issuer, or "Asset not recognized by Stellar Clear" for
assets without an issuer.

This source is not a custodial exchange directory and does not attempt to
identify recipients or assess recipient risk.

## Version

| Field       | Value                                                   |
| ----------- | ------------------------------------------------------- |
| Version     | `stellar-clear-recognized-assets.v1`                    |
| Updated at  | `2026-12-19`                                            |
| Source file | `frontend/src/lib/wallet-adapters/recognized-assets.ts` |

The version string is exposed as:

- `TransactionWarningReport.recognizedAssetSourceVersion`, and
- the `sourceOfTruth` of every `unknown-issuer`, `unknown-asset`, and
  `recognized-issuer` warning.

## Entry model

Each entry has:

| Field      | Meaning                                                                                                           |
| ---------- | ----------------------------------------------------------------------------------------------------------------- |
| `assetId`  | Canonical identifier: `native`, `CODE:ISSUER` for classic assets, or the `C...` contract ID. Also the lookup key. |
| `code`     | Display code such as `XLM` or `USDC`.                                                                             |
| `decimals` | Decimal places used when formatting atomic amounts.                                                               |
| `kind`     | `native`, `classic`, or `contract`.                                                                               |
| `issuer`   | `G...` issuer for classic assets; omitted for native and contract assets.                                         |

### Version 1 entries

| Canonical asset id                                         | Code | Kind     | Issuer | Decimals |
| ---------------------------------------------------------- | ---- | -------- | ------ | -------- |
| `native`                                                   | XLM  | native   | —      | 7        |
| `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` | USDC | contract | —      | 7        |

No classic asset entry is shipped in version 1. A caller may supply its own
documented `RecognizedAssetSource` to `buildTransactionWarnings` or
`buildTransactionWarningsFromEnvelope`; the supplied source's version is then
shown as the issuer warning's source of truth.

## Lookup and issuer extraction rules

- Lookups are exact canonical identifier matches. There is no partial matching
  by asset code alone, so a lookalike asset cannot inherit recognition by
  reusing a code.
- The lookup uses an own-property check, so identifiers such as `__proto__`,
  `constructor`, or `toString` never resolve through `Object.prototype`.
- For a classic asset identifier (`CODE:ISSUER`), `extractIssuerFromAssetId`
  returns the substring after the first colon when both sides are non-empty.
  `native` and contract IDs return no issuer.
- An unrecognized classic asset with an issuer produces `unknown-issuer`. An
  unrecognized asset without an issuer produces `unknown-asset`.
- A recognized entry with an issuer produces `recognized-issuer` (severity
  `info`) and always includes the no-safety-guarantee qualification.

## Change procedure

Any change to the entry set or entry fields must:

1. Be reviewed for accuracy and for the trust-and-language rules in
   [`stellar-clear-product-plan.md`](./stellar-clear-product-plan.md).
2. Bump `RECOGNIZED_ASSET_SOURCE_VERSION` (for example to
   `stellar-clear-recognized-assets.v2`). Never edit entries under an existing
   version.
3. Update `updatedAt` and the entry table in this document.
4. Update fixtures and tests so the new version and any newly recognized states
   are covered.
5. Avoid language that presents presence as approval, safety, or legitimacy.
