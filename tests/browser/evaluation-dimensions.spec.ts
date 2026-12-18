import { mobileFixture } from '../fixtures/mobile';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { preview, type PreviewServer } from 'vite';
import {
  dimensionGroup,
  dimensionToken,
  seedEvaluationDimensions,
} from '../fixtures/evaluation-dimensions';
import type { EvaluationAnnex } from '../../src/EvaluationDocument';

const origin = 'http://127.0.0.1:3118';
const base = origin + '/g/' + dimensionGroup.privateId;
const output = process.env.P2_ARTIFACT_DIR;
let directory: string;
let service: ChildProcess;
let web: PreviewServer;
let serviceLog = '';

test.beforeAll(async () => {
  test.setTimeout(240_000);
  directory = await mkdtemp(join(tmpdir(), 'bandarlog-p2-'));
  const database = await seedEvaluationDimensions(directory);
  service = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
    env: {
      ...process.env,
      PORT: '3117',
      DATA_DIR: directory,
      DATABASE_URL: '',
      APP_URL: origin,
      APP_COMPONENT: 'development',
      NODE_ENV: 'test',
      GROUP_EVALUATIONS_ENABLED: 'true',
      EVALUATION_TEMPLATES_ENABLED: 'true',
      MAIL_TRANSPORT: 'preview',
      SMTP_HOST: '',
      CONSUMPTION_METRICS: '1',
    },
  });
  service.stdout!.on('data', (data) => {
    serviceLog += data;
  });
  service.stderr!.on('data', (data) => {
    serviceLog += data;
  });
  const previous = process.env.API_PORT;
  process.env.API_PORT = '3117';
  try {
    web = await preview({ preview: { host: '127.0.0.1', port: 3118, strictPort: true } });
  } finally {
    if (previous === undefined) delete process.env.API_PORT;
    else process.env.API_PORT = previous;
  }
  try {
    await expect
      .poll(
        async () =>
          fetch(base + '/api/health').then(
            ({ status }) => status,
            () => 0,
          ),
        { timeout: 90_000 },
      )
      .toBe(200);
  } catch (cause) {
    throw Error(serviceLog, { cause });
  }
  if (output) {
    await mkdir(output, { recursive: true });
    await writeFile(
      join(output, 'mediciones-base-de-datos.json'),
      JSON.stringify(database, null, 2) + '\n',
    );
  }
});

test.afterAll(async () => {
  if (service?.exitCode === null && service.signalCode === null) {
    const exit = new Promise((resolve) => service.once('exit', resolve));
    service.kill('SIGTERM');
    await exit;
  }
  if (web) await new Promise<void>((resolve) => web.httpServer.close(() => resolve()));
  if (directory) await rm(directory, { recursive: true, force: true });
  if (output && serviceLog) {
    const metrics = serviceLog
      .split('\n')
      .filter((line) => line.startsWith('{"type":"consumption"'));
    if (metrics.length)
      await writeFile(join(output, 'operaciones-api.ndjson'), metrics.join('\n') + '\n');
  }
});

async function session(browser: Browser, person: number, width: number) {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  await context.addCookies([{ name: 'bandarlog', value: dimensionToken(person), url: origin }]);
  return context;
}

async function capture(page: Page, filename: string, fullPage = false) {
  if (output)
    await page.screenshot({
      path: join(output, filename + '.png'),
      fullPage,
      animations: 'disabled',
    });
}

async function templates(page: Page) {
  await page.goto(base + '/?view=evaluations&evaluation=templates');
}

async function history(page: Page) {
  await page.goto(base + '/?view=evaluations');
}

async function result(page: Page, title: string) {
  await page
    .locator('.evaluation-template-list li')
    .filter({ has: page.getByText(title, { exact: true }) })
    .getByRole('button', { name: 'Ver evaluación' })
    .click();
  await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
}

