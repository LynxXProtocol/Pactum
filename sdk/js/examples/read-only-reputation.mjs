#!/usr/bin/env node
/**
 * Runnable read-only Payment Pacts reputation integration example (#384).
 *
 * No privileged keys or secrets are required or accepted.
 *
 * Usage:
 *   # Deterministic offline fixture mode (fresh / private / unknown / insufficient_sample / receipt):
 *   node sdk/js/examples/read-only-reputation.mjs
 *
 *   # Optional read-only testnet HTTP query (public GET only, credentials omitted):
 *   node sdk/js/examples/read-only-reputation.mjs \
 *     --base-url https://testnet-api.example.org \
 *     --subject GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF
 */

const ADDRESS_RE = /^G[A-Z2-7]{55}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const CONTRACT_RE = /^C[A-Z2-7]{55}$/;
const TX_HASH_RE = /^[a-f0-9]{64}$/;

const isRecord = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isCount = (v) => Number.isSafeInteger(v) && v >= 0;
const hasCounts = (v, keys) => isRecord(v) && keys.every((k) => isCount(v[k]));

export class ReadOnlyReputationError extends Error {
  constructor(code, message, status) {
    super(message);
    this.name = 'ReadOnlyReputationError';
    this.code = code;
    this.status = status;
  }
}

export function validatePaidHistoryProfile(value, subject) {
  if (
    !isRecord(value) ||
    value.policyVersion !== 'pact-005.v1' ||
    value.subject !== subject ||
    typeof value.eligible !== 'boolean' ||
    !Array.isArray(value.reasonCodes) ||
    !value.reasonCodes.every((r) => typeof r === 'string') ||
    !hasCounts(value.requirements, [
      'minimumQualifyingCompletedPacts',
      'minimumDistinctCounterparties',
      'maxCountedPactsPerCounterparty',
    ]) ||
    !hasCounts(value.categories, [
      'paid',
      'late',
      'splitResolved',
      'refunded',
      'disputed',
      'cancelled',
      'legacy',
    ]) ||
    !hasCounts(value.qualifying, [
      'total',
      'paidOnTime',
      'late',
      'splitResolved',
      'distinctCounterparties',
      'repeatedCounterpartyExcluded',
    ]) ||
    !hasCounts(value.diagnostics, [
      'inputRecords',
      'acceptedRecords',
      'rejectedRecords',
      'duplicateRecordsIgnored',
    ]) ||
    !isRecord(value.diagnostics.rejectionReasons) ||
    !Object.values(value.diagnostics.rejectionReasons).every(isCount)
  ) {
    throw new ReadOnlyReputationError(
      'INVALID_RESPONSE',
      'Unsupported or malformed paid-history response.',
    );
  }
  // Allowlist public fields only so unexpected private fields are dropped.
  return {
    policyVersion: value.policyVersion,
    subject: value.subject,
    eligible: value.eligible,
    reasonCodes: [...value.reasonCodes],
    requirements: {
      minimumQualifyingCompletedPacts: value.requirements.minimumQualifyingCompletedPacts,
      minimumDistinctCounterparties: value.requirements.minimumDistinctCounterparties,
      maxCountedPactsPerCounterparty: value.requirements.maxCountedPactsPerCounterparty,
    },
    categories: {
      paid: value.categories.paid,
      late: value.categories.late,
      splitResolved: value.categories.splitResolved,
      refunded: value.categories.refunded,
      disputed: value.categories.disputed,
      cancelled: value.categories.cancelled,
      legacy: value.categories.legacy,
    },
    qualifying: {
      total: value.qualifying.total,
      paidOnTime: value.qualifying.paidOnTime,
      late: value.qualifying.late,
      splitResolved: value.qualifying.splitResolved,
      distinctCounterparties: value.qualifying.distinctCounterparties,
      repeatedCounterpartyExcluded: value.qualifying.repeatedCounterpartyExcluded,
    },
    diagnostics: {
      inputRecords: value.diagnostics.inputRecords,
      acceptedRecords: value.diagnostics.acceptedRecords,
      rejectedRecords: value.diagnostics.rejectedRecords,
      duplicateRecordsIgnored: value.diagnostics.duplicateRecordsIgnored,
      rejectionReasons: { ...value.diagnostics.rejectionReasons },
    },
  };
}

