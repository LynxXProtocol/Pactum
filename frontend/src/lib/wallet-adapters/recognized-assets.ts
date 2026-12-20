/**
 * Stellar Clear recognized-asset & issuer source (issue #349, version 1).
 *
 * Stellar Clear only ever shows whether an asset's issuer appears in this
 * small, versioned, publicly documented list. Appearing here is **not** an
 * endorsement, a safety rating, or a legitimacy claim — it only means the
 * entry matched a source Stellar Clear publishes and versions.
 *
 * Versioning rules:
 * - Any change to the set of entries or their fields MUST bump
 *   {@link RECOGNIZED_ASSET_SOURCE_VERSION}.
 * - The version string is surfaced verbatim as the `sourceOfTruth` of every
 *   issuer-related warning so a review page can show where the claim came from.
 * - The documented rules live in `docs/stellar-clear-product-plan.md`.
 */

/** Stable identifier for the current recognized-asset source. */
export const RECOGNIZED_ASSET_SOURCE_VERSION = 'stellar-clear-recognized-assets.v1';

export type RecognizedAssetKind = 'native' | 'classic' | 'contract';

export interface RecognizedAsset {
  /** Canonical asset identifier: `native`, `CODE:ISSUER`, or `C...` contract ID. */
  readonly assetId: string;
  /** Display code (e.g. `XLM`, `USDC`). */
  readonly code: string;
  /** Number of decimal places used when formatting atomic amounts. */
  readonly decimals: number;
  readonly kind: RecognizedAssetKind;
  /** `G...` issuer for classic assets; absent for native and contract assets. */
  readonly issuer?: string;
}

export interface RecognizedAssetSource {
  /** Version identifier; also used as the `sourceOfTruth` of issuer warnings. */
  readonly version: string;
  /** ISO date of the last change to the entry set. */
  readonly updatedAt: string;
  /** Human-readable description of what the source covers. */
  readonly description: string;
  /** Recognized assets keyed by canonical asset identifier. */
  readonly assets: Readonly<Record<string, RecognizedAsset>>;
}

/**
 * The versioned recognized-asset source shipped with Stellar Clear.
 *
 * This is intentionally minimal: it names only assets Stellar Clear can label,
 * and it never labels them safe. Absence from this list is the default state and
 * is reported as "not recognized by Stellar Clear".
 */
export const RECOGNIZED_ASSET_SOURCE: RecognizedAssetSource = Object.freeze({
  version: RECOGNIZED_ASSET_SOURCE_VERSION,
  updatedAt: '2026-12-19',
  description:
    'Minimal, versioned list of asset issuers Stellar Clear can name. Presence is not an endorsement or a safety guarantee.',
  assets: Object.freeze({
    native: Object.freeze({
      assetId: 'native',
      code: 'XLM',
      decimals: 7,
      kind: 'native' as const,
    }),
    CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA: Object.freeze({
      assetId: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
      code: 'USDC',
      decimals: 7,
      kind: 'contract' as const,
    }),
  }),
});

/**
 * Look up a recognized asset by canonical identifier.
 *
 * Uses an own-property check so identifiers such as `constructor` or
 * `__proto__` can never resolve through `Object.prototype`.
 */
export function resolveRecognizedAsset(
  assetId: string,
  source: RecognizedAssetSource = RECOGNIZED_ASSET_SOURCE,
): RecognizedAsset | undefined {
  if (!Object.prototype.hasOwnProperty.call(source.assets, assetId)) {
    return undefined;
  }
  return source.assets[assetId];
}

/**
 * Extract the `G...` issuer from a classic asset identifier (`CODE:ISSUER`).
 * Returns `undefined` for `native`, contract IDs, and malformed identifiers.
 */
export function extractIssuerFromAssetId(assetId: string): string | undefined {
  const separator = assetId.indexOf(':');
  if (separator <= 0 || separator === assetId.length - 1) return undefined;
  const issuer = assetId.slice(separator + 1);
  return issuer.length > 0 ? issuer : undefined;
}
