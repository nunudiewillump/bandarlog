import { useEffect, useState } from 'react';
import { api, ApiError } from './api';
import { deadlineDay, deadlineISO } from './deadline';
import { Select } from './Select';
import {
  EvaluationDocument,
  EvaluationMemoDocument,
  type EvaluationReport,
  EvaluationStatistics,
  evaluationMean,
  evaluationScopes,
  type EvaluationSummary,
  type EvaluationAnnex,
} from './EvaluationDocument';
import type { Commission, Project, ScoutGroup } from './types';
import {
  expandEvaluation,
  type EvaluationLayout,
  type EvaluationResponseStructure,
} from '../shared/evaluations';

type Evaluation = {
  participation?: { assigned: number; submitted: number; latest?: string };
  projectId?: string;
  revision: number;
  frozenAt?: string;
  cancelledAt?: string;
  cutoff?: string;
  conclusionDate?: string;
  id: string;
  title: string;
  dueAt: string;
  open: boolean;
  paused?: boolean;
  responseMode?: 'identified' | 'anonymous' | 'collective';
  templateRevision: number;
};
type Result = Omit<Evaluation, 'id'> & {
  structure: EvaluationResponseStructure;
  projectName?: string;
  scopeBodies?: Record<string, string>;
  body: string | null;
  actions?: { id: string; title: string; scopeId?: string | null }[];
  conclusionRevision: number | null;
  summary: EvaluationSummary | null;
};

type ComparableReport = EvaluationReport & {
  id: string;
  templateId?: string;
  summary: EvaluationSummary;
};
function hydrateReport<T extends { structure: EvaluationResponseStructure }>(
  report: T & { layout?: EvaluationLayout | null },
): T {
  const { layout } = report;
  if (!layout) return report;
  return {
    ...report,
    projectName: layout.projectName,
    structure: expandEvaluation(report.structure, layout),
  };
}
type DeadlineRevision = { changedAt: string; dueAt: string; reason: string };

const endpoint = '/group-evaluations/manage';
const date = new Intl.DateTimeFormat('es-ES', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Europe/Madrid',
});

