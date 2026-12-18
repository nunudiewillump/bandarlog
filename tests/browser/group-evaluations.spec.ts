import { groupHome, apiPath } from '../fixtures/group-route';
import { expect, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { mobileFixture } from '../fixtures/mobile';

test('participant opens an evaluation from Inicio, resumes a draft and sends it once', async ({
  page,
}) => {
  const fixture = mobileFixture(1);
  fixture.user.onboardingCompletedAt = '2026-01-01T00:00:00Z';
  fixture.data.group = {
    id: 'mascot-group',
    privateId: 'mascot-group',
    name: 'Pañoleta de prueba',
    colorPrimary: '#276cae',
    colorSecondary: '#f7c948',
    plan: 'free',
  };
  const dueAt = '2027-01-01T12:00:00.000Z';
  const record = {
    id: 'evaluation-id',
    title: 'Balance del campamento',
    open: true,
    dueAt,
    submittedAt: null as string | null,
  };
  const structure = {
    title: 'Balance',
    description: '',
    sections: [
      {
        id: 'a',
        title: 'Equipo',
        description: '',
        questions: [
          { id: 'a1', label: '¿Repetimos?', description: '', required: true, type: 'yesNo' },
        ],
      },
      {
        id: 'b',
        title: 'Cierre',
        description: '',
        questions: [
          { id: 'b1', label: 'Puntuación', description: '', required: true, type: 'nps' },
          { id: 'b2', label: 'Ideas', description: '', required: false, type: 'tags' },
          {
            id: 'b3',
            label: 'Material',
            description: '',
            required: false,
            type: 'multipleChoice',
            options: ['Tiendas', 'Cuerdas'],
          },
          { id: 'b4', label: 'Comentario', description: '', required: false, type: 'longText' },
          {
            id: 'b5',
            label: 'Estimación',
            description: '',
            required: false,
            type: 'numberScale',
            min: 0,
            max: 30,
          },
        ],
      },
    ],
  };
  let revision = 0;
  let answers: Record<string, unknown> = {};
  let listRequests = 0;
  let sends = 0;
  let remaining = true;
  let noAssignments = false;
  await page.route('**/api/**', (route) => {
    const path = apiPath(route.request().url());
    if (path === '/api/me')
      return route.fulfill({
        json: { user: fixture.user, csrf: 'fixture', groupEvaluationsEnabled: true },
      });
    if (path === '/api/health') return route.fulfill({ json: { ok: true } });
    if (path === '/api/data') return route.fulfill({ json: fixture.summary() });
    if (path === '/api/tutorial')
      return route.fulfill({ json: { events: { tutorial_skipped: '2026-01-01T00:00:00Z' } } });
    if (path === '/api/group-evaluations/pending')
      return route.fulfill({
        json: { id: !record.submittedAt ? record.id : remaining ? 'next-evaluation' : null },
      });
    if (path.endsWith('/next-evaluation'))
      return route.fulfill({
        json: {
          ...record,
          title: 'Balance siguiente',
          open: true,
          submittedAt: null,
          structure,
          revision: 0,
          answers: {},
        },
      });
    if (path === '/api/group-evaluations') {
      listRequests++;
      return route.fulfill({ json: { items: noAssignments ? [] : [record], next: null } });
    }
    if (path.endsWith('/response')) {
      const command = route.request().postDataJSON();
      expect(command.revision).toBe(revision++);
      answers = command.answers;
      if (command.action === 'submission') {
        sends++;
        record.submittedAt ??= '2026-11-25T17:00:00.000Z';
      }
      return route.fulfill({ json: { revision, submittedAt: record.submittedAt } });
    }
    if (path.endsWith('/evaluation-id'))
      return route.fulfill({ json: { ...record, structure, revision, answers } });
    return route.fulfill({ json: {} });
  });
  await page.setViewportSize({ width: 390, height: 850 });
  await page.goto(groupHome);
  const entry = page.getByRole('button', { name: 'Mis evaluaciones' });
  await expect(entry).toBeVisible();
  await expect(
    page.locator('.mobile-evaluation-footer').getByRole('button', { name: 'Mis evaluaciones' }),
  ).toBeVisible();
  expect(
    await entry.evaluate((button) =>
      Boolean(
        button
          .closest('.mobile-evaluation-footer')
          ?.previousElementSibling?.matches('.mobile-focus'),
      ),
    ),
  ).toBe(true);
  expect(listRequests).toBe(0);
  const pending = page.getByRole('button', { name: 'Evaluación pendiente' });
  await expect(pending).toBeVisible();
  const overview = page.locator('.mobile-focus-overview');
  const mobilePending = overview.getByRole('button', { name: 'Evaluación pendiente' });
  await expect(mobilePending).toBeVisible();
  for (const width of [320, 390, 430]) {
    await page.setViewportSize({ width, height: 850 });
    const taskSummary = await overview.locator('.mobile-focus-summary').boundingBox();
    const mascot = await mobilePending.boundingBox();
    expect(mascot!.x).toBeGreaterThanOrEqual(taskSummary!.x + taskSummary!.width);
    expect(mascot!.y).toBeLessThan(taskSummary!.y + taskSummary!.height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    expect(
      await mobilePending.locator('.pending-evaluation-label').evaluate((label) => {
        const art = label.parentElement!;
        // The board occupies the middle 74 of the original 560 vertical image pixels.
        return (
          label.scrollWidth <= label.clientWidth &&
          label.clientHeight <= (art.clientWidth * 74) / 560
        );
      }),
    ).toBe(true);
  }
  await page.setViewportSize({ width: 390, height: 850 });
  const art = mobilePending.locator('.pending-evaluation-art');
  await expect(art).toHaveCSS('animation-name', 'evaluation-swing');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(art).toHaveCSS('animation-name', 'none');
  await page.emulateMedia({ reducedMotion: null });
  const scarf = pending.locator('.neckerchief-mascot');
  expect(
    await scarf.evaluate((node) =>
      ['::before', '::after'].map((pseudo) => getComputedStyle(node, pseudo).backgroundColor),
    ),
  ).toEqual(['rgb(39, 108, 174)', 'rgb(247, 201, 72)']);

  await expect
    .poll(() => pending.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBeGreaterThan(0);
  if (process.env.EVALUATION_SCREENSHOT_DIR) {
    await pending.scrollIntoViewIfNeeded();
    await page.screenshot({ path: process.env.EVALUATION_SCREENSHOT_DIR + '/pendiente-movil.png' });
  }
  const header = page.locator('.topbar');
  for (const width of [768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 940 });
    const hanging = header.getByRole('button', { name: 'Evaluación pendiente' });
    await expect(hanging).toBeVisible();
    const [sign, filter] = await Promise.all([
      hanging.boundingBox(),
      page.getByRole('combobox', { name: 'Filtrar proyecto' }).boundingBox(),
    ]);
    expect(sign!.x + sign!.width).toBeLessThanOrEqual(filter!.x);
    const vine = await hanging.locator('img').boundingBox();
    const foliage = await header.locator('.botanical-decoration').boundingBox();
    expect(vine!.y).toBeLessThan(foliage!.y + foliage!.height);
    expect(vine!.y).toBeLessThan(sign!.y);
  }
  await expect(header.locator('.botanical-decoration')).toHaveCSS('z-index', '2');
  await expect(header.locator('.desktop-evaluation-sign')).toHaveCSS('z-index', '1');
  if (process.env.EVALUATION_SCREENSHOT_DIR) {
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({
      path: process.env.EVALUATION_SCREENSHOT_DIR + '/pendiente-escritorio.png',
    });
  }
  await page.setViewportSize({ width: 390, height: 850 });
  await pending.click();
  const panel = page.locator('.evaluation-templates');
  const open = () => panel.getByRole('button', { name: 'Abrir Balance del campamento' }).click();
  await expect(panel.getByRole('heading', { name: record.title })).toBeVisible();
  await expect(panel.getByRole('region', { name: 'Equipo' })).toBeVisible();
  await expect(panel.getByRole('region', { name: 'Cierre' })).toBeVisible();
  await expect(
    panel.getByRole('progressbar', { name: 'Progreso de la evaluación' }),
  ).toHaveAttribute('value', '0');
  await panel
    .getByRole('group', { name: '¿Repetimos? (obligatoria)' })
    .getByRole('radio', { name: 'No' })
    .check();
  await expect(
    panel.getByRole('progressbar', { name: 'Progreso de la evaluación' }),
  ).toHaveAttribute('value', '1');
  await panel.getByRole('button', { name: 'Guardar borrador' }).click();
  await expect(panel.getByRole('status')).toHaveText('Borrador guardado.');
  await panel.getByRole('button', { name: 'Volver' }).click();
  await open();
  await expect(
    panel
      .getByRole('group', { name: '¿Repetimos? (obligatoria)' })
      .getByRole('radio', { name: 'No' }),
  ).toBeChecked();
  await panel.getByRole('button', { name: 'Enviar' }).click();
  await expect(panel.getByRole('alert')).toContainText('obligatorias');
  await expect(panel.getByRole('group', { name: 'Puntuación (obligatoria)' })).toBeFocused();
  await expect(panel.getByRole('group', { name: 'Puntuación (obligatoria)' })).toHaveAttribute(
    'aria-invalid',
    'true',
  );

  await panel
    .getByRole('group', { name: 'Puntuación (obligatoria)' })
    .getByRole('radio', { name: '0', exact: true })
    .check();
  const tags = panel.getByRole('textbox', { name: 'Ideas' });
  await tags.fill(' Logística ');
  await tags.press('Enter');
  await tags.fill('Material');
  await panel.getByRole('button', { name: 'Añadir', exact: true }).click();
  await panel.getByRole('button', { name: 'Quitar etiqueta Material' }).click();
  const materials = panel.getByRole('group', { name: 'Material' });
  await materials.getByRole('checkbox', { name: 'Tiendas' }).check();
  await materials.getByRole('checkbox', { name: 'Cuerdas' }).check();
  const comment = panel.getByRole('textbox', { name: 'Comentario' });
  await comment.fill('Borrador de comentario');
  await comment
    .locator('..')
    .getByRole('button', { name: 'Quitar respuesta', exact: true })
    .click();
  await expect(comment).toHaveValue('');
  await expect(comment).toBeFocused();
  await panel.getByRole('combobox', { name: 'Estimación' }).selectOption('22');
  await expect(panel.getByRole('alert')).toHaveCount(0);
  const output = process.env.EVALUATION_SCREENSHOT_DIR;
  if (output) {
    await mkdir(output, { recursive: true });
    await panel.getByRole('heading', { level: 1 }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: output + '/respuesta-movil.png' });
    await page.setViewportSize({ width: 1440, height: 940 });
    await panel.screenshot({ path: output + '/respuesta-escritorio.png' });
    await page.setViewportSize({ width: 390, height: 850 });
  }

  await panel.getByRole('button', { name: 'Enviar' }).click();
  await expect(panel.getByRole('status')).toHaveText('Evaluación enviada.');
  await expect(panel.getByRole('button', { name: 'Enviar' })).toHaveCount(0);
  expect(answers).toEqual({
    a1: false,
    b1: 0,
    b2: ['Logística'],
    b3: ['Tiendas', 'Cuerdas'],
    b5: 22,
  });
  expect(sends).toBe(1);
  await panel.getByRole('button', { name: 'Volver', exact: true }).click();
  const edit = panel.getByRole('button', { name: 'Editar Balance del campamento' });
  await edit.click();
  await panel
    .getByRole('group', { name: 'Puntuación (obligatoria)' })
    .getByRole('radio', { name: '5', exact: true })
    .check();
  await panel.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(panel.getByRole('status')).toHaveText('Cambios guardados.');
  expect(answers.b1).toBe(5);
  expect(sends).toBe(2);
  await panel.getByRole('button', { name: 'Volver', exact: true }).click();
  record.open = false;
  await edit.click();
  await expect(panel.getByRole('button', { name: 'Guardar cambios' })).toHaveCount(0);
  await expect(
    panel
      .getByRole('group', { name: 'Puntuación (obligatoria)' })
      .getByRole('radio', { name: '5', exact: true }),
  ).toBeDisabled();
  await panel.getByRole('button', { name: 'Volver', exact: true }).click();
  await panel.getByRole('button', { name: 'Volver a Inicio' }).click();
  await expect(pending).toBeVisible();
  await pending.click();
  await expect(panel.getByRole('heading', { name: 'Balance siguiente' })).toBeVisible();
  remaining = false;
  await panel.getByRole('button', { name: 'Volver', exact: true }).click();
  await panel.getByRole('button', { name: 'Volver a Inicio' }).click();
  await expect(entry).toBeVisible();
  await expect(pending).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 940 });
  const desktop = page.locator('.desktop-priority + .desktop-priority');
  await expect(desktop.getByRole('button', { name: 'Mis evaluaciones' })).toBeVisible();
  noAssignments = true;
  await desktop.getByRole('button', { name: 'Mis evaluaciones' }).click();
  const empty = panel.getByText('No tienes evaluaciones asignadas.');
  const back = panel.getByRole('button', { name: 'Volver a Inicio' });
  const title = panel.getByRole('heading', { name: 'Mis evaluaciones' });
  await expect(empty).toBeVisible();
  await expect(panel).not.toHaveClass(/(?:^|\s)panel(?:\s|$)/);
  await expect(panel).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(panel).toHaveCSS('padding-left', '0px');
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 940 });
    const headingBox = (await title.boundingBox())!;
    const buttonBox = (await back.boundingBox())!;
    const emptyBox = (await empty.boundingBox())!;
    expect(buttonBox.y - headingBox.y - headingBox.height).toBeGreaterThanOrEqual(20);
    expect(emptyBox.y - buttonBox.y - buttonBox.height).toBeGreaterThanOrEqual(20);
  }
  await page.setViewportSize({ width: 390, height: 850 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});
