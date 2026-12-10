import { useEffect, useState } from 'react';
import { ClipboardCheck } from 'lucide-react';
import type { EvaluationResponseStructure, EvaluationStructure } from '../shared/evaluations';
import { evaluationAnswers, expandedEvaluationAnswerBytes } from '../shared/evaluation-answers';
import { api } from './api';
import { Select } from './Select';
import './evaluation-templates.css';
import './group-evaluations.css';

type Question = EvaluationStructure['sections'][number]['questions'][number];
type Answer = string | number | boolean | string[];
type Entry = {
  id: string;
  title: string;
  dueAt: string;
  open: boolean;
  paused?: boolean;
  responseMode?: 'identified' | 'anonymous' | 'collective';
  submittedAt: string | null;
};
type Detail = Omit<Entry, 'id'> & {
  structure: EvaluationResponseStructure;
  projectName?: string;
  answers: Record<string, Answer>;
  revision: number;
};
const endpoint = '/group-evaluations';
function hasAnswer(value: Answer | undefined) {
  if (Array.isArray(value)) return value.some((entry) => entry.trim());
  if (typeof value === 'string') return Boolean(value.trim());
  if (typeof value === 'number') return Number.isFinite(value);
  return typeof value === 'boolean';
}
const deadline = new Intl.DateTimeFormat('es-ES', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Europe/Madrid',
});
const statusOf = (item: Omit<Entry, 'id'>) =>
  item.submittedAt ? 'Enviada' : item.paused ? 'Pausada' : item.open ? 'Pendiente' : 'Cerrada';

const visibleChoiceLimit = 6;
const visibleScaleLimit = 11;

function usesAnswerGroup(question: Question) {
  switch (question.type) {
    case 'yesNo':
    case 'likert':
    case 'multipleChoice':
    case 'nps':
      return true;
    case 'singleChoice':
      return question.options.length <= visibleChoiceLimit;
    case 'numberScale':
      return question.max - question.min + 1 <= visibleScaleLimit;
    default:
      return false;
  }
}

