import { calendarProviderClients } from './calendar-provider-http.js';

export function calendarProviderDeploymentEnabled(
  env: Readonly<Record<string, string | undefined>> = process.env,
) {
  return env.CALENDAR_PROVIDER_SYNC_DEPLOY_READY === 'true' &&
    (env.CALENDAR_GOOGLE_ENABLED === 'true' || env.CALENDAR_OUTLOOK_ENABLED === 'true');
}

export function calendarProviderRuntimeConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
) {
  if (!calendarProviderDeploymentEnabled(env)) return null;
  let input: unknown;
  try { input = JSON.parse(env.CALENDAR_PROVIDER_KEYRING || ''); }
  catch { throw Error('La clave privada de calendario no está configurada correctamente.'); }
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw Error('La clave privada de calendario no está configurada correctamente.');
  const keys = new Map<string, Buffer>();
  for (const [version, secret] of Object.entries(input)) {
    if (!/^v[1-9][0-9]{0,5}$/.test(version) || typeof secret !== 'string' ||
      !/^[A-Za-z0-9_-]{43}$/.test(secret))
      throw Error('La clave privada de calendario no está configurada correctamente.');
    const key = Buffer.from(secret, 'base64url');
    if (key.length !== 32 || key.toString('base64url') !== secret)
      throw Error('La clave privada de calendario no está configurada correctamente.');
    keys.set(version, key);
  }
  const activeVersion = env.CALENDAR_PROVIDER_ACTIVE_KEY || '';
  if (!keys.has(activeVersion)) throw Error('Falta la versión activa de la clave de calendario.');
  return { clients: calendarProviderClients(env), keyring: { activeVersion, keys } };
}
