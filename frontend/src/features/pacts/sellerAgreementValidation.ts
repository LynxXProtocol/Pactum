/**
 * Pure validation, decimal minor-unit parsing, Stellar address / secret-key guards,
 * `pact-terms.v1` canonical terms digest computation, and share-link helpers (PACT-094 / #502).
 */
import { canonicalSerialize, formatTokenAmount, sha256Hex } from './canonicalIntent';
import type {
  CurrencyConfig,
  PactTermsDto,
  SellerAgreementFormValues,
  SellerCanonicalIntent,
  SellerFieldErrors,
  SellerIntentAction,
  SellerInvitationSummary,
  SellerPactRecord,
  SupportedCurrency,
  ValidatedSellerTerms,
} from './sellerAgreementTypes';

export const PACT_TERMS_HASH_DOMAIN = 'pactum.payment-pact.terms' as const;
export const PACT_TERMS_HASH_VERSION = 'pact-terms.v1' as const;
export const SELLER_INTENT_VERSION = 'pact-094.intent.v1' as const;

export const STELLAR_PUBLIC_ADDRESS_RE = /^G[A-Z2-7]{55}$/;
const STELLAR_SECRET_SEED_RE = /\bS[A-Z2-7]{55}\b/i;

export const MAX_TITLE_LENGTH = 200;
export const MAX_DESCRIPTION_LENGTH = 4000;
export const MIN_INVITATION_EXPIRY_SECONDS = 60;
export const MAX_INVITATION_EXPIRY_SECONDS = 60 * 60 * 24 * 30; // 30 days

export const SUPPORTED_CURRENCIES: readonly CurrencyConfig[] = [
  { code: 'XLM', label: 'XLM (Stellar Lumens)', decimals: 7 },
  { code: 'USDC', label: 'USDC (Stellar Asset)', decimals: 7 },
  { code: 'EURC', label: 'EURC (Stellar Asset)', decimals: 7 },
] as const;

export const INVITATION_EXPIRY_OPTIONS: readonly { label: string; seconds: number }[] = [
  { label: '1 hour', seconds: 3600 },
  { label: '24 hours', seconds: 86400 },
  { label: '7 days', seconds: 604800 },
  { label: '30 days', seconds: 2592000 },
] as const;

export function getCurrencyConfig(code: SupportedCurrency): CurrencyConfig {
  return SUPPORTED_CURRENCIES.find((entry) => entry.code === code) ?? SUPPORTED_CURRENCIES[0];
}

export function normalizeStellarInput(value: string): string {
  return value.trim().toUpperCase();
}

export function containsSecretSeed(value: string): boolean {
  return STELLAR_SECRET_SEED_RE.test(value.trim());
}

export function isValidStellarPublicAddress(value: string): boolean {
  return STELLAR_PUBLIC_ADDRESS_RE.test(normalizeStellarInput(value));
}

export function truncateSellerAddress(address: string | null | undefined): string {
  if (!address) return 'Not assigned';
  return address.length > 14 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
}

/**
 * Converts a decimal amount string into integer minor units using `bigint` arithmetic
 * without floating-point precision loss, rejecting out-of-range values above `MAX_SAFE_INTEGER`.
 */
export function parseDecimalToMinorUnits(
  rawAmount: string,
  decimals: number,
): { ok: true; minorBigInt: bigint; minorSafeInt: number } | { ok: false; error: string } {
  const trimmed = rawAmount.trim();
  if (!trimmed) {
    return { ok: false, error: 'Enter an agreement amount.' };
  }
  if (trimmed.startsWith('-')) {
    return { ok: false, error: 'Amount must be greater than zero.' };
  }
  const match = /^(\d+)(?:\.(\d*))?$/.exec(trimmed);
  if (!match) {
    return { ok: false, error: 'Enter a valid decimal number (for example 250 or 250.50).' };
  }

  const wholePart = match[1];
  const fracPart = match[2] ?? '';
  if (fracPart.length > decimals) {
    return {
      ok: false,
      error: `Use at most ${decimals} decimal places for this asset.`,
    };
  }

  const paddedFrac = fracPart.padEnd(decimals, '0');
  const combined = BigInt(`${wholePart}${paddedFrac}`);
  if (combined <= 0n) {
    return { ok: false, error: 'Amount must be greater than zero.' };
  }
  if (combined > BigInt(Number.MAX_SAFE_INTEGER)) {
    return {
      ok: false,
      error: 'Amount exceeds the maximum supported safe integer precision.',
    };
  }

  return {
    ok: true,
    minorBigInt: combined,
    minorSafeInt: Number(combined),
  };
}

