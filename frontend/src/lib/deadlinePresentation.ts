/**
 * Converts a datetime-local value using the browser's local timezone.
 * Non-existent wall-clock times (for example, during a spring DST jump) are rejected.
 * Ambiguous fall-back times use JavaScript's "compatible" choice: the earlier occurrence.
 */
export function parseLocalDateTime(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value);
  if (!match) return null;

  const [, yearText, monthText, dayText, hourText, minuteText, secondText = '0'] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return null;
  }

  const date = new Date(0);
  date.setFullYear(year, month - 1, day);
  date.setHours(hour, minute, second, 0);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getHours() !== hour ||
    date.getMinutes() !== minute ||
    date.getSeconds() !== second
  ) {
    return null;
  }
  return date;
}

export function formatDeadline(value: number | Date, timeZone?: string): string {
  const date = value instanceof Date ? value : new Date(value * 1000);
  if (!Number.isFinite(date.getTime())) return 'Invalid date';

  const resolvedTimeZone = timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const formatted = new Intl.DateTimeFormat(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
    ...(resolvedTimeZone ? { timeZone: resolvedTimeZone } : {}),
  }).format(date);
  return resolvedTimeZone ? `${formatted} (${resolvedTimeZone})` : formatted;
}
