import { expect, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { mobileFixture } from '../fixtures/mobile';

test('coordination consults closed results and saves a conclusion', async ({ page }) => {
  const fixture = mobileFixture(1);
  fixture.user.role = 'coordination';
  fixture.data.group = {
    id: 'synthetic',
    privateId: 'synthetic',
    name: 'Grupo Scout Ejemplo',
    colorPrimary: '#276cae',
    colorSecondary: '#f7c948',
    plan: 'free',
  };
  fixture.user.onboardingCompletedAt = '2026-01-01T00:00:00Z';
  const item = {
    id: 'example',
    participation: { assigned: 4, submitted: 3 },
    cutoff: '2026-11-20T18:00:00Z',
    title: 'Balance del campamento',
    templateRevision: 2,
    templateId: 'template',
    dueAt: '2026-11-20T18:00:00Z',
    open: false,
  };
  const linkedTask = {
    ...fixture.data.tasks[0],
    id: 'linked-task',
    title: 'Preparar la lista de material',
  };
  let conclusion: unknown;
  const secondItem = { ...item, id: 'second', title: 'Evaluación de equipo' };
  const structure = {
    sections: [
      {
        id: 'section',
        title: 'Equipo',
        questions: [{ id: 'score', type: 'numberScale', label: 'Coordinación' }],
      },
    ],
  };
  const summary = {
    assigned: 4,
    submitted: 3,
    questions: {
      score: {
        answered: 2,
        distribution: [
          { value: 3, count: 1 },
          { value: 5, count: 1 },
        ],
      },
    },
  };
  const report = { ...item, body: null, conclusionRevision: null, structure, summary };
  let historyStatus: string | null = null;
  let action: unknown;
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/me')
      return route.fulfill({
        json: {
          user: fixture.user,
          csrf: 'fixture',
          evaluationTemplatesEnabled: true,
          groupEvaluationsEnabled: true,
        },
      });
    if (path === '/api/health') return route.fulfill({ json: { ok: true } });
    if (path === '/api/data') return route.fulfill({ json: fixture.summary() });
    if (path === '/api/tutorial')
      return route.fulfill({ json: { events: { tutorial_skipped: '2026-01-01T00:00:00Z' } } });
    if (path.endsWith('/manage')) {
      historyStatus = new URL(route.request().url()).searchParams.get('status');
      return route.fulfill({ json: { items: [item, secondItem], next: null } });
    }
    if (path.endsWith('/conclusion')) {
      conclusion = route.request().postDataJSON();
      return route.fulfill({
        json: { body: 'Confirmar el material antes de salir.', revision: 1 },
      });
    }
    if (path.endsWith('/manage/example/actions')) {
      action = route.request().postDataJSON();
      if (!fixture.data.tasks.some((t) => t.id === linkedTask.id))
        fixture.data.tasks.push(linkedTask);
      return route.fulfill({ status: 201, json: { id: linkedTask.id } });
    }
    if (path.endsWith('/manage/task/' + linkedTask.id))
      return route.fulfill({ json: { origin: { id: item.id, title: item.title } } });
    if (path.endsWith('/manage/example/annex'))
      return route.fulfill({
        json: { answers: [{ name: 'Persona de prueba', answers: { score: 5 } }] },
      });
    if (path.endsWith('/manage/memo'))
      return route.fulfill({ json: { reports: [report, { ...report, ...secondItem }] } });
    if (path.endsWith('/manage/example')) return route.fulfill({ json: report });
    return route.fulfill({ json: { items: [], next: null } });
  });
  await page.setViewportSize({ width: 390, height: 850 });
  await page.goto('/?view=evaluations');
  await expect(page.getByRole('heading', { name: 'Evaluaciones', exact: true })).toBeVisible();
  for (const [width, height] of [
    [320, 568],
    [375, 812],
    [390, 844],
    [412, 915],
    [768, 1024],
    [1366, 768],
    [1920, 1080],
  ]) {
    await page.setViewportSize({ width, height });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    if (process.env.EVALUATION_PDF_DIR && [390, 1366].includes(width))
      await page.screenshot({
        path: process.env.EVALUATION_PDF_DIR + '/evaluaciones-' + width + '.png',
      });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByLabel('Estado', { exact: true }).selectOption('closed');
  await expect.poll(() => historyStatus).toBe('closed');
  await page.getByRole('checkbox', { name: 'Incluir en memoria: Balance del campamento' }).check();
  await page.getByRole('checkbox', { name: 'Incluir en memoria: Evaluación de equipo' }).check();
  await page.getByRole('combobox', { name: 'Opciones del histórico' }).click();
  await page.getByRole('option', { name: 'Preparar memoria conjunta' }).click();
  await expect(page.getByRole('heading', { name: 'Memoria de evaluaciones' })).toBeVisible();
  await page.getByRole('button', { name: 'Volver', exact: true }).click();

  await page.getByRole('combobox', { name: 'Opciones del histórico' }).click();
  await page.getByRole('option', { name: 'Comparar resultados' }).click();
  await expect(page.getByRole('region', { name: 'Comparación por pregunta' })).toContainText(
    'Media 4',
  );
  await page.getByRole('button', { name: 'Volver', exact: true }).click();

  await page.getByRole('button', { name: 'Ver evaluación' }).first().click();
  await page.reload();
  const panel = page.locator('.evaluation-templates');
  await expect(panel.getByText('3 de 4 participantes han enviado su evaluación.')).toBeVisible();
  await expect(panel.getByText('2 respuestas · 1 omitidas · Media 4')).toBeVisible();
  await panel
    .getByLabel('Conclusiones de Coordinación')
    .fill('Confirmar el material antes de salir.');
  await panel.getByRole('button', { name: 'Guardar conclusiones' }).click();
  await expect(panel.getByRole('status')).toHaveText('Conclusiones guardadas.');
  page.once('dialog', (dialog) => dialog.accept());
  await panel.getByRole('button', { name: 'Consultar respuestas individuales' }).click();
  await panel
    .locator('details')
    .filter({ hasText: 'Persona de prueba' })
    .locator('summary')
    .click();
  await expect(panel.getByText('Persona de prueba', { exact: true })).toBeVisible();

  expect(conclusion).toEqual({ body: 'Confirmar el material antes de salir.', revision: 0 });
  await panel.getByRole('button', { name: 'Exportar PDF consolidado' }).click();
  await expect(panel.getByText('Persona de prueba')).toHaveCount(0);
  await expect(panel.getByText('Grupo Scout Ejemplo')).toBeVisible();
  await expect(panel.getByText('Confirmar el material antes de salir.')).toBeVisible();
  await expect(panel.getByRole('button')).toHaveCount(2);
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('.evaluation-print')).toBeVisible();
  await expect(page.locator('.app-shell')).toBeHidden();
  const output = process.env.EVALUATION_PDF_DIR;
  if (output) {
    await mkdir(output, { recursive: true });
    await page.pdf({
      path: output + '/evaluacion-ejemplo.pdf',
      preferCSSPageSize: true,
      printBackground: true,
    });
  }
  await page.emulateMedia({ media: 'screen' });
  await panel.getByRole('button', { name: 'Volver', exact: true }).click();

  await panel.getByRole('combobox', { name: 'Acciones de mejora' }).click();
  await page.getByRole('option', { name: 'Crear tarea' }).click();
  const dialog = page.getByRole('dialog', { name: 'Crear tarea desde conclusiones' });
  await dialog.getByLabel('Título').fill('Preparar la lista de material');
  const commission = fixture.data.commissions[0];
  const project = fixture.data.projects.find((item) => item.id === commission.projectId)!;
  await dialog.getByRole('combobox', { name: 'Proyecto' }).click();
  await page.getByRole('option', { name: project.name, exact: true }).click();
  await dialog.getByRole('combobox', { name: 'Comisión' }).click();
  await page.getByRole('option', { name: commission.name, exact: true }).click();
  await dialog.getByLabel('Fecha límite').fill('2027-07-15');
  await dialog.getByRole('checkbox', { name: new RegExp(fixture.user.name) }).check();
  await dialog.getByRole('button', { name: 'Crear tarea' }).click();
  await expect
    .poll(() => action)
    .toEqual({
      conclusionRevision: 1,
      task: {
        title: 'Preparar la lista de material',
        commissionId: commission.id,
        description: '',
        due: '2027-07-15T21:59:59.999Z',
        responsibleIds: [fixture.user.id],
      },
    });
  const task = page.getByRole('dialog', { name: 'Detalle de tarea' });
  await task.getByRole('button', { name: 'Evaluación de origen: ' + item.title }).click();
  await expect(task).toHaveCount(0);
  await expect(panel.getByRole('heading', { name: item.title })).toBeVisible();
});

