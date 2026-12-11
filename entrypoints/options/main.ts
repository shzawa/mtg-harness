import { browser } from 'wxt/browser';
import { agendaSettingKeys, getAgendaMode } from '../../utils/agenda-settings';

const mode = document.querySelector<HTMLSelectElement>('#mode')!;
const status = document.querySelector<HTMLElement>('#status')!;
async function render() {
  mode.value = await getAgendaMode();
  mode.disabled = false;
}
mode.addEventListener('change', async () => {
  mode.disabled = true;
  try {
    await browser.storage.local.set({ agendaMode: mode.value });
    status.textContent = '設定を保存しました。';
  } finally {
    await render();
  }
});
browser.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && agendaSettingKeys.some((key) => key in changes)) void render();
});
void render();
