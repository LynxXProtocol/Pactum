import { PactPartySnapshot, PactTerms, PactVersionRecord } from './types';
import {
  canonicalTermsForHash,
  computeTermsHash,
  PACT_TERMS_HASH_VERSION,
} from './terms';

/**
 * Deterministic version comparison for Payment Pact documents (PACT-078).
 *
 * The comparison answers two separate questions:
 *  - Did the document bytes change? (`termsHashEqual`)
 *  - Did a field both parties must re-approve change? (`materialChange`)
 *
 * Amount, asset, deadline and party changes are material. Presentation-only
 * changes (title, description, metadata) are reported but are not treated as a
 * new financial agreement.
 */

export type PactTermsField =
  | 'title'
  | 'description'
  | 'amountMinor'
  | 'currency'
  | 'dueAt'
  | 'metadata';

export type PactTermsChangeKind = 'amount' | 'asset' | 'deadline' | 'content' | 'metadata';

export interface PactTermsChange {
  readonly field: PactTermsField;
  readonly kind: PactTermsChangeKind;
  readonly material: boolean;
  readonly before: unknown;
  readonly after: unknown;
}

export interface PactPartyChange {
  readonly role: keyof PactPartySnapshot;
  readonly material: true;
  readonly before: string | null;
  readonly after: string | null;
}

export interface PactTermsComparison {
  readonly identical: boolean;
  readonly termsHashEqual: boolean;
  readonly materialChange: boolean;
  readonly fromHash: string;
  readonly toHash: string;
  readonly changes: readonly PactTermsChange[];
}

export interface PactVersionComparison {
  readonly pactId: string;
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly identical: boolean;
  readonly termsHashEqual: boolean;
  readonly storedTermsHashEqual: boolean;
  readonly materialChange: boolean;
  readonly changes: readonly PactTermsChange[];
  readonly partyChanges: readonly PactPartyChange[];
  readonly from: {
    readonly version: number;
    readonly termsHash: string;
    readonly termsHashVersion: string;
    readonly frozen: boolean;
    readonly createdAt: string;
    readonly terms: PactTerms;
    readonly parties?: PactPartySnapshot;
  };
  readonly to: {
    readonly version: number;
    readonly termsHash: string;
    readonly termsHashVersion: string;
    readonly frozen: boolean;
    readonly createdAt: string;
    readonly terms: PactTerms;
    readonly parties?: PactPartySnapshot;
  };
}

const MATERIAL_TERMS_FIELDS = new Set<PactTermsField>(['amountMinor', 'currency', 'dueAt']);

function metadataEqual(
  left: PactTerms['metadata'],
  right: PactTerms['metadata'],
): boolean {
  return JSON.stringify(left ?? {}) === JSON.stringify(right ?? {});
}

function termsChange(
  field: PactTermsField,
  kind: PactTermsChangeKind,
  before: unknown,
  after: unknown,
): PactTermsChange {
  return {
    field,
    kind,
    material: MATERIAL_TERMS_FIELDS.has(field),
    before,
    after,
  };
}

/** Compares two supported terms documents by canonical value, not key order. */
export function comparePactTerms(from: PactTerms, to: PactTerms): PactTermsComparison {
  const canonicalFrom = canonicalTermsForHash(from);
  const canonicalTo = canonicalTermsForHash(to);
  const fromHash = computeTermsHash(canonicalFrom);
  const toHash = computeTermsHash(canonicalTo);
  const changes: PactTermsChange[] = [];

  if (canonicalFrom.amountMinor !== canonicalTo.amountMinor) {
    changes.push(
      termsChange('amountMinor', 'amount', canonicalFrom.amountMinor, canonicalTo.amountMinor),
    );
  }
  if (canonicalFrom.currency !== canonicalTo.currency) {
    changes.push(termsChange('currency', 'asset', canonicalFrom.currency, canonicalTo.currency));
  }
  if (canonicalFrom.dueAt !== canonicalTo.dueAt) {
    changes.push(termsChange('dueAt', 'deadline', canonicalFrom.dueAt, canonicalTo.dueAt));
  }
  if (canonicalFrom.title !== canonicalTo.title) {
    changes.push(termsChange('title', 'content', canonicalFrom.title, canonicalTo.title));
  }
  if (canonicalFrom.description !== canonicalTo.description) {
    changes.push(
      termsChange('description', 'content', canonicalFrom.description, canonicalTo.description),
    );
  }
  if (!metadataEqual(canonicalFrom.metadata, canonicalTo.metadata)) {
    changes.push(
      termsChange('metadata', 'metadata', canonicalFrom.metadata ?? {}, canonicalTo.metadata ?? {}),
    );
  }

  return {
    identical: changes.length === 0,
    termsHashEqual: fromHash === toHash,
    materialChange: changes.some((change) => change.material),
    fromHash,
    toHash,
    changes,
  };
}

export function comparePactParties(
  from: PactPartySnapshot | undefined,
  to: PactPartySnapshot | undefined,
): PactPartyChange[] {
  if (!from || !to) return [];
  const changes: PactPartyChange[] = [];
  for (const role of ['seller', 'buyer', 'resolver'] as const) {
    if (from[role] !== to[role]) {
      changes.push({ role, material: true, before: from[role], after: to[role] });
    }
  }
  return changes;
}

/**
 * Compares two persisted version records. Stored hashes are reported for
 * diagnostics, while the canonical terms are re-hashed so a legacy encoding
 * cannot hide a document change.
 */
export function comparePactVersions(
  from: PactVersionRecord,
  to: PactVersionRecord,
): PactVersionComparison {
  const terms = comparePactTerms(from.terms, to.terms);
  const partyChanges = comparePactParties(from.parties, to.parties);
  return {
    pactId: from.pactId,
    fromVersion: from.version,
    toVersion: to.version,
    identical: terms.identical && partyChanges.length === 0,
    termsHashEqual: terms.termsHashEqual,
    storedTermsHashEqual: from.termsHash === to.termsHash,
    materialChange: terms.materialChange || partyChanges.length > 0,
    changes: terms.changes,
    partyChanges,
    from: {
      version: from.version,
      termsHash: from.termsHash,
      termsHashVersion: from.termsHashVersion ?? PACT_TERMS_HASH_VERSION,
      frozen: from.frozen,
      createdAt: from.createdAt,
      terms: canonicalTermsForHash(from.terms),
      ...(from.parties ? { parties: from.parties } : {}),
    },
    to: {
      version: to.version,
      termsHash: to.termsHash,
      termsHashVersion: to.termsHashVersion ?? PACT_TERMS_HASH_VERSION,
      frozen: to.frozen,
      createdAt: to.createdAt,
      terms: canonicalTermsForHash(to.terms),
      ...(to.parties ? { parties: to.parties } : {}),
    },
  };
}


