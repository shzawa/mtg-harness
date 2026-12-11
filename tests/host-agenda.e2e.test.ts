import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type BrowserContext, type Page, type Worker } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const path = fileURLToPath(new URL('../.output/chrome-mv3/', import.meta.url));
const meet = 'https://meet.google.com/abc-defg-hij';
const email = 'host@example.test';
const clientId = 'fixture.apps.googleusercontent.com';
const description = '議題<br>資料：<a href="https://example.test/doc">メモ</a>';
const posted = '議題\n資料：メモ (https://example.test/doc)';
let context: BrowserContext;
let worker: Worker;
let profile: string;

interface FixtureEvent {
  id: string;
  etag: string;
  hangoutLink: string;
  organizer: { email: string; self: boolean };
  description: string;
  start: { dateTime: string };
  end: { dateTime: string };
}
type TestWorker = typeof globalThis & {
  chrome: {
    storage: Record<
      'local' | 'session',
      { set(value: object): Promise<void>; clear(): Promise<void> }
    >;
  };
  fixtureEvent: FixtureEvent;
  calendarRequests: number;
};
function calendarEvent(changes: Partial<FixtureEvent> = {}): FixtureEvent {
  return {
    id: 'first-instance',
    etag: '"fixture-revision"',
    hangoutLink: meet,
    organizer: { email, self: true },
    description,
    start: { dateTime: new Date(Date.now() - 60_000).toISOString() },
    end: { dateTime: new Date(Date.now() + 30 * 60_000).toISOString() },
    ...changes,
  };
}
async function setEvent(changes: Partial<FixtureEvent>) {
  await worker.evaluate((event) => {
    (globalThis as TestWorker).fixtureEvent = event;
  }, calendarEvent(changes));
}

const composer = (rich: boolean, limit?: number) => `
  <form onsubmit="return false">${
    rich
      ? '<div role="textbox" contenteditable="true" aria-label="Meeting conversation"></div>'
      : `<textarea aria-label="全員にメッセージを送信" ${limit ? `maxlength="${limit}"` : ''}></textarea>`
  }
    <button aria-label="送信" type="button" disabled>➤</button></form>
  <ol id="messages"></ol>
  <script>
    const input = document.querySelector('textarea,[contenteditable]');
    const send = document.querySelector('[aria-label="送信"]');
    input.oninput = () => { send.disabled = !(input.value ?? input.innerText); };
    send.onclick = () => {
      const item = document.createElement('li'); item.textContent = input.value ?? input.innerText;
      document.querySelector('#messages').append(item);
      if (input.tagName === 'TEXTAREA') input.value = ''; else input.textContent = '';
      send.disabled = true;
    };
  </script>`;
