import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { formatDeadline, parseLocalDateTime } from './deadlinePresentation';
import {
  formatDeadline as formatDeadlineRemote,
  parseLocalDateTime as parseLocalDateTimeRemote,
} from '../../../frontend-wizard-remote/src/lib/deadline.ts';

const LIB_URL = new URL('./deadlinePresentation.ts', import.meta.url).href;
const WIZARD_LIB_URL = new URL('../../../frontend-wizard-remote/src/lib/deadline.ts', import.meta.url).href;

function runInTimeZone<T>(timeZone: string, source: string): T {
  const script = `
    import * as host from ${JSON.stringify(LIB_URL)};
    import * as wizard from ${JSON.stringify(WIZARD_LIB_URL)};
    const fixtures = ${JSON.stringify(BOUNDARY_FIXTURES)};
    const result = (${source})(host, wizard, fixtures);
    process.stdout.write(JSON.stringify(result));
  `;
  const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, TZ: timeZone },
    encoding: 'utf8',
  });
  return JSON.parse(stdout) as T;
}

/**
 * Canonical UTC timestamps are Unix seconds built from the server's ISO value.
 * America/New_York rules in 2026: EST is UTC-5, EDT is UTC-4,
 * spring jump is 2026-03-08 02:00 -> 03:00, fall back is 2026-11-01 02:00 -> 01:00.
 */
const BOUNDARY_FIXTURES = [
  { label: 'standard time', local: '2026-01-15T09:30', utc: '2026-01-15T14:30:00.000Z' },
  { label: 'spring before jump', local: '2026-03-08T01:30', utc: '2026-03-08T06:30:00.000Z' },
  { label: 'spring after jump', local: '2026-03-08T03:30', utc: '2026-03-08T07:30:00.000Z' },
  { label: 'fall back earlier occurrence', local: '2026-11-01T01:30', utc: '2026-11-01T05:30:00.000Z' },
  { label: 'year boundary', local: '2026-12-31T23:59', utc: '2027-01-01T04:59:00.000Z' },
];

const SKIPPED_LOCAL_TIME = '2026-03-08T02:30';

describe('parseLocalDateTime', () => {
  it('parses a valid local datetime without treating it as UTC', () => {
    const parsed = parseLocalDateTime('2026-12-23T14:30');
    expect(parsed).not.toBeNull();
    expect(parsed?.getFullYear()).toBe(2026);
    expect(parsed?.getMonth()).toBe(11);
    expect(parsed?.getDate()).toBe(23);
    expect(parsed?.getHours()).toBe(14);
    expect(parsed?.getMinutes()).toBe(30);
  });

  it('rejects malformed and impossible calendar dates', () => {
    expect(parseLocalDateTime('not-a-date')).toBeNull();
    expect(parseLocalDateTime('2026-02-30T10:00')).toBeNull();
    expect(parseLocalDateTime('2026-12-23')).toBeNull();
  });

  it('matches canonical server UTC timestamps in a real America/New_York timezone', () => {
    const results = runInTimeZone<
      { local: string; iso: string | null; serverSeconds: number; formatted: string; utcFormatted: string }[]
    >(
      'America/New_York',
      `(host, wizard, fixtures) => fixtures.map((fixture) => {
        const parsed = host.parseLocalDateTime(fixture.local);
        const serverSeconds = Math.floor(Date.parse(fixture.utc) / 1000);
        return {
          local: fixture.local,
          iso: parsed ? parsed.toISOString() : null,
          serverSeconds,
          formatted: host.formatDeadline(serverSeconds),
          utcFormatted: new Intl.DateTimeFormat(undefined, {
            year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
            timeZone: 'UTC',
          }).format(new Date(serverSeconds * 1000)),
        };
      })`,
    );

    results.forEach((result, index) => {
      const fixture = BOUNDARY_FIXTURES[index];
      expect(result.iso, fixture.label).toBe(fixture.utc);
      expect(result.serverSeconds, fixture.label).toBe(Math.floor(Date.parse(fixture.utc) / 1000));
      expect(result.formatted, fixture.label).toContain('(America/New_York)');
    });

    const yearBoundary = results[BOUNDARY_FIXTURES.length - 1];
    expect(yearBoundary.formatted).toContain('2026');
    expect(yearBoundary.utcFormatted).toContain('2027');
  });

  it('rejects local times skipped by a daylight-saving jump in a real America/New_York timezone', () => {
    const results = runInTimeZone<{ skipped: boolean; before: string | null; after: string | null }[]>(
      'America/New_York',
      `(host, wizard, fixtures) => [{
        skipped: host.parseLocalDateTime(${JSON.stringify(SKIPPED_LOCAL_TIME)}) !== null,
        before: host.parseLocalDateTime(fixtures[1].local)?.toISOString() ?? null,
        after: host.parseLocalDateTime(fixtures[2].local)?.toISOString() ?? null,
      }]`,
    );
    expect(results[0].skipped).toBe(false);
    expect(results[0].before).toBe('2026-03-08T06:30:00.000Z');
    expect(results[0].after).toBe('2026-03-08T07:30:00.000Z');
  });

  it('uses the earlier occurrence for a repeated fall-back hour', () => {
    const results = runInTimeZone<string[]>(
      'America/New_York',
      `(host, wizard, fixtures) => [host.parseLocalDateTime(fixtures[3].local).toISOString()]`,
    );
    expect(results[0]).toBe('2026-11-01T05:30:00.000Z');
  });
});

describe('formatDeadline', () => {
  it('includes an explicit timezone reference', () => {
    const value = new Date(2026, 11, 23, 14, 30);
    const result = formatDeadline(value);
    expect(result).toContain('2026');
    expect(result).toContain(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });

  it('formats a canonical UTC timestamp in an explicit timezone', () => {
    const serverSeconds = Math.floor(Date.parse('2027-01-01T04:59:00.000Z') / 1000);
    const result = formatDeadline(serverSeconds, 'America/New_York');
    expect(result).toContain('2026');
    expect(result).toContain('America/New_York');
    expect(result).not.toContain('2027');
  });

  it('handles invalid timestamps safely', () => {
    expect(formatDeadline(Number.NaN)).toBe('Invalid date');
  });
});

describe('wizard remote deadline helper', () => {
  it('matches the frontend helper for parsing and formatting', () => {
    for (const fixture of BOUNDARY_FIXTURES) {
      expect(parseLocalDateTimeRemote(fixture.local)?.toISOString()).toBe(
        parseLocalDateTime(fixture.local)?.toISOString(),
      );
      const serverSeconds = Math.floor(Date.parse(fixture.utc) / 1000);
      expect(formatDeadlineRemote(serverSeconds, 'America/New_York')).toBe(
        formatDeadline(serverSeconds, 'America/New_York'),
      );
    }
    expect(parseLocalDateTimeRemote('not-a-date')).toBeNull();
    expect(formatDeadlineRemote(Number.NaN)).toBe('Invalid date');
  });

  it('applies the same daylight-saving rules in a real America/New_York timezone', () => {
    const results = runInTimeZone<{ skipped: boolean; before: string | null }[]>(
      'America/New_York',
      `(host, wizard, fixtures) => [{
        skipped: wizard.parseLocalDateTime(${JSON.stringify(SKIPPED_LOCAL_TIME)}) !== null,
        before: wizard.parseLocalDateTime(fixtures[1].local)?.toISOString() ?? null,
      }]`,
    );
    expect(results[0].skipped).toBe(false);
    expect(results[0].before).toBe('2026-03-08T06:30:00.000Z');
  });
});
