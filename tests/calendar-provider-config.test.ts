import assert from 'node:assert/strict';
import test from 'node:test';
import { calendarProviderDeploymentEnabled, calendarProviderRuntimeConfig } from '../server/calendar-provider-config.js';

const key = Buffer.alloc(32, 7).toString('base64url');
const env = {
  CALENDAR_PROVIDER_SYNC_DEPLOY_READY: 'true',
  CALENDAR_GOOGLE_ENABLED: 'true',
  CALENDAR_GOOGLE_CLIENT_ID: 'calendar-only-id',
  CALENDAR_GOOGLE_CLIENT_SECRET: 'calendar-test-secret',
  CALENDAR_PROVIDER_ACTIVE_KEY: 'v1',
  CALENDAR_PROVIDER_KEYRING: JSON.stringify({ v1: key }),
};

test('provider features are off by default and Apple settings do not turn them on', () => {
  assert.equal(calendarProviderDeploymentEnabled({ CALENDAR_SYNC_ENABLED: 'true' }), false);
  assert.equal(calendarProviderRuntimeConfig({ ...env, CALENDAR_PROVIDER_SYNC_DEPLOY_READY: undefined }), null);
});
test('enabling an individual provider requires its own app credentials and versioned key', () => {
  const config = calendarProviderRuntimeConfig(env);
  assert.deepEqual(Object.keys(config?.clients || {}), ['google']);
  assert.deepEqual(config?.keyring.keys.get('v1'), Buffer.alloc(32, 7));
  assert.throws(() => calendarProviderRuntimeConfig({ ...env, CALENDAR_PROVIDER_ACTIVE_KEY: 'v2' }));
  assert.throws(() => calendarProviderRuntimeConfig({ ...env, CALENDAR_PROVIDER_KEYRING: '{"v1":"bad"}' }));
  assert.throws(() => calendarProviderRuntimeConfig({ ...env, CALENDAR_GOOGLE_CLIENT_ID: undefined, GOOGLE_CLIENT_ID: 'login-only' }));
});
