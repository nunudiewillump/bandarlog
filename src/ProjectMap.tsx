import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from 'react';
import {
  AlertCircle,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Maximize,
  Minimize,
  Minus,
  Plus,
} from 'lucide-react';
import {
  calendarDay,
  formatDay,
  formatTick,
  groupTasks,
  intervalTracks,
  markerPeriod,
  minorTimelineTicks,
  orderGroup,
  summarizeTasks,
  taskDates,
  taskStates,
  timelineTicks,
  type TaskGroup,
  type TaskState,
} from './project-timeline';
import { ProjectMapCard, type TaskCardActions } from './ProjectMapCard';
import { GroupRing, groupDescription, stateNames, TaskSymbol } from './ProjectMapMarkers';
import { useProjectMapFullscreen } from './useProjectMapFullscreen';
import {
  labels,
  overdueAt,
  type Commission,
  type Data,
  type Project,
  type Task,
  type User,
} from './types';
import './project-map.css';

type Props = {
  project: Project;
  data: Data;
  commissionIcon: (commission: Commission) => ReactNode;
  openTask: (task: Task) => void;
  taskPeople: ReadonlyMap<string, User[]>;
  taskActions: (task: Task) => TaskCardActions;
  taskDialogOpen: boolean;
  pendingTaskIds: ReadonlySet<string>;
};
type Selection = {
  anchor: HTMLButtonElement;
  ids: string[];
  interval?: Pick<TaskGroup, 'from' | 'to'>;
  commissionId: string;
  index: number;
};
const labelWidth = 212;
const zoomNames = ['Proyecto completo', 'Mes', 'Semana', 'Detalle diario'];
const zoomDays = [0, 35, 10, 4];

