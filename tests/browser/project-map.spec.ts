import { test, expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { mobileFixture } from '../fixtures/mobile';
import type { Data, Task } from '../../src/types';

const frozen = new Date('2026-12-02T11:00:00Z');
const captureDir = process.env.PROJECT_MAP_CAPTURES || 'artifacts/project-map';

async function capture(locator: Locator | Page, name: string) {
  await mkdir(captureDir, { recursive: true });
  await locator.screenshot({ path: `${captureDir}/${name}.png`, animations: 'disabled' });
}

async function setup(page: Page, data: Data, user = data.users[0]) {
  const reads: string[] = [];
  const writes: { path: string; body: Record<string, unknown> }[] = [];
  let rejectNext = false;
  await page.clock.setFixedTime(frozen);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (req.method() === 'GET') reads.push(path);
    if (path === '/api/me') return route.fulfill({ json: { user, csrf: 'fixture' } });
    if (path === '/api/health') return route.fulfill({ json: { ok: true } });
    if (path === '/api/tutorial')
      return route.fulfill({ json: { events: { tutorial_skipped: '2026-01-01T00:00:00Z' } } });
    if (path === '/api/data') return route.fulfill({ json: data });
    if (path === '/api/activity') return route.fulfill({ json: { items: [], nextCursor: null } });
    if (req.method() === 'PATCH' && path.startsWith('/api/tasks/')) {
      const body = req.postDataJSON();
      writes.push({ path, body });
      const task = data.tasks.find((t) => path === '/api/tasks/' + t.id);
      if (!task || !data.assignments.some((a) => a.taskId === task.id && a.userId === user.id))
        return route.fulfill({ status: 403, json: { error: 'Sin permiso' } });
      if (rejectNext || body.expectedUpdatedAt !== task.updatedAt) {
        rejectNext = false;
        return route.fulfill({
          status: 409,
          json: { error: 'La tarea ha cambiado. Revisa el estado.' },
        });
      }
      if (body.status) {
        task.status = body.status;
        task.completedAt = body.status === 'done' ? frozen.toISOString() : null;
        task.blockedReason = body.status === 'blocked' ? body.blockedReason : null;
      }
      if (body.checklistChange) {
        const { id, done } = body.checklistChange;
        task.checklist!.find((item) => item.id === id)!.done = done;
      }
      task.updatedAt = new Date(Date.parse(task.updatedAt) + 1).toISOString();
      return route.fulfill({ json: { task } });
    }
    return route.fulfill({ json: [] });
  });
  return {
    reads,
    writes,
    reject: () => {
      rejectNext = true;
    },
  };
}

