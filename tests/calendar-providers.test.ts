import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import {
  calendarAuthorization,
  changeProviderEvent,
  calendarDeadlinePayload,
  calendarProviders,
  CalendarProviderError,
  createProviderCalendar,
  exchangeCalendarToken,
} from '../server/calendar-providers.js';

const client = {
  clientId: 'test-client',
  clientSecret: 'test-client-secret',
  redirectUri: 'https://staging.example.test/api/calendar/connect/google/callback',
};
const providers = ['google', 'outlook'] as const;

for (const provider of providers) {
  test(provider + ' uses a separate calendar permission, offline consent and PKCE', () => {
    const { url, state, verifier } = calendarAuthorization(provider, client);
    assert.equal(url.origin + url.pathname, calendarProviders[provider].authorize);
    assert.equal(url.searchParams.get('state'), state);
    assert.notEqual(calendarAuthorization(provider, client).state, state);
    assert.equal(url.searchParams.get('code_challenge'), createHash('sha256').update(verifier).digest('base64url'));
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(url.searchParams.get('client_secret'), null);
    assert.equal(url.searchParams.get('scope'), provider === 'google'
      ? 'https://www.googleapis.com/auth/calendar.app.created'
      : 'https://graph.microsoft.com/Calendars.ReadWrite offline_access');
    assert.equal(url.searchParams.get('access_type'), provider === 'google' ? 'offline' : null);
  });

  test(provider + ' redeems the code at the fixed provider endpoint and requires a refresh token', async () => {
    const grant = { code: 'fake-code', verifier: 'fake-verifier' };
    const tokens = { access_token: 'fake-access', expires_in: 3600, token_type: 'Bearer' };
    const granted = await exchangeCalendarToken(provider, client, grant, async (url, init) => {
      assert.equal(url, calendarProviders[provider].token);
      assert.equal(init?.redirect, 'error');
      const body = init?.body as URLSearchParams;
      assert.equal(body.get('code_verifier'), grant.verifier);
      assert.equal(body.get('grant_type'), 'authorization_code');
      assert.equal(body.get('redirect_uri'), client.redirectUri);
      return Response.json({ ...tokens, refresh_token: 'fake-refresh' });
    });
    assert.equal(granted.refreshToken, 'fake-refresh');
    await assert.rejects(() => exchangeCalendarToken(provider, client, grant, async () => Response.json(tokens)), CalendarProviderError);
  });

  test(provider + ' retains or rotates the refresh token and omits sensitive provider error bodies', async () => {
    const tokens = { access_token: 'fake-access', expires_in: 3600, token_type: 'Bearer' };
    const refresh = (body: Record<string, unknown>) => exchangeCalendarToken(
      provider, client, { refreshToken: 'old-refresh' }, async (_url, init) => {
        assert.equal((init?.body as URLSearchParams).get('grant_type'), 'refresh_token');
        assert.equal((init?.body as URLSearchParams).get('refresh_token'), 'old-refresh');
        return Response.json(body);
      },
    );
    assert.equal((await refresh(tokens)).refreshToken, 'old-refresh');
    assert.equal((await refresh({ ...tokens, refresh_token: 'new-refresh' })).refreshToken, 'new-refresh');
    await assert.rejects(
      () => createProviderCalendar(provider, 'fake-access', 'Bandarlog', async () =>
        Response.json({ error: 'private-response' }, { status: 429, headers: { 'Retry-After': '60' } })),
      (error: unknown) =>
        error instanceof CalendarProviderError && error.status === 429 &&
        error.retryAfter === '60' && !error.message.includes('private-response'),
    );
  });

  test(provider + ' creates a dedicated calendar and rejects a primary calendar response', async () => {
    const result = await createProviderCalendar(provider, 'fake-access', 'Bandarlog', async (url, init) => {
      assert.equal(url, calendarProviders[provider].api + (provider === 'google' ? '/calendars' : '/me/calendars'));
      assert.equal(init?.method, 'POST');
      assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer fake-access');
      assert.equal(JSON.parse(String(init?.body))[provider === 'google' ? 'summary' : 'name'], 'Bandarlog');
      return Response.json({ id: 'dedicated-calendar' }, { status: 201 });
    });
    assert.equal(result, 'dedicated-calendar');
    await assert.rejects(
      () => createProviderCalendar(provider, 'fake-access', 'Bandarlog', async () => Response.json({ id: 'primary' })),
      CalendarProviderError,
    );
  });
}

