import { createHash, randomBytes } from 'node:crypto';

export type CalendarProvider = 'google' | 'outlook';
export const calendarProviders = {
  google: {
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    permission: 'https://www.googleapis.com/auth/calendar.app.created',
    api: 'https://www.googleapis.com/calendar/v3',
  },
  outlook: {
    authorize: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    permission: 'https://graph.microsoft.com/Calendars.ReadWrite',
    api: 'https://graph.microsoft.com/v1.0',
  },
} as const;

export type CalendarOAuthClient = {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
};

export function calendarAuthorization(
  provider: CalendarProvider,
  client: Pick<CalendarOAuthClient, 'clientId' | 'redirectUri'>,
) {
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const config = calendarProviders[provider];
  const url = new URL(config.authorize);
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: client.clientId,
    redirect_uri: client.redirectUri,
    scope: provider === 'google' ? config.permission : config.permission + ' offline_access',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    ...(provider === 'google' ? { access_type: 'offline', prompt: 'consent' } : {}),
  }).toString();
  return { url, state, verifier };
}

export class CalendarProviderError extends Error {
  constructor(
    readonly provider: CalendarProvider,
    readonly status: number,
    readonly retryAfter: string | null = null,
  ) {
    super('Calendar provider request failed: ' + provider + ' (' + status + ')');
  }
}

type Fetcher = typeof fetch;
type TokenGrant = { code: string; verifier: string } | { refreshToken: string };