export function validatePublicReceipt(value) {
  if (
    !isRecord(value) ||
    value.version !== 'pact-public-receipt.v1' ||
    !['testnet', 'mainnet', 'futurenet'].includes(String(value.network)) ||
    typeof value.contractId !== 'string' ||
    !CONTRACT_RE.test(value.contractId) ||
    (value.outcome !== 'paid' && value.outcome !== 'late') ||
    typeof value.transactionHash !== 'string' ||
    !TX_HASH_RE.test(value.transactionHash)
  ) {
    throw new ReadOnlyReputationError(
      'INVALID_RESPONSE',
      'Unsupported or malformed public receipt.',
    );
  }
  return {
    version: value.version,
    network: value.network,
    contractId: value.contractId,
    outcome: value.outcome,
    transactionHash: value.transactionHash,
  };
}

export function evaluateReputationResponse(profile, policy = {}) {
  const minQualifying = Math.max(
    profile.requirements.minimumQualifyingCompletedPacts,
    policy.minQualifyingCompletedPacts ?? 0,
  );
  const minCounterparties = Math.max(
    profile.requirements.minimumDistinctCounterparties,
    policy.minDistinctCounterparties ?? 0,
  );
  const meetsSampleThreshold =
    profile.qualifying.total >= minQualifying &&
    profile.qualifying.distinctCounterparties >= minCounterparties;

  const sampleSize = {
    qualifyingTotal: profile.qualifying.total,
    distinctCounterparties: profile.qualifying.distinctCounterparties,
    repeatedCounterpartyExcluded: profile.qualifying.repeatedCounterpartyExcluded,
    minimumQualifyingCompletedPacts: minQualifying,
    minimumDistinctCounterparties: minCounterparties,
    meetsSampleThreshold,
  };

  if (profile.diagnostics.acceptedRecords === 0 && profile.qualifying.total === 0) {
    return {
      status: 'unknown',
      evidenceType: 'paid_history_profile',
      policyVersion: profile.policyVersion,
      sampleSize,
      retryable: false,
      guidance: 'No verified settlement history found. Treat as unknown, not negative.',
    };
  }
  if (!profile.eligible || !meetsSampleThreshold) {
    return {
      status: 'insufficient_sample',
      evidenceType: 'paid_history_profile',
      policyVersion: profile.policyVersion,
      sampleSize,
      retryable: false,
      guidance: 'Verified records exist, but sample size or counterparty diversity is below threshold.',
    };
  }
  return {
    status: 'fresh',
    evidenceType: 'paid_history_profile',
    policyVersion: profile.policyVersion,
    sampleSize,
    retryable: false,
    guidance:
      'Verified paid-history profile meets sample-size and counterparty-diversity thresholds (settlement outcomes only, not work quality).',
  };
}

