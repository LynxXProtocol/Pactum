/**
 * Deterministic synthetic fixtures for the `pact-009.v1` contract.
 *
 * Addresses are fixed test-only strings, not keys or funded accounts. IDs,
 * timestamps and amounts are pinned string literals so a failing test can be
 * re-derived by hand. No fixture contains credentials, private keys, seed
 * phrases, tokens or private agreement data.
 */

import { encodePactCursor } from './cursor.js';
import type { PactDtoV1, PactListResponseV1 } from './dto.js';
import { toPactDtoV1, toPactListResponseV1 } from './dto.js';
import {
  PACT_EVENT_CONTRACTS,
  PACT_EVENT_TYPES,
  wrapContractEventV1,
  type PactEventEnvelopeV1,
  type PactEventType,
} from './events.js';
import { fromContractError, toErrorEnvelope, type PactErrorEnvelopeV1 } from './errors.js';
import type { PactLifecycleState, PactOutcome } from './lifecycle.js';
import { PACT_API_VERSION, PACT_CONTRACT_VERSION } from './versions.js';

export const FIXTURE_ISSUER = `G${'A'.repeat(55)}`;
export const FIXTURE_COUNTERPARTY = `G${'B'.repeat(55)}`;
export const FIXTURE_CONTRACT_ID = 'CBADTVTJ6IN332HIKZ7LWUYMYTLPZYCEBV3X2HS47VHR5UDBHQ3GAA7E';
export const FIXTURE_TX_HASH = `0x${'1'.repeat(64)}`;
export const FIXTURE_TERMS_HASH = `sha256:${'2'.repeat(64)}`;
export const FIXTURE_DUE_AT = '1797446400'; // 2026-12-20T00:00:00Z
export const FIXTURE_CREATED_AT = '1797000000';
export const FIXTURE_ATTESTED_AT = '1797440000';
export const FIXTURE_AMOUNT_MINOR = '25000000';
export const FIXTURE_LEDGER_CLOSED_AT = '2026-12-15T00:00:00.000Z';

export interface LifecycleFixture {
  readonly name: string;
  readonly state: PactLifecycleState;
  readonly outcome: PactOutcome | null;
  readonly dto: PactDtoV1;
  /** Strings that must not appear in public fixtures or error details. */
  readonly privateValues: readonly string[];
}

function dtoFor(
  state: PactLifecycleState,
  id: string,
  outcome: PactOutcome | null,
): PactDtoV1 {
  return Object.freeze({
    contract_version: PACT_CONTRACT_VERSION,
    id,
    issuer: FIXTURE_ISSUER,
    counterparty: FIXTURE_COUNTERPARTY,
    terms_hash: FIXTURE_TERMS_HASH,
    due_at: FIXTURE_DUE_AT,
    status: state,
    outcome,
    created_at: FIXTURE_CREATED_AT,
    attested_at: outcome === null ? null : FIXTURE_ATTESTED_AT,
    encrypted: false,
    amount_minor: FIXTURE_AMOUNT_MINOR,
    asset: 'XLM',
  });
}

/** One deterministic DTO for every canonical PACT-009 lifecycle state. */
export const LIFECYCLE_FIXTURES: readonly LifecycleFixture[] = Object.freeze([
  {
    name: 'pending',
    state: 'pending',
    outcome: null,
    dto: dtoFor('pending', '101', null),
    privateValues: ['seed', 'privateKey'],
  },
  {
    name: 'active',
    state: 'active',
    outcome: null,
    dto: dtoFor('active', '102', null),
    privateValues: ['seed', 'privateKey'],
  },
  {
    name: 'fulfilled',
    state: 'fulfilled',
    outcome: 'fulfilled',
    dto: dtoFor('fulfilled', '103', 'fulfilled'),
    privateValues: ['seed', 'privateKey'],
  },
  {
    name: 'late',
    state: 'late',
    outcome: 'late',
    dto: dtoFor('late', '104', 'late'),
    privateValues: ['seed', 'privateKey'],
  },
  {
    name: 'breached',
    state: 'breached',
    outcome: 'breached',
    dto: dtoFor('breached', '105', 'breached'),
    privateValues: ['seed', 'privateKey'],
  },
  {
    name: 'disputed',
    state: 'disputed',
    outcome: null,
    dto: dtoFor('disputed', '106', null),
    privateValues: ['seed', 'privateKey'],
  },
  {
    name: 'refunded',
    state: 'refunded',
    outcome: null,
    dto: dtoFor('refunded', '107', null),
    privateValues: ['seed', 'privateKey'],
  },
  {
    name: 'cancelled',
    state: 'cancelled',
    outcome: null,
    dto: dtoFor('cancelled', '108', null),
    privateValues: ['seed', 'privateKey'],
  },
]);

