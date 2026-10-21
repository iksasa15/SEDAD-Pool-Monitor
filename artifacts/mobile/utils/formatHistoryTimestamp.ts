const timeZone = 'Asia/Riyadh';

const calendarDate = new Intl.DateTimeFormat('en-US', {
  timeZone, year: 'numeric', month: 'numeric', day: 'numeric',
});
const alertDate = new Intl.DateTimeFormat('en-US', {
  timeZone, month: 'short', day: 'numeric',
});
const alertTime = new Intl.DateTimeFormat('en-US', {
  timeZone, hour: 'numeric', minute: '2-digit',
});
const activityDateTime = new Intl.DateTimeFormat('en-US', {
  timeZone, year: 'numeric', month: 'numeric', day: 'numeric',
  hour: 'numeric', minute: '2-digit', second: '2-digit',
});

// Compare calendar days in Riyadh, not the server/device's local calendar.
function dayNumber(date: Date): number {
  const parts = calendarDate.formatToParts(date);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value);
  return Date.UTC(value('year'), value('month') - 1, value('day')) / 86_400_000;
}

/** Format only at display time; never shift or rewrite the stored UTC instant. */
export function formatHistoryTimestamp(
  occurredAt: string,
  kind: 'alert' | 'manual',
  now = new Date(),
): string {
  const date = new Date(occurredAt);
  if (!Number.isFinite(date.getTime())) return 'Time unavailable';
  if (kind === 'manual') return activityDateTime.format(date);
  const daysAgo = dayNumber(now) - dayNumber(date);
  const label = daysAgo === 0 ? 'Today' : daysAgo === 1 ? 'Yesterday' : alertDate.format(date);
  return `${label} · ${alertTime.format(date)}`;
}
