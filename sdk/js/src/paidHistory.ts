/** Public Payment Pacts history. Counts describe settlement outcomes, never work quality. */
export interface PaidHistoryFreshnessV1 {
  status: 'fresh' | 'stale' | 'unknown';
  reason?: string;
  reasons?: string[];
  checkedAt?: string;
}

export interface PaidHistoryProfileV1 {
  policyVersion: 'pact-005.v1';
  subject: string;
  eligible: boolean;
  reasonCodes: string[];
  requirements: {
    minimumQualifyingCompletedPacts: number;
    minimumDistinctCounterparties: number;
    maxCountedPactsPerCounterparty: number;
  };
  categories: {
    paid: number; late: number; splitResolved: number; refunded: number;
    disputed: number; cancelled: number; legacy: number;
  };
  qualifying: {
    total: number; paidOnTime: number; late: number; splitResolved: number;
    distinctCounterparties: number; repeatedCounterpartyExcluded: number;
  };
  diagnostics: {
    inputRecords: number; acceptedRecords: number; rejectedRecords: number;
    duplicateRecordsIgnored: number; rejectionReasons: Record<string, number>;
  };
  freshness?: PaidHistoryFreshnessV1;
}

export interface PublicCompletionReceiptV1 {
  version: 'pact-public-receipt.v1';
  network: 'testnet' | 'mainnet' | 'futurenet';
  contractId: string;
  outcome: 'paid' | 'late';
  transactionHash: string;
}

export type PaidHistoryErrorCode =
  | 'INVALID_REQUEST' | 'PRIVATE' | 'NOT_FOUND' | 'UNAVAILABLE' | 'INVALID_RESPONSE';

export class PaidHistoryError extends Error {
  readonly code: PaidHistoryErrorCode;
  readonly status?: number;
  constructor(code: PaidHistoryErrorCode, message: string, status?: number) {
    super(message);
    this.code = code;
    this.status = status;
    this.name = 'PaidHistoryError';
  }
}

const addressPattern = /^G[A-Z2-7]{55}$/;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const count = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) >= 0;
function counts(v: unknown, keys: string[]): boolean {
  return record(v) && keys.every(k => count(v[k]));
}

export function parsePaidHistoryProfile(value: unknown, subject: string): PaidHistoryProfileV1 {
  if (!record(value) || value.policyVersion !== 'pact-005.v1' || value.subject !== subject ||
      typeof value.eligible !== 'boolean' || !Array.isArray(value.reasonCodes) ||
      !value.reasonCodes.every(r => typeof r === 'string') ||
      !counts(value.requirements, ['minimumQualifyingCompletedPacts', 'minimumDistinctCounterparties', 'maxCountedPactsPerCounterparty']) ||
      !counts(value.categories, ['paid', 'late', 'splitResolved', 'refunded', 'disputed', 'cancelled', 'legacy']) ||
      !counts(value.qualifying, ['total', 'paidOnTime', 'late', 'splitResolved', 'distinctCounterparties', 'repeatedCounterpartyExcluded']) ||
      !counts(value.diagnostics, ['inputRecords', 'acceptedRecords', 'rejectedRecords', 'duplicateRecordsIgnored']) ||
      !record(value.diagnostics) || !record(value.diagnostics.rejectionReasons) ||
      !Object.values(value.diagnostics.rejectionReasons).every(count)) {
    throw new PaidHistoryError('INVALID_RESPONSE', 'Unsupported or malformed paid-history response.');
  }
  // Construct an allowlisted result even when the server adds private fields.
  const p = value as unknown as PaidHistoryProfileV1;
  const rawFreshness = value.freshness;
  let freshness: PaidHistoryFreshnessV1 | undefined;
  if (record(rawFreshness) &&
      (rawFreshness.status === 'fresh' || rawFreshness.status === 'stale' || rawFreshness.status === 'unknown')) {
    freshness = {
      status: rawFreshness.status,
      ...(typeof rawFreshness.reason === 'string' ? { reason: rawFreshness.reason } : {}),
      ...(Array.isArray(rawFreshness.reasons) && rawFreshness.reasons.every(r => typeof r === 'string')
        ? { reasons: [...rawFreshness.reasons] as string[] } : {}),
      ...(typeof rawFreshness.checkedAt === 'string' ? { checkedAt: rawFreshness.checkedAt } : {}),
    };
  }
  return {
    policyVersion: p.policyVersion, subject: p.subject, eligible: p.eligible, reasonCodes: [...p.reasonCodes],
    requirements: {
      minimumQualifyingCompletedPacts: p.requirements.minimumQualifyingCompletedPacts,
      minimumDistinctCounterparties: p.requirements.minimumDistinctCounterparties,
      maxCountedPactsPerCounterparty: p.requirements.maxCountedPactsPerCounterparty,
    },
    categories: { paid: p.categories.paid, late: p.categories.late, splitResolved: p.categories.splitResolved,
      refunded: p.categories.refunded, disputed: p.categories.disputed, cancelled: p.categories.cancelled, legacy: p.categories.legacy },
    qualifying: { total: p.qualifying.total, paidOnTime: p.qualifying.paidOnTime, late: p.qualifying.late,
      splitResolved: p.qualifying.splitResolved, distinctCounterparties: p.qualifying.distinctCounterparties,
      repeatedCounterpartyExcluded: p.qualifying.repeatedCounterpartyExcluded },
    diagnostics: { inputRecords: p.diagnostics.inputRecords, acceptedRecords: p.diagnostics.acceptedRecords,
      rejectedRecords: p.diagnostics.rejectedRecords, duplicateRecordsIgnored: p.diagnostics.duplicateRecordsIgnored,
      rejectionReasons: { ...p.diagnostics.rejectionReasons } },
    ...(freshness ? { freshness: { ...freshness } } : {}),
  };
}

