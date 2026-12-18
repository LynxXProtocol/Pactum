import { describe, expect, it } from 'vitest';

import type { Commitment } from '@/lib/api';
import {
  commitmentListFilters,
  filterCommitmentsForQuery,
  isFullCommitmentListKey,
} from './syncCacheBridgeQueries';

function commitment(id: number, status: Commitment['status'], issuer = 'GISSUER'): Commitment {
  return {
    id: String(id),
    issuer,
    counterparty: 'GCOUNTERPARTY',
    terms_hash: 'hash',
    due_at: 0,
    status,
    outcome: null,
  };
}

const persisted = [
  commitment(1, 'Pending'),
  commitment(2, 'Fulfilled'),
  commitment(3, 'Pending', 'GOTHER'),
];

describe('commitmentListFilters', () => {
  it('reads the filters of a backend commitment-list key', () => {
    expect(commitmentListFilters(['commitments', {}])).toEqual({});
    expect(commitmentListFilters(['commitments', { status: 'Pending' }])).toEqual({
      status: 'Pending',
    });
  });

  it('rejects non-list keys, including local-indexer keys', () => {
    expect(commitmentListFilters(['commitments'])).toBeNull();
    expect(commitmentListFilters(['commitments-local', {}])).toBeNull();
    expect(commitmentListFilters(['reputation', 'GISSUER'])).toBeNull();
    expect(commitmentListFilters(['commitments', 'Pending'])).toBeNull();
    expect(commitmentListFilters(['commitments', null])).toBeNull();
  });
});

describe('isFullCommitmentListKey', () => {
  it('matches only the unfiltered list', () => {
    expect(isFullCommitmentListKey(['commitments', {}])).toBe(true);
    expect(isFullCommitmentListKey(['commitments', { status: 'Pending' }])).toBe(false);
    expect(isFullCommitmentListKey(['commitments-local', {}])).toBe(false);
  });
});

describe('filterCommitmentsForQuery (bridge read-on-demand)', () => {
  it('seeds a newly requested status-filtered key with only matching persisted commitments', () => {
    const seeded = filterCommitmentsForQuery(persisted, ['commitments', { status: 'Pending' }]);
    expect(seeded?.map((c) => c.id)).toEqual(['1', '3']);
  });

  it('seeds the unfiltered key with the full persisted list', () => {
    expect(filterCommitmentsForQuery(persisted, ['commitments', {}])?.map((c) => c.id)).toEqual([
      '1',
      '2',
      '3',
    ]);
  });

  it('respects the address filter on either party', () => {
    expect(
      filterCommitmentsForQuery(persisted, ['commitments', { address: 'GOTHER' }])?.map(
        (c) => c.id,
      ),
    ).toEqual(['3']);
    expect(
      filterCommitmentsForQuery(persisted, ['commitments', { address: 'GCOUNTERPARTY' }]),
    ).toHaveLength(3);
  });

  it('returns an empty slice (not the full list) when nothing matches the filter', () => {
    expect(filterCommitmentsForQuery(persisted, ['commitments', { status: 'Disputed' }])).toEqual(
      [],
    );
  });

  it('never seeds local-indexer or unrelated keys', () => {
    expect(filterCommitmentsForQuery(persisted, ['commitments-local', {}])).toBeNull();
    expect(filterCommitmentsForQuery(persisted, ['reputation', 'GISSUER'])).toBeNull();
  });
});
