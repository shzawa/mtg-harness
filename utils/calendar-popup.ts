import {
  isCalendarDay,
  meetingCode,
  normalizeTitle,
  type Agenda,
  type CalendarLookup,
} from './calendar';
import { dayClock, rangeOnDay, type DayClock } from './calendar-time';
import type { CalendarResult } from './calendar-tab';
import { accountEmail, visible } from './meet-chat';

const descriptionField =
  '#xDetDlgDesc,[data-event-description],[data-description],[aria-label="説明"],[aria-label="Description" i]';
const chipSelector = '[data-eventchip],[data-eventid][role="button"]';
const all = <T extends Element = HTMLElement>(root: ParentNode, selector: string) => [
  ...root.querySelectorAll<T>(selector),
];

function waitFor<T>(
  read: () => T | undefined,
  signal: AbortSignal,
  ms: number,
): Promise<T | undefined> {
  return new Promise((resolve) => {
    const finish = (value?: T) => {
      observer.disconnect();
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      resolve(value);
    };
    const cancel = () => finish();
    const check = () => {
      const value = read();
      if (value !== undefined) finish(value);
    };
    const observer = new MutationObserver(check);
    const timer = setTimeout(cancel, ms);
    observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
    else check();
  });
}

function displayZone(): string | undefined {
  const primary = document.querySelector<HTMLElement>(
    '[data-primary-timezone],main[data-timezone],[role="main"][data-timezone]',
  );
  const zone = primary?.dataset.primaryTimezone || primary?.dataset.timezone;
  if (zone) return zone;
  const offsets = new Set<string>();
  const main = document.querySelector('main,[role="main"]') ?? document.body;
  // In the ordinary day grid the time ruler is labelled e.g. "GMT+09".
  for (const el of all(
    main,
    '[aria-label^="GMT"],[aria-label^="UTC"],[title^="GMT"],[title^="UTC"],span,div',
  )) {
    if (el.childElementCount || el.closest('[data-eventchip],[role="dialog"]')) continue;
    const text = (el.getAttribute('aria-label') || el.title || el.textContent || '').trim();
    if (/^(?:GMT|UTC)(?:[+\-−]\d{1,2}(?::?\d{2})?)?$/.test(text) && visible(el)) offsets.add(text);
  }
  return offsets.size === 1 ? [...offsets][0] : undefined;
}

function timestamp(raw?: string | null): number | undefined {
  if (!raw) return;
  if (/^\d{10}(?:\d{3})?$/.test(raw)) return Number(raw) * (raw.length === 10 ? 1000 : 1);
  if (!/T.*(?:Z|[+-]\d\d:\d\d)$/i.test(raw)) return;
  const epoch = Date.parse(raw);
  return Number.isFinite(epoch) ? epoch : undefined;
}

function candidates(title: string, clock: DayClock, now: number) {
  const result = new Map<
    string,
    { chip: HTMLElement; button: HTMLElement; inWindow: boolean | undefined; start?: number }
  >();
  for (const chip of all(document, chipSelector)) {
    if (
      chip.parentElement?.closest(chipSelector) ||
      chip.closest('[role="dialog"],[role="menu"]') ||
      !visible(chip)
    )
      continue;
    const button = chip.matches('[role="button"],button')
      ? chip
      : chip.querySelector<HTMLElement>('[role="button"],button');
    if (!button || !visible(button)) continue;
    const summary = chip.querySelector<HTMLElement>('[data-event-title],.I0UMhf,.WBi6vc');
    const label = normalizeTitle(
      chip.querySelector('.XuJrye')?.textContent ||
        chip.getAttribute('aria-label') ||
        button.getAttribute('aria-label') ||
        '',
    );
    const named = chip.dataset.eventTitle || summary?.dataset.eventTitle || summary?.textContent;
    const exact = named
      ? normalizeTitle(named) === title
      : label === title ||
        label.includes(`、「${title}」、`) ||
        label.includes(`, ${title}, `) ||
        all(button, 'span,div').some(
          (el) => !el.childElementCount && normalizeTitle(el.textContent ?? '') === title,
        );
    if (!exact) continue;
    const times = all<HTMLTimeElement>(chip, 'time[datetime]');
    const start = timestamp(chip.dataset.startTime ?? chip.dataset.start ?? times[0]?.dateTime);
    const end = timestamp(chip.dataset.endTime ?? chip.dataset.end ?? times[1]?.dateTime);
    const inWindow =
      start !== undefined && end !== undefined
        ? start <= now + 15 * 60_000 && now < end
        : rangeOnDay(label, clock);
    if (inWindow === false) continue;
    const id = chip.dataset.eventid;
    const key = id ? JSON.stringify([id, start ?? label]) : String(result.size);
    result.set(key, { chip, button, inWindow, start });
  }
  return result;
}

