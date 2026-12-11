import { browser } from 'wxt/browser';
import { connect, connection } from '../../utils/calendar-auth';

const form = document.querySelector<HTMLFormElement>('#connect')!;
const client = document.querySelector<HTMLInputElement>('#client')!;
const status = document.querySelector<HTMLElement>('#status')!;
const disconnect = document.querySelector<HTMLButtonElement>('#disconnect')!;
document.querySelector<HTMLElement>('#redirect')!.textContent = browser.identity.getRedirectURL();

async function render() {
  const [account, { calendarProblem }] = await Promise.all([
    connection(),
    browser.storage.session.get('calendarProblem'),
  ]);
  form.hidden = !!account && !calendarProblem;
  if (account) client.value = account.clientId;
  disconnect.hidden = !account;
  status.textContent =
    account && calendarProblem
      ? '予定を取得できませんでした。Calendar API と読み取り権限を確認して、再接続してください。'
      : account
        ? `接続中：${account.email}`
        : '自動投稿はオフです。';
}
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = form.querySelector('button')!;
  button.disabled = true;
  status.textContent = 'Google の認証を待っています…';
  try {
    await connect(client.value.trim());
    await render();
  } catch (error) {
    status.textContent =
      error instanceof Error ? error.message : 'Google カレンダーに接続できませんでした。';
  } finally {
    button.disabled = false;
  }
});
disconnect.addEventListener('click', async () => {
  await browser.storage.local.remove('calendarConnection');
  await browser.storage.session.remove(['calendarGrant', 'calendarProblem']);
  await render();
});
void render();