function shortProject() {
  const fixture = mobileFixture(5);
  fixture.user.onboardingCompletedAt = '2026-01-01T00:00:00Z';
  const data = fixture.summary();
  const project = data.projects[1];
  Object.assign(project, {
    name: 'Acampada de invierno',
    starts: '2026-12-05',
    ends: '2026-12-06',
  });
  const [cooking, menu, logistics] = data.commissions.filter((c) => c.projectId === project.id);
  const base = {
    ...data.tasks[0],
    completedAt: null,
    updatedAt: '2026-12-01T12:00:00Z',
    blockedReason: null,
  };
  function make(
    id: string,
    title: string,
    due: string,
    status = 'pending',
    extra: Partial<Task> = {},
  ): Task {
    return { ...base, id, title, due, status, commissionId: cooking.id, ...extra };
  }
  const task = (
    id: string,
    title: string,
    due: string,
    status = 'pending',
    extra?: Partial<Task>,
  ) => make(id, title, due ? `2026-12-${due}` : '', status, extra);
  data.tasks = [
    task('stack2-a', 'Revisar el hornillo', '01T10:00:00Z'),
    task('stack2-b', 'Confirmar el combustible', '01T22:30:00Z', 'blocked', {
      blockedReason: 'Falta confirmar el material',
    }),
    task('stack3-a', 'Preparar el botiquín', '03T12:00:00Z'),
    task('stack3-b', 'Comprobar el inventario', '03T15:00:00Z', 'in_progress'),
    task('stack3-c', 'Cerrar la lista de compras', '03T18:00:00Z', 'blocked', {
      blockedReason: 'Faltan cantidades',
    }),
    task('group-a', 'Confirmar proveedor', '04T10:00:00Z', 'blocked', {
      blockedReason: 'No responde el proveedor',
      checklist: [{ id: 'step-1', title: 'Revisar disponibilidad', done: false }],
    }),
    task('group-b', 'Repartir los turnos', '04T11:00:00Z'),
    task('group-c', 'Recoger utensilios', '04T13:00:00Z', 'in_progress'),
    task('group-d', 'Reservar cajas', '05T10:00:00Z', 'done', {
      completedAt: '2026-12-04T10:00:00Z',
    }),
    task('late', 'Entregar el listado', '01T09:00:00Z', 'done', {
      completedAt: '2026-12-05T10:00:00Z',
    }),
    task('same', 'Preparar las cantimploras', '06T10:00:00Z', 'done', {
      completedAt: '2026-12-06T14:00:00Z',
    }),
    task('fallback', 'Cerrar el reparto', '06T10:00:00Z', 'done'),
    task('undated', 'Tomar fotos del material', ''),
    ...Array.from({ length: 20 }, (_, i) =>
      task(
        `bulk-${String(i).padStart(2, '0')}`,
        `Comprobar alimento ${i + 1}`,
        '05T12:00:00Z',
        'pending',
        { commissionId: menu.id },
      ),
    ),
    task('solo', 'Confirmar el transporte', '07T09:00:00Z', 'in_progress', {
      commissionId: logistics.id,
    }),
    make('hidden', 'Tarea fuera del proyecto', '2026-12-03', 'pending', {
      commissionId: 'unknown-commission',
    }),
  ];
  data.assignments = data.tasks
    .filter((t) => !['solo', 'hidden'].includes(t.id))
    .map((t) => ({ id: 'assign-' + t.id, taskId: t.id, userId: fixture.user.id }));
  data.campSummaries = [
    {
      type: 'camp',
      id: project.id,
      name: project.name,
      done: 4,
      total: 34,
      open: 30,
      blocked: 3,
      overdue: 2,
      nextDue: '2026-12-03T12:00:00Z',
      commissions: [],
    },
  ];
  return { data, project, cooking };
}

const mapOf = (page: Page) => page.getByRole('region', { name: 'Mapa temporal del proyecto' });
const cardOf = (page: Page) => mapOf(page).getByRole('dialog');
const go = (page: Page, id: string) => page.goto('/?view=project&project=' + id);

async function expectInsideViewport(page: Page, card: Locator) {
  await expect
    .poll(async () => {
      const box = await card.boundingBox();
      const viewport = page.viewportSize()!;
      return Boolean(
        box &&
        box.x >= 0 &&
        box.y >= 0 &&
        box.x + box.width <= viewport.width &&
        box.y + box.height <= viewport.height,
      );
    })
    .toBe(true);
}

