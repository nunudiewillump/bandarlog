import { randomUUID } from 'node:crypto';
import { publicInfo } from '../shared/public-info';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
let processChild: ChildProcess, dir: string;
const origin = 'http://127.0.0.1:3111';
type Session = { base: string; cookie: string; csrf: string; userId: string };
async function call(path: string, method = 'GET', body?: any, session?: Session, form = false) {
  const response = await fetch(origin + (session?.base || '') + path, {
    method,
    redirect: 'manual',
    headers: {
      ...(body
        ? { 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json' }
        : {}),
      ...(method !== 'GET' ? { Origin: origin } : {}),
      ...(session ? { Cookie: session.cookie, 'X-CSRF-Token': session.csrf } : {}),
    },
    body: body ? (form ? new URLSearchParams(body).toString() : JSON.stringify(body)) : undefined,
  });
  const raw = await response.text();
  let data: any = raw;
  try {
    data = JSON.parse(raw);
  } catch {}
  return { status: response.status, body: data, headers: response.headers };
}
async function createGroup(name: string, email = 'same-owner@example.test') {
  const requested = await call(
    '/crear-grupo',
    'POST',
    {
      groupName: name,
      name: 'Persona administradora',
      email,
      colorPrimary: '#276cae',
      colorSecondary: '#f7c948',
      terms: 'accepted',
    },
    undefined,
    true,
  );
  assert.equal(requested.status, 202);
  const pendingMail = (await call('/api/dev/platform-mail')).body;
  assert.ok(
    !pendingMail.some(
      (m: any) => m.email === email && m.subject.includes('aprobado') && m.body.includes(name),
    ),
  );
  const ownerMail = pendingMail
    .filter((m: any) => m.email === publicInfo.registrations && m.body.includes(name))
    .at(-1);
  const ownerToken = new URL(ownerMail.body.match(/^https?:\/\/\S+$/m)[0]).searchParams.get(
    'token',
  );
  assert.equal(
    (await call('/confirmar-grupo', 'POST', { token: ownerToken }, undefined, true)).status,
    400,
    'owner token cannot activate a group',
  );
  assert.equal((await call('/aprobar-grupo?token=' + ownerToken)).status, 200);
  assert.equal(
    (
      await call(
        '/aprobar-grupo',
        'POST',
        { token: ownerToken, decision: 'approve' },
        undefined,
        true,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await call(
        '/aprobar-grupo',
        'POST',
        { token: ownerToken, decision: 'approve' },
        undefined,
        true,
      )
    ).status,
    409,
  );
  const outbox = (await call('/api/dev/platform-mail')).body;
  const mail = outbox
    .filter((m: any) => m.email === email && m.subject.includes('aprobado'))
    .at(-1);
  const token = new URL(mail.body.match(/^https?:\/\/\S+$/m)[0]).searchParams.get('token');
  const opened = await call('/confirmar-grupo?token=' + token);
  assert.equal(opened.status, 200);
  const confirmed = await call('/confirmar-grupo', 'POST', { token }, undefined, true);
  assert.equal(confirmed.status, 303);
  assert.equal((await call('/confirmar-grupo', 'POST', { token }, undefined, true)).status, 400);
  const base = confirmed.headers.get('location')!.replace(/\/$/, '');
  assert.match(base, /^\/g\/[a-f0-9]{32}$/);
  const cookie = confirmed.headers.get('set-cookie')!.split(';')[0];
  assert.ok(confirmed.headers.get('set-cookie')!.includes('Path=' + base));
  const session: Session = { base, cookie, csrf: '', userId: '' };
  const me = await call('/api/me', 'GET', undefined, session);
  assert.equal(me.status, 200);
  session.csrf = me.body.csrf;
  session.userId = me.body.user.id;
  assert.equal(me.body.group.name, name);
  assert.equal(me.body.user.role, 'admin');
  assert.equal(JSON.parse(me.body.user.preferences).foundingAdmin, true);
  assert.equal(me.body.group.plan, 'free');
  return session;
}
before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'bandarlog-groups-api-'));
  processChild = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
    env: {
      ...process.env,
      PORT: '3111',
      APP_URL: origin,
      DATA_DIR: dir,
      NODE_ENV: 'test',
      DATABASE_URL: '',
      MAIL_TRANSPORT: 'preview',
      EVALUATION_TEMPLATES_ENABLED: 'true',
      GROUP_EVALUATIONS_ENABLED: 'true',
      PRODUCT_FEEDBACK_ENABLED: 'true',
      SMTP_HOST: '',
      GOOGLE_LOGIN_CLIENT_ID: '',
      GOOGLE_LOGIN_CLIENT_SECRET: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  processChild.stdout?.on('data', (x) => (log += x));
  processChild.stderr?.on('data', (x) => (log += x));
  for (let n = 0; n < 900; n++) {
    try {
      if ((await fetch(origin + '/api/health')).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw Error(log);
});
after(async () => {
  if (processChild && processChild.exitCode === null && processChild.signalCode === null) {
    processChild.kill('SIGTERM');
    await new Promise((r) => processChild.once('exit', r));
  }
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('public home and policies need no login, signup verifies email, and billing cannot charge', async () => {
  const home = await call('/');
  assert.equal(home.status, 200);
  assert.match(home.body, /Menos lío/);
  assert.match((await call('/?utm_source=example')).body, /Menos lío/);
  assert.ok(!home.headers.get('set-cookie'));
  for (const path of [
    '/presentacion',
    '/privacidad',
    '/condiciones',
    '/crear-grupo',
    '/suscripcion-demo',
  ])
    assert.equal((await call(path)).status, 200, path);
  assert.match((await call('/privacidad')).body, /Dabi Arguiñena Giménez/);
  assert.match((await call('/privacidad')).body, /hello@bandarlog.app/);
  const demo = (await call('/suscripcion-demo')).body;
  assert.match(demo, /No se realizan cobros/);
  assert.ok(!demo.includes('stripe.com'));
  assert.equal((await call('/suscripcion-demo', 'POST', { plan: 'paid' })).status, 404);
  const forbidden = await fetch(origin + '/crear-grupo', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Origin: 'https://other.example',
    },
    body: 'groupName=Invalid',
  });
  assert.equal(forbidden.status, 403);
  assert.equal(
    (
      await call(
        '/crear-grupo',
        'POST',
        { groupName: 'No', name: 'No', email: 'not-an-email', terms: 'accepted' },
        undefined,
        true,
      )
    ).status,
    400,
  );
  assert.equal((await call('/g/unknown/api/health')).status, 404);
  assert.equal((await call('/api/data')).status, 401);
});

test('independent groups can share an owner email without sharing sessions, roles, work, mail or metrics', async () => {
  const a = await createGroup('Grupo A'),
    b = await createGroup('Grupo B');
  assert.notEqual(a.base, b.base);
  const encoded = '/g/%' + a.base.charCodeAt(3).toString(16) + a.base.slice(4);
  const canonical = await call(encoded + '/api/me');
  assert.equal(canonical.status, 308);
  assert.equal(canonical.headers.get('location'), a.base + '/api/me');
  assert.equal((await call(encoded + '/api/profile', 'POST', { name: 'No' })).status, 400);

  assert.notEqual(a.userId, b.userId);
  assert.equal((await call('/api/me', 'GET', undefined, { ...b, cookie: a.cookie })).status, 401);
  for (const session of [a, b]) {
    const data = (await call('/api/data', 'GET', undefined, session)).body;
    assert.equal(data.users.length, 1);
    assert.equal(data.projects.length, 0);
    assert.equal(data.commissions.length, 0);
    assert.equal(data.tasks.length, 0);
    assert.equal(data.users[0].id, session.userId);
  }
  const project = await call(
    '/api/projects',
    'POST',
    { name: 'Campamento A', type: 'camp', starts: '2027-01-01', ends: '2027-01-07' },
    a,
  );
  assert.equal(project.status, 201);
  const commission = await call(
    '/api/commissions',
    'POST',
    {
      name: 'Material',
      projectId: project.body.id,
      members: [{ userId: a.userId, role: 'responsible' }],
    },
    a,
  );
  assert.equal(commission.status, 201);
  const task = await call(
    '/api/tasks',
    'POST',
    {
      title: 'Preparar material',
      description: 'Solo grupo A',
      commissionId: commission.body.id,
      due: '2027-01-05T21:59:59Z',
      responsibleIds: [a.userId],
    },
    a,
  );
  assert.equal(task.status, 201);
  for (let i = 0; i < 8; i++)
    assert.equal(
      (await call('/api/tasks/' + task.body.id + '/comments', 'POST', { body: 'Page ' + i }, a))
        .status,
      201,
    );
  const firstPage = await call('/api/activity?limit=3&taskId=' + task.body.id, 'GET', undefined, a);
  assert.equal(firstPage.status, 200);
  assert.equal(firstPage.body.items.length, 3);
  assert.ok(firstPage.body.nextCursor);
  const secondPage = await call(
    '/api/activity?limit=3&taskId=' +
      task.body.id +
      '&cursor=' +
      encodeURIComponent(firstPage.body.nextCursor),
    'GET',
    undefined,
    a,
  );
  assert.equal(secondPage.status, 200);
  assert.equal(
    new Set([...firstPage.body.items, ...secondPage.body.items].map((item: any) => item.id)).size,
    6,
  );
  assert.equal(
    (await call('/api/activity?taskId=' + task.body.id, 'GET', undefined, b)).body.items.length,
    0,
  );
  assert.equal(
    (
      await call(
        '/api/activity?limit=3&taskId=' +
          task.body.id +
          '&cursor=' +
          encodeURIComponent(firstPage.body.nextCursor),
        'GET',
        undefined,
        b,
      )
    ).status,
    400,
  );
  assert.equal((await call('/api/activity?limit=101', 'GET', undefined, a)).status, 400);

  assert.equal(
    (await call('/api/commissions/' + commission.body.id, 'PATCH', { name: 'No' }, b)).status,
    404,
  );
  assert.equal(
    (await call('/api/tasks/' + task.body.id, 'PATCH', { status: 'done' }, b)).status,
    404,
  );
  assert.equal(
    (
      await call(
        '/api/commissions',
        'POST',
        {
          name: 'No',
          projectId: project.body.id,
          members: [{ userId: b.userId, role: 'responsible' }],
        },
        b,
      )
    ).status,
    400,
  );
  assert.equal(
    (await call('/api/users/' + a.userId + '/role', 'PATCH', { role: 'member' }, b)).status,
    404,
  );
  assert.equal((await call('/api/notifications', 'GET', undefined, b)).body.length, 0);
  const mail = (await call('/api/notifications', 'GET', undefined, a)).body;
  assert.ok(mail.length > 0);
  assert.ok(mail.every((m: any) => m.email === 'same-owner@example.test'));
  assert.equal((await call('/api/data', 'GET', undefined, b)).body.tasks.length, 0);
  const completed = await call('/api/tasks/' + task.body.id, 'PATCH', { status: 'done' }, a);
  assert.equal(completed.status, 200);
  const manifest = (await call('/manifest.webmanifest', 'GET', undefined, a)).body;
  assert.equal(manifest.scope, a.base + '/');
  assert.equal(manifest.start_url, a.base + '/');
  const settings = await call(
    '/api/group',
    'PATCH',
    { name: 'Grupo A nuevo', colorPrimary: '#ff0000', colorSecondary: '#0000ff' },
    a,
  );
  assert.equal(settings.status, 200);
  assert.equal((await call('/api/group', 'GET', undefined, b)).body.name, 'Grupo B');
  assert.equal((await call('/api/group', 'GET', undefined, a)).body.name, 'Grupo A nuevo');
  assert.equal(
    (
      await call(
        '/api/group',
        'PATCH',
        { name: 'No plan', colorPrimary: '#000000', colorSecondary: '#ffffff', plan: 'paid' },
        a,
      )
    ).status,
    400,
  );
  assert.equal((await call('/api/profile', 'PATCH', { adminGuideCompleted: true }, a)).status, 200);
  assert.equal(JSON.parse((await call('/api/me', 'GET', undefined, a)).body.user.preferences).adminGuideCompleted, true);
  assert.equal(JSON.parse((await call('/api/me', 'GET', undefined, b)).body.user.preferences).adminGuideCompleted ?? false, false);
  assert.equal((await call('/api/profile', 'PATCH', { adminGuideCompleted: false }, a)).status, 200);
  assert.equal((await call('/api/profile', 'PATCH', { notifications: true, foundingAdmin: false }, a)).status, 200);
  assert.equal(JSON.parse((await call('/api/me', 'GET', undefined, a)).body.user.preferences).foundingAdmin, true);
  const owner = (await call('/api/me', 'GET', undefined, a)).body.user;
  assert.equal((await call('/api/onboarding', 'POST', { name: owner.name }, a)).status, 200);
  await call('/api/tutorial', 'POST', { action: 'shown' }, a);
  assert.equal((await call('/api/tutorial/stats', 'GET', undefined, a)).body.shown, 1);
  assert.equal((await call('/api/tutorial/stats', 'GET', undefined, b)).body.shown, 0);
  await assertWelcomeIsolation(a, b);
  assert.equal(
    (
      await call(
        '/api/group',
        'PATCH',
        { name: 'No', colorPrimary: 'red', colorSecondary: '#000000' },
        a,
      )
    ).status,
    400,
  );
  const otherProject = await call(
    '/api/projects',
    'POST',
    { name: 'Proyecto B', starts: '2027-01-01', ends: '2027-12-31' },
    b,
  );
  const otherCommission = await call(
    '/api/commissions',
    'POST',
    {
      name: 'Equipo B',
      projectId: otherProject.body.id,
      members: [{ userId: b.userId, role: 'responsible' }],
    },
    b,
  );
  for (const path of ['planning', 'meetings']) {
    const retired = `/api/projects/${project.body.id}/${path}`;
    assert.equal((await call(retired, 'GET', undefined, a)).status, 404);
    assert.equal((await call(retired, 'POST', {}, a)).status, 404);
  }
  for (const [session, cid, role] of [
    [a, commission.body.id, 'scouter'],
    [b, otherCommission.body.id, 'responsible'],
  ] as const) {
    assert.equal(
      (
        await call(
          '/api/invitations',
          'POST',
          { commissionId: cid, email: 'shared-member@example.test', role },
          session,
        )
      ).status,
      201,
    );
  }
  const inviteToken = async (session: Session) => {
    const mails = (await call('/api/dev/mail', 'GET', undefined, session)).body;
    const mail = mails.find((m: any) => m.email === 'shared-member@example.test');
    const link = new URL(mail.body.match(/^https?:\/\/\S+$/m)[0]);
    assert.equal(link.pathname, session.base + '/');
    return link.searchParams.get('token');
  };
  const tokenA = await inviteToken(a),
    tokenB = await inviteToken(b);
  assert.equal((await call('/api/auth/verify', 'POST', { token: tokenA }, b)).status, 400);
  const memberSessions: Session[] = [];
  for (const [session, token] of [
    [a, tokenA],
    [b, tokenB],
  ] as const) {
    const accepted = await call('/api/auth/verify', 'POST', { token }, session);
    assert.equal(accepted.status, 200);
    const member = {
      ...session,
      cookie: accepted.headers.get('set-cookie')!.split(';')[0],
      csrf: '',
      userId: '',
    };
    const me = (await call('/api/me', 'GET', undefined, member)).body;
    member.csrf = me.csrf;
    member.userId = me.user.id;
    assert.equal(me.user.role, 'member');
    assert.equal(
      (
        await call(
          '/api/group',
          'PATCH',
          { name: 'No', colorPrimary: '#000000', colorSecondary: '#ffffff' },
          member,
        )
      ).status,
      403,
    );
    memberSessions.push(member);
  }
  assert.notEqual(memberSessions[0].userId, memberSessions[1].userId);
  assert.equal(
    (
      await call(
        '/api/commissions/' + commission.body.id,
        'PATCH',
        { description: 'No' },
        memberSessions[0],
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await call(
        '/api/commissions/' + otherCommission.body.id,
        'PATCH',
        { description: 'Responsable de B' },
        memberSessions[1],
      )
    ).status,
    200,
  );
});

test('only the owner review link can authorize activation; rejection creates no account', async () => {
  const email = 'rejected-request@example.test';
  assert.equal(
    (
      await call(
        '/crear-grupo',
        'POST',
        { groupName: 'Grupo no autorizado', name: 'Solicitante', email, terms: 'accepted' },
        undefined,
        true,
      )
    ).status,
    202,
  );
  const mails = (await call('/api/dev/platform-mail')).body;
  assert.ok(!mails.some((m: any) => m.email === email));
  const ownerMail = mails
    .filter((m: any) => m.email === publicInfo.registrations && m.body.includes('Grupo no autorizado'))
    .at(-1);
  const token = new URL(ownerMail.body.match(/^https?:\/\/\S+$/m)[0]).searchParams.get('token');
  assert.equal(
    (
      await call(
        '/aprobar-grupo',
        'POST',
        { token: '0'.repeat(64), decision: 'approve' },
        undefined,
        true,
      )
    ).status,
    409,
  );
  assert.equal((await call('/confirmar-grupo', 'POST', { token }, undefined, true)).status, 400);
  assert.equal(
    (await call('/aprobar-grupo', 'POST', { token, decision: 'reject' }, undefined, true)).status,
    200,
  );
  assert.equal(
    (await call('/aprobar-grupo', 'POST', { token, decision: 'approve' }, undefined, true)).status,
    409,
  );
  assert.equal((await call('/confirmar-grupo', 'POST', { token }, undefined, true)).status, 400);
  const last = (await call('/api/dev/platform-mail')).body.filter((m: any) => m.email === email);
  assert.equal(last.length, 1);
  assert.ok(!last[0].body.includes('/confirmar-grupo'));
});

test('root resumes valid legacy and private-group sessions without granting access from a navigation hint', async () => {
  const group = await createGroup('Grupo recordado', 'remembered@example.test');
  const me = await call('/api/me', 'GET', undefined, group);
  const hintCookie = me.headers
    .getSetCookie()
    .find((value) => value.startsWith('bandarlog_entry='))!;
  assert.ok(hintCookie.includes('HttpOnly'));
  assert.match(hintCookie, /Path=\/(?:;|$)/);
  const hint = hintCookie.split(';')[0];
  const rootSession = { ...group, base: '', cookie: hint };
  const resumed = await call('/', 'GET', undefined, rootSession);
  assert.equal(resumed.status, 303);
  assert.equal(resumed.headers.get('location'), group.base + '/');
  assert.match(resumed.headers.get('cache-control')!, /no-store/);
  assert.match(resumed.headers.get('vary')!, /Cookie/);
  assert.equal(
    (await call('/api/me', 'GET', undefined, { ...group, cookie: hint })).status,
    401,
    'navigation hint is never an API credential',
  );
  assert.equal((await call('/privacidad', 'GET', undefined, rootSession)).status, 200);
  const loggedOut = await call(
    '/api/logout',
    'POST',
    {},
    { ...group, cookie: group.cookie + '; ' + hint },
  );
  assert.equal(loggedOut.status, 200);
  assert.equal(
    (await call('/', 'GET', undefined, rootSession)).status,
    200,
    'revoked session returns the public landing',
  );

  const challenge = await call('/api/auth/code/request', 'POST', { email: 'alex@example.test' });
  assert.equal(challenge.status, 200);
  const mail = (await call('/api/dev/mail')).body
    .filter((m: any) => m.email === 'alex@example.test' && /\b\d{6}\b/.test(m.body))
    .at(-1);
  const verified = await call('/api/auth/code/verify', 'POST', {
    challengeId: challenge.body.challengeId,
    code: mail.body.match(/\b(\d{6})\b/)[1],
  });
  assert.equal(verified.status, 200);
  const legacyCookie = verified.headers
    .getSetCookie()
    .find((value) => value.startsWith('bandarlog='))!
    .split(';')[0];
  const oldInstall = { base: '', cookie: legacyCookie, csrf: '', userId: '' };
  const legacyRoot = await call('/', 'GET', undefined, oldInstall);
  assert.equal(legacyRoot.status, 303);
  const canonical =
    '/g/' + (await call('/api/me', 'GET', undefined, oldInstall)).body.group.privateId + '/';
  assert.equal(legacyRoot.headers.get('location'), canonical);
  assert.equal(
    (await call('/acceso?task=kept&action=done', 'GET', undefined, oldInstall)).headers.get(
      'location',
    ),
    canonical + '?task=kept&action=done',
  );
  assert.equal(
    (await call('/?view=camp&project=kept', 'GET', undefined, oldInstall)).headers.get('location'),
    canonical + '?view=camp&project=kept',
  );
  const scoped = { ...oldInstall, base: canonical.slice(0, -1) };
  assert.equal(
    (await call('/api/me', 'GET', undefined, scoped)).body.user.email,
    'alex@example.test',
  );
  assert.match(
    (await call('/offline-store.js', 'GET', undefined, scoped)).body,
    /BANDARLOG_LEGACY_STORAGE = true/,
  );
  assert.match((await call('/offline-store.js')).body, /BANDARLOG_LEGACY_STORAGE = false/);
  assert.match(
    (await call('/offline-store.js', 'GET', undefined, group)).body,
    /BANDARLOG_LEGACY_STORAGE = false/,
  );
  assert.equal(
    (await call('/api/me', 'GET', undefined, oldInstall)).body.user.email,
    'alex@example.test',
  );
  const before = (await call('/api/data', 'GET', undefined, oldInstall)).body;
  const after = (await call('/api/data', 'GET', undefined, scoped)).body;
  for (const collection of [
    'tasks',
    'projects',
    'commissions',
    'assignments',
    'projectMembers',
    'projectSummaries',
  ])
    assert.deepEqual(
      after[collection],
      before[collection],
      collection + ' preserves IDs, fields and history across routes',
    );
  oldInstall.csrf = (await call('/api/me', 'GET', undefined, oldInstall)).body.csrf;
  assert.equal((await call('/api/profile', 'PATCH', { adminGuideCompleted: true }, oldInstall)).status, 403);
  assert.equal((await call('/api/profile', 'PATCH', { notifications: true, foundingAdmin: true }, oldInstall)).status, 200);
  assert.equal(JSON.parse((await call('/api/me', 'GET', undefined, oldInstall)).body.user.preferences).foundingAdmin, false);

  const historyPath = '/api/activity?limit=1&taskId=' + before.tasks[0].id;
  for (const body of ['Compatibilidad raíz', 'Compatibilidad canónica'])
    assert.equal(
      (await call('/api/tasks/' + before.tasks[0].id + '/comments', 'POST', { body }, oldInstall))
        .status,
      201,
    );
  const legacyHistory = await call(historyPath, 'GET', undefined, oldInstall);
  const scopedHistory = await call(historyPath, 'GET', undefined, scoped);
  assert.equal(legacyHistory.status, 200);
  assert.equal(scopedHistory.status, 200);
  assert.equal(legacyHistory.body.items.length, 1);
  assert.ok(legacyHistory.body.nextCursor);
  assert.deepEqual(
    scopedHistory.body,
    legacyHistory.body,
    'history IDs and cursor survive canonical navigation',
  );
  const followingPage =
    historyPath + '&cursor=' + encodeURIComponent(legacyHistory.body.nextCursor);
  const nextLegacy = await call(followingPage, 'GET', undefined, oldInstall);
  const nextScoped = await call(followingPage, 'GET', undefined, scoped);
  assert.equal(nextScoped.status, 200);
  assert.deepEqual(nextScoped.body, nextLegacy.body);
  assert.notEqual(nextScoped.body.items[0].id, legacyHistory.body.items[0].id);
  assert.equal((await call('', 'GET', undefined, scoped)).headers.get('location'), canonical);
  const manifest = (await call('/manifest.webmanifest')).body;
  assert.equal(manifest.id, '/');
  assert.equal(manifest.start_url, canonical);
  assert.equal(manifest.scope, '/');
  const canonicalChallenge = await call(
    '/api/auth/code/request',
    'POST',
    { email: 'ana@example.test' },
    scoped,
  );
  assert.equal(canonicalChallenge.status, 200);
  const canonicalMail = (await call('/api/dev/mail', 'GET', undefined, scoped)).body
    .filter((mail: any) => mail.email === 'ana@example.test' && /\b\d{6}\b/.test(mail.body))
    .at(-1);
  const canonicalVerified = await call(
    '/api/auth/code/verify',
    'POST',
    {
      challengeId: canonicalChallenge.body.challengeId,
      code: canonicalMail.body.match(/\b(\d{6})\b/)[1],
    },
    scoped,
  );
  assert.equal(canonicalVerified.status, 200);
  const aliases = canonicalVerified.headers
    .getSetCookie()
    .filter((value) => value.startsWith('bandarlog='));
  assert.equal(
    aliases.length,
    2,
    'initial group retains the old PWA cookie only as compatibility transport',
  );
  assert.ok(aliases.some((value) => value.includes('Path=' + scoped.base)));
  assert.equal(aliases[0].split(';')[0], aliases[1].split(';')[0]);
  const signed = { ...scoped, cookie: aliases[0].split(';')[0] };
  const canonicalMe = (await call('/api/me', 'GET', undefined, signed)).body;
  assert.equal(canonicalMe.user.id, 'ana');
  const exit = await call('/api/logout', 'POST', {}, { ...signed, csrf: canonicalMe.csrf });
  assert.equal(exit.status, 200);
  assert.equal((await call('/api/me', 'GET', undefined, { ...signed, base: '' })).status, 401);
});

test('evaluation templates keep published snapshots and isolate three groups', async () => {
  const [a, b, c] = await Promise.all(
    ['Pinos Evaluación', 'Hayas Evaluación', 'Robles Evaluación'].map((name, index) =>
      createGroup(name, 'evaluation-' + index + '@example.test'),
    ),
  );
  const root = '/api/evaluation-templates';
  const structure = {
    title: 'Revisión de campamento',
    description: '',
    sections: [
      {
        id: randomUUID(),
        title: 'Aprendizajes',
        description: '',
        questions: [
          {
            id: randomUUID(),
            type: 'numberScale',
            min: 1,
            max: 5,
            label: '¿Cómo nos coordinamos?',
            description: '',
            required: true,
          },
        ],
      },
    ],
  };
  assert.equal((await call('/api/me', 'GET', undefined, a)).body.evaluationTemplatesEnabled, true);
  assert.equal((await call(root, 'POST', { ...structure, groupId: b.userId }, a)).status, 400);
  assert.equal((await call(root, 'POST', structure, { ...a, csrf: 'bad' })).status, 403);
  const created = await call(root, 'POST', structure, a);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const path = root + '/' + created.body.id;
  for (const session of [b, c]) {
    assert.deepEqual((await call(root, 'GET', undefined, session)).body.items, []);
    assert.equal((await call(path, 'GET', undefined, session)).status, 404);
    assert.equal(
      (await call(path, 'PATCH', { action: 'publish', revision: 1 }, session)).status,
      404,
    );
  }
  const published = await Promise.all(
    Array.from({ length: 2 }, () => call(path, 'PATCH', { action: 'publish', revision: 1 }, a)),
  );
  assert.deepEqual(
    published.map((result) => result.status),
    [200, 200],
  );
  assert.equal((await call(path + '/versions', 'GET', undefined, a)).body.items.length, 1);
  const edits = await Promise.all(
    ['Aprendizajes', 'Mejoras'].map((title) =>
      call(path, 'PATCH', { action: 'save', revision: 1, structure: { ...structure, title } }, a),
    ),
  );
  assert.deepEqual(edits.map((result) => result.status).sort(), [200, 409]);
  assert.deepEqual(
    (await call(path + '/versions/1', 'GET', undefined, a)).body.structure,
    structure,
  );
  assert.equal(
    (await call(path, 'PATCH', { action: 'archive', revision: 2, archived: true }, a)).status,
    200,
  );
  assert.equal((await call(path, 'PATCH', { action: 'publish', revision: 3 }, a)).status, 409);
  assert.deepEqual(
    (await call(path + '/versions/1', 'GET', undefined, a)).body.structure,
    structure,
  );
});

let evaluationGroups: Promise<Session[]> | undefined;
function evaluationGroupFixtures() {
  return evaluationGroups ??= Promise.all([
    createGroup('Grupo evaluación Uno', 'responses-a@example.test'),
    createGroup('Grupo evaluación Dos', 'responses-b@example.test'),
  ]);
}

test('assigned evaluations use a published snapshot and allow one current response', async () => {
  const [a, b] = await evaluationGroupFixtures();
  const templates = '/api/evaluation-templates';
  const root = '/api/group-evaluations';
  const questionId = randomUUID();
  const structure = {
    title: 'Balance', description: '', sections: [{
      id: randomUUID(), title: 'Campamento', description: '', questions: [{
        id: questionId, label: '¿Repetimos?', type: 'yesNo', required: true, description: '',
      }],
    }],
  };
  const { body: template } = await call(templates, 'POST', structure, a);
  const templatePath = templates + '/' + template.id;
  assert.equal((await call(templatePath, 'PATCH', { action: 'publish', revision: 1 }, a)).status, 200);
  const publication = {
    title: 'Evaluación de campamento', templateId: template.id, templateRevision: 1,
    userIds: [a.userId], dueAt: new Date(Date.now() + 86_400_000).toISOString(),
  };
  assert.equal((await call(root, 'POST', { ...publication, userIds: [b.userId] }, a)).status, 400);
  assert.equal((await call(root, 'POST', { ...publication, userIds: [b.userId] }, b)).status, 400);
  const created = await call(root, 'POST', publication, a);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const path = root + '/' + created.body.id;
  const managed = root + '/manage/' + created.body.id;
  assert.equal((await call(managed, 'GET', undefined, b)).status, 404);
  assert.deepEqual((await call(root + '/manage', 'GET', undefined, b)).body.items, []);
  assert.equal((await call(root + '/manage', 'GET', undefined, a)).body.items[0].id, created.body.id);
  const pending = await call(managed, 'GET', undefined, a);
  assert.equal(pending.status, 200);
  assert.equal(pending.body.summary, null);
  const action = {
    conclusionRevision: 1,
    task: {
      title: 'Tarea sin conclusión', commissionId: 'no-commission', description: '',
      due: new Date(Date.now() + 86_400_000).toISOString(), responsibleIds: [a.userId],
    },
  };
  assert.equal((await call(managed + '/actions', 'POST', action, a)).status, 404);
  assert.equal((await call(managed + '/actions', 'POST', action, b)).status, 404);
  const originPath = root + '/manage/task/unlinked-task';
  const origin = await call(originPath, 'GET', undefined, a);
  assert.equal(origin.status, 200);
  assert.deepEqual(origin.body, { origin: null });


  assert.equal((await call(managed + '/conclusion', 'PUT', { body: 'Lección', revision: 0 }, a)).status, 409);
  assert.deepEqual((await call(root, 'GET', undefined, b)).body.items, []);
  assert.equal((await call(path, 'GET', undefined, b)).status, 404);
  assert.equal((await call(root, 'GET', undefined, a)).body.items[0].id, created.body.id);
  assert.equal((await call(templatePath, 'PATCH', {
    action: 'save', revision: 1, structure: { ...structure, title: 'Otra versión' },
  }, a)).status, 200);
  assert.deepEqual((await call(path, 'GET', undefined, a)).body.structure, structure);
  const write = (action: string, revision: number, answers: Record<string, unknown>, session = a) =>
    call(path + '/response', 'PUT', { action, revision, answers }, session);
  assert.equal((await write('submission', 0, {})).status, 400);
  assert.equal((await write('draft', 0, { [questionId]: false }, b)).status, 404);
  assert.equal((await write('draft', 0, { [questionId]: false })).status, 200);
  assert.deepEqual((await call(path, 'GET', undefined, a)).body.answers, { [questionId]: false });
  const attempts = await Promise.all([
    write('submission', 1, { [questionId]: false }),
    write('submission', 1, { [questionId]: true }),
  ]);
  assert.deepEqual(attempts.map(({ status }) => status).sort(), [200, 409]);
  assert.equal((await write('draft', 2, {})).status, 409);
  const original = attempts.find(({ status }) => status === 200)!.body;
  const updated = await write('submission', 2, { [questionId]: !original.answers[questionId] });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.submittedAt, original.submittedAt);
  assert.equal(updated.body.revision, 3);
  assert.equal((await write('submission', 2, { [questionId]: false })).status, 409);
  assert.equal((await write('submission', 3, { [questionId]: false }, b)).status, 404);
  assert.deepEqual((await call(path, 'GET', undefined, a)).body.answers, updated.body.answers);
  assert.deepEqual((await call(root + '/pending', 'GET', undefined, a)).body, { id: null });

});

test('project lifecycle records a close, blocks legacy bypass and permits reopening', async () => {
  const [a, b] = await evaluationGroupFixtures();
  const created = await call('/api/projects', 'POST', {
    name: 'Proyecto de prueba', starts: '2026-11-01', ends: '2026-11-23',
  }, a);
  assert.equal(created.status, 201);
  const path = '/api/projects/' + created.body.id;
  const lifecycle = path + '/lifecycle';
  assert.equal((await call(lifecycle, 'GET', undefined, b)).status, 404);
  assert.equal((await call(lifecycle, 'POST', { action: 'close' }, b)).status, 404);
  const attempts = await Promise.all([1, 2].map(() => call(lifecycle, 'POST', { action: 'close' }, a)));
  assert.deepEqual(attempts.map(({ status }) => status).sort(), [200, 409]);
  const closed = (await call(lifecycle, 'GET', undefined, a)).body;
  assert.equal(closed.archived, true);
  assert.equal(closed.last.kind, 'closed');
  assert.equal(closed.last.canReopen, true);
  assert.equal((await call(path, 'PATCH', { archived: false }, a)).status, 409);
  assert.equal((await call(lifecycle, 'POST', { action: 'reopen' }, a)).status, 200);
  const reopened = (await call(lifecycle, 'GET', undefined, a)).body;
  assert.equal(reopened.archived, false);
  assert.equal(reopened.last.kind, 'reopened');
  assert.equal((await call(lifecycle, 'POST', { action: 'close' }, a)).status, 200);
  assert.equal((await call(lifecycle, 'GET', undefined, a)).body.last.canReopen, true);
});

test('close and evaluate assigns atomically and pauses the same draft on reopening', async () => {
  const [a, b] = await evaluationGroupFixtures();
  const project = await call('/api/projects', 'POST', {
    name: 'Cerrar y evaluar', starts: '2026-11-01', ends: '2026-11-23',
  }, a);
  assert.equal(project.status, 201);
  const route = '/api/projects/' + project.body.id + '/lifecycle';
  const commission = await call('/api/commissions', 'POST', {
    name: 'Comisión de cierre', projectId: project.body.id,
    members: [{ userId: a.userId, role: 'responsible' }],
  }, a);
  assert.equal(commission.status, 201, JSON.stringify(commission.body));

  const questionId = randomUUID();
  const template = await call('/api/evaluation-templates', 'POST', {
    title: 'Revisión de proyecto', description: '', sections: [{
      id: randomUUID(), title: 'Sección', description: '', questions: [{
        id: questionId, type: 'yesNo', label: '¿Repetimos?', required: true, description: '',
      }],
    }],
  }, a);
  assert.equal(template.status, 201);
  assert.equal((await call('/api/evaluation-templates/' + template.body.id, 'PATCH', {
    action: 'publish', revision: 1,
  }, a)).status, 200);
  const evaluation = {
    title: 'Cierre con evaluación', commissionId: commission.body.id, templateId: template.body.id, templateRevision: 1,
    userIds: [a.userId], dueAt: new Date(Date.now() + 86_400_000).toISOString(),
  };
  const general = { ...evaluation, commissionId: undefined, title: 'Balance general',
    dueAt: new Date(Date.now() + 43_200_000).toISOString() };
  const invalid = await call(route, 'POST', {
    action: 'close-and-evaluate-many',
    evaluations: [general, { ...evaluation, userIds: [b.userId] }],
  }, a);
  assert.equal(invalid.status, 400);
  assert.deepEqual((await call(route, 'GET', undefined, a)).body, { archived: false, last: null });
  const result = await call(route, 'POST', { action: 'close-and-evaluate-many', evaluations: [evaluation, general] }, a);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(new Set(result.body.evaluationIds).size, 2);
  const [evaluationId, generalId] = result.body.evaluationIds;
  const pendingPath = '/api/group-evaluations/pending';
  assert.deepEqual((await call(pendingPath, 'GET', undefined, a)).body, { id: generalId });
  assert.deepEqual((await call(pendingPath, 'GET', undefined, b)).body, { id: null });
  const history = (await call(route, 'GET', undefined, a)).body.lifecycle;
  assert.equal(history[0].kind, 'closed');
  assert.deepEqual(history[0].evaluations, ['Balance general', 'Cierre con evaluación']);
  const deadline = '/api/group-evaluations/manage/' + evaluationId + '/deadline';
  const dueAt = new Date(Date.now() + 172_800_000).toISOString();
  const adjustment = { previous: evaluation.dueAt, dueAt, reason: 'Reunión aplazada' };
  assert.equal((await call(deadline, 'PUT', adjustment, b)).status, 409);
  assert.equal((await call(deadline, 'PUT', adjustment, a)).status, 200);
  assert.equal((await call(deadline, 'PUT', adjustment, a)).status, 409);
  const changes = (await call(deadline, 'GET', undefined, a)).body;
  assert.equal(changes[0].reason, 'Reunión aplazada');
  assert.equal((await call('/api/group-evaluations/' + generalId, 'GET', undefined, a)).status, 200);
  const reminder = '/api/group-evaluations/manage/' + evaluationId + '/reminder';
  assert.equal((await call(reminder, 'POST', {}, b)).status, 409);
  assert.equal((await call(reminder, 'POST', {}, a)).body.queued, 1);
  assert.equal((await call(reminder, 'POST', {}, a)).body.queued, 0);

  const path = '/api/group-evaluations/' + evaluationId;
  const draft = { action: 'draft', revision: 0, answers: { [questionId]: false } };
  assert.equal((await call(path + '/response', 'PUT', draft, a)).status, 200);
  assert.equal((await call(route, 'POST', { action: 'reopen' }, a)).status, 200);
  assert.deepEqual((await call(pendingPath, 'GET', undefined, a)).body, { id: null });
  const paused = (await call(path, 'GET', undefined, a)).body;
  assert.equal(paused.paused, true);
  assert.equal(paused.open, false);
  assert.deepEqual(paused.answers, draft.answers);
  assert.equal((await call(path + '/response', 'PUT', { ...draft, revision: 1 }, a)).status, 409);
  assert.equal((await call(route, 'POST', { action: 'close' }, a)).status, 200);
  const filter = '/api/group-evaluations/manage?projectId=' + encodeURIComponent(project.body.id);
  assert.deepEqual((await call(filter + '&status=closed', 'GET', undefined, a)).body.items, []);
  assert.deepEqual(new Set((await call(filter + '&status=open', 'GET', undefined, a)).body.items.map((item: {id:string}) => item.id)), new Set([evaluationId, generalId]));
  assert.deepEqual((await call(filter + '&status=open', 'GET', undefined, b)).body.items, []);
  const resumed = (await call(path, 'GET', undefined, a)).body;
  assert.equal(resumed.open, true);
  assert.equal(resumed.revision, 1);
});


test('product feedback requires a session and accepts only explicit contact and content', async () => {
  const [a] = await evaluationGroupFixtures();
  const root = '/api/product-feedback';
  assert.equal((await call(root, 'POST', { category: 'idea', body: 'Una sugerencia' })).status, 401);
  assert.equal((await call(root, 'POST', { category: 'idea', body: 'Una sugerencia', groupId: a.userId }, a)).status, 400);
  assert.equal((await call(root, 'POST', { category: 'idea', body: 'Una sugerencia', replyEmail: 'inválido' }, a)).status, 400);
  const created = await call(root, 'POST', { category: 'idea', body: 'Una sugerencia' }, a);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.match(created.body.id, /^[a-f0-9-]{36}$/);
});

test('anonymous submission removes identified answers and collective mode requires one representative', async () => {
  const [a, b] = await evaluationGroupFixtures();
  const root = '/api/group-evaluations';
  const questionId = randomUUID();
  const template = await call('/api/evaluation-templates', 'POST', {
    title: 'Modalidades', description: '', sections: [{ id: randomUUID(), title: 'Equipo',
      description: '', questions: [{ id: questionId, type: 'yesNo', label: '¿Repetimos?', required: true, description: '' }],
    }],
  }, a);
  assert.equal(template.status, 201);
  assert.equal((await call('/api/evaluation-templates/' + template.body.id, 'PATCH', { action: 'publish', revision: 1 }, a)).status, 200);
  const evaluation = {
    title: 'Modalidad', templateId: template.body.id, templateRevision: 1,
    userIds: [a.userId], dueAt: new Date(Date.now() + 86_400_000).toISOString(),
  };
  const collective = await call(root, 'POST', { ...evaluation, responseMode: 'collective' }, a);
  assert.equal(collective.status, 201);
  assert.equal((await call(root + '/' + collective.body.id, 'GET', undefined, a)).body.responseMode, 'collective');
  assert.equal((await call(root, 'POST', { ...evaluation, responseMode: 'collective', userIds: [a.userId, b.userId] }, a)).status, 400);
  const anonymous = await call(root, 'POST', { ...evaluation, responseMode: 'anonymous' }, a);
  assert.equal(anonymous.status, 201);
  const path = root + '/' + anonymous.body.id;
  const draft = { action: 'draft', revision: 0, answers: { [questionId]: false } };
  assert.equal((await call(path + '/response', 'PUT', draft, a)).status, 200);
  const submission = await call(path + '/response', 'PUT', { ...draft, revision: 1, action: 'submission' }, a);
  assert.equal(submission.status, 200);
  assert.deepEqual(submission.body.answers, {});
  const saved = await call(path, 'GET', undefined, a);
  assert.equal(saved.body.responseMode, 'anonymous');
  assert.deepEqual(saved.body.answers, {});
  assert.ok(saved.body.submittedAt);
  assert.equal((await call(path + '/response', 'PUT', { ...draft, revision: 2, action: 'submission' }, a)).status, 409);
});

test('one project questionnaire exposes only the assigned commission sections', async () => {
  const [a, b] = await evaluationGroupFixtures();
  const created = await call('/api/projects', 'POST', {
    name: 'Cuestionario único', starts: '2026-11-01', ends: '2026-11-23',
  }, a);
  assert.equal(created.status, 201);
  const projectId = created.body.id;
  async function commission(name: string) {
    const result = await call('/api/commissions', 'POST', {
      name, projectId, members: [{ userId: a.userId, role: 'responsible' }],
    }, a);
    assert.equal(result.status, 201);
    return result.body.id as string;
  }
  const kitchen = await commission('Cocina');
  const materials = await commission('Material');
  const email = 'scoped-questionnaire@example.test';
  assert.equal((await call('/api/invitations', 'POST', { commissionId: materials, email, role: 'scouter' }, a)).status, 201);
  const mail = (await call('/api/dev/mail', 'GET', undefined, a)).body.find((row: { email: string }) => row.email === email);
  const token = new URL(mail.body.match(/^https?:\/\/\S+$/m)[0]).searchParams.get('token');
  const accepted = await call('/api/auth/verify', 'POST', { token }, { ...a, cookie: '', csrf: '' });
  assert.equal(accepted.status, 200);
  const member = { ...a, cookie: accepted.headers.get('set-cookie')!.split(';')[0], csrf: '', userId: '' };
  const me = (await call('/api/me', 'GET', undefined, member)).body;
  member.csrf = me.csrf;
  member.userId = me.user.id;

  const makeSection = (title: string) => ({
    id: randomUUID(), title, description: '',
    questions: [{ id: randomUUID(), label: '¿Lo repetirías?', description: '', required: true, type: 'yesNo' }],
  });
  const general = { ...makeSection('Proyecto completo'), audience: 'project' };
  const kitchenSection = { ...makeSection('Cocina'), audience: 'commission' };
  const materialSection = { ...makeSection('Material'), audience: 'commission' };
  const structure = { title: 'Balance por secciones', description: '', sections: [general, kitchenSection, materialSection] };
  const saved = await call('/api/evaluation-templates', 'POST', structure, a);
  assert.equal(saved.status, 201);
  assert.equal((await call('/api/evaluation-templates/' + saved.body.id, 'PATCH', { action: 'publish', revision: 1 }, a)).status, 200);
  const route = '/api/projects/' + projectId + '/lifecycle';
  const evaluation = {
    title: structure.title, templateId: saved.body.id, templateRevision: 1,
    userIds: [a.userId, member.userId], dueAt: new Date(Date.now() + 86_400_000).toISOString(),
    sectionScopes: [
      { sectionId: kitchenSection.id, commissionId: kitchen },
      { sectionId: materialSection.id, commissionId: materials },
    ],
  };
  assert.equal((await call('/api/group-evaluations', 'POST', evaluation, a)).status, 400);
  assert.equal((await call('/api/evaluation-templates/' + saved.body.id + '/versions', 'GET', undefined, a)).body.items[0].requiresCommission, true);
  const close = (value: typeof evaluation) => call(route, 'POST', { action: 'close-and-evaluate', evaluation: value }, a);
  assert.equal((await close({ ...evaluation, sectionScopes: [{ sectionId: kitchenSection.id, commissionId: kitchen }] })).status, 400);
  assert.equal((await close({ ...evaluation, sectionScopes: [...evaluation.sectionScopes,
    { sectionId: general.id, commissionId: kitchen },
  ] })).status, 400);
  assert.equal((await call(route, 'POST', { action: 'close-and-evaluate', evaluation: {
    ...evaluation, sectionScopes: [{ sectionId: kitchenSection.id, commissionId: 'foreign-commission' }],
  } }, a)).status, 400);
  const published = await call(route, 'POST', { action: 'close-and-evaluate', evaluation }, a);
  assert.equal(published.status, 200, JSON.stringify(published.body));
  const path = '/api/group-evaluations/' + published.body.evaluationId;
  assert.deepEqual((await call(path, 'GET', undefined, a)).body.structure.sections, structure.sections);
  assert.deepEqual((await call(path, 'GET', undefined, member)).body.structure.sections, [general, materialSection]);
  assert.equal((await call(path, 'GET', undefined, b)).status, 404);
  const response = { action: 'submission', revision: 0, answers: {
    [general.questions[0].id]: true, [materialSection.questions[0].id]: true,
  } };
  assert.equal((await call(path + '/response', 'PUT', {
    ...response, answers: { ...response.answers, [kitchenSection.questions[0].id]: true },
  }, member)).status, 400);
  assert.equal((await call(path + '/response', 'PUT', response, member)).status, 200);
});

async function assertWelcomeIsolation(a: Session, b: Session) {
  const path = '/api/welcome-presentation';
  const empty = { viewedAt: null, completedAt: null, skippedAt: null, reopenedAt: null };
  const history = ({ adoption: _adoption, ...progress }: any) => progress;
  assert.equal((await call(path)).status, 401);
  assert.deepEqual(history((await call(path, 'GET', undefined, a)).body), empty);
  assert.equal((await call(path, 'POST', { action: 'view' }, { ...a, csrf: '' })).status, 403);
  assert.equal((await call(path, 'POST', { action: 'view' }, b)).status, 409);
  assert.equal((await call('/api/onboarding', 'POST', { name: 'Alex' }, b)).status, 200);
  assert.equal((await call(path, 'POST', { action: 'view', groupId: 'untrusted' }, a)).status, 400);
  const complete = await call(path, 'POST', { action: 'complete' }, a);
  assert.equal(complete.status, 200);
  assert.ok(complete.body.viewedAt && complete.body.completedAt);
  const reopened = await call(path, 'POST', { action: 'reopen' }, a);
  assert.ok(reopened.body.reopenedAt);
  assert.equal(reopened.body.completedAt, complete.body.completedAt);
  assert.deepEqual((await call(path, 'POST', { action: 'complete' }, a)).body, reopened.body);
  assert.deepEqual(history((await call(path, 'GET', undefined, b)).body), empty);
  const explored = await call(path, 'POST', { action: 'choice_explore' }, a);
  assert.equal(explored.status, 200);
  assert.equal(explored.body.adoption.founder, true);
  assert.ok(explored.body.adoption.events.first_choice);
  assert.equal(explored.body.adoption.events.guide_started, undefined);
  const prepared = await call(path, 'POST', { action: 'choice_prepare' }, a);
  assert.equal(prepared.status, 200);
  assert.ok(prepared.body.adoption.events.guide_started);
  assert.equal(prepared.body.adoption.events.first_choice, explored.body.adoption.events.first_choice);
  assert.equal(prepared.body.completedAt, complete.body.completedAt);
  assert.equal((await call(path, 'GET', undefined, b)).body.adoption.events.first_choice, undefined);
  const skipped = await call(path, 'POST', { action: 'skip' }, b);
  assert.ok(skipped.body.skippedAt);
  assert.equal(skipped.body.completedAt, null);
  assert.deepEqual((await call(path + '/stats', 'GET', undefined, a)).body,
    { viewed: 1, completed: 1, skipped: 0, reopened: 1 });
}
