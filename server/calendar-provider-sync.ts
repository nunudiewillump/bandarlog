import { randomUUID } from 'node:crypto';
import { openCalendarCredential, sealCalendarCredential } from './calendar-credentials.js';
import {
  calendarDeadlinePayload,
  CalendarProviderError,
  changeProviderEvent,
  createProviderCalendar,
  exchangeCalendarToken,
  type CalendarOAuthClient,
  type CalendarProvider,
} from './calendar-providers.js';
import {
  calendarReconciliation,
  type CalendarDesired,
  type CalendarEventMapping,
} from './calendar-reconciliation.js';

export type CalendarSyncPhase = 'queued' | 'creating' | 'connected' | 'review' | 'reauthorize';

export type CalendarSyncLease = {
  groupId: string;
  userId: string;
  provider: CalendarProvider;
  binding: string;
  leaseId: string;
  phase: 'queued' | 'creating' | 'connected';
  calendarId: string | null;
  sealedRefreshToken: string;
  failures: number;
};

export type CalendarSyncMapping = CalendarEventMapping & {
  /** Durable intent written before sending a POST; false means there has been no uncertain insert. */
  createAttempted: boolean;
};

export type CalendarSyncSnapshot =
  | { kind: 'ready'; revision: string; desired: readonly CalendarDesired[]; mappings: readonly CalendarSyncMapping[] }
  | { kind: 'revoked' }
  | { kind: 'unavailable' };

export type CalendarSyncReason =
  | 'more_work' | 'synchronized' | 'snapshot_unavailable' | 'access_revoked'
  | 'credential_unavailable' | 'provider_unavailable' | 'provider_throttled' | 'authorization_required'
  | 'calendar_creation_uncertain' | 'event_creation_uncertain' | 'invalid_remote_identifier'
  | 'provider_rejected';

export type CalendarSyncMutation =
  | { type: 'rotateCredential'; sealedRefreshToken: string }
  | { type: 'reserveCalendar' }
  | { type: 'saveCalendar'; calendarId: string }
  | { type: 'allocateEvent'; taskId: string; operationId: string }
  | { type: 'markEventAttempt'; taskId: string; operationId: string; attempted: boolean }
  | { type: 'recordEvent'; taskId: string; operationId: string; remoteId: string; fingerprint: string }
  | { type: 'forgetEvent'; taskId: string; operationId: string }
  | {
      type: 'finish'; phase: Exclude<CalendarSyncPhase, 'creating'>; reason: CalendarSyncReason;
      nextRunAt: string | null; synchronized: boolean; incrementFailures: boolean;
      /** If true, release the lease without consuming a newer queued change. */
      keepPending: boolean;
    };

export type CalendarSyncStore = {
  /** Atomically claims one due connection; must not return review/reauthorize work. */
  claim: () => Promise<CalendarSyncLease | null>;
  /**
   * Read a complete ACL-checked projection and durable mappings in one consistent context.
   * Lost task-level visibility is represented by a complete ready projection without the task.
   * A lost/revoked actor is not an authorized empty projection.
   */
  snapshot: (lease: CalendarSyncLease) => Promise<CalendarSyncSnapshot>;
  /**
   * Verify the binding, nonce, unexpired lease and current actor eligibility. If revision is given,
   * also verify the task/permission projection has not changed. Call before AND after each HTTP call.
   */
  fence: (lease: CalendarSyncLease, revision?: string) => Promise<boolean>;
  /**
   * Compare-and-swap all mutations against the same lease/binding (and projection revision when
   * given); event mutations additionally match operationId. finish releases the lease and must
   * preserve a newer enqueued change, even if synchronized=true. Access-revoked finish is the
   * only mutation allowed for an otherwise valid lease whose actor has just lost eligibility.
   */
  write: (
    lease: CalendarSyncLease, change: CalendarSyncMutation, revision?: string,
  ) => Promise<boolean>;
};

export type CalendarSyncOptions = {
  store: CalendarSyncStore;
  clients: Partial<Record<CalendarProvider, CalendarOAuthClient>>;
  keyring: Parameters<typeof openCalendarCredential>[2];
  fetcher?: typeof fetch;
  now?: () => number;
  batchSize?: number;
};

export type CalendarSyncResult =
  | { status: 'idle' | 'lease_lost' }
  | { status: 'pending' | 'synchronized' | 'retry' | 'review' | 'reauthorize'; reason: CalendarSyncReason };

class LeaseLost extends Error {}
const validRemoteId = (id: string) =>
  id.length > 0 && id.length <= 1024 && id !== '.' && id !== '..' &&
  !/[\x00-\x20/\\]/.test(id) && id.toLowerCase() !== 'primary';
