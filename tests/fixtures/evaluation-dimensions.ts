import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { eq, sql } from 'drizzle-orm';
import { configureGroupSigning, groupContext, scopedPglite } from '../../server/group-context';
import type { Database } from '../../server/db';
import { createGroupEvaluation } from '../../server/group-evaluations';
import * as schema from '../../server/schema';
import { expandEvaluation, type EvaluationStructure } from '../../shared/evaluations';

export const dimensionGroup = { id: 'p2-synthetic', privateId: '0123456789abcdef0123456789abcdef' };
export const dimensionToken = (n: number) =>
  createHash('sha256')
    .update('synthetic-p2-' + n)
    .digest('hex');
const uuid = (n: number) => 'aa000000-0000-4000-8000-' + String(n).padStart(12, '0');
const peopleId = (index: number) => 'synthetic-person-' + index;
type Answer = string | number | boolean | string[];
type Mode = 'identified' | 'anonymous';
type Question = EvaluationStructure['sections'][number]['questions'][number];

function template(
  id: number,
  title: string,
  general: number,
  perCommission: number,
  long: boolean,
): EvaluationStructure {
  function questions(start: number, count: number): Question[] {
    return Array.from({ length: count }, (_, n) => {
      const common = { id: uuid(id * 1000 + start + n), description: '', required: n % 11 === 0 };
      const prompt = [
        { type: 'numberScale', label: 'Organización', min: 1, max: 5 },
        {
          type: 'likert',
          label: 'Comunicación',
          options: ['Insuficiente', 'Aceptable', 'Buena', 'Excelente'],
        },
        { type: 'yesNo', label: 'Repetiríamos la actividad' },
        {
          type: 'multipleChoice',
          label: 'Tareas realizadas',
          options: ['Montaje', 'Inventario', 'Limpieza', 'Traslado'],
        },
        { type: 'nps', label: 'Recomendación' },
        {
          type: 'singleChoice',
          label: 'Ritmo de trabajo',
          options: ['Lento', 'Adecuado', 'Rápido'],
        },
        { type: 'date', label: 'Fecha propuesta' },
        { type: 'shortText', label: 'Un aprendizaje' },
        { type: 'tags', label: 'Temas mencionados' },
        { type: 'longText', label: '¿Qué mejorarías?' },
      ] as const;
      const choice = long
        ? prompt[9]
        : count > 30 && n % 20 >= 7 && n % 20 < 19
          ? prompt[0]
          : prompt[n % 10];
      return {
        ...common,
        ...choice,
        ...('options' in choice ? { options: [...choice.options] } : {}),
        label: choice.label + ' ' + String(n + 1).padStart(2, '0'),
      } as Question;
    });
  }
  return {
    title,
    description: 'Plantilla sintética de evaluación',
    sections: [
      {
        id: uuid(id * 1000 + 1),
        title: 'Balance del proyecto',
        description: '',
        audience: 'project',
        questions: questions(100, general),
      },
      {
        id: uuid(id * 1000 + 2),
        title: 'Trabajo de la comisión',
        description: '',
        audience: 'commission',
        questions: questions(200, perCommission),
      },
    ],
  };
}