export function lifecycleFixture(state: PactLifecycleState): PactDtoV1 {
  const fixture = LIFECYCLE_FIXTURES.find((item) => item.state === state);
  if (!fixture) {
    throw new Error(`No lifecycle fixture for state: ${state}`);
  }
  return fixture.dto;
}

const PAGE_1_ITEMS = [lifecycleFixture('pending'), lifecycleFixture('fulfilled')];
const PAGE_2_ITEMS = [lifecycleFixture('breached')];

/** First page: has_more=true with a versioned cursor token. */
export const CURSOR_FIRST_PAGE_FIXTURE: PactListResponseV1 = toPactListResponseV1(
  {
    items: PAGE_1_ITEMS,
    limit: 2,
    has_more: true,
    next_cursor: encodePactCursor({ time: '2026-12-15T00:00:00.000Z', id: PAGE_1_ITEMS[1]!.id }),
    filter: {},
  },
  { limit: 2, hasMore: true },
);

/** Last page: has_more=false and next_cursor=null. */
export const CURSOR_LAST_PAGE_FIXTURE: PactListResponseV1 = Object.freeze({
  contract_version: PACT_CONTRACT_VERSION,
  api_version: PACT_API_VERSION,
  items: Object.freeze(PAGE_2_ITEMS),
  next_cursor: null,
  limit: 2,
  has_more: false,
  filter: Object.freeze({}),
});

/** Empty page: no items, no cursor. */
export const CURSOR_EMPTY_PAGE_FIXTURE: PactListResponseV1 = Object.freeze({
  contract_version: PACT_CONTRACT_VERSION,
  api_version: PACT_API_VERSION,
  items: Object.freeze([]),
  next_cursor: null,
  limit: 20,
  has_more: false,
  filter: Object.freeze({ status: 'disputed' }),
});

/** Filtered cursor page showing string filter values. */
export const CURSOR_FILTER_PAGE_FIXTURE: PactListResponseV1 = toPactListResponseV1(
  {
    items: [lifecycleFixture('disputed')],
    limit: 1,
    has_more: true,
    next_cursor: encodePactCursor({ time: '2026-12-15T00:00:00.000Z', id: lifecycleFixture('disputed').id }),
    filter: { status: 'disputed', issuer: FIXTURE_ISSUER },
  },
  { limit: 1, hasMore: true },
);

export const CURSOR_RESPONSE_FIXTURES: readonly PactListResponseV1[] = Object.freeze([
  CURSOR_FIRST_PAGE_FIXTURE,
  CURSOR_LAST_PAGE_FIXTURE,
  CURSOR_EMPTY_PAGE_FIXTURE,
  CURSOR_FILTER_PAGE_FIXTURE,
]);