test('returning home clears the evaluation deep link across reloads', async ({ page }) => {
  const fixture = mobileFixture(1);
  fixture.user.onboardingCompletedAt = '2026-01-01T00:00:00Z';
  const privateId = 'd'.repeat(32);
  const base = `/g/${privateId}`;
  fixture.data.group = {
    id: 'synthetic',
    privateId,
    name: 'Grupo Scout Ejemplo',
    colorPrimary: '#276cae',
    colorSecondary: '#f7c948',
    plan: 'free',
  };
  const item = {
    id: 'closed',
    title: 'Balance final',
    dueAt: '2026-11-20T18:00:00Z',
    open: false,
    submittedAt: null,
  };
  await page.route('**/api/**', (route) => {
    const { pathname } = new URL(route.request().url());
    if (!pathname.startsWith(`${base}/api/`)) return route.abort();
    const path = pathname.slice(base.length);
    if (path === '/api/me')
      return route.fulfill({
        json: { user: fixture.user, group: fixture.data.group, csrf: 'fixture', groupEvaluationsEnabled: true },
      });
    if (path === '/api/health') return route.fulfill({ json: { ok: true } });
    if (path === '/api/data') return route.fulfill({ json: fixture.summary() });
    if (path === '/api/tutorial')
      return route.fulfill({ json: { events: { tutorial_skipped: '2026-01-01T00:00:00Z' } } });
    if (path === '/api/group-evaluations')
      return route.fulfill({ json: { items: [item], next: null } });
    if (path === '/api/group-evaluations/closed') return route.fulfill({ json: item });
    return route.fulfill({ json: [] });
  });
  await page.setViewportSize({ width: 390, height: 850 });
  await page.goto(`${base}/?evaluation=closed`);
  const back = page.locator('.evaluations-list-actions').getByRole('button', { name: 'Volver a Inicio' });
  await back.click();
  await expect(page).toHaveURL(`${base}/`);
  await page.reload();
  await expect(page).toHaveURL(`${base}/`);
  await expect(page.locator('.app-shell')).toBeVisible();
  await expect(back).toHaveCount(0);
});
