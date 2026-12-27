/**
 * datetime-local values are wall-clock values in the contributor's local timezone.
 * Reject invalid dates and local times skipped by a daylight-saving transition.
 * During a repeated fall-back hour, Date uses the earlier occurrence consistently.
 */
export function parseLocalDateTime(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value);
  if (!match) return null;
  const [, y, m, d, h, min, sec = '0'] = match;
  const parts = [y, m, d, h, min, sec].map(Number);
  const [year, month, day, hour, minute, second] = parts;
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
  const date = new Date(0);
  date.setFullYear(year, month - 1, day);
  date.setHours(hour, minute, second, 0);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day ||
      date.getHours() !== hour || date.getMinutes() !== minute || date.getSeconds() !== second) return null;
  return date;
}

export function formatDeadline(value: number | Date, timeZone?: string): string {
  const date = value instanceof Date ? value : new Date(value * 1000);
  if (!Number.isFinite(date.getTime())) return 'Invalid date';
  const zone = timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const formatted = new Intl.DateTimeFormat(undefined, {
    year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
    timeZoneName: 'short',
    ...(zone ? { timeZone: zone } : {}),
  }).format(date);
  return zone ? `${formatted} (${zone})` : formatted;
}
