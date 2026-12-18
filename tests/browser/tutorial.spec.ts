import { groupHome, apiPath } from '../fixtures/group-route';
import { test, expect, type Page, type BrowserContext } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { mobileFixture } from '../fixtures/mobile';
import { emptyTutorial, type TutorialProgress } from '../../shared/tutorial';
import { advanceTutorial, summarizeTutorial } from '../../server/tutorial';
const sessions = new Map<string, Awaited<ReturnType<BrowserContext['cookies']>>>();
async function login(page: Page, email = 'ana@example.test') {
  if (sessions.has(email)) {
    await page.context().addCookies(sessions.get(email)!);
    return;
  }
  await page.request.post('/api/auth/request', { data: { email } });
  const mail = (await page.request.get('/api/dev/mail').then((r) => r.json()))
    .filter((m: any) => m.email === email && m.body.includes('token='))
    .at(-1);
  const response = await page.request.post('/api/auth/verify', {
    data: { token: mail.body.match(/token=([a-f0-9]+)/)[1] },
  });
  expect(response.ok()).toBeTruthy();
  sessions.set(email, await page.context().cookies());
}
async function fixture(page: Page, { role = 'member', onboarded = true } = {}) {
  const state = mobileFixture();
  state.user.role = role;
  state.user.onboardingCompletedAt = onboarded ? '2026-10-28T00:00:00Z' : null;
  const group = { id: 'tutorial-fixture', privateId: '', name: 'Grupo de prueba',
    colorPrimary: '#124d38', colorSecondary: '#c8b58a', plan: 'free' };
  let progress = emptyTutorial();
  const calls: { path: string; body: any }[] = [];
  await page.route('**/api/**', async (route) => {
    const request = route.request(),
      path = apiPath(request.url());
    if (request.method() === 'POST') calls.push({ path, body: request.postDataJSON() });
    if (path === '/api/health') return route.fulfill({ json: { ok: true } });
    if (path === '/api/me')
      return route.fulfill({
        json: { user: state.user, csrf: 'tutorial-fixture', development: false },
      });
    if (path === '/api/data') return route.fulfill({ json: { ...state.summary(), group } });
    if (path === '/api/welcome-presentation') return route.fulfill({ json: {
      adoption: { founder: false, management: role !== 'member', legacyGuideDone: false,
        events: { mission_eligible: '2026-11-01T00:00:00Z' } },
    } });
    if (path === '/api/tutorial' && request.method() === 'GET')
      return route.fulfill({ json: progress });
    if (path === '/api/tutorial') {
      const command = request.postDataJSON();
      const result = advanceTutorial(progress, command);
      progress = result.progress;
      return route.fulfill({ json: result });
    }
    if (path === '/api/tutorial/stats')
      return route.fulfill({ json: summarizeTutorial([progress]) });
    if (path === '/api/onboarding') {
      state.user.name = request.postDataJSON().name;
      state.user.onboardingCompletedAt = new Date().toISOString();
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ status: 404, json: { error: 'No disponible en esta prueba' } });
  });
  return {
    state,
    calls,
    progress: () => progress,
    setProgress: (next: TutorialProgress) => {
      progress = next;
    },
  };
}
const practicePrimary = (page: Page) =>
  page.getByRole('button', { name: /^(Empezar tarea:|Finalizar tarea:)/ });
async function completePractice(page: Page) {
  const unblock = page.getByRole('button', { name: 'Volver a pendiente', exact: true });
  if (await unblock.count()) await unblock.click();
  const start = page.getByRole('button', {
    name: 'Empezar tarea: Preparar la mochila de la patrulla',
    exact: true,
  });
  if (await start.count()) {
    await expect(start).toBeEnabled();
    await start.press('Enter');
  }
  const finish = page.getByRole('button', {
    name: 'Finalizar tarea: Preparar la mochila de la patrulla',
    exact: true,
  });
  await expect(finish).toBeEnabled();
  await finish.click();
}
async function replay(page: Page) {
  await page.getByRole('button', { name: 'Mi perfil', exact: true }).click();
  await page.locator('.profile-help > summary').click();
  await page.getByRole('button', { name: 'Repetir tutorial', exact: true }).click();
  await expect(practicePrimary(page)).toBeEnabled();
}

