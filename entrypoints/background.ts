import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { calendarPort, meetingCode, type CalendarLookup } from '../utils/calendar';
import { lookupInCalendar } from '../utils/calendar-tab';
import { isChatUrl } from '../utils/embedded-chat';

export default defineBackground(() => {
  browser.runtime.onInstalled.addListener(async () => {
    // Preserve the opt-in of an earlier preview, then discard its old connection.
    const saved = await browser.storage.local.get(['calendarConnection', 'agendaPostingEnabled']);
    if (saved.calendarConnection && saved.agendaPostingEnabled === undefined)
      await browser.storage.local.set({ agendaPostingEnabled: true });
    await browser.storage.local.remove('calendarConnection');
    await browser.storage.session.remove(['calendarGrant', 'calendarProblem']);
  });

  browser.runtime.onConnect.addListener((port) => {
    const sender = port.sender;
    const code = meetingCode(sender?.url ?? '');
    if (
      port.name !== calendarPort ||
      sender?.id !== browser.runtime.id ||
      sender.frameId !== 0 ||
      !code ||
      sender.tab?.windowId === undefined
    )
      return;
    const windowId = sender.tab.windowId;
    const cancellation = new AbortController();
    port.onDisconnect.addListener(() => cancellation.abort());
    const receive = (request: CalendarLookup) => {
      port.onMessage.removeListener(receive);
      void (async () => {
        if (
          request.code !== code ||
          !request.title?.trim() ||
          (await browser.storage.local.get('agendaPostingEnabled')).agendaPostingEnabled !== true
        )
          return null;
        return lookupInCalendar(request, windowId, cancellation.signal);
      })()
        .catch(() => null)
        .then((agenda) => {
          if (!cancellation.signal.aborted) port.postMessage(agenda);
        });
    };
    port.onMessage.addListener(receive);
  });

  browser.runtime.onMessage.addListener((request, sender) => {
    if (sender.id !== browser.runtime.id || sender.tab?.id === undefined || !sender.url) return;
    if (request.type === 'chat-document' && sender.frameId && isChatUrl(sender.url))
      return Promise.resolve(sender.documentId);
    if (sender.frameId !== 0 || !meetingCode(sender.url)) return;
    if (
      request.type === 'frame-command' &&
      typeof request.documentId === 'string' &&
      ['probe', 'prepare', 'send', 'clear'].includes(request.action)
    ) {
      return browser.tabs.sendMessage(
        sender.tab.id,
        { type: 'edit-meeting-chat', action: request.action, text: request.text },
        { documentId: request.documentId },
      );
    }
  });
});
