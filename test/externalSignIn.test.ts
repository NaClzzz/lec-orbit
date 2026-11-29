import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import { createHash } from 'node:crypto';
import http from 'node:http';
import type { AuthService as DesktopAuthService } from '../electron/auth/authService';
import type { SecretStore } from '../electron/storage/secretStore';
import type { ExternalSignInOptions } from '../src/shared/ipc';

const openExternal = mock(async (_url: string): Promise<void> => {});
mock.module('electron', () => ({
  BrowserWindow: class {}, powerMonitor: {}, session: {}, shell: { openExternal },
}));
const { AuthService } = await import('../electron/auth/authService');

const fetchLoopback = globalThis.fetch;
const createServer = http.createServer;
const sso = 'https://sso.example.test';
let activeService: DesktopAuthService | undefined;

function setup(onListening?: () => void) {
  let refreshToken: string | null = null;
  const secrets = {
    getRefreshToken: () => refreshToken,
    setRefreshToken: (_scope: string, token: string) => { refreshToken = token; },
  } as SecretStore;
  const service = new AuthService(secrets);
  activeService = service;

  const servers: http.Server[] = [];
  spyOn(http, 'createServer').mockImplementation((...args) => {
    const server = createServer(...args);
    servers.push(server);
    if (onListening) server.once('listening', onListening);
    return server;
  });

  const tokenRequests: URLSearchParams[] = [];
  const fetchMock = spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.endsWith('/.well-known/openid-configuration')) {
      return Response.json({ issuer: sso, authorization_endpoint: `${sso}/authorize`, token_endpoint: `${sso}/token` });
    }
    if (url === `${sso}/token`) {
      const params = new URLSearchParams(String(init?.body));
      tokenRequests.push(params);
      return Response.json(params.get('grant_type') === 'authorization_code'
        ? { access_token: 'test-access', refresh_token: 'test-refresh', expires_in: 3600 }
        : { access_token: 'test-punch', expires_in: 3600 });
    }
    throw new Error(`Unexpected test request: ${url}`);
  });

  let publish!: (url: string) => void;
  const published = new Promise<string>((resolve) => { publish = resolve; });
  const onAuthorizationUrl = mock((url: string) => {
    expect(openExternal).not.toHaveBeenCalled();
    publish(url);
  });
  return { service, servers, tokenRequests, fetchMock, published, onAuthorizationUrl };
}

afterEach(() => {
  activeService?.dispose();
  activeService = undefined;
  openExternal.mockReset();
  mock.restore();
});

const launchCases = [
  { provider: 'github', behavior: 'rejects', launch: () => Promise.reject(new Error('Browser unavailable')) },
  { provider: 'feishu', behavior: 'never settles', launch: () => new Promise<void>(() => {}) },
] as const;

for (const { provider, behavior, launch } of launchCases) {
  test(`${provider} manual callback completes authentication when browser launch ${behavior}`, async () => {
    openExternal.mockImplementationOnce(launch);
    const { service, servers, tokenRequests, published, onAuthorizationUrl } = setup();
    const signIn = service.signInWithEmbeddedWindow(null, { provider }, onAuthorizationUrl);
    const url = await Promise.race([published, signIn.then((result) => {
      throw new Error(`Sign-in finished before publishing a link: ${result.status}`);
    })]);
    expect(onAuthorizationUrl.mock.calls).toEqual([[url]]);
    expect(openExternal.mock.calls).toEqual([[url]]);

    const authUrl = new URL(url);
    expect(authUrl.searchParams.get('direct_sign_in')).toBe(`social:${provider}`);
    const redirectUri = authUrl.searchParams.get('redirect_uri')!;
    const callback = new URL(redirectUri);
    callback.searchParams.set('state', authUrl.searchParams.get('state')!);
    callback.searchParams.set('code', 'manual-code');
    const response = await fetchLoopback(callback, { headers: { Connection: 'close' } });
    expect(await response.text()).toContain('Orbit 登录已授权');
    expect(await signIn).toMatchObject({ status: 'authenticated', auth: { authenticated: true } });

    const [exchange] = tokenRequests;
    expect(exchange?.get('grant_type')).toBe('authorization_code');
    expect(exchange?.get('code')).toBe('manual-code');
    expect(exchange?.get('redirect_uri')).toBe(redirectUri);
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
    const expectedChallenge = createHash('sha256').update(exchange!.get('code_verifier')!).digest('base64url');
    expect(authUrl.searchParams.get('code_challenge')).toBe(expectedChallenge);
    expect(servers).toHaveLength(1);
    expect(servers[0]!.listening).toBe(false);
  });
}

test('closing a registration attempt stops the loopback while browser launch is pending', async () => {
  openExternal.mockImplementationOnce(() => new Promise<void>(() => {}));
  const { service, servers, tokenRequests, published, onAuthorizationUrl } = setup();
  const signIn = service.signInWithEmbeddedWindow(null, { firstScreen: 'register' }, onAuthorizationUrl);
  const url = await published;
  expect(new URL(url).searchParams.get('first_screen')).toBe('register');
  await Promise.resolve();
  expect(openExternal.mock.calls).toEqual([[url]]);

  service.dispose();
  expect(await signIn).toMatchObject({ status: 'error', message: '已取消浏览器登录。' });
  expect(tokenRequests).toHaveLength(0);
  expect(servers).toHaveLength(1);
  expect(servers[0]!.listening).toBe(false);
});

test('cancelling before discovery resolves never publishes a link or starts a listener', async () => {
  const { service, servers, fetchMock, onAuthorizationUrl } = setup();
  fetchMock.mockImplementationOnce(() => new Promise<Response>(() => {}));
  const signIn = service.signInWithEmbeddedWindow(null, undefined, onAuthorizationUrl);
  service.cancelExternalSignIn();

  expect(await signIn).toMatchObject({ status: 'error', message: '已取消浏览器登录。' });
  expect(onAuthorizationUrl).not.toHaveBeenCalled();
  expect(openExternal).not.toHaveBeenCalled();
  expect(servers).toHaveLength(0);
});

test('cancelling during loopback setup closes the listener without publishing or launching', async () => {
  const options: ExternalSignInOptions = { provider: 'github' };
  const { service, servers, onAuthorizationUrl } = setup(() => service.cancelExternalSignIn());
  const signIn = service.signInWithEmbeddedWindow(null, options, onAuthorizationUrl);

  expect(await signIn).toMatchObject({ status: 'error', message: '已取消浏览器登录。' });
  expect(onAuthorizationUrl).not.toHaveBeenCalled();
  expect(openExternal).not.toHaveBeenCalled();
  expect(servers).toHaveLength(1);
  expect(servers[0]!.listening).toBe(false);
});
