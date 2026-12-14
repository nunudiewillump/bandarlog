// Local-only synthetic comparison. See docs/neon-iteration-20261113.md.
import pg from 'pg';
import { connectMaintenance as connect } from '../server/maintenance-db';
import { sql } from 'drizzle-orm';
import { groupContext, configureGroupSigning } from '../server/group-context';
import * as s from '../server/schema';
import { createHash, randomBytes, generateKeyPairSync } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { writeFile, mkdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
assert.ok(process.argv[2], 'Pass an explicit main worktree as the baseline');
const baseline = resolve(process.argv[2]);
const candidate = resolve(process.argv[3] || '.');
const output = resolve(process.env.BENCHMARK_DIR || 'work/neon-benchmark');
await mkdir(output, { recursive: true });
const observer = resolve(dirname(fileURLToPath(import.meta.url)), 'benchmark-driver.mjs');
const url = process.env.TEST_POSTGRES_URL!;
assert.equal(new URL(url).search, '', 'Local benchmark does not accept connection overrides');
assert.equal(new URL(url).hostname, '127.0.0.1');
assert.equal(
  new URL(url).pathname,
  '/bandarlog_benchmark',
  'dedicated empty synthetic database only',
);
process.env.MIGRATION_DATABASE_URL = url;
delete process.env.DATABASE_URL;
const { db, ownerDb, close } = await connect();
const contextSecret = randomBytes(32).toString('hex');
await ownerDb.execute(
  sql`insert into bandarlog_api.context_key(id,secret) values(true,${contextSecret}) on conflict(id) do update set secret=excluded.secret`,
);
await ownerDb.execute(sql`alter role bandarlog_runtime login`);
configureGroupSigning(contextSecret);
process.env.GROUP_CONTEXT_SECRET = contextSecret;
assert.equal(
  (await ownerDb.select({ id: s.users.id }).from(s.users).limit(1)).length,
  0,
  'Use an empty synthetic database',
);
const groups = Number(process.env.BENCH_GROUPS || 10);
assert.ok([1, 5, 10, 25, 50].includes(groups));
const fixtures: any[] = [];
for (let n = 0; n < groups; n++) {
  const [group] = await ownerDb
    .insert(s.groups)
    .values({ name: `Benchmark ${n}` })
    .returning();
  await groupContext.run(group, async () => {
    const users = Array.from({ length: 17 }, (_, i) => ({
      id: group.id + '-u' + i,
      name: 'Synthetic ' + i,
      email: `synthetic-${i}@example.invalid`,
      role: i === 0 ? 'admin' : 'member',
      onboardingCompletedAt: new Date().toISOString(),
      preferences: JSON.stringify({ notifications: true, weekly: false }),
      avatarUrl: 'data:image/png;base64,' + String.fromCharCode(65 + i).repeat(12000),
    }));
    await db.insert(s.users).values(users);
    await db.insert(s.projects).values({ id: group.id + '-p', name: 'Project' });
    await db.insert(s.commissions).values({
      id: group.id + '-c',
      projectId: group.id + '-p',
      name: 'Commission',
      description: 'QA',
      icon: 'Tent',
    });
    await db.insert(s.members).values(
      users.map((u) => ({
        id: u.id + '-m',
        commissionId: group.id + '-c',
        userId: u.id,
        role: 'scouter',
      })),
    );
    const tasks = Array.from({ length: 3 }, (_, i) => ({
      id: group.id + '-t' + i,
      commissionId: group.id + '-c',
      title: 'Synthetic task ' + i,
      description: 'fixture',
      due: '2030-01-01T12:00:00Z',
      status: 'pending',
      updatedAt: '2026-11-13T00:00:00Z',
    }));
    await db.insert(s.tasks).values(tasks);
    await db
      .insert(s.assignments)
      .values(
        tasks.flatMap((t) =>
          users.slice(0, 3).map((u) => ({ id: t.id + u.id, taskId: t.id, userId: u.id })),
        ),
      );
    if (n === 0)
      await db.insert(s.activity).values(
        Array.from({ length: 125 }, (_, i) => ({
          id: group.id + '-a' + i,
          taskId: tasks[0].id,
          userId: users[0].id,
          kind: 'comment',
          body: 'Synthetic ' + i,
          createdAt: new Date(Date.UTC(2026, 10, 12, 0, i)).toISOString(),
        })),
      );
    const token = randomBytes(32).toString('hex');
    await db.insert(s.sessions).values({
      id: createHash('sha256').update(token).digest('hex'),
      userId: users[0].id,
      csrf: 'benchmark-only',
      expires: new Date(Date.now() + 86400000).toISOString(),
    });
    fixtures.push({
      base: '/g/' + group.privateId + '/api',
      token,
      task: tasks[0].id,
      groupId: group.id,
    });
  });
}
// Inspect only root counters, never serialise EXPLAIN predicates or keys.
const plans = await groupContext.run({ ...fixtures[0], id: fixtures[0].groupId }, async () => {
  const summaries = [];
  for (const [name, query] of [
    [
      'activity',
      sql`select id from activity where task_id=${fixtures[0].task} order by created_at desc,id desc limit 100`,
    ],
    [
      'mail',
      sql`select min(next_attempt_at) from notifications where status in ('pending','pending_v2','sending') and attempts::integer<5`,
    ],
  ] as const) {
    const result = await db.execute(sql`explain (analyze, buffers, format json) ${query}`);
    const report = (result.rows[0]['QUERY PLAN'] as any)[0];
    const plan = report.Plan;
    summaries.push({
      name,
      executionMs: report['Execution Time'],
      rows: plan['Actual Rows'],
      hits: plan['Shared Hit Blocks'],
      reads: plan['Shared Read Blocks'],
      node: plan['Node Type'],
      child: plan.Plans?.[0]?.['Node Type'],
    });
  }
  return summaries;
});
await close();
delete process.env.MIGRATION_DATABASE_URL;
const adminUrl = new URL(url);
adminUrl.pathname = '/postgres';
const admin = new pg.Client({ connectionString: adminUrl.toString() });
await admin.connect();
for (const name of ['bandarlog_benchmark_before', 'bandarlog_benchmark_after'])
  await admin.query(`create database ${name} template bandarlog_benchmark`);
const recovery = [];
if (process.env.BENCH_RECOVERY === '1') {
  // Isolate Delivery's dispatch keys and any startup effects from HTTP fixtures.
  const pair = generateKeyPairSync('rsa', {
    modulusLength: 3072,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  await admin.query('alter role bandarlog_delivery login');
  for (const target of [baseline, candidate]) {
    const label = target === baseline ? 'before' : 'after';
    const name = 'bandarlog_benchmark_delivery_' + label;
    await admin.query('create database ' + name + ' template bandarlog_benchmark');
    const runtime = new URL(url);
    runtime.username = 'bandarlog_delivery';
    runtime.password = '';
    runtime.pathname = '/' + name;
    const child = spawn(
      process.execPath,
      [
        '--import',
        'tsx',
        '--import',
        resolve(candidate, 'tests/fixtures/provider-observer.ts'),
        'server/index.ts',
      ],
      {
        cwd: target,
        env: {
          PATH: process.env.PATH,
          APP_COMPONENT: 'delivery',
          NODE_ENV: 'production',
          PORT: '3139',
          APP_URL: 'https://bandarlog.app',
          DATABASE_URL: runtime.toString(),
          GROUP_CONTEXT_SECRET: contextSecret,
          DISPATCH_PUBLIC_KEY: pair.publicKey,
          DISPATCH_PRIVATE_KEYS: JSON.stringify({ primary: pair.privateKey }),
          DELIVERY_WAKE_TOKEN: randomBytes(32).toString('hex'),
          PRODUCT_CAMPAIGNS_ENABLED: 'true',
          MAIL_TRANSPORT: 'resend',
          MAIL_FROM: 'Synthetic <synthetic@example.test>',
          RESEND_API_KEY: 're_synthetic_not_real',
          CONSUMPTION_METRICS: '1',
          SYNTHETIC_DELIVERY_OBSERVER: '1',
        },
        stdio: ['ignore', 'pipe', 'ignore', 'ipc'],
      },
    );
    let logs = '',
      sends = 0;
    child.stdout!.on('data', (chunk) => (logs += chunk));
    child.on('message', () => sends++);
    try {
      for (let i = 0; !logs.includes('preparada en puerto'); i++) {
        assert.ok(child.exitCode === null && i < 300, 'Synthetic Delivery startup failed');
        await new Promise((r) => setTimeout(r, 100));
      }
      await new Promise((r) => setTimeout(r, 4000));
    } finally {
      if (child.exitCode === null) {
        const closed = once(child, 'close');
        child.kill('SIGTERM');
        await closed;
      }
    }
    assert.equal(sends, 0);
    const jobs = logs
      .split('\n')
      .filter((line) => line.startsWith('{"type":"consumption"'))
      .flatMap((line) => JSON.parse(line).operations)
      .filter((op) =>
        [
          'job:outbox-recovery',
          'job:platform-delivery',
          'job:campaign-followups',
          'job:admin-prune',
        ].includes(op.operation),
      );
    assert.equal(jobs.find((op) => op.operation === 'job:outbox-recovery')?.calls, 1);
    assert.ok(jobs.every((op) => op.errors === 0));
    recovery.push({
      label,
      sends,
      statements: jobs.reduce((sum, op) => sum + op.driverStatements, 0),
      jobs,
    });
  }
}
await admin.end();
const results: any[] = [];
for (const target of process.env.BENCH_REVERSE ? [candidate, baseline] : [baseline, candidate]) {
  const childUrl = new URL(url);
  for (const fixture of fixtures) delete fixture.winner;
  childUrl.pathname =
    target === baseline ? '/bandarlog_benchmark_before' : '/bandarlog_benchmark_after';
  childUrl.username = 'bandarlog_runtime';
  childUrl.password = '';
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', '--import', observer, 'server/index.ts'],
    {
      cwd: target,
      env: {
        PATH: process.env.PATH,
        GROUP_CONTEXT_SECRET: contextSecret,
        PORT: '3138',
        DATABASE_URL: childUrl.toString(),
        NODE_ENV: 'test',
        APP_URL: 'http://localhost:5173',
        MAIL_TRANSPORT: 'preview',
        SMTP_HOST: '',
        SMTP_USER: '',
        SMTP_PASS: '',
        ARTWORK_WORKER_URL: '',
        CONSUMPTION_METRICS: '1',
      },
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    },
  );
  const driver = async (command: string) => {
    const response = once(child, 'message');
    child.send(command);
    return (await response)[0];
  };
  try {
    for (let i = 0; i < 150; i++) {
      try {
        if ((await fetch('http://127.0.0.1:3138/api/live')).ok) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
      if (i === 149) throw Error('Synthetic HTTP startup failed');
    }
    await new Promise((r) => setTimeout(r, 2200));
    const request = async (
      fixture: any,
      path = '/data',
      method = 'GET',
      body?: any,
      conflict = false,
    ) => {
      const start = performance.now();
      const response = await fetch('http://127.0.0.1:3138' + fixture.base + path, {
        method,
        headers: {
          Cookie: 'bandarlog=' + fixture.token,
          Origin: 'http://localhost:5173',
          'X-CSRF-Token': 'benchmark-only',
          'Content-Type': 'application/json',
        },
        body: body && JSON.stringify(body),
      });
      const text = await response.text();
      if (!(conflict && response.status === 409))
        assert.equal(response.status, method === 'POST' ? 201 : 200, 'Synthetic request failed');
      const data = JSON.parse(text);
      if (path === '/data') assert.ok(data.users.every((u: any) => u.groupId === fixture.groupId));
      if (path === '/data') {
        fixture.version = data.tasks.find((t: any) => t.id === fixture.task).updatedAt;
        if (fixture.winner)
          assert.equal(data.tasks.find((t: any) => t.id === fixture.task).title, fixture.winner);
      }
      if (path === '/me') assert.equal(data.user.id, fixture.groupId + '-u0');
      if (conflict && response.ok) fixture.winner = body.title;
      return {
        status: response.status,
        ms: performance.now() - start,
        bytes: Buffer.byteLength(text),
      };
    };
    let startup = await driver('report');
    for (let attempt = 0; attempt < 120; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 300));
      const current = await driver('report');
      if (current.total === startup.total) break;
      startup = current;
      assert.ok(attempt < 119, 'Startup did not settle');
    }
    await driver('reset');
    const initial = [];
    for (const f of fixtures) initial.push(await request(f));
    const coldStats = await driver('report');
    const firstTimes = initial.map((x) => x.ms).sort((a, b) => a - b);
    results.push({
      target: target === baseline ? 'baseline' : 'candidate',
      phase: 'process-cache-cold',
      startup,
      requests: groups,
      httpBytes: initial.reduce((n, x) => n + x.bytes, 0),
      p50: firstTimes[Math.ceil(groups * 0.5) - 1],
      p95: firstTimes[Math.ceil(groups * 0.95) - 1],
      p99: firstTimes[Math.ceil(groups * 0.99) - 1],
      driver: coldStats,
    });
    for (const phase of process.env.BENCH_STRESS === '1'
      ? ['sessions', 'camps', 'conflicts', 'batch-create', 'devices']
      : ['warm', 'concurrent', 'mutations']) {
      await driver('reset');
      const samples = [];
      if (phase === 'warm')
        for (let round = 0; round < 10; round++)
          for (const f of fixtures) samples.push(await request(f));
      if (phase === 'concurrent')
        samples.push(...(await Promise.all(fixtures.map((f) => request(f)))));
      if (phase === 'mutations')
        for (let round = 0; round < 10; round++)
          for (const f of fixtures)
            samples.push(await request(f, '/tasks/' + f.task, 'PATCH', { title: 'Changed title' }));
      if (phase === 'sessions') {
        samples.push(
          ...(await Promise.all(fixtures.flatMap((f) => [request(f, '/me'), request(f, '/me')]))),
        );
      }
      if (phase === 'camps') {
        samples.push(
          ...(await Promise.all(
            fixtures.map((f) =>
              request(f, '/projects', 'POST', {
                name: 'Synthetic camp',
                type: 'camp',
                starts: '2030-07-01',
                ends: '2030-07-15',
              }),
            ),
          )),
        );
      }
      if (phase === 'conflicts') {
        // Two editing devices have the same version. Never count a lost update as success.
        await Promise.all(
          fixtures.map(async (f) => {
            const pair = await Promise.all(
              ['A', 'B'].map((title) =>
                request(
                  f,
                  '/tasks/' + f.task,
                  'PATCH',
                  {
                    expectedUpdatedAt: f.version,
                    title,
                  },
                  true,
                ),
              ),
            );
            assert.deepEqual(pair.map((x) => x.status).sort(), [200, 409]);
            samples.push(...pair);
          }),
        );
      }
      if (phase === 'batch-create') {
        for (let round = 0; round < 3; round++)
          samples.push(
            ...(await Promise.all(
              fixtures.map((f) =>
                request(f, '/tasks', 'POST', {
                  title: 'Preparation ' + round,
                  commissionId: f.groupId + '-c',
                  due: '2030-07-01T10:00:00Z',
                  responsibleIds: Array.from({ length: 10 }, (_, i) => f.groupId + '-u' + i),
                }),
              ),
            )),
          );
      }
      if (phase === 'devices') {
        samples.push(...(await Promise.all(fixtures.flatMap((f) => [request(f), request(f)]))));
      }
      if (process.env.BENCH_STRESS === '1') {
        // Sample only after the local preview workers have stopped issuing SQL.
        let prior = await driver('report');
        for (let tries = 0; ; tries++) {
          assert.ok(tries < 360, 'Background workers did not settle');
          await new Promise((r) => setTimeout(r, 500));
          const current = await driver('report');
          if (current.total === prior.total) break;
          prior = current;
        }
      }
      await new Promise((r) => setTimeout(r, 100));
      const stats = await driver('report');
      const sorted = samples.map((x) => x.ms).sort((a, b) => a - b);
      results.push({
        target: target === baseline ? 'baseline' : 'candidate',
        phase,
        requests: samples.length,
        httpBytes: samples.reduce((n, x) => n + x.bytes, 0),
        p50: sorted[Math.ceil(sorted.length * 0.5) - 1],
        p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
        p99: sorted[Math.ceil(sorted.length * 0.99) - 1],
        driver: stats,
      });
    }
  } finally {
    child.kill('SIGTERM');
    if (child.exitCode === null) await once(child, 'exit');
  }
}
await writeFile(
  output + '/benchmark-results.json',
  JSON.stringify(
    {
      groups,
      plans,
      recovery,
      environment:
        'PostgreSQL local (version recorded in companion report), 17 users/group with 12kB synthetic photos, 3 tasks/group, 3 assignees/task, 125 activity entries in first group. Preview providers only. No scale-to-zero simulation.',
      results,
    },
    null,
    2,
  ),
);
console.log(JSON.stringify(results, null, 2));
