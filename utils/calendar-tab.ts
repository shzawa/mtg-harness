import { browser } from 'wxt/browser';
import {
  calendarDayUrl,
  calendarPort,
  lookupTimeout,
  type Agenda,
  type CalendarLookup,
} from './calendar';

export type CalendarResult = Agenda | 'wrong-account' | null;

// A port ties the helper tab to this particular admission, including cancellation
// on leaving the call, changing routes, disabling the feature or closing the Meet tab.
export function requestAgenda(
  request: CalendarLookup,
  signal: AbortSignal,
): Promise<Agenda | null> {
  if (signal.aborted) return Promise.resolve(null);
  const port = browser.runtime.connect({ name: calendarPort });
  return new Promise((resolve) => {
    const finish = (agenda: Agenda | null) => {
      signal.removeEventListener('abort', cancel);
      port.onDisconnect.removeListener(cancel);
      port.disconnect();
      resolve(agenda);
    };
    const cancel = () => finish(null);
    port.onDisconnect.addListener(cancel);
    port.onMessage.addListener(finish);
    signal.addEventListener('abort', cancel, { once: true });
    port.postMessage(request);
  });
}

async function readDayTab(
  url: string,
  request: CalendarLookup,
  windowId: number,
  signal: AbortSignal,
): Promise<CalendarResult> {
  const tab = await browser.tabs.create({ windowId, url: 'about:blank', active: false });
  if (tab.id === undefined) return null;
  const id = tab.id;
  let owned = true;
  const close = () => {
    if (!owned) return;
    owned = false;
    return browser.tabs.remove(id).catch(() => {});
  };
  const removed = (tabId: number) => {
    if (tabId === id) owned = false;
  };
  // If the user takes over this tab, leave it open and stop using its contents.
  const activated: Parameters<typeof browser.tabs.onActivated.addListener>[0] = ({ tabId }) => {
    if (tabId === id) {
      owned = false;
      void browser.tabs
        .sendMessage(id, { type: 'calendar-cancel' }, { frameId: 0 })
        .catch(() => {});
    }
  };
  browser.tabs.onRemoved.addListener(removed);
  browser.tabs.onActivated.addListener(activated);
  signal.addEventListener('abort', close, { once: true });
  try {
    // Establish ownership and cancellation before navigating the tab.
    if ((await browser.tabs.get(id)).active) owned = false;
    if (!owned || signal.aborted) return null;
    await browser.tabs.update(id, { url });
    let completeSince: number | undefined;
    while (owned && !signal.aborted) {
      const ready = await browser.tabs
        .sendMessage(id, { type: 'calendar-ready' }, { frameId: 0 })
        .catch(() => false);
      if (ready) {
        if (!owned || signal.aborted) return null;
        const result: CalendarResult = await browser.tabs.sendMessage(
          id,
          { type: 'read-calendar-event', request },
          { frameId: 0 },
        );
        return owned && !signal.aborted ? result : null;
      }
      const page = await browser.tabs.get(id);
      if (page.status === 'complete') {
        completeSince ??= Date.now();
        if (Date.now() - completeSince > 1200) return null;
      } else completeSince = undefined;
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
    return null;
  } finally {
    signal.removeEventListener('abort', close);
    browser.tabs.onRemoved.removeListener(removed);
    browser.tabs.onActivated.removeListener(activated);
    await close();
  }
}

export async function lookupInCalendar(
  request: CalendarLookup,
  windowId: number,
  cancellation: AbortSignal,
): Promise<Agenda | null> {
  const signal = AbortSignal.any([cancellation, AbortSignal.timeout(lookupTimeout)]);
  if (signal.aborted) return null;
  const url = calendarDayUrl(request.accountHint);
  const result = await readDayTab(url, request, windowId, signal);
  if (result !== 'wrong-account') return result;
  if (!request.email || signal.aborted) return null;
  const retryUrl = calendarDayUrl(request.email);
  if (retryUrl === url) return null;
  const retry = await readDayTab(retryUrl, request, windowId, signal);
  return retry === 'wrong-account' ? null : retry;
}