function popup(title: string): HTMLElement | undefined {
  for (const heading of all(
    document,
    '#rAECCd,[role="dialog"] [role="heading"],[role="dialog"] h1,[role="dialog"] h2',
  )) {
    if (normalizeTitle(heading.innerText) !== title || !visible(heading)) continue;
    const container = heading.closest<HTMLElement>('[role="dialog"],dialog,#xDetDlg,.pdqVLc');
    if (container) return container;
    for (let p = heading.parentElement; p && p !== document.body; p = p.parentElement)
      if (p.querySelector('#xDetDlgCloseBu')) return p;
  }
}

// Let Calendar finish populating the same popup after it mounts its heading.
async function settle(root: HTMLElement, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  await new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(quiet);
      clearTimeout(limit);
      observer.disconnect();
      signal.removeEventListener('abort', finish);
      resolve();
    };
    let quiet = setTimeout(finish, 180);
    const limit = setTimeout(finish, 1200);
    const observer = new MutationObserver(() => {
      clearTimeout(quiet);
      quiet = setTimeout(finish, 180);
    });
    observer.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
    });
    signal.addEventListener('abort', finish, { once: true });
  });
}

function linkTarget(raw: string): URL | null {
  const url = URL.parse(raw, location.href);
  if (url?.origin === 'https://www.google.com' && url.pathname === '/url') {
    const target = url.searchParams.get('q') || url.searchParams.get('url');
    if (target) return URL.parse(target);
  }
  return url;
}

function descriptionText(field: HTMLElement): string {
  function read(node: Node): string {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
    if (
      !(node instanceof HTMLElement) ||
      node.matches('script,style,template,[hidden],[aria-hidden="true"]')
    )
      return '';
    if (
      node.matches('.XuJrye') &&
      /^(?:説明|Description)\s*[:：]?$/i.test(node.textContent?.trim() || '')
    )
      return '';
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden') return '';
    if (node.tagName === 'BR') return '\n';
    const text = Array.from(node.childNodes, read).join('');
    if (node instanceof HTMLAnchorElement) {
      const url = linkTarget(node.href);
      if (url && /^https?:$/.test(url.protocol) && url.href !== text.trim())
        return text.trim() ? `${text} (${url.href})` : url.href;
    }
    if (node.tagName === 'LI') return `\n• ${text}\n`;
    if (node.matches('div,p,ul,ol,blockquote,h1,h2,h3')) return `\n${text}\n`;
    return text;
  }
  return read(field)
    .replace(/\u00a0/g, ' ')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function conferenceLinks(root: HTMLElement) {
  const codes = new Set<string>();
  let otherConference = false;
  const videoField = '#xDetDlgVideo,#xDetDlgVC,[data-conference-url],[data-conference-uri]';
  for (const el of all(root, 'a[href],' + videoField)) {
    if (
      el.closest(
        descriptionField + ',#xDetDlgLoc,[data-location],#xDetDlgAtt,[data-attachments]',
      ) ||
      !visible(el)
    )
      continue;
    const raw = el.dataset.conferenceUrl || el.dataset.conferenceUri || el.getAttribute('href');
    const url = raw ? linkTarget(raw) : null;
    const code = url ? meetingCode(url.href) : undefined;
    if (code) codes.add(code);
    else if (
      url &&
      (url.origin === 'https://meet.google.com' ||
        /(?:^|\.)(?:zoom\.(?:us|com)|webex\.com|teams\.(?:microsoft\.com|live\.com))$/i.test(
          url.hostname,
        ) ||
        el.closest(videoField))
    )
      otherConference = true;
    if (!raw && el.matches(videoField)) {
      const address = el.innerText.match(/\bmeet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}\b/i)?.[0];
      const fromText = address && meetingCode('https://' + address);
      if (fromText) codes.add(fromText);
    }
  }
  return { codes, otherConference };
}

