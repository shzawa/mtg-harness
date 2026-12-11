import { browser } from 'wxt/browser';

export const calendarScope = 'https://www.googleapis.com/auth/calendar.events.owned.readonly';
const emailScope = 'https://www.googleapis.com/auth/userinfo.email';

export interface Connection {
  clientId: string;
  email: string;
}
interface Grant {
  token: string;
  expires: number;
  clientId: string;
  email: string;
}

export async function connection(): Promise<Connection | undefined> {
  return (await browser.storage.local.get('calendarConnection')).calendarConnection as
    | Connection
    | undefined;
}

async function authorize(clientId: string, email?: string): Promise<Grant> {
  if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(clientId))
    throw new Error('OAuth クライアント ID を確認してください。');
  const redirect = browser.identity.getRedirectURL();
  const state = crypto.randomUUID();
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirect,
    response_type: 'token',
    scope: `${calendarScope} ${emailScope}`,
    state,
    prompt: email ? 'none' : 'select_account',
    ...(email ? { login_hint: email } : {}),
  }).toString();
  const result = await browser.identity.launchWebAuthFlow({ url: url.href, interactive: !email });
  const callback = result && new URL(result);
  if (!callback || callback.origin + callback.pathname !== redirect)
    throw new Error('Google の認証を完了できませんでした。');
  const params = new URLSearchParams(callback.hash.slice(1));
  if (params.get('state') !== state) throw new Error('認証応答を確認できませんでした。');
  const token = params.get('access_token');
  if (!token || !params.get('scope')?.split(' ').includes(calendarScope)) {
    throw new Error('カレンダーの予定の読み取りを許可してください。');
  }
  const response = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
    headers: { Authorization: `Bearer ${token}` },
    credentials: 'omit',
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error('Google アカウントを確認できませんでした。');
  const user: { email?: string; verified_email?: boolean } = await response.json();
  const address = user.email?.toLowerCase();
  if (!address || !user.verified_email || (email && address !== email))
    throw new Error('接続したアカウントを確認してください。');
  return {
    clientId,
    email: address,
    token,
    expires: Date.now() + Number(params.get('expires_in')) * 1000,
  };
}

export async function connect(clientId: string): Promise<void> {
  const grant = await authorize(clientId);
  await browser.storage.session.set({ calendarGrant: grant });
  await browser.storage.session.remove('calendarProblem');
  await browser.storage.local.set({ calendarConnection: { clientId, email: grant.email } });
}

export async function accessToken(account: Connection, renew = false): Promise<string> {
  const { calendarGrant } = (await browser.storage.session.get('calendarGrant')) as {
    calendarGrant?: Grant;
  };
  if (
    !renew &&
    calendarGrant?.clientId === account.clientId &&
    calendarGrant.email === account.email &&
    calendarGrant.expires > Date.now() + 60_000
  )
    return calendarGrant.token;
  const grant = await authorize(account.clientId, account.email);
  await browser.storage.session.set({ calendarGrant: grant });
  return grant.token;
}
