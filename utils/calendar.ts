export interface Agenda {
  eventId: string;
  description: string;
  expires: number;
}

export interface CalendarLookup {
  code: string;
  title: string;
  email?: string;
  accountHint: string | null;
}

export const calendarPort = 'mtg-harness:calendar-day';
export const lookupTimeout = 24_000;

export function meetingCode(raw: string): string | undefined {
  const url = URL.parse(raw);
  if (url?.origin !== 'https://meet.google.com') return;
  return /^\/(?:meet\/)?([a-z]{3}-[a-z]{4}-[a-z]{3})\/?$/i.exec(url.pathname)?.[1]?.toLowerCase();
}

export function normalizeTitle(value: string): string {
  return value.normalize('NFC').replace(/\s+/g, ' ').trim();
}

export function calendarDayUrl(hint?: string | null): string {
  if (!hint || /^\d+$/.test(hint))
    return `https://calendar.google.com/calendar/u/${hint || '0'}/r/day?pli=1`;
  const url = new URL('https://calendar.google.com/calendar/r/day?pli=1');
  url.searchParams.set('authuser', hint);
  return url.href;
}

export function isCalendarDay(raw: string): boolean {
  const url = URL.parse(raw);
  return (
    url?.origin === 'https://calendar.google.com' &&
    /^\/calendar\/(?:u\/[^/]+\/)?r\/day(?:\/\d{4}\/\d{1,2}\/\d{1,2})?\/?$/.test(url.pathname)
  );
}
