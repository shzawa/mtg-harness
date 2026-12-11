import { browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { writeAgendaToChat } from '../utils/agenda-chat';
import { agendaSettingKeys, getAgendaMode, type AgendaMode } from '../utils/agenda-settings';
import { meetingCode, type Agenda, type CalendarLookup } from '../utils/calendar';
import { requestAgenda } from '../utils/calendar-tab';
import { accountEmail, chatComposer, joined } from '../utils/meet-chat';
import { isMeetingHost, meetingName } from '../utils/meet-host';

export default defineContentScript({
  matches: ['https://meet.google.com/*'],
  allFrames: false,
  main(ctx) {
    let mode: AgendaMode | undefined;
    let skipUntilLeave: string | undefined;
    let route = '';
    let lookup:
      | { request: CalendarLookup; controller: AbortController; result: Promise<Agenda | null> }
      | undefined;
    let joinedAt: number | undefined;
    let deliveryStarted = false;
    let leftCall = false;

    function reset() {
      lookup?.controller.abort();
      lookup = undefined;
      joinedAt = undefined;
      deliveryStarted = false;
      leftCall = false;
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
      if (skipUntilLeave === code) {
        if (inCall) return;
        leftCall = true;
      }
      skipUntilLeave = undefined;
      if (!inCall && joinedAt !== undefined) {
        reset();
        leftCall = true;
      }
      // Leaving Meet may keep the same URL and title. Wait for another admission
      // or a new page before opening Calendar again.
      if (!inCall && leftCall) return;
      if (inCall) {
        joinedAt ??= Date.now();
        if (deliveryStarted || Date.now() - joinedAt >= 45_000) return;
      }

      const title = meetingName(code, !inCall) ?? lookup?.request.title;
      if (!title) return;
      const email =
        accountEmail() ??
        lookup?.request.email ??
        (accountHint?.includes('@') ? accountHint.toLowerCase() : undefined);
      if (!lookup || lookup.request.title !== title || lookup.request.email !== email) {
        lookup?.controller.abort();
        const controller = new AbortController();
        const request = { code, title, email, accountHint };
        // The description stays in this document until the host joins or the scope changes.
        const result = requestAgenda(request, controller.signal).catch(() => null);
        lookup = { request, controller, result };
      }
      if (!inCall) return;

      deliveryStarted = true;
      const prepared = lookup;
      const admissionMode = mode;
      const active = () =>
        lookup === prepared &&
        !prepared.controller.signal.aborted &&
        !ctx.signal.aborted &&
        mode === admissionMode &&
        joined() &&
        meetingCode(location.href) === code &&
        new URL(location.href).searchParams.get('authuser') === accountHint &&
        joinedAt !== undefined &&
        Date.now() - joinedAt < 45_000 &&
        (!email || (accountEmail() ?? email) === email) &&
        (meetingName(code, false) ?? title) === title;
      void (async () => {
        const agenda = await prepared.result;
        if (
          !agenda ||
          !active() ||
          (await chatComposer(false)('probe')) === -1 ||
          !active() ||
          !(await isMeetingHost(active)) ||
          !active()
        )
          return;
        await writeAgendaToChat(agenda, admissionMode, active);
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
