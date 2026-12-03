import { useId, useLayoutEffect, useRef, useState } from 'react';
import { ArrowUpRight, Check, ChevronLeft, ChevronRight, LockKeyhole, X } from 'lucide-react';
import { TaskChecklist } from './TaskChecklist';
import { groupLabel, formatDay, taskDates, type TaskGroup } from './project-timeline';
import { groupBreakdown, TaskSymbol } from './ProjectMapMarkers';
import { labels, overdueAt, type Task } from './types';

export type TaskCardActions = {
  canAct: boolean;
  busy: boolean;
  error: string;
  queued: boolean;
  run: Parameters<typeof TaskChecklist>[0]['run'];
  changeStatus: (task: Task, status: string, reason?: string) => Promise<boolean | undefined>;
};

function useCardPosition(anchor: HTMLElement) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const card = ref.current!;
    function show() {
      if (card.showPopover && !card.matches(':popover-open')) card.showPopover();
    }
    show();
    let frame = 0;
    let lastAnchor = anchor.getBoundingClientRect();
    function place() {
      if (anchor.isConnected) lastAnchor = anchor.getBoundingClientRect();
      const bounds = window.visualViewport;
      const left = (bounds?.offsetLeft ?? 0) + 10;
      const top = (bounds?.offsetTop ?? 0) + 10;
      const right = left + (bounds?.width ?? window.innerWidth) - 20;
      const bottom = top + (bounds?.height ?? window.innerHeight) - 20;
      card.style.maxWidth = `${right - left}px`;
      card.style.maxHeight = `${bottom - top}px`;
      const { width, height } = card.getBoundingClientRect();
      const gap = 9;
      const ax = Math.min(right, Math.max(left, (lastAnchor.left + lastAnchor.right) / 2));
      const ay = Math.min(bottom, Math.max(top, (lastAnchor.top + lastAnchor.bottom) / 2));
      let x = ax - width / 2;
      let y = lastAnchor.top - height - gap;
      let side = 'above';
      if (y < top) {
        if (lastAnchor.left - width - gap >= left) {
          x = lastAnchor.left - width - gap;
          y = ay - height / 2;
          side = 'left';
        } else if (
          lastAnchor.bottom + height + gap <= bottom ||
          lastAnchor.right + width + gap > right
        ) {
          y = lastAnchor.bottom + gap;
          side = 'below';
        } else {
          x = lastAnchor.right + gap;
          y = ay - height / 2;
          side = 'right';
        }
      }
      x = Math.max(left, Math.min(x, right - width));
      y = Math.max(top, Math.min(y, bottom - height));
      card.style.left = `${x}px`;
      card.style.top = `${y}px`;
      card.style.setProperty('--pm-pointer-x', `${Math.max(14, Math.min(width - 14, ax - x))}px`);
      card.style.setProperty('--pm-pointer-y', `${Math.max(14, Math.min(height - 14, ay - y))}px`);
      card.dataset.side = side;
    }
    function fullscreenChanged() {
      show();
      schedule();
    }
    function schedule() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(place);
    }
    place();
    card.querySelector<HTMLButtonElement>('.pm-close')?.focus({ preventScroll: true });
    const observer = new ResizeObserver(schedule);
    observer.observe(card);
    observer.observe(anchor);
    window.addEventListener('resize', schedule);
    window.addEventListener('scroll', schedule, true);
    document.addEventListener('fullscreenchange', fullscreenChanged);
    window.visualViewport?.addEventListener('resize', schedule);
    window.visualViewport?.addEventListener('scroll', schedule);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule, true);
      document.removeEventListener('fullscreenchange', fullscreenChanged);
      window.visualViewport?.removeEventListener('resize', schedule);
      window.visualViewport?.removeEventListener('scroll', schedule);
    };
  }, [anchor]);
  return ref;
}

function StatusActions({ task, actions }: { task: Task; actions: TaskCardActions }) {
  const [blocking, setBlocking] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const disabled = actions.busy || actions.queued;
  async function save(status: string, reason?: string) {
    setAttempted(true);
    if (await actions.changeStatus(task, status, reason)) setBlocking(false);
  }
  return (
    <>
      {actions.queued && <p role="status">Cambios pendientes de sincronizar.</p>}
      {attempted && actions.error && (
        <p className="error" role="alert">
          {actions.error}
        </p>
      )}
      {actions.canAct &&
        (blocking ? (
          <form
            className="pm-block-form"
            onSubmit={(event) => {
              event.preventDefault();
              void save('blocked', String(new FormData(event.currentTarget).get('reason')));
            }}
          >
            <label>
              ¿Qué impide avanzar?
              <textarea
                name="reason"
                required
                maxLength={1000}
                defaultValue={task.blockedReason ?? ''}
                placeholder="Escribe un motivo breve…"
                disabled={disabled}
              />
            </label>
            <div className="pm-controls">
              <button disabled={disabled}>Guardar motivo</button>
              <button type="button" onClick={() => setBlocking(false)}>
                Cancelar
              </button>
            </div>
          </form>
        ) : (
          <div className="pm-controls pm-task-actions" role="group" aria-label="Cambiar estado">
            {task.status === 'done' ? (
              <button disabled={disabled} onClick={() => void save('pending')}>
                Reabrir tarea
              </button>
            ) : (
              <>
                {task.status !== 'in_progress' && (
                  <button disabled={disabled} onClick={() => void save('in_progress')}>
                    Marcar en curso
                  </button>
                )}
                <button
                  className="pm-primary"
                  disabled={disabled}
                  onClick={() => void save('done')}
                >
                  <Check size={15} /> Completar
                </button>
                <button disabled={disabled} onClick={() => setBlocking(true)}>
                  <LockKeyhole size={14} />{' '}
                  {task.status === 'blocked' ? 'Editar motivo' : 'Bloquear tarea'}
                </button>
              </>
            )}
          </div>
        ))}
    </>
  );
}