async function openDetails(
  title: string,
  findButton: () => HTMLElement | undefined,
  active: () => boolean,
  signal: AbortSignal,
): Promise<HTMLElement | undefined> {
  // The chip can appear before Calendar handles clicks, or be replaced as the grid loads.
  for (const wait of [800, 2200]) {
    if (!active()) return;
    const open = popup(title);
    if (open) return open;
    const button = findButton();
    if (button?.isConnected && visible(button)) {
      button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      button.focus({ preventScroll: true });
      button.click();
    }
    const detail = await waitFor(() => popup(title), signal, wait);
    if (detail) return detail;
  }
}

export async function readCalendarPopup(
  request: CalendarLookup,
  signal: AbortSignal,
): Promise<CalendarResult> {
  const day = new URL(location.href);
  const accountPath = day.pathname.split('/r/day')[0];
  let today: string | undefined;
  const active = () => {
    const url = new URL(location.href);
    if (
      signal.aborted ||
      !isCalendarDay(url.href) ||
      url.pathname.split('/r/day')[0] !== accountPath ||
      url.searchParams.get('authuser') !== day.searchParams.get('authuser')
    )
      return false;
    // Opening details may add an eid/hash, or Calendar may expand /day to today's date.
    const date = /\/day\/(\d{4})\/(\d{1,2})\/(\d{1,2})\/?$/.exec(url.pathname);
    return (
      !date ||
      !today ||
      date
        .slice(1)
        .map((part) => part.padStart(2, '0'))
        .join('-') === today
    );
  };
  const currentAccount = () => (request.email ? accountEmail() : undefined);
  if (!active()) return null;
  const email = request.email && (await waitFor(currentAccount, signal, 4500));
  if (request.email && (!email || email !== request.email)) return email ? 'wrong-account' : null;
  const loaded = await waitFor(
    () => candidates(request.title, { date: '' }, Date.now()).size || undefined,
    signal,
    5500,
  );
  if (!loaded || !active()) return null;
  const now = Date.now();
  const clock = dayClock(new Date(now), displayZone());
  today = clock.date;
  if (!active()) return null;
  const matches = candidates(request.title, clock, now);

  let linked: Agenda | undefined, byName: Agenda | undefined;
  for (const [key, { chip, inWindow, start }] of matches) {
    const detail = await openDetails(
      request.title,
      () => candidates(request.title, clock, now).get(key)?.button,
      active,
      signal,
    );
    if (!detail || !active()) return null;
    if (
      !(await waitFor(
        () =>
          (!detail.matches('[aria-busy="true"]') &&
            detail.querySelector(descriptionField + ',#xDetDlgCal')) ||
          undefined,
        signal,
        2000,
      ))
    )
      return null;
    await settle(detail, signal);
    if (!active() || detail !== popup(request.title) || detail.matches('[aria-busy="true"]'))
      return null;
    const { codes, otherConference } = conferenceLinks(detail);
    const field = all(detail, descriptionField).find(visible);
    const when = normalizeTitle(
      detail.querySelector('#xDetDlgWhen .AzuXid,time[datetime]')?.textContent ?? '',
    );
    const timely = inWindow ?? rangeOnDay(when.split(/[·⋅]/).at(-1) ?? '', clock);
    const hasDate =
      /\d{4}[-/]\d|\d{1,2}月\d{1,2}日|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d/i.test(
        when,
      );
    const occurrence = start ?? (hasDate ? when : clock.date + ' ' + when);
    const agenda = {
      eventId: JSON.stringify([request.code, chip.dataset.eventid || request.title, occurrence]),
      description: field ? descriptionText(field) : '',
      expires: now + 32 * 86_400_000,
    };
    if (timely !== false && codes.has(request.code)) {
      if (codes.size !== 1 || linked) return null;
      linked = agenda;
    } else if (
      timely !== false &&
      !codes.size &&
      !otherConference &&
      request.email &&
      matches.size === 1
    )
      byName = agenda;
    if (matches.size > 1) {
      const close = detail.querySelector<HTMLElement>(
        '#xDetDlgCloseBu,button[aria-label="Close" i],button[aria-label="閉じる"]',
      );
      if (!close || !visible(close)) return null;
      close.click();
      if (!(await waitFor(() => !popup(request.title) || undefined, signal, 1500))) return null;
    }
  }
  // A changed grid/account invalidates the selection made from the first snapshot.
  const fresh = candidates(request.title, clock, now);
  if (
    !active() ||
    (request.email && currentAccount() !== request.email) ||
    matches.size !== fresh.size ||
    [...matches.keys()].some((key) => !fresh.has(key))
  )
    return null;
  const agenda = linked ?? byName;
  return agenda?.description ? agenda : null;
}
