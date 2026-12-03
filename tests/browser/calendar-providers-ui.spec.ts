import { expect, test, type Page } from '@playwright/test';

async function login(page: Page) {
  const email = 'laura@example.test';
  const start = await page.request.post('/api/auth/request', { data: { email } });
  expect(start.ok()).toBeTruthy();
  const mail = await page.request.get('/api/dev/mail').then((r) => r.json());
  const message = mail
    .filter((m: { email: string; body: string }) => m.email === email && m.body.includes('token='))
    .at(-1);
  const token = message.body.match(/token=([a-f0-9]+)/)[1];
  expect((await page.request.post('/api/auth/verify', { data: { token } })).ok()).toBeTruthy();
  return page.request.get('/api/me').then((r) => r.json());
}

const providerPath = '**/api/calendar/providers';

test('Google opens consent in the same mobile page without creating an ICS link', async ({ page }) => {
  await login(page);
  await page.setViewportSize({ width: 390, height: 900 });
  const google = 'https://accounts.google.com/o/oauth2/v2/auth?state=synthetic';
  await page.route(providerPath, route => route.fulfill({
    json: { providers: [{ provider: 'google', status: 'disconnected' }] },
  }));
  let manualWrites = 0;
  await page.route('**/api/calendar/settings', route => {
    if (route.request().method() !== 'GET') manualWrites++;
    return route.continue();
  });
  await page.route(providerPath + '/google/connect', route => {
    expect(route.request().method()).toBe('POST');
    return route.fulfill({ json: { url: google } });
  });
  await page.route(google, route => route.fulfill({ body: 'Synthetic consent' }));
  await page.goto('/?view=profile');
  const settings = page.locator('.calendar-settings');
  await settings.getByText('Calendarios', { exact: true }).click();
  await settings.getByRole('button', { name: 'Google Calendar', exact: true }).click();
  await expect(settings.getByRole('button', { name: 'Generar enlace', exact: true })).toBeHidden();
  await expect(settings.getByRole('button', { name: 'Copiar enlace', exact: true })).toBeHidden();
  await settings.getByRole('button', { name: 'Sincronizar', exact: true }).click();
  await expect(page).toHaveURL(google);
  await expect(page.getByText('Synthetic consent')).toBeVisible();
  expect(manualWrites).toBe(0);
});

test('return from Outlook uses real status, supports detach, and keeps Apple and manual Google', async ({ page }) => {
  await login(page);
  let status = 'pending';
  await page.route(providerPath, route => route.fulfill({
    json: { providers: [{ provider: 'outlook', status }] },
  }));
  await page.route(providerPath + '/outlook', route => {
    expect(route.request().method()).toBe('DELETE');
    status = 'disconnected';
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto('/?view=profile&calendarProvider=outlook&calendarStatus=connected');
  const settings = page.locator('.calendar-settings');
  await expect(settings.getByText('Conexión pendiente.', { exact: true })).toBeVisible();
  await expect(settings.getByText('Calendario conectado.', { exact: true })).toBeHidden();
  await expect(page).toHaveURL(/\?view=profile$/);
  status = 'connected';
  await settings.getByRole('button', { name: 'Comprobar conexión', exact: true }).click();
  await expect(settings.getByText('Calendario conectado.', { exact: true })).toBeVisible();
  await settings.getByRole('button', { name: 'Desconectar calendario', exact: true }).click();
  await settings.getByRole('button', { name: 'Confirmar desconexión', exact: true }).click();
  await expect(settings.getByRole('button', { name: 'Sincronizar', exact: true })).toBeVisible();
  await settings.getByRole('button', { name: 'Google Calendar', exact: true }).click();
  await expect(settings.getByRole('button', { name: 'Generar enlace', exact: true })).toBeVisible();
  await settings.getByRole('button', { name: 'Apple Calendar', exact: true }).click();
  await settings.getByText('Opciones de calendario', { exact: true }).click();
  await expect(settings.getByLabel('Mis tareas asignadas')).toBeVisible();
});

test('a provider response may not redirect to an unrelated origin', async ({ page }) => {
  await login(page);
  await page.route(providerPath, route => route.fulfill({
    json: { providers: [{ provider: 'outlook', status: 'disconnected' }] },
  }));
  await page.route(providerPath + '/outlook/connect', route => route.fulfill({
    json: { url: 'https://unrelated.invalid/common/oauth2/v2.0/authorize' },
  }));
  await page.goto('/?view=profile');
  const settings = page.locator('.calendar-settings');
  await settings.getByText('Calendarios', { exact: true }).click();
  await settings.getByRole('button', { name: 'Outlook', exact: true }).click();
  await settings.getByRole('button', { name: 'Sincronizar', exact: true }).click();
  await expect(settings.getByRole('alert')).toHaveText('No se pudo iniciar la conexión. Inténtalo de nuevo.');
  await expect(page).toHaveURL(/\?view=profile$/);
});
