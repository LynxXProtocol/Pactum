# Asset and Network Configuration Policy (PACT-011 / issue #362)

This policy prevents a similarly named token or a testnet value from being
accepted as a production asset. It is enforced by
`config/networks/assets/{testnet,mainnet}.json` and
`validateAssetManifests()` / `resolveAsset()` in `config/networks/validate.mjs`.

## Canonical issuer and contract sources

Each environment has its own asset manifest. An asset is identified by its
**exact canonical id**; matching by code alone is never allowed.

| Kind           | Canonical id  | Required fields                                                           | Canonical source kind |
| -------------- | ------------- | ------------------------------------------------------------------------- | --------------------- |
| Native         | `native`      | `code: "XLM"`, `issuer: null`, `contractId: null`                         | `native-protocol`     |
| Classic        | `CODE:ISSUER` | checksummed `G...` `issuer`, `contractId: null` or checksummed `C...` SAC | `classic-issuer`      |
| Contract (SAC) | `C...`        | `contractId` equal to the key, `issuer: null`                             | `sac-contract`        |

Every entry records a `canonicalSource` (`kind` + non-empty `reference`
pointing to the authoritative source or in-repo canonical pin) and a `review`
record. The committed testnet and mainnet manifests pin:

- `native` XLM on both networks.
- Testnet USDC classic issuer
  `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5` and testnet USDC
  SAC contract
  `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`.
- Mainnet USDC classic issuer
  `GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN`.

## Separate testnet and mainnet manifests

- `config/networks/assets/testnet.json` and
  `config/networks/assets/mainnet.json` are independent documents.
- Each manifest pins its own `networkPassphrase` and `networkFingerprint`
  (SHA-256 of the passphrase) and must agree with the matching
  `config/networks/<environment>.json` deployment manifest.
- Resolution is strictly network-scoped: `resolveAsset('mainnet', id)` never
  falls back to testnet, returns `ASSET_NOT_FOUND` for an id pinned only on
  testnet, and rejects `local`/`futurenet`/unknown environments
  (`UNSUPPORTED_ASSET_ENVIRONMENT`).
- Cross-network contamination is a validation failure
  (`MAINNET_TESTNET_CONTAMINATION`): no issuer, classic asset id, or contract id
  pinned on testnet (or on a non-mainnet deployment manifest) may appear in the
  mainnet asset manifest.
- Within one network, only one canonical issuer or contract is permitted per
  `(kind, code)` pair (`DUPLICATE_ASSET_CODE`), so a lookalike `USDC:<other>`
  cannot be added alongside the canonical asset.

## Address verification procedure

Run before proposing or approving any change:

1. Normalize the candidate id to its canonical form (`native`, `CODE:ISSUER`,
   or `C...`). Do not accept whitespace, mixed case, or code-only matches.
2. Verify the StrKey checksum:
   - Issuer accounts must pass `isValidAccountId()` (56-character `G...` with
     CRC16-XMODEM checksum).
   - SAC contracts must pass `isValidContractId()` (56-character `C...` with
     CRC16-XMODEM checksum).
3. Confirm the network identity in the manifest (`networkPassphrase`,
   `networkFingerprint`) matches the environment and the deployment manifest.
4. Confirm the value does not appear in the other network's manifest or in a
   non-mainnet deployment manifest.
5. Record the authoritative source in `canonicalSource` and in `review.evidence`.
6. Run verification (must exit `0`):

   ```bash
   npm run check:manifests
   npm run test:manifests
   ```

7. Resolve the entry through `resolveAsset(environment, assetId)` and confirm
   the returned `environment`, `kind`, `issuer`, and `contractId` are the
   intended ones.

## Change approval procedure

1. Open a pull request that changes only the target environment's asset
   manifest (and tests/docs if the policy changes). Never copy an entry from the
   testnet manifest into mainnet.
2. Populate `review.status: "approved"`, `verifiedBy`, `verifiedAt` (calendar-
   valid ISO date or UTC timestamp), and `evidence` (link or repo path to the
   verification record). Mainnet entries without a complete approved review
   fail closed with `MAINNET_ASSET_UNREVIEWED`; incomplete testnet reviews fail
   with `ASSET_REVIEW_INCOMPLETE`.
3. Require maintainer review of the diff, the source reference, and the
   checksum output. Secret material (`S...` keys or secret-bearing field names)
   is rejected during validation (`SECRET_MATERIAL_DETECTED`).
4. Merge only after `npm run check:manifests` and `npm run test:manifests`
   pass in CI.

## Failure handling and rollback

- Misconfigured or malformed manifests fail closed: `resolveAsset()` throws
  `ASSET_MANIFEST_INVALID`, and the CLI exits `1` with redacted issue codes
  (`ASSET_MANIFEST_NOT_FOUND`, `ASSET_NETWORK_MISMATCH`, `INVALID_ASSET_ISSUER`,
  `INVALID_ASSET_CONTRACT_ID`, `INVALID_ASSET_ID`, `ASSET_SOURCE_INVALID`,
  `DUPLICATE_ASSET_CODE`, `MAINNET_ASSET_UNREVIEWED`,
  `ASSET_REVIEW_INCOMPLETE`, `MAINNET_TESTNET_CONTAMINATION`,
  `ASSET_NATIVE_MISSING`, `SECRET_MATERIAL_DETECTED`). Diagnostics never print
  raw manifest values for secret findings.
- Rollback is a revert of the manifest commit followed by
  `npm run check:manifests` and `npm run test:manifests`. Because manifests are
  committed and versioned, no runtime mutation or database rollback is needed.
- If a validation rule is bypassed or an incorrect entry is discovered after
  merge, revert first (fail closed) and file a follow-up PR with corrected
  evidence; do not patch an approved entry in place without a new review record.