test('existing user discovers the real persisted tutorial at 320px, with no real task mutations or stored update text', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 950 });
  await login(page);
  const mutations: { path: string; body: any }[] = [];
  page.on('request', (r) => {
    if (!['GET', 'HEAD'].includes(r.method()) && apiPath(r.url()).startsWith('/api/'))
      mutations.push({ path: apiPath(r.url()), body: r.postDataJSON() });
  });
  const session = await page.request.get('/api/me').then((r) => r.json());
  await page.request.post('/api/tutorial', {
    headers: { 'X-CSRF-Token': session.csrf }, data: { action: 'shown' },
  });
  const before = await page.request.get('/api/data').then((r) => r.json());
  await page.goto(groupHome);
  const invitation = page.getByRole('region', { name: 'Tu primera misión', exact: true });
  await expect(invitation).toBeVisible();
  await invitation.scrollIntoViewIfNeeded();
  await expect(invitation.getByRole('button', { name: 'Empezar', exact: true })).toBeEnabled();
  await mkdir('artifacts/tutorial', { recursive: true });
  await page.screenshot({ path: 'artifacts/tutorial/invitation-320.png' });
  await invitation.getByRole('button', { name: 'Empezar', exact: true }).click();
  const mission = page.getByRole('region', { name: 'Tu primera misión', exact: true });
  await expect(
    page.getByRole('heading', { name: 'Preparar la mochila de la patrulla', exact: true }),
  ).toBeVisible();
  await expect(practicePrimary(page)).toBeEnabled();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: 'artifacts/tutorial/mission-top-320.png' });
  await page
    .getByRole('checkbox', { name: 'Completar paso: Comprobar la cantimplora', exact: true })
    .check();
  await expect(practicePrimary(page)).toBeEnabled();
  await page.reload();
  await expect(
    page.getByRole('checkbox', { name: 'Completar paso: Comprobar la cantimplora', exact: true }),
  ).toBeChecked();
  await expect(practicePrimary(page)).toBeEnabled();
  const privateText = 'PRIVATE-PRACTICE-DO-NOT-STORE';
  await page.getByLabel('Publicar una actualización', { exact: true }).fill(privateText);
  await mission.getByRole('button', { name: 'Publicar actualización', exact: true }).click();
  await expect(mission.locator('.activity-list')).toContainText(privateText);
  await page
    .getByRole('button', { name: 'Empezar tarea: Preparar la mochila de la patrulla', exact: true })
    .press('Enter');
  await expect(mission.locator('.badge')).toHaveText('En curso');
  await completePractice(page);
  await expect(page.locator('.tutorial-celebration')).toContainText('¡Ya estás listo!');
  await expect(page.locator('.task-celebration')).toHaveCount(0);
  const celebration = await page.locator('.tutorial-celebration').boundingBox(),
    nav = await page.locator('.bottom-nav').boundingBox();
  expect(celebration!.y + celebration!.height).toBeLessThan(nav!.y);
  await page.getByRole('button', { name: 'Cerrar celebración', exact: true }).click();
  await page.getByRole('button', { name: 'Deshacer', exact: true }).click();
  await expect(mission.locator('.badge')).toHaveText('En curso');
  await completePractice(page);
  await expect(mission.locator('.badge')).toHaveText('Terminada');
  await expect(page.locator('.tutorial-celebration')).toHaveCount(0);
  await page.getByRole('button', { name: 'Volver a Inicio', exact: true }).click();
  await expect(page.locator('.tutorial-invite')).toHaveCount(0);
  await replay(page);
  await completePractice(page);
  await expect(mission.locator('.badge')).toHaveText('Terminada');
  await expect(page.locator('.tutorial-celebration')).toHaveCount(0);
  expect(mutations.every((r) => r.path === '/api/tutorial')).toBe(true);
  expect(JSON.stringify(mutations)).not.toContain(privateText);
  const persisted = await page.request.get('/api/tutorial').then((r) => r.json());
  expect(JSON.stringify(persisted)).not.toContain(privateText);
  expect(persisted.events.tutorial_completed).toBeTruthy();
  expect(persisted.events.tutorial_undo_used).toBeTruthy();
  expect(await page.request.get('/api/data').then((r) => r.json())).toEqual(before);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await mkdir('artifacts/tutorial', { recursive: true });
  await page.screenshot({ path: 'artifacts/tutorial/mission-320.png' });
});

