import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openCalendarCredential, sealCalendarCredential } from '../server/calendar-credentials.js';
import { calendarDeadlinePayload } from '../server/calendar-providers.js';
import {
  runCalendarProviderSync,
  type CalendarSyncLease,
  type CalendarSyncMapping,
  type CalendarSyncMutation,
  type CalendarSyncOptions,
  type CalendarSyncSnapshot,
} from '../server/calendar-provider-sync.js';

const now = Date.parse('2026-12-03T08:30:00Z');
const task = { id: 'task-1', title: 'Revisar material', day: '2026-12-20' };
const mapping = { taskId: task.id, operationId: 'original-uuid', remoteId: null, fingerprint: null, createAttempted: false };
function fixture(init: { provider?: 'google' | 'outlook'; calendarId?: string | null; phase?: CalendarSyncLease['phase'] } = {}) {
  const creds = { activeVersion: 'v1', keys: new Map([['v1', Buffer.alloc(32, 7)]]) };
  const ctx = { groupId: 'group', userId: 'member', provider: init.provider ?? 'google',
    binding: 'b'.repeat(64), purpose: 'refresh-token' as const };
  const lease: CalendarSyncLease = {
    ...ctx, leaseId: 'nonce', phase: init.phase ?? 'queued',
    calendarId: init.calendarId === undefined ? 'secondary-calendar' : init.calendarId,
    failures: 0, sealedRefreshToken: sealCalendarCredential('private-old', ctx, creds),
  };
  const state = {
    revision: 'r1', live: true, snapshotKind: 'ready' as CalendarSyncSnapshot['kind'],
    desired: [task], mappings: [] as CalendarSyncMapping[],
    actions: [] as CalendarSyncMutation[],
    calls: [] as { url: string; method: string; body: Record<string, unknown> | string | null }[],
  };
  const defaultReply = (url: string, method: string, body: Record<string, unknown> | string | null) => {
    if (url.endsWith('token')) return Response.json({ access_token: 'private-access', refresh_token: 'private-rotated', expires_in: 3600, token_type: 'Bearer' });
    if (url.endsWith('/calendars')) return Response.json({ id: 'secondary-created' });
    if (method === 'POST') return Response.json({ id: typeof body === 'object' && body?.id ? body.id : 'outlook-event' });
    return new Response(null, { status: 204 });
  };
  let reply = defaultReply;
  const fetcher: typeof fetch = async (input, config) => {
    const url = String(input), method = config?.method ?? 'GET';
    const raw = config?.body;
    const body = typeof raw === 'string' ? JSON.parse(raw) as Record<string, unknown> : raw?.toString() ?? null;
    state.calls.push({ url, method, body });
    return reply(url, method, body);
  };
  const opts: CalendarSyncOptions = {
    keyring: creds, clients: { google: { clientId: 'google-client', clientSecret: 'google-secret', redirectUri: 'https://example.test/one' },
      outlook: { clientId: 'outlook-client', clientSecret: 'outlook-secret', redirectUri: 'https://example.test/two' } },
    now: () => now, fetcher, store: {
      claim: async () => ({ ...lease }),
      snapshot: async () => state.snapshotKind === 'ready'
        ? { kind: 'ready', revision: state.revision, desired: [...state.desired], mappings: state.mappings.map(m => ({ ...m })) }
        : { kind: state.snapshotKind },
      fence: async (_lease, revision) => state.live && (!revision || revision === state.revision),
      write: async (_lease, m, revision) => {
        if (!await opts.store.fence(_lease, revision)) return false;
        state.actions.push(m);
        if (m.type === 'rotateCredential') lease.sealedRefreshToken = m.sealedRefreshToken;
        if (m.type === 'reserveCalendar') lease.phase = 'creating';
        if (m.type === 'saveCalendar') { lease.calendarId = m.calendarId; lease.phase = 'queued'; }
        if (m.type === 'allocateEvent') state.mappings.push({ ...mapping, taskId: m.taskId, operationId: m.operationId });
        if (m.type === 'forgetEvent') state.mappings = state.mappings.filter(e => e.taskId !== m.taskId);
        if (m.type === 'markEventAttempt') state.mappings.find(e => e.taskId === m.taskId)!.createAttempted = m.attempted;
        if (m.type === 'recordEvent') Object.assign(state.mappings.find(e => e.taskId === m.taskId)!, {
          remoteId: m.remoteId, fingerprint: m.fingerprint, createAttempted: false,
        });
        if (m.type === 'finish' && (m.phase === 'queued' || m.phase === 'connected')) lease.phase = m.phase;
        return true;
      },
    },
  };
  return { state, lease, ctx, creds, run: () => runCalendarProviderSync(opts),
    reply: (fn: typeof defaultReply) => { reply = fn; }, defaultReply };
}