export function formatMinorAmount(amountMinor: number | bigint, currency: string): string {
  const cfg = SUPPORTED_CURRENCIES.find((c) => c.code === currency);
  const decimals = cfg?.decimals ?? 7;
  const minor = typeof amountMinor === 'bigint' ? amountMinor : BigInt(amountMinor);
  return `${formatTokenAmount(minor, decimals)} ${currency}`;
}

/** Formats a UTC timestamp into `YYYY-MM-DDTHH:mm` in local browser time for HTML datetime-local inputs. */
export function toDateTimeLocalValue(timestampMs: number): string {
  const date = new Date(timestampMs);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function parseDateInputToMs(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

export function createDefaultSellerFormValues(nowMs = Date.now()): SellerAgreementFormValues {
  const dueMs = nowMs + 7 * 24 * 60 * 60 * 1000;
  const reviewMs = dueMs + 3 * 24 * 60 * 60 * 1000;
  return {
    title: '',
    description: '',
    amount: '',
    currency: 'XLM',
    dueAtInput: toDateTimeLocalValue(dueMs),
    reviewAtInput: toDateTimeLocalValue(reviewMs),
    intendedBuyer: '',
    resolver: '',
    invitationExpirySeconds: 86400,
  };
}

export function validateSellerAgreementForm(
  values: SellerAgreementFormValues,
  sellerAddress: string | null,
  nowMs = Date.now(),
): { ok: true; validated: ValidatedSellerTerms } | { ok: false; errors: SellerFieldErrors } {
  const errors: SellerFieldErrors = {};

  const title = values.title.trim();
  if (!title) {
    errors.title = 'Enter a deliverable title.';
  } else if (title.length > MAX_TITLE_LENGTH) {
    errors.title = `Deliverable title must be ${MAX_TITLE_LENGTH} characters or fewer.`;
  } else if (containsSecretSeed(title)) {
    errors.title = 'Secret keys must never be entered in agreement terms.';
  }

  const description = values.description.trim();
  if (!description) {
    errors.description = 'Describe the deliverable scope and acceptance criteria.';
  } else if (description.length > MAX_DESCRIPTION_LENGTH) {
    errors.description = `Scope summary must be ${MAX_DESCRIPTION_LENGTH} characters or fewer.`;
  } else if (containsSecretSeed(description)) {
    errors.description = 'Secret keys must never be entered in agreement scope.';
  }

  const currencyCfg = getCurrencyConfig(values.currency);
  const parsedAmount = parseDecimalToMinorUnits(values.amount, currencyCfg.decimals);
  if (!parsedAmount.ok) {
    errors.amount = parsedAmount.error;
  }

  const dueAtMs = parseDateInputToMs(values.dueAtInput);
  if (dueAtMs === null) {
    errors.dueAtInput = 'Select a valid delivery due date.';
  } else if (dueAtMs <= nowMs) {
    errors.dueAtInput = 'Delivery due date must be in the future.';
  }

  const reviewAtMs = parseDateInputToMs(values.reviewAtInput);
  if (reviewAtMs === null) {
    errors.reviewAtInput = 'Select a valid buyer review date.';
  } else if (dueAtMs !== null && reviewAtMs < dueAtMs) {
    errors.reviewAtInput = 'Review date cannot be earlier than the delivery due date.';
  } else if (reviewAtMs <= nowMs) {
    errors.reviewAtInput = 'Review date must be in the future.';
  }

  const normalizedSeller = sellerAddress ? normalizeStellarInput(sellerAddress) : null;
  const rawBuyer = values.intendedBuyer.trim();
  let intendedBuyer: string | null = null;
  if (rawBuyer.length > 0) {
    if (containsSecretSeed(rawBuyer)) {
      errors.intendedBuyer = 'Do not paste a secret seed (`S...`). Only a public `G...` address is allowed.';
    } else if (!isValidStellarPublicAddress(rawBuyer)) {
      errors.intendedBuyer = 'Buyer address must be a 56-character Stellar public key starting with G.';
    } else {
      intendedBuyer = normalizeStellarInput(rawBuyer);
      if (normalizedSeller && intendedBuyer === normalizedSeller) {
        errors.intendedBuyer = 'Buyer address cannot match your seller address.';
      }
    }
  }

  const rawResolver = values.resolver.trim();
  let resolver: string | null = null;
  if (rawResolver.length > 0) {
    if (containsSecretSeed(rawResolver)) {
      errors.resolver = 'Do not paste a secret seed (`S...`). Only a public `G...` address is allowed.';
    } else if (!isValidStellarPublicAddress(rawResolver)) {
      errors.resolver = 'Resolver address must be a 56-character Stellar public key starting with G.';
    } else {
      resolver = normalizeStellarInput(rawResolver);
      if (normalizedSeller && resolver === normalizedSeller) {
        errors.resolver = 'Resolver cannot be the seller address.';
      } else if (intendedBuyer && resolver === intendedBuyer) {
        errors.resolver = 'Resolver must be independent of the buyer address.';
      }
    }
  }

  if (
    !Number.isInteger(values.invitationExpirySeconds) ||
    values.invitationExpirySeconds < MIN_INVITATION_EXPIRY_SECONDS ||
    values.invitationExpirySeconds > MAX_INVITATION_EXPIRY_SECONDS
  ) {
    errors.invitationExpirySeconds = 'Share-link expiry must be between 1 minute and 30 days.';
  }

  if (Object.keys(errors).length > 0 || !parsedAmount.ok || dueAtMs === null || reviewAtMs === null) {
    return { ok: false, errors };
  }

  const dueAtIso = new Date(dueAtMs).toISOString();
  const reviewAtIso = new Date(reviewAtMs).toISOString();
  const reviewWindowHours = Math.max(0, Math.round((reviewAtMs - dueAtMs) / (60 * 60 * 1000)));

  const metadata: Record<string, string | number | boolean> = {
    decimals: currencyCfg.decimals,
    publicSummaryOnly: true,
    reviewAt: reviewAtIso,
    reviewWindowHours,
  };

  const terms: PactTermsDto = {
    title,
    description,
    amountMinor: parsedAmount.minorSafeInt,
    currency: currencyCfg.code,
    dueAt: dueAtIso,
    metadata,
  };

  return {
    ok: true,
    validated: {
      terms,
      amountMinorBigInt: parsedAmount.minorBigInt,
      formattedAmount: formatMinorAmount(parsedAmount.minorBigInt, currencyCfg.code),
      dueAtIso,
      reviewAtIso,
      resolver,
      intendedBuyer,
      invitationExpirySeconds: values.invitationExpirySeconds,
    },
  };
}

function normalizeMetadataForHash(
  metadata: PactTermsDto['metadata'],
): Record<string, string | number | boolean> {
  if (!metadata) return {};
  const out: Record<string, string | number | boolean> = {};
  for (const key of Object.keys(metadata).sort()) {
    const val = metadata[key];
    if (val !== undefined) {
      out[key] = val;
    }
  }
  return out;
}

/**
 * Computes the canonical `pact-terms.v1` SHA-256 hex digest matching `backend/src/routes/pacts/terms.ts`
 * byte-for-byte so sellers can verify the draft digest before publishing or sharing.
 */
export async function computeClientTermsHash(terms: PactTermsDto): Promise<string> {
  const dueAtIso = new Date(Date.parse(terms.dueAt)).toISOString();
  const payload = {
    domain: PACT_TERMS_HASH_DOMAIN,
    version: PACT_TERMS_HASH_VERSION,
    terms: {
      title: terms.title,
      description: terms.description,
      amountMinor: terms.amountMinor,
      currency: terms.currency,
      dueAt: dueAtIso,
      metadata: normalizeMetadataForHash(terms.metadata),
    },
  };
  return sha256Hex(JSON.stringify(payload));
}

/**
 * Builds a share URL placing both `terms` digest and secret one-time `invite` token in the fragment.
 * Browsers never transmit URL fragments in HTTP requests or referrer paths.
 */
export function buildSellerShareUrl(
  origin: string,
  pactId: string,
  termsHash: string,
  rawToken: string,
): string {
  const base = (origin || 'https://pactum.invalid').replace(/\/+$/, '');
  const encodedId = encodeURIComponent(pactId);
  return `${base}/pay/${encodedId}#terms=${encodeURIComponent(termsHash)}&invite=${encodeURIComponent(rawToken)}`;
}

export type InvitationLifecycleStatus = 'active' | 'revoked' | 'expired' | 'accepted' | 'parties_changed';

export function deriveInvitationStatus(
  invitation: SellerInvitationSummary,
  pact: SellerPactRecord | null,
  nowMs = Date.now(),
): InvitationLifecycleStatus {
  if (invitation.acceptedAt) return 'accepted';
  if (invitation.revokedAt) return 'revoked';
  if (Date.parse(invitation.expiresAt) <= nowMs) return 'expired';
  if (pact) {
    if (invitation.version !== pact.currentVersion || invitation.termsHash !== pact.termsHash) {
      return 'parties_changed';
    }
    if (
      invitation.parties &&
      (invitation.parties.seller !== pact.seller ||
        invitation.parties.buyer !== pact.buyer ||
        invitation.parties.resolver !== pact.resolver)
    ) {
      return 'parties_changed';
    }
  }
  return 'active';
}

export async function buildSellerCanonicalIntent(input: {
  action: SellerIntentAction;
  signerAddress: string;
  networkLabel: string;
  pactId: string | null;
  pactVersion: number | null;
  validated: ValidatedSellerTerms;
  termsHash: string;
  invitationId?: string | null;
  expiresInSeconds?: number | null;
  warnings?: readonly string[];
}): Promise<SellerCanonicalIntent> {
  const actionLabels: Record<SellerIntentAction, string> = {
    CREATE_DRAFT: 'Create seller agreement draft',
    UPDATE_DRAFT: 'Update draft terms (creates new version)',
    ISSUE_SHARE_LINK: 'Create revocable share link',
    REVOKE_SHARE_LINK: 'Revoke share link',
    UPDATE_RESOLVER: 'Update draft resolver',
  };

  const basePayload = {
    version: SELLER_INTENT_VERSION,
    action: input.action,
    actionLabel: actionLabels[input.action],
    signerAddress: normalizeStellarInput(input.signerAddress),
    networkLabel: input.networkLabel,
    pactId: input.pactId,
    pactVersion: input.pactVersion,
    title: input.validated.terms.title,
    amountFormatted: input.validated.formattedAmount,
    currency: input.validated.terms.currency,
    amountMinor: input.validated.amountMinorBigInt.toString(),
    dueAtIso: input.validated.dueAtIso,
    reviewAtIso: input.validated.reviewAtIso,
    intendedBuyer: input.validated.intendedBuyer,
    resolver: input.validated.resolver,
    termsHash: input.termsHash,
    invitationId: input.invitationId ?? null,
    expiresInSeconds: input.expiresInSeconds ?? null,
  };

  const intentDigest = await sha256Hex(canonicalSerialize(basePayload));
  return {
    ...basePayload,
    warnings: input.warnings ?? [],
    intentDigest,
  };
}

export function formValuesFromPactRecord(pact: SellerPactRecord): SellerAgreementFormValues {
  const cfg = SUPPORTED_CURRENCIES.find((c) => c.code === pact.terms.currency);
  const decimals = cfg?.decimals ?? 7;
  const formatted = formatTokenAmount(BigInt(pact.terms.amountMinor), decimals);
  const dueMs = Date.parse(pact.terms.dueAt);
  const reviewMeta = pact.terms.metadata?.reviewAt;
  const reviewMs = typeof reviewMeta === 'string' ? Date.parse(reviewMeta) : NaN;
  const fallbackReviewMs = Number.isFinite(dueMs) ? dueMs + 3 * 24 * 60 * 60 * 1000 : Date.now();

  return {
    title: pact.terms.title,
    description: pact.terms.description,
    amount: formatted,
    currency: (cfg?.code ?? 'XLM') as SupportedCurrency,
    dueAtInput: Number.isFinite(dueMs) ? toDateTimeLocalValue(dueMs) : '',
    reviewAtInput: Number.isFinite(reviewMs)
      ? toDateTimeLocalValue(reviewMs)
      : toDateTimeLocalValue(fallbackReviewMs),
    intendedBuyer: pact.buyer ?? '',
    resolver: pact.resolver ?? '',
    invitationExpirySeconds: 86400,
  };
}

export interface RedactedSellerDiagnostic {
  readonly source: 'seller_agreement';
  readonly action: string;
  readonly ok: boolean;
  readonly code: string;
  readonly pactId: string | null;
  readonly version: number | null;
}

/** Emits privacy-safe diagnostics containing only non-sensitive metadata (no terms, tokens, or addresses). */
export function toRedactedSellerDiagnostic(input: {
  action: string;
  ok: boolean;
  code: string;
  pactId?: string | null;
  version?: number | null;
}): RedactedSellerDiagnostic {
  return {
    source: 'seller_agreement',
    action: input.action,
    ok: input.ok,
    code: input.code,
    pactId: input.pactId ?? null,
    version: input.version ?? null,
  };
}
