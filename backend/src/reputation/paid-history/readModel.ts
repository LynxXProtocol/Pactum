/**
 * Versioned cache and read model for public paid-history claims (PACT-126 / #458).
 *
 * `GET /reputation/:address/paid-history` used to rebuild the summary from the
 * settlement facts and corrections on every request. This module adds a Redis
 * cache-aside layer whose keys are versioned, whose entries are content-verified,
 * and which is reconciled whenever the underlying facts change:
 *
 * - Cache keys embed the policy version (`paid_history:<policyVersion>:<subject>`),
 *   so a policy bump orphans every old entry instead of serving superseded counts.
 * - A cached entry is only served when its policy version, subject, and SHA-256
 *   digest over the canonical public summary all match. A corrupt entry, an entry
 *   from another policy version, or a Redis failure is a miss and the summary is
 *   rebuilt from the projection — a cache failure can never resurrect a superseded
 *   count.
 * - A newly projected final fact deletes the subject's key
 *   (`CacheInvalidatingPaidHistoryProjectorStore`), and the corrections route
 *   rewrites the entry after an appended correction, so replayed or idempotent
 *   corrections cannot republish pre-correction counts. The bounded TTL covers a
 *   missed delete.
 *
 * The cache stores the public summary and its ledger freshness evidence only —
 * never pact ids, counterparties, amounts, or evidence references.
 */

import { createHash } from 'node:crypto';
import { toPublicPaidHistory } from './policy';
import { normalizePaidHistorySubject } from './projection';
import {
  coercePaidHistoryFreshnessEvidence,
  PaidHistoryFreshnessResolver,
  paidHistoryFreshnessEvidence,
  type PaidHistoryFreshness,
  type PaidHistoryFreshnessEvidence,
} from './freshness';
import type { PaidHistorySummary } from './types';
import type { RebuiltPaidHistoryResult } from './corrections';
import type {
  IngestOutcomeResult,
  PaidHistoryProjectorStore,
  SettlementOutcomeInput,
} from './projector';

export const PAID_HISTORY_CACHE_KEY_PREFIX = 'paid_history:';
/** Key version; bump together with `PAID_HISTORY_POLICY_VERSION`. */
export const PAID_HISTORY_CACHE_KEY_VERSION = 'pact-005.v1';

export interface PaidHistoryKeyValueCache {
  get(key: string): Promise<string | null>;
  setex(key: string, seconds: number, value: string): Promise<unknown>;
  del(key: string): Promise<unknown>;
}

export interface PaidHistoryCacheOptions {
  ttlSeconds?: number;
}

interface CachedPaidHistory {
  policyVersion: string;
  subject: string;
  digest: string;
  summary: PaidHistorySummary;
  evidence: PaidHistoryFreshnessEvidence;
}

/** Disabled cache used by default router wiring until Redis is configured. */
export class NullPaidHistoryCacheClient implements PaidHistoryKeyValueCache {
  async get(): Promise<string | null> {
    return null;
  }
  async setex(): Promise<unknown> {
    return 'OK';
  }
  async del(): Promise<unknown> {
    return 0;
  }
}

function canonicalSummaryJson(summary: PaidHistorySummary): string {
  return JSON.stringify(toPublicPaidHistory(summary));
}

export class PaidHistoryCache {
  private readonly ttlSeconds: number;

  constructor(
    private readonly redis: PaidHistoryKeyValueCache,
    options: PaidHistoryCacheOptions = {},
  ) {
    this.ttlSeconds = options.ttlSeconds ?? 60;
  }

  static key(subject: string): string {
    return `${PAID_HISTORY_CACHE_KEY_PREFIX}${PAID_HISTORY_CACHE_KEY_VERSION}:${normalizePaidHistorySubject(subject)}`;
  }

  static digest(summary: PaidHistorySummary): string {
    return createHash('sha256').update(canonicalSummaryJson(summary)).digest('hex');
  }

  async get(subjectInput: string): Promise<CachedPaidHistory | null> {
    const subject = normalizePaidHistorySubject(subjectInput);
    let raw: string | null;
    try {
      raw = await this.redis.get(PaidHistoryCache.key(subject));
    } catch (error) {
      console.error('[paid-history] Cache read failed; rebuilding summary', error);
      return null;
    }
    if (raw === null) return null;

    let entry: unknown;
    try {
      entry = JSON.parse(raw);
    } catch {
      return null;
    }
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const candidate = entry as Partial<CachedPaidHistory>;

    if (
      candidate.policyVersion !== PAID_HISTORY_CACHE_KEY_VERSION ||
      candidate.subject !== subject ||
      !candidate.summary ||
      typeof candidate.summary !== 'object' ||
      typeof candidate.digest !== 'string' ||
      !candidate.evidence
    ) {
      return null;
    }
    const summary = candidate.summary as PaidHistorySummary;
    if (PaidHistoryCache.digest(summary) !== candidate.digest) {
      return null;
    }

    return {
      policyVersion: PAID_HISTORY_CACHE_KEY_VERSION,
      subject,
      digest: candidate.digest,
      summary: toPublicPaidHistory(summary),
      evidence: coercePaidHistoryFreshnessEvidence(candidate.evidence),
    };
  }