test('practice checkbox responds immediately, rolls back failed saves and confirms successful saves', async ({
  page,
}) => {
  const mock = await fixture(page);
  await page.goto(groupHome);
  await page
    .locator('.tutorial-invite')
    .getByRole('button', { name: 'Empezar', exact: true })
    .click();
  await expect(practicePrimary(page)).toBeEnabled();
  const step = page.getByRole('checkbox', {
    name: 'Completar paso: Comprobar la cantimplora',
    exact: true,
  });
  let release: (() => void) | undefined;
  let fail = true;
  await page.route('**/api/tutorial', async (route) => {
    if (route.request().method() !== 'POST' || route.request().postDataJSON().action !== 'check')
      return route.fallback();
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    if (fail) return route.fulfill({ status: 503, json: { error: 'Guardado no disponible' } });
    return route.fallback();
  });
  await step.check();
  await expect(step).toBeChecked();
  await expect(step).toBeDisabled();
  expect(mock.progress().steps[0]).toBe(false);
  await expect.poll(() => typeof release).toBe('function');
  release!();
  await expect(step).not.toBeChecked();
  await expect(step).toBeEnabled();
  await expect(page.getByRole('alert').first()).toContainText('Guardado no disponible');
  fail = false;
  release = undefined;
  await step.check();
  await expect(step).toBeChecked();
  await expect(step).toBeDisabled();
  expect(mock.progress().steps[0]).toBe(false);
  await expect.poll(() => typeof release).toBe('function');
  release!();
  await expect(step).toBeEnabled();
  await expect(step).toBeChecked();
  expect(mock.progress().steps[0]).toBe(true);
  expect(mock.calls.filter((call) => call.body.action === 'check')).toHaveLength(1);
  expect(mock.calls.every((call) => call.path === '/api/tutorial')).toBe(true);
});

test('onboarding precedes discovery, omission persists and replay is in Profile Help', async ({
  page,
}) => {
  const mock = await fixture(page, { onboarded: false });
  await page.setViewportSize({ width: 390, height: 950 });
  await page.goto(groupHome);
  await expect(
    page.getByRole('heading', { name: '¿Cómo te llamamos?', exact: true }),
  ).toBeVisible();
  expect(mock.calls.filter((r) => r.path === '/api/tutorial')).toHaveLength(0);
  await page.getByLabel('Nombre', { exact: true }).fill('Scouter de prueba');
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await expect(page.locator('.tutorial-invite')).toBeVisible();
  await expect(page.locator('.tutorial-mission')).toHaveCount(0);
  await expect(
    page.locator('.tutorial-invite').getByRole('button', { name: 'Omitir', exact: true }),
  ).toBeEnabled();
  await page
    .locator('.tutorial-invite')
    .getByRole('button', { name: 'Omitir', exact: true })
    .click();
  await expect(page.locator('.tutorial-invite')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.mobile-focus')).toBeVisible();
  await expect(page.locator('.tutorial-invite')).toHaveCount(0);
  await replay(page);
  await expect(page.locator('.tutorial-mission')).toBeVisible();
  expect(mock.progress().events.tutorial_started).toBeTruthy();
  expect(mock.progress().events.tutorial_reopened).toBeTruthy();
  expect(mock.calls.some((r) => r.path.startsWith('/api/tasks'))).toBe(false);
});

test('first shown is gated by visibility and is not duplicated by reloads', async ({ page }) => {
  const mock = await fixture(page);
  await page.addInitScript(() => {
    const Native = window.IntersectionObserver;
    window.IntersectionObserver = class extends Native {
      callback: IntersectionObserverCallback;
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        super(callback, options);
        this.callback = callback;
      }
      observe(target: Element) {
        if (target.classList.contains('tutorial-invite'))
          (window as any).revealTutorial = () =>
            this.callback(
              [{ isIntersecting: true, intersectionRatio: 1, target } as IntersectionObserverEntry],
              this,
            );
        else super.observe(target);
      }
    };
  });
  await page.goto(groupHome);
  await expect(page.locator('.tutorial-invite')).toBeVisible();
  expect(mock.calls.filter((r) => r.body.action === 'shown')).toHaveLength(0);
  await page.evaluate(() => (window as any).revealTutorial());
  await expect.poll(() => mock.calls.filter((r) => r.body.action === 'shown').length).toBe(1);
  await page.reload();
  await expect(page.locator('.tutorial-invite')).toBeVisible();
  expect(mock.calls.filter((r) => r.body.action === 'shown')).toHaveLength(1);
});

