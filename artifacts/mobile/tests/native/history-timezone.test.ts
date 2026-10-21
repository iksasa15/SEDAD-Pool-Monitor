import { formatHistoryTimestamp } from '@/utils/formatHistoryTimestamp';

describe('History uses Riyadh display time without altering UTC timestamps', () => {
  const now = new Date('2026-10-21T22:00:00.000Z'); // Oct 22, 1 AM in Riyadh

  it('converts UTC to Riyadh and crosses the date boundary', () => {
    const occurredAt = '2026-10-21T21:30:45.000Z';
    expect(formatHistoryTimestamp(occurredAt, 'alert', now)).toBe('Today · 12:30 AM');
    expect(formatHistoryTimestamp(occurredAt, 'manual', now)).toBe('10/22/2026, 12:30:45 AM');
    expect(occurredAt).toBe('2026-10-21T21:30:45.000Z');
  });

  it('uses the Riyadh calendar for Yesterday and older dates', () => {
    expect(formatHistoryTimestamp('2026-10-21T20:59:00Z', 'alert', now))
      .toBe('Yesterday · 11:59 PM');
    expect(formatHistoryTimestamp('2026-10-19T21:30:00Z', 'alert', now))
      .toBe('Oct 20 · 12:30 AM');
  });

  it('does not use a fixed offset or change noon/midnight formatting', () => {
    expect(formatHistoryTimestamp('2026-01-01T09:00:00Z', 'alert', now))
      .toBe('Jan 1 · 12:00 PM');
    expect(formatHistoryTimestamp('2026-06-30T21:00:00Z', 'alert', now))
      .toBe('Jul 1 · 12:00 AM');
  });
});
