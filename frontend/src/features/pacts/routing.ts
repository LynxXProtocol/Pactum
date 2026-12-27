import { isStellarAddress } from '@/lib/stellar';

/**
 * Durable URL contract for Pactum.
 *
 * Rules:
 * - URLs carry identifiers only (pact id, public profile address, support case id).
 *   They never carry terms, ciphertext, signatures, wallet seeds or contact details.
 * - Every path has a canonical form. Legacy aliases are parsed but redirect to canonical paths.
 * - Parsing is pure and total: malformed URLs return a `malformed` route, unknown paths return
 *   `not-found`. Neither echoes query strings or fragments.
 */

export type DashboardPage =
  | 'dashboard'
  | 'commitments'
  | 'create'
  | 'attest'
  | 'dispute'
  | 'resolve'
  | 'reputation'
  | 'lookup'
  | 'mesh'
  | 'initialize'
  | 'seller-create'
  | 'seller-profile'
  | 'funding'
  | 'delivery'
  | 'receipt'
  | 'session'
  | 'profile'
  | 'mobile-flows'
  | 'status-money';

export type PactRoute =
  | { kind: 'landing' }
  | { kind: 'docs' }
  | { kind: 'dashboard-page'; page: DashboardPage }
  | { kind: 'profile'; address: string }
  | { kind: 'invite'; pactId: string }
  | { kind: 'pact'; pactId: string }
  | { kind: 'receipt'; pactId: string }
  | { kind: 'support'; caseId: string | null }
  | { kind: 'malformed'; path: string; reason: string }
  | { kind: 'not-found'; path: string };

const PACT_ID_RE = /^[1-9][0-9]{0,17}$/;
const SUPPORT_CASE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

const DASHBOARD_PAGES: readonly DashboardPage[] = [
  'dashboard',
  'commitments',
  'create',
  'attest',
  'dispute',
  'resolve',
  'reputation',
  'lookup',
  'mesh',
  'initialize',
  'seller-create',
  'seller-profile',
  'funding',
  'delivery',
  'receipt',
  'session',
  'profile',
  'mobile-flows',
  'status-money',
];

export function isValidPactId(value: string): boolean {
  return PACT_ID_RE.test(value);
}

export function isValidSupportCaseId(value: string): boolean {
  return SUPPORT_CASE_RE.test(value);
}

function decodeSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

function splitPath(input: string): string[] {
  return input.split('/').filter((part) => part.length > 0);
}

function pathFromInput(input: string): string {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) {
    try {
      return new URL(input).pathname;
    } catch {
      return '/';
    }
  }
  const withoutQuery = input.split('?')[0].split('#')[0];
  return withoutQuery.startsWith('/') ? withoutQuery : `/${withoutQuery}`;
}