test('project publication, membership expansion, snapshot and draft in the running app', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const admin = await session(browser, 0, 1440);
  const page = await admin.newPage();
  await templates(page);
  await page.getByRole('combobox', { name: 'Acciones de Evaluación habitual' }).click();
  await page.getByRole('option', { name: 'Asignar evaluación' }).click();
  await page.getByLabel('Proyecto asociado').selectOption({ label: 'Campamento de verano' });
  await page.getByLabel('Último día para responder').fill('2099-06-25');
  await expect(page.getByLabel('Destinatarios')).toHaveValue('project');
  await capture(page, '01-asignacion-1440');
  await page.getByRole('button', { name: 'Revisar asignación' }).click();
  await expect(page.getByRole('region', { name: 'Previsualización' })).toContainText(
    '32 participantes únicos',
  );
  await expect(page.getByRole('region', { name: 'Previsualización' })).toContainText(
    '20 preguntas generales · Entre 20 y 155',
  );
  await expect(page.getByRole('region', { name: 'Previsualización' })).toContainText('Acogida');
  await capture(page, '02-previsualizacion-1440', true);
  await page.getByLabel('Título de la evaluación').fill('Campamento · publicación abierta');
  await page.getByRole('button', { name: 'Revisar asignación' }).click();
  await page.getByRole('button', { name: 'Publicar evaluación', exact: true }).click();
  await expect(page.getByText('Evaluación publicada.', { exact: true })).toBeVisible();

  const active = await admin.request.get(
    base + '/api/group-evaluations/manage?projectId=synthetic-project-1&status=open',
  );
  expect(active.ok()).toBeTruthy();
  const id = (await active.json()).items[0].id;
  for (const [person, questions] of [
    [1, 65],
    [2, 35],
    [3, 20],
  ]) {
    const participant = await session(browser, person, 390);
    const list = await participant.request.get(base + '/api/group-evaluations');
    expect((await list.json()).items.filter((item: { id: string }) => item.id === id)).toHaveLength(
      1,
    );
    const detail = await participant.request.get(base + '/api/group-evaluations/' + id);
    const loaded = await detail.json();
    expect(
      loaded.structure.sections.flatMap((section: { questions: unknown[] }) => section.questions),
    ).toHaveLength(questions);
    if (person === 1) {
      const survey = await participant.newPage();
      const openStart = performance.now();
      await survey.goto(base + '/');
      await survey.getByRole('button', { name: 'Evaluación pendiente' }).click();
      await expect(survey.getByRole('region', { name: /^Material ·/ }).first()).toBeVisible();
      await expect(survey.getByRole('region', { name: /^Logística ·/ }).first()).toBeVisible();
      if (output) {
        const cdp = await participant.newCDPSession(survey);
        await cdp.send('Performance.enable');
        const { metrics } = await cdp.send('Performance.getMetrics');
        await writeFile(
          join(output, 'movil.json'),
          JSON.stringify(
            {
              width: 390,
              renderMs: Math.round(performance.now() - openStart),
              metrics: metrics.filter(({ name }) =>
                ['JSHeapUsedSize', 'Nodes', 'LayoutDuration'].includes(name),
              ),
            },
            null,
            2,
          ) + '\n',
        );
        await cdp.detach();
      }
      for (const width of [320, 390, 430]) {
        await survey.setViewportSize({ width, height: 900 });
        await expect
          .poll(() => survey.evaluate(() => document.documentElement.scrollWidth))
          .toBe(width);
        await capture(survey, '03-tres-comisiones-' + width);
      }
      const organization = (scope: RegExp) =>
        survey.getByRole('region', { name: scope }).getByRole('group', { name: /Organización 01/ });
      const material = organization(/^Material ·/);
      const logistics = organization(/^Logística ·/);
      await material.getByRole('radio', { name: '5', exact: true }).check();
      await logistics.getByRole('radio', { name: '2', exact: true }).check();
      await survey.getByRole('button', { name: 'Guardar borrador' }).click();
      await expect(survey.getByText('Borrador guardado.')).toBeVisible();
      await expect(material.getByRole('radio', { name: '5', exact: true })).toBeChecked();
      await expect(logistics.getByRole('radio', { name: '2', exact: true })).toBeChecked();
      await survey.getByRole('button', { name: 'Enviar', exact: true }).click();
      await expect(survey.getByRole('alert')).toContainText('Bloques pendientes');
    }
    await participant.close();
  }
  const headers = { origin, 'X-CSRF-Token': dimensionToken(200) };
  const publication = {
    title: 'Campamento · cuestionario amplio',
    templateId: 'aa000000-0000-4000-8000-000000000002',
    templateRevision: 1,
    userIds: [],
    dueAt: new Date(Date.now() + 86_400_000).toISOString(),
    audience: { projectId: 'synthetic-project-2', recipients: 'project' },
    publicationId: randomUUID(),
  };
  const publish = () =>
    admin.request.post(base + '/api/group-evaluations', { headers, data: publication });
  const parallel = await Promise.all([publish(), publish()]);
  for (const response of parallel) {
    expect(response.status(), await response.text()).toBe(201);
    expect((await response.json()).id).toBe(publication.publicationId);
  }
  await page.goto(base + '/');
  await page.getByRole('button', { name: 'Evaluación pendiente' }).click();
  await expect(page.getByRole('heading', { name: publication.title })).toBeVisible();
  expect(await page.locator('.evaluation-question').count()).toBe(160);
  await capture(page, '04-cuestionario-amplio-1440');
  const lifecycle = base + '/api/projects/synthetic-project-2/lifecycle';
  const failed = await admin.request.post(lifecycle, {
    headers,
    data: {
      action: 'close-and-evaluate',
      evaluation: { ...publication, publicationId: randomUUID(), templateId: randomUUID() },
    },
  });
  expect(failed.status()).toBe(400);
  expect((await (await admin.request.get(lifecycle)).json()).archived).toBe(false);
  const closingId = randomUUID();
  const close = await admin.request.post(lifecycle, {
    headers: { ...headers, 'X-Mutation-ID': closingId },
    data: {
      action: 'close-and-evaluate',
      evaluation: { ...publication, publicationId: closingId },
    },
  });
  expect(close.status(), await close.text()).toBe(200);
  expect(
    (await admin.request.post(lifecycle, { headers, data: { action: 'reopen' } })).ok(),
  ).toBeTruthy();
  const detail = async (id: string) =>
    (await admin.request.get(base + '/api/group-evaluations/' + id)).json();
  expect((await detail(closingId)).paused).toBe(true);
  expect((await detail(publication.publicationId)).open).toBe(true);
  const material = base + '/api/commissions/synthetic-project-1-commission-0';
  expect(
    (await admin.request.patch(material, { headers, data: { name: 'Material renombrado' } })).ok(),
  ).toBeTruthy();
  expect((await admin.request.delete(material, { headers })).ok()).toBeTruthy();
  const historical = await detail(id);
  expect(
    historical.structure.sections.some(
      (section: { scope: { name: string } }) => section.scope.name === 'Material',
    ),
  ).toBe(true);
  await admin.close();
});

