/**
 * Versioned event envelope and contract compatibility table.
 *
 * The registry emits Soroban events with short symbolic topics
 * (`contracts/registry/src/events.rs`). That on-chain topic layout is kept
 * unchanged. Off-chain consumers and indexers wrap each event in this versioned
 * envelope, which adds a stable dotted event type, contract version, network,
 * string-valued ledger/tx identifiers and a documented payload contract.
 *
 * Additive payload fields are allowed in the same envelope version. Renaming a
 * legacy topic, dropping a payload field or changing a type is breaking and
 * needs a new contract version. Unknown topics fail closed.
 */

import { ContractValidationError, type ValidationIssue } from './errors.js';
import { isUintString } from './primitives.js';
import {
  PACT_CONTRACT_VERSION,
  PACT_EVENT_ENVELOPE_VERSION,
  isSupportedContractVersion,
} from './versions.js';

export const PACT_EVENT_TOPICS = [
  'created',
  'attested',
  'milestone',
  'disputed',
  'resolved',
  'vote',
  'votecast',
  'voteres',
  'votefall',
  'paused',
  'unpaused',
  'upgraded',
  'upgadmin',
  'repmigr',
  'reprstr',
  'staked',
  'unbndreq',
  'unstaked',
  'batchrt',
  'forcein',
  'fee_upd',
] as const;

export type PactLegacyEventTopic = (typeof PACT_EVENT_TOPICS)[number];

export const PACT_EVENT_TYPES = [
  'commitment.created',
  'commitment.attested',
  'commitment.milestone_attested',
  'commitment.disputed',
  'commitment.dispute_resolved',
  'commitment.arbitrator_vote_cast',
  'commitment.attestor_vote_cast',
  'commitment.voting_resolved',
  'commitment.voting_fallback',
  'protocol.paused',
  'protocol.unpaused',
  'contract.upgraded',
  'contract.upgrade_admin_changed',
  'reputation.migrated',
  'reputation.restored',
  'staking.staked',
  'staking.unstake_requested',
  'staking.unstaked',
  'rollup.batch_root_submitted',
  'rollup.forced_inclusion',
  'fee_oracle.updated',
] as const;

export type PactEventType = (typeof PACT_EVENT_TYPES)[number];

export type PactNetwork = 'testnet' | 'futurenet' | 'mainnet' | 'custom';

export interface PactEventTypeContract {
  readonly type: PactEventType;
  readonly legacyTopic: PactLegacyEventTopic;
  readonly compatibility: 'additive';
  /** Stable, documented payload field names. Extra additive fields are allowed. */
  readonly payloadFields: readonly string[];
  readonly private: boolean;
}

/**
 * Compatibility table between deprecated/legacy short topics and stable v1
 * event types. Every row is additive within `pact-009.v1`: existing topics and
 * payload fields stay valid; consumers must ignore unknown extra fields.
 */