function AnswerTags({
  tags,
  onChange,
  ...accessibility
}: {
  tags: string[];
  onChange: (value: string[] | undefined) => void;
  id: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
}) {
  const [draft, setDraft] = useState('');
  const tag = draft.trim();
  const canAdd = Boolean(tag) && !tags.includes(tag) && tags.length < 20;
  function addTag() {
    if (!canAdd) return;
    onChange([...tags, tag]);
    setDraft('');
    document.getElementById(accessibility.id)?.focus();
  }
  return (
    <div className="evaluation-tags">
      <div className="evaluation-tag-entry">
        <input
          {...accessibility}
          value={draft}
          maxLength={50}
          readOnly={tags.length >= 20}
          placeholder="Escribe una etiqueta"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault();
              addTag();
            }
          }}
        />
        <button type="button" className="secondary" disabled={!canAdd} onClick={addTag}>
          Añadir
        </button>
      </div>
      {tags.length > 0 && (
        <ul className="evaluation-tag-list" aria-label="Etiquetas añadidas">
          {tags.map((entry) => (
            <li key={entry}>
              <button
                type="button"
                className="secondary"
                aria-label={'Quitar etiqueta ' + entry}
                onClick={() => {
                  const next = tags.filter((item) => item !== entry);
                  onChange(next.length ? next : undefined);
                  document.getElementById(accessibility.id)?.focus();
                }}
              >
                {entry} <span aria-hidden="true">×</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function AnswerField({
  question,
  id,
  describedBy,
  invalid,
  value,
  onChange,
}: {
  question: Question;
  id: string;
  describedBy?: string;
  invalid: boolean;
  value: Answer | undefined;
  onChange: (value: Answer | undefined) => void;
}) {
  const accessibility = {
    id,
    'aria-describedby': describedBy,
    'aria-invalid': invalid || undefined,
  };
  const setText = (text: string) => onChange(text || undefined);
  if (usesAnswerGroup(question)) {
    const numeric = question.type === 'numberScale' || question.type === 'nps';
    const min = question.type === 'numberScale' ? question.min : 0;
    const max = question.type === 'numberScale' ? question.max : 10;
    const options = numeric
      ? Array.from({ length: max - min + 1 }, (_, index) => min + index)
      : 'options' in question
        ? question.options
        : [true, false];
    const multiple = question.type === 'multipleChoice';
    const selected = Array.isArray(value) ? value : [];
    return (
      <fieldset
        {...accessibility}
        aria-labelledby={id + '-label'}
        tabIndex={-1}
        className={
          numeric
            ? 'evaluation-answer-options evaluation-scale' +
              (question.type === 'nps' ? ' evaluation-nps' : '')
            : 'evaluation-answer-options'
        }
      >
        {options.map((option) => (
          <label key={String(option)} className="evaluation-answer-option">
            <input
              type={multiple ? 'checkbox' : 'radio'}
              name={id}
              checked={multiple ? selected.includes(String(option)) : value === option}
              onChange={(event) => {
                if (!multiple) {
                  onChange(option);
                  return;
                }
                const entry = String(option);
                const next = event.target.checked
                  ? [...selected, entry]
                  : selected.filter((item) => item !== entry);
                onChange(next.length ? next : undefined);
              }}
            />
            <span>{typeof option === 'boolean' ? (option ? 'Sí' : 'No') : option}</span>
          </label>
        ))}
      </fieldset>
    );
  }

  switch (question.type) {
    case 'shortText':
      return (
        <input
          {...accessibility}
          value={String(value ?? '')}
          maxLength={280}
          placeholder="Escribe una respuesta breve"
          onChange={(e) => setText(e.target.value)}
        />
      );
    case 'longText':
      return (
        <textarea
          {...accessibility}
          value={String(value ?? '')}
          maxLength={4000}
          rows={4}
          placeholder="Escribe tu opinión"
          onChange={(e) => setText(e.target.value)}
        />
      );
    case 'date':
      return (
        <input
          {...accessibility}
          type="date"
          value={String(value ?? '')}
          onChange={(e) => setText(e.target.value)}
        />
      );
    case 'numberScale':
    case 'singleChoice': {
      const options =
        question.type === 'numberScale'
          ? Array.from(
              { length: question.max - question.min + 1 },
              (_, index) => question.min + index,
            )
          : question.options;
      return (
        <select
          {...accessibility}
          value={String(value ?? '')}
          onChange={(event) => {
            const next = event.target.value;
            onChange(
              next === '' ? undefined : question.type === 'numberScale' ? Number(next) : next,
            );
          }}
        >
          <option value="">Elige una opción</option>
          {options.map((option) => (
            <option value={option} key={option}>
              {option}
            </option>
          ))}
        </select>
      );
    }
    case 'tags':
      return (
        <AnswerTags
          {...accessibility}
          tags={Array.isArray(value) ? value : []}
          onChange={onChange}
        />
      );
  }
}

export default function GroupEvaluations({
  onBack,
  onTemplates,
  initialId,
}: {
  onBack: () => void;
  onTemplates?: () => void;
  initialId?: string;
}) {
  const [items, setItems] = useState<Entry[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [selected, setSelected] = useState<{ id: string; detail: Detail } | null>(null);
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const [sectionIndex, setSectionIndex] = useState(0);
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [invalidQuestion, setInvalidQuestion] = useState<string | null>(null);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await work();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Inténtalo de nuevo.');
    } finally {
      setBusy(false);
    }
  }

  async function load(cursor?: string) {
    const page = await api(endpoint + (cursor ? '?after=' + encodeURIComponent(cursor) : ''));
    setItems((previous) => (cursor ? [...previous, ...page.items] : page.items));
    setNext(page.next);
  }

  useEffect(() => {
    void run(async () => {
      await load();
      if (initialId) {
        const detail: Detail = await api(endpoint + '/' + encodeURIComponent(initialId));
        if (detail.open && !detail.submittedAt) {
          setSelected({ id: initialId, detail });
          setAnswers(detail.answers);
        }
      }
    });
  }, []);

  useEffect(() => {
    if (invalidQuestion && !busy) document.getElementById('response-' + invalidQuestion)?.focus();
  }, [invalidQuestion, busy, sectionIndex]);

  function open(id: string) {
    void run(async () => {
      const detail: Detail = await api(endpoint + '/' + id);
      setSelected({ id, detail });
      setAnswers(detail.answers);
      setSectionIndex(0);
      setInvalidQuestion(null);
    });
  }

  function save(action: 'draft' | 'submission') {
    if (!selected || busy || !selected.detail.open || selected.detail.submittedAt) return;
    setInvalidQuestion(null);
    void run(async () => {
      const { id, detail } = selected;
      const normalized = Object.fromEntries(
        Object.entries(answers).flatMap<[string, Answer]>(([key, value]) => {
          if (typeof value === 'string' && !value.trim()) return [];
          if (!Array.isArray(value)) return [[key, value]];
          const entries = value.filter((entry) => entry.trim());
          return entries.length ? [[key, entries]] : [];
        }),
      );
      const parsed = evaluationAnswers(
        detail.structure,
        action,
        detail.projectName ? expandedEvaluationAnswerBytes : undefined,
      ).safeParse(normalized);
      if (!parsed.success) {
        const first = parsed.error.issues[0].path[0];
        const index = detail.structure.sections.findIndex((section) =>
          section.questions.some((question) => question.id === first),
        );
        if (index >= 0 && typeof first === 'string') {
          setSectionIndex(index);
          setInvalidQuestion(first);
        }
        throw Error(
          action === 'submission'
            ? 'Revisa las respuestas obligatorias y su formato.' +
                (detail.projectName
                  ? ' Bloques pendientes: ' +
                    [
                      ...new Set(
                        detail.structure.sections
                          .filter((part) =>
                            part.questions.some(
                              (question) => question.required && !hasAnswer(answers[question.id]),
                            ),
                          )
                          .map((part) => part.scope?.name ?? part.title),
                      ),
                    ].join(', ')
                  : '')
            : 'Revisa el formato de las respuestas.',
        );
      }
      if (
        action === 'submission' &&
        !window.confirm('¿Enviar la evaluación? Después no podrás cambiar las respuestas.')
      )
        return;
      const saved = await api(endpoint + '/' + id + '/response', 'PUT', {
        action,
        revision: detail.revision,
        answers: parsed.data,
      });
      const persisted = (saved.answers ?? parsed.data) as Record<string, Answer>;
      setAnswers(persisted);
      setSelected({ id, detail: { ...detail, ...saved, answers: persisted } });
      setItems((previous) =>
        previous.map((entry) =>
          entry.id === id ? { ...entry, submittedAt: saved.submittedAt } : entry,
        ),
      );
      setMessage(action === 'draft' ? 'Borrador guardado.' : 'Evaluación enviada.');
    });
  }

  const detail = selected?.detail;
  const section = detail?.structure.sections[sectionIndex];
  const editable = detail?.open && !detail.submittedAt;
  const questions = detail?.structure.sections.flatMap((part) => part.questions) ?? [];
  const answered = questions.filter(({ id }) => hasAnswer(answers[id])).length;
  const blocks = new Map<string | null, { name: string; first: number; questions: Question[] }>();
  detail?.structure.sections.forEach((part, index) => {
    if (!part.scope) return;
    const block = blocks.get(part.scope.id) ?? {
      name: part.scope.name,
      first: index,
      questions: [],
    };
    block.questions.push(...part.questions);
    blocks.set(part.scope.id, block);
  });

  return (
    <section
      className={`evaluation-templates group-evaluations evaluation-flow ${detail && section ? 'panel' : 'evaluations-list'}`}
      aria-busy={busy}
    >
      <h1>{detail?.title ?? 'Mis evaluaciones'}</h1>
      {error && <p role="alert">{error}</p>}
      <p role="status">{busy ? 'Cargando…' : message}</p>
      {detail && section ? (
        <>
          <div className="evaluation-context">
            <p>
              <strong>{statusOf(detail)}</strong>{' '}
              <span>Plazo {deadline.format(new Date(detail.dueAt))}</span>
            </p>
            <p>
              {detail.responseMode === 'anonymous'
                ? 'Al enviar, el contenido se separa de tu cuenta. Evita identificarte en los textos.'
                : detail.responseMode === 'collective'
                  ? 'Envía la respuesta consensuada por el equipo. Tu cuenta figura como representante.'
                  : 'Respuesta identificada. Solo tú puedes consultar tu borrador.'}
            </p>
            {detail.structure.description && <p>{detail.structure.description}</p>}
          </div>
          <div className="evaluation-controls response-controls">
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => {
                if (
                  JSON.stringify(answers) !== JSON.stringify(detail.answers) &&
                  !window.confirm('¿Volver sin guardar los cambios?')
                )
                  return;
                setSelected(null);
                setInvalidQuestion(null);
                setError('');
                setMessage('');
              }}
            >
              Volver
            </button>
            {editable && (
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => save('submission')}
              >
                Enviar
              </button>
            )}
            {editable && (
              <Select
                aria-label="Opciones de respuesta"
                value=""
                disabled={busy}
                onChange={() => save('draft')}
              >
                <option value="" disabled>
                  Opciones
                </option>
                <option value="save">Guardar borrador</option>
              </Select>
            )}
          </div>
          <div className="evaluation-progress">
            <p id="evaluation-progress-label">
              {answered} de {questions.length} preguntas respondidas
            </p>
            <progress
              aria-labelledby="evaluation-progress-label"
              value={answered}
              max={questions.length}
            />
          </div>
          {blocks.size > 0 && (
            <nav aria-label="Ámbitos de la evaluación" className="evaluation-blocks">
              {[...blocks].map(([id, block]) => {
                const complete = block.questions.every(
                  (question) => !question.required || hasAnswer(answers[question.id]),
                );
                const done = block.questions.filter(({ id }) => hasAnswer(answers[id])).length;
                return (
                  <button
                    type="button"
                    className="secondary"
                    key={id ?? 'general'}
                    aria-current={section.scope?.id === id ? 'step' : undefined}
                    onClick={() => setSectionIndex(block.first)}
                  >
                    <strong>{block.name}</strong>
                    <small>
                      {done} de {block.questions.length} · {complete ? 'Completo' : 'Pendiente'}
                    </small>
                  </button>
                );
              })}
            </nav>
          )}
          {section.scope && (
            <div className="evaluation-progress">
              <p id="evaluation-section-progress">
                {section.scope.name} ·{' '}
                {section.questions.filter(({ id }) => hasAnswer(answers[id])).length} de{' '}
                {section.questions.length} en esta sección
              </p>
              <progress
                aria-labelledby="evaluation-section-progress"
                value={section.questions.filter(({ id }) => hasAnswer(answers[id])).length}
                max={section.questions.length}
              />
            </div>
          )}
          <label>
            Sección {sectionIndex + 1} de {detail.structure.sections.length}
            <select
              value={sectionIndex}
              onChange={(event) => setSectionIndex(Number(event.target.value))}
            >
              {detail.structure.sections.map((part, index) => (
                <option key={part.id} value={index}>
                  {part.scope ? part.scope.name + ' · ' : ''}
                  {part.title}
                </option>
              ))}
            </select>
          </label>
          {section.description && <p>{section.description}</p>}
          <fieldset disabled={busy || !editable} className="evaluation-section">
            {section.questions.map((question) => {
              const label = (
                <>
                  {question.label}
                  {question.required && (
                    <small className="evaluation-required"> (obligatoria)</small>
                  )}
                </>
              );
              const hint = [
                question.description,
                question.type === 'multipleChoice' ? 'Puedes marcar varias.' : '',
              ]
                .filter(Boolean)
                .join(' ');
              const fieldId = 'response-' + question.id;
              const updateAnswer = (value: Answer | undefined) => {
                if (invalidQuestion === question.id) {
                  setInvalidQuestion(null);
                  setError('');
                }
                setAnswers((previous) => {
                  const nextAnswers = { ...previous };
                  if (value === undefined) delete nextAnswers[question.id];
                  else nextAnswers[question.id] = value;
                  return nextAnswers;
                });
              };
              const field = (
                <AnswerField
                  id={fieldId}
                  describedBy={hint ? fieldId + '-hint' : undefined}
                  invalid={invalidQuestion === question.id}
                  question={question}
                  value={answers[question.id]}
                  onChange={updateAnswer}
                />
              );
              return (
                <div key={question.id} className="evaluation-question">
                  {usesAnswerGroup(question) ? (
                    <strong id={fieldId + '-label'}>{label}</strong>
                  ) : (
                    <label htmlFor={fieldId}>{label}</label>
                  )}
                  {hint && (
                    <p id={fieldId + '-hint'} className="evaluation-hint">
                      {hint}
                    </p>
                  )}
                  {field}
                  {editable && !question.required && hasAnswer(answers[question.id]) && (
                    <button
                      type="button"
                      className="secondary evaluation-clear-answer"
                      onClick={() => {
                        updateAnswer(undefined);
                        document.getElementById(fieldId)?.focus();
                      }}
                    >
                      Quitar respuesta
                    </button>
                  )}
                </div>
              );
            })}
          </fieldset>
        </>
      ) : (
        <>
          <div className="evaluations-list-actions">
            <button type="button" className="secondary" disabled={busy} onClick={onBack}>
              Volver a Inicio
            </button>
            {onTemplates && (
              <button
                type="button"
                className="secondary evaluation-templates-shortcut"
                aria-label="Plantillas de evaluación"
                title="Plantillas de evaluación"
                onClick={onTemplates}
              >
                <ClipboardCheck size={19} aria-hidden="true" />
              </button>
            )}
          </div>
          {!busy && !error && !items.length && <p>No tienes evaluaciones asignadas.</p>}
          {!!items.length && (
            <ul className="evaluation-template-list">
              {items.map((item) => (
                <li key={item.id}>
                  <span className="evaluation-list-context">
                    <strong>{item.title}</strong>
                    <small>
                      {statusOf(item)} · {deadline.format(new Date(item.dueAt))}
                    </small>
                  </span>
                  <Select
                    aria-label={'Acciones de ' + item.title}
                    value=""
                    disabled={busy}
                    onChange={() => open(item.id)}
                  >
                    <option value="" disabled>
                      Acciones
                    </option>
                    <option value="open">Abrir evaluación</option>
                  </Select>
                </li>
              ))}
            </ul>
          )}
          {(next || error) && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => void run(() => load(error ? undefined : (next ?? undefined)))}
            >
              {error ? 'Reintentar' : 'Ver más'}
            </button>
          )}
        </>
      )}
    </section>
  );
}