for (const reduced of [false, true])
  test(`completion without checklist or update celebrates once and permits immediate exit (reduced=${reduced})`, async ({
    page,
  }) => {
    const mock = await fixture(page);
    await page.setViewportSize({ width: reduced ? 390 : 1440, height: 950 });
    await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
    await page.goto('/?view=tutorial');
    await expect(practicePrimary(page)).toBeEnabled();
    await completePractice(page);
    const celebration = page.locator('.tutorial-celebration');
    await expect(celebration).toBeVisible();
    await expect(celebration).toContainText('Tu primera misión está completada');
    await expect(celebration.locator('.tutorial-note')).toHaveCount(3);
    await expect(celebration.locator('.tutorial-note').first()).toHaveCSS(
      'animation-name',
      reduced ? 'none' : 'tutorial-notes',
    );
    await expect(celebration.locator('.neckerchief-mascot')).toHaveCSS(
      'animation-name',
      reduced ? 'none' : 'tutorial-trumpet',
    );
    expect(
      await celebration
        .locator('img')
        .evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0),
    ).toBe(true);
    expect(mock.progress().events.tutorial_checklist_used).toBeUndefined();
    expect(mock.progress().events.tutorial_update_published).toBeUndefined();
    await mkdir('artifacts/tutorial', { recursive: true });
    await page.screenshot({
      path: `artifacts/tutorial/celebration-${reduced ? 'reduced-mobile' : 'desktop'}.png`,
    });
    await celebration.getByRole('button', { name: 'Continuar', exact: true }).click();
    await expect(page.locator('.tutorial-celebration')).toHaveCount(0);
    await expect(page.locator('.tutorial-invite')).toHaveCount(0);
  });

for (const role of ['member', 'coordination', 'admin'])
  test(`tutorial statistics are discoverable only for admin (role=${role})`, async ({ page }) => {
    await fixture(page, { role });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto('/?view=profile');
    await page.locator('.profile-help > summary').click();
    await expect(page.getByRole('button', { name: 'Repetir tutorial', exact: true })).toBeVisible();
    const summary = page.locator('.tutorial-stats > summary');
    await expect(summary).toHaveCount(role === 'admin' ? 1 : 0);
    if (role === 'admin') {
      await summary.click();
      await expect(page.locator('.tutorial-stats')).toContainText('Usuarios a los que se mostró');
      await expect(page.locator('.tutorial-stats')).toContainText('Nunca iniciado ni omitido');
      await mkdir('artifacts/tutorial', { recursive: true });
      await page.screenshot({ path: 'artifacts/tutorial/admin-stats-1440.png' });
    }
  });

test('a tutorial deep link cannot open or act on a real task supplied in URL parameters', async ({
  page,
}) => {
  const mock = await fixture(page);
  const real = mock.state.data.tasks[0];
  await page.goto(`/?view=tutorial&task=${real.id}&action=done`);
  await expect(practicePrimary(page)).toBeEnabled();
  await expect(page.getByRole('dialog', { name: 'Detalle de tarea', exact: true })).toHaveCount(0);
  await completePractice(page);
  await expect(page.locator('.tutorial-celebration')).toBeVisible();
  expect(mock.calls.every((call) => call.path === '/api/tutorial')).toBe(true);
  expect(real.status).not.toBe('done');
});
