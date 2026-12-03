import './platform-admin.css';
import './disclosure.css';
import { deadlineDay, deadlineISO } from './deadline';
// This entry has no ordinary app imports, Service Worker, IndexedDB or web storage.
type Child = Node | string | number | null | undefined | false;
function el(
  tag: string,
  props: Record<string, any> | null = null,
  ...children: (Child | Child[])[]
): HTMLElement {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (key.startsWith('on') && typeof value === 'function')
      node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'class') node.className = value;
    else if (['value', 'checked', 'disabled', 'selected'].includes(key)) (node as any)[key] = value;
    else if (value !== false && value !== null && value !== undefined)
      node.setAttribute(key, String(value));
  }
  for (const child of children.flat())
    if (child !== null && child !== undefined && child !== false)
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  return node;
}
function disclosureSummary(label: string, lines: string) {
  const ns = 'http://www.w3.org/2000/svg';
  const icon = document.createElementNS(ns, 'svg');
  icon.setAttribute('class', 'disclosure-icon');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('aria-hidden', 'true');
  icon.setAttribute('focusable', 'false');
  icon.setAttribute('fill', 'none');
  icon.setAttribute('stroke', 'currentColor');
  icon.setAttribute('stroke-width', '2');
  icon.setAttribute('stroke-linecap', 'round');
  icon.setAttribute('stroke-linejoin', 'round');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', lines);
  icon.append(path);
  return el('summary', { class: 'disclosure-summary' }, icon, el('span', { class: 'disclosure-label' }, label));
}
const root = document.getElementById('platform-root')!;
const nf = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 1 });
const value = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? nf.format(v) : '—');
const percent = (n: unknown, d: unknown) =>
  typeof n === 'number' && typeof d === 'number' && d > 0 ? value((100 * n) / d) + ' %' : '—';
const date = (v: string | undefined) =>
  v
    ? new Intl.DateTimeFormat('es-ES', { dateStyle: 'medium', timeZone: 'Europe/Madrid' }).format(
        new Date(v),
      )
    : '—';
const views = [
  ['overview', 'Inicio'],
  ['metrics', 'Métricas'],
  ['groups', 'Grupos'],
  ['requests', 'Solicitudes'],
  ['feedback', 'Feedback'],
  ['access', 'Accesos'],
  ['mail', 'Comunicaciones'],
  ['audit', 'Auditoría'],
];
let user: any = null,
  data: any = null,
  detail: any = null,
  view = 'overview',
  period = '7',
  cursor = '',
  nextCursor = '',
  filter = '',
  search = '',
  message = '',
  email = '',
  challenge = '',
  wait = 0,
  working = false,
  google = false;
let feedbackPanel: 'inbox' | 'insights' | 'adoption' = 'inbox';
let feedbackCategory = '';
let feedbackSearch = '';
const feedbackPageHistory: string[] = [];
let codeValue = '';
let loadFailed = false,
  booting = true;
let controller: AbortController | undefined;
const channel =
  typeof BroadcastChannel === 'function' ? new BroadcastChannel('bandarlog-platform') : null;
