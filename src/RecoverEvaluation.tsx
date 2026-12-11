import { useRef, useState } from 'react';
import { api, ApiError } from './api';
import { deadlineDay, deadlineISO } from './deadline';

export type RecoveryPreview = {
  id: string;
  title: string;
  dueAt: string;
  expired: boolean;
  existing: number;
  historicalRoster: boolean;
  participants: { id: string; name: string; scopes: string[]; questions: number }[];
  review: string;
};

const date = new Intl.DateTimeFormat('es-ES', { dateStyle: 'medium', timeZone: 'Europe/Madrid' });

export default function RecoverEvaluation({
  projectId,
  templateId,
  initial,
  onNew,
  onBack,
  onClosed,
  onDone,
}: {
  projectId: string;
  templateId: string;
  initial: RecoveryPreview;
  onNew: () => void;
  onBack: () => void;
  onClosed: () => void;
  onDone: () => void;
}) {
  const [preview, setPreview] = useState(initial);
  const [day, setDay] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [recovered, setRecovered] = useState(false);
  const request = useRef<{ key: string; fingerprint: string } | null>(null);
  const path = '/projects/' + encodeURIComponent(projectId) + '/lifecycle';

  async function recover() {
    const dueAt = preview.expired && day ? deadlineISO(day) : undefined;
    if (preview.expired && (!dueAt || Date.parse(dueAt) <= Date.now())) {
      setError('Indica una nueva fecha límite.');
      return;
    }
    const payload = {
      action: 'close-and-recover',
      templateId,
      evaluationId: preview.id,
      review: preview.review,
      dueAt,
      historicalUserIds: preview.historicalRoster ? chosen : undefined,
    };
    const fingerprint = JSON.stringify(payload);
    if (request.current?.fingerprint !== fingerprint)
      request.current = { key: crypto.randomUUID(), fingerprint };
    setSaving(true);
    setError('');
    try {
      await api(path, 'POST', payload, request.current.key);
      setRecovered(true);
      onClosed();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo recuperar la evaluación.');
      if (cause instanceof ApiError && (cause.status === 409 || cause.status === 400)) {
        try {
          const result = await api(path + '/recovery?templateId=' + encodeURIComponent(templateId));
          if (result.recovery) {
            setPreview(result.recovery);
            setChosen([]);
          }
        } catch {
          // Keep the original error so the user can retry or return.
        }
      }
    } finally {
      setSaving(false);
    }
  }

  if (recovered)
    return (
      <div className="evaluation-flow">
        <h1>{preview.title}</h1>
        <p role="status">Proyecto cerrado. Evaluación recuperada.</p>
        <button type="button" className="secondary" onClick={onDone}>
          Volver al proyecto
        </button>
      </div>
    );

  return (
    <form
      className="evaluation-flow"
      onSubmit={(event) => {
        event.preventDefault();
        if (!saving) void recover();
      }}
    >
      <h1>Recuperar evaluación</h1>
      <section aria-label="Vista previa de recuperación">
        <h2>{preview.title}</h2>
        <p>
          {preview.existing} asignaciones conservadas ·{' '}
          {preview.historicalRoster ? chosen.length : preview.participants.length} nuevas
        </p>
        {preview.historicalRoster && preview.participants.length > 0 && (
          <p>
            Esta evaluación no guardó el padrón original. Marca solo a quienes se incorporaron
            después del cierre.
          </p>
        )}
        {preview.participants.length > 0 && (
          <ul className="evaluation-recovery-participants">
            {preview.participants.map(({ id, name, scopes, questions }) => (
              <li key={id}>
                {preview.historicalRoster ? (
                  <label className="evaluation-checkbox">
                    <input
                      type="checkbox"
                      checked={chosen.includes(id)}
                      disabled={saving}
                      onChange={(event) => {
                        const checked = event.target.checked;
                        setChosen((previous) =>
                          checked ? [...previous, id] : previous.filter((entry) => entry !== id),
                        );
                      }}
                    />
                    <span>
                      <strong>{name}</strong> · {scopes.join(', ')} · {questions} preguntas
                    </span>
                  </label>
                ) : (
                  <>
                    <strong>{name}</strong> · {scopes.join(', ')} · {questions} preguntas
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      {preview.expired ? (
        <label>
          Nueva fecha límite (hora de Madrid)
          <input
            type="date"
            required
            min={deadlineDay(new Date().toISOString())}
            value={day}
            onChange={(event) => setDay(event.target.value)}
          />
        </label>
      ) : (
        <p>Plazo hasta el {date.format(new Date(preview.dueAt))}</p>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="evaluation-controls">
        <button type="submit" className="primary" disabled={saving}>
          Recuperar evaluación
        </button>
        <button type="button" className="secondary" disabled={saving} onClick={onNew}>
          Crear nueva
        </button>
        <button type="button" className="secondary" disabled={saving} onClick={onBack}>
          Volver
        </button>
      </div>
    </form>
  );
}
