import { browser } from 'wxt/browser';

const enabled = document.querySelector<HTMLInputElement>('#enabled')!;
const status = document.querySelector<HTMLElement>('#status')!;
async function render() {
  enabled.checked =
    (await browser.storage.local.get('agendaPostingEnabled')).agendaPostingEnabled === true;
  enabled.disabled = false;
}
enabled.addEventListener('change', async () => {
  enabled.disabled = true;
  try {
    await browser.storage.local.set({ agendaPostingEnabled: enabled.checked });
    status.textContent = enabled.checked
      ? '自動投稿をオンにしました。'
      : '自動投稿をオフにしました。';
  } finally {
    await render();
  }
});
void render();
