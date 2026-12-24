import { describe, expect, it } from 'vitest';
import {
  buildPactPath,
  parsePactRoute,
  pageToPactRoute,
  routeToPage,
  type PactRoute,
} from '../routing';

const VALID_ADDRESS = 'GBY54VG5G4A7DC4D6YJ6GHD4X4QW2AR43JLYZ2QVWSHKACWK3BLDR5IX';

describe('pact routing', () => {
  it('parses and builds every canonical route', () => {
    const routes: PactRoute[] = [
      { kind: 'landing' },
      { kind: 'docs' },
      { kind: 'dashboard-page', page: 'dashboard' },
      { kind: 'dashboard-page', page: 'commitments' },
      { kind: 'dashboard-page', page: 'lookup' },
      ...(
        [
          'seller-create',
          'seller-profile',
          'funding',
          'delivery',
          'receipt',
          'session',
          'profile',
          'mobile-flows',
          'status-money',
        ] as const
      ).map((page): PactRoute => ({ kind: 'dashboard-page', page })),
      { kind: 'profile', address: VALID_ADDRESS },
      { kind: 'invite', pactId: '42' },
      { kind: 'pact', pactId: '42' },
      { kind: 'receipt', pactId: '42' },
      { kind: 'support', caseId: null },
      { kind: 'support', caseId: 'CASE-123' },
    ];

    for (const route of routes) {
      const path = buildPactPath(route);
      expect(parsePactRoute(path)).toEqual(route);
    }
  });

  it('maps legacy reputation URLs to the canonical profile route', () => {
    expect(parsePactRoute(`/reputation/${VALID_ADDRESS}`)).toEqual({
      kind: 'profile',
      address: VALID_ADDRESS,
    });
    expect(buildPactPath({ kind: 'profile', address: VALID_ADDRESS })).toBe(
      `/profile/${VALID_ADDRESS}`,
    );
  });

  it('accepts absolute URLs and ignores query and hash', () => {
    expect(parsePactRoute(`https://pactum.example/pacts/7/receipt?secret=do-not-leak#top`)).toEqual(
      {
        kind: 'receipt',
        pactId: '7',
      },
    );
  });

  it('rejects malformed pact, profile and support identifiers without echoing query data', () => {
    expect(parsePactRoute('/pacts/abc?terms=private')).toEqual({
      kind: 'malformed',
      path: '/pacts/abc',
      reason: 'The pact ID in this link is not valid.',
    });
    expect(parsePactRoute('/profile/not-an-address').kind).toBe('malformed');
    expect(parsePactRoute('/support/bad%2Fcase').kind).toBe('malformed');
    expect(parsePactRoute('/pacts/%E0%A4%A').kind).toBe('malformed');
  });

  it('returns not-found for unknown paths and extra segments', () => {
    expect(parsePactRoute('/unknown/path').kind).toBe('not-found');
    expect(parsePactRoute('/pacts/1/extra').kind).toBe('not-found');
    expect(parsePactRoute('/app/not-a-page').kind).toBe('not-found');
  });

  it('keeps page compatibility helpers stable', () => {
    const route = pageToPactRoute('commitments');
    expect(route).toEqual({ kind: 'dashboard-page', page: 'commitments' });
    expect(routeToPage(route!)).toBe('commitments');
    expect(pageToPactRoute('unknown-page')).toBeNull();
  });
});
