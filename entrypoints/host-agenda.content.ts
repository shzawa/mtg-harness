import { browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { writeAgendaToChat } from '../utils/agenda-chat';
import { agendaSettingKeys, getAgendaMode, type AgendaMode } from '../utils/agenda-settings';
import { meetingCode } from '../utils/calendar';
import { requestAgenda } from '../utils/calendar-tab';
import { accountEmail, chatComposer, joined } from '../utils/meet-chat';
import { isMeetingHost, meetingName } from '../utils/meet-host';

export default defineContentScript({
  matches: ['https://meet.google.com/*'],
  allFrames: false,
  main(ctx) {
    let mode: AgendaMode | undefined;
    let skipUntilLeave: string | undefined;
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
      if (!mode || mode === 'off' || ctx.isInvalid) return;
      const code = meetingCode(location.href);
      const accountHint = new URL(location.href).searchParams.get('authuser');
      const scope = JSON.stringify([code, accountHint]);
      if (route !== scope) {
        reset();
        route = scope;
      }
      if (!code) {
        skipUntilLeave = undefined;
        return;
      }
      const inCall = joined();
      if (inCall && skipUntilLeave === code) return;
      skipUntilLeave = undefined;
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
      const admissionMode = mode;
      const active = () =>
        !signal.aborted &&
        !ctx.signal.aborted &&
        mode === admissionMode &&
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
        if (agenda && active()) await writeAgendaToChat(agenda, admissionMode, active);
      })().catch(() => {
        /* A removed tab or invalidated extension cancels this admission. */
      });
    }
    let timer: number | undefined;
    function configure(value: AgendaMode) {
      if (mode === value) return;
      if (timer !== undefined) clearInterval(timer);
      // A mode change can cancel an in-flight action, but never sends a draft
      // or starts a new action in a meeting the host has already joined.
      skipUntilLeave = mode !== undefined && joined() ? meetingCode(location.href) : undefined;
      reset();
      mode = value;
      if (mode !== 'off') {
        update();
        timer = ctx.setInterval(update, 500);
      }
    }
    let settingsRevision = 0;
    function refreshSettings() {
      const revision = ++settingsRevision;
      void getAgendaMode().then((value) => {
        if (revision === settingsRevision && !ctx.isInvalid) configure(value);
      });
    }
    const changed: Parameters<typeof browser.storage.onChanged.addListener>[0] = (
      changes,
      area,
    ) => {
      if (area === 'local' && agendaSettingKeys.some((key) => key in changes)) refreshSettings();
    };
    browser.storage.onChanged.addListener(changed);
    ctx.addEventListener(document, 'click', update, { capture: true });
    refreshSettings();
    ctx.onInvalidated(() => {
      reset();
      browser.storage.onChanged.removeListener(changed);
    });
  },
});
