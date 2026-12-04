import { createHash } from 'node:crypto';
import { openCalendarCredential, sealCalendarCredential } from './calendar-credentials.js';
import {
  calendarAuthorization,
  exchangeCalendarToken,
  type CalendarOAuthClient,
  type CalendarProvider,
} from './calendar-providers.js';

export const calendarStateDigest = (state: string) => createHash('sha256').update(state).digest('hex');
type Actor = { groupId: string; userId: string; sessionId: string };
type StateKey = Actor & { provider: CalendarProvider; stateHash: string };

export type CalendarStateStore = {
  /** Persist a single intent per actor and provider, replacing previous requests, expiring in ten minutes. */
  begin(input: StateKey & { sealedVerifier: string }): Promise<boolean>;
  /** Must atomically claim the exact, unexpired state after rechecking session and membership. */
  consume(input: StateKey): Promise<string | null>;
};
type Keyring = Parameters<typeof sealCalendarCredential>[2];

function keyContext(key: StateKey) {
  return {
    ...key,
    binding: JSON.stringify([key.sessionId, key.stateHash]),
    purpose: 'state-verifier' as const,
  };
}

export async function beginCalendarAuthorization(
  provider: CalendarProvider,
  client: CalendarOAuthClient,
  actor: Actor,
  store: CalendarStateStore,
  keyring: Keyring,
): Promise<URL | null> {
  const request = calendarAuthorization(provider, client);
  const key = { ...actor, provider, stateHash: calendarStateDigest(request.state) };
  const saved = await store.begin({
    ...key,
    sealedVerifier: sealCalendarCredential(request.verifier, keyContext(key), keyring),
  });
  return saved ? request.url : null;
}

type CalendarCallbackResult =
  | { kind: 'invalid' | 'cancelled' }
  | { kind: 'authorized'; accessToken: string; sealedRefreshToken: string; expiresIn: number; binding: string };

export async function completeCalendarAuthorization(
  provider: CalendarProvider,
  client: CalendarOAuthClient,
  actor: Actor,
  query: { state?: unknown; error?: unknown; code?: unknown },
  store: CalendarStateStore,
  keyring: Keyring,
  fetcher?: typeof fetch,
): Promise<CalendarCallbackResult> {
  if (typeof query.state !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(query.state))
    return { kind: 'invalid' };
  const cancelled = query.error === 'access_denied' && query.code === undefined;
  if (!cancelled && (query.error !== undefined ||
    typeof query.code !== 'string' || !query.code || query.code.length > 4096 ||
    /[\x00-\x1f\x7f]/.test(query.code))) return { kind: 'invalid' };
  const key = { ...actor, provider, stateHash: calendarStateDigest(query.state) };
  const verifier = await store.consume(key);
  if (!verifier) return { kind: 'invalid' };
  if (cancelled) return { kind: 'cancelled' };
  const grant = await exchangeCalendarToken(provider, client, {
    code: query.code as string,
    verifier: openCalendarCredential(verifier, keyContext(key), keyring),
  }, fetcher);
  if (!grant.refreshToken) throw new Error('Missing calendar credential');
  return {
    kind: 'authorized',
    accessToken: grant.accessToken,
    expiresIn: grant.expiresIn,
    binding: key.stateHash,
    sealedRefreshToken: sealCalendarCredential(grant.refreshToken, {
      groupId: actor.groupId,
      userId: actor.userId,
      provider,
      binding: key.stateHash,
      purpose: 'refresh-token',
    }, keyring),
  };
}