export async function exchangeCalendarToken(
  provider: CalendarProvider,
  client: CalendarOAuthClient,
  grant: TokenGrant,
  fetcher: Fetcher = fetch,
) {
  const codeGrant = 'code' in grant;
  const config = calendarProviders[provider];
  const body = new URLSearchParams({
    client_id: client.clientId,
    client_secret: client.clientSecret,
    ...(codeGrant
      ? {
          grant_type: 'authorization_code',
          code: grant.code,
          redirect_uri: client.redirectUri,
          code_verifier: grant.verifier,
        }
      : { grant_type: 'refresh_token', refresh_token: grant.refreshToken }),
  });
  const result = await fetcher(config.token, {
    method: 'POST',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!result.ok) throw new CalendarProviderError(provider, result.status, result.headers.get('Retry-After'));
  const token = (await result.json()) as Record<string, unknown> | null;
  if (
    !token ||
    typeof token.access_token !== 'string' ||
    !token.access_token ||
    typeof token.token_type !== 'string' ||
    token.token_type.toLowerCase() !== 'bearer' ||
    typeof token.expires_in !== 'number' ||
    !Number.isFinite(token.expires_in) ||
    token.expires_in <= 0 ||
    (codeGrant && (typeof token.refresh_token !== 'string' || !token.refresh_token))
  ) {
    throw new CalendarProviderError(provider, 502);
  }
  return {
    accessToken: token.access_token,
    expiresIn: token.expires_in,
    refreshToken: typeof token.refresh_token === 'string' && token.refresh_token
      ? token.refresh_token
      : codeGrant ? null : grant.refreshToken,
  };
}

export type CalendarDeadline = {
  taskId: string;
  title: string;
  startDate: string;
  endDateExclusive: string;
  operationId?: string;
};

type GoogleDeadline = {
  id: string;
  summary: string;
  start: { date: string };
  end: { date: string };
  transparency: 'transparent';
  reminders: { useDefault: false };
};
type OutlookDeadline = {
  transactionId: string;
  subject: string;
  start: { dateTime: string; timeZone: string };
  end: { dateTime: string; timeZone: string };
  isAllDay: true;
  showAs: 'free';
  isReminderOn: false;
};
export function calendarDeadlinePayload(provider: 'google', event: CalendarDeadline): GoogleDeadline;
export function calendarDeadlinePayload(provider: 'outlook', event: CalendarDeadline): OutlookDeadline;
export function calendarDeadlinePayload(provider: CalendarProvider, event: CalendarDeadline): GoogleDeadline | OutlookDeadline;
export function calendarDeadlinePayload(provider: CalendarProvider, event: CalendarDeadline): GoogleDeadline | OutlookDeadline {
  const key = createHash('sha256')
    .update(JSON.stringify([event.taskId, event.operationId ?? 'initial']))
    .digest('hex');
  if (provider === 'google') {
    return {
      id: key,
      summary: event.title,
      start: { date: event.startDate },
      end: { date: event.endDateExclusive },
      transparency: 'transparent',
      reminders: { useDefault: false },
    } as const;
  }
  const timeZone = 'Romance Standard Time';
  return {
    transactionId: key,
    subject: event.title,
    isAllDay: true,
    showAs: 'free',
    isReminderOn: false,
    start: { dateTime: event.startDate + 'T00:00:00', timeZone },
    end: { dateTime: event.endDateExclusive + 'T00:00:00', timeZone },
  } as const;
}

export async function createProviderCalendar(
  provider: CalendarProvider,
  accessToken: string,
  displayName: string,
  fetcher: Fetcher = fetch,
) {
  const endpoint = calendarProviders[provider].api + (provider === 'google' ? '/calendars' : '/me/calendars');
  const body = provider === 'google'
    ? { summary: displayName, timeZone: 'Europe/Madrid' }
    : { name: displayName };
  const result = await fetcher(endpoint, {
    method: 'POST',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
    headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!result.ok) throw new CalendarProviderError(provider, result.status, result.headers.get('Retry-After'));
  const calendar = (await result.json()) as { id?: unknown } | null;
  if (typeof calendar?.id !== 'string' || !calendar.id || calendar.id === 'primary') {
    throw new CalendarProviderError(provider, 502);
  }
  return calendar.id;
}

function providerPathSegment(value: string) {
  if (!value || value.length > 1024 || value === '.' || value === '..' || /[\x00-\x20/\\]/.test(value)) {
    throw new Error('Invalid calendar resource identifier');
  }
  return encodeURIComponent(value);
}

type EventChange =
  | { kind: 'create'; event: CalendarDeadline }
  | { kind: 'update'; eventId: string; event: CalendarDeadline }
  | { kind: 'delete'; eventId: string };

/** Call only with a calendar ID previously created and saved by the server. */
export async function changeProviderEvent(
  provider: CalendarProvider,
  accessToken: string,
  calendarId: string,
  change: EventChange,
  fetcher: Fetcher = fetch,
): Promise<string | null> {
  if (calendarId.toLowerCase() === 'primary') throw new Error('A dedicated calendar is required');
  const root = provider === 'google' ? '/calendars/' : '/me/calendars/';
  const collection = calendarProviders[provider].api + root + providerPathSegment(calendarId) + '/events';
  const create = change.kind === 'create';
  const remove = change.kind === 'delete';
  const endpoint = create ? collection : collection + '/' + providerPathSegment(change.eventId);
  let body: Record<string, unknown> | undefined;
  if (!remove) {
    body = { ...calendarDeadlinePayload(provider, change.event) };
    if (!create) {
      delete body.id;
      delete body.transactionId;
    }
  }
  const options = {
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
    headers: {
      Authorization: 'Bearer ' + accessToken,
      ...(provider === 'outlook' ? { Prefer: 'IdType="ImmutableId"' } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
  } satisfies RequestInit;
  let response = await fetcher(endpoint, {
    ...options,
    method: create ? 'POST' : remove ? 'DELETE' : 'PATCH',
    body: body && JSON.stringify(body),
  });
  // Google uses a client-assigned event ID. Recover just that ID after an uncertain insert.
  if (create && provider === 'google' && response.status === 409) {
    const id = calendarDeadlinePayload('google', change.event).id;
    response = await fetcher(collection + '/' + id, { ...options, signal: AbortSignal.timeout(10_000) });
  }
  if (remove && [404, 410].includes(response.status)) return null;
  if (!response.ok)
    throw new CalendarProviderError(provider, response.status, response.headers.get('Retry-After'));
  if (remove) return null;
  if (!create) return change.eventId;
  const event = (await response.json()) as { id?: unknown; status?: string } | null;
  if (typeof event?.id !== 'string' || !event.id || event.status === 'cancelled')
    throw new CalendarProviderError(provider, 502);
  return event.id;
}