class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public data: any = {},
  ) {
    super(message);
  }
}
async function api(path: string, method = 'GET', body?: unknown, signal?: AbortSignal) {
  const response = await fetch('/api/platform/' + path, {
    method,
    cache: 'no-store',
    credentials: 'same-origin',
    signal,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(method !== 'GET' && user?.csrf ? { 'X-CSRF-Token': user.csrf } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const result = await response.json().catch(() => ({ error: 'Respuesta no disponible.' }));
  if (!response.ok)
    throw new ApiError(
      response.status,
      result.error || 'No se pudo completar la operación.',
      result,
    );
  return result;
}
function clearPrivate() {
  controller?.abort();
  user = null;
  feedbackPanel = 'inbox';
  feedbackCategory = '';
  feedbackSearch = '';
  feedbackPageHistory.length = 0;
  data = null;
  detail = null;
  challenge = '';
  codeValue = '';
  message = '';
  working = false;
  root.replaceChildren();
}
channel?.addEventListener('message', (e) => {
  if (e.data === 'logout') {
    clearPrivate();
    email = '';
    renderLogin();
  }
});
function button(text: string, onclick: () => unknown, secondary = false, accessibleName?: string) {
  return el(
    'button',
    {
      type: 'button',
      class: secondary ? 'secondary' : '',
      disabled: working,
      onclick,
      'aria-label': accessibleName,
    },
    text,
  );
}
function help(...children: Child[]) {
  return el(
    'details',
    { class: 'definition' },
    disclosureSummary('Definiciones y fuentes', 'M5 4h14v16H5z M8 8h8 M8 12h8 M8 16h5'),
    ...children,
  );
}
function heading(title: string, subtitle?: string, refresh: () => unknown = () => loadView()) {
  return el(
    'div',
    { class: 'page-title' },
    el('div', null, el('h1', null, title), subtitle ? el('p', null, subtitle) : null),
    button('Actualizar', refresh, true),
  );
}
function metrics(rows: [string, unknown, string][]) {
  return el(
    'dl',
    { class: 'metrics' },
    rows.map(([label, n, note]) =>
      el(
        'div',
        null,
        el('dt', null, label),
        el('dd', null, typeof n === 'string' ? n : value(n)),
        el('small', null, note),
      ),
    ),
  );
}
function table(caption: string, columns: string[], rows: Child[][]) {
  const head = el(
    'thead',
    null,
    el(
      'tr',
      null,
      columns.map((c) => el('th', { scope: 'col' }, c)),
    ),
  );
  const body = el(
    'tbody',
    null,
    rows.length
      ? rows.map((row) =>
          el(
            'tr',
            null,
            row.map((cell, i) => el('td', { class: i ? 'number' : '' }, cell)),
          ),
        )
      : el('tr', null, el('td', { colspan: columns.length }, 'Sin resultados')),
  );
  return el(
    'div',
    {
      class: caption === 'Adopción por grupo' ? 'table-wrap group-adoption' : 'table-wrap',
      role: 'region',
      tabindex: 0,
      'aria-label': caption,
    },
    el('table', null, el('caption', null, caption), head, body),
  );
}
let fieldIndex = 0;
function field(label: string, input: HTMLElement) {
  if (!input.id) input.id = 'platform-field-' + ++fieldIndex;
  return el(
    'div',
    { class: 'field' },
    el('label', { for: input.id }, el('span', null, label)),
    input,
  );
}
type CampaignConfig = {
  title: string;
  start: string;
  end: string;
  audience: 'all' | 'management' | 'member';
  questions: { id: string; label: string }[];
};
type Campaign = { campaign: string; version: number; configuration: CampaignConfig; versions: number[]; paused: boolean };

function downloadSurveyCsv(filename: string, rows: (string | number | null)[][]) {
  const csv = (value: string | number | null) => {
    const text = String(value ?? '');
    const formula = typeof value === 'string' && /^[\s]*[=+@-]/.test(text);
    return '"' + (formula ? "'" : '') + text.replaceAll('"', '""') + '"';
  };
  const contents = rows.map((line) => line.map(csv).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['\uFEFF', contents], { type: 'text/csv;charset=utf-8' }));
  const link = el('a', { href: url, download: filename }) as HTMLAnchorElement;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function campaignEditor(rows: Campaign[]) {
  const host = el('section', { class: 'campaign-editor', 'aria-label': 'Editor de campañas' });
  const select = el('select', { 'aria-label': 'Campaña para editar' }, [
    el('option', { value: '' }, 'Crear campaña'),
    ...rows.map((row) => el('option', { value: row.campaign }, row.configuration.title)),
  ]) as HTMLSelectElement;
  const body = el('div');
  const wrap = el('details', null, disclosureSummary('Gestionar campañas', 'M3 9h4l13-5v16L7 15H3z M7 15l2 5'), host) as HTMLDetailsElement;
  host.append(el('label', null, 'Campaña', select), body);
  const render = (row?: Campaign, draft?: CampaignConfig) => {
    const initial = row?.configuration ?? draft;
    const title = el('input', { required: true, maxlength: 120, value: initial?.title ?? '' }) as HTMLInputElement;
    const start = el('input', { type: 'date', required: true, value: row ? deadlineDay(row.configuration.start) : '' }) as HTMLInputElement;
    const end = el('input', { type: 'date', required: true, value: row ? deadlineDay(row.configuration.end) : '' }) as HTMLInputElement;
    const audience = el('select', null, [
      el('option', { value: 'all', selected: initial?.audience === 'all' }, 'Todas las cuentas activas'),
      el('option', { value: 'management', selected: initial?.audience === 'management' }, 'Coordinación y Administración'),
      el('option', { value: 'member', selected: initial?.audience === 'member' }, 'Scouters'),
    ]) as HTMLSelectElement;
    const questions = el('textarea', {
      required: true, rows: 6, value: initial?.questions.map(({ label }) => label).join('\n') ?? '',
    }) as HTMLTextAreaElement;
    const feedback = el('p', { role: 'status' });
    const previewOutput = el('div', { 'aria-live': 'polite' });
    const controls = el('select', { 'aria-label': 'Opciones de campaña', onchange: async () => {
      const action = controls.value;
      controls.value = '';
      previewOutput.replaceChildren();
      try {
        if (action === 'preview') {
          previewOutput.append(el('h3', null, title.value), el('p', null, 'Escala de 1 a 5'),
            el('ol', null, questionLabels().map((label) => el('li', null, label))));
        } else if (row && action === 'duplicate') {
          select.value = '';
          render(undefined, {
            ...row.configuration,
            title: row.configuration.title.slice(0, 112) + ' (copia)',
          });
          body.querySelector('input')?.focus();
        } else if (row && action === 'pause') {
          await api('campaigns/' + row.campaign, 'POST', { paused: !row.paused });
          row.paused = !row.paused;
          render(row);
          const status = body.querySelector('[role="status"]');
          if (status) status.textContent = row.paused ? 'Campaña pausada.' : 'Campaña reanudada.';
        } else if (row) {
          const [kind, rev] = action.split(':');
          const prefix = 'campaign-library/' + row.campaign + '/' + rev;
          const config: CampaignConfig = await api(prefix);
          if (kind === 'open') {
            previewOutput.append(el('h3', null, config.title + ' · versión ' + rev),
              el('p', null, date(config.start) + ' – ' + date(config.end)),
              el('ol', null, config.questions.map(({ label }) => el('li', null, label))));
          } else {
            const results: { key: string; average: number; sample: number }[] = await api(prefix + '/results');
            if (!results.length) {
              previewOutput.append(el('p', null, 'Aún no hay resultados que superen los umbrales de privacidad.'));
              return;
            }
            downloadSurveyCsv('campaña-' + row.campaign + '-v' + rev + '.csv',
              [['Pregunta', 'Media', 'Respuestas'], ...results.map((result) => [
                config.questions.find(({ id }) => id === result.key)?.label ?? result.key,
                result.average, result.sample,
              ])]);
          }
        }
      } catch (error) { failure(error); }
    } }, [
      el('option', { value: '', disabled: true, selected: true }, 'Opciones de campaña'),
      el('option', { value: 'preview' }, 'Previsualizar borrador'),
      ...(row ? [
        el('option', { value: 'duplicate' }, 'Duplicar como borrador'),
        el('option', { value: 'pause' }, row.paused ? 'Reanudar campaña' : 'Pausar campaña'),
      ] : []),
      ...(row?.versions.flatMap((version) => [
        el('option', { value: 'open:' + version }, 'Consultar versión ' + version),
        el('option', { value: 'export:' + version }, 'Exportar resultados de versión ' + version),
      ]) ?? []),
    ]) as HTMLSelectElement;
    const questionLabels = () => questions.value.split('\n').map((item) => item.trim()).filter(Boolean);
    const save = el('button', { type: 'submit' }, row ? 'Publicar nueva versión' : 'Crear campaña') as HTMLButtonElement;
    body.replaceChildren(el('form', { onsubmit: async (event: Event) => {
      event.preventDefault();
      save.disabled = true;
      try {
        if (end.value < start.value) {
          feedback.textContent = 'El final debe ser el mismo día o posterior al comienzo.';
          return;
        }
        const previous = new Date(Date.parse(start.value + 'T00:00:00Z') - 86400000).toISOString().slice(0,10);
        const result = await api('campaign-library', 'POST', {
          campaign: row?.campaign, version: row?.version ?? 0,
          configuration: { title: title.value, audience: audience.value,
            start: new Date(Date.parse(deadlineISO(previous)) + 1).toISOString(),
            end: deadlineISO(end.value), questions: questionLabels() },
        });
        rows = await api('campaign-library');
        select.replaceChildren(el('option', { value: '' }, 'Crear campaña'),
          ...rows.map((item) => el('option', { value: item.campaign }, item.configuration.title)));
        select.value = result.campaign;
        render(rows.find((item) => item.campaign === result.campaign));
        previewOutput.replaceChildren();
        const status = body.querySelector('[role="status"]');
        if (status) status.textContent = 'Versión ' + result.version + ' publicada.';
      } catch (error) { failure(error); }
      finally { save.disabled = false; }
    } }, el('label', null, 'Título', title), el('label', null, 'Primer día (hora de Madrid)', start),
    el('label', null, 'Último día (hora de Madrid)', end), el('label', null, 'Destinatarios', audience),
    el('label', null, 'Preguntas (una por línea)', questions), controls, save, feedback, previewOutput));
  };
  select.addEventListener('change', () => render(rows.find(({ campaign }) => campaign === select.value)));
  render();
  return wrap;
}

function adoptionInsightsPanel() {
  const section = el('section', { 'aria-labelledby': 'adoption-insights-title' });
  const controls = el('div', { class: 'toolbar' });
  const output = el('div', { 'aria-live': 'polite' });
  const days = el('select', null, [['7','Últimos 7 días'],['30','Últimos 30 días'],
    ['90','Últimos 90 días'],['0','Histórico completo']].map(([key, label]) =>
      el('option', { value: key, selected: key === '30' }, label))) as HTMLSelectElement;
  const role = el('select', null, [['','Todos los roles'],['member','Scouter'],
    ['coordination','Coordinación'],['admin','Administración']].map(([key, label]) =>
      el('option', { value: key }, label))) as HTMLSelectElement;
  const version = el('select', null, el('option', { value: '1' }, 'Versión 1')) as HTMLSelectElement;
  const stages = ['Grupo creado','Bienvenida completada','Guía iniciada','Primer proyecto',
    'Primer miembro adicional','Primera tarea completada','Grupo activado'];
  const names = { welcome: 'Conoce Bandarlog', guide: 'Tutorial de administración', mission: 'Tu primera misión' };
  let pending: AbortController | undefined;
  async function load() {
    pending?.abort();
    const request = new AbortController();
    pending = request;
    output.replaceChildren(el('p', { role: 'status' }, 'Cargando datos de incorporación…'));
    try {
      const response = await api('insights/adoption?' + new URLSearchParams({
        days: days.value, role: role.value, version: version.value,
      }), 'GET', undefined, request.signal);
      if (request.signal.aborted || !section.isConnected) return;
      const { summary, funnel, intent, cohorts, experiences, eligibilitySources, milestones } = response;
      if (!summary.groups) {
        output.replaceChildren(el('p', null, 'No hay grupos creados en el periodo seleccionado.'));
        return;
      }
      const summaryRows: [string, unknown, string][] = [
        ['Grupos creados', value(summary.groups), 'Cohorte seleccionada'],
        ['Bienvenidas completadas', value(summary.welcomeCompleted), 'Fundadores'],
        ['Han elegido preparar', value(summary.prepared), 'Fundadores'],
        ['Han elegido explorar', value(summary.explored), 'Fundadores'],
        ['Han repetido la bienvenida', value(summary.replayed), 'Fundadores'],
        ['Guías iniciadas', value(summary.guideStarted), 'Grupos únicos'],
        ['Grupos activados', value(summary.activated), percent(summary.activated, summary.groups) + ' de la cohorte'],
        ['Activados sin fecha histórica', value(summary.historicalActivated), 'Cumplen los criterios con datos actuales'],
        ['Mediana hasta la activación', value(summary.medianDays), 'Días con fecha registrada'],
      ];
      output.replaceChildren(
        metrics(summaryRows),
        table('Embudo guiado · grupos únicos', ['Etapa', 'Grupos', 'Conversión previa', 'Pérdida'],
          (funnel as number[]).map((count, i) => [
            stages[i], el('div', { class: 'adoption-funnel' }, el('progress', {
              max: Math.max(1, funnel[0]), value: count, 'aria-label': stages[i],
            }), value(count)), i ? percent(count, funnel[i-1]) : '—',
            i ? value(funnel[i-1] - count) : '—',
          ])),
        el('p', { class: 'coverage' }, 'El embudo guiado exige las etapas en orden. La tasa general incluye activación sin tutoriales.'),
        table('Primera elección y evolución', ['Elección', 'Grupos o decisiones'],
          [
            ['Preparar mi grupo', intent.prepare], ['Explorar la herramienta', intent.explore],
            ['Volver a ver la bienvenida', intent.replay], ['Sin elección registrada', intent.unknown],
            ['Total de elecciones posteriores', intent.later],
            ['Preparar · elección posterior', intent.laterPrepare],
            ['Explorar · elección posterior', intent.laterExplore],
            ['Repetir · elección posterior', intent.laterReplay],
            ['Exploraron primero y prepararon', intent.explorersPrepared],
            ['Exploraron primero y se activaron', intent.explorersActivated],
          ].map(([label, count]) => [String(label), value(count)])),
        table('Rendimiento · personas únicas', ['Experiencia','Elegibles','Expuestas','Inicios','Finalizaciones',
          'Omisiones','Abandonos','Repeticiones','Inicio / exposición','Finalización / inicio','Mediana (min)','Guía previa sin fecha'],
          Object.entries(experiences).map(([key, row]: [string, any]) => [
            names[key as keyof typeof names] ?? key, value(row.eligible), value(row.shown), value(row.started),
            value(row.completed), value(row.skipped), value(row.abandoned), value(row.reopened),
            percent(row.startedAmongShown, row.shown), percent(row.completedAmongStarted, row.started),
            value(row.medianMinutes), value(row.historical),
          ])),
        table('Origen de la elegibilidad de gestión', ['Origen','Personas'],
          [['founder','Cuenta fundadora'],['coordination','Coordinación'],['admin','Administración']]
            .map(([key,label]) => [label, value(eligibilitySources[key] ?? 0)])),
        table('Cohortes de activación', ['Ventana', 'Grupos instrumentados con tiempo suficiente', 'Activados', 'Tasa'],
          cohorts.map(({ days, eligible, activated }: { days: number; eligible: number; activated: number }) =>
            [days + ' días', value(eligible), value(activated), percent(activated, eligible)])),
        table('Primeros hitos de uso efectivo', ['Hito','Grupos'],
          [['project','Proyecto'],['commission','Comisión'],['invitation','Invitación enviada'],
            ['member_added','Miembro adicional'],['task','Tarea'],['assignment','Asignación'],
            ['task_completed','Tarea completada']].map(([key,label]) => [label, value(milestones[key] ?? 0)])),
        el('p', { class: 'coverage' }, 'La activación requiere un proyecto, una comisión, dos cuentas activas y una tarea real completada. Las fechas de los hitos se registran desde la incorporación de esta medición.'),
      );
    } catch (error) {
      if (request.signal.aborted || !section.isConnected) return;
      if (error instanceof ApiError && [401,403,428].includes(error.status)) return failure(error);
      output.replaceChildren(el('p', { role: 'alert' }, 'No se pudieron cargar los datos de incorporación.'),
        button('Reintentar', load, true));
    }
  }
  for (const input of [days, role, version]) input.addEventListener('change', () => void load());
  controls.append(field('Alta del grupo', days), field('Rol actual en rendimiento de tutoriales', role),
    field('Versión de la experiencia', version));
  section.append(el('h2', { id: 'adoption-insights-title' }, 'Incorporación y adopción'), controls, output);
  void load();
  return section;
}

function insightSegments() {
  const output = el('div', { 'aria-live': 'polite' });
  return el('details', null, disclosureSummary('Evolución y segmentos', 'M4 4v16h16 M8 15l4-5 3 2 5-6'),
    el('p', null, 'Últimas 12 semanas completas. Las filas requieren al menos tres grupos y cinco respuestas en cada conjunto publicado.'),
    el('label', null, 'Dimensión', el('select', { onchange: async (event: Event) => {
      const control = event.currentTarget as HTMLSelectElement;
      if (!control.value) return;
      control.disabled = true;
      output.textContent = 'Cargando segmentos…';
      try {
        const rows: { campaign: string; version: number; segment: string; invited: number; completed: number; dismissed: number; sus: number | null; nps: number | null; satisfaction: number | null }[] =
          await api('insights/segments?dimension=' + control.value);
        const names: Record<string,string> = { management: 'Coordinación y Administración', member: 'Scouters',
          completed: 'Perfil configurado', pending: 'Perfil pendiente' };
        output.replaceChildren(table('Participación por segmento', ['Campaña', 'Versión', 'Segmento', 'Invitaciones', 'Completadas', 'Descartadas', 'Participación', 'SUS', 'NPS', 'Satisfacción'],
          rows.map((row) => [row.campaign, row.version, names[row.segment] ?? row.segment, row.invited, row.completed, row.dismissed, percent(row.completed,row.invited), value(row.sus), value(row.nps), value(row.satisfaction)])));
      } catch (error) { output.replaceChildren(); failure(error); }
      finally { control.disabled = false; }
    } }, [
      el('option', { value: '', disabled: true, selected: true }, 'Elige una dimensión'),
      el('option', { value: 'week' }, 'Evolución semanal'),
      el('option', { value: 'role' }, 'Rol'),
      el('option', { value: 'cohort' }, 'Trimestre de activación'),
      el('option', { value: 'adoption' }, 'Adopción · configuración del perfil'),
    ])), output);
}

function failure(error: any) {
  if (error.name === 'AbortError') return;
  if (error instanceof ApiError && [401, 403, 428].includes(error.status)) {
    clearPrivate();
    message = error.message;
    renderLogin();
  } else {
    loadFailed = true;
    message = error instanceof Error ? error.message : 'Error de conexión. Reintenta.';
    render();
  }
}
async function bootstrap() {
  root.replaceChildren(
    el('div', { class: 'auth', role: 'status' }, 'Comprobando sesión administrativa…'),
  );
  try {
    user = await api('me');
    booting = false;
    await loadView();
  } catch (error) {
    if (error instanceof ApiError && [401, 403].includes(error.status)) {
      clearPrivate();
      booting = false;
      renderLogin();
    } else {
      booting = false;
      root.replaceChildren(
        el(
          'div',
          { class: 'auth' },
          el('p', { role: 'alert' }, 'No se pudo comprobar la sesión.'),
          button('Reintentar', bootstrap),
        ),
      );
    }
  }
}
async function loginConfig() {
  try {
    google = (await api('auth/config')).googleEnabled === true;
    if (!user && !booting) renderLogin();
  } catch {
    /* Code sign-in stays available. */
  }
}
function renderLogin() {
  const notice =
    message ||
    (new URLSearchParams(location.search).has('auth_error')
      ? 'No se ha completado Google. Usa el código de correo.'
      : '');
  const section = el(
    'section',
    { class: 'auth' },
    el('div', { class: 'brand' }, el('img', { src: '/brand-mark.png', alt: '' }), 'Bandarlog'),
    el('h1', null, 'Administración'),
    el('p', { class: 'muted' }, 'Acceso reservado'),
  );
  const mail = el('input', {
    type: 'email',
    autocomplete: 'email',
    required: true,
    disabled: working,
    value: email,
    oninput: (e: Event) => (email = (e.target as HTMLInputElement).value),
  });
  const form = el(
    'form',
    {
      onsubmit: async (e: Event) => {
        e.preventDefault();
        if (working) return;
        email = email.trim().toLowerCase();
        working = true;
        message = '';
        renderLogin();
        try {
          const result = await api('auth/code/request', 'POST', { email });
          challenge = result.challengeId;
          codeValue = '';
          waitFor(result.retryAfter);
          message = result.message;
        } catch (error: any) {
          if (error instanceof ApiError && error.status === 429) {
            message = error.message;
            if (error.data.challengeId) challenge = error.data.challengeId;
            waitFor(error.data.retryAfter || 60);
          } else message = error.message || 'Sin conexión. Reintenta.';
        } finally {
          working = false;
          renderLogin();
        }
      },
    },
    field('Correo', mail),
    el(
      'button',
      { id: 'platform-resend', type: 'submit', disabled: working || wait > 0 },
      working ? 'Solicitando…' : wait > 0 ? `Reenviar en ${wait} s` : 'Recibir código',
    ),
  );
  section.append(form);
  if (challenge) {
    section.append(
      el(
        'form',
        {
          onsubmit: async (e: Event) => {
            e.preventDefault();
            if (working) return;
            working = true;
            message = '';
            renderLogin();
            try {
              await api('auth/code/verify', 'POST', {
                email,
                challengeId: challenge,
                code: codeValue,
              });
              challenge = '';
              user = await api('me');
              history.replaceState(null, '', '/plataforma' + location.hash);
              working = false;
              await loadView();
            } catch (error: any) {
              working = false;
              message = error.message || 'Sin conexión. Reintenta.';
              renderLogin();
            }
          },
        },
        field(
          'Código de correo',
          el('input', {
            inputmode: 'numeric',
            autocomplete: 'one-time-code',
            value: codeValue,
            pattern: '[0-9]{6}',
            maxlength: 6,
            required: true,
            oninput: (e: Event) => (codeValue = (e.target as HTMLInputElement).value),
          }),
        ),
        el('button', { type: 'submit', disabled: working }, working ? 'Verificando…' : 'Entrar'),
      ),
    );
  }
  if (google)
    section.append(
      el('a', { class: 'google', href: '/api/platform/auth/google/start' }, 'Continuar con Google'),
    );
  if (notice) section.append(el('p', { class: 'status', role: 'status' }, notice));
  root.replaceChildren(section);
}
// Local countdown only; no timer sends a network request.
let waitDeadline = 0,
  waitTimer: ReturnType<typeof setTimeout> | undefined;
function countdown() {
  if (waitTimer) clearTimeout(waitTimer);
  wait = Math.max(0, Math.ceil((waitDeadline - Date.now()) / 1000));
  const b = document.getElementById('platform-resend') as HTMLButtonElement | null;
  if (b && !working) {
    b.disabled = wait > 0;
    b.textContent = wait > 0 ? `Reenviar en ${wait} s` : 'Recibir código';
  }
  if (wait > 0 && document.visibilityState !== 'hidden') waitTimer = setTimeout(countdown, 1000);
}
function waitFor(seconds: number) {
  wait = seconds;
  waitDeadline = Date.now() + seconds * 1000;
  countdown();
}
window.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'hidden' && wait > 0) countdown();
});
function selectView(key: string) {
  if (view === key && !detail) return;
  view = key;
  feedbackPageHistory.length = 0;
  detail = null;
  cursor = '';
  filter = '';
  search = '';
  message = '';
  location.hash = key;
  void loadView();
}
async function loadView() {
  if (!user) return;
  if (view === 'feedback' && !user.productFeedbackEnabled && !user.adoptionInsightsEnabled) view = 'overview';
  if (view === 'feedback' && !user.productFeedbackEnabled && user.adoptionInsightsEnabled) {
    feedbackPanel = 'adoption';
    data = {};
    detail = null;
    render();
    return;
  }
  controller?.abort();
  controller = new AbortController();
  detail = null;
  data = null;
  message = '';
  loadFailed = false;
  render();
  try {
    data = await api(
      view +
        '?' +
        new URLSearchParams({ period: view === 'overview' ? '7' : period, cursor, filter }),
      'GET',
      undefined,
      controller.signal,
    );
    nextCursor = data?.nextCursor || '';
    render();
  } catch (error) {
    failure(error);
  }
}
async function openRequest(id: string) {
  try {
    detail = await api('requests/' + encodeURIComponent(id));
    render();
  } catch (error) {
    failure(error);
  }
}
async function openGroup(id: string) {
  try {
    const result = await api('groups/' + encodeURIComponent(id));
    if (!result) throw new ApiError(404, 'Grupo no encontrado.');
    detail = result;
    if (view !== 'groups') {
      view = 'groups';
      data = { items: [] };
      location.hash = 'groups';
    }
    render();
  } catch (error) {
    failure(error);
  }
}
async function logout() {
  working = true;
  try {
    await api('logout', 'POST', {});
    channel?.postMessage('logout');
    clearPrivate();
    email = '';
    renderLogin();
  } catch (error) {
    working = false;
    failure(error);
  }
}
const navPaths: Record<string, string> = {
  overview: 'M3 10 12 3l9 7v11h-6v-7H9v7H3z',
  metrics: 'M4 20V10m8 10V4m8 16v-7',
  groups: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
  requests: 'M9 3h6v4H9zM8 5H5v16h14V5h-3M8 12h8m-8 4h5',
  feedback: 'M4 5h16v11H9l-5 4V5zm4 4h8m-8 3h5',
  access: 'M12 3 3 7v6c0 5 9 9 9 9s9-4 9-9V7zM8 12l3 3 5-6',
  mail: 'M3 5h18v14H3zM3 5l9 7 9-7',
  audit: 'M5 3h14v18H5zM8 8h8m-8 4h8m-8 4h5',
};
function navIcon(key: string) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [k, v] of Object.entries({
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '1.7',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
  }))
    svg.setAttribute(k, v);
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', navPaths[key]);
  svg.append(path);
  return svg;
}
function render() {
  if (!user) {
    renderLogin();
    return;
  }
  const nav = el(
    'nav',
    { 'aria-label': 'Administración' },
    views.filter(([key]) => key !== 'feedback' || user.productFeedbackEnabled || user.adoptionInsightsEnabled).map(([key, label]) =>
      el(
        'button',
        {
          type: 'button',
          'aria-current': view === key ? 'page' : null,
          onclick: () => selectView(key),
        },
        navIcon(key),
        label,
      ),
    ),
  );
  const aside = el(
    'aside',
    null,
    el(
      'div',
      null,
      el('div', { class: 'brand' }, el('img', { src: '/brand-mark.png', alt: '' }), 'Bandarlog'),
      el('div', { class: 'access-label' }, 'Administración'),
    ),
    nav,
    el(
      'div',
      { class: 'session-note' },
      el('strong', null, user.name),
      button('Cerrar administración', logout, true),
    ),
  );
  const main = el('main', { class: 'sheet', id: 'content', tabindex: -1 });
  if (message) main.append(el('p', { class: 'status', role: 'alert' }, message));
  if (!data)
    main.append(
      loadFailed
        ? button('Reintentar', () => loadView(), true)
        : el('p', { role: 'status' }, 'Cargando…'),
    );
  else if (detail && view === 'requests') renderRequest(main, detail);
  else if (detail && view === 'groups') renderGroup(main, detail);
  else renderView(main);
  root.replaceChildren(
    el(
      'a',
      {
        class: 'skip',
        href: '#content',
        onclick: (event: Event) => {
          event.preventDefault();
          main.focus();
        },
      },
      'Saltar al contenido',
    ),
    el(
      'div',
      { class: 'layout' },
      aside,
      el(
        'div',
        { class: 'workspace' },
        el(
          'header',
          { class: 'top' },
          el('p', null, 'Administración de la plataforma'),
          el('small', null, 'Europe/Madrid'),
        ),
        main,
      ),
    ),
  );
}
function coverage(u: any) {
  return el(
    'p',
    { class: 'coverage' },
    u?.coverage?.since
      ? 'Medición desde ' +
          date(u.coverage.since) +
          (u.coverage.current ? '' : ' · periodo incompleto')
      : 'Actividad: pendiente de iniciar la medición',
  );
}
function usageTable(u: any) {
  const covered = u.coverage?.current;
  const active = covered ? u.active : null;
  return table(
    'Uso de funcionalidades',
    ['Acción', 'Eventos', 'Cuentas', '% activas'],
    [
      ['Tareas creadas', value(u.created), value(u.createdUsers), percent(u.createdUsers, active)],
      [
        'Tareas actualizadas',
        value(u.updated),
        value(u.updatedUsers),
        percent(u.updatedUsers, active),
      ],
      [
        'Finalizaciones',
        value(covered ? u.done : null),
        value(covered ? u.doneUsers : null),
        percent(covered ? u.doneUsers : null, active),
      ],
      ['Comentarios', value(u.comments), value(u.commentUsers), percent(u.commentUsers, active)],
      [
        'Pasos de checklist marcados',
        value(covered ? u.checklist : null),
        value(covered ? u.checklistUsers : null),
        percent(covered ? u.checklistUsers : null, active),
      ],
    ],
  );
}
function renderGroup(main: HTMLElement, g: any) {
  main.append(
    button(
      'Volver a grupos',
      () => {
        detail = null;
        render();
      },
      true,
    ),
    heading(g.name, undefined, () => openGroup(g.id)),
  );
  const u = g.usage;
  main.append(
    metrics([
      ['Cuentas', u.members, 'Habilitadas'],
      ['Activas hoy', u.coverage.daily ? u.daily : null, 'DAU'],
      ['Activas 7 días', u.coverage.weekly ? u.weekly : null, 'WAU'],
      ['Activas 30 días', u.coverage.monthly ? u.monthly : null, 'MAU'],
      ['Colaboran', u.contributors, '7 días'],
      ['Proyectos', u.projects, 'Vigentes'],
    ]),
    coverage(u),
    usageTable(u),
    el('p', null, 'Alta: ' + date(g.createdAt)),
  );
}
function renderRequest(main: HTMLElement, r: any) {
  main.append(
    button(
      'Volver a solicitudes',
      () => {
        detail = null;
        void loadView();
      },
      true,
    ),
    heading(r.groupName, undefined, () => openRequest(r.id)),
    table(
      'Solicitud',
      ['Responsable', 'Correo', 'Recibida', 'Estado'],
      [[r.name, r.email, date(r.createdAt), requestStatus(r)]],
    ),
  );
  if (r.approvedAt || r.rejectedAt || r.consumedAt) {
    if (r.decisionReason) main.append(el('p', null, 'Motivo: ' + r.decisionReason));
    return;
  }
  let reason = '',
    confirmed = false;
  const status = el('p', { role: 'status', class: 'status' });
  const submit = async (decision: string) => {
    if (working) return;
    if (!reason.trim() || !confirmed) {
      status.textContent = 'Indica el motivo y confirma la decisión.';
      return;
    }
    working = true;
    render();
    try {
      await api('requests/' + encodeURIComponent(r.id) + '/review', 'POST', {
        decision,
        reason: reason.trim(),
        confirmed: true,
      });
      working = false;
      message =
        decision === 'approve' ? 'Solicitud aprobada. Activación en cola.' : 'Solicitud rechazada.';
      await openRequest(r.id);
    } catch (error) {
      working = false;
      failure(error);
    }
  };
  main.append(
    el(
      'section',
      { class: 'decision' },
      el('h2', null, 'Decisión'),
      el('p', null, 'Aprobar envía la activación; no activa el grupo.'),
      field(
        'Motivo',
        el('textarea', {
          maxlength: 500,
          oninput: (e: Event) => (reason = (e.target as HTMLTextAreaElement).value),
        }),
      ),
      el(
        'label',
        null,
        el('input', {
          type: 'checkbox',
          onchange: (e: Event) => (confirmed = (e.target as HTMLInputElement).checked),
        }),
        ' Confirmo la decisión',
      ),
      el(
        'div',
        { class: 'actions' },
        button('Aprobar solicitud', () => submit('approve')),
        button('Rechazar solicitud', () => submit('reject'), true),
      ),
      status,
    ),
  );
}
const statusLabel = (s: string) =>
  (
    ({
      pending: 'Pendiente',
      pending_v2: 'Pendiente',
      sending: 'Procesando',
      sent: 'Aceptados por proveedor',
      failed: 'Fallido',
      preview: 'Vista previa',
      cancelled: 'Cancelado',
      approved: 'Aprobada',
      rejected: 'Rechazada',
      activated: 'Activada',
      expired: 'Caducada',
    }) as Record<string, string>
  )[s] || s;
