import { expect, test, type Page } from '@playwright/test';
import { publicInfo } from '../../shared/public-info';

async function loginCode(page: Page, email: string) {
  await page.getByLabel('Tu correo', { exact: true }).fill(email);
  await page.getByRole('button', { name: 'Enviar código' }).click();
  const codeField = page.getByLabel('Código de seis cifras');
  await expect(codeField).toBeFocused();
  let code: string | undefined;
  await expect.poll(async () => {
    const messages = await page.request.get('/api/dev/platform-mail').then(r => r.json());
    code = messages.findLast((message: { email: string; body: string }) =>
      message.email === email && message.body.includes('Tu código de acceso es:'))
      ?.body.match(/acceso es: (\d{6})/)?.[1];
    return code;
  }).toBeTruthy();
  await codeField.fill(code!);
  await codeField.press('Enter');
}

test('public sign-in finds a single group without asking for its ID', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 780 });
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Principal' })
    .getByRole('link', { name: 'Iniciar sesión' }).click();
  await expect(page.getByRole('heading', { name: 'Iniciar sesión' })).toBeVisible();
  await expect(page.getByLabel('ID de grupo')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await loginCode(page, 'ana@example.test');
  await expect(page).toHaveURL(/\/g\/[a-f0-9]{32}\/$/);
  const path = new URL(page.url()).pathname;
  const session = await page.request.get(path + 'api/me').then(r => r.json());
  expect(session.user.email).toBe('ana@example.test');
});

test('a verified email chooses between groups without granting access to the other group', async ({ page, browser }) => {
  const email = 'global-picker@example.test';
  const activation = await browser.newContext();
  for (const group of ['Grupo Alcor', 'Grupo Brezo']) {
    const registration = await activation.request.post('http://127.0.0.1:5174/crear-grupo', {
      headers: { Origin: 'http://127.0.0.1:5174' },
      form: { groupName: group, name: 'Persona de prueba', email,
        colorPrimary: '#276cae', colorSecondary: '#f7c948', terms: 'accepted' },
    });
    expect(registration.status()).toBe(202);
    const setup = await activation.newPage();
    const mails = () => setup.request.get('http://127.0.0.1:5174/api/dev/platform-mail').then(r => r.json());
    const request = (await mails()).findLast((m: any) =>
      m.email === publicInfo.registrations && m.body.includes(group));
    await setup.goto(request.body.match(/^https?:\/\/\S+$/m)[0]);
    await setup.getByRole('button', { name: 'Aprobar solicitud', exact: true }).click();
    const approved = (await mails()).findLast((m: any) => m.email === email && m.subject.includes('aprobado'));
    await setup.goto(approved.body.match(/^https?:\/\/\S+$/m)[0]);
    await setup.getByRole('button', { name: 'Confirmar y crear mi grupo' }).click();
    await expect(setup).toHaveURL(/\/g\/[a-f0-9]{32}\//);
    await setup.close();
  }
  await activation.close();

  expect((await page.request.get('/api/entry/groups')).status()).toBe(401);
  await page.goto('/entrar');
  await loginCode(page, email);
  await expect(page).toHaveURL(/\/tus-grupos$/);
  await expect(page.getByRole('heading', { name: 'Tus grupos' })).toBeVisible();
  const candidates = await page.request.get('/api/entry/groups').then(r => r.json());
  expect(candidates.groups.map((group: { name: string }) => group.name)).toEqual(['Grupo Alcor', 'Grupo Brezo']);
  const denied = await page.request.post('/api/entry/choose', { data: { group: '0'.repeat(32) } });
  expect(denied.status()).toBe(403);
  const choice = page.getByRole('button', { name: 'Grupo Brezo Entrar' });
  await choice.focus();
  await choice.press('Enter');
  const [other, selected] = candidates.groups;
  await expect(page).toHaveURL(new RegExp('/g/' + selected.id + '/$'));
  expect((await page.request.get('/g/' + selected.id + '/api/me')).ok()).toBeTruthy();
  expect((await page.request.get('/g/' + other.id + '/api/me')).status()).toBe(401);
  expect((await page.request.get('/api/entry/groups')).status()).toBe(401);
});
