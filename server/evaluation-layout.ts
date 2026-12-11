import { createHash, randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { EvaluationLayout, EvaluationStructure } from '../shared/evaluations.js';
import type { Database } from './db.js';
import { projects } from './schema.js';

const id = z.string().min(1).max(200);
export const projectAudience = z.strictObject({
  projectId: id,
  recipients: z.enum(['project', 'commissions', 'selectedCommissions', 'manual']),
  commissionIds: z.array(id).optional(),
  specificSections: z.record(z.uuid(), z.array(id).min(1)).optional(),
});

type Input = z.infer<typeof projectAudience>;
type ProjectSnapshot = {
  name: string;
  direct: { id: string; name: string }[];
  commissions: {
    id: string;
    name: string;
    icon?: string;
    people: { id: string; name: string }[];
  }[];
};

export function projectPeopleIds(project: ProjectSnapshot) {
  return [...new Set([
    ...project.direct.map(({ id }) => id),
    ...project.commissions.flatMap(({ people }) => people.map(({ id }) => id)),
  ])];
}

export async function readEvaluationProject(tx: Database, projectId: string) {
  const [project] = await tx
    .select({
      name: projects.name,
      direct: sql<ProjectSnapshot['direct']>`coalesce((
      select jsonb_agg(jsonb_build_object('id',u.id,'name',u.name) order by u.name,u.id)
      from project_members pm join users u on (u.group_id,u.id)=(pm.group_id,pm.user_id)
      where (pm.group_id,pm.project_id)=(projects.group_id,projects.id) and u.disabled_at is null
    ),'[]'::jsonb)`,
      commissions: sql<ProjectSnapshot['commissions']>`coalesce((
      select jsonb_agg(jsonb_build_object('id',c.id,'name',c.name,'icon',c.icon,'people',coalesce((
        select jsonb_agg(jsonb_build_object('id',u.id,'name',u.name) order by u.name,u.id)
        from members m join users u on (u.group_id,u.id)=(m.group_id,m.user_id)
        where (m.group_id,m.commission_id)=(c.group_id,c.id) and u.disabled_at is null
      ),'[]'::jsonb)) order by c.name,c.id)
      from commissions c where (c.group_id,c.project_id)=(projects.group_id,projects.id)
      and c.deleted_at is null
    ),'[]'::jsonb)`,
    })
    .from(projects)
    .where(eq(projects.id, projectId));
  return project;
}

export function planEvaluation(
  template: EvaluationStructure,
  project: ProjectSnapshot,
  input: Input,
  manual: string[],
) {
  const people = new Map(project.direct.map((person) => [person.id, person]));
  const commissions = new Map(project.commissions.map((commission) => [commission.id, commission]));
  const commissionsByUser = new Map<string, string[]>();
  for (const commission of project.commissions) {
    for (const person of commission.people) {
      people.set(person.id, person);
      const ids = commissionsByUser.get(person.id) ?? [];
      ids.push(commission.id);
      commissionsByUser.set(person.id, ids);
    }
  }
  const selected = new Set(input.commissionIds);
  if ([...selected].some((id) => !commissions.has(id))) return null;
  if (input.recipients === 'selectedCommissions' && !selected.size) return null;
  const target =
    input.recipients === 'selectedCommissions'
      ? project.commissions.filter(({ id }) => selected.has(id))
      : project.commissions;
  const recipients =
    input.recipients === 'manual'
      ? new Set(manual)
      : input.recipients === 'project'
        ? new Set(people.keys())
        : new Set(target.flatMap(({ people }) => people.map(({ id }) => id)));
  if (!recipients.size || [...recipients].some((id) => !people.has(id))) return null;

  const specific = input.specificSections ?? {};
  if (
    Object.keys(specific).some(
      (id) =>
        !template.sections.some(
          (section) => section.id === id && section.audience === 'specificCommission',
        ),
    )
  )
    return null;
  const allowedCommissions = new Set(commissions.keys());
  const membership = new Map<string, Set<string>>();
  const scopes = new Map<
    string | null,
    { name: string; questions: number; participants: number }
  >();
  const layout: EvaluationLayout = { projectName: project.name, instances: [] };
  const counts = new Map<string, number>();
  const enrollments = new Map([...recipients].map((id) => [id, [] as string[]]));
  const add = (
    section: EvaluationStructure['sections'][number],
    scope: EvaluationLayout['instances'][number]['scope'],
  ) => {
    const id = randomUUID();
    layout.instances.push({ id, sectionId: section.id, scope });
    const stats = scopes.get(scope.id) ?? { name: scope.name, questions: 0, participants: 0 };
    stats.questions += section.questions.length;
    const eligible = scope.id === null ? recipients : membership.get(scope.id)!;
    stats.participants = eligible.size;
    scopes.set(scope.id, stats);
    for (const userId of eligible) {
      enrollments.get(userId)!.push(id);
      counts.set(userId, (counts.get(userId) ?? 0) + section.questions.length);
    }
  };

  for (const commission of project.commissions)
    membership.set(
      commission.id,
      new Set(commission.people.map(({ id }) => id).filter((id) => recipients.has(id))),
    );
  for (const section of template.sections) {
    if (!section.audience || section.audience === 'project')
      add(section, { id: null, name: 'General' });
    else if (
      section.audience === 'specificCommission' &&
      (!specific[section.id]?.length ||
        specific[section.id].some((id) => !allowedCommissions.has(id)))
    )
      return null;
  }
  for (const { id, name, icon } of project.commissions) {
    for (const section of template.sections) {
      if (section.audience === 'commission' || specific[section.id]?.includes(id))
        add(section, { id, name, icon });
    }
  }
  if (counts.size !== recipients.size) return null;
  const sizes = [...counts.values()];
  const assignments = [...enrollments].map(([userId, sectionIds]) => ({
    userId,
    sectionIds,
    name: people.get(userId)!.name,
    commissionIds: commissionsByUser.get(userId) ?? [],
  }));
  const preview = {
    participants: [...recipients].map((id) => people.get(id)!),
    commissions: [...scopes].flatMap(([id, scope]) => (id === null ? [] : [{ id, ...scope }])),
    generalQuestions: scopes.get(null)?.questions ?? 0,
    minQuestions: sizes.reduce((min, n) => Math.min(min, n), Infinity),
    maxQuestions: sizes.reduce((max, n) => Math.max(max, n), 0),
    emptyCommissions: project.commissions
      .filter(({ people }) => !people.length)
      .map(({ name }) => name),
  };
  const snapshot = assignments.map(({ userId, commissionIds }) => [userId, commissionIds]);
  const review = createHash('sha256')
    .update(JSON.stringify([project.name, snapshot, preview]))
    .digest('hex');
  return { layout, assignments, preview: { ...preview, review } };
}