export function parsePublicCompletionReceipt(value: unknown): PublicCompletionReceiptV1 {
  if (!record(value) || value.version !== 'pact-public-receipt.v1' ||
      !['testnet', 'mainnet', 'futurenet'].includes(String(value.network)) ||
      typeof value.contractId !== 'string' || !/^C[A-Z2-7]{55}$/.test(value.contractId) ||
      (value.outcome !== 'paid' && value.outcome !== 'late') ||
      typeof value.transactionHash !== 'string' || !/^[a-f0-9]{64}$/.test(value.transactionHash)) {
    throw new PaidHistoryError('INVALID_RESPONSE', 'Unsupported or malformed public receipt.');
  }
  return { version: value.version, network: value.network as PublicCompletionReceiptV1['network'],
    contractId: value.contractId, outcome: value.outcome, transactionHash: value.transactionHash };
}

/** HTTP client for public history and consented receipts. Legacy getReputation remains on PactumClient. */
export class PaidHistoryClient {
  private readonly base: string;
  private readonly fetcher: typeof fetch;
  constructor(baseUrl: string, fetcher: typeof fetch = globalThis.fetch) {
    this.fetcher = fetcher;
    let url: URL;
    try { url = new URL(baseUrl); } catch { throw new PaidHistoryError('INVALID_REQUEST', 'Invalid API URL.'); }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
      throw new PaidHistoryError('INVALID_REQUEST', 'Invalid API URL.');
    this.base = url.toString().replace(/\/+$/, '');
  }
  private async get(path: string, signal?: AbortSignal): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetcher(this.base + path, { method: 'GET', credentials: 'omit', signal });
    } catch {
      throw new PaidHistoryError('UNAVAILABLE', 'History service is unavailable.');
    }
    if (!response.ok) {
      const code = response.status === 401 || response.status === 403 ? 'PRIVATE'
        : response.status === 404 || response.status === 410 ? 'NOT_FOUND' : 'UNAVAILABLE';
      throw new PaidHistoryError(code, 'History request failed.', response.status);
    }
    try { return await response.json(); } catch {
      throw new PaidHistoryError('INVALID_RESPONSE', 'History response is not JSON.');
    }
  }
  async getPaidHistory(subject: string, signal?: AbortSignal): Promise<PaidHistoryProfileV1> {
    if (!addressPattern.test(subject)) throw new PaidHistoryError('INVALID_REQUEST', 'Invalid Stellar address.');
    return parsePaidHistoryProfile(await this.get('/reputation/' + subject + '/paid-history', signal), subject);
  }
  async getPublicReceipt(token: string, signal?: AbortSignal): Promise<PublicCompletionReceiptV1> {
    if (!tokenPattern.test(token)) throw new PaidHistoryError('INVALID_REQUEST', 'Invalid receipt token.');
    return parsePublicCompletionReceipt(await this.get('/pacts/public-receipts/' + token, signal));
  }
}
