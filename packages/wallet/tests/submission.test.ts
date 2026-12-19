import { describe, expect, it, vi } from 'vitest';
import {
  submitWithSequenceReconciliation,
  type SubmissionAdapter,
} from '../src/submission';

type Simulation = { transaction: string; expiresAt: number; economicIntentHash: string };

function adapter(overrides: Partial<SubmissionAdapter<string, string, string, string, string>> = {}) {
  let sequence = 10;
  return {
    getSequence: vi.fn(async () => sequence++),
    simulate: vi.fn(async (_account: string, _sequence: string | number, intent: string): Promise<Simulation> => ({
      transaction: `tx:${intent}`,
      expiresAt: 10_000,
      economicIntentHash: intent,
    })),
    approve: vi.fn(async (simulation: Simulation) => `approval:${simulation.economicIntentHash}`),
    sign: vi.fn(async (transaction: string, approval: string) => `signed:${transaction}:${approval}`),
    submit: vi.fn(async (signed: string) => signed),
    isSequenceConflict: (error: unknown) => error instanceof Error && error.message === 'sequence conflict',
    isSimulationExpired: (error: unknown) => error instanceof Error && error.message === 'simulation expired',
    ...overrides,
  };
}

describe('PACT-063 sequence-aware submission', () => {
  it('serializes parallel submissions for the same source account', async () => {
    const calls: string[] = [];
    const shared = adapter({
      getSequence: vi.fn(async () => {
        calls.push('sequence-start');
        await Promise.resolve();
        calls.push('sequence-end');
        return calls.filter((item) => item === 'sequence-end').length;
      }),
    });
    await Promise.all([
      submitWithSequenceReconciliation('GACCOUNT', 'one', shared),
      submitWithSequenceReconciliation('gaccount', 'two', shared),
    ]);
    expect(shared.getSequence).toHaveBeenCalledTimes(2);
    expect(calls).toEqual(['sequence-start', 'sequence-end', 'sequence-start', 'sequence-end']);
  });

  it('rebuilds after a sequence conflict and reuses approval when intent is unchanged', async () => {
    const shared = adapter({
      submit: vi.fn()
        .mockRejectedValueOnce(new Error('sequence conflict'))
        .mockResolvedValueOnce('confirmed'),
    });
    await expect(submitWithSequenceReconciliation('GACCOUNT', 'same-intent', shared)).resolves.toBe('confirmed');
    expect(shared.getSequence).toHaveBeenCalledTimes(2);
    expect(shared.simulate).toHaveBeenCalledTimes(2);
    expect(shared.approve).toHaveBeenCalledTimes(1);
    expect(shared.sign).toHaveBeenCalledTimes(2);
  });

  it('requires fresh approval when the rebuilt economic intent changes', async () => {
    const simulations = [
      { transaction: 'tx-old', expiresAt: 10_000, economicIntentHash: 'intent-old' },
      { transaction: 'tx-new', expiresAt: 10_000, economicIntentHash: 'intent-new' },
    ];
    const shared = adapter({
      simulate: vi.fn(async () => simulations.shift()!),
      submit: vi.fn()
        .mockRejectedValueOnce(new Error('sequence conflict'))
        .mockResolvedValueOnce('confirmed'),
    });
    await expect(submitWithSequenceReconciliation('GACCOUNT', 'input', shared)).resolves.toBe('confirmed');
    expect(shared.approve).toHaveBeenCalledTimes(2);
    expect(shared.sign).toHaveBeenNthCalledWith(2, 'tx-new', 'approval:intent-new');
  });

  it('refreshes an expired simulation before signing', async () => {
    let tick = 1;
    const shared = adapter({
      simulate: vi.fn()
        .mockResolvedValueOnce({ transaction: 'stale', expiresAt: 0, economicIntentHash: 'intent' })
        .mockResolvedValueOnce({ transaction: 'fresh', expiresAt: 100, economicIntentHash: 'intent' }),
    });
    await expect(
      submitWithSequenceReconciliation('GACCOUNT', 'intent', shared, { now: () => tick }),
    ).resolves.toContain('signed:fresh');
    expect(shared.sign).toHaveBeenCalledTimes(1);
    expect(shared.simulate).toHaveBeenCalledTimes(2);
  });

  it('does not retry unrelated provider or wallet failures', async () => {
    const shared = adapter({ sign: vi.fn().mockRejectedValue(new Error('user rejected')) });
    await expect(submitWithSequenceReconciliation('GACCOUNT', 'intent', shared)).rejects.toThrow('user rejected');
    expect(shared.getSequence).toHaveBeenCalledTimes(1);
  });
});
