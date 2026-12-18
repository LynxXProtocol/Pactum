import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatDeadline, parseLocalDateTime } from './deadlinePresentation';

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

  it('rejects wall-clock times skipped by daylight-saving transitions', () => {
    vi.stubEnv('TZ', 'America/New_York');
    expect(parseLocalDateTime('2026-03-08T02:30')).toBeNull();
  });
});

describe('formatDeadline', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('includes an explicit timezone reference', () => {
    const value = new Date(2026, 11, 23, 14, 30);
    const result = formatDeadline(value);
    expect(result).toContain('2026');
    expect(result).toContain(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });

  it('handles invalid timestamps safely', () => {
    expect(formatDeadline(Number.NaN)).toBe('Invalid date');
  });
});