export async function seedEvaluationDimensions(directory: string) {
  const client = new PGlite(directory + '/db');
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: 'migrations' });
  await client.query("select set_config('bandarlog.group_id',$1,false)", [dimensionGroup.id]);
  const now = new Date().toISOString();
  const group = {
    ...dimensionGroup,
    name: 'Grupo Scout de Pruebas',
    colorPrimary: '#276cae',
    colorSecondary: '#f7c948',
    plan: 'free',
  };
  await db.insert(schema.groups).values(group);
  const key = dimensionToken(205);
  await client.query('insert into bandarlog_api.context_key(id,secret) values(true,$1)', [key]);
  configureGroupSigning(key);
  const scoped = drizzle(scopedPglite(client) as PGlite, { schema });
  await db.insert(schema.users).values(
    Array.from({ length: 97 }, (_, n) => ({
      id: peopleId(n),
      name: 'Persona ficticia ' + String(n + 1).padStart(2, '0'),
      email: 'synthetic-' + n + '@example.test',
      role: n === 0 ? 'admin' : 'member',
      onboardingCompletedAt: now,
      disabledAt: n === 96 ? now : undefined,
    })),
  );
  await db.insert(schema.sessions).values(
    [0, 1, 2, 3, 33].map((n) => ({
      id: createHash('sha256').update(dimensionToken(n)).digest('hex'),
      userId: peopleId(n),
      csrf: dimensionToken(200 + n),
      assurance: 'primary',
      primaryVerifiedAt: now,
      expires: new Date(Date.now() + 86_400_000).toISOString(),
    })),
  );
  const scenarios = [
    {
      n: 1,
      name: 'Campamento de verano',
      title: 'Evaluación habitual',
      people: 32,
      commissions: 10,
      general: 20,
      each: 15,
      long: false,
    },
    {
      n: 2,
      name: 'Campamento de gran grupo',
      title: 'Evaluación de estrés',
      people: 96,
      commissions: 8,
      general: 40,
      each: 40,
      long: false,
    },
    {
      n: 3,
      name: 'Encuentro de equipos',
      title: 'Evaluación de respuestas extensas',
      people: 18,
      commissions: 3,
      general: 4,
      each: 3,
      long: true,
    },
  ];
  const baselineId = uuid(401);
  const stressId = uuid(102);
  const baselineSql = (await readFile('migrations/0050_evaluation_modes.sql', 'utf8'))
    .split('--> statement-breakpoint')
    .find((statement) =>
      statement.includes('CREATE OR REPLACE FUNCTION bandarlog_api.group_evaluation_results'),
    )!
    .replace('group_evaluation_results(p_id', 'p2_fixture_baseline_results(p_id');
  await client.exec(baselineSql);
  try {
    for (const scenario of scenarios) {
      const { n, name, title, people, commissions, general, each, long } = scenario;
      const projectId = 'synthetic-project-' + n;
      const templateId = uuid(n);
      const structure = template(n, title, general, each, long);
      await db.insert(schema.projects).values({ id: projectId, name, type: 'camp' });
      await db.insert(schema.projectMembers).values(
        Array.from({ length: people + 1 }, (_, index) => ({
          id: projectId + '-direct-' + index,
          projectId,
          userId: peopleId(index === people ? 96 : index),
        })),
      );
      const names = [
        'Material',
        'Logística',
        'Cocina',
        'Electricidad',
        'Salud',
        'Transporte',
        'Animación',
        'Comunicación',
        'Entorno',
        'Acogida',
      ];
      const groups = names
        .slice(0, commissions)
        .map((name, index) => ({ id: projectId + '-commission-' + index, name, index }));
      await db
        .insert(schema.commissions)
        .values(
          groups.map(({ id, name }) => ({ id, name, projectId, description: '', icon: 'tent' })),
        );
      const members = groups.flatMap(({ id, index }) =>
        Array.from({ length: people }, (_, person) => person)
          .filter((person) => {
            if (n === 1) {
              if (index === 9 || person === 3) return false;
              if (person === 1) return [0, 1, 3].includes(index);
              if (person === 2) return index === 2;
              if (person === 0) return true;
            }
            if (n === 2 && index === 0) return person < 80;
            return (person + index * 3) % 7 < 2;
          })
          .map((person) => ({
            id: id + '-' + person,
            commissionId: id,
            userId: peopleId(person),
            role: 'scouter',
          })),
      );
      await db.insert(schema.members).values(members);
      await db.insert(schema.evaluationTemplates).values({ id: templateId, structure });
      await db
        .insert(schema.evaluationTemplateVersions)
        .values({ templateId, revision: 1, structure, publishedBy: peopleId(0) });

      const modes: Mode[] = n === 2 ? ['identified', 'anonymous'] : ['identified'];
      for (const mode of modes) {
        const publicationId = uuid(100 + n + (mode === 'anonymous' ? 100 : 0));
        const evaluationId = await db.transaction((tx) =>
          createGroupEvaluation(tx as unknown as Database, {
            title: title + (mode === 'anonymous' ? ' anónima' : ''),
            templateId,
            templateRevision: 1,
            userIds: [],
            responseMode: 'identified',
            audience: { projectId, recipients: 'project' },
            publicationId,
            dueAt: new Date(Date.now() + 86_400_000).toISOString(),
          }),
        );
        if (evaluationId !== publicationId)
          throw Error('Falló la publicación de la evaluación sintética.');
        // Simulate a pre-0067 anonymous publication in this isolated owner fixture.
        if (mode==='anonymous') await db.update(schema.groupEvaluations).set({responseMode:mode}).where(eq(schema.groupEvaluations.id,evaluationId));
        const [evaluation] = await db
          .select()
          .from(schema.groupEvaluations)
          .where(eq(schema.groupEvaluations.id, evaluationId));
        const assignments = await db
          .select()
          .from(schema.groupEvaluationAssignments)
          .where(eq(schema.groupEvaluationAssignments.evaluationId, evaluationId));
        const rows = assignments.flatMap(({ userId, sectionIds }) => {
          const index = Number(userId.split('-').at(-1));
          if (n !== 2 && index % 8 === 7) return [];
          const expanded = expandEvaluation(structure, evaluation.layout!, sectionIds);
          const answers: Record<string, Answer> = {};
          for (const section of expanded.sections) {
            section.questions.forEach((question, q) => {
              if (!question.required && !long && (index + q) % 13 === 1) return;
              const scopeIndex = Math.max(
                0,
                groups.findIndex(({ id }) => id === section.scope?.id) + 1,
              );
              const marker = `R${n}A${index}S${scopeIndex}Q${q}`;
              const variation = index + q + scopeIndex;
              switch (question.type) {
                case 'numberScale':
                  answers[question.id] = 1 + (variation % 5);
                  break;
                case 'nps':
                  answers[question.id] = variation % 11;
                  break;
                case 'yesNo':
                  answers[question.id] = variation % 2 === 0;
                  break;
                case 'likert':
                case 'singleChoice':
                  answers[question.id] = question.options[variation % question.options.length];
                  break;
                case 'multipleChoice':
                  answers[question.id] = [question.options[variation % 3], question.options[3]];
                  break;
                case 'date':
                  answers[question.id] = '2027-07-' + String(1 + (variation % 28)).padStart(2, '0');
                  break;
                case 'tags':
                  answers[question.id] = ['planificación', marker];
                  break;
                case 'shortText':
                  answers[question.id] = marker + ' La revisión anticipada nos ayudó.';
                  break;
                case 'longText':
                  answers[question.id] =
                    marker +
                    ' Inicio. ' +
                    'Preparar el inventario con antelación, revisar las tiendas y repartir las tareas de montaje. '.repeat(
                      long ? 2 + (variation % 39) : 1 + (variation % 3),
                    ) +
                    'Fin ' +
                    marker;
                  break;
              }
            });
          }
          return [{ userId, answers }];
        });
        await groupContext
          .run(group, async () =>
            scoped.execute(sql`
          update group_evaluation_assignments a set revision=1,submitted_at=clock_timestamp(),answers=v.answers
          from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) v("userId" text,answers jsonb)
          where (a.group_id,a.evaluation_id,a.user_id)=(${dimensionGroup.id},${evaluationId},v."userId")
        `),
          )
          .catch((error: Error) => {
            throw error.cause ?? error;
          });
        if (n === 1) {
          const pending = assignments.find(({ userId }) => userId === peopleId(7))!;
          const [first] = expandEvaluation(structure, evaluation.layout!, pending.sectionIds)
            .sections[0].questions;
          await groupContext.run(group, async () =>
            scoped.execute(sql`
            update group_evaluation_assignments set revision=1,
              answers=jsonb_build_object(${first.id}::text,5)
            where (group_id,evaluation_id,user_id)=(${dimensionGroup.id},${evaluationId},${pending.userId})
          `),
          );
        }
        await db
          .update(schema.groupEvaluations)
          .set({ dueAt: '2026-07-30T21:59:59Z', publishedAt: '2026-07-16T08:00:00Z' })
          .where(eq(schema.groupEvaluations.id, evaluationId));
        if (n === 2 && mode === 'identified') {
          // Reuse the same version and values for a historical, non-expanded control.
          await db.insert(schema.groupEvaluations).values({
            id: baselineId,
            title: 'Control histórico de rendimiento',
            templateId,
            templateRevision: 1,
            dueAt: '2026-07-30T21:59:59Z',
            publishedAt: '2026-07-16T08:00:00Z',
          });
          const answers = rows.map(({ userId, answers }) => ({
            userId,
            answers: Object.fromEntries(
              Object.entries(answers).map(([key, value]) => [key.split(':')[1], value]),
            ),
          }));
          await db.execute(sql`
            insert into group_evaluation_assignments (group_id,evaluation_id,user_id,answers,revision,submitted_at)
            select ${dimensionGroup.id},${baselineId},v."userId",v.answers,1,statement_timestamp()
            from jsonb_to_recordset(${JSON.stringify(answers)}::jsonb) v("userId" text,answers jsonb)
          `);
        }
        await db.insert(schema.groupEvaluationConclusions).values({
          evaluationId,
          authorId: peopleId(0),
          body: 'Preparar el material una semana antes del próximo encuentro.',
          scopeBodies: { [groups[0].id]: 'Revisar el inventario entre dos personas.' },
        });
      }
    }
    const comparison = await groupContext.run(group, async () => {
      const statements = {
        antes: sql`select bandarlog_api.p2_fixture_baseline_results(${baselineId}) as summary`,
        despues: sql`select bandarlog_api.group_evaluation_results(${baselineId}) as summary`,
        multidimensional: sql`select bandarlog_api.group_evaluation_results(${stressId}) as summary`,
      };
      const measure = async (statement: typeof statements.antes) => {
        await scoped.execute(statement);
        const start = performance.now();
        const result = await scoped.execute(statement);
        return { ms: performance.now() - start, value: result.rows[0].summary };
      };
      const samples = {
        antes: [] as number[],
        despues: [] as number[],
        multidimensional: [] as number[],
      };
      let identical = true;
      for (let cycle = 0; cycle < 9; cycle++) {
        const first = cycle % 2 ? 'antes' : 'despues';
        const second = cycle % 2 ? 'despues' : 'antes';
        const a = await measure(statements[first]);
        const b = await measure(statements[second]);
        samples[first].push(a.ms);
        samples[second].push(b.ms);
        const comparable=(v:unknown)=>JSON.stringify(v,(key,value)=>key==='openAnswers'?undefined:value);identical &&= comparable(a.value)===comparable(b.value);
        samples.multidimensional.push((await measure(statements.multidimensional)).ms);
      }
      if (!identical) throw Error('Cambió la semántica del informe histórico de referencia.');
      return Object.fromEntries(
        Object.entries(samples).map(([key, values]) => [
          key,
          {
            medianMs: Math.round(values.sort((a, b) => a - b)[4] * 10) / 10,
            samples: values.length,
          },
        ]),
      );
    });
    const storage = await db.execute(sql`
      select e.title, count(*)::int as assignments, pg_column_size(e.layout) as layout_bytes,
        sum(pg_column_size(a.answers))::int as answers_bytes,
        sum(coalesce(pg_column_size(a.section_ids),0)+coalesce(pg_column_size(a.snapshot_commission_ids),0)
          +coalesce(pg_column_size(a.snapshot_name),0))::int as snapshots_bytes
      from group_evaluations e join group_evaluation_assignments a
        on (a.group_id,a.evaluation_id)=(e.group_id,e.id)
      where e.id in (${baselineId},${stressId}) group by e.id,e.title,e.layout
      order by e.title
    `);
    return { comparison, storage: storage.rows };
  } finally {
    await client.close();
  }
}