test('recovery closes the same evaluation and adds only new project members', async ({
  browser,
}) => {
  test.setTimeout(60_000);
  const admin = await session(browser, 0, 1440);
  const participant = await session(browser, 1, 390);
  const newcomer = await session(browser, 33, 390);
  const previousMember = await session(browser, 2, 390);
  const headers = { origin, 'X-CSRF-Token': dimensionToken(200) };
  const groupRoot = base + '/api';
  const projectId = 'synthetic-project-1';
  const lifecycle = groupRoot + '/projects/' + projectId + '/lifecycle';
  const title = 'Plantilla para recuperar';
  const createTemplate = await admin.request.post(groupRoot + '/evaluation-templates', {
    headers,
    data: {
      title,
      description: '',
      sections: ['project', 'commission'].map((audience) => ({
        id: randomUUID(),
        title: audience === 'project' ? 'Proyecto' : 'Comisión',
        audience,
        description: '',
        questions: [
          {
            id: randomUUID(),
            type: 'yesNo',
            label: '¿Repetimos?',
            description: '',
            required: true,
          },
        ],
      })),
    },
  });
  expect(createTemplate.status(), await createTemplate.text()).toBe(201);
  const { id: templateId } = await createTemplate.json();
  expect(
    (
      await admin.request.patch(groupRoot + '/evaluation-templates/' + templateId, {
        headers,
        data: { action: 'publish', revision: 1 },
      })
    ).ok(),
  ).toBe(true);
  const evaluationId = randomUUID();
  const close = await admin.request.post(lifecycle, {
    headers,
    data: {
      action: 'close-and-evaluate',
      evaluation: {
        title,
        templateId,
        templateRevision: 1,
        publicationId: evaluationId,
        userIds: ['synthetic-person-0', 'synthetic-person-1'],
        audience: { projectId, recipients: 'manual' },
        dueAt: new Date(Date.now() + 8_000).toISOString(),
      },
    },
  });
  expect(close.status(), await close.text()).toBe(200);
  const evaluation = groupRoot + '/group-evaluations/' + evaluationId;
  const read = async (context: typeof admin) => (await context.request.get(evaluation)).json();
  const oldAdmin = await read(admin);
  const oldParticipant = await read(participant);
  const draft = { [oldAdmin.structure.sections[0].questions[0].id]: false };
  const submission = Object.fromEntries(
    oldParticipant.structure.sections.flatMap((section: { questions: { id: string }[] }) =>
      section.questions.map(({ id }) => [id, true]),
    ),
  );
  expect(
    (
      await admin.request.put(evaluation + '/response', {
        headers,
        data: { action: 'draft', revision: 0, answers: draft },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await participant.request.put(evaluation + '/response', {
        headers: { origin, 'X-CSRF-Token': dimensionToken(201) },
        data: { action: 'submission', revision: 0, answers: submission },
      })
    ).ok(),
  ).toBe(true);
  const submitted = await read(participant);
  expect((await admin.request.post(lifecycle, { headers, data: { action: 'reopen' } })).ok()).toBe(
    true,
  );
  const previewPath = lifecycle + '/recovery?templateId=' + templateId;
  const preview = async () => {
    const response = await admin.request.get(previewPath);
    expect(response.status(), await response.text()).toBe(200);
    return (await response.json()).recovery;
  };
  expect((await previousMember.request.get(previewPath)).status()).toBe(403);
  const before = await preview();
  expect(before.participants).toEqual([]);
  const commission = await admin.request.post(groupRoot + '/commissions', {
    headers,
    data: {
      name: 'Comisión recién creada',
      projectId,
      members: [{ userId: 'synthetic-person-33', role: 'scouter' }],
    },
  });
  expect(commission.status(), await commission.text()).toBe(201);
  const command = { action: 'close-and-recover', templateId, evaluationId };
  expect(
    (
      await admin.request.post(lifecycle, { headers, data: { ...command, review: before.review } })
    ).status(),
  ).toBe(409);
  expect((await (await admin.request.get(lifecycle)).json()).archived).toBe(false);
  await expect.poll(async () => (await preview()).expired, { timeout: 15_000 }).toBe(true);
  const review = await preview();
  expect(review.participants).toEqual([
    expect.objectContaining({
      id: 'synthetic-person-33',
      scopes: ['General', 'Comisión recién creada'],
      questions: 2,
    }),
  ]);
  expect(review.existing).toBe(2);
  const page = await admin.newPage();
  await page.goto(base + '/?view=project&project=' + projectId);
  await page.getByRole('button', { name: 'Ajustes del proyecto' }).click();
  await page.getByRole('button', { name: 'Cerrar y evaluar', exact: true }).click();
  await page.getByRole('button', { name: 'Seleccionar ' + title, exact: true }).click();
  await expect(page.getByRole('region', { name: 'Vista previa de recuperación' })).toContainText(
    'General, Comisión recién creada',
  );
  await expect(page.getByLabel('Nueva fecha límite')).toBeVisible();
  await page.getByRole('button', { name: 'Crear nueva', exact: true }).click();
  await expect(page.getByLabel('Título de la evaluación')).toBeVisible();
  expect(
    (
      await admin.request.post(lifecycle, { headers, data: { ...command, review: review.review } })
    ).status(),
  ).toBe(400);
  const recovery = () =>
    admin.request.post(lifecycle, {
      headers: { ...headers, 'X-Mutation-ID': mutation },
      data: { ...command, review: review.review, dueAt: newDue },
    });
  const mutation = randomUUID();
  const newDue = new Date(Date.now() + 86_400_000).toISOString();
  for (const response of await Promise.all([recovery(), recovery()])) {
    expect(response.status(), await response.text()).toBe(200);
    expect(await response.json()).toEqual({ archived: true, evaluationId });
  }
  expect(await read(admin)).toMatchObject({
    answers: draft,
    revision: 1,
    structure: oldAdmin.structure,
    open: true,
  });
  expect(await read(participant)).toMatchObject({
    answers: submission,
    submittedAt: submitted.submittedAt,
    structure: oldParticipant.structure,
  });
  const assigned = await read(newcomer);
  expect(
    assigned.structure.sections.map(({ scope }: { scope: { name: string } }) => scope.name),
  ).toEqual(['General', 'Comisión recién creada']);
  expect(assigned.answers).toEqual({});
  expect((await previousMember.request.get(evaluation)).status()).toBe(404);
  const history = await (await admin.request.get(lifecycle)).json();
  expect(
    history.lifecycle
      .filter(({ kind }: { kind: string }) => kind === 'closed')
      .map(({ evaluations }: { evaluations: string[] }) => evaluations),
  ).toEqual([[title], [title]]);
  for (const context of [admin, participant, newcomer, previousMember]) await context.close();
});

test('results, audited annex and complete PDFs rendered by Chromium', async ({ browser }) => {
  test.setTimeout(180_000);
  const context = await session(browser, 0, 1280);
  const page = await context.newPage();
  const csrf = dimensionToken(200);
  const headers = { origin, 'X-CSRF-Token': csrf };
  const metrics = [];

  for (const [index, title, filename] of [
    [101, 'Evaluación habitual', 'habitual'],
    [102, 'Evaluación de estrés', 'estres'],
    [103, 'Evaluación de respuestas extensas', 'respuestas-extensas'],
  ] as const) {
    const id = 'aa000000-0000-4000-8000-' + String(index).padStart(12, '0');
    const start = performance.now();
    const response = await context.request.get(base + '/api/group-evaluations/manage/' + id);
    expect(response.ok()).toBeTruthy();
    const responseBytes = (await response.body()).length;
    const apiMs = Math.round(performance.now() - start);
    const report = await response.json();
    const annexResponse = await context.request.post(
      base + '/api/group-evaluations/manage/' + id + '/annex',
      { headers, data: {} },
    );
    expect(annexResponse.ok()).toBeTruthy();
    const annex: EvaluationAnnex = (await annexResponse.json()).answers;
    if (index === 101) {
      expect(annex).toHaveLength(28);
      expect(annex.some((a) => a.name === 'Persona ficticia 08')).toBe(false);
    }
    const expected = new Map(
      annex.flatMap(({ answers }, index) =>
        Object.entries(answers).map(([question, answer]) => [
          `P${String(index + 1).padStart(2, '0')}|${question}`,
          JSON.stringify(answer),
        ]),
      ),
    );
    await history(page);
    await result(page, title);
    if (index === 101) {
      await expect(page.getByText('28 de 32 participantes')).toBeVisible();
      await capture(page, '05-resultados-generales-1280', true);
      await page.getByRole('button', { name: 'Comparar comisiones' }).click();
      await expect(
        page.getByRole('region', { name: 'Comparativa entre comisiones' }),
      ).toBeVisible();
      await page
        .getByRole('navigation', { name: 'Ámbitos de resultados' })
        .getByRole('button', { name: /Material/ })
        .click();
      await expect(page.getByRole('heading', { name: 'Material', exact: true })).toBeVisible();
      await expect(page.getByLabel('Conclusiones de Coordinación')).toHaveValue(
        'Revisar el inventario entre dos personas.',
      );
      await capture(page, '06-resultados-material-1280', true);
    }
    if (index === 102) {
      const material = page
        .getByRole('navigation', { name: 'Ámbitos de resultados' })
        .getByRole('button', { name: /Material/ });
      await expect(material).toContainText('80 / 80 participantes');
      await material.click();
      await capture(page, '07-comision-80-participantes-1280', true);
    }
    await page.getByRole('button', { name: 'Exportar PDF consolidado' }).click();
    await expect(page.getByRole('heading', { name: 'Resumen ejecutivo' })).toBeVisible({
      timeout: 20_000,
    });
    if (index === 101 || index === 102) {
      const material = page.getByRole('region', { name: 'Comisión Material' });
      await expect(
        material.getByRole('list', { name: 'Personas asignadas a Material' }),
      ).toHaveCount(0);
      await expect(material.locator('.commission-icon')).toBeVisible();
      await expect(material.getByRole('heading', { name: 'Respuestas abiertas' })).toBeVisible();
      if (output) {
        await material.locator('.evaluation-print-commission-cover').screenshot({
          path: join(output, '08-portada-material-' + (index === 102 ? '80' : 'habitual') + '.png'),
          animations: 'disabled',
        });
      }
    }
    await page.emulateMedia({ media: 'print' });
    const themedHeaders = page.locator('.evaluation-print .evaluation-document-header-themed');
    const printedHeaders = await themedHeaders.evaluateAll((elements) =>
      elements.map((element) => ({
        name: element.querySelector('.evaluation-document-group')?.textContent,
        bands: getComputedStyle(element, '::before').backgroundImage,
      })),
    );
    expect(printedHeaders).toHaveLength(
      1 +
        report.summary.scopes.filter(
          ({ id, assigned }: { id: string | null; assigned: number }) =>
            id !== null && assigned > 0,
        ).length,
    );
    for (const header of printedHeaders) {
      expect(header.name).toBe('Grupo Scout de Pruebas');
      expect(header.bands).toMatch(/135deg.*rgb\(39, 108, 174\).*rgb\(247, 201, 72\)/);
    }
    await expect(page.locator('.evaluation-print [data-person]')).toHaveCount(0);
    const pdfStart = performance.now();
    const path = join(output ?? directory, filename + '.pdf');
    await page.pdf({ path, preferCSSPageSize: true, printBackground: true });
    const pdfMs = Math.round(performance.now() - pdfStart);
    const info = execFileSync('pdfinfo', [path], { encoding: 'utf8' });
    const raw = execFileSync('pdftotext', ['-raw', path, '-'], { encoding: 'utf8' });
    const lines = raw
      .replaceAll('\f', '\n')
      .split('\n')
      .map((line) => line.trim().replace(/\s+/g, ' '));
    // Poppler's raw order can emit the decorated header after the page body.
    const coverLabels = new Set(
      await page
        .locator(
          '.evaluation-print :is(.evaluation-print-commission-heading h2, .evaluation-print-commission-heading p, .evaluation-document-group)',
        )
        .allTextContents(),
    );
    const text = lines
      .filter((line) => line && !coverLabels.has(line) && !/^\d+ \/ \d+$/.test(line))
      .join(' ')
      .replaceAll('Bandarlog Grupo Scout de Pruebas ', '');
    expect(raw).not.toMatch(/Persona ficticia|P0[1-9]\b|Anexo de respuestas/);
    const destinations = execFileSync('pdfinfo', ['-dests', path], { encoding: 'utf8' });
    expect(destinations).toContain('-results');
    expect(destinations).not.toContain('-matrix');
    expect(destinations).toContain('-open');
    expect(destinations).toContain('-commission-0');
    for (const answer of expected.values()) {
      if (!/^"R\d+A\d+S\d+Q\d+ /.test(answer)) continue;
      const literal: string = JSON.parse(answer);
      const marker = literal.split(' ')[0];
      expect(text, marker).toContain(literal);
      expect(text.split(marker).length - 1, marker).toBe(literal.includes('Fin ' + marker) ? 2 : 1);
    }
    const pages = Number(info.match(/^Pages:\s+(\d+)/m)?.[1]);
    expect(pages).toBeGreaterThan(0);
    metrics.push({
      filename,
      pages,
      answers: expected.size,
      apiBytes: responseBytes,
      annexBytes: (await annexResponse.body()).length,
      apiMs,
      pdfMs,
      questions: Object.keys(report.summary.questions).length,
    });
    await page.emulateMedia({ media: 'screen' });
  }

  const anonymousId = 'aa000000-0000-4000-8000-000000000202';
  const anonymous = await (
    await context.request.get(base + '/api/group-evaluations/manage/' + anonymousId)
  ).json();
  expect(anonymous.summary.assigned).toBe(96);
  expect(
    anonymous.summary.scopes.every((scope: { submitted: unknown }) => scope.submitted === null),
  ).toBe(true);
  expect(JSON.stringify(anonymous.summary)).not.toContain('Persona ficticia');
  expect(
    (
      await context.request.post(base + '/api/group-evaluations/manage/' + anonymousId + '/annex', {
        headers,
        data: {},
      })
    ).status(),
  ).toBe(404);
  if (output)
    await writeFile(join(output, 'mediciones.json'), JSON.stringify(metrics, null, 2) + '\n');
  await context.close();
});

test('same historical PDF workload before and after the compact layout', async ({ browser }) => {
  const baseline = process.env.P2_BASELINE_DIST;
  test.skip(
    !baseline || !output,
    'Set P2_BASELINE_DIST and P2_ARTIFACT_DIR for the comparative render',
  );
  test.setTimeout(180_000);
  async function benchmark(option: string, version: string) {
    const context = await session(browser, 0, 1440);
    const page = await context.newPage();
    if (version === 'compacto') {
      await history(page);
      await result(page, 'Control histórico de rendimiento');
    } else {
      await page.goto(base + '/?view=projects');
      await page.getByRole('button', { name: 'Plantillas de evaluación' }).click();
      await page.getByRole('combobox', { name: 'Opciones de plantillas' }).click();
      await page.getByRole('option', { name: 'Histórico y resultados' }).click();
      await page
        .getByRole('combobox', { name: 'Opciones de Control histórico de rendimiento' })
        .click();
      await page.getByRole('option', { name: 'Ver resultados' }).click();
      await page.getByRole('combobox', { name: 'Opciones del informe' }).click();
      page.once('dialog', (dialog) => dialog.accept());
    }
    const start = performance.now();
    if (version === 'compacto')
      await page.getByRole('button', { name: 'Exportar PDF consolidado' }).click();
    else await page.getByRole('option', { name: option }).click();
    await page.getByRole('button', { name: 'Imprimir o guardar PDF' }).waitFor();
    await page.emulateMedia({ media: 'print' });
    const path = join(directory, 'control-' + version + '.pdf');
    const pdf = await page.pdf({ path, preferCSSPageSize: true, printBackground: true });
    const ms = Math.round(performance.now() - start);
    const info = execFileSync('pdfinfo', [path], { encoding: 'utf8' });
    const cdp = await context.newCDPSession(page);
    await cdp.send('Performance.enable');
    const { metrics } = await cdp.send('Performance.getMetrics');
    const heapBytes = metrics.find(({ name }) => name === 'JSHeapUsedSize')?.value;
    await context.close();
    return {
      version,
      pages: Number(info.match(/^Pages:\s+(\d+)/m)?.[1]),
      bytes: pdf.length,
      ms,
      heapBytes,
    };
  }
  const compact = await benchmark('Vista previa y PDF', 'compacto');
  await new Promise<void>((resolve) => web.httpServer.close(() => resolve()));
  process.env.API_PORT = '3117';
  try {
    web = await preview({
      build: { outDir: baseline },
      preview: { host: '127.0.0.1', port: 3118, strictPort: true },
    });
  } finally {
    delete process.env.API_PORT;
  }
  const previous = await benchmark('PDF con anexo identificado', 'anterior');
  expect(compact.pages).toBeLessThan(previous.pages);
  await writeFile(
    join(output!, 'comparativa-pdf.json'),
    JSON.stringify([previous, compact], null, 2) + '\n',
  );
});

test('PDF shows only the latest closed figures, including reopened and collective evaluations', async ({
  page,
}) => {
  const fixture = mobileFixture(1);
  fixture.user.role = 'admin';
  fixture.user.onboardingCompletedAt = '2026-01-01T00:00:00Z';
  test.setTimeout(90000);
  const cases = [
    [5, 5],
    [25, 25],
    [60, 60],
    [1, 1],
    [0, 5],
    [15, 20],
    [18, 20],
  ];
  let assigned = 0,
    submitted = 0;
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/me')
      return route.fulfill({
        json: {
          user: fixture.user,
          csrf: 'test',
          groupEvaluationsEnabled: true,
          evaluationTemplatesEnabled: true,
        },
      });
    if (path === '/api/data') return route.fulfill({ json: fixture.summary() });
    if (path === '/api/tutorial')
      return route.fulfill({ json: { events: { tutorial_skipped: '2026-01-01T00:00:00Z' } } });
    if (path.endsWith('/manage/sample'))
      return route.fulfill({
        json: {
          title: 'Balance de ronda',
          templateRevision: 1,
          responseMode: assigned === 1 ? 'collective' : 'identified',
          participation: { assigned, submitted: assigned === 20 ? 18 : submitted },
          open: submitted === 15,
          frozenAt: submitted === 15 ? '2026-01-01T12:00:00Z' : null,
          dueAt: '2099-12-01T12:00:00Z',
          cutoff: '2026-01-01T12:00:00Z',
          structure: {
            sections: [
              {
                id: 's',
                title: 'General',
                questions: [{ id: 'q', label: '¿Qué conservarías?', type: 'longText' }],
              },
            ],
          },
          summary: {
            assigned,
            submitted,
            questions: { q: { answered: submitted, distribution: [] } },
            openAnswers: { q: Array.from({ length: submitted }, (_, i) => 'Propuesta ' + (i + 1)) },
          },
        },
      });
    return route.fulfill({ json: {} });
  });
  for ([submitted, assigned] of cases) {
    await page.goto('/?view=evaluations&evaluation=sample');
    await page.getByRole('button', { name: 'Exportar PDF consolidado' }).click();
    await page.emulateMedia({ media: 'print' });
    const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
    const text = execFileSync('pdftotext', ['-', '-'], { input: pdf, encoding: 'utf8' }).replace(
      /\s+/g,
      ' ',
    );
    expect(text).toContain(submitted + ' de ' + assigned + ' participantes');
    expect(text.match(/Propuesta \d+/g) ?? []).toHaveLength(submitted);
    expect(text).not.toMatch(/P0\d|Anexo de respuestas|2099/);
    await page.emulateMedia({ media: 'screen' });
  }
});