export function parsePactRoute(input: string): PactRoute {
  const path = pathFromInput(input);
  const rawSegments = splitPath(path);
  const segments: string[] = [];

  for (const raw of rawSegments) {
    const decoded = decodeSegment(raw);
    if (decoded === null) {
      return { kind: 'malformed', path, reason: 'The link contains an invalid encoded character.' };
    }
    if (decoded.includes('/') || decoded.includes('\\') || decoded.includes('\0')) {
      return { kind: 'malformed', path, reason: 'The link contains an invalid path segment.' };
    }
    segments.push(decoded);
  }

  if (segments.length === 0) return { kind: 'landing' };

  const [first, second, third, ...rest] = segments;
  if (rest.length > 0) return { kind: 'not-found', path };

  if (first === 'docs') {
    return segments.length === 1 ? { kind: 'docs' } : { kind: 'not-found', path };
  }

  if (first === 'design' && segments.length === 2) {
    if (second === 'payment-pacts') return { kind: 'dashboard-page', page: 'mobile-flows' };
    if (second === 'status-and-money') return { kind: 'dashboard-page', page: 'status-money' };
  }

  if (first === 'app') {
    if (segments.length === 1) return { kind: 'dashboard-page', page: 'dashboard' };
    if (segments.length === 2 && DASHBOARD_PAGES.includes(second as DashboardPage)) {
      return { kind: 'dashboard-page', page: second as DashboardPage };
    }
    return { kind: 'not-found', path };
  }

  if (first === 'profile' || first === 'reputation') {
    if (segments.length !== 2) return { kind: 'not-found', path };
    if (!isStellarAddress(second)) {
      return {
        kind: 'malformed',
        path,
        reason: 'The profile address is not a valid Stellar address.',
      };
    }
    return { kind: 'profile', address: second };
  }

  if (first === 'pacts') {
    if (segments.length < 2 || segments.length > 3) return { kind: 'not-found', path };
    if (!isValidPactId(second)) {
      return { kind: 'malformed', path, reason: 'The pact ID in this link is not valid.' };
    }
    if (segments.length === 2) return { kind: 'pact', pactId: second };
    if (third === 'invite') return { kind: 'invite', pactId: second };
    if (third === 'receipt') return { kind: 'receipt', pactId: second };
    return { kind: 'not-found', path };
  }

  if (first === 'support') {
    if (segments.length === 1) return { kind: 'support', caseId: null };
    if (segments.length !== 2) return { kind: 'not-found', path };
    if (!isValidSupportCaseId(second)) {
      return {
        kind: 'malformed',
        path,
        reason: 'The support case ID in this link is not valid.',
      };
    }
    return { kind: 'support', caseId: second };
  }

  return { kind: 'not-found', path };
}

/** Canonical path for a route. Always starts with `/` and never includes a query. */
export function buildPactPath(route: PactRoute): string {
  switch (route.kind) {
    case 'landing':
      return '/';
    case 'docs':
      return '/docs';
    case 'dashboard-page':
      if (route.page === 'mobile-flows') return '/design/payment-pacts';
      if (route.page === 'status-money') return '/design/status-and-money';
      return route.page === 'dashboard' ? '/app' : `/app/${route.page}`;
    case 'profile':
      return `/profile/${encodeURIComponent(route.address)}`;
    case 'invite':
      return `/pacts/${encodeURIComponent(route.pactId)}/invite`;
    case 'pact':
      return `/pacts/${encodeURIComponent(route.pactId)}`;
    case 'receipt':
      return `/pacts/${encodeURIComponent(route.pactId)}/receipt`;
    case 'support':
      return route.caseId ? `/support/${encodeURIComponent(route.caseId)}` : '/support';
    case 'malformed':
      return route.path;
    case 'not-found':
      return route.path;
  }
}

/** Compatibility bridge for existing `setActivePage` callers. */
export function pageToPactRoute(page: string): PactRoute | null {
  if (page === 'landing') return { kind: 'landing' };
  if (page === 'docs') return { kind: 'docs' };
  if (DASHBOARD_PAGES.includes(page as DashboardPage)) {
    return { kind: 'dashboard-page', page: page as DashboardPage };
  }
  return null;
}

export function routeToPage(route: PactRoute): 'landing' | 'docs' | DashboardPage | null {
  if (route.kind === 'landing') return 'landing';
  if (route.kind === 'docs') return 'docs';
  if (route.kind === 'dashboard-page') return route.page;
  if (route.kind === 'profile') return 'reputation';
  return null;
}

export function isPactDeepLink(route: PactRoute): boolean {
  return (
    route.kind === 'invite' ||
    route.kind === 'pact' ||
    route.kind === 'receipt' ||
    route.kind === 'support' ||
    route.kind === 'malformed' ||
    route.kind === 'not-found'
  );
}

export function routeTitle(route: PactRoute): string {
  switch (route.kind) {
    case 'invite':
      return 'Pact Invite';
    case 'pact':
      return 'Pact Details';
    case 'receipt':
      return 'Settlement Receipt';
    case 'support':
      return 'Support';
    case 'profile':
      return 'Reputation Lookup';
    case 'malformed':
    case 'not-found':
      return 'Page Not Found';
    default:
      return 'Pactum';
  }
}
