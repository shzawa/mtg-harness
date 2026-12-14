import { browser } from 'wxt/browser';
import {
  calendarDayUrl,
  calendarPort,
  lookupTimeout,
  type Agenda,
  type CalendarLookup,
} from './calendar';

export type CalendarResult = Agenda | 'wrong-account' | 'taken-over' | null;
type MeetingTab = { windowId: number; openerTabId: number };

// A port ties the helper tab to the current meeting, including cancellation
// on leaving the call, changing routes, disabling the feature or closing the Meet tab.
export async function requestAgenda(
  request: CalendarLookup,
  signal: AbortSignal,
): Promise<Agenda | null> {
  if (signal.aborted) return null;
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
  meetingTab: MeetingTab,
  signal: AbortSignal,
): Promise<Exclude<CalendarResult, 'taken-over'>> {
  // Google Calendar opens the event details only while the tab is visible.
  const tab = await browser.tabs.create({ ...meetingTab, url, active: true });
  if (tab.id === undefined) return null;
  const id = tab.id;
  let owned = true;
  let closing: Promise<void> | undefined;
  const close = () => {
    if (owned) {
      owned = false;
      closing = browser.tabs.remove(id).catch(() => {});
    }
    return closing;
  };
  const removed = (tabId: number) => {
    if (tabId === id) owned = false;
  };
  browser.tabs.onRemoved.addListener(removed);
  signal.addEventListener('abort', close, { once: true });
  try {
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
        if (result === 'taken-over') {
          owned = false;
          return null;
        }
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
    await close();
  }
}

export async function lookupInCalendar(
  request: CalendarLookup,
  meetingTab: MeetingTab,
  cancellation: AbortSignal,
): Promise<Agenda | null> {
  const signal = AbortSignal.any([cancellation, AbortSignal.timeout(lookupTimeout)]);
  if (signal.aborted) return null;
  const url = calendarDayUrl(request.accountHint);
  const result = await readDayTab(url, request, meetingTab, signal);
  if (result !== 'wrong-account') return result;
  if (!request.email || signal.aborted) return null;
  const retryUrl = calendarDayUrl(request.email);
  if (retryUrl === url) return null;
  const retry = await readDayTab(retryUrl, request, meetingTab, signal);
  return retry === 'wrong-account' ? null : retry;
}
