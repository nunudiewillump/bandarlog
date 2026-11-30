import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

const path = '/g/' + 'a'.repeat(32) + '/integraciones/google-docs';

test('Google Docs consent shows the group, creates a code only after approval, and revokes access', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.route('**' + path, async (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: await readFile('server/integrations/integration-google-docs.html', 'utf8'),
    }),
  );
  await page.route('**' + path + '.js', async (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: await readFile('server/integrations/integration-google-docs.js', 'utf8'),
    }),
  );
  await page.route('**/api/me', (route) =>
    route.fulfill({ json: { group: { name: 'Grupo sintético' }, csrf: 'synthetic' } }),
  );
  const challenge = 'A'.repeat(43);
  let approvals = 0;
  await page.route('**/api/integration-settings/google-docs/authorize', (route) => {
    approvals++;
    expect(route.request().headers()['x-csrf-token']).toBe('synthetic');
    expect(route.request().postDataJSON()).toEqual({
      code_challenge: challenge,
      code_challenge_method: 'S256',
      allow_analysis: true,
    });
    return route.fulfill({ status: 201, json: { code: 'a'.repeat(64) } });
  });
  await page.route('**/api/integration-settings/google-docs/connection', (route) => {
    expect(route.request().method()).toBe('DELETE');
    expect(route.request().headers()['x-csrf-token']).toBe('synthetic');
    return route.fulfill({ status: 204 });
  });
  await page.goto(path + '#challenge=' + challenge);
  await expect(page.getByText('Grupo sintético')).toBeVisible();
  expect(approvals).toBe(0);
  await page.getByRole('button', { name: 'Autorizar análisis de actas' }).click();
  await expect(page.getByRole('textbox')).toHaveValue('a'.repeat(64));
  expect(approvals).toBe(1);
  await expect(page).toHaveURL(new RegExp(path + '$'));
  await page.reload();
  await page.getByRole('button', { name: 'Revocar acceso' }).click();
  await expect(page.getByRole('status')).toHaveText('Acceso revocado.');
});