export default function ProjectMap({
  project,
  data,
  commissionIcon,
  openTask,
  taskPeople,
  taskActions,
  taskDialogOpen,
  pendingTaskIds,
}: Props) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [selected, setSelected] = useState<Selection>();
  const [filter, setFilter] = useState<TaskState>();
  const [lateOnly, setLateOnly] = useState(false);
  const [sort, setSort] = useState('default');
  const [zoom, setZoom] = useState(0);
  const [width, setWidth] = useState(0);
  const [now, setNow] = useState(Date.now);
  const scroller = useRef<HTMLDivElement>(null);
  const mapRef = useRef<HTMLElement>(null);
  const zoomCenter = useRef<number | 'start' | null>(null);
  const previousSpan = useRef<{ start: number; scale: number; viewport: number } | null>(null);
  const drag = useRef<{ pointer: number; x: number; left: number } | null>(null);
  const { fullscreen, toggleFullscreen } = useProjectMapFullscreen();
  const today = calendarDay(new Date(now).toISOString())!;
  const begins = calendarDay(project.starts);
  const ends = calendarDay(project.ends);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  useLayoutEffect(() => {
    const node = scroller.current!;
    setWidth(node.clientWidth);
    const observer = new ResizeObserver(() => setWidth(node.clientWidth));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const { lanes, tasks, start, end } = useMemo(() => {
    const lanes = data.commissions
      .filter((commission) => commission.projectId === project.id)
      .map((commission) => ({ commission, tasks: [] as Task[] }));
    const byCommission = new Map(lanes.map((lane) => [lane.commission.id, lane]));
    const tasks = new Map<string, Task>();
    const dates = [today, begins ?? today, ends ?? today];
    const primaryDates = new Map<string, number>();
    for (const task of data.tasks) {
      const lane = byCommission.get(task.commissionId);
      if (!lane) continue;
      tasks.set(task.id, task);
      lane.tasks.push(task);
      const { due, done, primary } = taskDates(task);
      primaryDates.set(task.id, primary ?? Infinity);
      if (due !== null) dates.push(due);
      if (done !== null) dates.push(done);
    }
    for (const lane of lanes) {
      lane.tasks.sort(
        (a, b) => primaryDates.get(a.id)! - primaryDates.get(b.id)! || a.id.localeCompare(b.id),
      );
    }
    return { lanes, tasks, start: Math.min(...dates) - 1, end: Math.max(...dates) + 1 };
  }, [data.commissions, data.tasks, project.id, today, begins, ends]);

  const viewport = Math.max(360, width - labelWidth);
  const span = end - start;
  const scale = Math.max((viewport - 40) / span, zoom ? (viewport - 40) / zoomDays[zoom] : 0);
  const track = Math.round(span * scale + 40);
  const position = useCallback((date: number) => 20 + (date - start) * scale, [start, scale]);
  const period = markerPeriod(scale);
  const { ticks, month } = useMemo(() => timelineTicks(start, end, track), [start, end, track]);
  const minor = useMemo(() => {
    const major = new Set(ticks);
    return minorTimelineTicks(start, end, scale).filter((tick) => !major.has(tick));
  }, [start, end, scale, ticks]);
  const metrics = useMemo(() => summarizeTasks([...tasks.values()], now), [tasks, now]);
  const pendingSync = [...pendingTaskIds].filter((id) => tasks.has(id)).length;
  const upcoming = useMemo(
    () =>
      [...tasks.values()]
        .filter(
          (task) =>
            task.status !== 'done' && Date.parse(task.due) >= now && calendarDay(task.due) !== null,
        )
        .sort((a, b) => Date.parse(a.due) - Date.parse(b.due))
        .slice(0, 2),
    [tasks, now],
  );
  const rows = useMemo(() => {
    let visibleCount = 0;
    const rows = lanes.map(({ commission, tasks }) => {
      const visible = tasks.filter(
        (task) => (!filter || task.status === filter) && (!lateOnly || overdueAt(task, now)),
      );
      visibleCount += visible.length;
      const groups = groupTasks(visible, period);
      const { markers, trackCount } = intervalTracks(groups, start, end, position);
      const height =
        period === 'day'
          ? Math.max(
              1,
              ...markers.map(({ group }) => (group.tasks.length < 4 ? group.tasks.length : 1)),
            )
          : trackCount;
      return {
        commission,
        visible,
        metrics: summarizeTasks(tasks, now),
        markers,
        height,
        undated: groups.find((group) => group.from === null),
      };
    });
    if (sort === 'progress') rows.sort((a, b) => b.metrics.percent - a.metrics.percent);
    if (sort === 'attention')
      rows.sort(
        (a, b) =>
          b.metrics.attention - a.metrics.attention ||
          b.metrics.counts.blocked - a.metrics.counts.blocked ||
          b.metrics.late - a.metrics.late,
      );
    return { rows, visibleCount };
  }, [lanes, now, filter, lateOnly, sort, period, start, end, position]);
  const activeIds = selected?.ids.filter((id) => tasks.has(id));
  const activeId = selected?.ids[selected.index];
  const currentId = activeId && tasks.has(activeId) ? activeId : activeIds?.[0];
  const task = currentId ? tasks.get(currentId) : undefined;
  const taskLane = task && lanes.find(({ commission }) => commission.id === task.commissionId);

  useLayoutEffect(() => {
    const node = scroller.current!;
    const previous = previousSpan.current;
    const center =
      zoomCenter.current ??
      (previous && node.scrollLeft > 0
        ? previous.start + (node.scrollLeft + previous.viewport / 2 - 20) / previous.scale
        : null);
    if (center !== null)
      node.scrollLeft = center === 'start' ? 0 : 20 + (center - start) * scale - viewport / 2;
    zoomCenter.current = null;
    previousSpan.current = { start, scale, viewport };
  }, [start, scale, viewport, zoom]);

  function changeZoom(next: number) {
    zoomCenter.current = start + (scroller.current!.scrollLeft + viewport / 2 - 20) / scale;
    setZoom(next);
  }
  function toggle(id: string) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function showTask(event: MouseEvent<HTMLButtonElement>, task: Task) {
    setSelected({
      anchor: event.currentTarget,
      ids: [task.id],
      index: 0,
      commissionId: task.commissionId,
    });
  }
  function showGroup(event: MouseEvent<HTMLButtonElement>, group: TaskGroup) {
    const tasks = orderGroup(group.tasks, now);
    setSelected({
      anchor: event.currentTarget,
      ids: tasks.map((task) => task.id),
      index: 0,
      interval: { from: group.from, to: group.to },
      commissionId: tasks[0].commissionId,
    });
  }
  const closeCard = useCallback(
    (restoreFocus: boolean) => {
      setSelected(undefined);
      if (restoreFocus && selected) {
        const id = selected.ids[selected.index];
        const focus = selected.anchor.isConnected
          ? selected.anchor
          : (scroller.current?.querySelector<HTMLButtonElement>(
              `[data-task-id="${CSS.escape(id)}"]`,
            ) ??
            scroller.current?.querySelector<HTMLButtonElement>(
              `[data-commission="${CSS.escape(selected.commissionId)}"]`,
            ));
        requestAnimationFrame(() => (focus ?? scroller.current)?.focus({ preventScroll: true }));
      }
    },
    [selected],
  );

  useEffect(() => {
    if (!selected || !task || taskDialogOpen) return;
    function outside(event: PointerEvent) {
      const target = event.target as Element;
      if (!target.closest('.pm-card, [data-pm-opener], .pm-fullscreen-toggle'))
        closeCard(!target.closest('button, a, input, select, textarea, [tabindex]'));
    }
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [selected, task, taskDialogOpen, closeCard]);

  useEffect(() => {
    if (!fullscreen && !task) return;
    function keyboard(event: KeyboardEvent) {
      if (taskDialogOpen) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (task) closeCard(true);
        else void toggleFullscreen();
      }
      if (!fullscreen || event.key !== 'Tab') return;
      const items = [
        ...(mapRef.current?.querySelectorAll<HTMLElement>(
          'button:not(:disabled), select:not(:disabled), textarea:not(:disabled), input:not(:disabled), [tabindex="0"]',
        ) ?? []),
      ].filter((element) => element.getClientRects().length > 0);
      const active = document.activeElement;
      if (!items.some((item) => item === active) || active === items.at(event.shiftKey ? 0 : -1)) {
        event.preventDefault();
        items.at(event.shiftKey ? -1 : 0)?.focus();
      }
    }
    window.addEventListener('keydown', keyboard, true);
    return () => window.removeEventListener('keydown', keyboard, true);
  }, [fullscreen, task, taskDialogOpen, closeCard, toggleFullscreen]);

  function marker(task: Task, date: number, label: string, placement?: string, hollow = false) {
    const hint = `${task.title}, ${labels[task.status]}, ${label}, ${formatDay(date)}${overdueAt(task, now) ? ', vencida' : ''}`;
    return (
      <button
        key={task.id + label}
        className="pm-mark"
        data-task-id={task.id}
        data-pm-opener
        data-placement={placement}
        data-late={overdueAt(task, now)}
        style={{ left: position(date) }}
        title={hint}
        aria-label={hint}
        aria-haspopup="dialog"
        aria-expanded={
          selected?.anchor.dataset.markerKey === task.id + label && activeId === task.id
        }
        data-marker-key={task.id + label}
        onClick={(event) => showTask(event, task)}
      >
        {hollow ? (
          <span className="pm-hollow" aria-hidden="true" />
        ) : (
          <TaskSymbol status={task.status} />
        )}
      </button>
    );
  }
  function mainLabel(task: Task, due: number | null, done: number | null) {
    if (done !== null) return done === due ? 'Finalización y vencimiento' : 'Finalización';
    return task.status === 'done' ? 'Vencimiento (sin finalización registrada)' : 'Vencimiento';
  }
  const temporalStatus =
    begins !== null && today < begins
      ? `Inicio en ${begins - today} ${begins - today === 1 ? 'día' : 'días'}`
      : ends !== null && today > ends
        ? 'Periodo del proyecto concluido'
        : begins !== null || ends !== null
          ? 'Periodo del proyecto en curso'
          : '';
  const periodText = { day: 'Días', week: 'Semanas', month: 'Meses', year: 'Años' }[period];

  return (
    <section
      ref={mapRef}
      className={`project-map${fullscreen ? ' pm-full' : ''}`}
      aria-label="Mapa temporal del proyecto"
    >
      <header className="pm-header">
        <div>
          <h2>{fullscreen ? project.name : 'Mapa del proyecto'}</h2>
          <p>
            {[
              begins !== null && `Inicio ${formatDay(begins)}`,
              ends !== null && `Fin ${formatDay(ends)}`,
              temporalStatus,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
        <div className="pm-controls" role="group" aria-label="Navegación temporal">
          <button
            onClick={() => {
              zoomCenter.current = 'start';
              scroller.current!.scrollLeft = 0;
              setZoom(0);
            }}
          >
            Proyecto completo
          </button>
          <button
            onClick={() => {
              scroller.current!.scrollLeft = position(today) - viewport / 2;
            }}
          >
            Hoy
          </button>
          <button aria-label="Alejar" disabled={zoom === 0} onClick={() => changeZoom(zoom - 1)}>
            <Minus size={16} />
          </button>
          <button aria-label="Acercar" disabled={zoom === 3} onClick={() => changeZoom(zoom + 1)}>
            <Plus size={16} />
          </button>
          <button
            aria-label="Mover a la izquierda"
            disabled={track <= viewport}
            onClick={() => {
              scroller.current!.scrollLeft -= viewport * 0.75;
            }}
          >
            <ChevronLeft size={16} />
          </button>
          <button
            aria-label="Mover a la derecha"
            disabled={track <= viewport}
            onClick={() => {
              scroller.current!.scrollLeft += viewport * 0.75;
            }}
          >
            <ChevronRight size={16} />
          </button>
          <button
            className="pm-fullscreen-toggle"
            aria-label={fullscreen ? 'Salir de pantalla completa' : 'Pantalla completa'}
            aria-pressed={fullscreen}
            onClick={() => void toggleFullscreen()}
          >
            {fullscreen ? <Minimize size={17} /> : <Maximize size={17} />}
          </button>
        </div>
      </header>

      <div
        className="pm-metrics"
        role="group"
        aria-label="Progreso y estados de las tareas visibles"
      >
        <div className="pm-overview">
          <strong>{metrics.percent} %</strong>
          <span>
            {metrics.counts.done}/{metrics.total} terminadas
          </span>
        </div>
        <div className="pm-filters">
          {taskStates.map((state) => (
            <button
              key={state}
              aria-pressed={filter === state}
              onClick={() => setFilter(filter === state ? undefined : state)}
            >
              <TaskSymbol status={state} /> {metrics.counts[state]} {stateNames[state]}
            </button>
          ))}
          <button aria-pressed={lateOnly} onClick={() => setLateOnly(!lateOnly)}>
            <AlertCircle size={15} className="pm-late-text" /> {metrics.late} Vencidas
          </button>
        </div>
        <div className="pm-meta">
          <span>
            {filter || lateOnly
              ? `${rows.visibleCount} de ${metrics.total} tareas visibles en la selección`
              : 'Tareas visibles del proyecto'}
          </span>
          {pendingSync > 0 && (
            <span role="status">
              Cambios en {pendingSync} {pendingSync === 1 ? 'tarea pendiente' : 'tareas pendientes'}{' '}
              de sincronizar
            </span>
          )}
          {upcoming.length > 0 && (
            <span>
              Próximos vencimientos ·{' '}
              {upcoming
                .map((task) => `${formatDay(calendarDay(task.due))}, ${task.title}`)
                .join(' / ')}
            </span>
          )}
        </div>
      </div>

      <div
        className="pm-scroll"
        ref={scroller}
        tabIndex={0}
        role="region"
        aria-label="Cronología desplazable"
        onPointerDown={(event) => {
          if (
            event.pointerType !== 'mouse' ||
            event.button !== 0 ||
            track <= viewport ||
            (event.target as Element).closest('button, select, .pm-label')
          )
            return;
          drag.current = {
            pointer: event.pointerId,
            x: event.clientX,
            left: event.currentTarget.scrollLeft,
          };
        }}
        onPointerMove={(event) => {
          const start = drag.current;
          if (!start || start.pointer !== event.pointerId || !(event.buttons & 1)) return;
          const movement = event.clientX - start.x;
          if (Math.abs(movement) < 4 && !event.currentTarget.hasPointerCapture(event.pointerId))
            return;
          event.currentTarget.setPointerCapture(event.pointerId);
          event.currentTarget.dataset.dragging = 'true';
          event.currentTarget.scrollLeft = start.left - movement;
        }}
        onPointerUp={(event) => {
          drag.current = null;
          delete event.currentTarget.dataset.dragging;
        }}
        onPointerCancel={(event) => {
          drag.current = null;
          delete event.currentTarget.dataset.dragging;
        }}
        onLostPointerCapture={(event) => {
          drag.current = null;
          delete event.currentTarget.dataset.dragging;
        }}
      >
        <div
          className="pm-grid"
          style={{ width: labelWidth + track, gridTemplateColumns: `${labelWidth}px ${track}px` }}
        >
          <div className="pm-label pm-axis-label">
            <label htmlFor="pm-commission-sort">Comisiones</label>
            <select
              id="pm-commission-sort"
              aria-label="Ordenar comisiones"
              value={sort}
              onChange={(event) => setSort(event.target.value)}
            >
              <option value="default">Orden habitual</option>
              <option value="progress">Mayor finalización</option>
              <option value="attention">Necesidad de atención</option>
            </select>
          </div>
          <div className="pm-track pm-axis" aria-hidden="true">
            {ticks.map((tick) => (
              <span
                className="pm-tick"
                key={tick}
                style={{ left: Math.min(track - 26, Math.max(26, position(tick))) }}
              >
                {formatTick(tick, month)}
              </span>
            ))}
            {(
              [
                ['Inicio', begins],
                ['Fin', ends],
                ['Hoy', today],
              ] as const
            ).map(
              ([label, day]) =>
                day !== null && (
                  <span
                    className="pm-boundary"
                    data-side={label}
                    key={label}
                    title={formatDay(day)}
                    data-second-row={
                      label === 'Fin' && begins !== null && Math.abs(day - begins) * scale < 54
                    }
                    style={{ left: Math.min(track - 24, Math.max(24, position(day))) }}
                  >
                    {label}
                  </span>
                ),
            )}
          </div>
          <div className="pm-guides" style={{ left: labelWidth }} aria-hidden="true">
            <span className="pm-past" style={{ width: position(today) }} />
            {begins !== null && begins > today && (
              <span
                className="pm-preparation"
                style={{ left: position(today), width: position(begins) - position(today) }}
              />
            )}
            {ends !== null && <span className="pm-after" style={{ left: position(ends + 0.5) }} />}
            {begins !== null && ends !== null && ends >= begins && (
              <span
                className="pm-project-period"
                style={{ left: position(begins - 0.5), width: (ends - begins + 1) * scale }}
              />
            )}
            {minor.map((tick) => (
              <i className="pm-minor" key={tick} style={{ left: position(tick) }} />
            ))}
            {ticks.map((tick) => (
              <i key={tick} style={{ left: position(tick) }} />
            ))}
            {[begins, ends].map(
              (day, i) =>
                day !== null && (
                  <i
                    key={'boundary-' + i}
                    className="pm-boundary-line"
                    style={{ left: position(day) }}
                  />
                ),
            )}
            <i className="pm-today-line" style={{ left: position(today) }} />
          </div>

          {rows.rows.map(({ commission, visible, markers, height, undated, metrics }) => {
            const open = expanded.has(commission.id);
            return (
              <Fragment key={commission.id}>
                <div className="pm-label pm-commission">
                  <button
                    data-commission={commission.id}
                    onClick={() => toggle(commission.id)}
                    aria-expanded={open}
                  >
                    {commissionIcon(commission)}
                    <span className="pm-commission-copy">
                      <strong>{commission.name}</strong>
                      <small>
                        {metrics.counts.done}/{metrics.total} terminadas · {metrics.percent} %
                      </small>
                      <progress
                        aria-label={`Progreso de tareas visibles de ${commission.name}`}
                        max={100}
                        value={metrics.percent}
                      />
                      {(metrics.counts.blocked > 0 || metrics.late > 0) && (
                        <small className="pm-attention">
                          {[
                            metrics.counts.blocked > 0 && `${metrics.counts.blocked} bloq.`,
                            metrics.late > 0 && `${metrics.late} venc.`,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </small>
                      )}
                    </span>
                    <ChevronDown size={16} className={open ? 'pm-chevron-open' : undefined} />
                  </button>
                  {!open && undated && (
                    <button
                      className="pm-undated"
                      data-pm-opener
                      aria-haspopup="dialog"
                      title={groupDescription(undated, now)}
                      onClick={(event) => showGroup(event, undated)}
                    >
                      Sin fecha · {undated.tasks.length}
                    </button>
                  )}
                </div>
                <div
                  className="pm-track pm-lane"
                  style={{ minHeight: (open ? 1 : height) * 36 + 14 }}
                >
                  {!open &&
                    markers.map(({ group, x, slot }) => {
                      const from = group.from!;
                      if (period === 'day' && group.tasks.length < 4)
                        return group.tasks.map((task, i, list) => {
                          const { due, done } = taskDates(task);
                          return (
                            <div
                              className="pm-stack-slot"
                              key={task.id}
                              style={{ top: `calc(50% + ${(i - (list.length - 1) / 2) * 32}px)` }}
                            >
                              {marker(task, from, mainLabel(task, due, done))}
                            </div>
                          );
                        });
                      return (
                        <button
                          key={from}
                          className="pm-mark pm-group"
                          data-pm-opener
                          data-pm-group={commission.id + ':' + from}
                          data-late={group.tasks.length === 1 && overdueAt(group.tasks[0], now)}
                          aria-haspopup="dialog"
                          aria-expanded={
                            selected?.anchor.dataset.pmGroup === commission.id + ':' + from
                          }
                          style={{
                            left: x,
                            top:
                              period === 'day'
                                ? undefined
                                : `calc(50% + ${(slot - (height - 1) / 2) * 36}px)`,
                          }}
                          title={groupDescription(group, now)}
                          aria-label={groupDescription(group, now)}
                          onClick={(event) => showGroup(event, group)}
                        >
                          {group.tasks.length === 1 ? (
                            <TaskSymbol status={group.tasks[0].status} />
                          ) : (
                            <GroupRing group={group} now={now} />
                          )}
                        </button>
                      );
                    })}
                </div>
                {open &&
                  visible.map((task) => {
                    const { due, done, primary } = taskDates(task);
                    const separate = due !== null && done !== null && due !== done;
                    const close = separate && Math.abs(position(done) - position(due)) < 34;
                    return (
                      <Fragment key={task.id}>
                        <div className="pm-label pm-task">
                          <button
                            data-task-id={task.id}
                            data-pm-opener
                            aria-haspopup="dialog"
                            onClick={(event) => showTask(event, task)}
                          >
                            <TaskSymbol status={task.status} />
                            <span>
                              <strong>{task.title}</strong>
                              {primary === null && <small>Sin fecha</small>}
                            </span>
                          </button>
                        </div>
                        <div className="pm-track pm-task-track" data-close={close}>
                          {separate && (
                            <i
                              className="pm-relation"
                              data-timing={done < due ? 'early' : 'late'}
                              aria-hidden="true"
                              style={{
                                left: Math.min(position(due), position(done)),
                                width: Math.abs(position(done) - position(due)),
                              }}
                            />
                          )}
                          {separate &&
                            marker(
                              task,
                              due,
                              'Vencimiento previsto',
                              close ? 'upper' : undefined,
                              true,
                            )}
                          {primary !== null &&
                            marker(
                              task,
                              primary,
                              separate
                                ? `Finalización ${done < due ? 'anticipada' : 'tardía'}`
                                : mainLabel(task, due, done),
                              close ? 'lower' : undefined,
                            )}
                        </div>
                      </Fragment>
                    );
                  })}
              </Fragment>
            );
          })}
        </div>
        {lanes.length === 0 && (
          <p className="pm-empty">Todavía no hay comisiones disponibles en este proyecto.</p>
        )}
        {lanes.length > 0 && rows.visibleCount === 0 && (
          <p className="pm-empty">
            {tasks.size
              ? 'No hay tareas con los filtros seleccionados.'
              : 'Todavía no hay tareas visibles en este proyecto.'}
          </p>
        )}
      </div>

      <footer className="pm-legend">
        <span>
          <strong>{zoomNames[zoom]}</strong> · {periodText}
        </span>
        <span>Hoy · {formatDay(today)}</span>
        <span>
          <i className="pm-hollow" aria-hidden="true" /> Vencimiento previsto
        </span>
        <span>
          <i className="pm-late-key" aria-hidden="true" /> Tarea vencida
        </span>
        {expanded.size > 0 && (
          <span>
            <i className="pm-relation-key" aria-hidden="true" /> Finalización tardía
          </span>
        )}
      </footer>

      {selected && task && taskLane && !taskDialogOpen && (
        <ProjectMapCard
          anchor={selected.anchor}
          task={task}
          commission={taskLane.commission.name}
          owners={taskPeople.get(task.id)?.map((user) => user.name) ?? []}
          group={
            selected.interval && {
              ...selected.interval,
              tasks: activeIds!.map((id) => tasks.get(id)!),
            }
          }
          index={activeIds!.indexOf(task.id)}
          select={(index) => {
            const next = selected.ids.indexOf(activeIds![index]);
            if (next !== -1) setSelected({ ...selected, index: next });
          }}
          now={now}
          actions={taskActions(task)}
          close={() => closeCard(true)}
          openTask={() => openTask(task)}
        />
      )}
    </section>
  );
}
