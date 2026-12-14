import { browser } from 'wxt/browser';
import { chatToggleLabel, control, visible, type ChatCommand } from './meet-chat';

const handshake = 'mtg-harness:chat-document';
export function isChatUrl(raw: string): boolean {
  const url = URL.parse(raw);
  return (
    url?.origin === 'https://chat.google.com' ||
    (url?.origin === 'https://mail.google.com' && url.pathname.startsWith('/chat/'))
  );
}
export function visibleChatFrames(): HTMLIFrameElement[] {
  return [...document.querySelectorAll('iframe')].filter(
    (frame) => isChatUrl(frame.src) && visible(frame),
  );
}
export function chatFrame(
  beforeOpen: HTMLIFrameElement[],
  allowExisting: boolean,
): HTMLIFrameElement | undefined {
  const toggle = control(chatToggleLabel);
  const panel = document.getElementById(toggle?.getAttribute('aria-controls') || '');
  const frames = visibleChatFrames().filter((frame) => {
    if (panel) return panel.contains(frame);
    // A newly revealed frame belongs to the sidebar we just opened. For a
    // previously visible frame, require a chat title and Meet's active toggle.
    return (
      !beforeOpen.includes(frame) ||
      (allowExisting &&
        ['aria-pressed', 'aria-expanded'].some((attr) => toggle?.getAttribute(attr) === 'true') &&
        /(?:chat|チャット|通話中のメッセージ)/i.test(
          frame.title || frame.getAttribute('aria-label') || '',
        ))
    );
  });
  if (frames.length === 1) return frames[0];
}
export function identifyChatFrame(event: MessageEvent) {
  if (
    event.source !== window.parent ||
    event.origin !== 'https://meet.google.com' ||
    event.data !== handshake ||
    !event.ports[0]
  )
    return;
  const port = event.ports[0];
  void browser.runtime
    .sendMessage({ type: 'chat-document' })
    .then((id) => port.postMessage(id))
    .finally(() => port.close());
}

export async function frameComposer(frame: HTMLIFrameElement): Promise<ChatCommand | undefined> {
  const channel = new MessageChannel();
  // Only a document identifier crosses the page boundary. All commands and text
  // travel through the extension and are addressed to that specific document.
  const id = await new Promise<unknown>((resolve) => {
    const timeout = setTimeout(() => resolve(undefined), 600);
    channel.port1.onmessage = (event) => {
      clearTimeout(timeout);
      resolve(event.data);
    };
    frame.contentWindow?.postMessage(handshake, new URL(frame.src).origin, [channel.port2]);
  });
  channel.port1.close();
  if (typeof id !== 'string' || !id) return;
  return async (action, text) => {
    if (!frame.isConnected || !visible(frame)) return false;
    return browser.runtime.sendMessage({ type: 'frame-command', documentId: id, action, text });
  };
}