test('short project stacks two and three markers, preserves task identity and opens a card directly', async ({
  page,
}) => {
  const { data, project, cooking } = shortProject();
  const { reads } = await setup(page, data);
  const chunks: string[] = [];
  page.on('request', (request) => {
    if (/ProjectMap[.-]/.test(request.url())) chunks.push(request.url());
  });
  await page.setViewportSize({ width: 390, height: 850 });
  await go(page, project.id);
  await expect(page.getByRole('heading', { name: project.name, exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Avance del proyecto' })).toBeVisible();
  await expect(mapOf(page)).toHaveCount(0);
  expect(chunks).toHaveLength(0);
  await capture(page.locator('.app-shell'), 'resumen-movil');
  const map = mapOf(page);
  await page.setViewportSize({ width: 1024, height: 850 });
  await expect(map).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(1024);
  await capture(map, 'portatil');
  await page.setViewportSize({ width: 1440, height: 950 });
  await expect(map.getByText('Días', { exact: false }).last()).toBeVisible();
  await capture(map, 'mapa');
  for (const prefix of ['stack2', 'stack3']) {
    const boxes = await Promise.all(
      (await map.locator(`.pm-mark[data-task-id^="${prefix}"]`).all()).map((marker) =>
        marker.boundingBox(),
      ),
    );
    expect(boxes).toHaveLength(prefix === 'stack2' ? 2 : 3);
    expect(new Set(boxes.map((box) => box!.x)).size).toBe(1);
    expect(new Set(boxes.map((box) => box!.y)).size).toBe(boxes.length);
  }
  await expect(map.locator('.pm-mark[data-late="true"]')).toHaveCount(2);
  const first = map.getByRole('button', { name: /^Revisar el hornillo,/ });
  const before = reads.filter((path) => path === '/api/data').length;
  await first.hover();
  await expect(cardOf(page)).toHaveCount(0);
  await first.click();
  await expect(cardOf(page)).toHaveAccessibleName('Revisar el hornillo');
  await expectInsideViewport(page, cardOf(page));
  await capture(page, 'tarjeta-individual');
  await page.keyboard.press('Escape');
  await expect(cardOf(page)).toHaveCount(0);
  await expect(first).toBeFocused();
  await map.getByRole('button', { name: /^Confirmar el combustible,/ }).click();
  await expect(cardOf(page)).toContainText('Falta confirmar el material');
  await capture(page, 'bloqueos');
  await map.getByRole('heading', { name: 'Mapa del proyecto' }).click();
  await expect(cardOf(page)).toHaveCount(0);
  await map.getByRole('button', { name: /Sin fecha · 1/ }).click();
  await expect(cardOf(page)).toHaveAccessibleName('Tomar fotos del material');
  await cardOf(page).getByRole('button', { name: 'Cerrar tarjeta' }).click();
  await expect(map.getByText('Tarea fuera del proyecto')).toHaveCount(0);
  expect(reads.filter((path) => path === '/api/data')).toHaveLength(before);
  expect(reads.filter((path) => /^\/api\/tasks\//.test(path))).toEqual([]);

  await map.getByRole('button', { name: new RegExp(cooking.name) }).click();
  await expect(map.locator('.pm-relation[data-timing="early"]')).toHaveCount(1);
  await expect(map.locator('.pm-relation[data-timing="late"]')).toHaveCount(1);
  await expect(map.locator('.pm-mark[data-task-id="same"]')).toHaveCount(1);
  await expect(map.locator('.pm-mark[data-task-id="fallback"]')).toHaveAccessibleName(
    /sin finalización registrada/,
  );
  const early = map.getByRole('button', {
    name: /Reservar cajas, Terminada, Vencimiento previsto/,
  });
  await early.click();
  await expect(cardOf(page)).toHaveAccessibleName('Reservar cajas');
  await map
    .getByRole('button', { name: /Reservar cajas, Terminada, Finalización anticipada/ })
    .click();
  await expect(cardOf(page)).toHaveAccessibleName('Reservar cajas');
  await capture(page, 'comision-y-detalle');
  await cardOf(page).getByRole('button', { name: 'Abrir ficha' }).click();
  const full = page.getByRole('dialog', { name: 'Detalle de tarea' });
  await expect(full).toContainText('Reservar cajas');
  await full.getByRole('button', { name: 'Volver', exact: true }).click();
  await expect(cardOf(page)).toHaveAccessibleName('Reservar cajas');
  await page.setViewportSize({ width: 390, height: 850 });
  await expect(map).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Avance del proyecto' })).toBeVisible();
});

test('groups navigate twenty tasks, update through P0 and preserve the original selection across mutations', async ({
  page,
}) => {
  const { data, project } = shortProject();
  const api = await setup(page, data);
  await page.setViewportSize({ width: 1440, height: 950 });
  await go(page, project.id);
  const map = mapOf(page);
  const card = cardOf(page);
  const mixed = map.getByRole('button', {
    name: /4 tareas · 1 pendiente · 1 en curso · 1 bloqueada · 1 terminada · 0 vencidas/,
  });
  const homogeneous = map.getByRole('button', { name: /20 tareas · 20 pendientes · 0 vencidas/ });
  await expect(mixed).toBeVisible();
  await expect(homogeneous).toBeVisible();
  const dataReadsBefore = api.reads.filter((path) => path === '/api/data').length;
  await homogeneous.click();
  await expect(card).toHaveAccessibleName('Comprobar alimento 1');
  await expect(card.getByRole('combobox', { name: 'Elegir tarea' }).locator('option')).toHaveCount(
    20,
  );
  await card.getByRole('combobox', { name: 'Elegir tarea' }).selectOption('19');
  await expect(card).toContainText('20 de 20');
  await expect(card).toHaveAccessibleName('Comprobar alimento 20');
  await capture(page, 'agrupacion-homogenea');
  await card.getByRole('button', { name: 'Cerrar tarjeta' }).click();
  await mixed.click();
  await expect(card).toHaveAccessibleName('Confirmar proveedor');
  await expect(card).toContainText('1 de 4');
  await expectInsideViewport(page, card);
  await capture(page, 'agrupacion-mixta');
  await card.getByRole('button', { name: 'Tarea siguiente' }).click();
  await expect(card).toHaveAccessibleName('Repartir los turnos');
  await card.getByRole('button', { name: 'Tarea anterior' }).click();
  expect(api.reads.filter((path) => path === '/api/data')).toHaveLength(dataReadsBefore);
  expect(api.reads.filter((path) => path.startsWith('/api/tasks/'))).toEqual([]);
  await card.getByRole('checkbox', { name: 'Completar paso: Revisar disponibilidad' }).click();
  await expect(card.getByRole('checkbox')).toBeChecked();
  await expect(card).toContainText('1/1');
  expect(api.writes.at(-1)?.body.checklistChange).toEqual({
    action: 'toggle',
    id: 'step-1',
    done: true,
  });
  api.reject();
  await card.getByRole('button', { name: 'Completar', exact: true }).click();
  await expect(card.getByRole('alert')).toContainText('La tarea ha cambiado');
  await expect(card).toContainText('No responde el proveedor');
  await expect(mixed).toBeVisible();
  await card.getByRole('button', { name: 'Editar motivo' }).click();
  await card.getByRole('textbox').fill('Esperamos la entrega el viernes');
  await card.getByRole('button', { name: 'Guardar motivo' }).click();
  await expect(card).toContainText('Esperamos la entrega el viernes');
  await card.getByRole('button', { name: 'Completar', exact: true }).click();
  await expect(card.getByRole('button', { name: 'Reabrir tarea' })).toBeVisible();
  await expect(card).toContainText('1 de 4');
  await expect(card).toHaveAccessibleName('Confirmar proveedor');
  await expect(mixed).toHaveCount(0);
  await expect(
    map.getByRole('button', { name: /Confirmar proveedor, Terminada, Finalización, 2 dic/ }),
  ).toBeVisible();
  await card.getByRole('button', { name: 'Abrir ficha' }).click();
  const full = page.getByRole('dialog', { name: 'Detalle de tarea' });
  await expect(full.getByRole('checkbox')).toBeChecked();
  await full.getByRole('button', { name: 'Reabrir tarea' }).click();
  await expect(full.getByRole('button', { name: 'Completar', exact: true })).toBeVisible();
  await full.getByRole('button', { name: 'Volver', exact: true }).click();
  await expect(card).toContainText('1 de 4');
  await expect(card.getByRole('button', { name: 'Completar', exact: true })).toBeVisible();
  await card.getByRole('button', { name: 'Cerrar tarjeta' }).click();
  await map.getByRole('button', { name: /Confirmar el transporte,/ }).click();
  await expect(card).toHaveAccessibleName('Confirmar el transporte');
  await expect(card.getByRole('button', { name: 'Completar', exact: true })).toHaveCount(0);
});

test('fullscreen keeps zoom, position, filters and commission expansion, including while resizing', async ({
  page,
}) => {
  const { data, project, cooking } = shortProject();
  await setup(page, data);
  await page.setViewportSize({ width: 1280, height: 880 });
  await go(page, project.id);
  const map = mapOf(page);
  const card = cardOf(page);
  const scroll = map.getByRole('region', { name: 'Cronología desplazable' });
  await map.getByRole('button', { name: /Bloqueadas$/ }).click();
  await map.getByRole('button', { name: /Vencidas$/ }).click();
  await expect(map.getByText('1 de 34 tareas visibles en la selección')).toBeVisible();
  await map.getByRole('button', { name: new RegExp(cooking.name) }).click();
  await map.getByRole('button', { name: 'Acercar' }).click();
  await map.getByRole('button', { name: 'Acercar' }).click();
  await map.getByRole('button', { name: 'Acercar' }).click();
  await map.getByRole('button', { name: 'Hoy', exact: true }).click();
  const before = await scroll.evaluate((el) => el.scrollLeft);
  await map.getByRole('button', { name: /^Confirmar el combustible,/ }).click();
  await expect(card).toBeVisible();
  await map.getByRole('button', { name: 'Pantalla completa', exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => document.fullscreenElement === document.documentElement))
    .toBe(true);
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: 'Cerrar tarjeta' }).click();
  await expect(map.getByRole('heading', { name: project.name })).toBeVisible();
  await expect(map.getByRole('button', { name: /Vencidas$/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(map.getByRole('button', { name: new RegExp(cooking.name) })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  await capture(map, 'pantalla-completa');
  await map.getByRole('button', { name: /^Confirmar el combustible,/ }).click();
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: 'Abrir ficha' }).click();
  const full = page.getByRole('dialog', { name: 'Detalle de tarea' });
  await expect(full).toContainText('Confirmar el combustible');
  await full.getByRole('button', { name: 'Volver', exact: true }).click();
  await expect(card).toHaveAccessibleName('Confirmar el combustible');
  await page.setViewportSize({ width: 1920, height: 1080 });
  await expectInsideViewport(page, card);
  await page.setViewportSize({ width: 1280, height: 880 });
  await expectInsideViewport(page, card);
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  const exit = map.getByRole('button', { name: 'Salir de pantalla completa' });
  if (await exit.isVisible()) await exit.click();
  await expect(map.getByRole('heading', { name: 'Mapa del proyecto' })).toBeVisible();
  await expect(map.getByText('Detalle diario')).toBeVisible();
  await expect
    .poll(async () => Math.abs((await scroll.evaluate((el) => el.scrollLeft)) - before))
    .toBeLessThan(3);
  await map.getByRole('button', { name: 'Proyecto completo' }).click();
  await expect.poll(() => scroll.evaluate((el) => el.scrollLeft)).toBe(0);
});

test('historical, single-task and low-resolution projects remain readable', async ({ page }) => {
  const { data, project } = shortProject();
  project.archived = 'true';
  project.starts = '2026-04-04';
  project.ends = '2026-11-26';
  data.tasks = data.tasks.filter((t) => t.id === 'stack2-a' || t.id === 'stack3-a');
  data.tasks[0].due = '2026-10-28T00:00:00Z';
  data.tasks[1].due = '2026-10-29T00:00:00Z';
  const other = data.projects[0];
  const commission = data.commissions.find((c) => c.projectId === other.id)!;
  data.tasks.push({
    ...data.tasks[0],
    id: 'solitary',
    title: 'Tarea única',
    commissionId: commission.id,
  });
  await setup(page, data);
  await page.setViewportSize({ width: 1440, height: 950 });
  await go(page, project.id);
  const map = mapOf(page);
  await expect(map).toContainText('Periodo del proyecto concluido');
  await expect(
    map.getByRole('button', { name: /1 oct 2026 – 31 oct 2026 · 2 tareas/ }),
  ).toBeVisible();
  await capture(map, 'varios-meses');
  await map.getByRole('button', { name: /2 tareas · 2 pendientes/ }).click();
  const card = cardOf(page);
  await expect(card).toHaveAccessibleName('Revisar el hornillo');
  await expect(card).toContainText('28 oct 2026');
  await expect(card.getByRole('button', { name: 'Completar', exact: true })).toHaveCount(0);
  await card.getByRole('button', { name: 'Tarea siguiente' }).click();
  await expect(card).toContainText('29 oct 2026');
  await go(page, other.id);
  const single = map.getByRole('button', { name: /1 tarea · 1 pendiente/ });
  await expect(single).toBeVisible();
  await single.click();
  await expect(card).toHaveAccessibleName('Tarea única');
});

function denseProject() {
  const { data, project } = shortProject();
  project.starts = '2026-09-01';
  project.ends = '2027-08-31';
  const empty = { ...project, id: 'empty-map', name: 'Proyecto vacío' };
  data.projects.push(empty);
  data.commissions = Array.from({ length: 36 }, (_, i) => ({
    ...data.commissions[2 + (i % 3)],
    id: 'synthetic-' + i,
    name: 'Comisión ' + (i + 1),
    projectId: project.id,
  }));
  const base = data.tasks[0];
  data.tasks = Array.from({ length: 720 }, (_, i) => ({
    ...base,
    id: 'synthetic-task-' + i,
    title: 'Tarea ' + (i + 1),
    commissionId: data.commissions[i % 36].id,
    due: new Date(Date.UTC(2026, 8, 1 + (i % 196))).toISOString(),
    completedAt: i % 4 === 0 ? '2026-11-05T10:00:00Z' : null,
    status: ['done', 'blocked', 'in_progress', 'pending'][i % 4],
  }));
  return { data, project, empty };
}

test('36 commissions and 720 tasks remain explorable, including an empty project', async ({
  page,
}, testInfo) => {
  const { data, project, empty } = denseProject();
  const { reads } = await setup(page, data);
  await page.setViewportSize({ width: 1024, height: 900 });
  const started = Date.now();
  await go(page, project.id);
  const map = mapOf(page);
  await expect(map.locator('.pm-commission')).toHaveCount(36);
  const open = Date.now() - started;
  await expect(map.locator('.pm-task')).toHaveCount(0);
  await expect(map.getByRole('button', { name: 'Modo reunión' })).toHaveCount(0);
  const elapsed = Date.now();
  await map.getByRole('button', { name: /^Comisión 1 / }).click();
  await expect(map.locator('.pm-task')).toHaveCount(20);
  await map.getByRole('button', { name: 'Acercar' }).click();
  await expect(map.getByRole('button', { name: 'Alejar' })).toBeEnabled();
  const stats = {
    openMs: open,
    expandZoomMs: Date.now() - elapsed,
    reads: reads.filter((path) => /^\/api\/(data|tasks|projects)/.test(path)),
  };
  console.log('Project map benchmark:', JSON.stringify(stats));
  await testInfo.attach('measurement.json', {
    body: JSON.stringify(stats),
    contentType: 'application/json',
  });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(1024);
  await map.getByRole('button', { name: 'Proyecto completo' }).click();
  await map.getByRole('combobox', { name: 'Ordenar comisiones' }).selectOption('attention');
  await capture(map, 'alta-densidad');
  await go(page, empty.id);
  await expect(map).toContainText('Todavía no hay comisiones disponibles');
});

test('anchored cards stay in bounds at all four edges in fallback fullscreen', async ({ page }) => {
  const { data, project } = shortProject();
  const base = data.tasks[0];
  const template = data.commissions.find((c) => c.projectId === project.id)!;
  data.commissions = Array.from({ length: 10 }, (_, i) => ({
    ...template,
    id: 'edge-commission-' + i,
    name: 'Comisión de prueba ' + (i + 1),
  }));
  data.tasks = [0, 9].flatMap((i) =>
    ['left', 'right'].map((side) => ({
      ...base,
      id: `edge-${i}-${side}`,
      title: `Tarea ${i} ${side}`,
      commissionId: data.commissions[i].id,
      due: side === 'left' ? project.starts : project.ends,
      description: 'Una tarea situada en un extremo de la cronología.',
    })),
  );
  await page.addInitScript(() =>
    Object.defineProperty(document, 'fullscreenEnabled', { value: false }),
  );
  await setup(page, data);
  await page.setViewportSize({ width: 1440, height: 720 });
  await go(page, project.id);
  const map = mapOf(page);
  const card = cardOf(page);
  await map.getByRole('button', { name: 'Pantalla completa', exact: true }).click();
  await expect(map.getByRole('heading', { name: project.name })).toBeVisible();
  expect(await page.evaluate(() => document.fullscreenElement)).toBeNull();
  const scroll = map.getByRole('region', { name: 'Cronología desplazable' });
  await map.getByRole('button', { name: 'Acercar' }).click();
  await map.getByRole('button', { name: 'Acercar' }).click();
  await map.getByRole('button', { name: 'Acercar' }).click();

  for (const [row, side] of [
    [0, 'left'],
    [0, 'right'],
    [9, 'left'],
    [9, 'right'],
  ] as const) {
    const marker = map.locator(`[data-task-id="edge-${row}-${side}"]`);
    await marker.scrollIntoViewIfNeeded();
    const box = (await marker.boundingBox())!;
    const container = (await scroll.boundingBox())!;
    await scroll.evaluate(
      (el, diff) => {
        el.scrollLeft += diff;
      },
      box.x - (side === 'left' ? container.x + 212 + 22 : container.x + container.width - 52),
    );
    await marker.click();
    await expect(card).toHaveAccessibleName(`Tarea ${row} ${side}`);
    await expectInsideViewport(page, card);
    if (row === 9 && side === 'right') {
      await capture(page, 'tarjeta-borde');
      await card.getByRole('button', { name: 'Abrir ficha' }).click();
      const full = page.getByRole('dialog', { name: 'Detalle de tarea' });
      await expect(full).toContainText('Tarea 9 right');
      await full.getByRole('button', { name: 'Volver', exact: true }).click();
      await expect(card).toHaveAccessibleName('Tarea 9 right');
    }
    await page.keyboard.press('Escape');
    await expect(card).toHaveCount(0);
    await expect(marker).toBeFocused();
  }
  await page.keyboard.press('Escape');
  await expect(map.getByRole('heading', { name: 'Mapa del proyecto' })).toBeVisible();
});
