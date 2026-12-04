import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openCalendarCredential, sealCalendarCredential } from '../server/calendar-credentials.js';

const context = { groupId: 'group', userId: 'user', provider: 'google', binding: 'connection-1', purpose: 'refresh-token' } as const;
const keys = new Map([['v1', Buffer.alloc(32, 1)], ['v2', Buffer.alloc(32, 2)]]);
const ring = { activeVersion: 'v1', keys };

test('calendar credentials use unique nonces and remain readable after key rotation', () => {
  const token = 'sample-private-refresh-token';
  const original = sealCalendarCredential(token, context, ring);
  assert.notEqual(original, sealCalendarCredential(token, context, ring));
  assert.ok(!original.includes(token));
  const rotated = { activeVersion: 'v2', keys };
  assert.equal(openCalendarCredential(original, context, rotated), token);
  assert.match(sealCalendarCredential(token, context, rotated), /^v2\./);
});

test('rejects tampered values, unknown keys and credentials copied to another context', () => {
  const original = sealCalendarCredential('fake-refresh', context, ring);
  for (const bad of [
    { ...context, groupId: 'other' },
    { ...context, userId: 'other' },
    { ...context, provider: 'outlook' },
    { ...context, binding: 'connection-2' },
    { ...context, purpose: 'state-verifier' },
  ] as const) {
    assert.throws(() => openCalendarCredential(original, bad, ring), /Invalid calendar credential/);
  }
  const parts = original.split('.');
  parts[3] = (parts[3][0] === 'A' ? 'B' : 'A') + parts[3].slice(1);
  assert.throws(() => openCalendarCredential(parts.join('.'), context, ring), /Invalid calendar credential/);
  assert.throws(() => openCalendarCredential(original, context, { activeVersion: 'v2', keys: new Map() }), /Invalid calendar credential/);
});
