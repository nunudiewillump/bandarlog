import { createHash, randomUUID } from 'node:crypto';
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import type { Database } from './db.js';
import { readEvaluationProject } from './evaluation-layout.js';
import {
  evaluationTemplateVersions as versions,
  groupEvaluations as evaluations,
  groupEvaluationAssignments as assignments,
} from './schema.js';

export async function planEvaluationRecovery(tx: Database, projectId: string, templateId: string) {
  const [evaluation] = await tx
    .select({
      id: evaluations.id,
      originalMembers: evaluations.recoveryMembers,
      title: evaluations.title,
      dueAt: evaluations.dueAt,
      expired: sql<boolean>`${evaluations.dueAt} <= clock_timestamp()`,
      layout: evaluations.layout,
      commissionId: evaluations.commissionId,
      responseMode: evaluations.responseMode,
      structure: versions.structure,
    })
    .from(evaluations)
    .innerJoin(
      versions,
      and(
        eq(versions.groupId, evaluations.groupId),
        eq(versions.templateId, evaluations.templateId),
        eq(versions.revision, evaluations.templateRevision),
      ),
    )
    .where(
      and(
        eq(evaluations.projectId, projectId),
        eq(evaluations.templateId, templateId),
        sql`${evaluations.cancelledAt} IS NULL AND (${evaluations.responseMode} <> 'anonymous' OR ${evaluations.dueAt}>clock_timestamp())`,
        isNotNull(evaluations.closureEventNo),
      ),
    )
    .orderBy(
      sql`greatest(${evaluations.closureEventNo}, (
    select max(h.event_no) from project_lifecycle_events h
    where (h.group_id,h.project_id,h.recovered_evaluation_id) =
      (${evaluations.groupId},${evaluations.projectId},${evaluations.id})
  )) desc`,
      evaluations.id,
    )
    .limit(1);
  if (!evaluation) return null;
  const project = await readEvaluationProject(tx, projectId);
  if (!project) return null;
  const roster = await tx.execute(sql`
    select * from bandarlog_api.evaluation_recovery_roster(${projectId}, ${evaluation.id})
  `);
  const existing = new Set(roster.rows.map((row) => row.user_id));
  const people = new Map(
    project.direct.map(({ id, name }) => [id, { name, commissionIds: [] as string[] }]),
  );
  for (const commission of project.commissions) {
    for (const { id, name } of commission.people) {
      const person = people.get(id) ?? { name, commissionIds: [] };
      person.commissionIds.push(commission.id);
      people.set(id, person);
    }
  }

  const originalMembers = new Set(evaluation.originalMembers ?? []);
  const missing = [...people].filter(
    ([id]) =>
      !existing.has(id) && !originalMembers.has(id) && evaluation.responseMode !== 'collective',
  );
  const layout = evaluation.layout && {
    ...evaluation.layout,
    instances: [...evaluation.layout.instances],
  };
  const sections = evaluation.structure.sections;
  if (layout && missing.length) {
    const newScopes = new Set(missing.flatMap(([, person]) => person.commissionIds));
    for (const { id, name, icon } of project.commissions) {
      if (!newScopes.has(id)) continue;
      const scope = layout.instances.find((instance) => instance.scope.id === id)?.scope ?? {
        id,
        name,
        icon,
      };
      for (const section of sections) {
        if (
          section.audience === 'commission' &&
          !layout.instances.some(
            (instance) => instance.sectionId === section.id && instance.scope.id === id,
          )
        )
          layout.instances.push({ id: randomUUID(), sectionId: section.id, scope });
      }
    }
  }
  const sectionSize = new Map(sections.map(({ id, questions }) => [id, questions.length]));
  const legacyScoped = roster.rows.some((row) => row.scoped);
  const additions = missing.flatMap(([userId, person]) => {
    if (evaluation.commissionId && !person.commissionIds.includes(evaluation.commissionId))
      return [];
    const blocks = layout
      ? layout.instances.filter(
          ({ scope }) => scope.id === null || person.commissionIds.includes(scope.id),
        )
      : sections
          .filter(
            ({ audience }) =>
              (evaluation.commissionId && !legacyScoped) ||
              audience === 'project' ||
              (!legacyScoped && !audience),
          )
          .map(({ id }) => ({ id, sectionId: id, scope: { id: null, name: 'General' } }));
    if (!blocks.length) return [];
    return [
      {
        userId,
        ...person,
        sectionIds: blocks.map(({ id }) => id),
        scopes: [...new Set(blocks.map(({ scope }) => scope.name))],
        questions: blocks.reduce(
          (sum, { sectionId }) => sum + (sectionSize.get(sectionId) ?? 0),
          0,
        ),
      },
    ];
  });
  const participants = additions.map(({ userId, name, scopes, questions }) => ({
    id: userId,
    name,
    scopes,
    questions,
  }));
  const review = createHash('sha256')
    .update(
      JSON.stringify([
        evaluation.id,
        evaluation.dueAt,
        layout?.instances.map(({ sectionId, scope }) => [sectionId, scope]),
        participants,
        additions.map(({ commissionIds }) => commissionIds),
      ]),
    )
    .digest('hex');
  return {
    originalInstanceCount: evaluation.layout?.instances.length ?? 0,
    layout,
    additions,
    preview: {
      id: evaluation.id,
      title: evaluation.title,
      dueAt: evaluation.dueAt,
      expired: evaluation.expired,
      historicalRoster: evaluation.originalMembers === null,
      existing: existing.size,
      participants,
      review,
    },
  };
}

export async function applyEvaluationRecovery(
  tx: Database,
  projectId: string,
  eventNo: number,
  plan: NonNullable<Awaited<ReturnType<typeof planEvaluationRecovery>>>,
  dueAt: string,
  actor: string,
) {
  const { preview, layout, additions } = plan;
  const updated = await tx.execute(sql`select bandarlog_api.apply_evaluation_recovery(
    ${projectId}, ${preview.id}, ${eventNo}::bigint, ${preview.dueAt}::timestamptz, ${dueAt}::timestamptz,
    ${layout ? JSON.stringify(layout) : null}::jsonb, ${actor}
  ) as applied`);
  if (updated.rows[0]?.applied !== true) return false;
  for (let offset = 0; offset < additions.length; offset += 4000) {
    await tx.insert(assignments).values(
      additions.slice(offset, offset + 4000).map(({ userId, name, commissionIds, sectionIds }) => ({
        evaluationId: preview.id,
        userId,
        sectionIds,
        snapshotName: name,
        snapshotCommissionIds: commissionIds,
      })),
    );
  }
  return true;
}