const backoff = (failures: number) => 15_000 * 2 ** Math.max(0, Math.min(7, Math.trunc(failures) || 0));

function retryTime(now: number, failures: number, header: string | null) {
  let retryAfter = 0;
  if (header) {
    const s = header.trim();
    const requested = /^\d{1,9}$/.test(s) ? now + Number(s) * 1000 : Date.parse(s);
    if (Number.isFinite(requested) && requested > now) retryAfter = requested;
  }
  return new Date(Math.max(now + backoff(failures), retryAfter)).toISOString();
}

/** One bounded worker tick. No provider response body, account key, or credential is returned or logged. */
export async function runCalendarProviderSync(options: CalendarSyncOptions): Promise<CalendarSyncResult> {
  const size = options.batchSize ?? 25;
  if (!Number.isInteger(size) || size < 1 || size > 100) throw Error('Invalid calendar batch size');
  const { store, keyring, clients } = options;
  const now = options.now ?? Date.now;
  const claimed = await store.claim();
  if (!claimed) return { status: 'idle' };
  const lease = claimed;
  const client = clients[lease.provider];
  let basePhase: 'queued' | 'connected' = lease.phase === 'connected' ? 'connected' : 'queued';

  async function write(change: CalendarSyncMutation, revision?: string) {
    if (!(await store.write(lease, change, revision))) throw new LeaseLost();
  }
  async function finish(
    status: Exclude<CalendarSyncResult['status'], 'idle' | 'lease_lost'>,
    reason: CalendarSyncReason,
    retryAfter: string | null = null,
    revision?: string,
  ): Promise<CalendarSyncResult> {
    await write({
      type: 'finish',
      phase: status === 'synchronized' ? 'connected' :
        status === 'review' || status === 'reauthorize' ? status : basePhase,
      reason,
      nextRunAt: status === 'pending' ? new Date(now()).toISOString() :
        status === 'retry' ? retryTime(now(), lease.failures, retryAfter) : null,
      synchronized: status === 'synchronized',
      incrementFailures: status === 'retry',
      keepPending: status === 'pending' || status === 'retry',
    }, revision);
    return { status, reason };
  }
  function fencedFetch(revision?: string): typeof fetch {
    return async (input, init) => {
      if (!(await store.fence(lease, revision))) throw new LeaseLost();
      try {
        return await (options.fetcher ?? fetch)(input, init);
      } finally {
        if (!(await store.fence(lease, revision))) throw new LeaseLost();
      }
    };
  }
  async function fail(error: unknown, stage: 'refresh' | 'calendar' | 'event'): Promise<CalendarSyncResult> {
    if (error instanceof LeaseLost) return { status: 'lease_lost' };
    const status = error instanceof CalendarProviderError ? error.status : 0;
    const retryAfter = error instanceof CalendarProviderError ? error.retryAfter : null;
    if (status === 429) return finish('retry', 'provider_throttled', retryAfter);
    if (status === 401 || status === 403 || (stage === 'refresh' && status === 400))
      return finish('reauthorize', 'authorization_required');
    if (stage === 'calendar') return finish('review', 'calendar_creation_uncertain');
    if (status >= 400 && status < 500 && status !== 408)
      return finish('review', 'provider_rejected');
    return finish('retry', 'provider_unavailable');
  }

  try {
    const snapshot = await store.snapshot(lease);
    if (snapshot.kind === 'revoked') return await finish('reauthorize', 'access_revoked');
    if (snapshot.kind === 'unavailable') return await finish('retry', 'snapshot_unavailable');
    const { desired, mappings, revision } = snapshot;
    // A previous worker might have created the calendar but died before persisting its ID.
    if (lease.phase === 'creating') return await finish('review', 'calendar_creation_uncertain');
    if (!client) return await finish('retry', 'provider_unavailable');
    if (lease.calendarId && !validRemoteId(lease.calendarId))
      return await finish('review', 'invalid_remote_identifier');

    let calendarId = lease.calendarId;
    const changes = calendarReconciliation(desired, mappings, size);
    if (calendarId && !changes.length) return await finish('synchronized', 'synchronized', null, revision);
    const context = {
      groupId: lease.groupId, userId: lease.userId, provider: lease.provider,
      binding: lease.binding, purpose: 'refresh-token' as const,
    };
    let refreshToken: string;
    try {
      refreshToken = openCalendarCredential(lease.sealedRefreshToken, context, keyring);
    } catch {
      return await finish('review', 'credential_unavailable');
    }
    let accessToken: string;
    try {
      const token = await exchangeCalendarToken(lease.provider, client, { refreshToken }, fencedFetch());
      if (token.refreshToken && token.refreshToken !== refreshToken)
        await write({ type: 'rotateCredential', sealedRefreshToken: sealCalendarCredential(token.refreshToken, context, keyring) });
      accessToken = token.accessToken;
    } catch (error) {
      return await fail(error, 'refresh');
    }
    if (!calendarId) {
      await write({ type: 'reserveCalendar' });
      try {
        calendarId = await createProviderCalendar(lease.provider, accessToken, 'Bandarlog', fencedFetch());
        if (!validRemoteId(calendarId)) return await finish('review', 'invalid_remote_identifier');
        await write({ type: 'saveCalendar', calendarId });
      } catch (error) {
        return await fail(error, 'calendar');
      }
    }
    const destinationId = calendarId;
    const byTask = new Map(mappings.map(mapping => [mapping.taskId, mapping]));
    const effect = (change: Parameters<typeof changeProviderEvent>[3]) =>
      changeProviderEvent(lease.provider, accessToken, destinationId, change, fencedFetch(revision));
    for (const change of changes) {
      const taskId = 'event' in change ? change.event.taskId : change.taskId;
      if (change.kind === 'allocate') {
        await write({ type: 'allocateEvent', taskId, operationId: randomUUID() }, revision);
        continue;
      }
      const mapping = byTask.get(taskId);
      if (!mapping) throw Error('Missing calendar mapping');
      const { operationId } = mapping;
      if (change.kind === 'resolvePending') {
        if (mapping.createAttempted) {
          if (lease.provider === 'outlook') return await finish('review', 'event_creation_uncertain');
          const eventId = calendarDeadlinePayload('google', {
            taskId, operationId, title: '', startDate: '', endDateExclusive: '',
          }).id;
          let acknowledged = false;
          const removePending = fencedFetch(revision);
          try {
            await changeProviderEvent(lease.provider, accessToken, destinationId, { kind: 'delete', eventId }, async (input, init) => {
              const response = await removePending(input, init);
              acknowledged = response.ok;
              return response;
            });
          } catch (error) { return await fail(error, 'event'); }
          // 404/410 is not proof that the original, timed-out create cannot still complete.
          if (!acknowledged) return await finish('review', 'event_creation_uncertain');
        }
        await write({ type: 'forgetEvent', taskId, operationId }, revision);
      } else if (change.kind === 'remove') {
        if (!validRemoteId(change.eventId)) return await finish('review', 'invalid_remote_identifier');
        try { await effect({ kind: 'delete', eventId: change.eventId }); } catch (error) { return await fail(error, 'event'); }
        await write({ type: 'forgetEvent', taskId, operationId }, revision);
      } else if (change.kind === 'update') {
        if (!validRemoteId(change.eventId)) return await finish('review', 'invalid_remote_identifier');
        try {
          await effect({ kind: 'update', eventId: change.eventId, event: change.event });
        } catch (error) { return await fail(error, 'event'); }
        await write({ type: 'recordEvent', taskId, operationId, remoteId: change.eventId, fingerprint: change.fingerprint }, revision);
      } else {
        // Outlook transactionId is sent, but its deduplication lifetime is not a durable recovery guarantee.
        if (lease.provider === 'outlook' && mapping.createAttempted)
          return await finish('review', 'event_creation_uncertain');
        await write({ type: 'markEventAttempt', taskId, operationId, attempted: true }, revision);
        let remoteId: string | null;
        try {
          remoteId = await effect({ kind: 'create', event: change.event });
        } catch (error) {
          if (!(error instanceof LeaseLost) && lease.provider === 'outlook') {
            if (error instanceof CalendarProviderError && [401, 403, 429].includes(error.status))
              await write({ type: 'markEventAttempt', taskId, operationId, attempted: false }, revision);
            else return await finish('review', 'event_creation_uncertain');
          }
          // With Google, the adapter may have failed while looking up an already-created event.
          // Keep the durable intent even after a definitive lookup rejection.
          return await fail(error, 'event');
        }
        if (!remoteId || !validRemoteId(remoteId)) return await finish('review', 'invalid_remote_identifier');
        if (lease.provider === 'google' && calendarDeadlinePayload('google', change.event).id !== remoteId)
          return await finish('review', 'invalid_remote_identifier');
        await write({ type: 'recordEvent', taskId, operationId, remoteId, fingerprint: change.fingerprint }, revision);
      }
    }
    // Even after the last operation, re-read an authorized snapshot before reporting synced.
    return await finish('pending', 'more_work');
  } catch (error) {
    if (error instanceof LeaseLost) return { status: 'lease_lost' };
    try { return await finish('retry', 'snapshot_unavailable'); }
    catch (retryError) {
      if (retryError instanceof LeaseLost) return { status: 'lease_lost' };
      // The scheduler can recover the expired lease without receiving DB reply details.
      throw Error('Calendar worker storage unavailable');
    }
  }
}