export const PACT_EVENT_CONTRACTS: Readonly<Record<PactEventType, PactEventTypeContract>> =
  Object.freeze({
    'commitment.created': {
      type: 'commitment.created',
      legacyTopic: 'created',
      compatibility: 'additive',
      payloadFields: ['id', 'schema_id'],
      private: false,
    },
    'commitment.attested': {
      type: 'commitment.attested',
      legacyTopic: 'attested',
      compatibility: 'additive',
      payloadFields: ['id', 'status'],
      private: false,
    },
    'commitment.milestone_attested': {
      type: 'commitment.milestone_attested',
      legacyTopic: 'milestone',
      compatibility: 'additive',
      payloadFields: ['id', 'milestone_index', 'status'],
      private: false,
    },
    'commitment.disputed': {
      type: 'commitment.disputed',
      legacyTopic: 'disputed',
      compatibility: 'additive',
      payloadFields: ['id'],
      private: false,
    },
    'commitment.dispute_resolved': {
      type: 'commitment.dispute_resolved',
      legacyTopic: 'resolved',
      compatibility: 'additive',
      payloadFields: ['id', 'final_outcome'],
      private: false,
    },
    'commitment.arbitrator_vote_cast': {
      type: 'commitment.arbitrator_vote_cast',
      legacyTopic: 'vote',
      compatibility: 'additive',
      payloadFields: ['id', 'voter', 'outcome', 'votes_for', 'votes_needed'],
      private: false,
    },
    'commitment.attestor_vote_cast': {
      type: 'commitment.attestor_vote_cast',
      legacyTopic: 'votecast',
      compatibility: 'additive',
      payloadFields: ['id', 'attestor', 'outcome'],
      private: false,
    },
    'commitment.voting_resolved': {
      type: 'commitment.voting_resolved',
      legacyTopic: 'voteres',
      compatibility: 'additive',
      payloadFields: ['id', 'final_outcome'],
      private: false,
    },
    'commitment.voting_fallback': {
      type: 'commitment.voting_fallback',
      legacyTopic: 'votefall',
      compatibility: 'additive',
      payloadFields: ['id', 'fallback_outcome'],
      private: false,
    },
    'protocol.paused': {
      type: 'protocol.paused',
      legacyTopic: 'paused',
      compatibility: 'additive',
      payloadFields: [],
      private: false,
    },
    'protocol.unpaused': {
      type: 'protocol.unpaused',
      legacyTopic: 'unpaused',
      compatibility: 'additive',
      payloadFields: [],
      private: false,
    },
    'contract.upgraded': {
      type: 'contract.upgraded',
      legacyTopic: 'upgraded',
      compatibility: 'additive',
      payloadFields: ['new_wasm_hash', 'old_schema_version', 'new_schema_version'],
      private: false,
    },
    'contract.upgrade_admin_changed': {
      type: 'contract.upgrade_admin_changed',
      legacyTopic: 'upgadmin',
      compatibility: 'additive',
      payloadFields: ['old_admin', 'new_admin'],
      private: false,
    },
    'reputation.migrated': {
      type: 'reputation.migrated',
      legacyTopic: 'repmigr',
      compatibility: 'additive',
      payloadFields: ['address', 'migrated'],
      private: false,
    },
    'reputation.restored': {
      type: 'reputation.restored',
      legacyTopic: 'reprstr',
      compatibility: 'additive',
      payloadFields: ['address', 'restored_v2'],
      private: false,
    },
    'staking.staked': {
      type: 'staking.staked',
      legacyTopic: 'staked',
      compatibility: 'additive',
      payloadFields: ['attestor', 'amount'],
      private: false,
    },
    'staking.unstake_requested': {
      type: 'staking.unstake_requested',
      legacyTopic: 'unbndreq',
      compatibility: 'additive',
      payloadFields: ['attestor', 'unbonding_until'],
      private: false,
    },
    'staking.unstaked': {
      type: 'staking.unstaked',
      legacyTopic: 'unstaked',
      compatibility: 'additive',
      payloadFields: ['attestor', 'amount'],
      private: false,
    },
    'rollup.batch_root_submitted': {
      type: 'rollup.batch_root_submitted',
      legacyTopic: 'batchrt',
      compatibility: 'additive',
      payloadFields: ['root', 'batch_seq', 'submitter', 'submitted_at'],
      private: false,
    },
    'rollup.forced_inclusion': {
      type: 'rollup.forced_inclusion',
      legacyTopic: 'forcein',
      compatibility: 'additive',
      payloadFields: ['leaf_hash', 'sequence_id', 'submitter', 'included_at'],
      private: false,
    },
    'fee_oracle.updated': {
      type: 'fee_oracle.updated',
      legacyTopic: 'fee_upd',
      compatibility: 'additive',
      payloadFields: ['recommended_fee', 'ledger'],
      private: false,
    },
  });

const EVENT_TYPE_BY_TOPIC = new Map<string, PactEventType>(
  Object.values(PACT_EVENT_CONTRACTS).map((contract) => [contract.legacyTopic, contract.type]),
);

const EVENT_CONTRACT_BY_TYPE = new Map<string, PactEventTypeContract>(
  Object.values(PACT_EVENT_CONTRACTS).map((contract) => [contract.type, contract]),
);

/** Maps a legacy short Soroban topic to the stable v1 event type. */
export function eventTypeForLegacyTopic(topic: string): PactEventType | null {
  return EVENT_TYPE_BY_TOPIC.get(topic) ?? null;
}