const actionLabel = (s: string) =>
  (
    ({
      'login.email': 'Acceso con código',
      'login.google': 'Acceso con Google',
      'request.approve': 'Solicitud aprobada',
      'request.reject': 'Solicitud rechazada',
      'mail.test': 'Correo de prueba',
      'session.closed': 'Sesión cerrada',
    }) as Record<string, string>
  )[s] || s;
function requestStatus(r: any) {
  return (
    r.status ||
    (r.consumedAt
      ? 'activated'
      : r.rejectedAt
        ? 'rejected'
        : new Date(r.expires) < new Date()
          ? 'expired'
          : r.approvedAt
            ? 'approved'
            : 'pending')
  );
}
function paging(main: HTMLElement) {
  main.append(
    el(
      'div',
      { class: 'paging' },
      cursor
        ? button(
            'Primera página',
            () => {
              cursor = '';
              void loadView();
            },
            true,
          )
        : null,
      nextCursor
        ? button(
            'Siguiente',
            () => {
              cursor = nextCursor;
              void loadView();
            },
            true,
          )
        : null,
    ),
  );
}
function renderView(main: HTMLElement) {
  if (view === 'overview' || view === 'metrics') {
    const u = data.usage,
      c = u.coverage?.current,
      active = c ? u.active : null;
    main.append(
      heading(
        view === 'overview' ? 'Resumen' : 'Métricas',
        view === 'overview' ? 'Últimos 7 días' : 'Uso y recurrencia',
      ),
    );
    if (view === 'metrics')
      main.append(
        field(
          'Periodo',
          el(
            'select',
            {
              value: period,
              onchange: (e: Event) => {
                period = (e.target as HTMLSelectElement).value;
                cursor = '';
                void loadView();
              },
            },
            el('option', { value: '7', selected: period === '7' }, 'Últimos 7 días'),
            el('option', { value: '30', selected: period === '30' }, 'Últimos 30 días'),
          ),
        ),
      );
    main.append(
      metrics([
        ['Activas hoy', u.coverage.daily ? u.daily : null, 'DAU · hoy parcial'],
        ['Activas 7 días', u.coverage.weekly ? u.weekly : null, 'WAU'],
        ['Activas 30 días', u.coverage.monthly ? u.monthly : null, 'MAU'],
        [
          'Adopción',
          percent(active, u.members),
          value(active) + ' / ' + value(u.members) + ' cuentas',
        ],
        ['Colaboran', u.contributors, percent(u.contributors, active) + ' de las activas'],
        ['Proyectos', u.projects, 'Vigentes'],
      ]),
      coverage(u),
    );
    if (view === 'metrics' && data.calendar) {
      const c = data.calendar;
      main.append(
        el(
          'section',
          { 'aria-labelledby': 'calendar-metrics-title' },
          el('h2', { id: 'calendar-metrics-title' }, 'Sincronización de calendarios'),
          metrics([
            ['Cuentas habilitadas', c.enabled, 'Cuentas activas con enlace'],
            ['Grupos con calendarios', c.groups, 'Al menos una cuenta habilitada'],
            ['Enlaces consultados', c.consulted, 'De los enlaces vigentes'],
            ['Activos en 7 días', c.active7, 'Consultas a enlaces vigentes'],
            ['Activos en 30 días', c.active30, 'Consultas a enlaces vigentes'],
            ['Solicitudes de feeds', c.requests, 'Acumulado aproximado'],
            ['Errores de generación', c.errors, 'Acumulado aproximado'],
            ['Respuestas 304', c.notModified, 'Acumulado aproximado'],
            [
              'Tiempo medio',
              c.generated ? Math.round(c.generationMs / c.generated) + ' ms' : null,
              'Consulta y generación del feed',
            ],
            [
              'Datos enviados',
              c.bytes ? (c.bytes / 1024).toFixed(1) + ' KiB' : '0 KiB',
              'Cuerpo del feed · acumulado',
            ],
            ['Enlaces revocados', c.revoked, 'Acumulado'],
            ['Enlaces regenerados', c.rotated, 'Acumulado'],
          ]),
        ),
      );
    }
    if (view === 'overview')
      main.append(
        el(
          'div',
          { class: 'row' },
          el('strong', null, value(data.stock.pendingRequests) + ' solicitudes pendientes'),
          button('Revisar', () => selectView('requests'), true),
        ),
        el(
          'div',
          { class: 'row' },
          el('strong', null, value(data.stock.mailFailed) + ' envíos con intentos agotados'),
          button('Ver envíos', () => selectView('mail'), true),
        ),
      );
    if (view === 'metrics')
      main.append(
        table(
          'Recurrencia',
          ['Indicador', 'Valor'],
          [
            ['Activas en el periodo', value(active)],
            ['Activas en ambos periodos', value(c && u.coverage.previous ? u.returning : null)],
            ['Retención', percent(c && u.coverage.previous ? u.returning : null, u.previous)],
            ['Activas en al menos 2 días', value(c ? u.recurring : null)],
            ['Uso recurrente', percent(c ? u.recurring : null, active)],
            [
              'Días activos por cuenta',
              typeof active === 'number' && active > 0 ? value(u.days / active) : '—',
            ],
          ],
        ),
      );
    if (view === 'metrics' && Array.isArray(data.series)) {
      const intervalDate = new Intl.DateTimeFormat('es-ES', {
        day: 'numeric',
        month: 'short',
        timeZone: 'UTC',
      });
      const interval = (r: any) => {
        const start = intervalDate.format(new Date(r.day));
        const end = r.end ? intervalDate.format(new Date(r.end)) : start;
        return (
          start +
          (period === '30' && start !== end ? '–' + end : '') +
          (r.partial ? ' · parcial' : '')
        );
      };
      const maximum = Math.max(
        1,
        ...data.series.map((r: any) => (typeof r.active === 'number' ? r.active : 0)),
      );
      main.append(
        el('h2', null, 'Actividad'),
        el(
          'p',
          { class: 'chart-caption' },
          period === '30' ? 'Cuentas activas por tramo de 5 días' : 'Cuentas activas por día',
        ),
        el(
          'div',
          {
            class: 'chart',
            role: 'img',
            'aria-label':
              'Cuentas activas: ' +
              data.series.map((r: any) => interval(r) + ': ' + value(r.active)).join('; '),
          },
          data.series.map((r: any) =>
            el(
              'div',
              { class: 'bar-cell' },
              el('strong', null, value(r.active)),
              el('div', {
                class: 'bar',
                style: `height:${typeof r.active === 'number' ? (r.active / maximum) * 120 : 0}px`,
              }),
            ),
          ),
        ),
        el(
          'div',
          { class: 'chart-labels' },
          data.series.map((r: any) => el('span', null, interval(r))),
        ),
      );
    }
    main.append(
      el('h2', null, 'Uso'),
      usageTable(u),
      help(
        el(
          'p',
          null,
          'Activas: cuentas por grupo con sesión validada. Hoy es parcial. Retención: activas en ambos periodos / activas del anterior. Recurrencia: al menos dos días de actividad. Finalización y checklist son subtipos de actualización; no sumar todas las filas. Los periodos sin cobertura muestran —.',
        ),
      ),
    );
    if (Array.isArray(data.groups))
      main.append(
        el('h2', null, 'Adopción por grupo'),
        table(
          'Adopción por grupo',
          ['Grupo', 'Activas', 'Adopción', 'Colaboran', 'Ficha'],
          data.groups.map((g: any) => [
            g.name,
            value(c ? g.active : null),
            percent(c ? g.active : null, g.members),
            value(g.contributors),
            button(
              'Ver grupo',
              () => {
                void openGroup(g.id);
              },
              true,
              'Ver ' + g.name,
            ),
          ]),
        ),
        button('Todos los grupos', () => selectView('groups'), true),
      );
  } else if (view === 'groups') {
    main.append(
      heading('Grupos'),
      el(
        'form',
        {
          class: 'toolbar',
          onsubmit: (e: Event) => {
            e.preventDefault();
            filter = search;
            cursor = '';
            void loadView();
          },
        },
        field(
          'Buscar grupo',
          el('input', {
            type: 'search',
            value: search,
            oninput: (e: Event) => (search = (e.target as HTMLInputElement).value),
          }),
        ),
        el('button', { type: 'submit' }, 'Buscar'),
      ),
      table(
        'Grupos',
        ['Grupo', 'Cuentas', 'Activas ' + period + ' días', 'Proyectos', 'Ficha'],
        data.items.map((g: any) => [
          g.name,
          value(g.members),
          value(data.coverage ? g.active : null),
          value(g.projects),
          button('Ver ' + g.name, () => openGroup(g.id), true),
        ]),
      ),
    );
    paging(main);
  } else if (view === 'requests') {
    main.append(
      heading('Solicitudes'),
      field(
        'Estado',
        el(
          'select',
          {
            onchange: (e: Event) => {
              filter = (e.target as HTMLSelectElement).value;
              cursor = '';
              void loadView();
            },
          },
          ...['', 'pending', 'approved', 'rejected', 'activated', 'expired'].map((s) =>
            el(
              'option',
              { value: s, selected: filter === s },
              (
                {
                  '': 'Todas',
                  pending: 'Pendientes',
                  approved: 'Aprobadas',
                  rejected: 'Rechazadas',
                  activated: 'Activadas',
                  expired: 'Caducadas',
                } as any
              )[s],
            ),
          ),
        ),
      ),
      table(
        'Solicitudes',
        ['Grupo', 'Recibida', 'Estado', 'Revisión'],
        data.items.map((r: any) => [
          r.groupName,
          date(r.createdAt),
          statusLabel(requestStatus(r)),
          button('Revisar ' + r.groupName, () => openRequest(r.id), true),
        ]),
      ),
    );
    paging(main);
  } else if (view === 'feedback') {
    const statuses = [
      ['new','Nueva'], ['reviewing','En revisión'], ['in_progress','En proceso'],
      ['resolved','Resuelta'], ['archived','Archivada'],
    ];
    const categories: Record<string, string> = {
      bug: 'Error', idea: 'Sugerencia', help: 'Solicitud de ayuda', general: 'Comentario general',
    };
    const options = (selected: string) => statuses.map(([key, label]) =>
      el('option', { value: key, selected: key === selected }, label),
    );
    const sections: [typeof feedbackPanel, string][] = [];
    if (user.productFeedbackEnabled) sections.push(['inbox', 'Bandeja'], ['insights', 'Métricas y campañas']);
    if (user.adoptionInsightsEnabled) sections.push(['adoption', 'Incorporación y adopción']);
    main.append(
      heading('Feedback'),
      el('div', { class: 'feedback-sections', role: 'group', 'aria-label': 'Herramientas de feedback' },
        sections.map(([key, label]) => el('button', {
          type: 'button', class: key === feedbackPanel ? '' : 'secondary',
          'aria-pressed': String(key === feedbackPanel),
          onclick: () => {
            if (feedbackPanel === key) return;
            feedbackPanel = key;
            render();
            root.querySelector<HTMLButtonElement>('.feedback-sections [aria-pressed="true"]')?.focus();
          },
        }, label))),
    );
    if (feedbackPanel === 'adoption') {
      main.append(adoptionInsightsPanel());
      return;
    }
    if (feedbackPanel === 'insights') {
      main.append(
        el('h2', null, 'Métricas y campañas'),
        ...(Array.isArray(data.campaigns) ? [
          el('details', { ontoggle: async (event: Event) => {
            const node = event.currentTarget as HTMLDetailsElement;
            if (node.open && node.childElementCount === 1) {
              try {
                const editor = campaignEditor(await api('campaign-library'));
                editor.open = true;
                if (node.isConnected) node.replaceWith(editor);
              } catch (error) { node.open = false; failure(error); }
            }
          } }, disclosureSummary('Gestionar campañas', 'M3 9h4l13-5v16L7 15H3z M7 15l2 5')),
          insightSegments(),
        ] : []),
        el('label', null, 'Periodo', el('select', {
          onchange: (event: Event) => {
            period = (event.currentTarget as HTMLSelectElement).value;
            void loadView();
          },
        }, ['7', '30'].map((days) => el('option', {
          value: days, selected: period === days,
        }, 'Últimos ' + days + ' días')))),
        ...(Array.isArray(data.campaigns) ? [
          table('Campañas programadas', ['Campaña', 'Estado'],
            data.campaigns.filter((row: { campaign: string }) => /^F0[1-3]$/.test(row.campaign)).map((row: { campaign: string; paused: boolean }) => [
              ({ F01: 'F01 · Primera semana', F02: 'F02 · Primer mes', F03: 'F03 · Seguimiento' } as Record<string, string>)[row.campaign] ?? row.campaign,
              el('select', {
                'aria-label': 'Estado de ' + row.campaign,
                onchange: async (event: Event) => {
                  const input = event.currentTarget as HTMLSelectElement;
                  input.disabled = true;
                  try {
                    await api('campaigns/' + row.campaign, 'POST', { paused: input.value === 'paused' });
                    await loadView();
                  } catch (error) {
                    input.value = row.paused ? 'paused' : 'active';
                    failure(error);
                  } finally { input.disabled = false; }
                },
              }, [
                el('option', { value: 'active', selected: !row.paused }, 'Activa'),
                el('option', { value: 'paused', selected: row.paused }, 'Pausada'),
              ]),
            ])),
        ] : []),
        ...(Array.isArray(data.surveys) ? [
          table('Encuestas de producto', ['Campaña', 'Versión', 'Invitaciones', 'Grupos invitados',
            'Completadas', 'Grupos participantes', 'Descartadas', 'Participación', 'Muestra', 'SUS (0–100)',
            'NPS (−100 a +100)', 'Satisfacción (1–5)'],
          data.surveys.map((row: {
            campaign: string; version: number; invited: number; invitedGroups: number;
            completed: number; participatingGroups: number; dismissed: number; sample: number;
            sus: number | null; nps: number | null; satisfaction: number | null;
          }) => [
            row.campaign, String(row.version), String(row.invited), String(row.invitedGroups),
            String(row.completed), String(row.participatingGroups), String(row.dismissed),
            row.invited ? new Intl.NumberFormat('es', { style: 'percent', maximumFractionDigits: 1 })
              .format(row.completed / row.invited) : '—',
            String(row.sample), String(row.sus ?? '—'), String(row.nps ?? '—'), String(row.satisfaction ?? '—'),
          ])),
          ...(data.surveys.length ? [el('button', { type: 'button', onclick: () =>
            downloadSurveyCsv('encuestas-' + period + '-días.csv', [
              ['Campaña', 'Versión', 'Invitaciones', 'Completadas', 'Descartadas', 'SUS', 'NPS', 'Satisfacción'],
              ...data.surveys.map((row: { campaign: string; version: number; invited: number; completed: number;
                dismissed: number; sus: number | null; nps: number | null; satisfaction: number | null }) =>
                [row.campaign, row.version, row.invited, row.completed, row.dismissed, row.sus, row.nps, row.satisfaction]),
            ]),
          }, 'Exportar resumen de encuestas')] : []),
          el('p', null, 'La participación corresponde a las invitaciones del periodo. La muestra de puntuaciones corresponde a las respuestas recibidas en el periodo y se publica desde cinco respuestas.'),
        ] : []),
        table('Aportaciones voluntarias por día (UTC)', ['Fecha', 'Categoría', 'Recibidas', 'Pendientes'],
          data.insights.map((row: { day: string; category: string; total: number; pending: number }) =>
            [row.day, categories[row.category], String(row.total), String(row.pending)])),
      );
      return;
    }

    type FeedbackItem = {
      id: string; createdAt: string; category: string; body: string;
      replyEmail: string | null; status: string; revision: number;
    };
    const items: FeedbackItem[] = data.items;
    const category = el('select', { onchange: (event: Event) => {
      feedbackCategory = (event.currentTarget as HTMLSelectElement).value;
      renderItems();
    } }, [el('option', { value: '', selected: !feedbackCategory }, 'Todas las categorías'),
      ...Object.entries(categories).map(([key, label]) =>
        el('option', { value: key, selected: feedbackCategory === key }, label))]);
    const searchInput = el('input', { type: 'search', value: feedbackSearch, oninput: (event: Event) => {
      feedbackSearch = (event.currentTarget as HTMLInputElement).value;
      renderItems();
    } });
    const results = el('div');
    const resultCount = el('p', { role: 'status', class: 'coverage' });
    function renderItems() {
      const phrase = feedbackSearch.trim().toLocaleLowerCase('es');
      const shown = items.filter((item) => (!feedbackCategory || item.category === feedbackCategory)
        && (!phrase || item.body.toLocaleLowerCase('es').includes(phrase)
          || item.replyEmail?.toLocaleLowerCase('es').includes(phrase)));
      resultCount.textContent = shown.length + ' de ' + items.length + ' aportaciones en esta página';
      results.replaceChildren(table('Aportaciones', ['Fecha', 'Categoría', 'Aportación', 'Contacto', 'Estado'],
        shown.map((item) => [
          date(item.createdAt),
          categories[item.category] ?? item.category,
          el('p', { class: 'feedback-message' }, item.body),
          item.replyEmail ? el('a', { href: 'mailto:' + encodeURIComponent(item.replyEmail).replace('%40', '@') }, item.replyEmail) : '—',
          el('select', {
            'aria-label': 'Cambiar estado de aportación',
            onchange: async (event: Event) => {
              const input = event.currentTarget as HTMLSelectElement;
              input.disabled = true;
              try {
                await api('feedback/' + encodeURIComponent(item.id), 'POST', { status: input.value, revision: item.revision });
                await loadView();
              } catch (error) {
                input.value = item.status;
                failure(error);
              } finally {
                input.disabled = false;
              }
            },
          }, options(item.status)),
        ])));
    }
    const statusFilter = el('select', {
      'aria-label': 'Filtrar por estado',
      onchange: (event: Event) => {
        filter = (event.currentTarget as HTMLSelectElement).value;
        cursor = '';
        feedbackPageHistory.length = 0;
        void loadView();
      },
    }, [el('option', { value: '', selected: filter === '' }, 'Todos los estados'), ...options(filter)]);
    main.append(
      el('h2', null, 'Bandeja de feedback'),
      el('div', { class: 'toolbar feedback-toolbar' }, field('Estado', statusFilter),
        field('Categoría en esta página', category), field('Buscar texto o correo en esta página', searchInput)),
      resultCount,
      results,
      el('div', { class: 'paging' },
        feedbackPageHistory.length ? button('Anterior', () => {
          cursor = feedbackPageHistory.pop() ?? '';
          void loadView();
        }, true) : null,
        nextCursor ? button('Siguiente', () => {
          feedbackPageHistory.push(cursor);
          cursor = nextCursor;
          void loadView();
        }, true) : null),
    );
    renderItems();
  } else if (view === 'access') {
    main.append(
      heading('Accesos', 'Sesiones primarias de grupos'),
      table(
        'Métodos',
        ['Método', 'Emisiones'],
        data.methods.map((r: any) => [
          (
            {
              email: 'Código',
              google: 'Google',
              activation: 'Activación',
              unknown: 'Sin clasificar',
            } as any
          )[r.method] || r.method,
          value(r.count),
        ]),
      ),
      table(
        'Verificaciones rechazadas',
        ['Método', 'Intentos observados'],
        (data.rejected || []).map((r: any) => [r.method, value(r.count)]),
      ),
      table(
        'Tus accesos administrativos',
        ['Fecha', 'Acción'],
        data.items.map((r: any) => [date(r.at), r.action]),
      ),
    );
  } else if (view === 'mail') {
    main.append(
      heading('Comunicaciones'),
      table(
        'Cola',
        ['Estado', 'Mensajes'],
        data.items.map((r: any) => [statusLabel(r.status), value(r.count)]),
      ),
      el('h2', null, 'Resumen semanal'),
      el('iframe', {
        class: 'mail-frame',
        title: 'Vista previa con datos ficticios',
        sandbox: '',
        srcdoc: data.preview?.html || '',
      }),
      button('Enviar prueba a ' + user.email, async () => {
        working = true;
        render();
        try {
          await api('test-mail', 'POST', {});
          working = false;
          message = 'Prueba en cola.';
          render();
        } catch (error) {
          working = false;
          failure(error);
        }
      }),
    );
  } else if (view === 'audit') {
    main.append(
      heading('Auditoría'),
      table(
        'Acciones administrativas',
        ['Fecha', 'Actor', 'Acción', 'Ámbito', 'Motivo'],
        data.items.map((r: any) => [
          date(r.at),
          r.actor,
          actionLabel(r.action),
          r.target || '—',
          r.reason || '—',
        ]),
      ),
    );
    paging(main);
  }
}
window.addEventListener('pagehide', () =>
  root.replaceChildren(el('p', { role: 'status' }, 'Sesión protegida.')),
);
window.addEventListener('pageshow', (event) => {
  if (event.persisted) void bootstrap();
});
view = views.some(([key]) => key === location.hash.slice(1)) ? location.hash.slice(1) : 'overview';
void loginConfig();
void bootstrap();

window.addEventListener('hashchange', () => {
  const key = location.hash.slice(1);
  if (views.some(([v]) => v === key) && key !== view) {
    view = key;
    detail = null;
    cursor = '';
    filter = '';
    if (user) void loadView();
  }
});
