import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { accessToken, calendarScope, connect } from '../utils/calendar-auth.ts';

const state = vi.hoisted(() => ({
  local: {} as Record<string, unknown>,
  session: {} as Record<string, unknown>,
  login: vi.fn<(flow: { url: string; interactive: boolean }) => Promise<string>>(),
}));
vi.mock('wxt/browser', () => {
  const area = (values: Record<string, unknown>) => ({
    get: async (key: string) => ({ [key]: values[key] }),
    set: async (update: object) => {
      Object.assign(values, update);
    },
    remove: async (key: string) => {
      delete values[key];
    },
  });
  return {
    browser: {
      identity: {
        getRedirectURL: () => 'https://fixture.chromiumapp.org/',
        launchWebAuthFlow: state.login,
      },
      storage: { local: area(state.local), session: area(state.session) },
    },
  };
});
const clientId = 'fixture.apps.googleusercontent.com';
const account = { clientId, email: 'host@example.test' };
function callback(url: string) {
  const auth = new URL(url);
  const redirect = new URL(auth.searchParams.get('redirect_uri')!);
  redirect.hash = new URLSearchParams({
    state: auth.searchParams.get('state')!,
    scope: auth.searchParams.get('scope')!,
    access_token: 'fixture-token',
    expires_in: '3600',
  }).toString();
  return redirect.href;
}
describe('Google Calendar authorization', () => {
  beforeEach(() => {
    for (const values of [state.local, state.session])
      for (const key of Object.keys(values)) delete values[key];
    state.login.mockReset().mockImplementation(async ({ url }) => callback(url));
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockImplementation(async () =>
          Response.json({ email: account.email, verified_email: true }),
        ),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it('connects explicitly and reuses the token from session storage', async () => {
    await connect(clientId);
    expect(state.local).toEqual({ calendarConnection: account });
    expect(await accessToken(account)).toBe('fixture-token');
    expect(state.login).toHaveBeenCalledTimes(1);
    const flow = state.login.mock.calls[0]![0];
    expect(flow.interactive).toBe(true);
    const url = new URL(flow.url);
    expect(url.searchParams.get('scope')?.split(' ')).toEqual([
      calendarScope,
      'https://www.googleapis.com/auth/userinfo.email',
    ]);
    expect(url.searchParams.get('redirect_uri')).toBe('https://fixture.chromiumapp.org/');
  });
  it('renews silently for the connected email and rejects a different Google account', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(Response.json({ email: 'other@example.test', verified_email: true })),
    );
    await expect(accessToken(account)).rejects.toThrow('アカウント');
    const flow = state.login.mock.calls[0]![0];
    expect(flow.interactive).toBe(false);
    expect(new URL(flow.url).searchParams.get('login_hint')).toBe(account.email);
    expect(new URL(flow.url).searchParams.get('prompt')).toBe('none');
    expect(state.session).toEqual({});
  });
  it.each(['state', 'scope', 'redirect'])(
    'rejects a mismatched %s before using the token',
    async (change) => {
      state.login.mockImplementationOnce(async ({ url }) => {
        const result = new URL(callback(url));
        const params = new URLSearchParams(result.hash.slice(1));
        if (change === 'redirect') result.hostname = 'other.example.test';
        else params.set(change, 'wrong');
        result.hash = params.toString();
        return result.href;
      });
      await expect(connect(clientId)).rejects.toThrow(/認証|読み取り/);
      expect(fetch).not.toHaveBeenCalled();
      expect(state.local).toEqual({});
    },
  );
});
