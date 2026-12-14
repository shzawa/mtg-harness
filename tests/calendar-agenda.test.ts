import { describe, expect, it } from 'vitest';
import { calendarDayUrl, isCalendarDay, meetingCode, normalizeTitle } from '../utils/calendar.ts';
import { dayClock, rangeOnDay } from '../utils/calendar-time.ts';

const now = new Date('2026-12-10T15:15:00Z');
describe('matching a meeting against Calendar day view', () => {
  it('opens the requested day and uses an explicit account hint when present', () => {
    expect(calendarDayUrl()).toBe('https://calendar.google.com/calendar/u/0/r/day?pli=1');
    expect(calendarDayUrl('1')).toBe('https://calendar.google.com/calendar/u/1/r/day?pli=1');
    const byEmail = new URL(calendarDayUrl('host+meet@example.test'));
    expect(byEmail.origin).toBe('https://calendar.google.com');
    expect(byEmail.searchParams.get('authuser')).toBe('host+meet@example.test');
    expect(isCalendarDay(byEmail.href)).toBe(true);
    expect(isCalendarDay('https://calendar.google.com/calendar/u/0/r/day/2026/12/11')).toBe(true);
    expect(isCalendarDay('https://calendar.google.com/calendar/u/0/r/eventedit')).toBe(false);
    expect(isCalendarDay('https://example.test/calendar/u/0/r/day')).toBe(false);
  });
  it('compares full room names and canonical Google Meet codes', () => {
    expect(normalizeTitle('  朝会\n  A ')).toBe('朝会 A');
    expect(meetingCode('https://meet.google.com/meet/abc-defg-hij/?authuser=1')).toBe(
      'abc-defg-hij',
    );
    expect(meetingCode('https://meet.google.com.example.test/abc-defg-hij')).toBeUndefined();
  });
  it.each(['GMT+09', 'Asia/Tokyo', 'UTC+09:00'])(
    'honors the calendar timezone %s across midnight',
    (zone) => {
      expect(dayClock(now, zone)).toEqual({ date: '2026-12-11', minute: 15 });
    },
  );
  it.each([
    ['9am to 10am, Daily, Example', 525, true],
    ['9am to 10am, Daily, Example', 524, false],
    ['9am to 10am, Daily, Example', 600, false],
    ['11 – 1pm, Review', 750, true],
    ['12 – 3:45pm, Review', 780, true],
    ['午後2:30～午後3:30、「定例」', 900, true],
    ['午前９時から午前１０時まで、「定例」', 560, true],
    ['午前0時～午前1時15分、「定例」', 25, true],
    ['14:30～15:30、「定例」', 930, false],
    ['All day, Review', 0, true],
  ] as const)('interprets %s at minute %s', (label, minute, expected) => {
    expect(rangeOnDay(label, { date: '2026-12-11', minute })).toBe(expected);
  });
  it('keeps a missing or ambiguous timezone unresolved for name-only matches', () => {
    expect(dayClock(now).minute).toBeUndefined();
    expect(rangeOnDay('09:00～10:00、「定例」', dayClock(now))).toBeUndefined();
    expect(rangeOnDay('終日、「定例」', dayClock(now))).toBe(true);
  });
});
