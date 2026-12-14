import { defineContentScript } from 'wxt/utils/define-content-script';
import { browser } from 'wxt/browser';
import { identifyChatFrame } from '../utils/embedded-chat';
import { chatComposer } from '../utils/meet-chat';

export default defineContentScript({
  matches: ['https://chat.google.com/*', 'https://mail.google.com/chat/*'],
  allFrames: true,
  main(ctx) {
    if (
      window === window.top ||
      location.ancestorOrigins.length !== 1 ||
      location.ancestorOrigins[0] !== 'https://meet.google.com'
    )
      return;
    const command = chatComposer(true);
    ctx.addEventListener(window, 'message', identifyChatFrame);
    const listener: Parameters<typeof browser.runtime.onMessage.addListener>[0] = (
      request,
      sender,
    ) => {
      if (sender.id === browser.runtime.id && !sender.tab && request.type === 'edit-meeting-chat')
        return command(request.action, request.text);
    };
    browser.runtime.onMessage.addListener(listener);
    ctx.onInvalidated(() => browser.runtime.onMessage.removeListener(listener));
  },
});
