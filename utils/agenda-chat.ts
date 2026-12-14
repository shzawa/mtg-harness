import { browser } from 'wxt/browser';
import { getAgendaMode, type AgendaMode } from './agenda-settings';
import type { Agenda } from './calendar';
import { chatFrame, frameComposer, visibleChatFrames } from './embedded-chat';
import { chatComposer, openChat, pause, type ChatCommand } from './meet-chat';

interface Progress {
  expires: number;
  digest: string;
  // Offset counts sent text only. A draft is left under the host's control.
  offset: number;
  drafted?: true;
}
const prefix = 'posted-agenda:';
async function hash(value: string): Promise<string> {
  const bytes = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)),
  );
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}
function nextMessage(text: string, offset: number, limit: number) {
  const tail = text.slice(offset);
  if (!limit || tail.length <= limit) return tail;
  let end = limit;
  if (/[\uD800-\uDBFF]/.test(tail[end - 1]!)) end--;
  const line = tail.lastIndexOf('\n', end - 1);
  return tail.slice(0, line >= 0 ? line + 1 : end);
}

async function target(
  active: () => boolean,
): Promise<{ command: ChatCommand; limit: number } | undefined> {
  const local = chatComposer(false);
  const visibleBeforeOpen = visibleChatFrames();
  const wasOpen = !!chatFrame(visibleBeforeOpen, true);
  let nextOpenAttempt = 0;
  for (let i = 0; i < 40 && active(); i++) {
    const frame = chatFrame(visibleBeforeOpen, wasOpen);
    const command = frame ? await frameComposer(frame) : local;
    const result = await command?.('probe');
    if (typeof result === 'number')
      return result < 0 ? undefined : { command: command!, limit: result };
    // Meet can drop the click while the participants panel is closing.
    if (!frame && !wasOpen && active() && Date.now() >= nextOpenAttempt) {
      openChat();
      nextOpenAttempt = Date.now() + 650;
    }
    await pause(100);
  }
}

export async function writeAgendaToChat(
  agenda: Agenda,
  mode: Exclude<AgendaMode, 'off'>,
  active: () => boolean,
): Promise<void> {
  const text = agenda.description;
  if (!text) return;
  const key = prefix + (await hash(agenda.eventId));
  const digest = await hash(text);
  // Meet tabs share this origin lock. Serializing lookup + write + click also
  // keeps overlapping joins and re-joins from racing each other's progress.
  await navigator.locks.request('mtg-harness:post-agenda', async () => {
    if (!active()) return;
    const saved = await browser.storage.local.get(null);
    const expired = Object.keys(saved).filter(
      (name) => name.startsWith(prefix) && (saved[name] as Progress).expires <= Date.now(),
    );
    if (expired.length) await browser.storage.local.remove(expired);
    const entry = saved[key] as Progress | undefined;
    let previous = entry && entry.expires > Date.now() ? entry : undefined;
    if (
      previous &&
      (previous.drafted || previous.digest !== digest || previous.offset >= text.length)
    )
      return;
    const draft = await chatComposer(false)('probe');
    if (draft === -1 || !active()) return;
    const chat = await target(active);
    if (!chat || !active() || Date.now() >= agenda.expires) return;
    let offset = previous?.offset ?? 0;
    if (mode === 'draft') {
      if (await chat.command('draft', text.slice(offset))) {
        await browser.storage.local.set({
          [key]: { digest, expires: agenda.expires, offset, drafted: true } satisfies Progress,
        });
      }
      return;
    }
    while (offset < text.length && active() && Date.now() < agenda.expires) {
      const message = nextMessage(text, offset, chat.limit);
      if (!message) return;
      if (!(await chat.command('prepare', message))) {
        await chat.command('clear', message);
        return;
      }
      let clicked = false;
      try {
        if (!active()) return;
        const next = { digest, expires: agenda.expires, offset: offset + message.length };
        // Persist before dispatch: a tab closing after Send must not replay it.
        await browser.storage.local.set({ [key]: next });
        if ((await getAgendaMode()) === 'send' && active())
          clicked = (await chat.command('send', message)) === true;
        if (!clicked) {
          if (previous) await browser.storage.local.set({ [key]: previous });
          else await browser.storage.local.remove(key);
          return;
        }
        previous = next;
        offset = next.offset;
      } finally {
        if (!clicked) await chat.command('clear', message);
      }
      if (offset < text.length) {
        // Wait for Meet to consume the previous draft before preparing another.
        let ready = false;
        for (let i = 0; i < 30 && active(); i++) {
          const state = await chat.command('probe');
          if (typeof state === 'number' && state >= 0) {
            ready = true;
            break;
          }
          await pause(100);
        }
        if (!ready) return;
      }
    }
  });
}
