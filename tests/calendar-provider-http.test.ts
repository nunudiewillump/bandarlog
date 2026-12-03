import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { openCalendarCredential } from '../server/calendar-credentials.js';
import {
  calendarProviderClients,
  calendarProviderCallbackPath,
  createCalendarProviderHttp,
  type CalendarHttpStore,
} from '../server/calendar-provider-http.js';
import type { CalendarStateStore } from '../server/calendar-authorization.js';
import type { CalendarProvider } from '../server/calendar-providers.js';

const actor = { groupId: 'group-one', userId: 'user-one', sessionId: 'a'.repeat(64), privateId: 'b'.repeat(32) };
const origin = 'https://bandarlog.example';
const keyring = { activeVersion: 'v1', keys: new Map([['v1', Buffer.alloc(32, 7)]]) };

function fixture(provider: CalendarProvider = 'google') {
  const calls: Array<{ endpoint: string; args: RequestInit | undefined }> = [];
  let sealed = '';
  let phase: unknown = {};
  let disconnections = 0;
  let intent: (Parameters<CalendarStateStore['begin']>[0] & { claimed?: true }) | undefined;
  const store: CalendarHttpStore = {
    stateStore: {
      begin: async (input) => { intent = input; return true; },
      consume: async (input) => {
        if (!intent || intent.claimed || intent.groupId !== input.groupId || intent.userId !== input.userId ||
            intent.sessionId !== input.sessionId || intent.provider !== input.provider ||
            intent.stateHash !== input.stateHash) return null;
        intent.claimed = true;
        return intent.sealedVerifier;
      },
    },
    status: async () => phase,
    connect: async (p, session, binding, credential) => {
      if (!intent?.claimed || intent.provider !== p || intent.sessionId !== session || binding !== intent.stateHash)
        return false;
      sealed = credential;
      phase = { [provider]: 'queued' };
      intent = undefined;
      return true;
    },
    disconnect: async () => { intent = undefined; phase = {}; disconnections++; return !!sealed; },
  };
  const clients = { [provider]: { clientId: 'calendar-client', clientSecret: 'calendar-client-secret' } };
  const http = createCalendarProviderHttp({
    siteOrigin: origin,
    clients,
    keyring,
    fetcher: async (endpoint, args) => {
      calls.push({ endpoint: String(endpoint), args });
      return Response.json({
        access_token: 'fixture-access',
        refresh_token: 'fixture-refresh',
        expires_in: 3600,
        token_type: 'Bearer',
      });
    },
  });
  const resolve = async (p: CalendarProvider, hash: string) =>
    intent?.provider === p && intent.stateHash === hash ? { actor, store } : null;
  const connect = async () => {
    const response = await http.connect(provider, actor, store);
    assert.equal(response.status, 200);
    assert.ok(response.body && 'url' in response.body);
    return new URL(response.body.url);
  };
  return {
    http, store, calls, connect, resolve,
    setPhase(value: unknown) { phase = value; },
    get sealed() { return sealed; },
    get disconnections() { return disconnections; },
  };
}

for (const provider of ['google', 'outlook'] as const) {
  test(provider + ' OAuth binds the fixed HTTPS callback and retains only a sealed credential', async () => {
    const f = fixture(provider);
    assert.deepEqual((await f.http.status(actor, f.store)).body, { providers: [{ provider, status: 'disconnected' }] });
    const authorization = await f.connect();
    assert.equal(authorization.origin, provider === 'google'
      ? 'https://accounts.google.com' : 'https://login.microsoftonline.com');
    assert.equal(authorization.searchParams.get('redirect_uri'), origin + calendarProviderCallbackPath(provider));
    assert.equal(authorization.searchParams.get('code_challenge_method'), 'S256');
    const state = authorization.searchParams.get('state')!;
    const challenge = authorization.searchParams.get('code_challenge');
    const callback = await f.http.callback(provider, new URLSearchParams({ state, code: 'fixture-code', next: 'https://bad.example' }), f.resolve);
    assert.equal(callback.status, 303);
    assert.equal(callback.headers['Cache-Control'], 'private, no-store');
    assert.equal(callback.headers['Referrer-Policy'], 'no-referrer');
    const returned = new URL(callback.headers.Location);
    assert.equal(returned.origin, origin);
    assert.equal(returned.pathname, '/g/' + actor.privateId + '/');
    assert.deepEqual(Object.fromEntries(returned.searchParams), {
      view: 'profile', calendarProvider: provider, calendarStatus: 'connected',
    });
    assert.equal(callback.body, undefined);
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].args?.redirect, 'error');
    const form = f.calls[0].args?.body as URLSearchParams;
    assert.equal(form.get('redirect_uri'), origin + calendarProviderCallbackPath(provider));
    assert.equal(createHash('sha256').update(form.get('code_verifier')!).digest('base64url'), challenge);
    assert.notEqual(f.sealed, 'fixture-refresh');
    assert.equal(openCalendarCredential(f.sealed, {
      groupId: actor.groupId,
      userId: actor.userId,
      provider,
      binding: createHash('sha256').update(state).digest('hex'),
      purpose: 'refresh-token',
    }, keyring), 'fixture-refresh');
    assert.deepEqual((await f.http.status(actor, f.store)).body, { providers: [{ provider, status: 'pending' }] });
    assert.equal((await f.http.connect(provider, actor, f.store)).status, 409);
    const replay = await f.http.callback(provider, new URLSearchParams({ state, code: 'replay-code' }), f.resolve);
    assert.equal(new URL(replay.headers.Location).searchParams.get('calendarStatus'), 'error');
    assert.equal(f.calls.length, 1);
  });
}

