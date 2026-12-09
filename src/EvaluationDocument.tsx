import { useId, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { EvaluationResponseStructure, EvaluationStructure } from '../shared/evaluations';
import { CommissionIcon } from './CommissionIcon';
import { Neckerchief } from './Neckerchief';
import type { Commission, ScoutGroup } from './types';
import './evaluation-document.css';

type Distribution = { value: string | number | boolean; count: number };
export type EvaluationSummary = {
  assigned: number;
  submitted: number;
  questions: Record<
    string,
    {
      answered: number;
      distribution: Distribution[];
      assigned?: number | null;
      submitted?: number | null;
    }
  >;
  scopes?: { id: string | null; name: string; assigned: number | null; submitted: number | null }[];
};

const date = new Intl.DateTimeFormat('es-ES', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Europe/Madrid',
});
const number = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 2 });

export function evaluationMean(kind: string, stats: EvaluationSummary['questions'][string]) {
  if (!['numberScale', 'nps'].includes(kind) || !stats.distribution.length || !stats.answered)
    return null;
  return (
    stats.distribution.reduce((sum, entry) => sum + Number(entry.value) * entry.count, 0) /
    stats.answered
  );
}

export function EvaluationStatistics({
  structure,
  summary,
}: {
  structure: EvaluationStructure;
  summary: EvaluationSummary;
}) {
  return structure.sections.map((section) => (
    <section key={section.id} className="evaluation-section">
      <h2>{section.title}</h2>
      {section.questions.map((question) => {
        const stats = summary.questions[question.id];
        if (!stats) return null;
        const mean = evaluationMean(question.type, stats);
        return (
          <div key={question.id} className="evaluation-question">
            <h3>{question.label}</h3>
            <p>
              {stats.answered} respuestas
              {stats.submitted !== null &&
                ' · ' + ((stats.submitted ?? summary.submitted) - stats.answered) + ' omitidas'}
              {stats.assigned != null &&
                stats.submitted != null &&
                ' · ' +
                  (stats.assigned - stats.submitted) +
                  ' pendientes' +
                  ' · ' +
                  (summary.assigned - stats.assigned) +
                  ' no aplicables'}
              {mean !== null && ' · Media ' + number.format(mean)}
            </p>
            {stats.distribution.length > 0 && (
              <ul>
                {stats.distribution.map(({ value, count }) => (
                  <li key={JSON.stringify(value)}>
                    {typeof value === 'boolean' ? (value ? 'Sí' : 'No') : value} · {count}
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </section>
  ));
}

export type EvaluationAnnex = {
  name: string;
  sectionIds?: string[] | null;
  submitted?: false;
  answers: Record<string, string | number | boolean | string[]>;
}[];

export type EvaluationReport = {
  title: string;
  dueAt: string;
  templateRevision: number;
  structure: EvaluationResponseStructure;
  projectName?: string;
  publishedAt?: string | null;
  body: string | null;
  scopeBodies?: Record<string, string>;
  actions?: { id: string; title: string; scopeId?: string | null }[];
};

export function EvaluationDocument({
  report,
  annex,
  summary,
  group,
  commissions,
  onBack,
}: {
  report: EvaluationReport;
  summary: EvaluationSummary;
  annex?: EvaluationAnnex;
  group?: ScoutGroup;
  commissions?: Commission[];
  onBack: () => void;
}) {
  const [cover, setCover] = useState(true);
  const [charts, setCharts] = useState(true);
  const [actions, setActions] = useState(true);
  const [individual, setIndividual] = useState(Boolean(annex));
  const [selectedScopes, setSelectedScopes] = useState<string[]>();
  const scopes = evaluationScopes(report.structure);
  return (
    <EvaluationPrintPreview group={group} onBack={onBack} landscape compact>
      <fieldset className="evaluation-export-options">
        <legend>Contenido del PDF</legend>
        <label>
          <input
            type="checkbox"
            checked={cover}
            onChange={(event) => setCover(event.target.checked)}
          />{' '}
          Portada y resumen
        </label>
        <label>
          <input
            type="checkbox"
            checked={charts}
            onChange={(event) => setCharts(event.target.checked)}
          />{' '}
          Gráficos
        </label>
        <label>
          <input
            type="checkbox"
            checked={actions}
            onChange={(event) => setActions(event.target.checked)}
          />{' '}
          Acciones de mejora
        </label>
        {annex && (
          <label>
            <input
              type="checkbox"
              checked={individual}
              onChange={(event) => setIndividual(event.target.checked)}
            />{' '}
            Respuestas individuales
          </label>
        )}
        {scopes.length > 1 && (
          <details>
            <summary>Ámbitos incluidos</summary>
            {scopes.map(({ key, name }) => (
              <label key={key}>
                <input
                  type="checkbox"
                  checked={!selectedScopes || selectedScopes.includes(key)}
                  onChange={(event) => {
                    const current = selectedScopes ?? scopes.map(({ key }) => key);
                    const next = event.target.checked
                      ? [...current, key]
                      : current.filter((entry) => entry !== key);
                    if (next.length) setSelectedScopes(next);
                  }}
                />{' '}
                {name}
              </label>
            ))}
          </details>
        )}
      </fieldset>
      <EvaluationReportContent
        report={report}
        group={group}
        commissions={commissions}
        summary={summary}
        annex={individual ? annex : undefined}
        selectedScopes={selectedScopes}
        cover={cover}
        charts={charts}
        actions={actions}
      />
    </EvaluationPrintPreview>
  );
}

export function EvaluationMemoDocument({
  reports,
  group,
  onBack,
}: {
  reports: (EvaluationReport & { id: string; summary: EvaluationSummary })[];
  group?: ScoutGroup;
  onBack: () => void;
}) {
  return (
    <EvaluationPrintPreview group={group} onBack={onBack}>
      <h1>Memoria de evaluaciones</h1>
      <p>{reports.length} evaluaciones cerradas</p>
      {reports.map((report) => (
        <section key={report.id} className="evaluation-memo-report">
          <EvaluationReportContent report={report} summary={report.summary} group={group} />
        </section>
      ))}
    </EvaluationPrintPreview>
  );
}

type Section = EvaluationResponseStructure['sections'][number];
type Question = Section['questions'][number];
type Answer = EvaluationAnnex[number]['answers'][string];

export function evaluationScopes(structure: EvaluationResponseStructure) {
  const scopes = new Map<string, { key: string; name: string; sections: Section[] }>();
  for (const section of structure.sections) {
    const key = section.scope?.id ?? 'general';
    const scope = scopes.get(key) ?? { key, name: section.scope?.name ?? 'General', sections: [] };
    scope.sections.push(section);
    scopes.set(key, scope);
  }
  return [...scopes.values()];
}

const openQuestion = ({ type }: Question) => ['shortText', 'longText', 'tags'].includes(type);
const printable = (answer: Answer) =>
  typeof answer === 'boolean'
    ? answer
      ? 'Sí'
      : 'No'
    : Array.isArray(answer)
      ? answer.join(', ')
      : String(answer);
const optionCode = (index: number) => String.fromCharCode(65 + index);
const matrixValue = (question: Question, value: Answer) =>
  'options' in question
    ? (Array.isArray(value) ? value : [value])
        .map((entry) => optionCode(question.options.indexOf(String(entry))))
        .join('')
    : printable(value);

function EvaluationReportContent({
  report,
  group,
  summary,
  annex,
  commissions = [],
  selectedScopes,
  cover = true,
  charts = true,
  actions = true,
}: {
  report: EvaluationReport;
  group?: ScoutGroup;
  summary: EvaluationSummary;
  annex?: EvaluationAnnex;
  commissions?: Commission[];
  selectedScopes?: string[];
  cover?: boolean;
  charts?: boolean;
  actions?: boolean;
}) {
  const id = 'informe-' + useId().replace(/[^a-zA-Z0-9-]/g, '');
  const scopes = evaluationScopes(report.structure).filter(
    ({ key }) => !selectedScopes || selectedScopes.includes(key),
  );
  const selectedSections = new Set(scopes.flatMap(({ sections }) => sections.map(({ id }) => id)));
  const roster = annex
    ?.map((row, index) => ({
      ...row,
      code: 'P' + String(index + 1).padStart(Math.max(2, String(annex.length).length), '0'),
      applies: row.sectionIds ? new Set(row.sectionIds) : null,
    }))
    .filter(({ applies }) => !applies || [...applies].some((id) => selectedSections.has(id)));
  const participants = roster?.filter(({ submitted }) => submitted !== false);
  const hasOpen = (scopes: ReturnType<typeof evaluationScopes>) =>
    scopes.some(({ sections }) =>
      sections.some(({ questions }) =>
        questions.some(
          (question) =>
            openQuestion(question) &&
            participants?.some(({ answers }) => answers[question.id] !== undefined),
        ),
      ),
    );
  const optionSets = new Map<string, { code: string; options: string[] }>();
  for (const { sections } of scopes) {
    for (const { questions } of sections) {
      for (const question of questions) {
        if (!('options' in question)) continue;
        const key = JSON.stringify(question.options);
        if (!optionSets.has(key))
          optionSets.set(key, { code: 'L' + (optionSets.size + 1), options: question.options });
      }
    }
  }
  const dates = new Map<string, string>();
  if (participants) {
    for (const { sections } of scopes) {
      for (const { questions } of sections) {
        for (const question of questions) {
          if (question.type !== 'date') continue;
          for (const { answers } of participants) {
            const answer = answers[question.id];
            if (typeof answer === 'string' && !dates.has(answer))
              dates.set(answer, 'F' + String(dates.size + 1).padStart(2, '0'));
          }
        }
      }
    }
  }
  const conclusions = scopes.flatMap(({ key, name }) => {
    const body = key === 'general' ? report.body : report.scopeBodies?.[key];
    const linked = actions
      ? report.actions?.filter((task) => (task.scopeId ?? 'general') === key)
      : undefined;
    return body || linked?.length ? [{ key, name, body, linked }] : [];
  });
  type Scope = (typeof scopes)[number];
  const renderAggregates = (scopes: Scope[]) => (
    <>
      {scopes.map(({ key, sections }) => (
        <section key={key}>
          {sections.map((section) => (
            <table className="evaluation-print-table evaluation-aggregates" key={section.id}>
              <colgroup>
                <col />
                <col />
                <col />
                <col />
              </colgroup>
              <caption>{section.title}</caption>
              <thead>
                <tr>
                  <th>Pregunta</th>
                  <th>Válidas</th>
                  <th>Media</th>
                  <th>Distribución</th>
                </tr>
              </thead>
              <tbody>
                {section.questions.map((question) => {
                  const stats = summary.questions[question.id];
                  const mean = stats ? evaluationMean(question.type, stats) : null;
                  return (
                    <tr key={question.id}>
                      <th scope="row">{question.label}</th>
                      <td>{stats?.answered ?? '—'}</td>
                      <td>{mean === null ? '—' : number.format(mean)}</td>
                      <td>
                        {participants?.length && question.type === 'tags'
                          ? 'Ver respuestas abiertas'
                          : stats?.distribution
                              .map(({ value, count }) => printable(value) + ' (' + count + ')')
                              .join(' · ') || '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ))}
        </section>
      ))}
    </>
  );
  const renderMatrices = (scopes: Scope[]) =>
    participants && (
      <>
        {scopes.map(({ key, name, sections }) => {
          const rows = sections.flatMap((section) =>
            section.questions
              .filter((q) => !openQuestion(q))
              .map((question) => ({ section, question })),
          );
          const applicable = participants.filter(
            ({ applies }) => !applies || sections.some(({ id }) => applies.has(id)),
          );
          if (!rows.length || !applicable.length) return null;
          const width =
            participants.length > 999 ? 18 : participants.length > 99 || dates.size > 99 ? 23 : 28;
          return (
            <section key={key}>
              {Array.from({ length: Math.ceil(applicable.length / width) }, (_, index) => {
                const columns = applicable.slice(index * width, (index + 1) * width);
                return (
                  <div key={index} className="evaluation-matrix-scroll">
                    <table className="evaluation-print-table evaluation-matrix">
                      <caption>
                        {name} · {columns[0].code}–{columns.at(-1)?.code}
                      </caption>
                      <colgroup>
                        <col className="evaluation-question-column" />
                        <col className="evaluation-matrix-count" />
                        <col className="evaluation-matrix-mean" />
                        {columns.map(({ code }) => (
                          <col key={code} />
                        ))}
                      </colgroup>
                      <thead>
                        <tr>
                          <th>Pregunta</th>
                          <th>n</th>
                          <th>Media</th>
                          {columns.map(({ code }) => (
                            <th key={code} scope="col">
                              {code}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map(({ section, question }, rowIndex) => {
                          const stats = summary.questions[question.id];
                          const mean = stats ? evaluationMean(question.type, stats) : null;
                          return (
                            <tr key={question.id}>
                              <th scope="row">
                                {rowIndex + 1}. {question.label}
                                {'options' in question &&
                                  ' · ' + optionSets.get(JSON.stringify(question.options))?.code}
                              </th>
                              <td>{stats?.answered ?? '—'}</td>
                              <td>{mean === null ? '—' : number.format(mean)}</td>
                              {columns.map(({ code, answers, applies }) => {
                                const value = answers[question.id];
                                return (
                                  <td
                                    key={code}
                                    data-answer={
                                      value === undefined ? undefined : JSON.stringify(value)
                                    }
                                    data-question={question.id}
                                    data-person={code}
                                  >
                                    {value !== undefined
                                      ? question.type === 'date' && typeof value === 'string'
                                        ? dates.get(value)
                                        : matrixValue(question, value)
                                      : applies && !applies.has(section.id)
                                        ? '×'
                                        : '—'}
                                  </td>
                                );
                              })}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                );
              })}
            </section>
          );
        })}
      </>
    );
  const renderOpen = (scopes: Scope[]) => (
    <div className="evaluation-print-open">
      {scopes.flatMap(({ sections }) =>
        sections.flatMap(({ questions }) =>
          questions.filter(openQuestion).map((question) => {
            const entries = participants?.filter(
              ({ answers }) => answers[question.id] !== undefined,
            );
            return (
              !!entries?.length && (
                <section className="evaluation-print-open-question" key={question.id}>
                  <h4>{question.label}</h4>
                  {entries.map(({ code, answers }) => (
                    <p
                      className="evaluation-document-conclusions"
                      key={code}
                      data-question={question.id}
                      data-person={code}
                      data-answer={JSON.stringify(answers[question.id])}
                    >
                      <strong>{code}</strong> · {printable(answers[question.id])}
                    </p>
                  ))}
                </section>
              )
            );
          }),
        ),
      )}
    </div>
  );
  const general = scopes.filter(({ key }) => key === 'general');
  const commissionScopes = scopes.filter(({ key }) => key !== 'general');
  return (
    <>
      <h1>{report.title}</h1>
      {report.projectName && report.projectName !== report.title && <p>{report.projectName}</p>}
      <p>
        Versión {report.templateRevision} ·{' '}
        {report.publishedAt && 'Publicada ' + date.format(new Date(report.publishedAt)) + ' · '}
        Plazo {date.format(new Date(report.dueAt))}
      </p>
      {cover && (
        <section>
          <h2>Resumen ejecutivo</h2>
          <p>
            {summary.submitted} de {summary.assigned} participantes han enviado su evaluación.
          </p>
          {!!summary.scopes?.length && (
            <table className="evaluation-print-table evaluation-scope-summary">
              <thead>
                <tr>
                  <th>Ámbito</th>
                  <th>Participación</th>
                  {charts && <th>Progreso</th>}
                </tr>
              </thead>
              <tbody>
                {scopes.map(({ key, name }) => {
                  const scope = summary.scopes?.find(({ id }) => (id ?? 'general') === key);
                  return (
                    scope && (
                      <tr key={key}>
                        <th scope="row">{name}</th>
                        <td>
                          {scope.assigned === null
                            ? 'Reservada'
                            : scope.submitted + ' / ' + scope.assigned}
                        </td>
                        {charts && (
                          <td>
                            {scope.submitted !== null && !!scope.assigned && (
                              <progress
                                className="evaluation-executive-progress"
                                aria-label={'Participación en ' + name}
                                max={scope.assigned}
                                value={scope.submitted}
                              />
                            )}
                          </td>
                        )}
                      </tr>
                    )
                  );
                })}
              </tbody>
            </table>
          )}
        </section>
      )}
      <nav className="evaluation-document-index" aria-label="Índice del informe">
        <a href={'#' + id + '-results'}>Resultados agregados</a>
        {!!participants?.length && <a href={'#' + id + '-matrix'}>Matrices y equivalencias</a>}
        {hasOpen(general) && <a href={'#' + id + '-open'}>Respuestas abiertas</a>}
        {commissionScopes.map(({ key, name }, index) => (
          <a href={'#' + id + '-commission-' + index} key={key}>
            {name}
          </a>
        ))}
        {!!conclusions.length && <a href={'#' + id + '-conclusions'}>Conclusiones y acciones</a>}
      </nav>
      <section id={id + '-results'}>
        <h2>Resultados agregados</h2>
        {renderAggregates(general)}
      </section>
      {!!participants?.length && (
        <section id={id + '-matrix'}>
          <h2>Anexo de respuestas identificadas</h2>
          <p>
            — Omitida · × No aplicable · A–T remite a la leyenda de opciones de la pregunta. F
            remite a la equivalencia de fecha.
          </p>
          <dl className="evaluation-print-people">
            {(commissionScopes.length && !general.length ? [] : participants).map(
              ({ code, name }) => (
                <div key={code}>
                  <dt>{code}</dt>
                  <dd>{name}</dd>
                </div>
              ),
            )}
          </dl>
          {!!optionSets.size && (
            <dl className="evaluation-print-legend">
              {[...optionSets.values()].map(({ code, options }) => (
                <div key={code}>
                  <dt>{code}</dt>
                  <dd>{options.map((option, i) => optionCode(i) + ' = ' + option).join(' · ')}</dd>
                </div>
              ))}
            </dl>
          )}

          {!!dates.size && (
            <dl className="evaluation-print-people evaluation-print-dates">
              {[...dates].map(([value, code]) => (
                <div key={code}>
                  <dt>{code}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          )}
        </section>
      )}
      {general.length > 0 && renderMatrices(general)}
      {hasOpen(general) && (
        <section id={id + '-open'}>
          <h2>Respuestas abiertas</h2>
          {renderOpen(general)}
        </section>
      )}
      {commissionScopes.map((scope, index) => {
        const { key, name, sections } = scope;
        const live = commissions.find(({ id }) => id === key);
        const sectionIds = new Set(sections.map(({ id }) => id));
        const members = roster?.filter(
          ({ applies }) => applies && [...applies].some((id) => sectionIds.has(id)),
        );
        const stats = summary.scopes?.find(({ id }) => id === key);
        return (
          <section
            className="evaluation-print-commission"
            key={key}
            id={id + '-commission-' + index}
            aria-label={'Comisión ' + name}
          >
            <header className="evaluation-print-commission-cover">
              <div className={group ? 'evaluation-document-header-themed' : undefined}>
                <div className="evaluation-print-commission-heading">
                  <CommissionIcon
                    c={{ icon: sections[0].scope?.icon ?? live?.icon, iconUrl: live?.iconUrl }}
                  />
                  <div>
                    <h2>{name}</h2>
                    {stats?.assigned != null && (
                      <p>
                        {stats.submitted} de {stats.assigned} personas han enviado su evaluación.
                      </p>
                    )}
                  </div>
                </div>
                {group && <EvaluationGroupIdentity group={group} />}
              </div>
              {!!members?.length && (
                <div className="evaluation-print-commission-roster">
                  <h3>Personas asignadas</h3>
                  <ul aria-label={'Personas asignadas a ' + name}>
                    {members.map(({ code, name, submitted }) => (
                      <li key={code}>
                        {submitted !== false && <strong>{code} · </strong>}
                        {name}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </header>
            {renderAggregates([scope])}
            {renderMatrices([scope])}
            {hasOpen([scope]) && (
              <section>
                <h3>Respuestas abiertas</h3>
                {renderOpen([scope])}
              </section>
            )}
          </section>
        );
      })}
      {!!conclusions.length && (
        <section id={id + '-conclusions'}>
          <h2>Conclusiones de Coordinación y acciones de mejora</h2>
          {conclusions.map(({ key, name, body, linked }) => (
            <section key={key}>
              {report.projectName && <h3>{name}</h3>}
              {body && <p className="evaluation-document-conclusions">{body}</p>}
              {!!linked?.length && (
                <ul>
                  {linked.map((task) => (
                    <li key={task.id}>{task.title}</li>
                  ))}
                </ul>
              )}
            </section>
          ))}
        </section>
      )}
    </>
  );
}

export function BlankEvaluationDocument({
  structure,
  group,
  onBack,
}: {
  structure: EvaluationStructure;
  group?: ScoutGroup;
  onBack: () => void;
}) {
  return (
    <EvaluationPrintPreview group={group} onBack={onBack}>
      <h1>{structure.title}</h1>
      {structure.description && <p>{structure.description}</p>}
      {structure.sections.map((section) => (
        <section key={section.id}>
          <h2>{section.title}</h2>
          {section.description && <p>{section.description}</p>}
          {section.questions.map((question) => {
            const options =
              'options' in question
                ? question.options
                : question.type === 'yesNo'
                  ? ['Sí', 'No']
                  : null;
            return (
              <div className="evaluation-question" key={question.id}>
                <h3>
                  {question.label}
                  {question.required ? ' (obligatoria)' : ''}
                </h3>
                {question.description && <p>{question.description}</p>}
                {options ? (
                  <ul className="evaluation-document-options">
                    {options.map((option) => (
                      <li key={option}>{option}</li>
                    ))}
                  </ul>
                ) : (
                  <>
                    {'min' in question && (
                      <p>
                        Escala de {question.min} a {question.max}
                      </p>
                    )}
                    {question.type === 'nps' && <p>Escala de 0 a 10</p>}
                    <div className="evaluation-document-line" aria-hidden="true" />
                    {question.type === 'longText' && (
                      <div className="evaluation-document-line" aria-hidden="true" />
                    )}
                  </>
                )}
              </div>
            );
          })}
        </section>
      ))}
    </EvaluationPrintPreview>
  );
}

function EvaluationGroupIdentity({ group }: { group: ScoutGroup }) {
  return (
    <div className="evaluation-document-group">
      <Neckerchief group={group} />
      <span>{group.name}</span>
    </div>
  );
}

function EvaluationPrintPreview({
  children,
  group,
  onBack,
  landscape,
  compact,
}: {
  children: ReactNode;
  landscape?: boolean;
  compact?: boolean;
  group?: ScoutGroup;
  onBack: () => void;
}) {
  const content = (
    <article
      className={compact ? 'evaluation-document evaluation-compact' : 'evaluation-document'}
      style={
        group
          ? ({
              '--evaluation-group-primary': group.colorPrimary,
              '--evaluation-group-secondary': group.colorSecondary,
            } as CSSProperties)
          : undefined
      }
    >
      <header className={group ? 'evaluation-document-header-themed' : undefined}>
        <div className="evaluation-document-brand">
          <img src="/brand-mark.webp" width="36" height="36" alt="" />
          <span>Bandarlog</span>
        </div>
        {group && <EvaluationGroupIdentity group={group} />}
      </header>
      {children}
    </article>
  );
  return (
    <>
      <div className="evaluation-controls">
        <button type="button" className="secondary" onClick={onBack}>
          Volver
        </button>
        <button type="button" className="primary" onClick={() => window.print()}>
          Imprimir o guardar PDF
        </button>
      </div>
      {content}
      {createPortal(
        <div className="evaluation-print" aria-hidden="true">
          <style media="print">{`@page { size: A4 ${landscape ? 'landscape' : 'portrait'}; margin: 10mm 12mm 13mm; @bottom-right { content: counter(page) " / " counter(pages); font: 9pt sans-serif; } }`}</style>
          {content}
        </div>,
        document.body,
      )}
    </>
  );
}
