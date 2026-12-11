import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { accessToken, connection } from '../utils/calendar-auth';
import { findAgenda, meetingCode } from '../utils/calendar';
import { isChatUrl } from '../utils/embedded-chat';

export default defineBackground(() => {
  browser.runtime.onMessage.addListener((request, sender) => {
    if (sender.id !== browser.runtime.id || sender.tab?.id === undefined || !sender.url) return;
    if (request.type === 'chat-document' && sender.frameId && isChatUrl(sender.url))
      return Promise.resolve(sender.documentId);
    if (sender.frameId !== 0 || new URL(sender.url).origin !== 'https://meet.google.com') return;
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
    if (
      request.type === 'calendar-agenda' &&
      meetingCode(sender.url) === request.code &&
      request.code
    ) {
      return (async () => {
        const account = await connection();
        if (!account || account.email !== request.email) return null;
        const token = await accessToken(account);
        try {
          return await findAgenda(request.code, account.email, token);
        } catch (error) {
          if (!(error instanceof Error) || error.message !== 'Calendar API: 401') throw error;
          return findAgenda(request.code, account.email, await accessToken(account, true));
        }
      })().then(
        async (agenda) => {
          await browser.storage.session.remove('calendarProblem');
          return agenda;
        },
        async (error: unknown) => {
          await browser.storage.session.set({ calendarProblem: true });
          throw error;
        },
      );
    }
  });
});
