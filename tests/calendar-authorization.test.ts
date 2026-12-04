import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { beginCalendarAuthorization, completeCalendarAuthorization, type CalendarStateStore } from '../server/calendar-authorization.js';

const actor = { userId: 'user', groupId: 'group', sessionId: 'session' };
const client = { clientId: 'fake-id', clientSecret: 'fake-secret', redirectUri: 'https://test.invalid/callback' };
const keyring = { activeVersion: 'v1', keys: new Map([['v1', Buffer.alloc(32, 1)]]) };
function makeStore(): CalendarStateStore {
  let pending: Parameters<CalendarStateStore['begin']>[0] | undefined;
  return {
    async begin(input) { pending = input; return true; },
    async consume(input) {
      if (!pending || !Object.entries(input).every(([k, v]) => pending?.[k as keyof typeof input] === v))
        return null;
      const { sealedVerifier } = pending;
      pending = undefined;
      return sealedVerifier;
    },
  };
}

test('OAuth can only return to the initiating session, group and provider, and only once', async () => {
  const store = makeStore();
  const url = await beginCalendarAuthorization('outlook', client, actor, store, keyring);
  assert.ok(url);
  const query = { state: url.searchParams.get('state'), code: 'fake-code' };
  let requests = 0;
  const fetcher: typeof fetch = async (_url, init) => {
    requests++;
    const verifier = (init?.body as URLSearchParams).get('code_verifier')!;
    assert.equal(createHash('sha256').update(verifier).digest('base64url'), url.searchParams.get('code_challenge'));
    return Response.json({ access_token: 'fake-access', refresh_token: 'fake-refresh', expires_in: 3600, token_type: 'Bearer' });
  };
  assert.deepEqual(await completeCalendarAuthorization('outlook', client, { ...actor, sessionId: 'new-session' }, query, store, keyring, fetcher), { kind: 'invalid' });
  assert.deepEqual(await completeCalendarAuthorization('outlook', client, { ...actor, groupId: 'other-group' }, query, store, keyring, fetcher), { kind: 'invalid' });
  assert.deepEqual(await completeCalendarAuthorization('google', client, actor, query, store, keyring, fetcher), { kind: 'invalid' });
  const result = await completeCalendarAuthorization('outlook', client, actor, query, store, keyring, fetcher);
  assert.equal(result.kind, 'authorized');
  assert.ok(!JSON.stringify(result).includes('fake-refresh'));
  assert.deepEqual(await completeCalendarAuthorization('outlook', client, actor, query, store, keyring, fetcher), { kind: 'invalid' });
  assert.equal(requests, 1);
});

test('cancellation consumes the pending state and never contacts the token endpoint', async () => {
  const store = makeStore();
  const url = await beginCalendarAuthorization('google', client, actor, store, keyring);
  assert.ok(url);
  const query = { state: url.searchParams.get('state'), error: 'access_denied' };
  const never: typeof fetch = async () => { throw Error('Must not contact provider'); };
  assert.deepEqual(await completeCalendarAuthorization('google', client, actor, query, store, keyring, never), { kind: 'cancelled' });
  assert.deepEqual(await completeCalendarAuthorization('google', client, actor, query, store, keyring, never), { kind: 'invalid' });
});
