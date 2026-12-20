import { FIXTURE_SCENARIOS, type FixtureScenario } from './fixtureGateway';

export const BUYER_FUNDING_DEMO_PREFIX = '/demo/pacts/pay';

/** `/demo/pacts/pay` or `/demo/pacts/pay/<scenario>`; null for any other path. */
export function parseBuyerFundingDemoRoute(pathname: string): FixtureScenario | null {
  const normalized = pathname.replace(/\/+$/, '');
  if (normalized === BUYER_FUNDING_DEMO_PREFIX) return 'happy';
  if (!normalized.startsWith(`${BUYER_FUNDING_DEMO_PREFIX}/`)) return null;
  const id = normalized.slice(BUYER_FUNDING_DEMO_PREFIX.length + 1);
  return FIXTURE_SCENARIOS.some((scenario) => scenario.id === id) ? (id as FixtureScenario) : null;
}

/** A demo-only clock that can be skipped forward to show stale and expired states. */
export function createDemoClock() {
  let offsetMs = 0;
  return {
    now: () => Date.now() + offsetMs,
    skip: (ms: number) => {
      offsetMs += ms;
    },
  };
}