test('deadlines stay all-day on the DST transition, with no automatic reminders or guests', () => {
  const task = { taskId: 'a', title: 'Reunión', startDate: '2026-03-29', endDateExclusive: '2026-03-30' };
  const google = calendarDeadlinePayload('google', task);
  const outlook = calendarDeadlinePayload('outlook', task);
  assert.match(google.id, /^[0-9a-f]{64}$/);
  assert.equal(google.id, calendarDeadlinePayload('google', { ...task, title: 'Otro' }).id);
  assert.deepEqual(google.start, { date: '2026-03-29' });
  assert.deepEqual(google.end, { date: '2026-03-30' });
  assert.equal(google.reminders.useDefault, false);
  assert.equal(outlook.isAllDay, true);
  assert.equal(outlook.isReminderOn, false);
  assert.equal(outlook.start.timeZone, outlook.end.timeZone);
  assert.equal(outlook.start.dateTime, '2026-03-29T00:00:00');
  assert.equal(outlook.end.dateTime, '2026-03-30T00:00:00');
  assert.equal('attendees' in google || 'attendees' in outlook, false);
});

for (const provider of providers) {
  test(provider + ' creates, updates and removes events only in the dedicated calendar', async () => {
    const event = { taskId: 'task-1', title: 'Reunión', startDate: '2026-03-29', endDateExclusive: '2026-03-30' };
    const root = calendarProviders[provider].api + (provider === 'google' ? '/calendars/' : '/me/calendars/');
    const collection = root + 'dedicated%40example.org/events';
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetcher: typeof fetch = async (url, init) => {
      calls.push({ url: String(url), init });
      return init?.method === 'POST' ? Response.json({ id: 'remote-id' }, { status: 201 })
        : new Response(null, { status: init?.method === 'DELETE' ? 404 : 204 });
    };
    assert.equal(await changeProviderEvent(provider, 'fake', 'dedicated@example.org', { kind: 'create', event }, fetcher), 'remote-id');
    assert.equal(await changeProviderEvent(provider, 'fake', 'dedicated@example.org', { kind: 'update', eventId: 'remote-id', event }, fetcher), 'remote-id');
    assert.equal(await changeProviderEvent(provider, 'fake', 'dedicated@example.org', { kind: 'delete', eventId: 'remote-id' }, fetcher), null);
    assert.deepEqual(calls.map(c => [c.init?.method, c.url]), [
      ['POST', collection], ['PATCH', collection + '/remote-id'], ['DELETE', collection + '/remote-id'],
    ]);
    const update = JSON.parse(String(calls[1].init?.body));
    assert.equal('id' in update || 'transactionId' in update || 'attendees' in update, false);
    for (const bad of ['primary', '..', 'calendar/events']) {
      await assert.rejects(() => changeProviderEvent(provider, 'fake', bad, { kind: 'create', event }, fetcher));
    }
    assert.equal(calls.length, 3);
  });
}

test('Google recovers the same event after an uncertain insert, without a second POST', async () => {
  const event = { taskId: 'task-1', title: 'Reunión', startDate: '2026-03-29', endDateExclusive: '2026-03-30', operationId: 'persisted-insert-1' };
  const id = calendarDeadlinePayload('google', event).id;
  assert.notEqual(id, calendarDeadlinePayload('google', { ...event, operationId: 'new-insert' }).id);
  const methods: string[] = [];
  const found = await changeProviderEvent('google', 'fake', 'dedicated', { kind: 'create', event }, async (url, init) => {
    methods.push(init?.method ?? 'GET');
    if (init?.method === 'POST') return new Response(null, { status: 409 });
    assert.ok(String(url).endsWith('/events/' + id));
    return Response.json({ id });
  });
  assert.equal(found, id);
  assert.deepEqual(methods, ['POST', 'GET']);
});
