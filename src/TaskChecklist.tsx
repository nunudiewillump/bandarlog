import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Check, Circle, Minus, Pencil, Plus, Trash2, X } from 'lucide-react';
import { api } from './api';
import type { Task } from './types';
import type { ChecklistChange } from '../server/task-checklist';
import './task-details.css';
export function TaskChecklist({
  task,
  canManage,
  canAct,
  busy,
  run,
  onChange,
}: {
  onChange?: (change: ChecklistChange) => Promise<void>;
  task: Task;
  canManage: boolean;
  canAct: boolean;
  busy: boolean;
  run: (fn: () => Promise<void>, message?: string) => Promise<boolean>;
}) {
  const items = task.checklist || [];
  const [draft, setDraft] = useState<{
      id: string;
      title: string;
      version: string;
      adding: boolean;
    } | null>(null),
    [error, setError] = useState('');
  const addButton = useRef<HTMLButtonElement>(null);
  const [openStep, setOpenStep] = useState<string | null>(null);
  const popupRoot = useRef<HTMLDivElement>(null);
  const popupTrigger = useRef<HTMLButtonElement>(null);
  const popupPrefix = useId();

  useLayoutEffect(() => {
    const root = popupRoot.current;
    const menu = root?.querySelector<HTMLElement>('.checklist-actions');
    if (!root || !menu) return;
    const anchor = root.getBoundingClientRect();
    const scrollport = root.closest('.dialog-body')?.getBoundingClientRect();
    const bottom = Math.min(scrollport?.bottom ?? window.innerHeight, window.innerHeight);
    const top = Math.max(scrollport?.top ?? 0, 0);
    root.toggleAttribute('data-opens-up',
      bottom - anchor.bottom < menu.offsetHeight + 4 && anchor.top - top > bottom - anchor.bottom);
  }, [openStep]);

  useEffect(() => {
    if (!openStep) return;
    const dismissOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !popupRoot.current?.contains(event.target)) setOpenStep(null);
    };
    const dismissWithEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      popupTrigger.current?.focus();
      setOpenStep(null);
    };
    document.addEventListener('pointerdown', dismissOutside, true);
    document.addEventListener('keydown', dismissWithEscape, true);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside, true);
      document.removeEventListener('keydown', dismissWithEscape, true);
    };
  }, [openStep]);
  async function save(change: ChecklistChange, version = task.updatedAt) {
    setError('');
    return run(async () => {
      try {
        if (onChange) await onChange(change);
        else
          await api(`/tasks/${task.id}`, 'PATCH', {
            checklistChange: change,
            expectedUpdatedAt: version,
          });
      } catch (e) {
        setError((e as Error).message);
        throw e;
      }
    }, { add: 'Paso añadido', edit: 'Paso actualizado', remove: 'Paso eliminado', toggle: '' }[change.action]);
  }
  function cancel() {
    setDraft(null);
    setError('');
    requestAnimationFrame(() => addButton.current?.focus());
  }
  function editor() {
    if (!draft || !canManage) return null;
    return (
      <form
        className="checklist-editor"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!draft.title.trim()) return;
          if (
            await save(
              { action: draft.adding ? 'add' : 'edit', id: draft.id, title: draft.title.trim() },
              draft.version,
            )
          )
            cancel();
        }}
      >
        <label className="sr-only" htmlFor={`step-${task.id}`}>
          {draft.adding ? 'Nuevo paso' : 'Texto del paso'}
        </label>
        <input
          id={`step-${task.id}`}
          autoFocus
          disabled={busy}
          required
          maxLength={240}
          value={draft.title}
          placeholder="¿Qué hay que hacer?"
          onChange={(event) => setDraft({ ...draft, title: event.target.value })}
        />
        <button
          className="icon-button"
          aria-label={draft.adding ? 'Guardar paso' : 'Guardar texto del paso'}
          disabled={busy || !draft.title.trim()}
        >
          <Check size={19} />
        </button>
        <button
          type="button"
          className="icon-button"
          aria-label="Cancelar edición del paso"
          disabled={busy}
          onClick={cancel}
        >
          <X size={19} />
        </button>
      </form>
    );
  }
  if (!items.length && !canManage) return null;
  return (
    <section className="task-checklist" aria-label="Pasos de la tarea">
      {(items.length > 0 || draft) && (
        <>
          <div className="checklist-heading">
            <h3>Pasos</h3>
            <span>
              {items.filter((item) => item.done).length}/{items.length}
            </span>
          </div>
          <p className="hint">Opcional · no impide completar la tarea.</p>
        </>
      )}
      {items.length > 0 && (
        <ul>
          {items.map((item) => (
            <li key={item.id}>
              {canAct ? (
                <label className="checklist-step">
                  <input
                    type="checkbox"
                    aria-label={`Completar paso: ${item.title}`}
                    checked={item.done}
                    disabled={busy}
                    onChange={(event) =>
                      void save({ action: 'toggle', id: item.id, done: event.target.checked })
                    }
                  />
                  <span className={item.done ? 'step-done' : ''}>{item.title}</span>
                </label>
              ) : (
                <span className="checklist-step">
                  {item.done ? (
                    <Check size={18} aria-label="Paso completado" />
                  ) : (
                    <Circle size={18} aria-label="Paso pendiente" />
                  )}
                  <span className={item.done ? 'step-done' : ''}>{item.title}</span>
                </span>
              )}
              {canManage && !draft && (
                <div className="checklist-options" ref={openStep === item.id ? popupRoot : undefined}>
                  <button
                    type="button"
                    className="checklist-trigger"
                    ref={openStep === item.id ? popupTrigger : undefined}
                    aria-label={`Acciones del paso: ${item.title}`}
                    aria-expanded={openStep === item.id}
                    aria-controls={openStep === item.id ? popupPrefix + item.id : undefined}
                    disabled={busy}
                    onClick={() => setOpenStep(openStep === item.id ? null : item.id)}
                  >
                    {openStep === item.id ? <Minus size={19} aria-hidden="true" /> : <Plus size={19} aria-hidden="true" />}
                  </button>
                  {openStep === item.id && (
                    <div className="checklist-actions" id={popupPrefix + item.id}>
                      <button type="button" className="text-link" disabled={busy} onClick={() => {
                        setOpenStep(null);
                        setDraft({ id: item.id, title: item.title, version: task.updatedAt, adding: false });
                        setError('');
                      }}>
                        <Pencil size={16} aria-hidden="true" /> Editar paso
                      </button>
                      <button type="button" className="text-link danger" disabled={busy} onClick={async () => {
                        if (await save({ action: 'remove', id: item.id })) {
                          setOpenStep(null);
                          requestAnimationFrame(() => addButton.current?.focus());
                        }
                      }}>
                        <Trash2 size={16} aria-hidden="true" /> Eliminar paso
                      </button>
                    </div>
                  )}
                </div>
              )}
              {draft?.id === item.id && !draft.adding && editor()}
            </li>
          ))}
        </ul>
      )}
      {draft?.adding && editor()}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {canManage && !draft && (
        <button
          type="button"
          ref={addButton}
          className="text-link checklist-add"
          disabled={busy || items.length >= 100}
          onClick={() =>
            setDraft({ id: crypto.randomUUID(), title: '', version: task.updatedAt, adding: true })
          }
        >
          <Plus size={17} />
          {items.length ? 'Añadir paso' : 'Añadir pasos'}
        </button>
      )}
    </section>
  );
}