/** Maps a stable v1 event type back to its legacy Soroban short topic. */
export function legacyTopicForEventType(type: PactEventType): PactLegacyEventTopic {
  return PACT_EVENT_CONTRACTS[type].legacyTopic;
}

export interface PactEventEnvelopeV1<T = Readonly<Record<string, unknown>>> {
  readonly contract_version: typeof PACT_EVENT_ENVELOPE_VERSION;
  readonly type: PactEventType;
  readonly network: PactNetwork;
  readonly contract_id: string;
  /** Ledger sequence as a canonical decimal string. */
  readonly ledger: string;
  readonly event_index: number;
  readonly tx_hash: string;
  /** ISO-8601 ledger close time. */
  readonly ledger_closed_at: string;
  /** Raw topics, with the legacy short topic first, then addresses/ids. */
  readonly topics: readonly string[];
  readonly data: T;
}

export interface RawContractEventLike {
  topic: readonly string[] | string;
  data?: unknown;
  network?: PactNetwork;
  contractId?: string;
  ledger?: string | number | bigint;
  eventIndex?: number;
  txHash?: string;
  ledgerClosedAt?: string;
}

function normalizeLedger(value: string | number | bigint | undefined): string {
  if (value === undefined) {
    throw new ContractValidationError('INVALID_EVENT_ENVELOPE', 'ledger is required.', [
      { field: 'ledger', code: 'missing_ledger', message: 'Provide the ledger sequence.' },
    ]);
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new ContractValidationError('INVALID_EVENT_ENVELOPE', 'ledger must be a non-negative safe integer.', [
        { field: 'ledger', code: 'invalid_ledger', message: 'Ledger cannot be represented exactly.' },
      ]);
    }
    return String(value);
  }
  const normalized = typeof value === 'bigint' ? value.toString() : value.trim();
  if (!isUintString(normalized)) {
    throw new ContractValidationError('INVALID_EVENT_ENVELOPE', 'ledger must be a decimal u64 string.', [
      { field: 'ledger', code: 'invalid_ledger', message: 'Ledger must be a canonical u64 decimal string.' },
    ]);
  }
  return normalized;
}

/**
 * Wraps a raw decoded Soroban event into the versioned envelope.
 * Unknown topics fail closed with `UNSUPPORTED_EVENT_TOPIC`.
 */
export function wrapContractEventV1<T = Readonly<Record<string, unknown>>>(
  event: RawContractEventLike,
): PactEventEnvelopeV1<T> {
  const rawTopics = typeof event.topic === 'string' ? [event.topic] : [...event.topic];
  const legacyTopic = rawTopics[0] ?? '';
  const type = eventTypeForLegacyTopic(legacyTopic);
  if (!type) {
    throw new ContractValidationError(
      'UNSUPPORTED_EVENT_TOPIC',
      `Unsupported registry event topic: ${legacyTopic || '(empty)'}.`,
      [{ field: 'topics.0', code: 'unsupported_event_topic', message: 'Topic is not in the event compatibility table.' }],
    );
  }

  const contractId = event.contractId ?? '';
  if (contractId.length === 0) {
    throw new ContractValidationError('INVALID_EVENT_ENVELOPE', 'contractId is required.', [
      { field: 'contract_id', code: 'missing_contract_id', message: 'Provide the emitting contract id.' },
    ]);
  }
  const txHash = event.txHash ?? '';
  if (txHash.length === 0) {
    throw new ContractValidationError('INVALID_EVENT_ENVELOPE', 'txHash is required.', [
      { field: 'tx_hash', code: 'missing_tx_hash', message: 'Provide the transaction hash.' },
    ]);
  }
  const closedAt = event.ledgerClosedAt ?? '';
  if (!Number.isFinite(Date.parse(closedAt))) {
    throw new ContractValidationError('INVALID_EVENT_ENVELOPE', 'ledgerClosedAt must be an ISO-8601 timestamp.', [
      { field: 'ledger_closed_at', code: 'invalid_ledger_closed_at', message: 'Timestamp is not parseable.' },
    ]);
  }
  const eventIndex = event.eventIndex ?? 0;
  if (!Number.isInteger(eventIndex) || eventIndex < 0) {
    throw new ContractValidationError('INVALID_EVENT_ENVELOPE', 'eventIndex must be a non-negative integer.', [
      { field: 'event_index', code: 'invalid_event_index', message: 'Event index must be a non-negative integer.' },
    ]);
  }

  return Object.freeze({
    contract_version: PACT_EVENT_ENVELOPE_VERSION,
    type,
    network: event.network ?? 'testnet',
    contract_id: contractId,
    ledger: normalizeLedger(event.ledger),
    event_index: eventIndex,
    tx_hash: txHash,
    ledger_closed_at: closedAt,
    topics: Object.freeze(rawTopics),
    data: (event.data ?? Object.freeze({})) as T,
  });
}

