import { describe, expect, it } from 'vitest';
import { readRetryDelay, shouldRetryRead } from '../features/pacts/appErrors';
import { queryClient } from './queryClient';

describe('shared queryClient retry boundaries (PACT-111)', () => {
  const defaults = queryClient.getDefaultOptions();

  it('retries reads with the classified policy and backoff', () => {
    expect(defaults.queries?.retry).toBe(shouldRetryRead);
    expect(defaults.queries?.retryDelay).toBe(readRetryDelay);
  });

  it('never repeats a mutation automatically', () => {
    expect(defaults.mutations?.retry).toBe(false);
  });

  it('retries a transient read failure and gives up on a permanent one', async () => {
    let calls = 0;
    const transient = queryClient.fetchQuery({
      queryKey: ['pact-111', 'transient'],
      queryFn: async () => {
        calls += 1;
        if (calls === 1) throw new Error('Failed to fetch');
        return 'ok';
      },
      retryDelay: 0,
    });
    await expect(transient).resolves.toBe('ok');
    expect(calls).toBe(2);

    let permanentCalls = 0;
    await expect(
      queryClient.fetchQuery({
        queryKey: ['pact-111', 'permanent'],
        queryFn: async () => {
          permanentCalls += 1;
          throw Object.assign(new Error('Not found'), { status: 404 });
        },
        retryDelay: 0,
      }),
    ).rejects.toThrow('Not found');
    expect(permanentCalls).toBe(1);
  });
});
