import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { expandEvaluation, type EvaluationStructure } from '../shared/evaluations';
import { planEvaluation } from '../server/evaluation-layout';
import { evaluationAnswers } from '../shared/evaluation-answers';

const person = (id: string) => ({ id, name: id });
const section = (audience: 'project' | 'commission' | 'specificCommission', count: number) => ({
  id: randomUUID(),
  title: audience,
  audience,
  description: '',
  questions: Array.from({ length: count }, () => ({
    id: randomUUID(),
    label: 'Pregunta',
    description: '',
    required: true,
    type: 'yesNo' as const,
  })),
});
const material = { id: 'm', name: 'Material', people: [person('1'), person('5')] };
const logistics = { id: 'l', name: 'Logística', people: [person('1')] };
const kitchen = { id: 'c', name: 'Cocina', people: [person('2')] };
const electricity = { id: 'e', name: 'Electricidad', people: [person('1')] };
const project = {
  name: 'Campamento',
  direct: [person('3'), person('1')],
  commissions: [material, logistics, kitchen, electricity, { id: 'v', name: 'Vacía', people: [] }],
};
const structure: EvaluationStructure = {
  title: 'Balance',
  description: '',
  sections: [section('project', 20), section('commission', 15)],
};
const audience = { projectId: 'camp', recipients: 'project' as const };

test('one project questionnaire expands to 65, 35 or 20 questions according to membership', () => {
  const planned = planEvaluation(structure, project, audience, [])!;
  assert.equal(planned.assignments.length, 4);
  assert.deepEqual(planned.preview.emptyCommissions, ['Vacía']);
  assert.equal(planned.preview.minQuestions, 20);
  assert.equal(planned.preview.maxQuestions, 65);
  assert.equal(
    planned.preview.review,
    planEvaluation(structure, project, audience, [])!.preview.review,
  );
  for (const [userId, count] of [
    ['1', 65],
    ['2', 35],
    ['3', 20],
    ['5', 35],
  ] as const) {
    const assignment = planned.assignments.find((entry) => entry.userId === userId)!;
    const expanded = expandEvaluation(structure, planned.layout, assignment.sectionIds);
    assert.equal(expanded.sections.flatMap(({ questions }) => questions).length, count);
  }
  const assignment = planned.assignments.find(({ userId }) => userId === '1')!;
  const expanded = expandEvaluation(structure, planned.layout, assignment.sectionIds);
  const own = expanded.sections.find(({ scope }) => scope?.id === 'm')!.questions[0].id;
  const other = expanded.sections.find(({ scope }) => scope?.id === 'l')!.questions[0].id;
  assert.notEqual(own, other);
  const answers = evaluationAnswers(expanded, 'draft').parse({ [own]: true, [other]: false });
  assert.deepEqual(answers, { [own]: true, [other]: false });
  assert.equal(evaluationAnswers(expanded, 'submission').safeParse(answers).success, false);
  assert.equal(
    evaluationAnswers(expanded, 'draft').safeParse({
      [structure.sections[1].questions[0].id]: true,
    }).success,
    false,
  );
});

test('specific sections only expand for chosen commissions and reject foreign scope and people', () => {
  const specific = section('specificCommission', 2);
  const withSpecific = { ...structure, sections: [...structure.sections, specific] };
  const selected = {
    ...audience,
    recipients: 'selectedCommissions' as const,
    commissionIds: ['m', 'c'],
    specificSections: { [specific.id]: ['m', 'c'] },
  };
  const planned = planEvaluation(withSpecific, project, selected, [])!;
  assert.deepEqual(
    new Set(planned.assignments.map(({ userId }) => userId)),
    new Set(['1', '2', '5']),
  );
  assert.deepEqual(
    planned.preview.commissions.map(({ questions }) => questions),
    [17, 15, 17, 15, 15],
  );
  assert.equal(
    planEvaluation(withSpecific, project, { ...selected, commissionIds: ['m'] }, [])?.preview
      .participants.length,
    2,
  );
  assert.equal(
    planEvaluation(structure, project, { ...audience, recipients: 'manual' }, ['foreign']),
    null,
  );
  assert.equal(
    planEvaluation(structure, project, { ...selected, commissionIds: ['foreign'] }, []),
    null,
  );
});
