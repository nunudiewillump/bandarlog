import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const random = () => randomBytes(32).toString('hex');

test('integration credentials are scoped to one group and provider and can be consumed or revoked once', async () => {
  const db = new PGlite();
  try {
    await migrate(drizzle(db), { migrationsFolder: 'migrations' });
    const session = random();
    await db.exec(`
      insert into scout_groups(id,name) values ('p4-a','Synthetic A'), ('p4-b','Synthetic B');
      insert into users(group_id,id,name,email,role) values
        ('p4-a','p4-user','Synthetic','synthetic@example.test','member');
    `);
    await db.query(
      `insert into sessions(group_id,id,user_id,csrf,expires,absolute_expires_at)
       values ('p4-a',$1,'p4-user','synthetic',now()+interval '1 hour',now()+interval '1 hour')`,
      [hash(session)],
    );
    const run = async (group: string, query: string, params: string[]) =>
      db.transaction(async (tx) => {
        await tx.query("select set_config('bandarlog.group_id',$1,true)", [group]);
        await tx.exec('set local role bandarlog_user_app');
        const { rows } = await tx.query<{ value: unknown }>(query, params);
        return rows[0]?.value;
      });
    const issue = 'select bandarlog_api.integration_issue($1,$2,$3,$4) as value';
    const exchange = 'select bandarlog_api.integration_exchange($1,$2,$3,$4) as value';
    const actor = 'select bandarlog_api.integration_actor($1,$2) as value';
    const revoke = 'select bandarlog_api.integration_revoke($1,$2) as value';
    const provider = 'google-docs';
    const code = random();
    const verifier = random();
    const token = random();
    const issueParams = [provider, session, hash(code), hash(verifier)];
    const exchangeParams = [provider, hash(code), verifier, hash(token)];
    assert.equal(await run('p4-a', issue, issueParams), false);
    await db.exec(
      "insert into bandarlog_api.integration_groups values ('p4-a','google-docs'), ('p4-b','google-docs')",
    );
    await assert.rejects(run('p4-a', 'select * from bandarlog_api.integration_connections', []), {
      code: '42501',
    });
    assert.equal(await run('p4-b', issue, issueParams), false);
    assert.equal(await run('p4-a', issue, issueParams), true);
    assert.equal(await run('p4-b', exchange, exchangeParams), false);
    assert.equal(await run('p4-a', exchange, [provider, hash(code), random(), hash(token)]), false);
    assert.deepEqual(
      (
        await Promise.all([
          run('p4-a', exchange, exchangeParams),
          run('p4-a', exchange, exchangeParams),
        ])
      ).sort(),
      [false, true],
    );
    assert.equal(await run('p4-a', actor, [provider, token]), 'p4-user');
    assert.equal(await run('p4-b', actor, [provider, token]), null);
    assert.equal(await run('p4-a', actor, ['other-provider', token]), null);
    assert.equal(await run('p4-a', actor, [provider, hash(token)]), null);
    assert.equal(await run('p4-b', revoke, [provider, session]), false);
    await db.exec(
      "update bandarlog_api.integration_connections set token_expires=now()-interval '1 second'",
    );
    assert.equal(await run('p4-a', actor, [provider, token]), null);
    await db.exec(
      "update bandarlog_api.integration_connections set token_expires=now()+interval '1 second'",
    );
    assert.equal(await run('p4-a', revoke, [provider, session]), true);
    assert.equal(await run('p4-a', actor, [provider, token]), null);
  } finally {
    await db.close();
  }
});
