import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type BrowserContext, type Page, type Worker } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  dayEvent,
  dayPage,
  expectedPost,
  hostEmail,
  roomName,
  roomUrl,
  type DayEvent,
} from './calendar-day-fixture.ts';

const path = fileURLToPath(new URL('../.output/chrome-mv3/', import.meta.url));

let context: BrowserContext;
let worker: Worker;
let profile: string;
let events: DayEvent[], days: Page[], clicks: string[], delay: number;
let accountFor: (url: URL) => string;
const defaultDay = 'https://calendar.google.com/calendar/u/0/r/day?pli=1';

type TestWorker = typeof globalThis & {
  chrome: {
    storage: {
      local: {
        clear(): Promise<void>;
        set(value: object): Promise<void>;
        get(key: string): Promise<Record<string, unknown>>;
      };
    };
    runtime: { getManifest(): { permissions: string[]; host_permissions?: string[] } };
  };
};

async function resetSettings(values: object = {}) {
  await worker.evaluate(async (settings) => {
    const { local } = (globalThis as TestWorker).chrome.storage;
    await local.clear();
    await local.set(settings);
  }, values);
}

async function optionsPage() {
  const page = await context.newPage();
  await page.goto(new URL('/options.html', worker.url()).href);
  await expect.poll(() => page.getByLabel('入室時の予定の説明文').isEnabled()).toBe(true);
  return page;
}

