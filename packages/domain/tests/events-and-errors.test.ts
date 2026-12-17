import { describe, expect, it } from 'vitest';

import {
  ContractValidationError,
  ERROR_ENVELOPE_FIXTURES,
  EVENT_ENVELOPE_FIXTURES,
  FIXTURE_CONTRACT_ID,
  FIXTURE_ISSUER,
  FIXTURE_LEDGER_CLOSED_AT,
  FIXTURE_TX_HASH,
  PACT_CONTRACT_ERRORS,
  PACT_CONTRACT_VERSION,
  PACT_ERROR_CODES,
  PACT_EVENT_CONTRACTS,
  PACT_EVENT_TYPES,
  PACT_EVENT_TOPICS,
  assertPactErrorEnvelopeV1,
  assertPactEventEnvelopeV1,
  contractErrorByDiscriminant,
  eventTypeForLegacyTopic,
  fromContractError,
  legacyTopicForEventType,
  sanitizeErrorDetails,
  toErrorEnvelope,
  validatePactErrorEnvelopeV1,
  validatePactEventEnvelopeV1,
  wrapContractEventV1,
} from '../src/index.js';

describe('event envelope v1', () => {
  it('maps every legacy topic to a stable event type and back', () => {
    expect(PACT_EVENT_TYPES).toHaveLength(PACT_EVENT_TOPICS.length);
    for (const topic of PACT_EVENT_TOPICS) {
      const type = eventTypeForLegacyTopic(topic);
      expect(type).not.toBeNull();
      expect(legacyTopicForEventType(type!)).toBe(topic);
      expect(PACT_EVENT_CONTRACTS[type!].legacyTopic).toBe(topic);
    }
    expect(eventTypeForLegacyTopic('unknown')).toBeNull();
  });

  it('has one valid example envelope for every event type', () => {
    expect(EVENT_ENVELOPE_FIXTURES).toHaveLength(PACT_EVENT_TYPES.length);
    for (const envelope of EVENT_ENVELOPE_FIXTURES) {
      expect(envelope.contract_version).toBe(PACT_CONTRACT_VERSION);
      expect(typeof envelope.ledger).toBe('string');
      expect(validatePactEventEnvelopeV1(envelope)).toEqual({ valid: true, issues: [] });
      expect(() => assertPactEventEnvelopeV1(envelope)).not.toThrow();
      expect(envelope.type).toBe(PACT_EVENT_CONTRACTS[envelope.type].type);
    }
  });

  it('wraps a raw contract event with string-valued ledger and rejects unknown topics', () => {
    const envelope = wrapContractEventV1({
      topic: ['created', FIXTURE_ISSUER],
      data: { id: '101', schema_id: null },
      contractId: FIXTURE_CONTRACT_ID,
      ledger: 50000000,
      txHash: FIXTURE_TX_HASH,
      ledgerClosedAt: FIXTURE_LEDGER_CLOSED_AT,
    });
    expect(envelope.type).toBe('commitment.created');
    expect(envelope.ledger).toBe('50000000');
    expect(envelope.topics).toEqual(['created', FIXTURE_ISSUER]);

    expect(() =>
      wrapContractEventV1({
        topic: ['not_a_real_topic'],
        contractId: FIXTURE_CONTRACT_ID,
        ledger: 1,
        txHash: FIXTURE_TX_HASH,
        ledgerClosedAt: FIXTURE_LEDGER_CLOSED_AT,
      }),
    ).toThrow(ContractValidationError);
  });

  it('fails closed for wrong version, mismatched topic and missing metadata', () => {
    const base = EVENT_ENVELOPE_FIXTURES[0]!;
    const candidates = [
      { ...base, contract_version: 'pact-009.v2' },
      { ...base, type: 'commitment.attested' },
      { ...base, ledger: 50000000 },
      { ...base, network: 'devnet' },
      { ...base, tx_hash: '' },
      { ...base, ledger_closed_at: 'not-a-date' },
      { ...base, data: [] },
    ];
    for (const candidate of candidates) {
      const result = validatePactEventEnvelopeV1(candidate);
      expect(result.valid).toBe(false);
      expect(() => assertPactEventEnvelopeV1(candidate)).toThrow(ContractValidationError);
    }
  });
});

