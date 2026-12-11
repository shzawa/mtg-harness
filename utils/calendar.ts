const meetOrigin = 'https://meet.google.com';
const earlyJoinMs = 15 * 60_000;

export function meetingCode(url: string): string | undefined {
  const location = URL.parse(url);
  if (location?.origin !== meetOrigin) return;
  return /^\/(?:meet\/)?([a-z]{3}-[a-z]{4}-[a-z]{3})\/?$/i
    .exec(location.pathname)?.[1]
    ?.toLowerCase();
}

interface CalendarEvent {
  id: string;
  etag: string;
  status?: string;
  organizer?: { self?: boolean; email?: string };
  start: { dateTime?: string; date?: string };
  end: { dateTime?: string; date?: string };
  hangoutLink?: string;
  conferenceData?: { entryPoints?: { entryPointType: string; uri: string }[] };
}

export interface Agenda {
  eventId: string;
  description: string;
  expires: number;
}

// events.list applies timeMin to event end and timeMax to event start, including
// all-day events in the calendar's timezone. singleEvents expands recurring instances.
export async function findAgenda(
  code: string,
  email: string,
  token: string,
  now = Date.now(),
): Promise<Agenda | null> {
  const url = new URL('https://www.googleapis.com/calendar/v3/calendars/primary/events');
  url.search = new URLSearchParams({
    singleEvents: 'true',
    timeMin: new Date(now).toISOString(),
    timeMax: new Date(now + earlyJoinMs).toISOString(),
    fields:
      'nextPageToken,items(id,etag,status,organizer(self,email),start,end,hangoutLink,conferenceData(entryPoints(entryPointType,uri)))',
  }).toString();
  async function get<T>(resource: URL): Promise<T> {
    const response = await fetch(resource, {
      headers: { Authorization: `Bearer ${token}` },
      credentials: 'omit',
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error(`Calendar API: ${response.status}`);
    return response.json();
  }
  let match: CalendarEvent | undefined;
  let pageToken: string | undefined;
  do {
    if (pageToken) url.searchParams.set('pageToken', pageToken);
    const page = await get<{ items?: CalendarEvent[]; nextPageToken?: string }>(url);
    for (const event of page.items ?? []) {
      if (event.status === 'cancelled') continue;
      if (event.start?.dateTime && Date.parse(event.start.dateTime) >= now + earlyJoinMs) continue;
      if (event.end?.dateTime && Date.parse(event.end.dateTime) <= now) continue;
      const links = [
        event.hangoutLink,
        ...(event.conferenceData?.entryPoints ?? [])
          .filter((entry) => entry.entryPointType === 'video')
          .map((entry) => entry.uri),
      ];
      if (!links.some((link) => link && meetingCode(link) === code)) continue;
      // Count guest events and empty descriptions too: reusing a Meet link
      // must never select a different event merely because it has an agenda.
      if (match) return null;
      match = event;
    }
    pageToken = page.nextPageToken;
  } while (pageToken);

  if (
    !match?.id ||
    !match.organizer?.self ||
    match.organizer.email?.toLowerCase() !== email.toLowerCase() ||
    !match.etag
  )
    return null;
  // For a date-only end, allow for every calendar timezone before pruning the marker.
  const expires = match.end.dateTime
    ? Date.parse(match.end.dateTime)
    : Date.parse(match.end.date ?? '') + 86_400_000;
  if (!Number.isFinite(expires) || expires <= now) return null;
  // Only read this event's description. If the event changed since the list
  // call, its organizer or conference may have changed as well.
  const details = new URL(url.origin + url.pathname + '/' + encodeURIComponent(match.id));
  details.searchParams.set('fields', 'etag,description');
  const event = await get<{ etag: string; description?: string }>(details);
  if (event.etag !== match.etag || !event.description?.trim()) return null;
  return { eventId: match.id, description: event.description, expires };
}