test('creates a secondary calendar, reserves durable events, rotates credentials and only then marks synchronized', async () => {
  const f = fixture({ calendarId: null });
  f.reply((url, method, body) => {
    if (url.endsWith('/calendars')) assert.equal(f.state.actions.at(-1)?.type, 'reserveCalendar');
    if (url.endsWith('/events') && method === 'POST') assert.equal(f.state.actions.at(-1)?.type, 'markEventAttempt');
    return f.defaultReply(url, method, body);
  });
  assert.equal((await f.run()).status, 'pending');
  assert.equal(f.lease.calendarId, 'secondary-created');
  assert.equal(openCalendarCredential(f.lease.sealedRefreshToken, f.ctx, f.creds), 'private-rotated');
  assert.equal((await f.run()).status, 'pending');
  assert.equal((await f.run()).status, 'synchronized');
  assert.equal(f.state.calls.filter(c => c.url.endsWith('/calendars')).length, 1);
  assert.equal(f.state.calls.filter(c => c.url.endsWith('/events') && c.method === 'POST').length, 1);
  assert.equal(f.state.actions.at(-1)?.type, 'finish');
});

test('updates changed dates and removes deleted or no-longer-visible tasks from the stored calendar', async () => {
  const f = fixture({ phase: 'connected' });
  f.state.mappings = [
    { ...mapping, remoteId: 'known-event', fingerprint: 'old' },
    { ...mapping, taskId: 'hidden-task', remoteId: 'legacy-event', fingerprint: 'old' },
  ];
  assert.equal((await f.run()).status, 'pending');
  assert.deepEqual(f.state.calls.filter(c => c.url.includes('/events/')).map(c => [c.method, c.url.split('/').at(-1)]), [
    ['DELETE', 'legacy-event'], ['PATCH', 'known-event'],
  ]);
  assert.equal((await f.run()).status, 'synchronized');
});

test('checks leases after an upstream response and never persists a stale event result', async () => {
  const f = fixture();
  f.state.mappings = [{ ...mapping }];
  f.reply((url, method, body) => {
    if (url.endsWith('/events')) f.state.live = false;
    return f.defaultReply(url, method, body);
  });
  assert.deepEqual(await f.run(), { status: 'lease_lost' });
  assert.equal(f.state.mappings[0].remoteId, null);
  assert.equal(f.state.mappings[0].createAttempted, true);
  assert.equal(f.state.actions.some(a => a.type === 'recordEvent' || a.type === 'finish'), false);
});

test('stale task visibility during a batch prevents a second upstream write', async () => {
  const f = fixture();
  f.state.mappings = [{ ...mapping, remoteId: 'event-1', fingerprint: 'old' }, { ...mapping, taskId: 'removed', remoteId: 'event-2' }];
  f.reply((url, method, body) => {
    if (method === 'DELETE') f.state.revision = 'r2';
    return f.defaultReply(url, method, body);
  });
  assert.equal((await f.run()).status, 'lease_lost');
  assert.equal(f.state.calls.filter(c => c.url.includes('/events/')).length, 1);
  assert.equal(f.state.actions.some(a => a.type === 'forgetEvent'), false);
});

test('honors provider Retry-After and retries a definitively throttled calendar creation', async () => {
  const f = fixture({ calendarId: null });
  f.reply((url, method, body) => url.endsWith('/calendars')
    ? new Response(null, { status: 429, headers: { 'Retry-After': '120' } })
    : f.defaultReply(url, method, body));
  assert.deepEqual(await f.run(), { status: 'retry', reason: 'provider_throttled' });
  const a = f.state.actions.at(-1)!;
  assert.equal(a.type === 'finish' && a.nextRunAt, new Date(now + 120_000).toISOString());
  assert.equal(f.lease.phase, 'queued');
});