describe('versioned error envelopes', () => {
  it('maps every contract error discriminant to a unique stable string code', () => {
    const discriminants = PACT_CONTRACT_ERRORS.map((item) => item.discriminant);
    expect(discriminants).toEqual(Array.from({ length: 47 }, (_, index) => index + 1));
    const codes = PACT_CONTRACT_ERRORS.map((item) => item.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const code of codes) {
      expect(PACT_ERROR_CODES).toContain(code);
    }
    for (const descriptor of PACT_CONTRACT_ERRORS) {
      expect(contractErrorByDiscriminant(descriptor.discriminant)?.code).toBe(descriptor.code);
    }
  });

  it('maps contract errors and unknown discriminants to valid envelopes', () => {
    const notFound = fromContractError(2, { details: { id: '999' }, requestId: 'req-1' });
    expect(notFound.contract_version).toBe(PACT_CONTRACT_VERSION);
    expect(notFound.error).toMatchObject({
      code: 'COMMITMENT_NOT_FOUND',
      status: 404,
      retryable: false,
      details: { id: '999', contract_error: 2 },
      request_id: 'req-1',
    });
    expect(validatePactErrorEnvelopeV1(notFound)).toEqual({ valid: true, issues: [] });

    const byName = fromContractError('ProtocolPaused');
    expect(byName.error).toMatchObject({ code: 'PROTOCOL_PAUSED', status: 503, retryable: true });

    const unknown = fromContractError(999);
    expect(unknown.error.code).toBe('UNKNOWN_CONTRACT_ERROR');
    expect(unknown.error.status).toBe(502);
    expect(validatePactErrorEnvelopeV1(unknown).valid).toBe(true);
  });

  it('has valid deterministic error fixtures for common API and contract failures', () => {
    expect(ERROR_ENVELOPE_FIXTURES.map((item) => item.error.status)).toEqual([422, 404, 404, 503, 503]);
    for (const envelope of ERROR_ENVELOPE_FIXTURES) {
      expect(validatePactErrorEnvelopeV1(envelope)).toEqual({ valid: true, issues: [] });
      expect(() => assertPactErrorEnvelopeV1(envelope)).not.toThrow();
    }
  });

  it('drops private or non-primitive details from error envelopes', () => {
    const sanitized = sanitizeErrorDetails({
      id: '999',
      contract_error: 2,
      retry_after: null,
      private_key: 'do-not-emit',
      seedPhrase: 'do-not-emit',
      ciphertext: 'blob',
      nested: { leaked: true },
      list: ['x'],
    });
    expect(sanitized).toEqual({ id: '999', contract_error: 2, retry_after: null });

    const envelope = toErrorEnvelope({
      code: 'BAD_REQUEST',
      message: 'Bad request.',
      details: {
        field: 'cursor',
        token: 'should-drop',
        password: 'should-drop',
      },
    });
    expect(envelope.error.details).toEqual({ field: 'cursor' });
    expect(JSON.stringify(envelope)).not.toContain('should-drop');

    const tampered = {
      ...envelope,
      error: { ...envelope.error, details: { private_key: 'leak' } },
    };
    expect(validatePactErrorEnvelopeV1(tampered).valid).toBe(false);
  });

  it('validates envelope version and error shape', () => {
    const base = toErrorEnvelope({ code: 'NOT_FOUND', message: 'Missing.' });
    expect(validatePactErrorEnvelopeV1({ ...base, contract_version: 'pact-009.v2' }).valid).toBe(false);
    expect(validatePactErrorEnvelopeV1({ ...base, error: { ...base.error, code: 'NOPE' } }).valid).toBe(false);
    expect(validatePactErrorEnvelopeV1({ ...base, error: { ...base.error, status: 200 } }).valid).toBe(false);
    expect(validatePactErrorEnvelopeV1(null).valid).toBe(false);
  });
});
