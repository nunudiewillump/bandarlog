import {
  beginCalendarAuthorization,
  calendarStateDigest,
  completeCalendarAuthorization,
  type CalendarStateStore,
} from './calendar-authorization.js';
import { calendarProviders, type CalendarProvider } from './calendar-providers.js';

export const calendarProviderIds = ['google', 'outlook'] as const;
export type CalendarHttpActor = {
  groupId: string;
  userId: string;
  /** Digest of the active session cookie, never the raw bearer. */
  sessionId: string;
};
type OAuthClientCredentials = { clientId: string; clientSecret: string };
export type CalendarProviderClients = Partial<Record<CalendarProvider, OAuthClientCredentials>>;
export type CalendarHttpStore = {
  stateStore: CalendarStateStore;
  status(sessionId: string): Promise<unknown>;
  connect(provider: CalendarProvider, sessionId: string, binding: string, sealedRefreshToken: string): Promise<boolean>;
  disconnect(provider: CalendarProvider, sessionId: string): Promise<boolean>;
};
type CalendarCallbackActor = CalendarHttpActor & { privateId: string };
export type ResolveCalendarCallback = (
  provider: CalendarProvider,
  stateHash: string,
) => Promise<{ actor: CalendarCallbackActor; store: CalendarHttpStore } | null>;
type Keyring = Parameters<typeof beginCalendarAuthorization>[4];
type Status = 'disconnected' | 'pending' | 'connected' | 'reconnect_required';
type ProviderStatus = { provider: CalendarProvider; status: Status; lastSyncAt?: string };
type ErrorBody = { error: string };
type Response<T> = {
  status: number;
  headers: Readonly<Record<string, string>>;
  body?: T | ErrorBody;
};

const privateHeaders = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
} as const;
const providerIsKnown = (value: string): value is CalendarProvider =>
  value === 'google' || value === 'outlook';
const actorIsValid = (actor: CalendarHttpActor | null): actor is CalendarHttpActor =>
  Boolean(actor?.userId && actor?.groupId && /^[a-f0-9]{64}$/.test(actor.sessionId));
const fail = (status: number, error: string): Response<never> =>
  ({ status, headers: privateHeaders, body: { error } });
const ok = <T>(body: T): Response<T> => ({ status: 200, headers: privateHeaders, body });

export const calendarProviderCallbackPath = (provider: CalendarProvider) =>
  '/oauth/calendar/' + provider + '/callback';

/** Configured origin, never an Origin/Host header or a value supplied by the browser. */
function canonicalCalendarOrigin(value: string) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash)
    throw Error('Calendar OAuth requires a fixed HTTPS site origin');
  return url.origin;
}

/** Provider credentials are intentionally independent of the application's sign-in credentials. */
export function calendarProviderClients(env: Readonly<Record<string, string | undefined>>): CalendarProviderClients {
  const clients: CalendarProviderClients = {};
  for (const provider of calendarProviderIds) {
    const prefix = 'CALENDAR_' + provider.toUpperCase();
    if (env[prefix + '_ENABLED'] !== 'true') continue;
    const clientId = env[prefix + '_CLIENT_ID']?.trim();
    const clientSecret = env[prefix + '_CLIENT_SECRET']?.trim();
    if (!clientId || !clientSecret) throw Error('Missing calendar OAuth client configuration');
    clients[provider] = { clientId, clientSecret };
  }
  return clients;
}