async function closedDays(count: number, exclude?: Page) {
  await expect
    .poll(
      () => {
        const helpers = days.filter((p) => p !== exclude);
        return helpers.length === count && helpers.every((p) => p.isClosed());
      },
      { timeout: 10000 },
    )
    .toBe(true);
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
  url?: string;
  account?: string;
  role?: string;
  framed?: boolean;
  limit?: number;
  draft?: string;
  displayedTitle?: string;
  lobbyPrompt?: string;
  ignoreFirstChatClick?: boolean;
}
async function room({
  account = hostEmail,
  url = roomUrl,
  role = '会議の主催者',
  framed = false,
  limit,
  draft,
  displayedTitle,
  lobbyPrompt,
  ignoreFirstChatClick = false,
}: Room = {}) {
  const page = await context.newPage();
  const chat = framed
    ? '<iframe title="チャット" src="https://chat.google.com/u/0/meeting"></iframe>'
    : composer(false, limit);
  await page.route('https://meet.google.com/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `
    <!doctype html><html lang="ja"><meta charset="utf-8"><title>${lobbyPrompt ? '' : 'Meet - ' + (displayedTitle ? 'abc-defg-hij' : roomName)}</title>
    ${displayedTitle ? '<h1 data-meeting-title>' + displayedTitle + '</h1>' : ''}
    ${lobbyPrompt ? '<h1 class="u6vdEc">' + lobbyPrompt + '</h1>' : ''}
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
      let ignoreFirstChatClick = ${ignoreFirstChatClick};
      for (const [button,panel] of [['people','roster'],['chat','panel']]) {
        el(button).onclick = () => {
          if (button === 'chat' && ignoreFirstChatClick) {
            ignoreFirstChatClick = false;
            return;
          }
          el(panel).hidden = !el(panel).hidden;
          if (!el(panel).hidden) el(button).setAttribute('data-was-open','');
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
  await page.goto(url);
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
  { concurrent: false, timeout: 20000 },
  () => {
    beforeAll(async () => {
      profile = await mkdtemp(join(tmpdir(), 'mtg-agenda-'));
      context = await chromium.launchPersistentContext(profile, {
        channel: 'chromium',
        headless: true,
        ignoreDefaultArgs: ['--disable-extensions'],
        args: [
          `--disable-extensions-except=${path}`,
          `--load-extension=${path}`,
          '--no-proxy-server',
          '--host-resolver-rules=MAP * ~NOTFOUND',
        ],
      });
      context.setDefaultTimeout(5000);
      worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
      await context.exposeBinding('fixtureDayLoaded', ({ page }) => {
        days.push(page);
      });
      await context.exposeBinding('fixtureChipClicked', (_source, id: string) => {
        clicks.push(id);
      });
      await context.route('https://calendar.google.com/**', (route) =>
        route.fulfill({
          contentType: 'text/html',
          body: dayPage(events, accountFor(new URL(route.request().url())), delay),
        }),
      );
    });
    beforeEach(async () => {
      events = [dayEvent()];
      clicks = [];
      days = [];
      delay = 0;
      accountFor = () => hostEmail;
      await resetSettings({ agendaMode: 'send' });
    });
    afterEach(async () => {
      if (context)
        await Promise.all(
          context
            .pages()
            .filter((p) => p.url() !== 'about:blank' && !p.isClosed())
            .map((p) => p.close().catch(() => {})),
        );
    });
    afterAll(async () => {
      try {
        await context?.close();
      } finally {
        if (profile) await rm(profile, { recursive: true, force: true });
      }
    });

    it('opens the day in the foreground and caches only the description before joining', async () => {
      events = [dayEvent({ ignoreFirstClick: true })];
      const ordinary = await context.newPage();
      await ordinary.goto(defaultDay);
      delay = 1200;
      const page = await room();
      await expect.poll(() => days.length).toBe(2);
      const helper = days[1]!;
      expect(helper.url()).toBe(defaultDay);
      expect(await helper.evaluate(() => document.visibilityState)).toBe('visible');
      await closedDays(1, ordinary);
      expect(clicks).toEqual(['occurrence-one', 'occurrence-one']);
      expect(await page.locator('#join').isVisible()).toBe(true);
      expect(await observedPosts(page)).toEqual([]);
      expect(ordinary.isClosed()).toBe(false);
      expect(await ordinary.locator('.pdqVLc').count()).toBe(0);

      events = [dayEvent({ description: '取得後に更新された説明' })];
      await enter(page);
      await expect.poll(() => observedPosts(page)).toEqual([expectedPost]);
      expect(days).toHaveLength(2);
    });

    it('discards a cached description when the tab navigates to another meeting', async () => {
      const page = await room();
      await closedDays(1);
      const nextTitle = '次の会議';
      const nextRoom = 'https://meet.google.com/xyz-qrst-uvw';
      events = [dayEvent({ title: nextTitle, link: nextRoom, description: '次の会議の説明' })];
      await page.evaluate(
        ({ title, url }) => {
          document.title = 'Meet - ' + title;
          history.replaceState(null, '', url);
        },
        { title: nextTitle, url: nextRoom },
      );
      await closedDays(2);
      await enter(page);
      await expect.poll(() => observedPosts(page)).toEqual(['次の会議の説明']);
    });

    it('posts once across simultaneous hosts, reload and rejoin, then posts for a new occurrence', async () => {
      const [a, b] = await Promise.all([room(), room()]);
      await closedDays(2);
      await Promise.all([enter(a), enter(b)]);
      const messages = async () => [...(await observedPosts(a)), ...(await observedPosts(b))];
      await expect.poll(messages).toEqual([expectedPost]);
      await a.reload();
      await enter(a);
      await closedDays(3);
      expect(await observedPosts(a)).toEqual([]);
      const earlier = await observedPosts(b);
      await b.locator('#leave').click();
      await b.locator('#join').waitFor();
      await enter(b);
      await closedDays(4);
      expect(await observedPosts(b)).toEqual(earlier);
      events = [dayEvent({ id: 'next-instance', description: '次回の議題' })];
      await b.locator('#leave').click();
      await b.locator('#join').waitFor();
      await enter(b);
      await expect.poll(() => observedPosts(b)).toContain('次回の議題');
    });

    it('compares exact names and checks the conference link outside the description', async () => {
      events = [
        dayEvent({ id: 'other-title', title: roomName + '（仮）' }),
        dayEvent({
          id: 'other-room',
          link: 'https://meet.google.com/xyz-qrst-uvw',
          description: `<a href="${roomUrl}">別の部屋へのメモ</a>`,
        }),
        dayEvent({
          id: 'correct',
          popupQuery: true,
          link: 'https://www.google.com/url?q=' + encodeURIComponent(roomUrl + '?authuser=1'),
        }),
      ];
      const page = await room();
      await enter(page);
      await expect.poll(() => observedPosts(page)).toEqual([expectedPost]);
      expect(clicks).toEqual(['other-room', 'correct']);
    });

    it('waits for the meeting title when Meet is still showing its join prompt', async () => {
      const page = await room({ lobbyPrompt: '参加の準備は整いましたか？' });
      await page.waitForTimeout(650);
      expect(days).toEqual([]);
      await page.evaluate((title) => {
        document.title = 'Meet - ' + title;
      }, roomName);
      await closedDays(1);
      expect(clicks).toEqual(['occurrence-one']);
      await enter(page);
      await expect.poll(() => observedPosts(page)).toEqual([expectedPost]);
    });

    it('uses the displayed room name when the browser tab only contains the meeting code', async () => {
      const title = '表示された会議名';
      events = [dayEvent({ title })];
      const page = await room({ displayedTitle: title });
      await closedDays(1);
      expect(clicks).toEqual(['occurrence-one']);
      await enter(page);
      await expect.poll(() => observedPosts(page)).toEqual([expectedPost]);
    });

    it('skips a day with no exact title match without clicking other events', async () => {
      events = [dayEvent({ title: roomName + '（別件）' })];
      const page = await room();
      await enter(page);
      await closedDays(1);
      expect(clicks).toEqual([]);
      expect(await observedPosts(page)).toEqual([]);
    });

    it('closes a helper redirected to sign-in', async () => {
      await context.route(
        defaultDay,
        (route) =>
          route.fulfill({
            status: 302,
            headers: { location: 'https://accounts.google.com/ServiceLogin' },
          }),
        { times: 1 },
      );
      const redirected = context.waitForEvent(
        'request',
        (request) => request.url() === 'https://accounts.google.com/ServiceLogin',
      );
      const page = await room();
      const tab = (await redirected).frame().page();
      await expect.poll(() => tab.isClosed(), { timeout: 10000 }).toBe(true);
      expect(clicks).toEqual([]);
      expect(await observedPosts(page)).toEqual([]);
    });

    it.each([
      ['same code on two eligible events', () => [dayEvent(), dayEvent({ id: 'overlap' })]],
      [
        'two titles without a conference link',
        () => [
          dayEvent({ link: '', allDay: true }),
          dayEvent({ id: 'other', link: '', allDay: true }),
        ],
      ],
      [
        'a different conference provider',
        () => [dayEvent({ link: 'https://example.zoom.us/j/12345', allDay: true })],
      ],
      [
        'a different room code',
        () => [dayEvent({ link: 'https://meet.google.com/xyz-qrst-uvw', allDay: true })],
      ],
      [
        'an unrecognized Meet invite link',
        () => [dayEvent({ link: 'https://meet.google.com/lookup/other', allDay: true })],
      ],
      [
        'hidden or blank description',
        () => [dayEvent({ description: ' <br><span style="display:none">非表示</span> ' })],
      ],
      ['no description field', () => [dayEvent({ description: '' })]],
    ] as const)('skips %s', async (_label, fixture) => {
      events = fixture();
      const page = await room();
      await enter(page);
      await closedDays(1);
      expect(clicks.length).toBeGreaterThan(0);
      expect(await page.locator('#panel').isHidden()).toBe(true);
      expect(await observedPosts(page)).toEqual([]);
    });

    it('uses a unique same-name event without a Meet link when its time matches', async () => {
      const now = Date.now();
      events = [
        dayEvent({ id: 'past', start: now - 7200000, end: now - 3600000 }),
        dayEvent({ id: 'current', link: '', start: now - 60000, end: now + 60000 }),
      ];
      const page = await room();
      await enter(page);
      await expect.poll(() => observedPosts(page)).toEqual([expectedPost]);
      expect(clicks).toEqual(['current']);
    });

    it('copies the sole same-name description when the account matches and the popup has no join link', async () => {
      events = [dayEvent({ link: '' })];
      const page = await room();
      await enter(page);
      await expect.poll(() => observedPosts(page)).toEqual([expectedPost]);
    });

    it.each(['共同主催者', 'Guest'])('never writes to chat for a %s', async (role) => {
      const page = await room({ role });
      await closedDays(1);
      await enter(page);
      await page.waitForFunction(
        () =>
          document.querySelector('#people')?.getAttribute('aria-pressed') === 'false' &&
          document.querySelector('#people')?.hasAttribute('data-was-open'),
      );
      expect(await page.locator('#panel').isHidden()).toBe(true);
      expect(await observedPosts(page)).toEqual([]);
    });

    it('opens the Meet account index and retries an account mismatch by email', async () => {
      accountFor = (url) =>
        url.searchParams.get('authuser') === hostEmail ? hostEmail : 'another@example.test';
      const page = await room({ url: roomUrl + '?authuser=1' });
      await enter(page);
      await expect.poll(() => observedPosts(page)).toEqual([expectedPost]);
      expect(new URL(days[0]!.url()).pathname).toBe('/calendar/u/1/r/day');
      expect(new URL(days[1]!.url()).searchParams.get('authuser')).toBe(hostEmail);
      expect(clicks).toEqual(['occurrence-one']);
      await closedDays(2);
    });

    it('skips when Calendar is signed into another account', async () => {
      accountFor = () => 'another@example.test';
      const page = await room();
      await enter(page);
      await closedDays(2);
      expect(clicks).toEqual([]);
      expect(await observedPosts(page)).toEqual([]);
    });

    it('preserves a draft and cancels the helper when the host leaves during popup loading', async () => {
      const first = await room({ draft: '書きかけ' });
      await closedDays(1);
      await enter(first);
      await first.waitForTimeout(650);
      expect(await first.locator('textarea').inputValue()).toBe('書きかけ');
      delay = 1600;
      const second = await room();
      await enter(second);
      await expect.poll(() => clicks.length).toBe(2);
      await second.locator('#leave').click();
      await closedDays(2);
      expect(await observedPosts(second)).toEqual([]);
      expect(await observedPosts(first)).toEqual([]);
    });

    it('stops if the user interacts with the helper and leaves that tab open', async () => {
      delay = 1500;
      const page = await room();
      await expect.poll(() => clicks.length).toBe(1);
      const helper = days[0]!;
      await helper.getByText('GMT+09', { exact: true }).click();
      await helper.locator('#xDetDlgDesc').waitFor();
      expect(helper.isClosed()).toBe(false);
      await enter(page);
      await page.waitForTimeout(550);
      expect(await page.locator('#panel').isHidden()).toBe(true);
      expect(await observedPosts(page)).toEqual([]);
    });

    it('sends through an embedded Google Chat frame', async () => {
      const page = await room({ framed: true });
      await enter(page);
      await expect
        .poll(() => page.frameLocator('#panel iframe').locator('#messages li').allTextContents())
        .toEqual([expectedPost]);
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
      await expect.poll(() => observedPosts(page)).toEqual([expectedPost]);
    });

    it('defaults to an editable draft and only sends after an explicit choice', async () => {
      await resetSettings();
      const manifest = await worker.evaluate(() =>
        (globalThis as TestWorker).chrome.runtime.getManifest(),
      );
      expect(manifest.permissions).toEqual(['storage']);
      expect(manifest.host_permissions ?? []).toEqual([]);
      const options = await optionsPage();
      const mode = options.getByLabel('入室時の予定の説明文');
      expect(await mode.inputValue()).toBe('draft');
      const page = await room({ ignoreFirstChatClick: true });
      await enter(page);
      const input = page.locator('textarea');
      await expect.poll(() => input.inputValue()).toBe(expectedPost);
      expect(await observedPosts(page)).toEqual([]);

      await mode.selectOption('send');
      await expect
        .poll(() => options.getByRole('status').textContent())
        .toBe('設定を保存しました。');
      await input.fill('自分で編集した議題');
      expect(await observedPosts(page)).toEqual([]);
      await page.getByRole('button', { name: '送信', exact: true }).click();
      expect(await observedPosts(page)).toEqual(['自分で編集した議題']);
      await page.reload();
      await enter(page);
      await closedDays(2);
      expect(await observedPosts(page)).toEqual([]);
      expect(await input.inputValue()).toBe('');

      events = [dayEvent({ id: 'next-event', description: '次回は自動送信' })];
      await page.locator('#leave').click();
      await enter(page);
      await expect.poll(() => observedPosts(page)).toEqual(['次回は自動送信']);
      await mode.selectOption('off');
      await expect
        .poll(() =>
          worker.evaluate(() => (globalThis as TestWorker).chrome.storage.local.get('agendaMode')),
        )
        .toEqual({ agendaMode: 'off' });
      const other = await room();
      await enter(other);
      await other.waitForTimeout(750);
      expect(days).toHaveLength(3);
      expect(await other.locator('#panel').isHidden()).toBe(true);
    });

    it('leaves the full description editable even when it exceeds the send limit or no Send control is available', async () => {
      await resetSettings();
      const page = await room({ limit: 6 });
      await page.locator('form button').evaluate((button) => button.remove());
      await enter(page);
      await expect.poll(() => page.locator('textarea').inputValue()).toBe(expectedPost);
      expect(await observedPosts(page)).toEqual([]);
    });

    it('leaves an editable draft in embedded Chat without sending', async () => {
      await resetSettings();
      const page = await room({ framed: true });
      await enter(page);
      const chat = page.frameLocator('#panel iframe');
      const draft = chat.getByRole('textbox');
      await expect.poll(() => draft.innerText()).toBe(expectedPost);
      expect(await chat.locator('#messages li').count()).toBe(0);
      await draft.fill('編集して送信');
      await chat.getByRole('button', { name: '送信' }).click();
      expect(await chat.locator('#messages li').allTextContents()).toEqual(['編集して送信']);
    });

    it('hands a draft to only one tab and respects a draft the host clears', async () => {
      await resetSettings();
      const [a, b] = await Promise.all([room(), room()]);
      await closedDays(2);
      await Promise.all([enter(a), enter(b)]);
      const drafts = async () =>
        Promise.all([a.locator('textarea').inputValue(), b.locator('textarea').inputValue()]);
      await expect.poll(async () => (await drafts()).filter(Boolean)).toEqual([expectedPost]);
      const drafted = (await drafts())[0] ? a : b;
      await drafted.locator('textarea').fill('');
      await drafted.locator('#leave').click();
      await enter(drafted);
      await closedDays(3);
      expect(await drafts()).toEqual(['', '']);
      expect([...(await observedPosts(a)), ...(await observedPosts(b))]).toEqual([]);
    });

    it('retains text entered by the host while Calendar is loading', async () => {
      await resetSettings();
      delay = 1400;
      const page = await room();
      await enter(page);
      await expect.poll(() => clicks.length).toBe(1);
      await page.locator('#chat').click();
      await page.locator('textarea').fill('書きかけのメモ');
      await closedDays(1);
      expect(await page.locator('textarea').inputValue()).toBe('書きかけのメモ');
      expect(await observedPosts(page)).toEqual([]);
    });

    it('cancels an in-flight send when the host switches to drafts', async () => {
      delay = 1400;
      const options = await optionsPage();
      const page = await room();
      await enter(page);
      await expect.poll(() => clicks.length).toBe(1);
      await options.getByLabel('入室時の予定の説明文').selectOption('draft');
      await closedDays(1);
      expect(await observedPosts(page)).toEqual([]);
      expect(await page.locator('#panel').isHidden()).toBe(true);
      await page.locator('#leave').click();
      await enter(page);
      await expect.poll(() => page.locator('textarea').inputValue()).toBe(expectedPost);
      expect(await observedPosts(page)).toEqual([]);
    });

    it.each([
      [true, 'draft'],
      [false, 'off'],
    ] as const)('treats the older preview preference %s as %s', async (legacy, expected) => {
      await resetSettings({ agendaPostingEnabled: legacy });
      const options = await optionsPage();
      expect(await options.getByLabel('入室時の予定の説明文').inputValue()).toBe(expected);
      const page = await room();
      await enter(page);
      if (!legacy) await page.waitForTimeout(750);
      await expect
        .poll(() => page.locator('textarea').inputValue())
        .toBe(legacy ? expectedPost : '');
      expect(days).toHaveLength(legacy ? 1 : 0);
      expect(await observedPosts(page)).toEqual([]);
    });

    it('posts long descriptions in order without breaking a surrogate pair', async () => {
      events = [dayEvent({ description: '12345😀議事録ABC' })];
      const page = await room({ limit: 6 });
      await enter(page);
      await expect.poll(() => observedPosts(page)).toEqual(['12345', '😀議事録A', 'BC']);
    });
  },
);
