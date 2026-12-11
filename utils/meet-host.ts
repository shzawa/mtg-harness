import { control, pause, togglePanelShortcut, visible } from './meet-chat';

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
