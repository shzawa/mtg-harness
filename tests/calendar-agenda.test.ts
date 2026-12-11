import { afterEach, describe, expect, it, vi } from 'vitest';
import { findAgenda, meetingCode } from '../utils/calendar.ts';

const code = 'abc-defg-hij';
const email = 'host@example.test';
const now = Date.parse('2026-04-15T00:00:00Z');
const event = {
  id: 'occurrence-1',
  etag: '"revision1"',
  status: 'confirmed',
  organizer: { self: true, email },
  start: { dateTime: '2026-04-15T08:50:00+09:00' },
  end: { dateTime: '2026-04-15T09:30:00+09:00' },
  hangoutLink: `https://meet.google.com/${code}`,
  description: 'Agenda',
};
afterEach(() => vi.unstubAllGlobals());

describe('matching an admission to one Calendar occurrence', () => {
  it('recognizes canonical meeting codes on the Meet origin and both supported paths', () => {
    expect(meetingCode(event.hangoutLink)).toBe(code);
    expect(meetingCode(`https://meet.google.com/meet/${code}/?authuser=1#call`)).toBe(code);
    for (const url of [
      'https://example.test/' + code,
      event.hangoutLink + '/other',
      'https://meet.google.com/',
      `https://meet.google.com.example.test/${code}`,
      `http://meet.google.com/${code}`,
      'invalid',
    ])
      expect(meetingCode(url)).toBeUndefined();
  });

  it('pages through the primary calendar and accepts a matching video entry point', async () => {
    const fetch = vi
      .fn<(url: URL, options: { headers: { Authorization: string } }) => Promise<Response>>()
      .mockResolvedValueOnce(
        Response.json({ items: [{ ...event, hangoutLink: undefined }], nextPageToken: 'next' }),
      )
      .mockResolvedValueOnce(
        Response.json({
          items: [
            {
              ...event,
              hangoutLink: undefined,
              conferenceData: {
                entryPoints: [{ entryPointType: 'video', uri: event.hangoutLink }],
              },
            },
          ],
        }),
      )
      .mockResolvedValueOnce(Response.json({ etag: event.etag, description: event.description }));
    vi.stubGlobal('fetch', fetch);
    expect(await findAgenda(code, email, 'test-token', now)).toEqual({
      eventId: event.id,
      description: 'Agenda',
      expires: Date.parse(event.end.dateTime),
    });
    const [url, options] = fetch.mock.calls[1]!;
    expect(url.pathname).toBe('/calendar/v3/calendars/primary/events');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      pageToken: 'next',
      singleEvents: 'true',
      timeMin: '2026-04-15T00:00:00.000Z',
      timeMax: '2026-04-15T00:15:00.000Z',
    });
    expect(options.headers.Authorization).toBe('Bearer test-token');
    expect(url.searchParams.get('fields')).not.toContain('description');
    expect(fetch.mock.calls[2]![0].pathname).toBe(
      '/calendar/v3/calendars/primary/events/occurrence-1',
    );
  });

  it.each([
    ['guest', { organizer: { email } }],
    ['another account', { organizer: { self: true, email: 'other@example.test' } }],
    ['cancelled', { status: 'cancelled' }],
    ['too early', { start: { dateTime: '2026-04-15T00:16:00Z' } }],
    ['different conference', { hangoutLink: 'https://meet.google.com/xyz-qrst-uvw' }],
    ['already ended', { end: { dateTime: '2026-04-14T23:59:59Z' } }],
    ['a link only in the description', { hangoutLink: undefined, description: event.hangoutLink }],
  ])('skips %s', async (_reason, change) => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(Response.json({ items: [{ ...event, ...change }] })),
    );
    expect(await findAgenda(code, email, 'test-token', now)).toBeNull();
  });

  it.each([
    { etag: event.etag, description: ' \n' },
    { etag: '"changed"', description: 'Different agenda' },
  ])('skips an empty or concurrently changed description', async (detail) => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(Response.json({ items: [event] }))
        .mockResolvedValueOnce(Response.json(detail)),
    );
    expect(await findAgenda(code, email, 'test-token', now)).toBeNull();
  });

  it('skips an ambiguous link even when the second event is an invite on a later page', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(Response.json({ items: [event], nextPageToken: 'page2' }))
        .mockResolvedValueOnce(
          Response.json({
            items: [{ ...event, id: 'other', organizer: { self: false }, description: '' }],
          }),
        ),
    );
    expect(await findAgenda(code, email, 'test-token', now)).toBeNull();
  });
});