  async put(
    summaryInput: PaidHistorySummary,
    evidence: PaidHistoryFreshnessEvidence,
  ): Promise<void> {
    const subject = normalizePaidHistorySubject(summaryInput.subject);
    const summary = toPublicPaidHistory(summaryInput);
    const entry: CachedPaidHistory = {
      policyVersion: PAID_HISTORY_CACHE_KEY_VERSION,
      subject,
      digest: PaidHistoryCache.digest(summary),
      summary,
      evidence,
    };
    try {
      await this.redis.setex(
        PaidHistoryCache.key(subject),
        this.ttlSeconds,
        JSON.stringify(entry),
      );
    } catch (error) {
      console.error('[paid-history] Cache write failed', error);
    }
  }

  async invalidate(subjectInput: string): Promise<void> {
    try {
      await this.redis.del(PaidHistoryCache.key(subjectInput));
    } catch (error) {
      console.error('[paid-history] Cache invalidation failed', error);
    }
  }
}

/** Boundary the read model rebuilds summaries through. */
export interface PaidHistorySummarySource {
  rebuildForSubject(subject: string): Promise<RebuiltPaidHistoryResult>;
}

export interface PaidHistoryReadResult {
  summary: PaidHistorySummary;
  freshness: PaidHistoryFreshness;
  cacheHit: boolean;
}

export interface PaidHistoryReadModelOptions {
  ttlSeconds?: number;
}

export class PaidHistoryReadModel {
  readonly cache: PaidHistoryCache;

  constructor(
    cache: PaidHistoryCache | PaidHistoryKeyValueCache,
    private readonly source: PaidHistorySummarySource,
    private readonly freshness: PaidHistoryFreshnessResolver,
    options: PaidHistoryReadModelOptions = {},
  ) {
    this.cache = cache instanceof PaidHistoryCache ? cache : new PaidHistoryCache(cache, options);
  }

  /** Cache-aside read: serves a verified entry, otherwise rebuilds and caches. */
  async read(subjectInput: string): Promise<PaidHistoryReadResult> {
    const subject = normalizePaidHistorySubject(subjectInput);
    const cached = await this.cache.get(subject);
    if (cached) {
      return {
        summary: cached.summary,
        freshness: await this.freshness.resolve(cached.evidence),
        cacheHit: true,
      };
    }
    return this.rebuild(subject);
  }

  /** Rebuilds and rewrites the cache entry; used after appended corrections. */
  async refresh(subjectInput: string): Promise<PaidHistoryReadResult> {
    return this.rebuild(normalizePaidHistorySubject(subjectInput));
  }

  private async rebuild(subject: string): Promise<PaidHistoryReadResult> {
    const rebuilt = await this.source.rebuildForSubject(subject);
    const summary = toPublicPaidHistory(rebuilt.summary);
    const evidence = paidHistoryFreshnessEvidence(rebuilt.facts);
    await this.cache.put(summary, evidence);
    return {
      summary,
      freshness: await this.freshness.resolve(evidence),
      cacheHit: false,
    };
  }
}

/**
 * Deletes the subject's cached summary whenever the PACT-117 boundary projects a
 * new final fact. Duplicates and excluded outcomes leave the cache untouched.
 */
export class CacheInvalidatingPaidHistoryProjectorStore implements PaidHistoryProjectorStore {
  constructor(
    private readonly inner: PaidHistoryProjectorStore,
    private readonly cache: PaidHistoryCache,
  ) {}

  async ingestOutcome(
    input: SettlementOutcomeInput,
    nowMs?: number,
  ): Promise<IngestOutcomeResult> {
    const result = await this.inner.ingestOutcome(input, nowMs);
    if (result.status === 'projected') {
      await this.cache.invalidate(result.fact.subject);
    }
    return result;
  }

  async getFact(subject: string, pactId: string) {
    return this.inner.getFact(subject, pactId);
  }

  async getFactsForSubject(subject: string) {
    return this.inner.getFactsForSubject(subject);
  }
}
