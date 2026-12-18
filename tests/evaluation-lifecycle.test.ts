import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { sql } from 'drizzle-orm';
import { groupContext, scopedPglite } from '../server/group-context';
import { provisionTestContext } from './fixtures/group-signing';
import * as s from '../server/schema';
import { deadlineISO } from '../src/deadline';

test('20 assignments: freeze 15, accept three more, close at 18, reopen and cancel', async () => {
  const client = new PGlite();
  try {
    const owner = drizzle(client);
    await migrate(owner, { migrationsFolder: 'migrations' });
    await provisionTestContext(client);
    const [group] = await owner.insert(s.groups).values({ name: 'Grupo de prueba' }).returning();
    const db = drizzle(scopedPglite(client) as PGlite);
    await groupContext.run(group, async () => {
      const people = Array.from({ length: 20 }, (_, i) => 'person-' + i);
      await db.insert(s.users).values(
        people.map((id, i) => ({
          id,
          name: id,
          email: id + '@example.test',
          role: i === 0 ? 'coordination' : 'member',
          preferences: i === 19 ? '{"evaluations":false}' : '{}',
        })),
      );
      const structure = {
        title: 'Balance',
        description: '',
        sections: [
          {
            id: 's',
            title: 'General',
            description: '',
            questions: [
              {
                id: 'q',
                label: '¿Qué mejorarías?',
                type: 'longText' as const,
                description: '',
                required: true,
              },
            ],
          },
        ],
      };
      await db.insert(s.evaluationTemplates).values({ id: 't', structure });
      await db
        .insert(s.evaluationTemplateVersions)
        .values({ templateId: 't', revision: 1, structure, publishedBy: people[0] });
      await db.insert(s.groupEvaluations).values({
        id: 'e',
        templateId: 't',
        templateRevision: 1,
        title: 'Balance',
        dueAt: deadlineISO('2099-07-10'),
      });
      await db
        .insert(s.groupEvaluationAssignments)
        .values(people.map((userId) => ({ userId, evaluationId: 'e' })));
      const query = async (q: ReturnType<typeof sql>) =>
        (await db.execute(q)).rows[0] as Record<string, any>;
      const allowed = (user: string, rev: number) =>
        query(sql`select bandarlog_api.can_deliver_evaluation('e',${user},${rev},null) ok`).then(
          (r) => r.ok,
        );
      assert.equal(await allowed('person-0', 0), true);
      assert.equal(await allowed('person-19', 0), false);
      assert.equal(
        (
          await query(
            sql`select count(*)::int n from notifications where next_attempt_at='2099-07-09 16:00Z'`,
          )
        ).n,
        19,
      );
      assert.equal((await query(sql`select count(*)::int n from push_outbox`)).n, 38);
      const transition = async (action: string, rev: number, day = '2099-12-10') =>
        (
          await query(
            sql`select bandarlog_api.evaluation_transition('e',due_at,${deadlineISO(day)},${action},'person-0',${rev}) ok from group_evaluations where id='e'`,
          )
        ).ok;
      const send = (i: number) =>
        db.execute(
          sql`update group_evaluation_assignments set revision=revision+1,submitted_at=now(),answers=jsonb_build_object('q',user_id) where user_id=${people[i]}`,
        );
      const stats = () =>
        query(
          sql`select bandarlog_api.evaluation_participation('e',false) live,bandarlog_api.group_evaluation_results('e') summary,bandarlog_api.group_evaluation_annex('e','person-0') individual`,
        );
      assert.equal(await transition('deadline', 0), true);
      assert.equal(await transition('deadline', 0), false);
      assert.equal(await allowed(people[0], 0), false);
      assert.equal(
        (
          await query(
            sql`select count(*)::int n from push_outbox where scheduled_at='2099-12-09 17:00Z'`,
          )
        ).n,
        19,
      );
      for (let i = 0; i < 15; i++) await send(i);
      assert.equal(await allowed(people[0], 1), false);
      assert.equal((await stats()).individual, null);
      assert.equal(await transition('close', 1), true);
      assert.equal((await stats()).summary.submitted, 15);
      await db
        .insert(s.groupEvaluationConclusions)
        .values({ evaluationId: 'e', authorId: people[0], body: 'Revisar', revision: 1 });
      await db.insert(s.projects).values({ id: 'p', name: 'Ronda' });
      await db
        .insert(s.commissions)
        .values({ id: 'c', projectId: 'p', name: 'Equipo', description: '', icon: 'flag' });
      await db
        .insert(s.tasks)
        .values({
          id: 'task',
          commissionId: 'c',
          title: 'Aplicar mejora',
          description: '',
          due: deadlineISO('2099-12-10'),
          status: 'pending',
          updatedAt: new Date().toISOString(),
        });
      await db
        .insert(s.groupEvaluationActions)
        .values({ taskId: 'task', evaluationId: 'e', conclusionRevision: 1 });
      assert.equal(await transition('reopen', 2), true);
      for (let i = 0; i < 15; i++) await assert.rejects(send(i));
      for (let i = 15; i < 18; i++) await send(i);
      await send(17);
      const frozen = await stats();
      assert.equal(frozen.live.assigned, 20);
      assert.equal(frozen.live.submitted, 18);
      assert.equal(frozen.individual.length, 15);
      assert.equal(frozen.summary.openAnswers.q.length, 15);
      assert.equal(frozen.summary.submitted, 15);
      assert.equal(await transition('close', 3), true);
      const closed = await stats();
      assert.equal(closed.summary.submitted, 18);
      assert.equal(closed.individual.length, 18);
      assert.equal(closed.summary.openAnswers.q.length, 18);
      assert.equal(await transition('reopen', 4), true);
      assert.equal(await allowed(people[18], 5), true);
      assert.equal(await transition('cancel', 5), true);
      assert.equal(await allowed(people[18], 5), false);
      await assert.rejects(send(18));
      assert.equal((await stats()).summary.submitted, 18);
      assert.equal((await db.select().from(s.groupEvaluationConclusions)).length, 1);
      assert.equal((await db.select().from(s.groupEvaluationActions)).length, 1);
      assert.equal(
        (await query(sql`select bandarlog_api.evaluation_deadline_history('e') history`)).history
          .length,
        6,
      );
      // A late publication must not enqueue a reminder in the past.
      await db
        .insert(s.groupEvaluations)
        .values({
          id: 'late',
          title: 'Cierre automático',
          templateId: 't',
          templateRevision: 1,
          dueAt: new Date(Date.now() + 10000).toISOString(),
        });
      await db
        .insert(s.groupEvaluationAssignments)
        .values({ evaluationId: 'late', userId: people[0] });
      assert.equal(
        (
          await query(
            sql`select count(*)::int n from push_outbox where payload::jsonb->>'evaluation'='late'`,
          )
        ).n,
        1,
      );
      await client.query(
        "update group_evaluations set due_at=now()-interval '1 second' where id='late'",
      );
      assert.equal(
        (await query(sql`select bandarlog_api.group_evaluation_results('late') summary`)).summary
          .submitted,
        0,
      );
      assert.equal(
        (await query(sql`select bandarlog_api.can_deliver_evaluation('late','person-0',1,null) ok`))
          .ok,
        false,
      );
    });
  } finally {
    await client.close();
  }
});
