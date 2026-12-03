import { test, expect, request, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';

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

test('profile, private subscription, conditional refresh, and revoke work without provider cookies', async ({
  page,
  context,
}) => {
  const session = await login(page);
  const headers = { 'X-CSRF-Token': session.csrf };
  const task = await page.request.post('/api/tasks', {
    headers,
    data: {
      title: 'Prueba P5 · Material',
      description: 'Texto de prueba',
      due: '2026-03-29T21:59:59Z',
      commissionId: 'cocina',
      responsibleIds: ['carlos'],
    },
  });
  expect(task.ok()).toBeTruthy();
  const { id } = await task.json();
  const provider = await request.newContext();
  try {
    expect((await provider.get('http://127.0.0.1:3100/api/calendar/settings')).status()).toBe(401);
    expect((await page.request.post('/api/calendar/settings', { data: {} })).status()).toBe(403);
    await page.setViewportSize({ width: 390, height: 1440 });
    await page.goto('/?view=profile');
    const sessions = page.locator('details').filter({
      has: page.locator('summary').getByText('Sesiones abiertas', { exact: true }),
    });
    const sessionsTrigger = sessions.locator('summary');
    await expect(sessionsTrigger).toHaveCSS('display', 'grid');
    await expect(sessionsTrigger.locator('svg')).toHaveAttribute('aria-hidden', 'true');
    const indicator = () => sessionsTrigger.evaluate(el => getComputedStyle(el, '::after').backgroundSize);
    const closedIndicator = await indicator();
    await sessionsTrigger.focus();
    await page.keyboard.press('Enter');
    await expect(sessions).toHaveAttribute('open', '');
    expect(await indicator()).not.toBe(closedIndicator);
    await page.keyboard.press('Space');
    await expect(sessions).not.toHaveAttribute('open');
    expect(await indicator()).toBe(closedIndicator);

    const settings = page.locator('.calendar-settings');
    await settings.locator('summary').filter({ hasText: /^Calendarios$/ }).focus();
    await page.keyboard.press('Enter');
    const options = settings.getByText('Opciones de calendario', { exact: true });
    const sync = settings.getByRole('button', { name: 'Sincronizar', exact: true });
    await expect(sync).toBeDisabled();
    await options.click();
    await expect(settings.getByText('Sincronización desactivada', { exact: true })).toBeVisible();
    await expect(settings.getByLabel('Mis tareas asignadas')).toBeChecked();
    await expect(settings.locator('.calendar-mascot-desktop')).toBeHidden();
    await expect(settings.locator('.calendar-mascot-mobile')).toHaveCount(0);
    await expect(settings.getByLabel('Tareas de mis comisiones')).not.toBeChecked();
    await settings.scrollIntoViewIfNeeded();
    const captures = process.env.CALENDAR_CAPTURE_DIR;
    if (captures) {
      await mkdir(captures, { recursive: true });
      await settings.screenshot({
        path: captures + '/perfil-movil-inicial.png',
        animations: 'disabled',
      });
    }
    const probe = /\/api\/calendar\/feed\.ics\?key=/;
    await context.route(probe, (route) => route.fulfill({ contentType: 'text/plain', body: 'probe' }));
    await settings.getByRole('button', { name: 'Apple Calendar', exact: true }).click();
    const [opening] = await Promise.all([context.waitForEvent('page'), sync.click()]);
    await opening.waitForURL(probe);
    const openedUrl = opening.url();
    await opening.close();
    await context.unroute(probe);
    await expect(settings.locator('.calendar-mascot-mobile')).toBeVisible();
    await settings.getByRole('button', { name: 'Ver enlace', exact: true }).click();
    const input = settings.getByLabel('Enlace privado de suscripción');
    await expect(input).toHaveValue(
      /^http:\/\/127\.0\.0\.1:5174\/api\/calendar\/feed\.ics\?key=[0-9a-f]{64}$/,
    );
    const url = await input.inputValue();
    if (captures) {
      await settings.getByRole('button', { name: 'Ocultar enlace' }).click();
      await settings.screenshot({ path: captures + '/perfil-movil.png', animations: 'disabled' });
      await settings.getByRole('button', { name: 'Ver enlace', exact: true }).click();
    }

    expect(openedUrl).toBe(url);
    const appleLink = settings.getByRole('link', { name: 'Sincronizar', exact: true });
    await expect(appleLink).toHaveAttribute('href', url);
    await expect(appleLink).toHaveAttribute('target', '_blank');
    await expect(appleLink).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(settings.getByRole('button', { name: 'Copiar enlace', exact: true })).toBeVisible();

    await expect(
      settings.getByText('Pendiente de primera consulta', { exact: false }),
    ).toBeVisible();
    const empty = await provider.get(url);
    expect(empty.status()).toBe(200);
    expect(empty.headers()['cache-control']).toBe('private, no-store');
    expect(await empty.text()).not.toContain('SUMMARY:Prueba P5 · Material');

    await settings.getByLabel('Tareas de mis comisiones').check();
    await settings.getByRole('button', { name: 'Guardar preferencias' }).click();
    await expect(settings.getByRole('status')).toHaveText('Preferencias guardadas.');
    await expect(input).toHaveValue(url);
    const feed = await provider.get(url);
    expect(feed.status()).toBe(200);
    expect(feed.headers()['content-type']).toContain('text/calendar');
    expect(feed.headers()['content-disposition']).toBe('inline; filename="bandarlog.ics"');
    const ics = (await feed.text()).replaceAll('\r\n ', '');
    expect(ics).toContain('SUMMARY:Prueba P5 · Material');
    expect(ics).toContain('DTSTART;VALUE=DATE:20260329\r\nDTEND;VALUE=DATE:20260330');
    const etag = feed.headers().etag;
    const scopedUrl = url.replace('/api/', '/g/' + session.group.privateId + '/api/');
    const scoped = await provider.get(scopedUrl);
    expect(scoped.status()).toBe(200);
    expect(scoped.headers().etag).toBe(etag);
    expect(scoped.headers()['cache-control']).toBe('private, no-store');
    expect((await provider.get(scopedUrl.replace(session.group.privateId, 'f'.repeat(32)))).status()).toBe(404);
    expect((await provider.get(url, { headers: { 'If-None-Match': 'W/' + etag } })).status()).toBe(
      304,
    );
    const head = await provider.head(url);
    expect(head.headers().etag).toBe(etag);
    expect(await head.text()).toBe('');
    expect((await provider.get(url.replace(/key=.*/, 'key=' + 'f'.repeat(64)))).status()).toBe(404);

    const deepLink = [...ics.matchAll(/^URL:(.*)$/gm)]
      .map((match) => match[1])
      .find((value) => new URL(value).searchParams.get('task') === id);
    expect(deepLink).toBeTruthy();
    const taskPage = await context.newPage();
    await taskPage.goto(deepLink!);
    await expect(taskPage.getByRole('dialog')).toContainText('Prueba P5 · Material');
    await taskPage.close();

    await page.reload();
    await settings.getByText('Calendarios', { exact: true }).click();
    await options.click();
    await expect(settings.getByText('Enlace consultado', { exact: false })).toBeVisible();
    expect(
      (await page.request.get('/api/calendar/settings').then((r) => r.json())).subscriptionUrl,
    ).toBeUndefined();
    await settings.getByText('Gestionar enlace', { exact: true }).click();
    await settings.getByRole('button', { name: 'Regenerar enlace privado' }).click();
    await settings.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await settings.getByRole('button', { name: 'Ver enlace', exact: true }).click();
    await expect(input).not.toHaveValue(url);
    const newUrl = await input.inputValue();
    expect((await provider.get(url, { headers: { 'If-None-Match': '*' } })).status()).toBe(404);
    expect((await provider.get(scopedUrl)).status()).toBe(404);
    expect((await provider.get(newUrl)).status()).toBe(200);

    await page.setViewportSize({ width: 1440, height: 1150 });
    await expect(settings.locator('.calendar-mascot-desktop')).toBeVisible();
    await expect(settings.locator('.calendar-mascot-mobile')).toBeHidden();
    if (captures) {
      await settings.getByText('Calendarios', { exact: true }).click();
      await settings.getByText('Calendarios', { exact: true }).click();
      await expect(settings.getByText('Enlace consultado', { exact: false })).toBeVisible();
      await settings.getByRole('button', { name: 'Google Calendar', exact: true }).click();
      await settings.screenshot({
        path: captures + '/perfil-escritorio.png',
        mask: [input],
        maskColor: '#dfe5da',
        animations: 'disabled',
        style: '.bottom-nav { visibility: hidden !important; }',
      });
    }
    await settings.getByRole('button', { name: 'Desactivar sincronización' }).click();
    await settings.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(settings.getByRole('status')).toHaveText('Sincronización desactivada.');
    expect((await provider.get(newUrl, { headers: { 'If-None-Match': '*' } })).status()).toBe(404);
  } finally {
    await provider.dispose();
    await page.request.delete('/api/tasks/' + id, { headers });
  }
});

test('installed iOS PWA navigates in scope without opening a sheet', async ({ page, context }) => {
  const session = await login(page);
  const scope = '/g/' + session.group.privateId;
  const settingsPath = scope + '/api/calendar/settings';
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'standalone', { value: true });
    window.open = () => { throw Error('Installed calendar flow must not open a popup'); };
  });
  const probe = new RegExp(scope + '/api/calendar/feed\\.ics\\?key=[0-9a-f]{64}$');
  await context.route(probe, (route) =>
    route.fulfill({ contentType: 'text/plain', body: 'probe' }),
  );
  try {
    await page.goto(scope + '/?view=profile');
    const settings = page.locator('.calendar-settings');
    await settings.locator('summary').filter({ hasText: /^Calendarios$/ }).click();
    await settings.getByRole('button', { name: 'Apple Calendar', exact: true }).click();
    const button = settings.getByRole('button', { name: 'Sincronizar', exact: true });
    await expect(button).toBeEnabled();
    await Promise.all([page.waitForURL(probe), button.click()]);
    expect(context.pages()).toHaveLength(1);
    await expect(page.locator('body')).toHaveText('probe');
  } finally {
    const current = await page.request.get(settingsPath).then((r) => r.json());
    if (current.enabled) {
      expect((await page.request.post(settingsPath, {
        headers: { 'X-CSRF-Token': session.csrf },
        data: { action: 'disable', version: current.version },
      })).ok()).toBeTruthy();
    }
  }
});
