import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { performance } from 'node:perf_hooks';

import { compileRuleSet, createAstResolver, type RuleSet } from '../../src/lib/ast/index.ts';
import {
  FIXTURE_PACTS,
  FLOW_SCREENS,
  applyPactAction,
  buildActionRequest,
  evaluateActionGate,
  resolveScenario,
} from '../../src/lib/paymentPactFlow.ts';

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[idx] ?? 0;
}

describe('browser responsiveness & pilot workload budgets (PACT-140 / #464)', () => {
  it('keeps 50-rule AST form validation p95 well under the 16ms typing frame budget', () => {
    const ruleSet: RuleSet = {
      version: 1,
      rules: Array.from({ length: 50 }, (_, i) => ({
        field: `field_${i}`,
        message: `field_${i} out of pilot bounds`,
        assert: {
          kind: 'and',
          operands: [
            {
              kind: 'compare',
              op: '>',
              left: { kind: 'call', fn: 'toNumber', args: [{ kind: 'field', name: `field_${i}` }] },
              right: { kind: 'lit', value: -1000 },
            },
            {
              kind: 'compare',
              op: '<',
              left: { kind: 'call', fn: 'toNumber', args: [{ kind: 'field', name: `field_${i}` }] },
              right: { kind: 'lit', value: 1000 },
            },
          ],
        },
      })),
    };

    const compiled = compileRuleSet(ruleSet);
    const resolver = createAstResolver(compiled, { now: () => 1_700_000_000_000 });
    const values: Record<string, string> = {};
    for (let i = 0; i < 50; i += 1) values[`field_${i}`] = String(i);

    for (let i = 0; i < 100; i += 1) resolver(values);

    const samples: number[] = [];
    for (let i = 0; i < 500; i += 1) {
      const t0 = performance.now();
      resolver(values);
      samples.push(performance.now() - t0);
    }
    samples.sort((a, b) => a - b);
    const p95Ms = percentile(samples, 0.95);
    assert.ok(p95Ms < 16, `expected p95 < 16ms, got ${p95Ms.toFixed(3)}ms`);
  });

  it('keeps payment pact action gates and paginated inbox slicing responsive under 500 active pacts', () => {
    const pacts = Array.from({ length: 500 }, (_, idx) => ({
      ...FIXTURE_PACTS.accepted,
      id: `pact-pilot-${idx}`,
      status: idx % 3 === 0 ? ('Funded' as const) : ('Accepted' as const),
    }));

    const sliceSamples: number[] = [];
    const maxPageSize = 50;
    const maxDomRows = 30;
    for (let i = 0; i < 200; i += 1) {
      const t0 = performance.now();
      const page = pacts.filter((p) => p.status === 'Accepted').slice(0, maxPageSize);
      const renderedRows = page.slice(0, 20);
      assert.ok(page.length <= maxPageSize);
      assert.ok(renderedRows.length <= maxDomRows);
      sliceSamples.push(performance.now() - t0);
    }
    sliceSamples.sort((a, b) => a - b);
    assert.ok(percentile(sliceSamples, 0.95) < 16);

    const transitionSamples: number[] = [];
    for (let i = 0; i < 300; i += 1) {
      const t0 = performance.now();
      const gate = evaluateActionGate(
        buildActionRequest(
          FLOW_SCREENS['buyer-fund'],
          resolveScenario(FLOW_SCREENS['buyer-fund'], 'ready'),
        ),
      );
      assert.equal(gate.allowed, true);
      const res = applyPactAction({
        pact: FIXTURE_PACTS.accepted,
        action: 'fund',
        role: 'buyer',
        now: FIXTURE_PACTS.accepted.fundBy - 5,
        walletConnected: true,
        networkAvailable: true,
      });
      assert.equal(res.ok, true);
      transitionSamples.push(performance.now() - t0);
    }
    transitionSamples.sort((a, b) => a - b);
    assert.ok(percentile(transitionSamples, 0.95) < 8);
  });

  it('degrades explicitly when network is unavailable, wallet disconnects, or action is pending', () => {
    const unavailable = resolveScenario(FLOW_SCREENS['buyer-fund'], 'unavailable');
    const unavailableGate = evaluateActionGate(
      buildActionRequest(FLOW_SCREENS['buyer-fund'], unavailable),
    );
    assert.equal(unavailableGate.allowed, false);
    assert.equal(unavailableGate.code, 'NETWORK_UNAVAILABLE');

    const pending = resolveScenario(FLOW_SCREENS['buyer-fund'], 'pending');
    const pendingGate = evaluateActionGate(buildActionRequest(FLOW_SCREENS['buyer-fund'], pending));
    assert.equal(pendingGate.allowed, false);
    assert.equal(pendingGate.code, 'ACTION_PENDING');

    const disconnected = resolveScenario(FLOW_SCREENS['buyer-fund'], 'ready', {
      walletConnected: false,
    });
    const disconnectedGate = evaluateActionGate(
      buildActionRequest(FLOW_SCREENS['buyer-fund'], disconnected),
    );
    assert.equal(disconnectedGate.allowed, false);
    assert.equal(disconnectedGate.code, 'WALLET_REQUIRED');
  });
});
