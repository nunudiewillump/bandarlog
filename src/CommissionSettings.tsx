import { DisclosureSummary } from './DisclosureSummary';
import { useId, useState } from 'react';
import { Pencil, Trash2 } from 'lucide-react';
import { api } from './api';
import type { Commission } from './types';
export function CommissionSettings({
  commission,
  busy,
  run,
  onDeleted,
}: {
  commission: Commission;
  busy: boolean;
  run: (fn: () => Promise<void>, message?: string) => Promise<boolean>;
  onDeleted: () => void;
}) {
  const [draft, setDraft] = useState(() => ({
    name: commission.name,
    description: commission.description,
  }));
  const [base, setBase] = useState(() => ({
    name: commission.name,
    description: commission.description,
  }));
  const deleteHintId = useId();
  const [error, setError] = useState('');
  return (
    <>
      <details className="commission-edit">
        <DisclosureSummary icon={Pencil}>Editar comisión</DisclosureSummary>
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            setError('');
            const saved = await run(async () => {
              try {
                await api(`/commissions/${commission.id}`, 'PATCH', {
                  ...draft,
                  name: draft.name.trim(),
                  expected: base,
                });
              } catch (e) {
                setError((e as Error).message);
                throw e;
              }
            }, 'Comisión actualizada');
            if (saved) {
              const next = { name: draft.name.trim(), description: draft.description.trim() };
              setBase(next);
              setDraft(next);
            }
          }}
        >
          <label>
            Nombre
            <input
              required
              maxLength={200}
              disabled={busy}
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </label>
          <label>
            Descripción
            <textarea
              aria-label="Descripción"
              maxLength={3000}
              disabled={busy}
              value={draft.description}
              onChange={(e) => setDraft({ ...draft, description: e.target.value })}
            />
          </label>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <button
            className="primary"
            disabled={
              busy ||
              !draft.name.trim() ||
              (draft.name === base.name && draft.description === base.description)
            }
          >
            Guardar comisión
          </button>
        </form>
      </details>
      <div className="settings-delete-block">
        <p id={deleteHintId}>
          Se quitará la comisión y sus tareas de los listados y avisos, y se cancelarán las invitaciones pendientes. El historial se conserva.
        </p>
        <button
          type="button"
          className="settings-delete-action danger"
          aria-describedby={deleteHintId}
          disabled={busy}
          onClick={async () => {
            if (
              await run(async () => {
                await api(`/commissions/${commission.id}`, 'DELETE');
              }, 'Comisión eliminada')
            )
              onDeleted();
          }}
        >
          <Trash2 size={18} aria-hidden="true" /> Eliminar comisión
        </button>
      </div>
    </>
  );
}
