import { browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { isCalendarDay, lookupTimeout } from '../utils/calendar';
import { readCalendarPopup } from '../utils/calendar-popup';

export default defineContentScript({
  matches: ['https://calendar.google.com/calendar/*'],
  allFrames: false,
  main(ctx) {
    let reading: AbortController | undefined;
    const listener: Parameters<typeof browser.runtime.onMessage.addListener>[0] = (
      message,
      sender,
    ) => {
      // Only the service worker addresses the new helper tab. Ordinary Calendar
      // tabs never inspect or click an event in response to page activity.
      if (sender.id !== browser.runtime.id || sender.tab) return;
      if (!isCalendarDay(location.href)) return;
      if (message.type === 'calendar-ready') return Promise.resolve(true);
      if (message.type === 'read-calendar-event' && !reading) {
        const controller = new AbortController();
        reading = controller;
        const signal = AbortSignal.any([
          ctx.signal,
          controller.signal,
          AbortSignal.timeout(lookupTimeout),
        ]);
        let takenOver = false;
        const takeOver = (event: Event) => {
          if (!event.isTrusted) return;
          takenOver = true;
          controller.abort();
        };
        document.addEventListener('pointerdown', takeOver, { capture: true, signal });
        document.addEventListener('keydown', takeOver, { capture: true, signal });
        return readCalendarPopup(message.request, signal)
          .then((agenda) => (takenOver ? 'taken-over' : agenda))
          .finally(() => {
            controller.abort();
            reading = undefined;
          });
      }
    };
    browser.runtime.onMessage.addListener(listener);
    ctx.onInvalidated(() => {
      reading?.abort();
      browser.runtime.onMessage.removeListener(listener);
    });
  },
});
