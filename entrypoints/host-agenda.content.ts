import { browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { meetingCode } from '../utils/calendar';
import { requestAgenda } from '../utils/calendar-tab';
import { accountEmail, chatComposer, joined } from '../utils/meet-chat';
import { isMeetingHost, meetingName } from '../utils/meet-host';
import { postAgenda } from '../utils/post-agenda';

export default defineContentScript({
  matches: ['https://meet.google.com/*'],
  allFrames: false,
  main(ctx) {
    let enabled = false;
    let route = '',
      email: string | undefined,
      title: string | undefined;
    let joinedAt: number | undefined, attempt: AbortController | undefined;
    function reset() {
      attempt?.abort();
      attempt = undefined;
      joinedAt = undefined;
      email = undefined;
      title = undefined;
    }
    function update() {
      if (!enabled || ctx.isInvalid) return;
      const code = meetingCode(location.href);
      const accountHint = new URL(location.href).searchParams.get('authuser');
      const scope = JSON.stringify([code, accountHint]);
      if (route !== scope) {
        reset();
        route = scope;
      }
      if (!code) return;
      const inCall = joined();
      if (!inCall && joinedAt !== undefined) reset();
      if (inCall) {
        joinedAt ??= Date.now();
        if (attempt || Date.now() - joinedAt > 45_000) return;
      }
      email =
        accountEmail() ??
        email ??
        (accountHint?.includes('@') ? accountHint.toLowerCase() : undefined);
      title = meetingName(code, !inCall) ?? title;
      if (!inCall || !title) return;
      attempt = new AbortController();
      const signal = attempt.signal;
      const request = { code, title, email, accountHint };
      const active = () =>
        !signal.aborted &&
        !ctx.signal.aborted &&
        enabled &&
        joined() &&
        meetingCode(location.href) === code &&
        new URL(location.href).searchParams.get('authuser') === accountHint &&
        joinedAt !== undefined &&
        Date.now() - joinedAt < 45_000 &&
        (!request.email || (accountEmail() ?? request.email) === request.email) &&
        (meetingName(code, false) ?? request.title) === request.title;
      void (async () => {
        if (
          (await chatComposer(false)('probe')) === -1 ||
          !active() ||
          !(await isMeetingHost(active)) ||
          !active()
        )
          return;
        const agenda = await requestAgenda(request, signal);
        if (agenda && active()) await postAgenda(agenda, active);
      })().catch(() => {
        /* A removed tab or invalidated extension cancels this admission. */
      });
    }
    let timer: number | undefined;
    function configure(value: boolean) {
      if (timer !== undefined) clearInterval(timer);
      reset();
      enabled = value;
      if (enabled) {
        update();
        timer = ctx.setInterval(update, 500);
      }
    }
    const changed: Parameters<typeof browser.storage.onChanged.addListener>[0] = (
      changes,
      area,
    ) => {
      if (area === 'local' && changes.agendaPostingEnabled)
        configure(changes.agendaPostingEnabled.newValue === true);
    };
    browser.storage.onChanged.addListener(changed);
    ctx.addEventListener(document, 'click', update, { capture: true });
    void browser.storage.local
      .get('agendaPostingEnabled')
      .then((s) => configure(s.agendaPostingEnabled === true));
    ctx.onInvalidated(() => {
      reset();
      browser.storage.onChanged.removeListener(changed);
    });
  },
});