export async function queryReadOnlyReputation({ baseUrl, subject, receiptToken, fetcher = globalThis.fetch }) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new ReadOnlyReputationError('INVALID_REQUEST', 'Invalid API URL.');
  }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new ReadOnlyReputationError('INVALID_REQUEST', 'Invalid API URL.');
  }
  const base = url.toString().replace(/\/+$/, '');

  const isReceipt = typeof receiptToken === 'string';
  if (isReceipt) {
    if (!TOKEN_RE.test(receiptToken)) {
      throw new ReadOnlyReputationError('INVALID_REQUEST', 'Invalid receipt token.');
    }
  } else if (!ADDRESS_RE.test(subject ?? '')) {
    throw new ReadOnlyReputationError('INVALID_REQUEST', 'Invalid Stellar address.');
  }

  const endpoint = isReceipt
    ? `${base}/pacts/public-receipts/${receiptToken}`
    : `${base}/reputation/${subject}/paid-history`;

  let response;
  try {
    response = await fetcher(endpoint, { method: 'GET', credentials: 'omit' });
  } catch {
    return {
      status: 'unavailable',
      evidenceType: 'none',
      policyVersion: null,
      sampleSize: {
        qualifyingTotal: 0,
        distinctCounterparties: 0,
        repeatedCounterpartyExcluded: 0,
        minimumQualifyingCompletedPacts: 3,
        minimumDistinctCounterparties: 2,
        meetsSampleThreshold: false,
      },
      retryable: true,
      errorCode: 'UNAVAILABLE',
      guidance: 'History service is temporarily unavailable; retry with backoff.',
    };
  }

  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      return {
        status: 'private',
        evidenceType: 'none',
        policyVersion: null,
        sampleSize: {
          qualifyingTotal: 0,
          distinctCounterparties: 0,
          repeatedCounterpartyExcluded: 0,
          minimumQualifyingCompletedPacts: 3,
          minimumDistinctCounterparties: 2,
          meetsSampleThreshold: false,
        },
        retryable: false,
        errorCode: 'PRIVATE',
        guidance: 'Subject history is private. Request a consented public completion receipt token.',
      };
    }
    if (response.status === 404 || response.status === 410) {
      return {
        status: 'unknown',
        evidenceType: 'none',
        policyVersion: null,
        sampleSize: {
          qualifyingTotal: 0,
          distinctCounterparties: 0,
          repeatedCounterpartyExcluded: 0,
          minimumQualifyingCompletedPacts: 3,
          minimumDistinctCounterparties: 2,
          meetsSampleThreshold: false,
        },
        retryable: false,
        errorCode: 'NOT_FOUND',
        guidance: 'No public history or receipt found on the queried network.',
      };
    }
    return {
      status: 'unavailable',
      evidenceType: 'none',
      policyVersion: null,
      sampleSize: {
        qualifyingTotal: 0,
        distinctCounterparties: 0,
        repeatedCounterpartyExcluded: 0,
        minimumQualifyingCompletedPacts: 3,
        minimumDistinctCounterparties: 2,
        meetsSampleThreshold: false,
      },
      retryable: true,
      errorCode: 'UNAVAILABLE',
      guidance: `Upstream returned HTTP ${response.status}; retry with backoff.`,
    };
  }

  let body;
  try {
    body = await response.json();
  } catch {
    throw new ReadOnlyReputationError('INVALID_RESPONSE', 'Response is not valid JSON.');
  }

  if (isReceipt) {
    const receipt = validatePublicReceipt(body);
    return {
      status: 'fresh',
      evidenceType: 'public_completion_receipt',
      policyVersion: receipt.version,
      sampleSize: {
        qualifyingTotal: 1,
        distinctCounterparties: 1,
        repeatedCounterpartyExcluded: 0,
        minimumQualifyingCompletedPacts: 3,
        minimumDistinctCounterparties: 2,
        meetsSampleThreshold: false,
      },
      retryable: false,
      guidance:
        'Single consented public receipt verified (sampleSize.qualifyingTotal = 1).',
      receipt,
    };
  }

  const profile = validatePaidHistoryProfile(body, subject);
  return { ...evaluateReputationResponse(profile), profile };
}

export const FIXTURE_SUBJECTS = {
  fresh: 'G' + 'A'.repeat(55),
  private: 'G' + 'B'.repeat(55),
  unknown: 'G' + 'C'.repeat(55),
  insufficient: 'G' + 'D'.repeat(55),
  receiptToken: 'A'.repeat(43),
};

