import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { getAgendaMode } from '../utils/agenda-settings';
import { calendarPort, meetingCode, type Agenda, type CalendarLookup } from '../utils/calendar';
import { lookupInCalendar } from '../utils/calendar-tab';
import { isChatUrl } from '../utils/embedded-chat';

const meetOrigin = 'https://meet.google.com';

export default defineBackground(() => {
  const calendarQueue = new Map<number, Promise<Agenda | null>>();

  browser.runtime.onInstalled.addListener(async () => {
    // Drop credentials from the original Calendar API preview.
    await browser.storage.local.remove('calendarConnection');
    await browser.storage.session.remove(['calendarGrant', 'calendarProblem']);
  });

  browser.runtime.onConnect.addListener((port) => {
    const sender = port.sender;
    if (
      port.name !== calendarPort ||
      sender?.id !== browser.runtime.id ||
      sender.frameId !== 0 ||
      URL.parse(sender.url ?? '')?.origin !== meetOrigin ||
      sender.tab?.id === undefined
    )
      return;
    const meetingTab = { windowId: sender.tab.windowId, openerTabId: sender.tab.id };
    const cancellation = new AbortController();
    port.onDisconnect.addListener(() => cancellation.abort());
    const receive = (request: CalendarLookup) => {
      port.onMessage.removeListener(receive);
      // The sender URL can reflect the original document through Meet's client-side navigation.
      if (
        typeof request.code !== 'string' ||
        meetingCode(meetOrigin + '/' + request.code) !== request.code ||
        !request.title?.trim()
      ) {
        port.postMessage(null);
        return;
      }

      // Within a window each lookup needs the foreground until its own Calendar tab closes.
      const previous = calendarQueue.get(meetingTab.windowId) ?? Promise.resolve(null);
      const lookup = previous
        .then(async () => {
          if (cancellation.signal.aborted || (await getAgendaMode()) === 'off') return null;
          return lookupInCalendar(request, meetingTab, cancellation.signal);
        })
        .catch(() => null);
      calendarQueue.set(meetingTab.windowId, lookup);
      void lookup.then((agenda) => {
        if (calendarQueue.get(meetingTab.windowId) === lookup)
          calendarQueue.delete(meetingTab.windowId);
        if (!cancellation.signal.aborted) port.postMessage(agenda);
      });
    };
    port.onMessage.addListener(receive);
  });

  browser.runtime.onMessage.addListener((request, sender) => {
    if (sender.id !== browser.runtime.id || sender.tab?.id === undefined || !sender.url) return;
    if (request.type === 'chat-document' && sender.frameId && isChatUrl(sender.url))
      return Promise.resolve(sender.documentId);
    if (sender.frameId !== 0 || URL.parse(sender.url)?.origin !== meetOrigin) return;
    if (
      request.type === 'frame-command' &&
      typeof request.documentId === 'string' &&
      ['probe', 'draft', 'prepare', 'send', 'clear'].includes(request.action)
    ) {
      return browser.tabs.sendMessage(
        sender.tab.id,
        { type: 'edit-meeting-chat', action: request.action, text: request.text },
        { documentId: request.documentId },
      );
    }
  });
});
