import { control, pause, togglePanelShortcut, visible } from './meet-chat';
import { normalizeTitle } from './calendar';

export function meetingName(code: string, lobby: boolean): string | undefined {
  const titles: (string | null | undefined)[] = [];
  for (const el of document.querySelectorAll<HTMLElement>('[data-meeting-title]'))
    if (visible(el) || (el.dataset.meetingTitle && getComputedStyle(el).display === 'contents'))
      titles.push(el.dataset.meetingTitle || el.innerText);
  const details = control(/^(?:Meeting details|会議の詳細|ミーティングの詳細)(?:$|[\s（(])/i);
  titles.push(
    document.title
      .replace(/^(?:Google\s+)?Meet\s*[-–—|:：]\s*/i, '')
      .replace(/\s*[-–—|]\s*(?:Google\s+)?Meet$/i, ''),
  );
  for (const el of document.querySelectorAll<HTMLElement>('.u6vdEc'))
    if (visible(el)) titles.push(el.innerText);
  titles.push(details?.innerText);
  if (lobby)
    titles.push(
      ...[...document.querySelectorAll<HTMLElement>('h1')].filter(visible).map((h) => h.innerText),
    );
  return titles
    .map((value) => normalizeTitle(value ?? ''))
    .find(
      (name) =>
        name &&
        name.toLowerCase() !== code &&
        !/^(?:(?:Google )?Meet|Meeting details|info(?:_outline)?|会議の詳細|ミーティングの詳細|Ready to join\??|参加の準備(?:はできましたか|が整いました)[?？]?|通話から退出しました|You left the meeting|\d{1,2}:\d{2}(?:\s*[ap]m)?)$/i.test(
          name,
        ),
    );
}

const people =
  /^(?:Show everyone|People|Participants|全員を表示|参加者を表示|ユーザー(?:を表示)?)(?:$|[\s（(])/i;
const self = /(?:[(（]\s*(?:you|あなた|自分)\s*[)）]|^(?:you|あなた|自分)$)/i;
const host = /^(?:(?:meeting )?(?:host|organizer)|(?:会議の|ミーティングの)?主催者)$/i;
const cohost = /(?:co[- ]?host|共同主催者)/i;

function ownRole(): boolean | undefined {
  for (const row of document.querySelectorAll<HTMLElement>(
    '[role="listitem"],[data-participant-id]',
  )) {
    if (!visible(row)) continue;
    const labels = [row.innerText, row.getAttribute('aria-label') ?? ''];
    for (const element of row.querySelectorAll<HTMLElement>('[aria-label]')) {
      if (visible(element) && !element.closest('button,[role="button"]'))
        labels.push(element.getAttribute('aria-label')!);
    }
    const lines = labels.flatMap((label) => label.split(/[\n,、]/).map((line) => line.trim()));
    if (!lines.some((line) => self.test(line))) continue;
    if (lines.some((line) => cohost.test(line))) return false;
    if (lines.some((line) => host.test(line))) return true;
  }
}

export async function isMeetingHost(active: () => boolean): Promise<boolean> {
  const known = ownRole();
  if (known !== undefined) return known;
  // Guests may also have host controls. Use the role on the local participant's row.
  const toggle = control(people);
  if (!active()) return false;
  const opened = !['aria-expanded', 'aria-pressed'].some(
    (attr) => toggle?.getAttribute(attr) === 'true',
  );
  const togglePeople = () => {
    const button = control(people);
    if (button) button.click();
    else togglePanelShortcut('p');
  };
  if (opened) togglePeople();
  try {
    for (let i = 0; i < 25 && active(); i++) {
      const role = ownRole();
      if (role !== undefined) return role;
      await pause(100);
    }
    return false;
  } finally {
    if (
      opened &&
      active() &&
      (ownRole() !== undefined ||
        ['aria-expanded', 'aria-pressed'].some((attr) => toggle?.getAttribute(attr) === 'true'))
    )
      togglePeople();
  }
}