export function createFixtureFetcher() {
  return async (input) => {
    const url = String(input);
    if (url.endsWith(`/reputation/${FIXTURE_SUBJECTS.fresh}/paid-history`)) {
      return Response.json({
        policyVersion: 'pact-005.v1',
        subject: FIXTURE_SUBJECTS.fresh,
        eligible: true,
        reasonCodes: [],
        requirements: {
          minimumQualifyingCompletedPacts: 3,
          minimumDistinctCounterparties: 2,
          maxCountedPactsPerCounterparty: 2,
        },
        categories: { paid: 4, late: 0, splitResolved: 0, refunded: 0, disputed: 0, cancelled: 0, legacy: 0 },
        qualifying: { total: 4, paidOnTime: 4, late: 0, splitResolved: 0, distinctCounterparties: 3, repeatedCounterpartyExcluded: 0 },
        diagnostics: { inputRecords: 4, acceptedRecords: 4, rejectedRecords: 0, duplicateRecordsIgnored: 0, rejectionReasons: {} },
      });
    }
    if (url.endsWith(`/reputation/${FIXTURE_SUBJECTS.private}/paid-history`)) {
      return new Response('', { status: 403 });
    }
    if (url.endsWith(`/reputation/${FIXTURE_SUBJECTS.unknown}/paid-history`)) {
      return new Response('', { status: 404 });
    }
    if (url.endsWith(`/reputation/${FIXTURE_SUBJECTS.insufficient}/paid-history`)) {
      return Response.json({
        policyVersion: 'pact-005.v1',
        subject: FIXTURE_SUBJECTS.insufficient,
        eligible: false,
        reasonCodes: ['insufficient_qualifying_history', 'insufficient_distinct_counterparties'],
        requirements: {
          minimumQualifyingCompletedPacts: 3,
          minimumDistinctCounterparties: 2,
          maxCountedPactsPerCounterparty: 2,
        },
        categories: { paid: 1, late: 0, splitResolved: 0, refunded: 0, disputed: 0, cancelled: 0, legacy: 0 },
        qualifying: { total: 1, paidOnTime: 1, late: 0, splitResolved: 0, distinctCounterparties: 1, repeatedCounterpartyExcluded: 0 },
        diagnostics: { inputRecords: 1, acceptedRecords: 1, rejectedRecords: 0, duplicateRecordsIgnored: 0, rejectionReasons: {} },
      });
    }
    if (url.endsWith(`/pacts/public-receipts/${FIXTURE_SUBJECTS.receiptToken}`)) {
      return Response.json({
        version: 'pact-public-receipt.v1',
        network: 'testnet',
        contractId: 'CBADTVTJ6IN332HIKZ7LWUYMYTLPZYCEBV3X2HS47VHR5UDBHQ3GAA7E',
        outcome: 'paid',
        transactionHash: 'a'.repeat(64),
      });
    }
    return new Response('', { status: 404 });
  };
}

export async function runExample(argv = process.argv.slice(2)) {
  const baseUrlIdx = argv.indexOf('--base-url');
  const subjectIdx = argv.indexOf('--subject');
  if (baseUrlIdx !== -1 && subjectIdx !== -1) {
    const decision = await queryReadOnlyReputation({
      baseUrl: argv[baseUrlIdx + 1],
      subject: argv[subjectIdx + 1],
    });
    return { mode: 'live', results: [decision] };
  }

  const fetcher = createFixtureFetcher();
  const baseUrl = 'https://testnet-fixtures.pactum.local';
  const scenarios = [
    { label: 'fresh', result: await queryReadOnlyReputation({ baseUrl, subject: FIXTURE_SUBJECTS.fresh, fetcher }) },
    { label: 'private', result: await queryReadOnlyReputation({ baseUrl, subject: FIXTURE_SUBJECTS.private, fetcher }) },
    { label: 'unknown', result: await queryReadOnlyReputation({ baseUrl, subject: FIXTURE_SUBJECTS.unknown, fetcher }) },
    { label: 'insufficient_sample', result: await queryReadOnlyReputation({ baseUrl, subject: FIXTURE_SUBJECTS.insufficient, fetcher }) },
    { label: 'public_receipt', result: await queryReadOnlyReputation({ baseUrl, receiptToken: FIXTURE_SUBJECTS.receiptToken, fetcher }) },
  ];
  return { mode: 'fixture', results: scenarios };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const output = await runExample();
  console.log(JSON.stringify(output, null, 2));
}