test('does not blindly repeat an uncertain calendar creation', async () => {
  const f = fixture({ calendarId: null });
  f.reply((url, method, body) => {
    if (url.endsWith('/calendars')) throw Error('socket lost: private value');
    return f.defaultReply(url, method, body);
  });
  assert.deepEqual(await f.run(), { status: 'review', reason: 'calendar_creation_uncertain' });
  const interrupted = fixture({ calendarId: null, phase: 'creating' });
  assert.deepEqual(await interrupted.run(), { status: 'review', reason: 'calendar_creation_uncertain' });
  assert.equal(interrupted.state.calls.length, 0);
});

test('Google cleans deterministic pending IDs while Outlook preserves unknown inserts for review', async () => {
  const g = fixture(), o = fixture({ provider: 'outlook' });
  for (const f of [g, o]) {
    f.state.mappings = [{ ...mapping, createAttempted: true }];
    f.state.desired = [];
  }
  assert.equal((await g.run()).status, 'pending');
  const id = calendarDeadlinePayload('google', { taskId: task.id, operationId: mapping.operationId, title: '', startDate: '', endDateExclusive: '' }).id;
  assert.ok(g.state.calls.some(c => c.method === 'DELETE' && c.url.endsWith('/events/' + id)));
  assert.equal(g.state.mappings.length, 0);
  assert.deepEqual(await o.run(), { status: 'review', reason: 'event_creation_uncertain' });
  assert.equal(o.state.calls.filter(c => c.url.includes('/events')).length, 0);
  assert.equal(o.state.mappings.length, 1);
});

test('outlook sends stable transaction IDs and preserves an uncertain event write', async () => {
  const f = fixture({ provider: 'outlook' });
  f.state.mappings = [{ ...mapping }];
  f.reply((url, method, body) => {
    if (url.endsWith('/events')) {
      assert.equal(typeof (body as Record<string, unknown>).transactionId, 'string');
      return new Response(null, { status: 502 });
    }
    return f.defaultReply(url, method, body);
  });
  assert.deepEqual(await f.run(), { status: 'review', reason: 'event_creation_uncertain' });
  assert.equal(f.state.mappings[0].createAttempted, true);
  assert.deepEqual(await f.run(), { status: 'review', reason: 'event_creation_uncertain' });
  assert.equal(f.state.calls.filter(c => c.url.endsWith('/events')).length, 1);
});

test('does not interpret unavailable or revoked snapshots as an authorized empty task list', async () => {
  const f = fixture({ phase: 'connected' });
  f.state.mappings = [{ ...mapping, remoteId: 'protected-event' }];
  f.state.snapshotKind = 'unavailable';
  assert.deepEqual(await f.run(), { status: 'retry', reason: 'snapshot_unavailable' });
  f.state.snapshotKind = 'revoked';
  assert.deepEqual(await f.run(), { status: 'reauthorize', reason: 'access_revoked' });
  assert.equal(f.state.calls.length, 0);
  assert.equal(f.state.mappings.length, 1);
});

test('Google conflict recovery throttling does not forget a possibly created event', async () => {
  const f = fixture();
  f.state.mappings = [{ ...mapping, createAttempted: true }];
  f.reply((url, method, body) => {
    if (method === 'POST' && url.endsWith('/events')) return new Response(null, { status: 409 });
    if (method === 'GET' && url.includes('/events/')) return new Response(null, { status: 429 });
    return f.defaultReply(url, method, body);
  });
  assert.equal((await f.run()).status, 'retry');
  assert.equal(f.state.mappings[0].createAttempted, true);
  f.state.desired = [];
  assert.equal((await f.run()).status, 'pending');
  assert.ok(f.state.calls.some(c => c.method === 'DELETE' && c.url.includes('/events/')));
});

test('preserves a Google pending mapping if deterministic deletion does not confirm the remote event', async () => {
  const f = fixture();
  f.state.mappings = [{ ...mapping, createAttempted: true }];
  f.state.desired = [];
  f.reply((url, method, body) => method === 'DELETE'
    ? new Response(null, { status: 404 }) : f.defaultReply(url, method, body));
  assert.deepEqual(await f.run(), { status: 'review', reason: 'event_creation_uncertain' });
  assert.equal(f.state.mappings.length, 1);
});