const NETWORKS: readonly PactNetwork[] = ['testnet', 'futurenet', 'mainnet', 'custom'];

export function validatePactEventEnvelopeV1(value: unknown): {
  valid: boolean;
  issues: readonly ValidationIssue[];
} {
  const issues: ValidationIssue[] = [];
  const push = (field: string, code: string, message: string) => {
    issues.push({ field, code, message });
  };

  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    push('$', 'not_object', 'Event envelope must be an object.');
    return { valid: false, issues };
  }
  const envelope = value as Record<string, unknown>;
  if (!isSupportedContractVersion(envelope.contract_version)) {
    push(
      'contract_version',
      'unsupported_contract_version',
      `Expected contract_version ${PACT_CONTRACT_VERSION}.`,
    );
  }
  if (typeof envelope.type !== 'string' || !EVENT_CONTRACT_BY_TYPE.has(envelope.type)) {
    push('type', 'unknown_event_type', 'type must be a known versioned event type.');
  } else {
    const contract = EVENT_CONTRACT_BY_TYPE.get(envelope.type)!;
    if (Array.isArray(envelope.topics)) {
      const first = envelope.topics[0];
      if (first !== contract.legacyTopic && first !== contract.type) {
        push(
          'topics.0',
          'event_topic_mismatch',
          `topics[0] must be the legacy topic "${contract.legacyTopic}" or event type "${contract.type}".`,
        );
      }
    }
  }
  if (typeof envelope.network !== 'string' || !NETWORKS.includes(envelope.network as PactNetwork)) {
    push('network', 'invalid_network', 'network must be testnet, futurenet, mainnet or custom.');
  }
  if (typeof envelope.contract_id !== 'string' || envelope.contract_id.length === 0) {
    push('contract_id', 'invalid_contract_id', 'contract_id must be a non-empty string.');
  }
  if (!isUintString(envelope.ledger)) {
    push('ledger', 'invalid_ledger', 'ledger must be a canonical u64 decimal string.');
  }
  if (typeof envelope.event_index !== 'number' || !Number.isInteger(envelope.event_index) || envelope.event_index < 0) {
    push('event_index', 'invalid_event_index', 'event_index must be a non-negative integer.');
  }
  if (typeof envelope.tx_hash !== 'string' || envelope.tx_hash.length === 0) {
    push('tx_hash', 'invalid_tx_hash', 'tx_hash must be a non-empty string.');
  }
  if (typeof envelope.ledger_closed_at !== 'string' || !Number.isFinite(Date.parse(envelope.ledger_closed_at))) {
    push('ledger_closed_at', 'invalid_ledger_closed_at', 'ledger_closed_at must be an ISO-8601 timestamp.');
  }
  if (!Array.isArray(envelope.topics) || envelope.topics.some((topic) => typeof topic !== 'string')) {
    push('topics', 'invalid_topics', 'topics must be an array of strings.');
  }
  if (typeof envelope.data !== 'object' || envelope.data === null || Array.isArray(envelope.data)) {
    push('data', 'invalid_data', 'data must be an object.');
  }

  return { valid: issues.length === 0, issues };
}

export function assertPactEventEnvelopeV1(value: unknown): asserts value is PactEventEnvelopeV1 {
  const result = validatePactEventEnvelopeV1(value);
  if (!result.valid) {
    throw new ContractValidationError('INVALID_EVENT_ENVELOPE', 'Invalid versioned event envelope.', result.issues);
  }
}