export function ProjectMapCard({
  anchor,
  task,
  commission,
  owners,
  group,
  index,
  select,
  now,
  actions,
  close,
  openTask,
}: {
  anchor: HTMLElement;
  task: Task;
  commission: string;
  owners: string[];
  group?: TaskGroup;
  index: number;
  select: (index: number) => void;
  now: number;
  actions: TaskCardActions;
  close: () => void;
  openTask: () => void;
}) {
  const ref = useCardPosition(anchor);
  const scroll = useRef<HTMLDivElement>(null);
  const title = useId();
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [task.id]);
  const { due, done } = taskDates(task);
  return (
    <aside ref={ref} popover="manual" className="pm-card" role="dialog" aria-labelledby={title}>
      <div className="pm-card-inner" ref={scroll}>
        {group && (
          <section className="pm-group-navigation" aria-label="Tareas de la agrupación">
            <strong>{groupLabel(group)}</strong>
            <small>{groupBreakdown(group, now)}</small>
            {group.tasks.length > 1 && (
              <div className="pm-group-pager pm-controls">
                <button
                  aria-label="Tarea anterior"
                  disabled={index === 0}
                  onClick={() => select(index - 1)}
                >
                  <ChevronLeft size={16} />
                </button>
                <span aria-live="polite">
                  {index + 1} de {group.tasks.length}
                </span>
                <button
                  aria-label="Tarea siguiente"
                  disabled={index === group.tasks.length - 1}
                  onClick={() => select(index + 1)}
                >
                  <ChevronRight size={16} />
                </button>
                <select
                  aria-label="Elegir tarea"
                  value={index}
                  onChange={(event) => select(Number(event.target.value))}
                >
                  {group.tasks.map((item, i) => (
                    <option value={i} key={item.id}>
                      {labels[item.status]} · {item.title}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {group.tasks.length > 1 && group.tasks.length <= 8 && (
              <div className="pm-group-states" aria-label="Estado de cada tarea">
                {group.tasks.map((item, i) => (
                  <button
                    key={item.id}
                    aria-pressed={i === index}
                    onClick={() => select(i)}
                    aria-label={`${item.title} · ${labels[item.status]}`}
                  >
                    <TaskSymbol status={item.status} />
                  </button>
                ))}
              </div>
            )}
          </section>
        )}
        <header className="pm-card-title">
          <div>
            <p>{commission}</p>
            <h3 id={title} aria-live="polite">
              {task.title}
            </h3>
          </div>
        </header>
        <div className="pm-card-status">
          <TaskSymbol status={task.status} /> {labels[task.status]}
          {overdueAt(task, now) && <span className="pm-late-text">Vencida</span>}
        </div>
        <dl className="pm-card-facts">
          <div>
            <dt>Vencimiento</dt>
            <dd>{formatDay(due)}</dd>
          </div>
          {task.status === 'done' && (
            <div>
              <dt>Finalización</dt>
              <dd>{formatDay(done)}</dd>
            </div>
          )}
          {owners.length > 0 && (
            <div>
              <dt>Responsables</dt>
              <dd>{owners.join(', ')}</dd>
            </div>
          )}
        </dl>
        {task.description && <p className="pm-description">{task.description}</p>}
        {task.status === 'blocked' && task.blockedReason && (
          <div className="pm-block-note">
            <strong>Motivo del bloqueo</strong>
            <p>{task.blockedReason}</p>
          </div>
        )}
        <TaskChecklist
          key={task.id}
          task={task}
          canManage={false}
          canAct={actions.canAct}
          busy={actions.busy || actions.queued}
          run={actions.run}
        />
        <StatusActions key={'status-' + task.id} task={task} actions={actions} />
        <button className="text-link pm-open-task" onClick={openTask}>
          Abrir ficha <ArrowUpRight size={14} />
        </button>
      </div>
      <button className="pm-close" aria-label="Cerrar tarjeta" onClick={close}>
        <X size={18} />
      </button>
    </aside>
  );
}