function objectValue(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function providerStatus(provider: CalendarProvider, value: unknown): ProviderStatus {
  const phases = objectValue(value);
  const phaseInfo = Object.hasOwn(phases, provider) ? phases[provider] : undefined;
  const detail = objectValue(phaseInfo);
  const phase = typeof phaseInfo === 'string' ? phaseInfo : detail.phase;
  const status: Status =
    phase === undefined ? 'disconnected'
      : phase === 'connected' ? 'connected'
      : phase === 'queued' || phase === 'creating' || phase === 'review' ? 'pending'
      : 'reconnect_required';
  const date = detail.lastSyncAt;
  return {
    provider,
    status,
    ...(typeof date === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(date) && Number.isFinite(Date.parse(date))
      ? { lastSyncAt: new Date(date).toISOString() }
      : {}),
  };
}

/**
 * Mount API methods after authenticated actor and write-CSRF middleware.
 * Mount each callback as an explicit GET at its fixed canonical path. The integration
 * must omit callback query strings from access/proxy logs. The resolver must locate the
 * active group and validate its live session cookie, never infer an actor from state alone.
 */
export function createCalendarProviderHttp(options: {
  siteOrigin: string;
  clients: CalendarProviderClients;
  keyring: Keyring;
  fetcher?: typeof fetch;
}) {
  const origin = canonicalCalendarOrigin(options.siteOrigin);
  const clients = Object.fromEntries(calendarProviderIds.flatMap((provider) => {
    const credentials = Object.hasOwn(options.clients, provider) ? options.clients[provider] : undefined;
    if (!credentials) return [];
    if (!credentials.clientId.trim() || !credentials.clientSecret.trim())
      throw Error('Missing calendar OAuth client configuration');
    return [[provider, {
      ...credentials,
      redirectUri: origin + calendarProviderCallbackPath(provider),
    }] as const];
  }));
  function redirect(provider: CalendarProvider, success: boolean, privateId?: string): Response<never> {
    const location = new URL(privateId ? '/g/' + privateId + '/' : '/', origin);
    location.search = new URLSearchParams({
      view: 'profile',
      calendarProvider: provider,
      // "connected" means the OAuth consent returned successfully; the caller must
      // still read GET status: the dedicated calendar may still be getting created.
      calendarStatus: success ? 'connected' : 'error',
    }).toString();
    return { status: 303, headers: { ...privateHeaders, Location: location.href } };
  }
  return {
    async status(actor: CalendarHttpActor | null, store: CalendarHttpStore): Promise<Response<{providers: ProviderStatus[]}>> {
      if (!actorIsValid(actor)) return fail(401, 'Inicia sesión para continuar.');
      try {
        const enabled = calendarProviderIds.filter(provider => Object.hasOwn(clients, provider));
        const value = enabled.length ? await store.status(actor.sessionId) : {};
        return ok({ providers: enabled.map(provider => providerStatus(provider, value)) });
      } catch {
        return fail(503, 'No se pudo consultar la sincronización.');
      }
    },
    async connect(provider: string, actor: CalendarHttpActor | null, store: CalendarHttpStore): Promise<Response<{url: string}>> {
      if (!actorIsValid(actor)) return fail(401, 'Inicia sesión para continuar.');
      if (!providerIsKnown(provider) || !Object.hasOwn(clients, provider))
        return fail(404, 'Proveedor no disponible.');
      try {
        const phase = providerStatus(provider, await store.status(actor.sessionId)).status;
        if (phase === 'connected' || phase === 'pending')
          return fail(409, 'El calendario ya está conectado o pendiente.');
        const url = await beginCalendarAuthorization(provider, clients[provider], actor, store.stateStore, options.keyring);
        const destination = new URL(calendarProviders[provider].authorize);
        if (!url || url.origin !== destination.origin || url.pathname !== destination.pathname ||
            url.username || url.password || url.hash)
          return fail(403, 'No se pudo iniciar la autorización.');
        return ok({ url: url.href });
      } catch {
        return fail(503, 'No se pudo iniciar la autorización.');
      }
    },
    async disconnect(provider: string, actor: CalendarHttpActor | null, store: CalendarHttpStore): Promise<Response<{ok: true}>> {
      if (!actorIsValid(actor)) return fail(401, 'Inicia sesión para continuar.');
      if (!providerIsKnown(provider) || !Object.hasOwn(clients, provider))
        return fail(404, 'Proveedor no disponible.');
      try {
        // Idempotent: the SQL operation can validly return false if there was no connection.
        await store.disconnect(provider, actor.sessionId);
        return ok({ ok: true as const });
      } catch {
        return fail(503, 'No se pudo desconectar el calendario.');
      }
    },
    async callback(provider: string, query: URLSearchParams, resolve: ResolveCalendarCallback): Promise<Response<never>> {
      if (!providerIsKnown(provider) || !Object.hasOwn(clients, provider))
        return fail(404, 'Proveedor no disponible.');
      let privateId: string | undefined;
      try {
        if (['state', 'code', 'error'].some(name => query.getAll(name).length > 1))
          return redirect(provider, false);
        const state = query.get('state');
        const code = query.get('code');
        const error = query.get('error');
        const cancelled = error === 'access_denied' && code === null;
        if (!state || !/^[A-Za-z0-9_-]{43}$/.test(state) ||
            (!cancelled && (error !== null || !code || code.length > 4096 || /[\x00-\x1f\x7f]/.test(code))))
          return redirect(provider, false);
        const resolved = await resolve(provider, calendarStateDigest(state));
        if (!resolved || !actorIsValid(resolved.actor) || !/^[a-f0-9]{32}$/.test(resolved.actor.privateId))
          return redirect(provider, false);
        privateId = resolved.actor.privateId;
        const result = await completeCalendarAuthorization(
          provider, clients[provider], resolved.actor,
          { state, code: code ?? undefined, error: error ?? undefined },
          resolved.store.stateStore, options.keyring, options.fetcher,
        );
        const connected = result.kind === 'authorized' && await resolved.store.connect(
          provider, resolved.actor.sessionId, result.binding, result.sealedRefreshToken,
        );
        return redirect(provider, connected, privateId);
      } catch {
        // Never echo raw query, provider error bodies or encrypted credentials.
        return redirect(provider, false, privateId);
      }
    },
  };
}
