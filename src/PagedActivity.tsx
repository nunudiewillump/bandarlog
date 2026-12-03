import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import './task-activity-window.css';
import { api } from './api';
import type { Data } from './types';
type Activity = Data['activity'][number];
export function PagedActivity({
  initial,
  taskId,
  commissionId,
  revision,
  children,
}: {
  initial: Activity[];
  taskId?: string;
  commissionId?: string;
  revision: unknown;
  children: (item: Activity) => ReactNode;
}) {
  const [items, setItems] = useState(initial);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const browsedOlder = useRef(false);
  const url =
    '/activity?' +
    new URLSearchParams({
      ...(taskId ? { taskId } : {}),
      ...(commissionId ? { commissionId } : {}),
      limit: '50',
    });
  useEffect(() => {
    let active = true;
    setBusy(true);
    setError('');
    if (!taskId) {
      setItems(initial);
      setCursor(null);
    }
    void api(url)
      .then((page) => {
        if (active) {
          if (taskId && browsedOlder.current) {
            setItems((previous) => [
              ...new Map([...previous, ...page.items].map((item: Activity) => [item.id, item])).values(),
            ].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)));
          } else {
            setItems(page.items);
            setCursor(page.nextCursor);
          }
        }
      })
      .catch(() => {
        if (active)
          setError('No se pudo actualizar la actividad. Se conserva la información disponible.');
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [url, revision]);
  async function more() {
    if (busy || !cursor) return;
    setBusy(true);
    setError('');
    try {
      const page = await api(url + '&cursor=' + encodeURIComponent(cursor));
      if (taskId) browsedOlder.current = true;
      setItems((previous) => [
        ...new Map([...previous, ...page.items].map((item: Activity) => [item.id, item])).values(),
      ]);
      setCursor(page.nextCursor);
    } catch {
      setError('No se pudo cargar la actividad anterior. Vuelve a intentarlo.');
    } finally {
      setBusy(false);
    }
  }
  if (taskId) return (
    <>
      <TaskActivityWindow items={items} render={children} more={cursor ? (
        <button type="button" className="secondary" disabled={busy} onClick={() => void more()}>
          {busy ? 'Cargando…' : 'Cargar actividad anterior'}
        </button>
      ) : null} />
      {!items.length && !busy && !error && <p>Sin actividad todavía.</p>}
      {error && <p role="status">{error}</p>}
    </>
  );
  return (
    <>
      {!items.length && !busy && !error && <p>Sin actividad todavía.</p>}
      {items.map(children)}
      {error && <p role="status">{error}</p>}
      {cursor && (
        <button className="secondary" disabled={busy} onClick={() => void more()}>
          {busy ? 'Cargando…' : 'Cargar actividad anterior'}
        </button>
      )}
    </>
  );
}

function TaskActivityWindow({ items, render, more }: {
  items: Activity[];
  render: (item: Activity) => ReactNode;
  more: ReactNode;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const last = useRef<{ oldest: string; top: number } | null>(null);

  useLayoutEffect(() => {
    const area = viewport.current;
    const rows = list.current;
    if (!area || !rows) return;
    const rowTop = (row: Element) => row.getBoundingClientRect().top - area.getBoundingClientRect().top + area.scrollTop;
    const oldest = rows.firstElementChild;
    const former = last.current;
    const anchor = former && Array.from(rows.children).find(row => row.getAttribute('data-entry') === former.oldest);
    function measure() {
      if (!area || !rows) return;
      const fourth = rows.children[rows.children.length - 4];
      const newest = rows.lastElementChild;
      if (fourth && newest) {
        const box = fourth.getBoundingClientRect();
        const height = newest.getBoundingClientRect().bottom - box.top - box.height / 2;
        area.style.setProperty('--recent-activity-height', `${Math.ceil(height)}px`);
      } else {
        area.style.removeProperty('--recent-activity-height');
      }
      if (following.current) area.scrollTop = area.scrollHeight;
    }
    measure();
    if (!following.current && former && anchor) area.scrollTop += rowTop(anchor) - former.top;
    if (oldest) last.current = { oldest: oldest.getAttribute('data-entry')!, top: rowTop(oldest) };
    const observer = new ResizeObserver(measure);
    observer.observe(rows);
    for (const row of Array.from(rows.children).slice(-4)) observer.observe(row);
    return () => observer.disconnect();
  }, [items, Boolean(more)]);

  if (!items.length) return null;
  return (
    <div
      ref={viewport}
      className="task-activity-window"
      role="region"
      aria-label="Actividad de la tarea, de más antigua a más reciente"
      tabIndex={0}
      onScroll={(event) => {
        const area = event.currentTarget;
        following.current = area.scrollHeight - area.clientHeight - area.scrollTop < 8;
      }}
    >
      {more}
      <div ref={list}>
        {[...items].reverse().map((item) => (
          <div className="task-activity-entry" data-entry={item.id} key={item.id}>{render(item)}</div>
        ))}
      </div>
    </div>
  );
}