function stateLabel(item: Omit<Evaluation, 'id'>) {
  return item.cancelledAt
    ? 'Cancelada'
    : item.paused
      ? 'Pausada por reapertura del proyecto'
      : item.open
        ? item.frozenAt
          ? 'Reabierta'
          : 'Abierta'
        : 'Finalizada';
}
function participation({ participation: p }: Omit<Evaluation, 'id'>) {
  return (
    p && (
      <span>
        {p.submitted}/{p.assigned} · {Math.round((100 * p.submitted) / Math.max(1, p.assigned))} %
      </span>
    )
  );
}
export default function EvaluationResults({
  onBack,
  onNavigate,
  tabs,
  group,
  canViewIndividuals,
  projects,
  commissions,
  initialResultId,
  onCreateAction,
  onOpenTask,
}: {
  onBack: () => void;
  onNavigate: (id: string) => void;
  tabs: React.ReactNode;
  group?: ScoutGroup;
  canViewIndividuals: boolean;
  projects: Project[];
  commissions?: Commission[];
  initialResultId: string | null;
  onCreateAction: (action: {
    id: string;
    revision: number;
    title: string;
    scopeId?: string;
  }) => void;
  onOpenTask: (id: string) => void;
}) {
  const [memo, setMemo] = useState<
    (EvaluationReport & { id: string; summary: EvaluationSummary })[]
  >([]);
  const [comparison, setComparison] = useState<ComparableReport[]>([]);
  const [revisions, setRevisions] = useState<{ revision: number; created_at: string }[] | null>(
    null,
  );
  const [deadline, setDeadline] = useState<string | null>(null);
  const [people, setPeople] = useState<{ name: string; sent: boolean }[]>();
  const [changes, setChanges] = useState<DeadlineRevision[]>();
  const [memoSelection, setMemoSelection] = useState<string[]>([]);
  const [annex, setAnnex] = useState<EvaluationAnnex>();
  const [preview, setPreview] = useState(false);
  const [scopeKey, setScopeKey] = useState('general');
  const [showIndividuals, setShowIndividuals] = useState(false);
  const [compareScopes, setCompareScopes] = useState(false);
  const [filters, setFilters] = useState({ projectId: '', status: '' });
  const [items, setItems] = useState<Evaluation[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [selected, setSelected] = useState<{ id: string; result: Result } | null>(null);
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    setStatus('');
    try {
      await work();
    } catch (cause) {
      if (cause instanceof ApiError && [401, 403, 428].includes(cause.status)) {
        setSelected(null);
        setPeople(undefined);
        setAnnex(undefined);
        setItems([]);
        setBody('');
        setMemo([]);
        setComparison([]);
        setChanges(undefined);
      }
      setError(cause instanceof Error ? cause.message : 'Inténtalo de nuevo.');
    } finally {
      setBusy(false);
    }
  }

  async function list(cursor?: string, selectedFilters = filters) {
    const params = new URLSearchParams();
    if (cursor) params.set('after', cursor);
    if (selectedFilters.projectId) params.set('projectId', selectedFilters.projectId);
    if (selectedFilters.status) params.set('status', selectedFilters.status);
    const result = await api(endpoint + (params.size ? '?' + params.toString() : ''));
    setItems((previous) => (cursor ? [...previous, ...result.items] : result.items));
    setNext(result.next);
  }

  function filter(key: 'projectId' | 'status', value: string) {
    const selectedFilters = { ...filters, [key]: value };
    setFilters(selectedFilters);
    setItems([]);
    setNext(null);
    void run(() => list(undefined, selectedFilters));
  }

  async function openResult(id: string) {
    const result = hydrateReport<Result>(await api(endpoint + '/' + id));
    setSelected({ id, result });
    setDeadline(null);
    setScopeKey('general');
    setShowIndividuals(false);
    setCompareScopes(false);
    setAnnex(undefined);
    setBody(result.body ?? '');
  }

  useEffect(() => {
    void run(() => (initialResultId ? openResult(initialResultId) : list()));
  }, []);

  const result = selected?.result;
  const summary = result?.summary;
  const scopes = result ? evaluationScopes(result.structure) : [];
  const scopeId = scopeKey === 'general' ? undefined : scopeKey;
  const savedBody = (scopeId ? result?.scopeBodies?.[scopeId] : result?.body) ?? '';
  const shownScope = scopes.find(({ key }) => key === scopeKey);
  const scopeActions =
    result?.actions?.filter((task) => (task.scopeId ?? undefined) === scopeId) ?? [];
  const allowAnnex = canViewIndividuals && result?.responseMode !== 'anonymous';
  if (comparison.length) {
    const comparable = comparison.every(
      (report) =>
        report.templateId &&
        report.templateId === comparison[0].templateId &&
        report.templateRevision === comparison[0].templateRevision,
    );
    const comparisonKey = (scope: string | null, question: string) =>
      JSON.stringify([scope, question.split(':').at(-1)]);
    const questionsByReport = new Map(
      comparison.map(({ id, structure }) => [
        id,
        new Map(
          structure.sections.flatMap((section) =>
            section.questions.map((question) => [
              comparisonKey(section.scope?.id ?? null, question.id),
              question.id,
            ]),
          ),
        ),
      ]),
    );
    return (
      <section className="evaluation-flow">
        <h1>Comparar evaluaciones</h1>
        <button type="button" className="secondary" onClick={() => setComparison([])}>
          Volver
        </button>
        <dl>
          {comparison.map(({ id, title, summary }) => (
            <div key={id}>
              <dt>{title}</dt>
              <dd>
                {summary.submitted} de {summary.assigned} respuestas
              </dd>
            </div>
          ))}
        </dl>
        {comparable ? (
          <div
            className="evaluation-comparison"
            role="region"
            aria-label="Comparación por pregunta"
            tabIndex={0}
          >
            <table>
              <thead>
                <tr>
                  <th scope="col">Pregunta</th>
                  {comparison.map(({ id, title }) => (
                    <th key={id} scope="col">
                      {title}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {comparison[0].structure.sections.flatMap((section) =>
                  section.questions.map((question) => (
                    <tr key={question.id}>
                      <th scope="row">{question.label}</th>
                      {comparison.map(({ id, summary }) => {
                        const match = questionsByReport
                          .get(id)
                          ?.get(comparisonKey(section.scope?.id ?? null, question.id));
                        const stats = match && summary.questions[match];
                        if (!stats) return <td key={id}>—</td>;
                        const mean = evaluationMean(question.type, stats);
                        return (
                          <td key={id}>
                            {stats.answered} respuestas
                            {mean === null
                              ? ''
                              : ' · Media ' +
                                mean.toLocaleString('es-ES', { maximumFractionDigits: 2 })}
                            {!!stats.distribution.length && (
                              <ul>
                                {stats.distribution.map((entry) => (
                                  <li key={String(entry.value)}>
                                    {typeof entry.value === 'boolean'
                                      ? entry.value
                                        ? 'Sí'
                                        : 'No'
                                      : entry.value}{' '}
                                    · {entry.count}
                                  </li>
                                ))}
                              </ul>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  )),
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <p>Para comparar preguntas, selecciona evaluaciones de la misma plantilla y versión.</p>
        )}
      </section>
    );
  }
  if (memo.length)
    return <EvaluationMemoDocument reports={memo} group={group} onBack={() => setMemo([])} />;
  if (preview && result && summary)
    return (
      <EvaluationDocument
        report={{ ...result, dueAt: result.cutoff ?? result.dueAt }}
        commissions={commissions}

        summary={summary}
        group={group}
        onBack={() => {
          setPreview(false);
        }}
      />
    );
  if (!selected || !result)
    return (
      <section className="evaluation-flow evaluation-index" aria-busy={busy}>
        <div className="evaluation-heading">
          <h1>Evaluaciones</h1>
          <button className="primary" onClick={onBack}>
            + Nueva evaluación
          </button>
        </div>
        {tabs}
        {error && <p role="alert">{error}</p>}
        {busy && <p role="status">Cargando evaluaciones…</p>}
        <div className="evaluation-controls">
          {(next || error || memoSelection.length >= 2) && (
            <Select
              aria-label="Opciones del histórico"
              value=""
              disabled={busy}
              onChange={(event) => {
                const action = event.target.value;
                if (action === 'save' || action === 'versions') {
                  void run(async () => {
                    const value = await api(endpoint + '/consolidation', 'POST', {
                      ids: memoSelection,
                      action: action === 'save' ? 'save' : 'list',
                    });
                    if (action === 'save') {
                      setStatus('Consolidación guardada · versión ' + value.revision);
                      setRevisions(null);
                    } else setRevisions(value);
                  });
                } else if (action === 'memo' || action === 'compare') {
                  void run(async () => {
                    const { reports } = await api(endpoint + '/memo', 'POST', {
                      ids: memoSelection,
                    });
                    if (action === 'compare')
                      setComparison(reports.map(hydrateReport<ComparableReport>));
                    else setMemo(reports.map(hydrateReport<ComparableReport>));
                  });
                } else void run(() => list(error ? undefined : (next ?? undefined)));
              }}
            >
              <option value="" disabled>
                Opciones del histórico
              </option>
              {(next || error) && <option value="load">{error ? 'Recargar' : 'Ver más'}</option>}
              {memoSelection.length >= 2 && (
                <>
                  <option value="memo">Preparar memoria conjunta</option>
                  <option value="compare">Comparar resultados</option>
                  <option value="save">Guardar versión consolidada</option>
                  <option value="versions">Ver versiones consolidadas</option>
                </>
              )}
            </Select>
          )}
        </div>
        {status && <p role="status">{status}</p>}
        {revisions && (
          <label>
            Versiones consolidadas
            <Select
              value=""
              onChange={(event) => {
                const revision = Number(event.target.value);
                void run(async () =>
                  setMemo(
                    await api(endpoint + '/consolidation', 'POST', {
                      ids: memoSelection,
                      action: 'open',
                      revision,
                    }),
                  ),
                );
              }}
            >
              <option value="" disabled>
                {revisions.length
                  ? 'Elige una versión'
                  : 'Aún no hay versiones para esta selección'}
              </option>
              {revisions.map((item) => (
                <option key={item.revision} value={item.revision}>
                  Versión {item.revision} · {date.format(new Date(item.created_at))}
                </option>
              ))}
            </Select>
          </label>
        )}
        <div className="evaluation-filters">
          <label>
            <span id="history-project-label">Proyecto</span>
            <select
              aria-labelledby="history-project-label"
              disabled={busy}
              value={filters.projectId}
              onChange={(event) => filter('projectId', event.target.value)}
            >
              <option value="">Todos</option>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span id="history-status-label">Estado</span>
            <select
              aria-labelledby="history-status-label"
              disabled={busy}
              value={filters.status}
              onChange={(event) => filter('status', event.target.value)}
            >
              <option value="">Todos</option>
              <option value="open">Abiertas</option>
              <option value="paused">Pausadas</option>
              <option value="closed">Finalizadas</option>
              <option value="cancelled">Canceladas</option>
            </select>
          </label>
        </div>
        {!busy && !items.length && !error && (
          <p>
            {filters.projectId || filters.status
              ? 'No hay evaluaciones con estos filtros.'
              : 'Todavía no hay evaluaciones publicadas.'}
          </p>
        )}
        <ul className="evaluation-template-list">
          {items.map((item) => (
            <li key={item.id}>
              <span>
                <strong>{item.title}</strong>
                <small>{projects.find((p) => p.id === item.projectId)?.name}</small>
                <span>
                  {stateLabel(item)} · {participation(item)}
                </span>
                <small>{date.format(new Date(item.dueAt))}</small>
              </span>
              <div className="evaluation-row-actions">
                <button className="secondary" disabled={busy} onClick={() => onNavigate(item.id)}>
                  Ver evaluación
                </button>
                {!item.open && !item.paused && !item.cancelledAt && (
                  <label className="evaluation-checkbox">
                    <input
                      type="checkbox"
                      aria-label={'Incluir en memoria: ' + item.title}
                      checked={memoSelection.includes(item.id)}
                      disabled={
                        busy || (memoSelection.length >= 8 && !memoSelection.includes(item.id))
                      }
                      onChange={(event) => {
                        const checked = event.currentTarget.checked;
                        setRevisions(null);
                        setMemoSelection((previous) =>
                          checked
                            ? [...previous, item.id]
                            : previous.filter((id) => id !== item.id),
                        );
                      }}
                    />
                    Memoria
                  </label>
                )}
              </div>
            </li>
          ))}
        </ul>
      </section>
    );

  const path = endpoint + '/' + selected.id;
  const pending = (result.participation?.assigned ?? 0) - (result.participation?.submitted ?? 0);
  const extra = (result.participation?.submitted ?? 0) - (summary?.submitted ?? 0);
  function transition(action: 'close' | 'cancel' | 'deadline' | 'reopen') {
    if (body !== savedBody && !confirm('Hay conclusiones sin guardar. ¿Descartar los cambios?'))
      return;
    if (
      action === 'close' &&
      !confirm(
        'Hay ' +
          result!.participation?.submitted +
          ' respuestas y ' +
          pending +
          ' pendientes. Se consolidarán los resultados y se bloquearán los envíos. ¿Cerrar evaluación?',
      )
    )
      return;
    if (
      action === 'cancel' &&
      !confirm(
        'Se interrumpirán los envíos y avisos. Se conservarán las respuestas y el último cierre. ¿Cancelar evaluación?',
      )
    )
      return;
    void run(async () => {
      await api(path + '/deadline', 'PUT', {
        action,
        previous: result!.dueAt,
        revision: result!.revision,
        dueAt: deadline ? deadlineISO(deadline) : undefined,
      });
      setChanges(undefined);
      setPeople(undefined);
      await openResult(selected!.id);
    });
  }
  return (
    <form
      className="evaluation-flow"
      aria-busy={busy}
      onSubmit={(event) => {
        event.preventDefault();
        if (busy || !summary || !body.trim()) return;
        void run(async () => {
          const saved = await api(endpoint + '/' + selected.id + '/conclusion', 'PUT', {
            body,
            revision: result.conclusionRevision ?? 0,
            scopeId,
          });
          setSelected({
            ...selected,
            result: {
              ...result,
              body: scopeId ? result.body : saved.body,
              scopeBodies: saved.scopeBodies,
              conclusionRevision: saved.revision,
              conclusionDate: new Date().toISOString(),
            },
          });
          setBody(saved.body);
          setStatus('Conclusiones guardadas.');
        });
      }}
    >
      <h1>{result.title}</h1>
      {result.projectName && result.projectName !== result.title && <p>{result.projectName}</p>}
      <p>
        Versión {result.templateRevision} · Plazo {date.format(new Date(result.dueAt))}
      </p>
      {error && <p role="alert">{error}</p>}
      <p role="status">{busy ? 'Guardando…' : status}</p>
      <div className="evaluation-controls">
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => {
            if (body !== savedBody && !window.confirm('¿Volver sin guardar los cambios?')) return;
            onNavigate('');
          }}
        >
          Volver
        </button>
        {summary && (
          <button
            type="submit"
            className="primary"
            disabled={busy || !body.trim() || body === savedBody}
          >
            Guardar conclusiones
          </button>
        )}
      </div>
      <h2>Participación</h2>
      <p>
        {stateLabel(result)} · {participation(result)} · {pending} pendientes
      </p>
      {result.cutoff && (
        <p>
          Último cierre consolidado · {date.format(new Date(result.cutoff))} · {summary?.submitted}{' '}
          respuestas
        </p>
      )}
      {result.open && result.frozenAt && (
        <p role="status">
          Evaluación reabierta. Hay {extra} nuevas respuestas pendientes de incorporar a los
          resultados. Se actualizarán al cerrar la evaluación.
        </p>
      )}
      {result.conclusionDate &&
        result.participation?.latest &&
        Date.parse(result.conclusionDate) < Date.parse(result.participation.latest) && (
          <p>
            Hay nuevas respuestas desde la última actualización de las conclusiones. Puedes
            revisarlas y actualizar el informe.
          </p>
        )}
      <div className="evaluation-controls">
        {result.responseMode !== 'anonymous' && (
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() =>
              people
                ? setPeople(undefined)
                : void run(async () => setPeople((await api(path + '/people')).people))
            }
          >
            {people ? 'Ocultar' : 'Ver'} participantes
          </button>
        )}
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() =>
            changes
              ? setChanges(undefined)
              : void run(async () => setChanges(await api(path + '/deadline')))
          }
        >
          Historial de plazos
        </button>
        {(result.open ||
          (!result.paused &&
            !result.cancelledAt &&
            pending > 0 &&
            result.responseMode !== 'anonymous')) && (
          <button type="button" disabled={busy} className="primary" onClick={() => setDeadline('')}>
            {result.open ? 'Modificar plazo' : 'Reabrir evaluación'}
          </button>
        )}
        {result.open && (
          <button
            className="secondary"
            type="button"
            disabled={busy}
            onClick={() => transition('close')}
          >
            Cerrar ahora
          </button>
        )}
        {summary && (
          <button type="button" className="primary" onClick={() => setPreview(true)}>
            Exportar PDF consolidado
          </button>
        )}
      </div>
      {deadline !== null && (
        <fieldset className="evaluation-section">
          {!result.open && (
            <p>
              Las personas que todavía no hayan respondido podrán hacerlo hasta la nueva fecha de
              cierre. Los resultados actuales se mantendrán disponibles hasta que la evaluación
              vuelva a finalizar.
            </p>
          )}
          <label>
            Nueva fecha de cierre (Madrid)
            <input
              type="date"
              value={deadline}
              min={deadlineDay(new Date().toISOString())}
              onChange={(event) => setDeadline(event.target.value)}
            />
          </label>
          <div className="evaluation-controls">
            <button type="button" className="secondary" onClick={() => setDeadline(null)}>
              Cancelar
            </button>
            <button
              type="button"
              className="primary"
              disabled={busy || !deadline}
              onClick={() => transition(result.open ? 'deadline' : 'reopen')}
            >
              {result.open ? 'Guardar plazo' : 'Reabrir evaluación'}
            </button>
          </div>
        </fieldset>
      )}
      {people && (
        <ul>
          {people.map((p, i) => (
            <li key={i}>
              {p.name} · {p.sent ? 'Enviada' : 'Pendiente'}
            </li>
          ))}
        </ul>
      )}
      {changes && (
        <ul>
          {changes.length ? (
            changes.map((c, i) => (
              <li key={i}>
                {date.format(new Date(c.changedAt))} · {c.reason} · {date.format(new Date(c.dueAt))}
              </li>
            ))
          ) : (
            <li>Sin modificaciones</li>
          )}
        </ul>
      )}
      {result.open && (
        <details>
          <summary>Interrumpir recogida</summary>
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => transition('cancel')}
          >
            Cancelar evaluación
          </button>
        </details>
      )}
      {result.conclusionRevision && savedBody && (
        <Select
          aria-label="Acciones de mejora"
          value=""
          disabled={busy}
          onChange={(event) => {
            if (event.target.value === 'create') {
              onCreateAction({
                id: selected.id,
                revision: result.conclusionRevision!,
                title: result.title,
                scopeId,
              });
            } else if (event.target.value === 'reload') {
              void run(async () => {
                const updated = hydrateReport<Result>(await api(endpoint + '/' + selected.id));
                setSelected({ ...selected, result: updated });
                setBody((scopeId ? updated.scopeBodies?.[scopeId] : updated.body) ?? '');
              });
            } else onOpenTask(event.target.value);
          }}
        >
          <option value="" disabled>
            Acciones de mejora
          </option>
          <option value="create" disabled={body !== savedBody}>
            Crear tarea
          </option>
          <option value="reload" disabled={body !== savedBody}>
            Actualizar lista de tareas
          </option>
          {scopeActions.map((task) => (
            <option key={task.id} value={task.id}>
              {task.title}
            </option>
          ))}
        </Select>
      )}
      {!summary ? (
        <p>
          {result.cancelledAt
            ? 'Recogida cancelada sin cierre consolidado.'
            : result.responseMode === 'anonymous' && !result.open && !result.paused
              ? 'Los resultados anónimos requieren al menos cinco respuestas.'
              : 'Los resultados estarán disponibles cuando termine el plazo.'}
        </p>
      ) : (
        <>
          <p>
            {summary.submitted} de {summary.assigned} participantes han enviado su evaluación.
          </p>
          {result.projectName && (
            <>
              <nav className="evaluation-blocks" aria-label="Ámbitos de resultados">
                {[
                  { key: 'general', name: 'General' },
                  ...scopes.filter(({ key }) => key !== 'general'),
                ].map(({ key, name }) => {
                  const stats = summary.scopes?.find(({ id }) => id === key);
                  return (
                    <button
                      type="button"
                      className="secondary"
                      key={key}
                      aria-current={key === scopeKey ? 'step' : undefined}
                      onClick={() => {
                        if (
                          body !== savedBody &&
                          !window.confirm('¿Cambiar de ámbito sin guardar las conclusiones?')
                        )
                          return;
                        setScopeKey(key);
                        setBody(
                          (key === 'general' ? result.body : result.scopeBodies?.[key]) ?? '',
                        );
                        setShowIndividuals(false);
                      }}
                    >
                      <strong>{name}</strong>
                      {stats && (
                        <small>
                          {stats.assigned === null
                            ? 'Participación reservada'
                            : stats.submitted + ' / ' + stats.assigned + ' participantes'}
                        </small>
                      )}
                    </button>
                  );
                })}
              </nav>
              {scopeKey === 'general' &&
                scopes.filter(({ key }) => key !== 'general').length > 1 && (
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => setCompareScopes(!compareScopes)}
                  >
                    {compareScopes ? 'Ocultar comparativa' : 'Comparar comisiones'}
                  </button>
                )}
              {scopeKey === 'general' && compareScopes && (
                <CommissionComparison structure={result.structure} summary={summary} />
              )}
              <h2>{shownScope?.name ?? 'General'}</h2>
            </>
          )}
          <label>
            Conclusiones de Coordinación
            <textarea
              maxLength={8000}
              value={body}
              onChange={(event) => setBody(event.target.value)}
              disabled={busy}
            />
          </label>
          {scopeActions.length > 0 && (
            <ul aria-label="Acciones de mejora vinculadas">
              {scopeActions.map((task) => (
                <li key={task.id}>
                  <button type="button" className="secondary" onClick={() => onOpenTask(task.id)}>
                    {task.title}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <EvaluationStatistics
            structure={{ ...result.structure, sections: shownScope?.sections ?? [] }}
            summary={summary}
          />
          {allowAnnex && !!shownScope?.sections.length && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => {
                if (showIndividuals) return setShowIndividuals(false);
                if (!window.confirm('¿Consultar nombres y respuestas individuales?')) return;
                void run(async () => {
                  if (!annex) {
                    const { answers } = await api(
                      endpoint + '/' + selected.id + '/annex',
                      'POST',
                      {},
                    );
                    setAnnex(answers);
                  }
                  setShowIndividuals(true);
                });
              }}
            >
              {showIndividuals
                ? 'Ocultar respuestas individuales'
                : 'Consultar respuestas individuales'}
            </button>
          )}
          {showIndividuals &&
            annex &&
            shownScope?.sections.flatMap(({ id, questions }) =>
              questions.map((question) => (
                <details key={question.id}>
                  <summary>{question.label}</summary>
                  <ul>
                    {annex
                      .filter(
                        (entry) =>
                          (!entry.sectionIds || entry.sectionIds.includes(id)) &&
                          Object.hasOwn(entry.answers, question.id),
                      )
                      .map(({ name, answers }, index) => {
                        const value = answers[question.id];
                        return (
                          <li className="evaluation-document-conclusions" key={index}>
                            <strong>{name}</strong> ·{' '}
                            {Array.isArray(value)
                              ? value.join(' · ')
                              : typeof value === 'boolean'
                                ? value
                                  ? 'Sí'
                                  : 'No'
                                : value}
                          </li>
                        );
                      })}
                  </ul>
                </details>
              )),
            )}
        </>
      )}
    </form>
  );
}

function CommissionComparison({
  structure,
  summary,
}: {
  structure: EvaluationResponseStructure;
  summary: EvaluationSummary;
}) {
  const scopes = evaluationScopes(structure).filter(({ key }) => key !== 'general');
  const byQuestion = new Map<
    string,
    { label: string; type: string; keys: Record<string, string> }
  >();
  for (const scope of scopes) {
    for (const section of scope.sections) {
      for (const question of section.questions) {
        const original = question.id.slice(question.id.indexOf(':') + 1);
        const row = byQuestion.get(original) ?? {
          label: question.label,
          type: question.type,
          keys: {},
        };
        row.keys[scope.key] = question.id;
        byQuestion.set(original, row);
      }
    }
  }
  return (
    <div
      className="evaluation-comparison"
      role="region"
      aria-label="Comparativa entre comisiones"
      tabIndex={0}
    >
      <table>
        <thead>
          <tr>
            <th>Pregunta</th>
            {scopes.map(({ key, name }) => (
              <th key={key}>{name}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {[...byQuestion]
            .filter(([, row]) => Object.keys(row.keys).length > 1)
            .map(([id, row]) => (
              <tr key={id}>
                <th scope="row">{row.label}</th>
                {scopes.map(({ key }) => {
                  const question = summary.questions[row.keys[key]];
                  const mean = question && evaluationMean(row.type, question);
                  return (
                    <td key={key}>
                      {question ? (
                        <>
                          {question.answered} válidas
                          {mean != null &&
                            ' · Media ' +
                              mean.toLocaleString('es-ES', { maximumFractionDigits: 2 })}
                          {!!question.distribution.length && (
                            <ul>
                              {question.distribution.map(({ value, count }) => (
                                <li key={String(value)}>
                                  {typeof value === 'boolean' ? (value ? 'Sí' : 'No') : value} ·{' '}
                                  {count}
                                </li>
                              ))}
                            </ul>
                          )}
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
        </tbody>
      </table>
    </div>
  );
}
