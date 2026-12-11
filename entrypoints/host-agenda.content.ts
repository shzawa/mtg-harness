import { browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { meetingCode, type Agenda } from '../utils/calendar';
import { connection, type Connection } from '../utils/calendar-auth';
import { accountEmail, joined, pause } from '../utils/meet-chat';
import { postAgenda } from '../utils/post-agenda';

export default defineContentScript({
  matches: ['https://meet.google.com/*'],
  allFrames: false,
  main(ctx) {
    let connected: string | undefined;
    let route = '';
    let email: string | undefined;
    let joinedAt: number | undefined;
    let attempt: AbortController | undefined;
    function reset() {
      attempt?.abort();
      attempt = undefined;
    }
    function update() {
      if (!connected) return;
      const code = meetingCode(location.href);
      const accountHint = new URL(location.href).searchParams.get('authuser');
      const scope = `${code ?? ''}:${accountHint ?? ''}`;
      if (route !== scope) {
        reset();
        route = scope;
        email = undefined;
        joinedAt = undefined;
      }
      if (!code) return;
      const inCall = joined();
      if (inCall) joinedAt ??= Date.now();
      else joinedAt = undefined;
      // An account control appearing much later must not trigger a mid-call post.
      if (joinedAt && Date.now() - joinedAt > 45_000) return;
      if (inCall && attempt) return;
      const current = accountEmail();
      if (current && email !== current) {
        reset();
        email = current;
      }
      if (!inCall) {
        if (attempt) email = current;
        reset();
        return;
      }
      if (attempt || email !== connected) return;
      attempt = new AbortController();
      const signal = attempt.signal;
      const account = email;
      const active = () =>
        !signal.aborted &&
        !ctx.signal.aborted &&
        connected === account &&
        meetingCode(location.href) === code &&
        new URL(location.href).searchParams.get('authuser') === accountHint &&
        joinedAt !== undefined &&
        Date.now() - joinedAt <= 45_000 &&
        joined() &&
        (accountEmail() ?? account) === account;
      void (async () => {
        for (let i = 0; i < 2 && active(); i++) {
          let agenda: Agenda | null;
          try {
            agenda = await browser.runtime.sendMessage({
              type: 'calendar-agenda',
              code,
              email: account,
            });
          } catch {
            if (i === 0) await pause(1000);
            continue;
          }
          if (agenda && active()) await postAgenda(agenda, account, active);
          return;
        }
      })().catch(() => {
        /* A closed tab/frame or invalidated extension cancels this join. */
      });
    }
    let timer: number | undefined;
    function configure(address?: string) {
      if (timer !== undefined) clearInterval(timer);
      reset();
      email = undefined;
      connected = address;
      if (connected) {
        update();
        timer = ctx.setInterval(update, 500);
      }
    }
    const changed: Parameters<typeof browser.storage.onChanged.addListener>[0] = (
      changes,
      area,
    ) => {
      if (area === 'local' && changes.calendarConnection)
        configure((changes.calendarConnection.newValue as Connection | undefined)?.email);
    };
    browser.storage.onChanged.addListener(changed);
    // Capture the pre-join account even if Join is clicked between timer ticks.
    ctx.addEventListener(document, 'click', update, { capture: true });
    void connection().then((account) => configure(account?.email));
    ctx.onInvalidated(() => {
      reset();
      browser.storage.onChanged.removeListener(changed);
    });
  },
});