const SAMPLE_PAYLOAD: Readonly<Record<PactEventType, Readonly<Record<string, unknown>>>> =
  Object.freeze({
    'commitment.created': { id: '101', schema_id: null },
    'commitment.attested': { id: '101', status: 'fulfilled' },
    'commitment.milestone_attested': { id: '101', milestone_index: 0, status: 'late' },
    'commitment.disputed': { id: '101' },
    'commitment.dispute_resolved': { id: '101', final_outcome: 'fulfilled' },
    'commitment.arbitrator_vote_cast': {
      id: '101',
      voter: FIXTURE_ISSUER,
      outcome: 'fulfilled',
      votes_for: 1,
      votes_needed: 2,
    },
    'commitment.attestor_vote_cast': {
      id: '101',
      attestor: FIXTURE_COUNTERPARTY,
      outcome: 'breached',
    },
    'commitment.voting_resolved': { id: '101', final_outcome: 'breached' },
    'commitment.voting_fallback': { id: '101', fallback_outcome: 'breached' },
    'protocol.paused': {},
    'protocol.unpaused': {},
    'contract.upgraded': {
      new_wasm_hash: `sha256:${'3'.repeat(64)}`,
      old_schema_version: '1',
      new_schema_version: '2',
    },
    'contract.upgrade_admin_changed': {
      old_admin: null,
      new_admin: FIXTURE_ISSUER,
    },
    'reputation.migrated': { address: FIXTURE_ISSUER, migrated: true },
    'reputation.restored': { address: FIXTURE_ISSUER, restored_v2: true },
    'staking.staked': { attestor: FIXTURE_ISSUER, amount: '100000000' },
    'staking.unstake_requested': { attestor: FIXTURE_ISSUER, unbonding_until: '1798000000' },
    'staking.unstaked': { attestor: FIXTURE_ISSUER, amount: '100000000' },
    'rollup.batch_root_submitted': {
      root: `sha256:${'4'.repeat(64)}`,
      batch_seq: '7',
      submitter: FIXTURE_ISSUER,
      submitted_at: '1797000100',
    },
    'rollup.forced_inclusion': {
      leaf_hash: `sha256:${'5'.repeat(64)}`,
      sequence_id: '8',
      submitter: FIXTURE_ISSUER,
      included_at: '1797000200',
    },
    'fee_oracle.updated': { recommended_fee: '100', ledger: '500' },
  });

/** One versioned envelope example for every registered event type. */
export const EVENT_ENVELOPE_FIXTURES: readonly PactEventEnvelopeV1[] = Object.freeze(
  PACT_EVENT_TYPES.map((type) => {
    const contract = PACT_EVENT_CONTRACTS[type];
    return wrapContractEventV1({
      topic: [contract.legacyTopic],
      data: SAMPLE_PAYLOAD[type],
      network: 'testnet',
      contractId: FIXTURE_CONTRACT_ID,
      ledger: '50000000',
      eventIndex: 0,
      txHash: FIXTURE_TX_HASH,
      ledgerClosedAt: FIXTURE_LEDGER_CLOSED_AT,
    });
  }),
);

export const ERROR_ENVELOPE_FIXTURES: readonly PactErrorEnvelopeV1[] = Object.freeze([
  toErrorEnvelope({
    code: 'VALIDATION_FAILED',
    message: 'Request body failed validation.',
    details: { field: 'due_at' },
    requestId: 'req-fixture-0001',
  }),
  toErrorEnvelope({
    code: 'NOT_FOUND',
    message: 'No commitment with id 999.',
    details: { id: '999' },
  }),
  fromContractError(2, { details: { id: '999' }, requestId: 'req-fixture-0002' }),
  fromContractError('ProtocolPaused'),
  toErrorEnvelope({
    code: 'SERVICE_UNAVAILABLE',
    message: 'Database query failed for commitments.',
    status: 503,
  }),
]);

/**
 * Legacy payloads used to prove `toPactDtoV1` compatibility with current
 * backend/frontend/contract representations.
 */
export const LEGACY_COMMITMENT_FIXTURES = Object.freeze([
  {
    name: 'frontend-legacy-commitment',
    payload: {
      id: 42,
      issuer: FIXTURE_ISSUER,
      counterparty: FIXTURE_COUNTERPARTY,
      terms_hash: FIXTURE_TERMS_HASH,
      due_at: 1797446400,
      status: 'Fulfilled',
      outcome: 'Fulfilled',
      created_at: 1797000000,
      attested_at: 1797440000,
      encrypted: true,
    },
    expectedId: '42',
    expectedStatus: 'fulfilled',
  },
  {
    name: 'backend-outcome-row',
    payload: {
      id: '9007199254740993',
      issuer: FIXTURE_ISSUER,
      counterparty: FIXTURE_COUNTERPARTY,
      terms_hash: '',
      due_at: '1797446400',
      status: 'completed',
      outcome: 'late',
      db_status: 'completed',
      db_outcome: 'late',
      created_at: '1797000000',
      attested_at: '1797440000',
      amount_minor: '25000000',
    },
    expectedId: '9007199254740993',
    expectedStatus: 'late',
  },
] as const);

export const legacyFixtureDto = (fixture: (typeof LEGACY_COMMITMENT_FIXTURES)[number]): PactDtoV1 =>
  toPactDtoV1(fixture.payload as Parameters<typeof toPactDtoV1>[0]);