interface Room {
  account?: string;
  role?: string;
  framed?: boolean;
  limit?: number;
  draft?: string;
}
async function room({
  account = email,
  role = '会議の主催者',
  framed = false,
  limit,
  draft,
}: Room = {}) {
  const page = await context.newPage();
  const chat = framed
    ? '<iframe title="チャット" src="https://chat.google.com/u/0/meeting"></iframe>'
    : composer(false, limit);
  await page.route('https://meet.google.com/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `
    <!doctype html><html lang="ja"><meta charset="utf-8">
    <aside id="account"><span>${account}</span><button>アカウントを切り替え</button></aside>
    <button id="join">参加</button>
    <main id="call" hidden>
      <button id="leave" aria-label="通話から退出">退出</button>
      <button id="people" aria-label="全員を表示" aria-pressed="false">参加者</button>
      <aside id="roster" hidden><div role="listitem"><div>テスト（自分）</div><div>${role}</div></div></aside>
      <button id="chat" aria-label="全員とチャット" aria-pressed="false">チャット</button>
      <section id="panel" ${draft ? '' : 'hidden'}>${chat}</section>
    </main>
    <script>
      const el = (id) => document.getElementById(id);
      el('join').onclick = () => { el('call').hidden = false; el('account').hidden = el('join').hidden = true; };
      el('leave').onclick = () => { el('call').hidden = true; el('account').hidden = el('join').hidden = false; };
      for (const [button,panel] of [['people','roster'],['chat','panel']]) {
        el(button).onclick = () => {
          el(panel).hidden = !el(panel).hidden;
          el(button).setAttribute('aria-pressed', String(!el(panel).hidden));
        };
      }
    </script></html>`,
    }),
  );
  if (framed)
    await page.route('https://chat.google.com/**', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><meta charset="utf-8">' + composer(true),
      }),
    );
  await page.goto(meet);
  if (draft)
    await page.locator('textarea').evaluate((input, value) => {
      (input as HTMLTextAreaElement).value = value;
    }, draft);
  return page;
}
async function enter(page: Page) {
  await page.locator('#join').click();
}
async function observedPosts(page: Page) {
  return page.locator('#messages li').allTextContents();
}

describe(
  'automatic meeting agenda in the built extension',
  { concurrent: false, timeout: 15_000 },
  () => {
    beforeAll(async () => {
      profile = await mkdtemp(join(tmpdir(), 'mtg-agenda-'));
      context = await chromium.launchPersistentContext(profile, {
        channel: 'chromium',
        headless: true,
        ignoreDefaultArgs: ['--disable-extensions'],
        args: [`--disable-extensions-except=${path}`, `--load-extension=${path}`],
      });
      context.setDefaultTimeout(5_000);
      worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    });
    beforeEach(async () => {
      await worker.evaluate(
        async ({ email, clientId, event }) => {
          const world = globalThis as TestWorker;
          await world.chrome.storage.local.clear();
          await world.chrome.storage.session.set({
            calendarGrant: { email, clientId, token: 'fixture', expires: Date.now() + 3600_000 },
          });
          await world.chrome.storage.local.set({ calendarConnection: { email, clientId } });
          world.fixtureEvent = event;
          world.calendarRequests = 0;
          world.fetch = async (input, init) => {
            const url = new URL(String(input));
            const events = '/calendar/v3/calendars/primary/events';
            if (
              url.origin !== 'https://www.googleapis.com' ||
              new Headers(init?.headers).get('Authorization') !== 'Bearer fixture'
            )
              throw new Error('Unexpected request');
            const { description, ...metadata } = world.fixtureEvent;
            if (url.pathname === events) {
              world.calendarRequests++;
              return Response.json({ items: [metadata] });
            }
            if (url.pathname === events + '/' + metadata.id)
              return Response.json({ description, etag: metadata.etag });
            throw new Error('Unexpected calendar resource');
          };
        },
        { email, clientId, event: calendarEvent() },
      );
    });
    afterEach(async () => {
      if (context)
        await Promise.all(
          context
            .pages()
            .filter((p) => p.url() !== 'about:blank')
            .map((p) => p.close()),
        );
    });
    afterAll(async () => {
      try {
        await context?.close();
      } finally {
        if (profile) await rm(profile, { recursive: true, force: true });
      }
    });

    it('posts once after the host joins, including simultaneous tabs, reload and a new recurrence', async () => {
      const [a, b] = await Promise.all([room(), room()]);
      expect(await worker.evaluate(() => (globalThis as TestWorker).calendarRequests)).toBe(0);
      await Promise.all([enter(a), enter(b)]);
      const messages = async () => [...(await observedPosts(a)), ...(await observedPosts(b))];
      await expect.poll(messages).toEqual([posted]);
      await a.reload();
      await enter(a);
      await expect
        .poll(() => worker.evaluate(() => (globalThis as TestWorker).calendarRequests))
        .toBeGreaterThanOrEqual(3);
      expect(await observedPosts(a)).toEqual([]);
      await setEvent({ id: 'second-instance', description: '次回の議題' });
      await b.locator('#leave').click();
      await b.locator('#join').waitFor();
      await enter(b);
      await expect.poll(() => observedPosts(b)).toContain('次回の議題');
    });

    it.each([
      ['different signed-in Meet account', { account: 'guest@example.test' }, {}],
      ['calendar invitee', {}, { organizer: { self: false, email: 'other@example.test' } }],
      ['Meet co-host', { role: '共同主催者' }, {}],
      ['empty description', {}, { description: ' <br> ' }],
      ['unrelated conference', {}, { hangoutLink: 'https://meet.google.com/xyz-qrst-uvw' }],
    ] as const)('skips %s', async (_case, settings, changes) => {
      await setEvent(changes);
      const page = await room(settings);
      await enter(page);
      await page.waitForTimeout(1000);
      expect(await observedPosts(page)).toEqual([]);
      expect(await page.locator('#panel').isHidden()).toBe(true);
    });

    it('preserves a user draft and stops when the user leaves during lookup', async () => {
      const page = await room({ draft: '書きかけ' });
      await enter(page);
      await expect
        .poll(() => worker.evaluate(() => (globalThis as TestWorker).calendarRequests))
        .toBe(1);
      expect(await page.locator('textarea').inputValue()).toBe('書きかけ');
      expect(await observedPosts(page)).toEqual([]);
      const second = await room();
      await worker.evaluate(() => {
        const original = globalThis.fetch;
        globalThis.fetch = async (...args) => {
          const response = await original(...args);
          await new Promise((resolve) => setTimeout(resolve, 600));
          return response;
        };
      });
      await enter(second);
      await expect
        .poll(() => worker.evaluate(() => (globalThis as TestWorker).calendarRequests))
        .toBe(2);
      await second.locator('#leave').click();
      await second.waitForTimeout(900);
      expect(await observedPosts(second)).toEqual([]);
    });

    it('sends through an embedded Google Chat frame', async () => {
      const page = await room({ framed: true });
      await enter(page);
      await expect
        .poll(() => page.frameLocator('#panel iframe').locator('#messages li').allTextContents())
        .toEqual([posted]);
    });

    it('recognizes the English controls and the local host row', async () => {
      const page = await room({ role: 'Meeting host' });
      await page.evaluate(() => {
        document.querySelector('#account button')!.textContent = 'Switch account';
        const row = document.querySelector('#roster [role="listitem"]')!;
        row.setAttribute('aria-label', 'Fixture (You)');
        row.firstElementChild!.textContent = 'Fixture';
        row.lastElementChild!.setAttribute('aria-label', 'Meeting host');
        row.lastElementChild!.textContent = '★';
        for (const [selector, label] of Object.entries({
          '#leave': 'Leave call',
          '#people': 'Show everyone',
          '#chat': 'Chat with everyone',
          textarea: 'Send a message to everyone',
          'form button': 'Send a message',
        }))
          document.querySelector(selector)!.setAttribute('aria-label', label);
      });
      await enter(page);
      await expect.poll(() => observedPosts(page)).toEqual([posted]);
    });

    it('turns off posting when disconnected in the extension options', async () => {
      const options = await context.newPage();
      await options.goto(new URL('/options.html', worker.url()).href);
      await options.locator('#disconnect').click();
      await expect
        .poll(() => options.locator('#status').textContent())
        .toBe('自動投稿はオフです。');
      const page = await room();
      await enter(page);
      await page.waitForTimeout(750);
      expect(await worker.evaluate(() => (globalThis as TestWorker).calendarRequests)).toBe(0);
      expect(await page.locator('#panel').isHidden()).toBe(true);
    });

    it('posts long descriptions in order without breaking a surrogate pair', async () => {
      await setEvent({ description: '12345😀議事録ABC' });
      const page = await room({ limit: 6 });
      await enter(page);
      await expect.poll(() => observedPosts(page)).toEqual(['12345', '😀議事録A', 'BC']);
    });
  },
);
