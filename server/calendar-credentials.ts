import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { CalendarProvider } from './calendar-providers.js';

export type CalendarCredentialContext = {
  groupId: string;
  userId: string;
  provider: CalendarProvider;
  binding: string;
  purpose: 'state-verifier' | 'refresh-token';
};

type Keyring = {
  activeVersion: string;
  keys: ReadonlyMap<string, Buffer>;
};

function associate(version: string, c: CalendarCredentialContext) {
  return Buffer.from(JSON.stringify([
    'bandarlog-calendar', version, c.groupId, c.userId, c.provider, c.binding, c.purpose,
  ]));
}

function badCredential(): never {
  throw new Error('Invalid calendar credential');
}

function keyFor(keyring: Keyring, version: string): Buffer {
  const key = keyring.keys.get(version);
  if (!/^v[1-9][0-9]{0,5}$/.test(version) || key?.length !== 32) badCredential();
  return key;
}

export function sealCalendarCredential(value: string, context: CalendarCredentialContext, keyring: Keyring) {
  const version = keyring.activeVersion;
  if (!value || Buffer.byteLength(value) > 24_000) badCredential();
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFor(keyring, version), nonce);
  cipher.setAAD(associate(version, context));
  const result = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return [version, nonce.toString('base64url'), cipher.getAuthTag().toString('base64url'), result.toString('base64url')].join('.');
}

export function openCalendarCredential(value: string, context: CalendarCredentialContext, keyring: Keyring) {
  if (value.length > 33_000) badCredential();
  const parts = value.split('.');
  if (parts.length !== 4 || parts.some(p => !/^[A-Za-z0-9_-]+$/.test(p))) badCredential();
  const [version, ...encrypted] = parts;
  const [nonce, tag, body] = encrypted.map(part => Buffer.from(part, 'base64url'));
  if (nonce.length !== 12 || tag.length !== 16 || !body.length ||
    encrypted.some((part, i) => [nonce, tag, body][i].toString('base64url') !== part)) badCredential();
  try {
    const decipher = createDecipheriv('aes-256-gcm', keyFor(keyring, version), nonce);
    decipher.setAAD(associate(version, context));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
  } catch {
    return badCredential();
  }
}