test('mismatched sessions, duplicate callback parameters and cancellation do not exchange tokens', async () => {
  const f = fixture();
  const authorization = await f.connect();
  const state = authorization.searchParams.get('state')!;
  const wrong = await f.http.callback('google', new URLSearchParams({ state, code: 'fixture-code' }),
    async (_, hash) => {
      const match = await f.resolve('google', hash);
      return match && { ...match, actor: { ...actor, sessionId: 'c'.repeat(64) } };
    });
  assert.equal(new URL(wrong.headers.Location).searchParams.get('calendarStatus'), 'error');
  const callback = new URLSearchParams({ state, code: 'fixture-code' });
  callback.append('state', state);
  let resolves = 0;
  const duplicate = await f.http.callback('google', callback, async () => { resolves++; return null; });
  assert.equal(new URL(duplicate.headers.Location).searchParams.get('calendarStatus'), 'error');
  assert.equal(resolves, 0);
  const cancelled = await f.http.callback('google', new URLSearchParams({
    state, error: 'access_denied', error_description: 'do-not-echo',
  }), f.resolve);
  assert.equal(new URL(cancelled.headers.Location).searchParams.get('calendarStatus'), 'error');
  assert.ok(!cancelled.headers.Location.includes('do-not-echo'));
  const replay = await f.http.callback('google', new URLSearchParams({ state, code: 'fixture-code' }), f.resolve);
  assert.equal(new URL(replay.headers.Location).searchParams.get('calendarStatus'), 'error');
  assert.equal(f.calls.length, 0);
});

test('disabled providers and missing actors cannot start, disconnect or receive OAuth callbacks', async () => {
  const f = fixture('google');
  assert.equal((await f.http.connect('outlook', actor, f.store)).status, 404);
  assert.equal((await f.http.disconnect('outlook', actor, f.store)).status, 404);
  assert.equal((await f.http.status(null, f.store)).status, 401);
  assert.equal((await f.http.connect('google', null, f.store)).status, 401);
  assert.equal((await f.http.disconnect('google', null, f.store)).status, 401);
  assert.equal(f.disconnections, 0);
  assert.equal((await f.http.callback('outlook', new URLSearchParams(), f.resolve)).status, 404);
  f.setPhase({ google: 'review' });
  assert.equal((await f.http.connect('google', actor, f.store)).status, 409);
  f.setPhase({ google: { phase: 'reauthorize', lastSyncAt: '2026-01-03T11:00:00Z' } });
  assert.deepEqual((await f.http.status(actor, f.store)).body, {
    providers: [{ provider: 'google', status: 'reconnect_required', lastSyncAt: '2026-01-03T11:00:00.000Z' }],
  });
  assert.deepEqual((await f.http.disconnect('google', actor, f.store)).body, { ok: true });
  assert.equal(f.disconnections, 1);
});

test('OAuth credentials cannot be inherited from login or use a redirect outside the configured HTTPS site', () => {
  assert.deepEqual(calendarProviderClients({ GOOGLE_CLIENT_ID: 'legacy', GOOGLE_CLIENT_SECRET: 'legacy' }), {});
  assert.throws(() => calendarProviderClients({ CALENDAR_GOOGLE_ENABLED: 'true', GOOGLE_CLIENT_ID: 'wrong' }), /configuration/);
  assert.deepEqual(calendarProviderClients({
    CALENDAR_GOOGLE_ENABLED: 'true', CALENDAR_GOOGLE_CLIENT_ID: 'right', CALENDAR_GOOGLE_CLIENT_SECRET: 'safe',
  }), { google: { clientId: 'right', clientSecret: 'safe' } });
  for (const siteOrigin of ['http://bandarlog.example', 'https://bandarlog.example/sneak', 'https://someone@bandarlog.example', 'https://bandarlog.example/?next=/']) {
    assert.throws(() => createCalendarProviderHttp({ siteOrigin, clients: {}, keyring }), /HTTPS site origin/);
  }
});
