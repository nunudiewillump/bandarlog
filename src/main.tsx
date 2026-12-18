import { CommissionIcon as CIcon } from './CommissionIcon';
import { ListFilter } from 'lucide-react';
import { DisclosureSummary } from './DisclosureSummary';
import { adoptionInvitation, type AdoptionAction } from '../shared/adoption';
import { HomeNotice } from './HomeNotice';
import { useWelcomePresentation } from './useWelcomePresentation';
import { ProjectLifecycle } from './ProjectLifecycle';
import { TaskEvaluationOrigin } from './TaskEvaluationOrigin';
import { HomeTaskAction } from './HomeTaskAction';
import { taskHaptic } from './haptics';
import type { OfflineConfirmation, PendingTask } from './offline';
import { SnapshotRefresh, covers } from './snapshot-refresh';
import { snapshotRevision } from './api';
import { PagedActivity } from './PagedActivity';
import { groupBasePath, groupChannel } from './group-location';
import { readNavigation, navigationURL } from './navigation';
import { useTutorial, TutorialInvitation, TutorialMission } from './Tutorial';
import React, { useState, useEffect, useRef, useMemo, lazy, Suspense } from 'react';
import { AnimatedCounter } from './AnimatedCounter';
import {
  MobileHome,
  MobileTasks,
  MobileEmpty,
  ProjectIdentity,
  ProjectOverview,
  TaskSummary,
  TeamTaskCount,
} from './MobileUX';
import { ArtworkPicker } from './Artwork';
import { ForestHeader } from './ForestHeader';
import { BotanicalCanopy } from './BotanicalCanopy';
import { smartFocus } from './focus';
import { AuthScreen } from './AuthScreen';
import { taskPeople } from './task-people';
import { Onboarding } from './Onboarding';
import { AdminSetupGuide } from './AdminSetupGuide';
import {
  canPreviewAdminGuide,
} from './admin-setup';
import { AdminGuidePreview } from './AdminGuidePreview';
import { artworkThemes, inferArtworkTheme } from '../shared/scout-catalog';
import { projectTypes, projectType, projectTypeName, projectView } from '../shared/project-types';
import { projectIconColors, projectIconColorNames } from '../shared/project-icon-colors';
import { AppRecovery } from './AppRecovery';
import { MobileCompletionVine } from './MobileCompletionVine';
import { installMobilePwaZoom } from './pwa';
import { lockBodyScroll } from './scroll-lock';
import { createRoot } from 'react-dom/client';
import {
  Home,
  ChartColumn,
  ClipboardCheck,
  Users,
  UserRound,
  Bell,
  Tent,
  Flag,
  Plus,
  Search,
  ChevronRight,
  ArrowLeft,
  Check,
  Clock,
  AlertCircle,
  LockKeyhole,
  Mail,
  CalendarDays,
  MessageCircle,
  X,
  Menu,
  CheckCheck,
  Send,
  ArrowRight,
  Download,
  Archive,
  FileText,
  Leaf,
  MoreHorizontal,
  Pencil,
  Trash2,
} from 'lucide-react';
import { api, setCSRF, ApiError } from './api';
import {
  projectSummariesOf,
  type Data,
  type Task,
  type User,
  type Commission,
  labels,
  overdue,
  progress,
  date,
} from './types';
import './styles.css';
import './forest.css';
import './desktop-forest.css';
import './workflow-fixes.css';
import './project-experience.css';
import './mobile-performance.css';
import './disclosure.css';
import './project-icon-colors.css';
import { DeviceNotifications } from './DeviceNotifications';
import { Workload } from './Workload';
import { PeopleCard, peopleGridColumns, peopleRoleNames } from './PeopleCard';
import { SyncStatus } from './SyncStatus';
import { deadlineISO, deadlineDay } from './deadline';
import { offline, clearOffline, notifyDataChanged } from './offline';
import { EntitySettings } from './EntitySettings';
import { CommissionSettings } from './CommissionSettings';
import { TaskEditor } from './TaskEditor';
import { TaskChecklist } from './TaskChecklist';
import { ProfilePanel } from './ProfilePanel';
import { BananaLoader } from './BananaLoader';
import { Select } from './Select';
import { NeckerchiefMascot } from './NeckerchiefMascot';

const initial: Data = {
  artworkEnabled: false,
  users: [],
  projects: [],
  commissions: [],
  tasks: [],
  members: [],
  projectMembers: [],
  assignments: [],
  activity: [],
  invitations: [],
};
const ProductSurvey = lazy(() => import('./ProductSurvey'));
const HomeEvaluationsEntry = lazy(() => import('./HomeEvaluationsEntry'));
const GroupEvaluations = lazy(() => import('./GroupEvaluations'));
const EvaluationTemplates = lazy(() => import('./EvaluationTemplates'));
const ProjectMap = lazy(() => import('./ProjectMap'));
const desktopMapQuery = '(min-width: 1024px)';
function useMediaMatch(query: string) {
  const [desktop, setDesktop] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const media = matchMedia(query);
    const update = () => setDesktop(media.matches);
    media.addEventListener('change', update);
    update();
    return () => media.removeEventListener('change', update);
  }, [query]);
  return desktop;
}
function Avatar({ user, small = false }: { user?: User; small?: boolean }) {
  return (
    <span
      className={`avatar ${small ? 'small' : ''}`}
      title={user?.name}
      style={{
        background: ['#e6d5bd', '#d9e5d8', '#ecdcce', '#d8dfe9'][
          (user?.name.charCodeAt(0) || 0) % 4
        ],
      }}
    >
      {user?.avatarUrl ? (
        <img src={user.avatarUrl} alt={user.name} />
      ) : (
        user?.name
          .split(' ')
          .map((x) => x[0])
          .slice(0, 2)
          .join('') || '?'
      )}
    </span>
  );
}
function Badge({ task }: { task: Task }) {
  return <span className={`badge ${task.status}`}>{labels[task.status]}</span>;
}
const WelcomePresentation = lazy(() => import('./WelcomePresentation'));

function App() {
  const [me, setMe] = useState<User | null>(null),
    [boot, setBoot] = useState(true),
    [bootError, setBootError] = useState(''),
    [data, setData] = useState<Data>(initial),
    [view, setView] = useState('home'),
    [projectKindFilter, setProjectKindFilter] = useState('all'),
    [project, setProject] = useState(''),
    [commission, setCommission] = useState(''),
    [selected, setSelected] = useState(''),
    [filter, setFilter] = useState('all'),
    [query, setQuery] = useState(''),
    [assignee, setAssignee] = useState(''),
    [deadline, setDeadline] = useState(''),
    [tab, setTab] = useState('tasks'),
    [modal, setModal] = useState(''),
    [error, setError] = useState(''),
    [toast, setToast] = useState(''),
    [busy, setBusy] = useState(false),
    [groupEvaluationsOpen, setGroupEvaluationsOpen] = useState(false),
    [initialEvaluationId, setInitialEvaluationId] = useState<string>(),
    [calendarSyncEnabled, setCalendarSyncEnabled] = useState(false),
    [productFeedbackEnabled, setProductFeedbackEnabled] = useState(false),
    [productCampaignsEnabled, setProductCampaignsEnabled] = useState(false),
    [groupEvaluationsEnabled, setGroupEvaluationsEnabled] = useState(false),
    [evaluationAction, setEvaluationAction] = useState<{ id: string; revision: number; title: string; scopeId?: string } | null>(null),
    [evaluationClosingProject, setEvaluationClosingProject] = useState<string | null>(null),
    [evaluationOrigin, setEvaluationOrigin] = useState<string | null>(null),
    [evaluationTemplatesOpen, setEvaluationTemplatesOpen] = useState(false),
    [evaluationTemplatesEnabled, setEvaluationTemplatesEnabled] = useState(false),
    [development, setDevelopment] = useState(false),
    [sidebar, setSidebar] = useState(false),
    [pendingAction, setPendingAction] = useState(''),
    [celebrations, setCelebrations] = useState<number[]>([]),
    [satisfaction, setSatisfaction] = useState(false),
    [pendingTasks, setPendingTasks] = useState(new Set<string>()),
    [queuedTasks, setQueuedTasks] = useState<PendingTask[]>([]),
    [offlinePending, setOfflinePending] = useState<number | null>(null),
    [undo, setUndo] = useState<{
      task: Task;
      expected: string;
      last: boolean;
      kind: 'start' | 'done';
    } | null>(null),
    [outbox, setOutbox] = useState<any[]>([]);
  const [reauthNotice, setReauthNotice] = useState('');
  const welcome = useWelcomePresentation(me && me.onboardingCompletedAt !== null && data.group
    ? JSON.stringify([data.group.id, me.id, me.role]) : '');
  const tutorial = useTutorial(me);
  const [restartTutorial, setRestartTutorial] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const dataRef = useRef(data),
    loadSequence = useRef(0),
    operations = useRef(0),
    taskLocks = useRef(new Set<string>());
  const homeOperations = useRef(0);
  const queuedTasksRef = useRef<PendingTask[]>([]);
  const deferredActions = useRef(new Map<string, { task: Task; owner: string; home: boolean }>());
  const meRef = useRef(me);
  meRef.current = me;
  const detailScroll = useRef({ x: 0, y: 0 });
  const navigationScroll = useRef(new Map<string, { x: number; y: number }>());
  const lastAnnounced = useRef(false);
  const celebrationSequence = useRef(0);
  const celebrationId = celebrations[0];
  const celebration = celebrationId !== undefined && (
    <div key={celebrationId} className="task-celebration" aria-hidden="true" data-completion-event={celebrationId}>
      <div className="vine-swing"><NeckerchiefMascot kind="task" /></div>
    </div>
  );
  const celebrateWithVine = () => {
    const event = ++celebrationSequence.current;
    setCelebrations((queue) => [...queue, event]);
  };
  useEffect(() => {
    if (celebrationId === undefined) return;
    const timer = setTimeout(() => setCelebrations((queue) => queue.slice(1)), 2500);
    return () => clearTimeout(timer);
  }, [celebrationId]);
  const satisfactionTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (satisfactionTimer.current) clearTimeout(satisfactionTimer.current);
    },
    [],
  );
  useEffect(() => {
    if (!undo) return;
    const timer = setTimeout(() => setUndo(null), 12000);
    return () => clearTimeout(timer);
  }, [undo]);
  useEffect(() => {
    const pop = () => {
      const route = readNavigation(location.search);
      setView(route.view);
      restoreEvaluationRoute(route);
      setProject(route.project);
      setCommission(route.commission);
      setSelected(route.view === 'tutorial' ? '' : route.task);
      setPendingAction(route.view === 'tutorial' ? '' : route.action);
      if (!route.task)
        requestAnimationFrame(() => {
          const scroll = navigationScroll.current.get(location.href) || { x: 0, y: 0 };
          window.scrollTo(scroll.x, scroll.y);
        });
    };
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  }, []);
  const [loginToken, setLoginToken] = useState(
    () =>
      new URLSearchParams(location.hash.slice(1)).get('token') ||
      new URLSearchParams(location.search).get('token') ||
      '',
  );
  const invitationAccess = loginToken.startsWith('invite.');
  const manage = me?.role === 'admin' || me?.role === 'coordination';
  const showGroupEvaluations = view === 'home' && groupEvaluationsEnabled && groupEvaluationsOpen;
  function restoreEvaluationRoute(route: ReturnType<typeof readNavigation>) {
    setEvaluationOrigin(route.view === 'evaluations' ? route.evaluation || null : null);
    setEvaluationClosingProject(null);
    setEvaluationTemplatesOpen(false);
    setInitialEvaluationId(route.view === 'home' ? route.evaluation || undefined : undefined);
    setGroupEvaluationsOpen(route.view === 'home' && !!route.evaluation);
  }
  const evaluationNav = manage && evaluationTemplatesEnabled && groupEvaluationsEnabled
    ? [['evaluations', 'Evaluaciones', ChartColumn]]
    : [];
  function openEvaluations(id?: string) {
    setInitialEvaluationId(id);
    setGroupEvaluationsOpen(true);
  }
  const showEvaluationTemplates =
    manage && evaluationTemplatesEnabled &&
    ((view === 'evaluations' && groupEvaluationsEnabled) ||
      ((view === 'projects' || showGroupEvaluations) && evaluationTemplatesOpen));
  const [openGuideFor, setOpenGuideFor] = useState('');
  const guideScope = me && data.group ? JSON.stringify([data.group.id, me.id, me.role]) : '';
  const showAdminGuide = Boolean(manage && guideScope && openGuideFor === guideScope);
  const missionEvents = tutorial.progress?.events;
  const invitation = adoptionInvitation(welcome.adoption, welcome.visible,
    Boolean(missionEvents?.tutorial_shown || missionEvents?.tutorial_started));
  const missionNotice = invitation === 'mission' && Boolean(missionEvents
    && !missionEvents.tutorial_completed && !missionEvents.tutorial_skipped);
  const noticeEvent = useRef('');
  const adoptionNoticeRef = useRef<HTMLElement>(null);
  const recordedNotice = invitation === 'welcome' ? 'welcome_shown'
    : invitation === 'prepare' ? 'preparation_shown'
    : invitation === 'guide' ? 'guide_offered' : undefined;

  async function startAdoptionGuide(action: AdoptionAction) {
    if (!manage || !(await welcome.record(action))) return false;
    setOpenGuideFor(guideScope);
    navigate('home');
    return true;
  }
  const previewAvailable = canPreviewAdminGuide(me);
  const showAdminPreview = previewAvailable && previewOpen && !showAdminGuide;
  const welcomeEligible = view === 'home' && !showAdminGuide && !showAdminPreview
    && !showGroupEvaluations && !selected && !modal && !pendingAction && !busy
    && offlinePending === 0 && !queuedTasks.length && !pendingTasks.size && navigator.onLine;

  useEffect(() => {
    const notice = adoptionNoticeRef.current;
    if (!notice || !welcomeEligible || !recordedNotice || welcome.pending
      || welcome.adoption?.events[recordedNotice]) return;
    const key = guideScope + recordedNotice;
    if (noticeEvent.current === key) return;
    let visible = false;
    const report = () => {
      if (!visible || document.visibilityState !== 'visible' || noticeEvent.current === key) return;
      noticeEvent.current = key;
      void welcome.record(recordedNotice);
    };
    const observer = new IntersectionObserver((entries) => {
      visible = entries.some((entry) => entry.isIntersecting && entry.intersectionRatio >= 0.5);
      report();
    }, { threshold: 0.5 });
    observer.observe(notice);
    document.addEventListener('visibilitychange', report);
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', report);
    };
  }, [guideScope, welcomeEligible, recordedNotice, welcome.adoption, welcome.pending]);

  const previewStorageKey = `bandarlog-admin-preview-dismissed:${me?.id || ''}`;
  useEffect(() => {
    if (!previewAvailable || !me) return;
    try {
      setPreviewOpen(localStorage.getItem(`bandarlog-admin-preview-dismissed:${me.id}`) !== 'true');
    } catch {
      setPreviewOpen(true);
    }
  }, [previewAvailable, me?.id]);
  function dismissAdminPreview() {
    setPreviewOpen(false);
    try {
      localStorage.setItem(previewStorageKey, 'true');
    } catch {}
  }
  function reopenAdminPreview() {
    try {
      localStorage.removeItem(previewStorageKey);
    } catch {}
    setPreviewOpen(true);
    navigate('home');
  }
  let forestEffects = true;
  try {
    forestEffects = JSON.parse(me?.preferences || '{}').forestEffects !== false;
  } catch {
    /* Legacy malformed preferences use the default. */
  }
  const managedCommissions = useMemo(
    () =>
      new Set(
        data.members
          .filter((member) => member.userId === me?.id && member.role === 'responsible')
          .map((member) => member.commissionId),
      ),
    [data.members, me?.id],
  );
  const canManage = (cid: string) => manage || managedCommissions.has(cid);
  const fetchSnapshot = async () => {
    const sequence = ++loadSequence.current;
    let next: Data;
    try {
      next = await api('/data');
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        setMe(null);
        setCSRF('');
      }
      throw error;
    }
    if (sequence === loadSequence.current) {
      dataRef.current = next;
      setData(next);
      setMe((current) => {
        const visible = next.users.find((user) => user.id === current?.id);
        return current && visible ? { ...current, ...visible } : current;
      });
    }
    return dataRef.current;
  };
  const snapshots = useRef<SnapshotRefresh<Data> | null>(null);
  if (!snapshots.current) snapshots.current = new SnapshotRefresh(fetchSnapshot, snapshotRevision);
  const load = (revision?: string) => snapshots.current!.read(revision);
  useEffect(() => {
    const reset = () => {
      loadSequence.current++;
      snapshots.current = new SnapshotRefresh(fetchSnapshot, snapshotRevision);
      setReauthNotice('');
      setCSRF('');
      setMe(null);
      setData(initial);
      setCelebrations([]);
      setQueuedTasks([]);
      deferredActions.current.clear();
    };
    window.addEventListener('bandarlog:session-ended', reset);
    return () => window.removeEventListener('bandarlog:session-ended', reset);
  }, []);

  useEffect(() => {
    if (!me) return;
    let active = true;
    let refreshing = false;
    let refreshAgain = false;
    let scheduled: ReturnType<typeof setTimeout> | undefined;
    let streamHealthy = false;
    let reconcileAfterMs = 120000;
    let lastPeriodic = Date.now();
    let requestedRevision: string | undefined;
    const refresh = (event?: Event | MessageEvent) => {
      let revision: string | undefined;
      try {
        revision = JSON.parse((event as MessageEvent)?.data || '{}').revision;
      } catch {
        /* conservative refresh */
      }
      if (!revision && event instanceof CustomEvent) revision = event.detail?.revision;
      if (revision && covers(snapshotRevision(dataRef.current), revision)) return;
      requestedRevision = revision;
      clearTimeout(scheduled);
      scheduled = setTimeout(() => {
        if (!active) return;
        if (refreshing) {
          refreshAgain = true;
          return;
        }
        if (active && navigator.onLine && document.visibilityState === 'visible' && !refreshing) {
          refreshing = true;
          void load(requestedRevision)
            .catch(() => {})
            .finally(() => {
              refreshing = false;
              if (active && refreshAgain) {
                refreshAgain = false;
                refresh();
              }
            });
        }
      }, 150);
    };
    const channel =
      typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(groupChannel()) : null;
    if (channel) channel.onmessage = refresh;
    const stream =
      typeof EventSource !== 'undefined' ? new EventSource(groupBasePath() + '/api/events') : null;
    stream?.addEventListener('ready', (event) => {
      streamHealthy = true;
      reconcileAfterMs = 120000;
      try {
        const value = JSON.parse((event as MessageEvent).data).reconcileAfterMs;
        if (typeof value === 'number' && Number.isFinite(value) && (value === 0 || value >= 15000))
          reconcileAfterMs = Math.min(value, 3600000);
      } catch {
        /* Older servers retain the conservative reconciliation. */
      }
      refresh(event);
    });
    stream?.addEventListener('error', () => {
      streamHealthy = false;
    });
    stream?.addEventListener('changed', refresh);
    // SSE is process-local. Retain a slow reconciliation for other replicas.
    const timer = setInterval(() => {
      if (
        (!streamHealthy || reconcileAfterMs > 0) &&
        Date.now() - lastPeriodic >= (streamHealthy ? reconcileAfterMs : 15000)
      ) {
        lastPeriodic = Date.now();
        refresh();
      }
    }, 15000);
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    window.addEventListener('bandarlog:data', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      active = false;
      clearInterval(timer);
      clearTimeout(scheduled);
      channel?.close();
      stream?.close();
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', refresh);
      window.removeEventListener('bandarlog:data', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [me?.id]);
  const bootup = async () => {
    setBootError('');
    try {
      const sessionRequest = api('/me');
      const dataRequest = sessionRequest.then((session) => {
        setCSRF(session.csrf);
        return load();
      });
      const [healthResult, sessionResult, dataResult] = await Promise.allSettled([
        api('/health'),
        sessionRequest,
        dataRequest,
      ]);
      if (healthResult.status === 'rejected') throw healthResult.reason;
      if (sessionResult.status === 'rejected') throw sessionResult.reason;
      if (dataResult.status === 'rejected') throw dataResult.reason;
      setReauthNotice('');
      const session = sessionResult.value;
      const visible = dataResult.value.users.find((user) => user.id === session.user.id);
      setMe({ ...session.user, ...visible });
      setDevelopment(session.development);
      setCalendarSyncEnabled(session.calendarSyncEnabled === true);
      setProductFeedbackEnabled(session.productFeedbackEnabled === true);
      setProductCampaignsEnabled(session.productCampaignsEnabled === true);
      setGroupEvaluationsEnabled(session.groupEvaluationsEnabled === true);
      setEvaluationTemplatesEnabled(session.evaluationTemplatesEnabled === true);
      const route = readNavigation(location.search);
      setView(route.view);
      restoreEvaluationRoute(route);
      setProject(route.project);
      setCommission(route.commission);
      if (route.task && route.view !== 'tutorial') {
        setSelected(route.task);
        setPendingAction(route.action);
      }
      const url = new URL(location.href);
      if (url.searchParams.has('view') && url.searchParams.get('view') !== route.view) {
        url.searchParams.set('view', route.view);
        history.replaceState({}, '', url);
      }
    } catch (error) {
      if (error instanceof ApiError && [401, 428].includes(error.status)) {
        setMe(null);
        setCSRF('');
        setReauthNotice(error.status === 428 ? 'Vuelve a entrar con tu correo o Google.' : '');
      } else {
        setBootError((error as Error).message || 'No se ha podido cargar Bandarlog.');
      }
    } finally {
      setBoot(false);
    }
  };
  useEffect(() => {
    void bootup();
  }, []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 4000);
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    if (modal || selected) {
      const handler = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          setModal('');
          closeTask();
        }
      };
      document.addEventListener('keydown', handler);
      return () => document.removeEventListener('keydown', handler);
    }
  }, [modal, selected]);
  async function run(fn: () => Promise<void>, message = 'Cambios guardados', quietQueued = false) {
    setError('');
    operations.current++;
    setBusy(true);
    try {
      await fn();
      await load();
      notifyDataChanged(snapshotRevision(dataRef.current));
      const queueState = await offline.status();
      queuedTasksRef.current = queueState.tasks || [];
      setToast(
        queueState.pending
          ? quietQueued
            ? ''
            : 'Guardado en este dispositivo. Pendiente de sincronizar.'
          : message,
      );
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      operations.current--;
      setBusy(operations.current > 0);
    }
  }
  const navigate = (v: string, p = '', c = '', evaluation='') => {
    v = projectView(v);
    setGroupEvaluationsOpen(false);
    setEvaluationTemplatesOpen(false);
    setEvaluationOrigin(null);
    setEvaluationClosingProject(null);
    if (v === 'tutorial') {
      setSelected('');
      setPendingAction('');
    }
    navigationScroll.current.set(location.href, { x: scrollX, y: scrollY });
    setSelected('');
    setPendingAction('');
    requestAnimationFrame(() => window.scrollTo(0, 0));
    setView(v);
    setProject(p);
    setCommission(c);
    setQuery('');
    setFilter('all');
    setTab('tasks');
    setAssignee('');
    setDeadline('');
    setSidebar(false);
    const route = navigationURL(location.href, v, p, c);
    if (evaluation) {
      route.searchParams.set('evaluation', evaluation);
      setEvaluationOrigin(evaluation);
    }
    if (route.href !== location.href) history.pushState({}, '', route);
  };
  const commissionsById = useMemo(
    () => new Map(data.commissions.map((c) => [c.id, c])),
    [data.commissions],
  );
  const projectsById = useMemo(() => new Map(data.projects.map((p) => [p.id, p])), [data.projects]);
  const tasksByCommission = useMemo(() => {
    const result = new Map<string, Task[]>();
    for (const task of data.tasks) {
      const rows = result.get(task.commissionId) || [];
      rows.push(task);
      result.set(task.commissionId, rows);
    }
    return result;
  }, [data.tasks]);
  const cOf = (t: Task) => commissionsById.get(t.commissionId)!;
  const pOf = (c: Commission) => projectsById.get(c.projectId);
  const taskUsers = useMemo(
    () => taskPeople(data),
    [data.users, data.tasks, data.members, data.assignments],
  );
  const usersOf = (t: Task) => taskUsers.get(t.id) || [];
  const canActOnTask = (task: Task) =>
    (canManage(task.commissionId) || usersOf(task).some((user) => user.id === me?.id)) &&
    pOf(cOf(task))?.archived !== 'true';
  const myTasks = data.tasks.filter((t) => usersOf(t).some((user) => user.id === me?.id));
  const myTaskIds = new Set(myTasks.map((task) => task.id));
  let scoped = data.tasks.filter(
    (t) =>
      (!project || cOf(t)?.projectId === project) && (!commission || t.commissionId === commission),
  );
  if (['tasks', 'alerts'].includes(view) && !manage)
    scoped = scoped.filter((t) => canManage(t.commissionId) || myTaskIds.has(t.id));
  if (view === 'alerts')
    scoped = scoped.filter(
      (t) =>
        overdue(t) ||
        t.status === 'blocked' ||
        (t.status !== 'done' && new Date(t.due).getTime() < Date.now() + 86400000),
    );
  const shown = scoped
    .filter(
      (t) =>
        (filter === 'all' || (filter === 'overdue' ? overdue(t) : t.status === filter)) &&
        (!assignee || usersOf(t).some((u) => u.id === assignee)) &&
        (!deadline || new Date(t.due).getTime() < Date.now() + Number(deadline) * 86400000) &&
        (!query || `${t.title} ${cOf(t)?.name}`.toLowerCase().includes(query.toLowerCase())),
    )
    .sort(
      (a, b) =>
        Number(a.status === 'done') - Number(b.status === 'done') ||
        new Date(a.due).getTime() - new Date(b.due).getTime(),
    );
  const desktopProjectMap = useMediaMatch(desktopMapQuery);
  const desktopCanopy = useMediaMatch('(min-width: 1024px), (min-width: 768px) and (min-height: 600px)');
  const activeProject = data.projects.find((p) => p.id === project),
    activeCommission = data.commissions.find((c) => c.id === commission),
    detail = data.tasks.find((t) => t.id === selected);
  function closeTask() {
    setSelected('');
    setPendingAction('');
    if (history.state?.bandarlogTask) history.back();
    else {
      const route = new URL(location.href);
      route.searchParams.delete('task');
      route.searchParams.delete('action');
      history.replaceState({}, '', route);
    }
    requestAnimationFrame(() =>
      requestAnimationFrame(() => window.scrollTo(detailScroll.current.x, detailScroll.current.y)),
    );
  }
  const openTask = (t: Task) => {
    detailScroll.current = { x: window.scrollX, y: window.scrollY };
    navigationScroll.current.set(location.href, detailScroll.current);
    setSelected(t.id);
    setPendingAction('');
    setError('');
    const route = new URL(location.href);
    route.searchParams.set('task', t.id);
    history.pushState({ bandarlogTask: true }, '', route);
  };
  const confirmTaskTransition = (task: Task, saved: Task, home: boolean) => {
    const owner = meRef.current;
    const current = dataRef.current.tasks.find((t) => t.id === saved.id);
    if (
      !owner ||
      !current ||
      current.updatedAt !== saved.updatedAt ||
      current.status !== saved.status
    )
      return;
    const assigned = new Set(
      dataRef.current.assignments.filter((a) => a.userId === owner.id).map((a) => a.taskId),
    );
    if (saved.status === 'done') {
      const last =
        assigned.has(task.id) &&
        !dataRef.current.tasks.some(
          (t) =>
            t.id !== task.id &&
            assigned.has(t.id) &&
            (t.status !== 'done' || queuedTasksRef.current.some((q) => q.id === t.id)),
        ) &&
        !lastAnnounced.current;
      if (last) {
        lastAnnounced.current = true;
        setSatisfaction(true);
        if (satisfactionTimer.current) clearTimeout(satisfactionTimer.current);
        satisfactionTimer.current = setTimeout(() => setSatisfaction(false), 2600);
      }
      setUndo({ task, expected: saved.updatedAt, last, kind: 'done' });
      celebrateWithVine();
    } else if (home && saved.status === 'in_progress') {
      setUndo({ task, expected: saved.updatedAt, last: false, kind: 'start' });
    }
    if (home) {
      let enabled = true;
      try {
        enabled = JSON.parse(owner.preferences || '{}').forestEffects !== false;
      } catch {}
      taskHaptic(saved.status === 'done' ? 'done' : 'start', enabled);
    }
  };
  const syncHome = async (confirmed?: OfflineConfirmation[]) => {
    await load();
    queuedTasksRef.current = (await offline.status()).tasks || [];
    for (const receipt of confirmed || []) {
      const pending = deferredActions.current.get(receipt.mutationId);
      if (!pending || pending.owner !== meRef.current?.id || receipt.userId !== pending.owner)
        continue;
      deferredActions.current.delete(receipt.mutationId);
      const current = dataRef.current.tasks.find((t) => t.id === receipt.taskId);
      if (current && current.updatedAt === receipt.updatedAt && current.status === receipt.status)
        confirmTaskTransition(pending.task, current, pending.home);
    }
  };
  const taskStatus = async (
    task: Task,
    status: string,
    blockedReason?: string,
    home = false,
    requireCurrent = false,
  ) => {
    const t = dataRef.current.tasks.find((item) => item.id === task.id) || task;
    const owner = meRef.current?.id;
    if (!owner) return;
    if ((home || requireCurrent) && t.updatedAt !== task.updatedAt) {
      setError('La tarea ha cambiado. Revisa su estado antes de continuar.');
      return;
    }
    if (taskLocks.current.has(t.id) || (t.status === status && status === 'done')) return;
    if (home && (status === 'in_progress' ? t.status !== 'pending' : t.status !== 'in_progress'))
      return;
    taskLocks.current.add(t.id);
    if (home) homeOperations.current++;
    setPendingTasks(new Set(taskLocks.current));
    const scroll = { x: scrollX, y: scrollY };
    try {
      if (home) {
        const queue = await offline.status();
        if (queue.tasks?.some((q) => q.id === t.id) || (queue.pending && !queue.tasks)) return;
      }
      if (
        dataRef.current.assignments.some(
          (a) => a.userId === meRef.current?.id && a.taskId === t.id,
        ) &&
        t.status !== 'done'
      )
        lastAnnounced.current = false;
      let saved: Task | undefined;
      const ok = await run(
        async () => {
          const result = await api(`/tasks/${t.id}`, 'PATCH', {
            status,
            blockedReason,
            expectedUpdatedAt: t.updatedAt,
          });
          if (result.queued) {
            deferredActions.current.set(result.id, { task: t, owner, home });
          } else saved = result.task;
        },
        home || status === 'done' ? '' : 'Estado actualizado',
        home,
      );
      if (!ok) {
        if (home) taskHaptic('error', forestEffects);
        await load().catch(() => {});
        return;
      }
      setPendingAction('');
      if (status !== 'done') setUndo((current) => (current?.task.id === t.id ? null : current));
      if (saved && meRef.current?.id === owner) confirmTaskTransition(t, saved, home);
      requestAnimationFrame(() => window.scrollTo(scroll.x, scroll.y));
      return true;
    } finally {
      taskLocks.current.delete(t.id);
      if (home) homeOperations.current--;
      setPendingTasks(new Set(taskLocks.current));
    }
  };
  const homeQueue = new Set(queuedTasks.map((t) => t.id));
  const homeData = queuedTasks.length
    ? {
        ...data,
        tasks: data.tasks.map((t) =>
          t.status === 'done' && homeQueue.has(t.id)
            ? {
                ...t,
                status: queuedTasks.find((q) => q.id === t.id)?.confirmedStatus || 'in_progress',
              }
            : t,
        ),
      }
    : data;
  const undoCompletion = async () => {
    if (!undo || busy) return;
    let restored = false;
    if (
      await run(async () => {
        const result = await api(`/tasks/${undo.task.id}`, 'PATCH', {
          status: undo.task.status,
          blockedReason: undo.task.blockedReason || undefined,
          expectedUpdatedAt: undo.expected,
        });
        restored = !result.queued;
      }, 'Tarea restaurada')
    ) {
      setUndo(null);
      if (!restored) return;
      setSatisfaction(false);
      lastAnnounced.current = false;
      if (satisfactionTimer.current) clearTimeout(satisfactionTimer.current);
    }
  };
  const metric = (ts: Task[], status: string) =>
    status === 'overdue' ? ts.filter(overdue).length : ts.filter((t) => t.status === status).length;
  const metricCards = (ts: Task[]) => (
    <div
      className={`metrics ${ts.length && ts.every((task) => task.status === 'done') ? 'all-set' : ''} ${!ts.length ? 'no-tasks' : ''}`}
    >
      {['pending', 'in_progress', 'blocked', 'overdue', 'done'].map((status, i) => {
        const Icon = [ClipboardCheck, FileText, LockKeyhole, AlertCircle, CheckCheck][i];
        return (
          <button
            key={status}
            className={`metric ${status} ${metric(ts, status) === 0 ? 'zero' : ''}`}
            onClick={() => {
              setFilter(status);
              if (view === 'commission') setTab('tasks');
              if (view === 'home') setView('tasks');
            }}
          >
            <span className="metric-icon">
              <Icon size={22} />
            </span>
            <span>
              <strong>
                <AnimatedCounter value={metric(ts, status)} />
              </strong>
              <small>{['Pendientes', 'En curso', 'Bloqueadas', 'Vencidas', 'Terminadas'][i]}</small>
            </span>
          </button>
        );
      })}
    </div>
  );
  const bar = (ts: Task[]) => (
    <div className="progress-wrap">
      <div className="progress">
        <i style={{ width: `${progress(ts)}%` }} />
      </div>
      <small>
        {ts.length ? (
          <>
            <AnimatedCounter value={progress(ts)} />%
          </>
        ) : (
          'Sin tareas'
        )}
      </small>
    </div>
  );
  const desktopTaskList = (ts: Task[], compact = false) => (
    <div className={`task-list ${compact ? 'compact' : ''}`}>
      {ts.length ? (
        ts.map((t) => (
          <button
            className={`task-row ${overdue(t) ? 'late' : t.status}`}
            key={t.id}
            onClick={() => openTask(t)}
          >
            <span className="task-line" />
            <ClipboardCheck size={19} className="task-symbol" />
            <span className="task-content">
              <strong>{t.title}</strong>
              <small>
                {cOf(t)?.name} · {pOf(cOf(t))?.name}
              </small>
              <span className={overdue(t) ? 'due late-text' : 'due'}>
                <Clock size={12} />
                {date(t.due)}
                {overdue(t) ? ' · Vencida' : ''}
              </span>
            </span>
            <Badge task={t} />
            <ChevronRight size={16} className="row-chevron" />
          </button>
        ))
      ) : (
        <Empty text="Sin tareas para este filtro" sub="No hay tareas con estos filtros." />
      )}
    </div>
  );
  const taskList = (ts: Task[], compact = false) => (
    <>
      <div className="desktop-only">{desktopTaskList(ts, compact)}</div>
      <div className="mobile-only">
        <MobileTasks
          tasks={ts}
          data={data}
          me={me!}
          onOpen={openTask}
          onComplete={(t) => void taskStatus(t, 'done')}
          pending={pendingTasks}
          canManage={canManage}
        />
      </div>
    </>
  );
  const filterControls = () => (
    <div className="list-controls">
      <div className="filter-tabs" role="group" aria-label="Filtrar por estado">
        {[
          ['all', 'Todas'],
          ['pending', 'Pendientes'],
          ['in_progress', 'En curso'],
          ['done', 'Terminadas'],
          ['blocked', 'Bloqueadas'],
          ['overdue', 'Vencidas'],
        ].map(([value, label]) => (
          <button
            className={filter === value ? 'active' : ''}
            key={value}
            onClick={() => setFilter(value)}
          >
            {label}
          </button>
        ))}
      </div>
      <label className="search">
        <Search size={16} />
        <input
          aria-label="Buscar tarea"
          placeholder="Buscar tarea…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      <Select
        aria-label="Filtrar por responsable"
        value={assignee}
        onChange={(e) => setAssignee(e.target.value)}
      >
        <option value="">Todos los responsables</option>
        {data.users.map((u) => (
          <option key={u.id} value={u.id}>
            {u.name}
          </option>
        ))}
      </Select>
      <Select
        aria-label="Filtrar por fecha"
        value={deadline}
        onChange={(e) => setDeadline(e.target.value)}
      >
        <option value="">Todas las fechas</option>
        <option value="1">Próximas 24 horas</option>
        <option value="7">Próximos 7 días</option>
      </Select>
    </div>
  );
  const filters = () => (
    <>
      <div className="desktop-only">{filterControls()}</div>
      <details className="mobile-only mobile-task-filters">
        <DisclosureSummary icon={ListFilter}>Buscar y filtrar</DisclosureSummary>
        {filterControls()}
      </details>
    </>
  );
  const taskTable = (ts: Task[]) => (
    <>
      <div className="desktop-table">
        <table>
          <thead>
            <tr>
              <th>Tarea</th>
              <th>Responsables</th>
              <th>Fecha límite</th>
              <th>Estado</th>
              <th>
                <span className="sr-only">Abrir</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {ts.map((t) => (
              <tr key={t.id}>
                <td>
                  <button className="text-link task-title" onClick={() => openTask(t)}>
                    {t.title}
                  </button>
                  {!commission && (
                    <small className="task-table-context">
                      {cOf(t)?.name} · {cOf(t) && pOf(cOf(t))?.name}
                    </small>
                  )}
                </td>
                <td>
                  <div className="avatars">
                    {usersOf(t).map((u) => (
                      <Avatar key={u.id} user={u} small />
                    ))}
                  </div>
                  {!usersOf(t).length && <small>Sin responsables</small>}
                </td>
                <td className={overdue(t) ? 'late-text' : ''}>
                  {date(t.due)}
                  {overdue(t) && <AlertCircle size={12} />}
                </td>
                <td>
                  <Badge task={t} />
                </td>
                <td>
                  <button
                    aria-label={`Abrir ${t.title}`}
                    className="icon-button"
                    onClick={() => openTask(t)}
                  >
                    <ChevronRight size={16} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!ts.length && (
          <Empty text="Sin tareas por aquí" sub="Prueba con otro filtro o crea la primera tarea." />
        )}
      </div>
      <div className="mobile-list">
        {taskList(view === 'tasks' ? ts.filter((t) => myTasks.some((own) => own.id === t.id)) : ts)}
      </div>
    </>
  );
  const commissionTable = (cs: Commission[]) => (
    <div className="commission-list">
      {cs.length ? (
        cs.map((c) => {
          const ts = tasksByCommission.get(c.id) || [];
          return (
            <button
              key={c.id}
              className="commission-row"
              onClick={() => navigate('commission', c.projectId, c.id)}
            >
              <CIcon c={c} />
              <span className="commission-name">
                <strong>{c.name}</strong>
                <small>{pOf(c)?.name}</small>
                <small className="commission-open-label">
                  {ts.some((t) => t.status !== 'done')
                    ? `${ts.filter((t) => t.status !== 'done').length} abiertas${ts.some(overdue) ? ` · ${ts.filter(overdue).length} vencidas` : ''}`
                    : ts.length
                      ? 'Al día'
                      : 'Sin tareas'}
                </small>
              </span>
              <span className="desktop-only commission-state">
                {ts.some(overdue) && (
                  <span className="badge overdue">
                    {metric(ts, 'overdue')} {metric(ts, 'overdue') === 1 ? 'vencida' : 'vencidas'}
                  </span>
                )}
                {metric(ts, 'blocked') > 0 && (
                  <span className="badge blocked">
                    {metric(ts, 'blocked')} {metric(ts, 'blocked') === 1 ? 'bloqueo' : 'bloqueos'}
                  </span>
                )}
                {!ts.some(overdue) && !metric(ts, 'blocked') && (
                  <span className="badge neutral">
                    {!ts.length
                      ? 'Sin tareas'
                      : ts.every((t) => t.status === 'done')
                        ? 'Al día'
                        : 'En plazo'}
                  </span>
                )}
              </span>
              <div className="commission-progress">{bar(ts)}</div>
              <span
                className={`count pending legacy-commission-count ${!metric(ts, 'pending') ? 'zero' : ''}`}
                title="Pendientes"
              >
                <AnimatedCounter value={metric(ts, 'pending')} />
              </span>
              <span
                className={`count overdue legacy-commission-count ${!metric(ts, 'overdue') ? 'zero' : ''}`}
                title="Vencidas"
              >
                <AnimatedCounter value={metric(ts, 'overdue')} />
              </span>
              <span className="desktop-only commission-row-people">
                <span className="avatars">
                  {data.members
                    .filter((m) => m.commissionId === c.id)
                    .slice(0, 3)
                    .map((m) => (
                      <Avatar key={m.id} user={data.users.find((u) => u.id === m.userId)} small />
                    ))}
                </span>
              </span>
              <ChevronRight size={16} />
            </button>
          );
        })
      ) : (
        <Empty text="No hay comisiones" sub="Crea una comisión para empezar a organizaros." />
      )}
    </div>
  );
  const desktopSummary = (ts: Task[]) => {
    const done = metric(ts, 'done');
    const open = ts.length - done;
    const choose = (value: string) => {
      setFilter(value);
      setTab(view === 'project' ? 'taskList' : 'tasks');
    };
    return (
      <section
        className="desktop-only desktop-summary"
        aria-label={view === 'commission' ? 'Panel de Responsable' : 'Resumen de tareas'}
      >
        <button className="summary-finished" onClick={() => choose('done')}>
          <strong>
            {done}/{ts.length}
          </strong>
          <span>tareas terminadas</span>
        </button>
        <div
          className="summary-progress"
          role="progressbar"
          aria-label="Progreso de las tareas"
          aria-valuenow={progress(ts)}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <i style={{ width: `${progress(ts)}%` }} />
        </div>
        <span className="summary-open">
          <strong>{open}</strong> {open === 1 ? 'abierta' : 'abiertas'}
        </span>
        <button
          className={metric(ts, 'overdue') ? 'summary-overdue' : 'summary-zero'}
          onClick={() => choose('overdue')}
        >
          <strong>{metric(ts, 'overdue')}</strong>{' '}
          {metric(ts, 'overdue') === 1 ? 'vencida' : 'vencidas'}
        </button>
        <button
          className={metric(ts, 'blocked') ? 'summary-blocked' : 'summary-zero'}
          onClick={() => choose('blocked')}
        >
          <strong>{metric(ts, 'blocked')}</strong>{' '}
          {metric(ts, 'blocked') === 1 ? 'bloqueo' : 'bloqueos'}
        </button>
      </section>
    );
  };
  const desktopHomeHeading = () => {
    const canCreate = data.commissions.some((c) =>
      (!project || c.projectId === project) && canManage(c.id) && pOf(c)?.archived !== 'true',
    );
    return (
      <div className="page-heading home-heading desktop-only">
        <h1>Inicio</h1>
        <div className="heading-filters">
          <Select
            aria-label="Filtrar proyecto"
            value={project}
            onChange={(e) => setProject(e.target.value)}
          >
            <option value="">Todos los proyectos</option>
            {data.projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
          {canCreate && (
            <button className="primary" onClick={() => setModal('task')}>
              <Plus size={18} /> Nueva tarea
            </button>
          )}
        </div>
      </div>
    );
  };
  const desktopHome = () => {
    const commissions = data.commissions.filter((c) => !project || c.projectId === project);
    const ids = new Set(commissions.map((c) => c.id));
    const focusData: Data = project
      ? {
          ...data,
          commissions,
          tasks: data.tasks.filter((t) => ids.has(t.commissionId)),
          members: data.members.filter((m) => ids.has(m.commissionId)),
          projectSummaries: projectSummariesOf(data).filter((c) => c.id === project),
        }
      : data;
    const focus = smartFocus(
      {
        ...focusData,
        tasks: homeData.tasks.filter((t) => focusData.tasks.some((f) => f.id === t.id)),
      },
      me!,
    );
    const personal = focus.level === 'personal';
    const ownCommissions = commissions.filter((c) => focus.ownCommissions.has(c.id));
    const context =
      focusData.tasks.length > 0 || commissions.length > 0 || data.projects.length > 0;
    const attention = commissions.filter((c) =>
      focusData.tasks.some(
        (t) => t.commissionId === c.id && (overdue(t) || t.status === 'blocked'),
      ),
    );
    return (
      <section className="desktop-focus" data-focus-level={focus.level} data-holding={satisfaction}>
        <div className="desktop-home-columns">
          <div>
          <section className="desktop-priority">
            <div className="section-heading">
              <h2>
                {satisfaction
                  ? 'Tus tareas están al día'
                  : personal
                    ? 'Tus tareas primero'
                    : focus.level === 'commissions'
                      ? 'Tareas del equipo'
                      : focus.level === 'projects'
                        ? 'Tus comisiones están al día'
                        : context
                          ? 'Todo al día'
                          : 'Sin tareas asignadas'}
                {!satisfaction && focus.level === 'commissions' && (
                  <TeamTaskCount open={focus.teamOpen.length} total={focus.teamTasks.length} />
                )}
              </h2>
              {!satisfaction && personal && (
                <span className="desktop-open-count">
                  {personal ? focus.personalOpen.length : focus.commissionOpen.length} abiertas
                </span>
              )}
            </div>
            {satisfaction ? (
              <div className="desktop-all-clear">
                <Check size={34} />
                <h3>¡Tus tareas están al día!</h3>
                <p>Tarea completada</p>
              </div>
            ) : personal || focus.level === 'commissions' ? (
              <>
                {!personal && (
                  <p className="desktop-team-note">
                    Tus tareas están al día. Estas tareas pertenecen a tus comisiones.
                  </p>
                )}
                <div className="desktop-featured-tasks">
                  {focus.featured.map((t) => {
                    const c = cOf(t);
                    const mayComplete =
                      canManage(t.commissionId) ||
                      data.assignments.some((a) => a.taskId === t.id && a.userId === me!.id);
                    return (
                      <article className="desktop-featured-task" key={t.id}>
                        {c && <CIcon c={c} />}
                        <div className="desktop-featured-content">
                          <button className="desktop-task-title" onClick={() => openTask(t)}>
                            {t.title}
                          </button>
                          <p>
                            {c?.name} · {c && pOf(c)?.name}
                          </p>
                          <div className="desktop-task-meta">
                            <span className={overdue(t) ? 'late-text' : ''}>
                              <CalendarDays size={14} />
                              {date(t.due)}
                            </span>
                            <Badge task={t} />
                            {overdue(t) && <span className="badge overdue">Vencida</span>}
                          </div>
                          {t.status === 'blocked' && (
                            <p className="home-task-blocked">
                              {t.blockedReason || 'Abre la tarea para consultar el bloqueo.'}
                            </p>
                          )}
                        </div>
                        <div className="desktop-task-actions">
                          <div className="avatars">
                            {usersOf(t)
                              .slice(0, 3)
                              .map((u) => (
                                <Avatar key={u.id} user={u} small />
                              ))}
                          </div>
                          {mayComplete && pOf(c)?.archived !== 'true' ? (
                            <HomeTaskAction
                              title={t.title}
                              status={t.status}
                              version={t.updatedAt}
                              disabled={pendingTasks.has(t.id) || homeQueue.has(t.id)}
                              queued={homeQueue.has(t.id)}
                              onStart={() => void taskStatus(t, 'in_progress', undefined, true)}
                              onFinish={() => void taskStatus(t, 'done', undefined, true)}
                            />
                          ) : (
                            <button className="text-link" onClick={() => openTask(t)}>
                              Ver tarea
                              <ChevronRight size={16} />
                            </button>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
                {!personal && (
                  <button
                    className="text-link desktop-full-list"
                    onClick={() => navigate('commissions')}
                  >
                    Ver mis comisiones <ChevronRight size={17} />
                  </button>
                )}
              </>
            ) : focus.level === 'projects' ? (
              <div className="desktop-authorized-projects">
                {focus.projects.slice(0, 2).map((camp) => (
                  <section key={camp.id}>
                    <ProjectOverview project={camp} />
                    <button className="text-link" onClick={() => navigate('project', camp.id)}>
                      Ver proyecto
                      <ChevronRight size={16} />
                    </button>
                  </section>
                ))}
              </div>
            ) : (
              <div className="desktop-all-clear">
                <Check size={34} />
                <h3>{context ? 'No hay tareas pendientes' : 'Tu trabajo aparecerá aquí'}</h3>
                <p>
                  {context
                    ? 'Tus comisiones y proyectos están al día.'
                    : 'Aquí verás tus tareas y comisiones cuando te añadan al equipo.'}
                </p>
                {context && (
                  <div className="desktop-clear-stats">
                    <span>
                      <strong>
                        {
                          (manage ? focusData.tasks : focus.personal).filter(
                            (t) => t.status === 'done',
                          ).length
                        }
                      </strong>
                      {manage ? 'tareas terminadas' : 'tus tareas terminadas'}
                    </span>
                    <span>
                      <strong>{ownCommissions.length}</strong>comisiones al día
                    </span>
                  </div>
                )}
                <button
                  className="text-link"
                  onClick={() => {
                    navigate(context ? 'tasks' : 'projects');
                    if (context) setFilter('done');
                  }}
                >
                  {context ? 'Ver tareas terminadas' : 'Ver proyectos'}
                  <ChevronRight size={16} />
                </button>
              </div>
            )}
          </section>
          {groupEvaluationsEnabled && (
            <section className="desktop-priority desktop-evaluations" aria-label="Evaluaciones">
              <button type="button" className="primary" onClick={() => openEvaluations()}>
                Mis evaluaciones
              </button>
            </section>
          )}
          </div>
          <aside className="desktop-home-context">
            <div className="section-heading">
              <h2>{manage ? 'Proyectos' : 'Mis comisiones'}</h2>
              <button
                className="text-link"
                onClick={() => navigate(manage ? 'projects' : 'commissions')}
              >
                Ver todos
                <ChevronRight size={16} />
              </button>
            </div>
            {manage
              ? data.projects
                  .filter((p) => !project || p.id === project)
                  .map((p) => {
                    const tasks = focusData.tasks.filter((t) => cOf(t)?.projectId === p.id);
                    const cs = commissions.filter((c) => c.projectId === p.id);
                    return (
                      <section className="desktop-project-overview" key={p.id}>
                        <button onClick={() => navigate('project', p.id)}>
                          <span className="desktop-project-symbol">
                            {p.type === 'camp' ? <Tent size={27} /> : <CalendarDays size={27} />}
                          </span>
                          <span>
                            <strong>{p.name}</strong>
                            <small>
                              {date(p.starts)} – {date(p.ends)} · {cs.length}{' '}
                              {cs.length === 1 ? 'comisión' : 'comisiones'}
                            </small>
                          </span>
                        </button>
                        {bar(tasks)}
                        <div className="desktop-project-open">
                          <span>{tasks.filter((t) => t.status !== 'done').length} abiertas</span>
                          {tasks.some(overdue) && (
                            <span className="late-text">
                              {tasks.filter(overdue).length} vencidas
                            </span>
                          )}
                        </div>
                      </section>
                    );
                  })
              : ownCommissions.slice(0, 4).map((c) => (
                  <button
                    className="desktop-own-commission"
                    key={c.id}
                    onClick={() => navigate('commission', c.projectId, c.id)}
                  >
                    <CIcon c={c} />
                    <span>
                      <strong>{c.name}</strong>
                      <small>{pOf(c)?.name}</small>
                    </span>
                    <ChevronRight size={16} />
                  </button>
                ))}
            {(manage ? !data.projects.length : !ownCommissions.length) && (
              <p className="muted">
                {manage
                  ? 'Todavía no hay proyectos.'
                  : 'Tus comisiones aparecerán aquí cuando te añadan.'}
              </p>
            )}
          </aside>
        </div>
        {manage && attention.length > 0 && (
          <section className="desktop-attention">
            <div className="section-heading">
              <h2>Necesitan atención</h2>
              <button className="text-link" onClick={() => navigate('alerts')}>
                Ver alertas
                <ChevronRight size={16} />
              </button>
            </div>
            <div className="desktop-commission-caption" aria-hidden="true">
              <span>Comisión</span>
              <span>Trabajo abierto</span>
              <span>Avance</span>
              <span>Personas</span>
              <span />
            </div>
            {commissionTable(attention)}
          </section>
        )}
      </section>
    );
  };
  if (boot)
    return (
      <div className="loading">
        <BananaLoader label="Cargando Bandarlog…" />
      </div>
    );
  if (bootError)
    return (
      <div className="forest-auth">
        <ForestHeader />
        <main className="forest-auth-main">
          <h1>No se pudo cargar Bandarlog</h1>
          <p role="alert" className="error">
            {bootError}
          </p>
          <button
            className="primary"
            onClick={() => {
              setBoot(true);
              void bootup();
            }}
          >
            Reintentar
          </button>
        </main>
      </div>
    );
  async function authenticated() {
    setBoot(true);
    setMe(null);
    setData(initial);
    dataRef.current = initial;
    setLoginToken('');
    const next = new URL(location.href);
    next.searchParams.delete('token');
    next.hash = '';
    next.searchParams.delete('email');
    next.searchParams.delete('auth_error');
    history.replaceState({}, '', next);
    await bootup();
  }
  if (!me || invitationAccess)
    return (
      <AuthScreen
        notice={reauthNotice}
        token={loginToken}
        development={development}
        onAuthenticated={authenticated}
        onToken={setLoginToken}
      />
    );
  if (me.onboardingCompletedAt === null) return <Onboarding user={me} onComplete={bootup} />;
  return (
    <FormState.Provider
      value={{
        data,
        me,
        view,
        project,
        commission,
        development,
        busy,
        canManage,
        scoped,
        usersOf,
        run,
        navigate,
        setAssignee,
        setTab,
        setView,
        setModal,
        setToast,
        setSelected,
        pOf,
      }}
    >
      <div className="app-shell" style={{
        '--mascot-primary': data.group?.colorPrimary,
        '--mascot-secondary': data.group?.colorSecondary,
      } as React.CSSProperties}>
        {welcome.origin && (
          <Suspense fallback={<div className="welcome-loading" role="status">Cargando presentación…</div>}>
            <WelcomePresentation
              origin={welcome.origin}
              group={data.group}
              evaluationsEnabled={groupEvaluationsEnabled}
              pending={welcome.pending}
              error={welcome.error}
              onClose={welcome.dismiss}
              canPrepare={Boolean(manage)}
              onChoice={async (choice) => {
                if (!(await welcome.record(choice))) return false;
                if (choice === 'choice_replay') return true;
                welcome.close();
                if (choice === 'choice_prepare') setOpenGuideFor(guideScope);
                navigate('home');
                return true;
              }}
            />
          </Suspense>
        )}
        <SyncStatus
          onSynced={syncHome}
          onPendingTasks={(tasks, count) => {
            setOfflinePending(count);
            const next =
              count && !tasks.length
                ? dataRef.current.tasks.map((t) => ({
                    id: t.id,
                    confirmedStatus: t.status === 'done' ? 'in_progress' : t.status,
                  }))
                : tasks;
            queuedTasksRef.current = next;
            setQueuedTasks((current) =>
              JSON.stringify(current) === JSON.stringify(next) ? current : next,
            );
          }}
        />
        <aside className={`sidebar ${sidebar ? 'open' : ''}`}>
          <button className="brand sidebar-brand" onClick={() => navigate('home')}>
            <img src="/brand-mark.webp" alt="" />
            Bandarlog
          </button>
          <nav>
            {[
              ['home', 'Inicio', Home],
              ['tasks', manage ? 'Tareas' : 'Mis tareas', ClipboardCheck],
              ['commissions', 'Comisiones', Users],
              ['projects', 'Proyectos', Flag],
              ...evaluationNav,
              ['people', 'Personas', UserRound],
              ['alerts', 'Alertas', Bell],
            ].map(([v, label, Icon]: any) => (
              <button
                key={v}
                onClick={() => navigate(v)}
                className={view === v || (v === 'home' && view === 'tutorial') ? 'active' : ''}
              >
                <Icon size={19} />
                {label}
                {v === 'alerts' && (
                  <b
                    className={
                      data.tasks.some((t) => overdue(t) || t.status === 'blocked')
                        ? 'nav-count'
                        : 'nav-count zero'
                    }
                  >
                    <AnimatedCounter
                      value={data.tasks.filter((t) => overdue(t) || t.status === 'blocked').length}
                    />
                  </b>
                )}
              </button>
            ))}
          </nav>

          <button className="sidebar-profile" onClick={() => navigate('profile')}>
            <Avatar user={me} />
            <span>
              <strong>{me.name}</strong>
              <small>
                {me.role === 'admin'
                  ? 'Administración'
                  : manage
                    ? 'Coordinación'
                    : data.members.some((m) => m.userId === me.id && m.role === 'responsible')
                      ? 'Responsable'
                      : 'Scouter'}
              </small>
            </span>
            <MoreHorizontal size={18} />
          </button>
        </aside>
        {sidebar && <div className="sidebar-backdrop" onClick={() => setSidebar(false)} />}
        <div className="workspace">
          <ForestHeader
            className="app-forest-header"
            effectsEnabled={forestEffects}
            underCanopy={!desktopCanopy && (
              view === 'home' && !showAdminPreview && !showGroupEvaluations && celebrationId !== undefined
                ? <MobileCompletionVine key={celebrationId} eventId={celebrationId} />
                : celebration
            )}
            avatar={<Avatar user={me} small />}
            onHome={() => navigate('home')}
            onProfile={() => navigate('profile')}
          />
          <header
            className={`topbar ${forestEffects ? 'with-forest-effects' : 'without-forest-effects'}`}
          >
            <BotanicalCanopy enabled={forestEffects} />
            {desktopCanopy && celebration}
            {desktopCanopy && view === 'home' && groupEvaluationsEnabled && !showGroupEvaluations &&
              !showAdminGuide && !showAdminPreview && (
                <Suspense fallback={null}>
                  <HomeEvaluationsEntry desktop key={me.id} onOpen={openEvaluations} />
                </Suspense>
              )}
            <div className="topbar-content">
              <button
                className="icon-button menu-toggle"
                aria-label="Abrir menú"
                onClick={() => setSidebar(!sidebar)}
              >
                <Menu size={22} />
              </button>
              <div className="breadcrumbs">
                <span>{data.group?.name || 'Tu grupo'}</span>
                <ChevronRight size={13} />
                <span>
                  {activeCommission?.name ||
                    activeProject?.name ||
                    (
                      {
                        tutorial: 'Tu primera misión',
                        home: 'Inicio',
                        tasks: manage ? 'Tareas' : 'Mis tareas',
                        commissions: 'Comisiones',
                        projects: 'Proyectos',
                        evaluations: 'Evaluaciones',
                        people: 'Personas',
                        alerts: 'Alertas',
                        profile: 'Mi perfil',
                        settings: 'Mi perfil',
                      } as Record<string, string>
                    )[view] ||
                    'Inicio'}
                </span>
              </div>
              <button className="mobile-brand" onClick={() => navigate('home')}>
                <img src="/brand-mark.webp" alt="" />
                Bandarlog
              </button>
              <div className="topbar-actions">
                <span className="today">
                  {new Date().toLocaleDateString('es-ES', {
                    timeZone: 'Europe/Madrid',
                    day: 'numeric',
                    month: 'long',
                  })}
                </span>
                <button
                  className="icon-button"
                  aria-label="Ver alertas"
                  onClick={() => navigate('alerts')}
                >
                  <Bell size={19} />
                  {data.tasks.some((t) => overdue(t) || t.status === 'blocked') && (
                    <i className="notification-dot" />
                  )}
                </button>
                <button
                  className="icon-button profile-button"
                  aria-label="Mi perfil"
                  onClick={() => navigate('profile')}
                >
                  <Avatar user={me} small />
                </button>
              </div>
            </div>
          </header>
          <main className="main">
            <div className="mobile-page-title">
              {
                (
                  {
                    home: 'Inicio',
                    tasks: 'Mis tareas',
                    commissions: 'Comisiones',
                    profile: 'Mi perfil',
                    alerts: 'Alertas',
                  } as any
                )[view]
              }
            </div>
            {error && !modal && !selected && (
              <div className="error" role="alert">
                {error}
                <button aria-label="Cerrar error" onClick={() => setError('')}>
                  <X size={16} />
                </button>
              </div>
            )}
            {view === 'home' && showAdminPreview && me && (
              <AdminGuidePreview
                key={me.id}
                data={data}
                user={me}
                onExit={dismissAdminPreview}
                onCelebrate={celebrateWithVine}
              />
            )}
            {view === 'home' && showAdminGuide && (
              <AdminSetupGuide
                data={data}
                onSettings={() => navigate('profile')}
                onProject={() => {
                  navigate('projects');
                  setModal('project');
                }}
                onCommission={() => {
                  navigate('commissions');
                  setModal('commission');
                }}
                onInvite={() => {
                  navigate('people');
                  setModal('invite');
                }}
                onTask={() => {
                  navigate('tasks');
                  setModal('task');
                }}
                onPractice={() => {
                  setRestartTutorial(false);
                  navigate('tutorial');
                }}
                onFinish={async (completed) => {
                  if (!(await welcome.record(completed ? 'guide_completed' : 'guide_skipped'))) return false;
                  setOpenGuideFor('');
                  if (completed) celebrateWithVine();
                  return true;
                }}
              />
            )}
            {view === 'tutorial' &&
              (tutorial.progress ? (
                <TutorialMission
                  hapticsEnabled={forestEffects}
                  tutorial={tutorial}
                  restart={restartTutorial}
                  onBack={() => navigate('home')}
                />
              ) : (
                <section className="panel">
                  <h1>Tu primera misión</h1>
                  <p>{tutorial.error || 'Cargando misión…'}</p>
                  {tutorial.error && (
                    <button className="secondary" onClick={() => void tutorial.reload()}>
                      Reintentar
                    </button>
                  )}
                </section>
              ))}
            {view === 'home' && !showAdminPreview && !showGroupEvaluations && (
              <>
                {desktopHomeHeading()}
                <div className="home-notices">
                  {welcomeEligible && invitation === 'welcome' && (
                    <HomeNotice
                      ref={adoptionNoticeRef}
                      className="welcome-invitation"
                      aria-labelledby="welcome-invitation-title"
                    >
                      <h2 id="welcome-invitation-title">¡Descubre Bandarlog en 2 minutos!</h2>
                      <div className="home-notice-actions">
                        <button
                          type="button"
                          className="primary"
                          disabled={welcome.pending}
                          onClick={(event) => welcome.open('home', event)}
                        >
                          Ver presentación
                        </button>
                        <button type="button" className="secondary" disabled={welcome.pending} onClick={welcome.skip}>
                          Ahora no
                        </button>
                      </div>
                      {welcome.error && !welcome.origin && <p role="alert">{welcome.error}</p>}
                    </HomeNotice>
                  )}
                  {welcomeEligible && ['guide', 'prepare', 'resume'].includes(invitation ?? '') && (
                    <HomeNotice ref={adoptionNoticeRef} aria-labelledby="adoption-prepare-title">
                      {invitation === 'prepare' && <NeckerchiefMascot kind="wave" className="adoption-preparation-mascot" />}
                      <h2 id="adoption-prepare-title">
                        {invitation === 'prepare' ? '¿Empezamos la aventura?' : 'Puesta en marcha del grupo'}
                      </h2>
                      <p>Cuando estéis preparadxs, os ayudamos a poner en marcha vuestro grupo.</p>
                      <div className="home-notice-actions">
                        <button type="button" className="primary" disabled={welcome.pending}
                          onClick={() => void startAdoptionGuide(invitation === 'resume' ? 'guide_resumed' : 'guide_started')}>
                          {invitation === 'resume' ? 'Continuar la guía' : 'Preparar mi grupo'}
                        </button>
                        {invitation === 'prepare' && <button type="button" className="secondary"
                          disabled={welcome.pending} onClick={(event) => welcome.open('profile', event)}>
                          Volver a ver la bienvenida
                        </button>}
                        <button type="button" className="secondary" disabled={welcome.pending}
                          onClick={() => void welcome.record(invitation === 'prepare' ? 'preparation_dismissed' : 'guide_skipped')}>
                          Ahora no
                        </button>
                      </div>
                      {welcome.error && <p role="alert">{welcome.error}</p>}
                    </HomeNotice>
                  )}
                  {welcomeEligible && !manage && missionNotice && <TutorialInvitation
                    tutorial={tutorial}
                    onStart={() => {
                      setRestartTutorial(false);
                      navigate('tutorial');
                    }}
                  />}
                  {!showAdminGuide && !missionNotice && !['welcome', 'guide', 'prepare', 'resume'].includes(invitation ?? '') && (
                    <DeviceNotifications userId={me.id} backgroundOnly />
                  )}
                  {!showAdminGuide && productCampaignsEnabled && (
                    <Suspense fallback={null}>
                      <ProductSurvey key={me.id} />
                    </Suspense>
                  )}
                </div>
                <div className="desktop-home">{desktopHome()}</div>
                <div className="mobile-only">
                  <MobileHome
                    data={homeData}
                    me={me}
                    holding={satisfaction}
                    pending={pendingTasks}
                    onOpen={openTask}
                    onComplete={(t) => void taskStatus(t, 'done', undefined, true)}
                    onStart={(t) => void taskStatus(t, 'in_progress', undefined, true)}
                    queued={homeQueue}
                    canManage={canManage}
                    navigate={navigate}
                    evaluations={groupEvaluationsEnabled && !desktopCanopy ? (
                      <Suspense fallback={null}>
                        <HomeEvaluationsEntry key={me.id} onOpen={openEvaluations} />
                      </Suspense>
                    ) : undefined}
                  />
                  {groupEvaluationsEnabled && !desktopCanopy && (
                    <div className="mobile-evaluation-footer">
                      <button type="button" className="primary" onClick={() => openEvaluations()}>
                        Mis evaluaciones
                      </button>
                    </div>
                  )}
                </div>
              </>
            )}
            {showGroupEvaluations && !showEvaluationTemplates && (
              <Suspense fallback={<p role="status">Cargando evaluaciones…</p>}>
                <GroupEvaluations
                  key={me.id}
                  initialId={initialEvaluationId}
                  onBack={() => setGroupEvaluationsOpen(false)}
                  onTemplates={manage && evaluationTemplatesEnabled ? () => {
                    setInitialEvaluationId(undefined);
                    setEvaluationTemplatesOpen(true);
                  } : undefined}
                />
              </Suspense>
            )}
            {['tasks', 'alerts'].includes(view) && (
              <>
                <div className="page-heading">
                  <div>
                    <h1>
                      {view === 'alerts' ? (
                        'Lo que necesita atención'
                      ) : manage ? (
                        <>
                          <span className="desktop-only">Todas las tareas</span>
                          <span className="mobile-only">Mis tareas</span>
                        </>
                      ) : (
                        'Mis tareas'
                      )}
                    </h1>
                    <p>
                      {view === 'alerts' ? 'Vencimientos y bloqueos para resolver en equipo.' : ''}
                    </p>
                  </div>
                  {(manage ||
                    data.members.some((m) => m.userId === me.id && m.role === 'responsible')) && (
                    <button className="primary" onClick={() => setModal('task')}>
                      <Plus size={18} /> Nueva tarea
                    </button>
                  )}
                </div>
                {view === 'tasks' && (
                  <div className="mobile-only">
                    <TaskSummary tasks={myTasks} />
                  </div>
                )}
                <section className="panel">
                  {filters()}
                  {taskTable(shown)}
                </section>
              </>
            )}
            {view === 'evaluations' && !showEvaluationTemplates && (
              <p role="alert">La gestión de evaluaciones no está disponible para esta cuenta.</p>
            )}
            {showEvaluationTemplates && (
              <Suspense fallback={<p role="status">Cargando plantillas…</p>}>
                <EvaluationTemplates
                  key={guideScope + ':' + (evaluationOrigin ?? '')}
                  initialResultId={evaluationOrigin}
                  closingProjectId={evaluationClosingProject}
                  commissions={data.commissions}
                  memberships={data.members}
                  projectMemberships={data.projectMembers}
                  canPublish={groupEvaluationsEnabled}
                  canViewIndividuals={manage} onNavigate={(id)=>navigate('evaluations','','',id)}
                  people={data.users}
                  group={data.group}
                  projects={data.projects}
                  onOpenTask={setSelected}
                  onCreateAction={(action) => { setEvaluationAction(action); setModal('evaluation-action'); }}
                  onClosed={() => { void load().catch(() => {}); }}
                  backLabel={showGroupEvaluations ? 'Volver a Mis evaluaciones' : undefined}
                  onBack={() => {
                    if(view==='evaluations') navigate('evaluations'); else if (evaluationClosingProject) navigate('project', evaluationClosingProject);
                    else {
                      setEvaluationTemplatesOpen(false);
                      setEvaluationOrigin(null);
                    }
                  }}
                />
              </Suspense>
            )}
            {view === 'projects' && !showEvaluationTemplates && (
              <>
                <div className="page-heading projects-page-heading">
                  <h1>Proyectos</h1>
                  {manage && (
                    <div className="projects-heading-actions">
                      <button className="primary" onClick={() => setModal('project')}>
                        <Plus size={18} aria-hidden="true" /> Nuevo proyecto
                      </button>

                    </div>
                  )}
                </div>
                <label className="project-kind-filter">
                  Tipo de proyecto
                  <Select
                    aria-label="Filtrar proyectos por tipo"
                    value={projectKindFilter}
                    onChange={(e) => setProjectKindFilter(e.target.value)}
                  >
                    <option value="all">Todos los tipos</option>
                    {projectTypes.map((type) => (
                      <option key={type.id} value={type.id}>
                        {type.name}
                      </option>
                    ))}
                  </Select>
                </label>
                <div className="project-grid">
                  {data.projects
                    .filter(
                      (p) =>
                        projectKindFilter === 'all' || projectType(p.type) === projectKindFilter,
                    )
                    .map((p) => (
                      <button
                        className="panel project-card"
                        key={p.id}
                        onClick={() => navigate('project', p.id)}
                      >
                        <span className="project-art" data-project-icon-color={p.iconColor ?? undefined}>
                          {projectType(p.type) === 'camp' ? (
                            <Tent size={54} />
                          ) : (
                            <CalendarDays size={54} />
                          )}
                          <Leaf size={22} />
                        </span>
                        <h2>{p.name}</h2>
                        <p>
                          {date(p.starts)} – {date(p.ends)}
                          {' · '}
                          {projectTypeName(p.type)}
                          {p.archived === 'true' ? ' · Archivado' : ''}
                        </p>
                        {bar(data.tasks.filter((t) => cOf(t)?.projectId === p.id))}
                        <span className="project-bottom">
                          {data.commissions.filter((c) => c.projectId === p.id).length} comisiones{' '}
                          <ChevronRight size={16} />
                        </span>
                      </button>
                    ))}
                </div>
                {!data.projects.some(
                  (p) => projectKindFilter === 'all' || projectType(p.type) === projectKindFilter,
                ) && (
                  <Empty
                    text={
                      data.projects.length ? 'No hay proyectos de este tipo' : 'No hay proyectos'
                    }
                    sub="Los proyectos organizan sus comisiones, personas y tareas."
                  />
                )}
              </>
            )}
            {view === 'commissions' && (
              <>
                <div className="page-heading">
                  <div>
                    <h1>Comisiones</h1>
                    <p></p>
                  </div>
                  {manage && (
                    <button className="primary" onClick={() => setModal('commission')}>
                      <Plus size={18} /> Nueva comisión
                    </button>
                  )}
                </div>
                <div className="filter-tabs project-tabs desktop-only">
                  <button className={!project ? 'active' : ''} onClick={() => setProject('')}>
                    Todas
                  </button>
                  {data.projects.map((p) => (
                    <button
                      key={p.id}
                      className={project === p.id ? 'active' : ''}
                      onClick={() => setProject(p.id)}
                    >
                      {p.name}
                    </button>
                  ))}
                </div>
                <div className="mobile-only mobile-commission-groups">
                  {data.projects
                    .filter((p) => !project || p.id === project)
                    .map((p) => {
                      const commissions = data.commissions.filter((c) => c.projectId === p.id);
                      return commissions.length ? (
                        <section key={p.id}>
                          <h2>
                            <ProjectIdentity project={p} />
                          </h2>
                          {commissionTable(commissions)}
                        </section>
                      ) : null;
                    })}
                </div>
                {!data.commissions.some((c) => !project || c.projectId === project) && (
                  <div className="mobile-only">
                    <MobileEmpty
                      title="Sin comisiones en esta vista"
                      detail={
                        manage
                          ? 'Crea una comisión o selecciona otro proyecto.'
                          : 'Tus comisiones aparecerán aquí cuando te añadan.'
                      }
                    />
                  </div>
                )}
                <div className="desktop-only desktop-commission-groups">
                  {data.projects
                    .filter((p) => !project || p.id === project)
                    .map((p) => {
                      const cs = data.commissions.filter((c) => c.projectId === p.id);
                      return cs.length ? (
                        <section className="desktop-commission-group" key={p.id}>
                          <div className="section-heading">
                            <h2>{p.name}</h2>
                            <span className="muted">
                              {cs.length} {cs.length === 1 ? 'comisión' : 'comisiones'}
                            </span>
                          </div>
                          <div className="desktop-commission-caption" aria-hidden="true">
                            <span>Comisión</span>
                            <span>Trabajo abierto</span>
                            <span>Avance</span>
                            <span>Personas</span>
                            <span />
                          </div>
                          {commissionTable(cs)}
                        </section>
                      ) : null;
                    })}
                  {!data.commissions.some((c) => !project || c.projectId === project) && (
                    <Empty
                      text="Todavía no hay comisiones"
                      sub={
                        manage
                          ? 'Crea una comisión y elige quién se encargará de sus tareas.'
                          : 'Tus comisiones aparecerán aquí cuando te añadan.'
                      }
                    />
                  )}
                </div>
              </>
            )}
            {view === 'project' && activeProject && (
              <>
                <button className="back text-link" onClick={() => navigate('projects')}>
                  <ArrowLeft size={16} /> Volver a proyectos
                </button>
                <div className="project-banner">
                  <span className="project-art" data-project-icon-color={activeProject.iconColor ?? undefined}>
                    {projectType(activeProject.type) === 'camp' ? (
                      <Tent size={58} />
                    ) : (
                      <CalendarDays size={58} />
                    )}
                  </span>
                  <div>
                    <span className="eyebrow">
                      {projectTypeName(activeProject.type)}{' '}
                      {activeProject.archived === 'true' ? '· ARCHIVADO' : ''}
                    </span>
                    <h1>{activeProject.name}</h1>
                    <p>
                      {date(activeProject.starts)} – {date(activeProject.ends)}
                    </p>
                  </div>
                  {manage && (
                    <EntitySettings key={activeProject.id} label="Ajustes del proyecto">
                      {activeProject.archived !== 'true' && (
                        <>
                          <label>
                            Tipo (opcional)
                            <Select
                              aria-label="Tipo de proyecto"
                              value={projectType(activeProject.type)}
                              disabled={busy}
                              onChange={(e) =>
                                void run(async () => {
                                  await api(`/projects/${project}`, 'PATCH', {
                                    type: e.target.value,
                                  });
                                })
                              }
                            >
                              {projectTypes.map((type) => (
                                <option key={type.id} value={type.id}>
                                  {type.name}
                                </option>
                              ))}
                            </Select>
                          </label>
                          <label>
                            Color del icono
                            <Select
                              aria-label="Color del icono"
                              value={activeProject.iconColor ?? ''}
                              disabled={busy}
                              onChange={(event) => {
                                const iconColor = event.target.value || null;
                                void run(async () => {
                                  await api(`/projects/${project}`, 'PATCH', { iconColor });
                                }, 'Color del icono actualizado');
                              }}
                            >
                              <option value="">Por defecto</option>
                              {projectIconColors.map((color) => (
                                <option key={color} value={color}>
                                  {projectIconColorNames[color]}
                                </option>
                              ))}
                            </Select>
                          </label>
                          <label className="project-artwork-theme">
                            Colección de iconos
                            <Select
                              value={activeProject.artworkTheme || 'scout'}
                              disabled={
                                busy || inferArtworkTheme(activeProject.name) === 'christmas'
                              }
                              onChange={(event) =>
                                void run(async () => {
                                  await api(`/projects/${project}`, 'PATCH', {
                                    artworkTheme: event.target.value,
                                  });
                                }, 'Colección actualizada')
                              }
                            >
                              {artworkThemes.map((theme) => (
                                <option key={theme.id} value={theme.id}>
                                  {theme.name}
                                </option>
                              ))}
                            </Select>
                            <span className="hint">
                              Se aplica a todas las comisiones de este proyecto.
                            </span>
                          </label>
                        </>
                      )}
                      {groupEvaluationsEnabled ? (
                        <ProjectLifecycle projectId={activeProject.id} refresh={run}
                          onEvaluate={evaluationTemplatesEnabled ? () => {
                            navigate('projects');
                            setEvaluationClosingProject(activeProject.id);
                            setEvaluationTemplatesOpen(true);
                          } : undefined} />
                      ) : (
                        <button
                          className="text-link archive"
                          onClick={() =>
                            void run(async () => {
                              await api(`/projects/${project}`, 'PATCH', {
                                archived: activeProject.archived !== 'true',
                              });
                            })
                          }
                        >
                          <Archive size={16} />
                          {activeProject.archived === 'true'
                            ? 'Restaurar proyecto'
                            : 'Archivar proyecto conservando el historial'}
                        </button>
                      )}
                    </EntitySettings>
                  )}
                </div>
                <div className="page-tabs">
                  {[
                    ['tasks', 'Resumen'],
                    ['commissions', 'Comisiones'],
                    ['taskList', 'Tareas'],
                    ['people', 'Personas'],
                  ].map(([v, label]) => (
                    <button key={v} className={tab === v ? 'active' : ''} onClick={() => setTab(v)}>
                      {label}
                    </button>
                  ))}
                </div>
                {tab === 'tasks' && desktopProjectMap && (
                  <Suspense
                    fallback={
                      <section className="panel" role="status">
                        Cargando mapa…
                      </section>
                    }
                  >
                    <ProjectMap
                      key={activeProject.id}
                      project={activeProject}
                      data={data}
                      commissionIcon={(c) => <CIcon c={c} />}
                      openTask={openTask}
                      taskPeople={taskUsers}
                      taskDialogOpen={Boolean(selected)}
                      pendingTaskIds={homeQueue}
                      taskActions={(task) => ({
                        canAct: canActOnTask(task),
                        busy,
                        error,
                        queued: homeQueue.has(task.id),
                        run,
                        changeStatus: (task, status, reason) =>
                          taskStatus(task, status, reason, false, true),
                      })}
                    />
                  </Suspense>
                )}
                {tab === 'tasks' && !desktopProjectMap && (
                  <>
                    {projectSummariesOf(data).find((camp) => camp.id === project) && (
                      <section className="mobile-only project-overview-panel">
                        <h2>Avance del proyecto</h2>
                        <ProjectOverview
                          project={projectSummariesOf(data).find((camp) => camp.id === project)!}
                        />
                      </section>
                    )}
                    {!manage && <h2 className="mobile-only">Tareas de tus comisiones</h2>}
                    <div
                      className={
                        manage && projectSummariesOf(data).some((camp) => camp.id === project)
                          ? 'desktop-only'
                          : ''
                      }
                    >
                      <div className="mobile-only">{metricCards(scoped)}</div>
                      {desktopSummary(scoped)}
                      <section className="panel general-progress mobile-only">
                        <strong>Progreso general</strong>
                        {bar(scoped)}
                      </section>
                    </div>
                    <section className="panel">
                      <div className="section-heading">
                        <h2>Comisiones</h2>
                        {manage && (
                          <button className="text-link" onClick={() => setModal('commission')}>
                            <Plus size={16} /> Nueva comisión
                          </button>
                        )}
                      </div>
                      {commissionTable(data.commissions.filter((c) => c.projectId === project))}
                    </section>
                  </>
                )}
                {tab === 'commissions' && (
                  <section className="panel">
                    {manage && (
                      <button className="primary" onClick={() => setModal('commission')}>
                        <Plus size={16} /> Nueva comisión
                      </button>
                    )}
                    {commissionTable(data.commissions.filter((c) => c.projectId === project))}
                  </section>
                )}
                {tab === 'taskList' && (
                  <section className="panel">
                    {manage && (
                      <button className="primary" onClick={() => setModal('task')}>
                        Nueva tarea
                      </button>
                    )}
                    {filters()}
                    {taskTable(shown)}
                  </section>
                )}
                {tab === 'people' && <People />}
              </>
            )}
            {view === 'commission' && !activeCommission && (
              <>
                <Empty
                  text="Comisión no disponible"
                  sub="Puede haberse eliminado o no tener acceso."
                />
                <button className="secondary" onClick={() => navigate('commissions')}>
                  Ver comisiones
                </button>
              </>
            )}
            {view === 'commission' && activeCommission && (
              <>
                <button className="back text-link" onClick={() => navigate('commissions')}>
                  <ArrowLeft size={16} /> Comisiones
                </button>
                <section className="commission-banner">
                  <CIcon c={activeCommission} />
                  <div>
                    <h1>{activeCommission.name}</h1>
                    <p>{activeProject?.name}</p>
                    {bar(scoped)}
                  </div>
                  <div className="banner-actions">
                    {canManage(commission) && activeProject?.archived !== 'true' && (
                      <>
                        <button className="primary" onClick={() => setModal('task')}>
                          <Plus size={16} /> Nueva tarea
                        </button>
                        <button className="secondary" onClick={() => setModal('members')}>
                          <Users size={16} /> Añadir personas
                        </button>
                      </>
                    )}
                  </div>
                  {canManage(commission) && activeProject?.archived !== 'true' && (
                    <EntitySettings key={activeCommission.id} label="Ajustes de la comisión">
                      <CommissionSettings
                        commission={activeCommission}
                        busy={busy}
                        run={run}
                        onDeleted={() => navigate('project', activeCommission.projectId)}
                      />
                      {!activeCommission.artworkLocked && (
                        <button
                          className="text-link artwork-retry"
                          onClick={(event) => {
                            event.currentTarget.closest<HTMLElement>('[popover]')?.hidePopover();
                            setModal('artwork');
                          }}
                        >
                          Elegir icono
                        </button>
                      )}
                    </EntitySettings>
                  )}
                </section>
                {canManage(commission) && desktopSummary(scoped)}
                {canManage(commission) && (
                  <section
                    className="commission-summary mobile-only"
                    aria-label="Panel de Responsable"
                  >
                    <div className="section-heading">
                      <div>
                        <h2>Panel de Responsable</h2>
                        <p className="hint">
                          Progreso, plazos y bloqueos de esta comisión. Pulsa un indicador para
                          filtrar sus tareas.
                        </p>
                      </div>
                    </div>
                    {metricCards(scoped)}
                    <section className="panel general-progress">
                      <strong>Progreso de la comisión</strong>
                      {bar(scoped)}
                    </section>
                    {(scoped.some(overdue) || scoped.some((task) => task.status === 'blocked')) && (
                      <div className="responsible-attention">
                        <button
                          className="secondary"
                          onClick={() => {
                            setTab('tasks');
                            setFilter('overdue');
                          }}
                        >
                          Revisar tareas vencidas
                        </button>
                        <button
                          className="secondary"
                          onClick={() => {
                            setTab('tasks');
                            setFilter('blocked');
                          }}
                        >
                          Resolver bloqueos
                        </button>
                      </div>
                    )}
                  </section>
                )}
                <section className="panel commission-work">
                  <div className="page-tabs">
                    {[
                      ['tasks', 'Tareas'],
                      ['people', 'Personas'],
                      ['activity', 'Actividad'],
                    ].map(([v, label]) => (
                      <button
                        key={v}
                        className={tab === v ? 'active' : ''}
                        onClick={() => setTab(v)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  {tab === 'tasks' && (
                    <>
                      {filters()}
                      {taskTable(shown)}
                    </>
                  )}
                  {tab === 'people' && <People />}
                  {tab === 'activity' && (
                    <div className="activity-list">
                      <PagedActivity
                        initial={data.activity.filter((a) => scoped.some((t) => t.id === a.taskId))}
                        commissionId={commission}
                        revision={data}
                      >
                        {(a) => (
                          <article key={a.id}>
                            <Avatar user={data.users.find((u) => u.id === a.userId)} small />
                            <div>
                              <strong>{data.users.find((u) => u.id === a.userId)?.name}</strong>
                              <p>{a.body}</p>
                              <small>
                                {data.tasks.find((t) => t.id === a.taskId)?.title} ·{' '}
                                {date(a.createdAt, true)}
                              </small>
                            </div>
                          </article>
                        )}
                      </PagedActivity>
                    </div>
                  )}
                </section>
              </>
            )}
            {view === 'people' && (
              <>
                <div className="page-heading">
                  <div>
                    <h1>Personas</h1>
                    <p></p>
                  </div>
                </div>
                <People />
              </>
            )}
            {['profile', 'settings'].includes(view) && (
              <>
                <div className="page-heading">
                  <div>
                    <h1>{view === 'settings' ? 'Ajustes' : 'Mi perfil'}</h1>
                    <p></p>
                  </div>
                </div>
                <ProfilePanel
                  calendarSyncEnabled={calendarSyncEnabled}
                  productFeedbackEnabled={productFeedbackEnabled && view === 'profile'}
                  group={data.group}
                  user={me}
                  onViewPresentation={(event) => welcome.open('profile', event)}
                  onReplayTutorial={() => {
                    setRestartTutorial(true);
                    navigate('tutorial');
                  }}
                  onPreviewAdminGuide={previewAvailable ? reopenAdminPreview : undefined}
                  onReplayAdminGuide={manage ? () => {
                    void startAdoptionGuide(welcome.adoption?.events.guide_started ? 'guide_repeated' : 'guide_started');
                  } : undefined}
                  busy={busy}
                  run={run}
                  onSaved={setMe}
                  onLogout={async () => {
                    if (
                      (await offline.status()).pending &&
                      !window.confirm(
                        'Hay cambios sin sincronizar. Puedes cancelar y sincronizarlos antes de salir. ¿Cerrar sesión y descartar los cambios de este dispositivo?',
                      )
                    )
                      return;
                    const subscription = await (
                      await navigator.serviceWorker?.getRegistration()
                    )?.pushManager.getSubscription();
                    if (subscription) {
                      await api('/push/subscriptions', 'DELETE', {
                        endpoint: subscription.endpoint,
                      });
                      await subscription.unsubscribe();
                    }
                    await api('/logout', 'POST');
                    await clearOffline();
                    setCSRF('');
                    setCelebrations([]);
                    setMe(null);
                    setData(initial);
                  }}
                />
                {development && (
                  <section className="panel development-panel">
                    <h2>Entorno de desarrollo</h2>
                    <p>Consulta los mensajes y su estado de envío.</p>
                    <button
                      className="secondary"
                      onClick={async () => {
                        setOutbox(await api('/dev/mail'));
                        setModal('mail');
                      }}
                    >
                      <Mail size={16} /> Ver correos de prueba
                    </button>
                  </section>
                )}
              </>
            )}
          </main>
        </div>
        <nav className="bottom-nav" aria-label="Navegación principal">
          {[
            ['home', 'Inicio', Home],
            ['tasks', 'Mis tareas', ClipboardCheck],
            ['projects', 'Proyectos', Flag],
              ...evaluationNav,
            ['commissions', 'Comisiones', Users],
          ].map(([v, label, Icon]: any) => {
            const active =
              view === v ||
              (v === 'home' && view === 'tutorial') ||
              (v === 'projects' && view === 'project') ||
              (v === 'commissions' && ['commission', 'people'].includes(view));
            return (
              <button
                key={v}
                className={active ? 'active' : ''}
                aria-label={v==="evaluations"?"Evaluaciones":undefined} aria-current={active ? 'page' : undefined}
                onClick={() => navigate(v)}
              >
                <Icon size={21} aria-hidden="true" />
                <span>{v==='evaluations'?<><span className='eval-short'>Evaluar</span><span className='eval-full'>Evaluaciones</span></>:label}</span>
              </button>
            );
          })}
        </nav>
        {busy && operations.current > homeOperations.current && (
          <div className="operation-loading">
            <BananaLoader compact label="Guardando…" />
          </div>
        )}
        {undo && (
          <div className="undo-toast" role="status">
            <span>
              {undo.kind === 'start'
                ? 'Tarea en curso'
                : undo.last
                  ? '¡Tus tareas están al día!'
                  : 'Tarea completada'}
            </span>
            <button disabled={busy} onClick={() => void undoCompletion()}>
              Deshacer
            </button>
            <button aria-label="Cerrar confirmación" onClick={() => setUndo(null)}>
              <X size={16} />
            </button>
          </div>
        )}
        {toast && !selected && (
          <div className="toast" role="status">
            <Check size={19} />
            {toast}
          </div>
        )}
        {selected && (
          <Dialog title="Detalle de tarea" onClose={closeTask} side>
            {detail ? (
              <>
                <button className="text-link back" onClick={closeTask}>
                  <ArrowLeft size={16} /> Volver
                </button>
                <div className="detail-heading">
                  <h2>{detail.title}</h2>
                  {overdue(detail) && <span className="badge overdue">Vencida</span>}
                  {canManage(detail.commissionId) && pOf(cOf(detail))?.archived !== 'true' && (
                    <EntitySettings key={detail.id} label="Ajustes de la tarea">
                      <div className="task-management">
                        {' '}
                        {canManage(detail.commissionId) &&
                          pOf(cOf(detail))?.archived !== 'true' && (
                            <TaskEditor
                              key={detail.id}
                              task={detail}
                              members={[
                                ...new Map(
                                  [
                                    ...data.members
                                      .filter((m) => m.commissionId === detail.commissionId)
                                      .map((m) => data.users.find((u) => u.id === m.userId)!),
                                    ...usersOf(detail),
                                  ]
                                    .filter(Boolean)
                                    .map((user) => [user.id, user]),
                                ).values(),
                              ]}
                              responsibleIds={usersOf(detail).map((u) => u.id)}
                              busy={busy}
                              run={run}
                            />
                          )}
                        <button
                          type="button"
                          className="settings-delete-action danger"
                          disabled={busy}
                          onClick={() =>
                            void run(async () => {
                              await api(`/tasks/${detail.id}`, 'DELETE');
                              setSelected('');
                            }, 'Tarea eliminada')
                          }
                        >
                          <Trash2 size={18} aria-hidden="true" /> Eliminar tarea
                        </button>
                      </div>{' '}
                    </EntitySettings>
                  )}
                </div>
                <p className="muted">
                  {cOf(detail)?.name} · {pOf(cOf(detail))?.name}
                </p>
                {error && (
                  <div className="error" role="alert">
                    {error}
                  </div>
                )}
                {toast && (
                  <p className="inline-notice" role="status">
                    {toast}
                  </p>
                )}
                <dl className="detail-fields">
                  <div>
                    <dt>
                      <CalendarDays size={17} />
                      Fecha límite
                    </dt>
                    <dd className={overdue(detail) ? 'late-text' : ''}>{date(detail.due)}</dd>
                  </div>
                  <div>
                    <dt>
                      <Users size={17} />
                      Responsables
                    </dt>
                    <dd>
                      <div className="avatars">
                        {usersOf(detail).map((u) => (
                          <Avatar key={u.id} user={u} small />
                        ))}
                      </div>
                      <small>
                        {usersOf(detail)
                          .map((u) => u.name)
                          .join(', ') || 'Sin responsables'}
                      </small>
                    </dd>
                  </div>
                  <div>
                    <dt>
                      <ClipboardCheck size={17} />
                      Estado
                    </dt>
                    <dd>
                      <Badge task={detail} />
                    </dd>
                  </div>
                </dl>
                <h3>Descripción</h3>
                <p className="description">{detail.description || 'Sin descripción.'}</p>
                {manage && groupEvaluationsEnabled && evaluationTemplatesEnabled && (
                  <TaskEvaluationOrigin key={'evaluation-' + detail.id} taskId={detail.id} onOpen={(evaluationId) => {
                    navigate('evaluations', '', '', evaluationId);
                  }} />
                )}
                {detail.blockedReason && (
                  <div className="blocked-note">
                    <LockKeyhole size={17} />
                    <span>
                      <strong>Motivo del bloqueo</strong>
                      <p>{detail.blockedReason}</p>
                    </span>
                  </div>
                )}
                {detail.completedAt && (
                  <p className="success-note">
                    <Check size={17} />
                    Terminada por {data.users.find((u) => u.id === detail.completedBy)?.name} ·{' '}
                    {date(detail.completedAt, true)}
                  </p>
                )}
                <TaskChecklist
                  key={detail.id}
                  task={detail}
                  busy={busy}
                  run={run}
                  canManage={
                    canManage(detail.commissionId) && pOf(cOf(detail))?.archived !== 'true'
                  }
                  canAct={canActOnTask(detail)}
                />
                <h3>Actividad reciente</h3>
                <div className="activity-list">
                  <PagedActivity
                    key={detail.id}
                    initial={data.activity.filter((a) => a.taskId === detail.id)}
                    taskId={detail.id}
                    revision={data}
                  >
                    {(a) => (
                      <article key={a.id}>
                        <Avatar user={data.users.find((u) => u.id === a.userId)} small />
                        <div>
                          <strong>{data.users.find((u) => u.id === a.userId)?.name}</strong>
                          <small>{date(a.createdAt, true)}</small>
                          <p>{a.body}</p>
                        </div>
                      </article>
                    )}
                  </PagedActivity>
                </div>
                {canActOnTask(detail) && (
                    <form
                      className="comment-form"
                      onSubmit={async (e) => {
                        e.preventDefault();
                        const form = e.currentTarget;
                        const f = new FormData(form);
                        if (
                          await run(async () => {
                            await api(`/tasks/${detail.id}/comments`, 'POST', {
                              body: f.get('body'),
                            });
                          }, 'Comentario añadido')
                        )
                          form.reset();
                      }}
                    >
                      <label className="sr-only" htmlFor="comment">
                        Añadir comentario
                      </label>
                      <input
                        id="comment"
                        name="body"
                        placeholder="Comparte una novedad…"
                        required
                        maxLength={3000}
                      />
                      <button
                        className="icon-button"
                        aria-label="Enviar comentario"
                        disabled={busy}
                      >
                        <Send size={19} />
                      </button>
                    </form>
                  )}
                {canActOnTask(detail) && (
                    <div className="detail-actions">
                      {pendingAction && (
                        <div className="action-confirm">
                          <strong>Confirmar acción del correo</strong>
                          <p>
                            Vas a marcar esta tarea como {labels[pendingAction] || 'pendiente'}.
                            Revisa los detalles antes de continuar.
                          </p>
                          {pendingAction !== 'blocked' && (
                            <button
                              className="primary"
                              disabled={busy}
                              onClick={() => void taskStatus(detail, pendingAction)}
                            >
                              Confirmar {labels[pendingAction]}
                            </button>
                          )}
                          <button className="text-link" onClick={() => setPendingAction('')}>
                            Cancelar
                          </button>
                        </div>
                      )}
                      {pendingAction === 'blocked' ? (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            void taskStatus(
                              detail,
                              'blocked',
                              String(new FormData(e.currentTarget).get('reason')),
                            );
                          }}
                        >
                          <label>
                            ¿Qué impide avanzar?
                            <textarea
                              name="reason"
                              required
                              maxLength={1000}
                              placeholder="Escribe un motivo breve…"
                            />
                          </label>
                          <button className="warning" disabled={busy}>
                            Confirmar bloqueo
                          </button>
                        </form>
                      ) : (
                        !pendingAction && (
                          <>
                            <div className="action-pair">
                              {detail.status !== 'in_progress' && detail.status !== 'done' && (
                                <button
                                  className="secondary"
                                  disabled={busy}
                                  onClick={() => void taskStatus(detail, 'in_progress')}
                                >
                                  Marcar en curso
                                </button>
                              )}
                              {detail.status !== 'done' ? (
                                <button
                                  className="primary"
                                  disabled={busy}
                                  onClick={() => void taskStatus(detail, 'done')}
                                >
                                  <Check size={17} /> Completar
                                </button>
                              ) : (
                                <button
                                  className="secondary"
                                  disabled={busy}
                                  onClick={() => void taskStatus(detail, 'pending')}
                                >
                                  Reabrir tarea
                                </button>
                              )}
                            </div>
                            {!['done', 'blocked'].includes(detail.status) && (
                              <button
                                className="warning"
                                onClick={() => setPendingAction('blocked')}
                              >
                                <LockKeyhole size={15} /> Bloquear tarea
                              </button>
                            )}
                          </>
                        )
                      )}
                    </div>
                  )}
              </>
            ) : (
              <Empty text="Tarea no disponible" sub="Puede que no tengas acceso a esta comisión." />
            )}
          </Dialog>
        )}
        {modal && (
          <Dialog
            title={
              (
                {
                  task: 'Nueva tarea',
                  'evaluation-action': 'Crear tarea desde conclusiones',
                  commission: 'Nueva comisión',
                  members: 'Añadir personas',
                  invite: 'Invitar personas',
                  project: 'Nuevo proyecto',
                  artwork: 'Elegir icono',
                  mail: 'Bandeja de desarrollo',
                } as any
              )[modal]
            }
            onClose={() => {
              setModal('');
              setError('');
            }}
          >
            {error && (
              <div className="error" role="alert">
                {error}
              </div>
            )}
            {modal === 'task' && <TaskForm />}
            {modal === 'evaluation-action' && evaluationAction && <TaskForm evaluation={evaluationAction} />}
            {modal === 'commission' && <CommissionForm />}
            {modal === 'members' && <MemberForm />}
            {modal === 'invite' && <InvitationForm />}
            {modal === 'project' && <ProjectForm />}
            {modal === 'artwork' && activeCommission && !activeCommission.artworkLocked && (
              <ArtworkPicker
                theme={activeProject?.artworkTheme || 'scout'}
                selected={activeCommission.artworkKey}
                automatic={activeCommission.artworkMode !== 'manual'}
                busy={busy}
                canAdd={manage}
                onChoose={(key) =>
                  void run(async () => {
                    await api(`/commissions/${commission}/artwork`, 'POST', { key });
                    setModal('');
                  }, 'Ilustraciones actualizadas')
                }
              />
            )}

            {modal === 'mail' && (
              <div className="mail-list">
                <p className="hint">Consulta el estado de envío de cada mensaje.</p>
                {outbox
                  .slice()
                  .reverse()
                  .map((m) => (
                    <article key={m.id}>
                      <strong>{m.subject}</strong>
                      <small>
                        {m.email} · {m.status} · intentos {m.attempts}
                      </small>
                      <iframe
                        loading="lazy"
                        title={`Correo: ${m.subject}`}
                        sandbox=""
                        srcDoc={m.html || ''}
                        className="email-preview"
                      />
                      <details>
                        <DisclosureSummary icon={FileText}>Versión de texto</DisclosureSummary>
                        <pre>{m.body}</pre>
                      </details>
                    </article>
                  ))}
              </div>
            )}
          </Dialog>
        )}
      </div>
    </FormState.Provider>
  );
}
type FormContext = {
  data: Data;
  me: User;
  view: string;
  project: string;
  commission: string;
  development: boolean;
  busy: boolean;
  canManage: (id: string) => boolean;
  scoped: Task[];
  usersOf: (t: Task) => User[];
  run: (fn: () => Promise<void>, message?: string) => Promise<boolean>;
  navigate: (view: string, project?: string, commission?: string) => void;
  setAssignee: (v: string) => void;
  setTab: (v: string) => void;
  setView: (v: string) => void;
  setModal: (v: string) => void;
  setToast: (v: string) => void;
  setSelected: (v: string) => void;
  pOf: (c: Commission) => import('./types').Project | undefined;
};
const FormState = React.createContext<FormContext>(null!);
function People() {
  const {
    data,
    me,
    view,
    project,
    commission,
    development,
    busy,
    canManage,
    scoped,
    usersOf,
    run,
    navigate,
    setAssignee,
    setTab,
    setView,
    setModal,
    setToast,
    setSelected,
    pOf,
  } = React.useContext(FormState);
  const members = data.members.filter(
    (m) =>
      (!project ||
        data.commissions.some((c) => c.projectId === project && c.id === m.commissionId)) &&
      (!commission || m.commissionId === commission),
  );
  const gridId = React.useId();
  const global = me.role === 'admin' || me.role === 'coordination';
  const canInvite = me.role === 'admin';
  const us = data.users.filter(
    (u) =>
      !u.disabledAt &&
      ((!project && !commission && global) ||
        members.some((m) => m.userId === u.id) ||
        (!commission &&
          data.projectMembers.some((m) => m.projectId === project && m.userId === u.id))),
  );
  return (
    <section className="people panel">
      <div className="section-heading">
        <h2>{us.length} personas en el equipo</h2>
        {canInvite && (
          <button className="primary" onClick={() => setModal('invite')}>
            <Mail size={16} /> Invitar personas
          </button>
        )}
        {((commission && canManage(commission)) || (!commission && project && global)) && (
          <button className="primary" onClick={() => setModal('members')}>
            <Plus size={16} /> Añadir personas
          </button>
        )}
      </div>
      {(global || data.commissions.some((c) => canManage(c.id))) && (
        <Workload data={data} users={us} tasks={scoped.filter((t) => canManage(t.commissionId))} />
      )}
      {!us.length && (
        <MobileEmpty
          title="Todavía no hay personas"
          detail={
            canInvite
              ? 'Invita al equipo para empezar.'
              : 'Las personas de este equipo aparecerán aquí.'
          }
        />
      )}
      {us.length > 0 && (
        <div className="people-grid" data-columns={peopleGridColumns(us.length)}>
          {us.map((u) => {
            const tasks = scoped.filter((t) => usersOf(t).some((x) => x.id === u.id));
            const member = members.find((m) => m.userId === u.id);
            return (
              <PeopleCard
                key={u.id}
                name={u.name}
                photo={<Avatar user={u} small />}
                group={gridId}
                role={
                  commission
                    ? member?.role === 'responsible'
                      ? 'Responsable'
                      : 'Scouter'
                    : (peopleRoleNames[u.role] ?? 'Miembro')
                }
              >
                {u.email !== u.name && <small className="person-email">{u.email}</small>}
                <button
                  className="text-link"
                  onClick={() => {
                    setAssignee(u.id);
                    setTab(view === 'project' ? 'taskList' : 'tasks');
                    if (view === 'people') setView('tasks');
                  }}
                >
                  <AnimatedCounter value={tasks.filter((t) => t.status !== 'done').length} />{' '}
                  pendientes · <AnimatedCounter value={tasks.filter(overdue).length} /> vencidas
                  {tasks.some(
                    (t) =>
                      Date.now() - new Date(t.updatedAt).getTime() > 7 * 86400000 &&
                      t.status !== 'done',
                  )
                    ? ' · Sin progreso reciente'
                    : ''}
                </button>
                {!commission && me.role === 'admin' && u.id !== me.id && (
                  <Select
                    aria-label={`Rol global de ${u.name}`}
                    value={u.role}
                    disabled={busy || u.id === me.id}
                    onChange={(e) =>
                      void run(async () => {
                        await api(`/users/${u.id}/role`, 'PATCH', { role: e.target.value });
                      })
                    }
                  >
                    <option value="member">Miembro</option>
                    <option value="coordination">Coordinación</option>
                    <option value="admin">Administrador</option>
                  </Select>
                )}
                {!commission && me.role === 'admin' && u.id !== me.id && (
                  <>
                    <button
                      className="secondary"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          await api('/admin/sessions/revoke', 'POST', { userId: u.id });
                        }, 'Sesiones cerradas')
                      }
                    >
                      Cerrar las sesiones de {u.name}
                    </button>
                    <details className="person-removal">
                      <DisclosureSummary icon={Trash2} className="danger">
                        Eliminar usuario
                      </DisclosureSummary>
                      <p>
                        Se retirará el acceso de {u.name} y se quitarán sus asignaciones. Su historial
                        se conserva; las tareas que queden sin responsables se podrán reasignar.
                      </p>
                      <button
                        className="secondary danger"
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            await api(`/users/${u.id}`, 'DELETE');
                          }, 'Usuario eliminado')
                        }
                      >
                        Confirmar eliminación de {u.name}
                      </button>
                    </details>
                  </>
                )}
                {commission && canManage(commission) && (
                  <div className="person-actions">
                    <button
                      className="text-link"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          await api(`/commissions/${commission}/members/${u.id}`, 'PATCH', {
                            role: member?.role === 'responsible' ? 'scouter' : 'responsible',
                          });
                        })
                      }
                    >
                      {member?.role === 'responsible' ? 'Cambiar a Scouter' : 'Designar responsable'}
                    </button>
                    <button
                      className="text-link danger"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          await api(`/commissions/${commission}/members/${u.id}`, 'DELETE');
                        })
                      }
                    >
                      Quitar
                    </button>
                  </div>
                )}
              </PeopleCard>
            );
          })}
        </div>
      )}
      {data.invitations
        .filter((i) => i.status === 'pending' || i.status === 'expired')
        .filter((i) =>
          commission
            ? i.commissionId === commission
            : !project ||
              i.projectId === project ||
              data.commissions.some((c) => c.id === i.commissionId && c.projectId === project),
        )
        .map((i) => (
          <article className="invitation" key={i.id}>
            <Mail size={18} />
            <div>
              <strong>{i.name}</strong>
              <small>
                {i.email} ·{' '}
                {i.commissionId
                  ? data.commissions.find((c) => c.id === i.commissionId)?.name +
                    ' · ' +
                    (i.role === 'responsible' ? 'Responsable' : 'Scouter')
                  : i.projectId
                    ? data.projects.find((p) => p.id === i.projectId)?.name
                    : 'Grupo'}{' '}
                · {i.status === 'expired' ? 'Caducada' : 'Pendiente'}
              </small>
            </div>
            {canInvite && (
              <>
                <button
                  className="text-link"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await api(`/invitations/${i.id}`, 'PATCH', { action: 'resend' });
                    })
                  }
                >
                  Reinvitar
                </button>
                <button
                  className="text-link danger"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await api(`/invitations/${i.id}`, 'PATCH', { action: 'revoke' });
                    })
                  }
                >
                  Revocar
                </button>
              </>
            )}
          </article>
        ))}
    </section>
  );
}
function TaskForm({ evaluation }: { evaluation?: { id: string; revision: number; title: string; scopeId?: string } }) {
  const {
    data,
    me,
    view,
    project,
    commission,
    development,
    busy,
    canManage,
    scoped,
    usersOf,
    run,
    navigate,
    setAssignee,
    setTab,
    setView,
    setModal,
    setToast,
    setSelected,
    pOf,
  } = React.useContext(FormState);
  const fixedCommission = view === 'commission' ? commission : '';
  const available = data.commissions.filter((c) => canManage(c.id) && pOf(c)?.archived !== 'true');
  const [pid, setPid] = useState(
    fixedCommission
      ? data.commissions.find((c) => c.id === fixedCommission)?.projectId || ''
      : project,
  );
  const [cid, setCid] = useState(fixedCommission);
  const actionRequest = useRef<{ key: string; id: string }>(null);
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        if (
          await run(async () => {
            const input = {
              title: f.get('title'),
              commissionId: cid,
              description: f.get('description'),
              due: deadlineISO(String(f.get('due'))),
              responsibleIds: f.getAll('responsibleIds'),
            };
            const key = JSON.stringify([evaluation, input]);
            if (evaluation && actionRequest.current?.key !== key)
              actionRequest.current = { key, id: crypto.randomUUID() };
            const result = evaluation
              ? await api('/group-evaluations/manage/' + evaluation.id + '/actions', 'POST', {
                  conclusionRevision: evaluation.revision,
                  scopeId: evaluation.scopeId,
                  task: input,
                }, actionRequest.current?.id)
              : await api('/tasks', 'POST', input);
            setSelected(result.id);
          }, 'Tarea creada')
        )
          setModal('');
      }}
    >
      {evaluation && <p>Acción de mejora de «{evaluation.title}»</p>}
      <label>
        Título
        <input name="title" required maxLength={200} placeholder="¿Qué hay que hacer?" />
      </label>
      {fixedCommission ? (
        <p className="task-destination">
          Comisión: <strong>{available.find((c) => c.id === fixedCommission)?.name}</strong> ·{' '}
          {data.projects.find((p) => p.id === pid)?.name}
        </p>
      ) : (
        <>
          <label>
            Proyecto
            <Select
              aria-label="Proyecto"
              value={pid}
              onChange={(e) => {
                setPid(e.target.value);
                setCid('');
              }}
              required
            >
              <option value="">Selecciona un proyecto</option>
              {data.projects
                .filter((p) => p.archived !== 'true' && available.some((c) => c.projectId === p.id))
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </Select>
          </label>
          <label>
            Comisión
            <Select
              aria-label="Comisión"
              value={cid}
              onChange={(e) => setCid(e.target.value)}
              required
              disabled={!pid}
            >
              <option value="">
                {pid ? 'Selecciona una comisión' : 'Elige primero un proyecto'}
              </option>
              {available
                .filter((c) => c.projectId === pid)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
            </Select>
          </label>
        </>
      )}
      <label>
        Fecha límite
        <input type="date" name="due" required />
      </label>
      <label>
        Descripción opcional
        <textarea
          name="description"
          maxLength={5000}
          placeholder="Los detalles que ayudarán al equipo…"
        />
      </label>
      <fieldset>
        <legend>Responsables · al menos uno</legend>
        {data.members
          .filter((m) => m.commissionId === cid)
          .map((m) => {
            const u = data.users.find((u) => u.id === m.userId)!;
            return (
              <label className="select-person" key={m.id}>
                <input type="checkbox" name="responsibleIds" value={u.id} />
                <Avatar user={u} small />
                <span>{u.name}</span>
              </label>
            );
          })}
      </fieldset>
      <p className="hint">
        ¿Falta alguien? Añádelo desde Personas en la comisión antes de asignarle una tarea.
      </p>
      <button className="primary" disabled={busy}>
        Crear tarea <ArrowRight size={17} />
      </button>
    </form>
  );
}
function CommissionForm() {
  const {
    data,
    me,
    view,
    project,
    commission,
    development,
    busy,
    canManage,
    scoped,
    usersOf,
    run,
    navigate,
    setAssignee,
    setTab,
    setView,
    setModal,
    setToast,
    setSelected,
    pOf,
  } = React.useContext(FormState);
  const [step, setStep] = useState(1),
    [name, setName] = useState(''),
    [pid, setPid] = useState(
      project || data.projects.find((p) => p.archived === 'false')?.id || '',
    ),
    [description, setDescription] = useState(''),
    [members, setMembers] = useState<Record<string, string>>({ [me!.id]: 'responsible' }),
    [search, setSearch] = useState('');
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        if (step < 3) {
          setStep(step + 1);
          return;
        }
        if (
          await run(async () => {
            const result = await api('/commissions', 'POST', {
              name,
              projectId: pid,
              description,
              members: Object.entries(members).map(([userId, role]) => ({ userId, role })),
            });
            navigate('commission', pid, result.id);
          }, '¡La comisión está lista!')
        )
          setModal('');
      }}
    >
      <div className="steps">
        {['Datos', 'Miembros', 'Crear'].map((label, i) => (
          <span key={label} className={step >= i + 1 ? 'active' : ''}>
            <b>{i + 1}</b>
            {label}
          </span>
        ))}
      </div>
      {step === 1 && (
        <>
          <label>
            Nombre de la comisión
            <input
              required
              maxLength={200}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Por ejemplo, Cocina"
            />
          </label>
          <label>
            Proyecto
            <Select value={pid} onChange={(e) => setPid(e.target.value)} required>
              <option value="">Selecciona un proyecto</option>
              {data.projects
                .filter((p) => p.archived === 'false')
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </Select>
          </label>
          <label>
            Descripción (opcional)
            <textarea
              maxLength={3000}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="¿De qué se encargará este equipo?"
            />
          </label>
        </>
      )}
      {step === 2 && (
        <>
          <label className="search">
            <Search size={16} />
            <input
              placeholder="Buscar por nombre o correo…"
              aria-label="Buscar personas"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          {data.users
            .filter(
              (u) =>
                !u.disabledAt &&
                `${u.name} ${u.email}`.toLowerCase().includes(search.toLowerCase()),
            )
            .map((u) => (
              <div className="select-person" key={u.id}>
                <input
                  aria-label={`Añadir ${u.name}`}
                  type="checkbox"
                  checked={!!members[u.id]}
                  onChange={(e) =>
                    setMembers((old) => {
                      const next = { ...old };
                      if (e.target.checked) next[u.id] = 'scouter';
                      else delete next[u.id];
                      return next;
                    })
                  }
                />
                <Avatar user={u} small />
                <span>
                  <strong>{u.name}</strong>
                  <small>{u.email}</small>
                </span>
                {members[u.id] && (
                  <Select
                    aria-label={`Rol de ${u.name}`}
                    value={members[u.id]}
                    onChange={(e) => setMembers({ ...members, [u.id]: e.target.value })}
                  >
                    <option value="scouter">Scouter</option>
                    <option value="responsible">Responsable</option>
                  </Select>
                )}
              </div>
            ))}
          <p className="hint">
            Podrás invitar por correo a nuevas personas desde la comisión creada.
          </p>
        </>
      )}
      {step === 3 && (
        <div className="confirm-commission">
          <h2>{name}</h2>
          <p>{data.projects.find((p) => p.id === pid)?.name}</p>
          <p>{description}</p>
          <strong>{Object.keys(members).length} personas para empezar</strong>
        </div>
      )}
      <div className="form-actions">
        {step > 1 && (
          <button type="button" className="secondary" onClick={() => setStep(step - 1)}>
            Atrás
          </button>
        )}
        <button className="primary" disabled={busy || (step === 2 && !Object.keys(members).length)}>
          {step === 3 ? 'Crear comisión' : 'Siguiente'}
          <ArrowRight size={16} />
        </button>
      </div>
    </form>
  );
}
function MemberForm() {
  const {
    data,
    me,
    view,
    project,
    commission,
    development,
    busy,
    canManage,
    scoped,
    usersOf,
    run,
    navigate,
    setAssignee,
    setTab,
    setView,
    setModal,
    setToast,
    setSelected,
    pOf,
  } = React.useContext(FormState);
  const [search, setSearch] = useState('');
  const [directory, setDirectory] = useState<User[]>([]),
    [searchError, setSearchError] = useState('');
  useEffect(() => {
    let active = true;
    if (!commission) {
      setDirectory([]);
      setSearchError('');
      return;
    }
    if (search.trim().length < 2) {
      setDirectory([]);
      return;
    }
    const timer = setTimeout(() => {
      void api(
        `/directory?commissionId=${encodeURIComponent(commission)}&q=${encodeURIComponent(search)}`,
      )
        .then((rows) => {
          if (active) {
            setDirectory(rows);
            setSearchError('');
          }
        })
        .catch((e) => {
          if (active) setSearchError(e.message);
        });
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [search, commission]);
  const available = [
    ...new Map([...data.users, ...directory].map((u) => [u.id, u])).values(),
  ].filter((u) => !u.disabledAt);
  return (
    <>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          if (
            await run(async () => {
              await api(
                commission ? `/commissions/${commission}/members` : `/projects/${project}/members`,
                'POST',
                {
                  userIds: f.getAll('userIds'),
                },
              );
            })
          )
            setModal('');
        }}
      >
        <label className="search">
          <Search size={16} />
          <input
            placeholder="Buscar por nombre o correo…"
            aria-label="Buscar personas"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        {searchError && (
          <p role="alert" className="error">
            {searchError}
          </p>
        )}
        {available
          .filter(
            (u) =>
              !(commission
                ? data.members.some((m) => m.userId === u.id && m.commissionId === commission)
                : data.projectMembers.some((m) => m.userId === u.id && m.projectId === project)) &&
              `${u.name} ${u.email}`.toLowerCase().includes(search.toLowerCase()),
          )
          .map((u) => (
            <label className="select-person" key={u.id}>
              <input type="checkbox" name="userIds" value={u.id} />
              <Avatar user={u} small />
              <span>
                <strong>{u.name}</strong>
                <small>{u.email}</small>
              </span>
            </label>
          ))}
        <button className="primary" disabled={busy}>
          Añadir personas seleccionadas
        </button>
      </form>
      <hr />
      <h3>Invitar por correo</h3>
      <InvitationForm />
    </>
  );
}
function InvitationForm() {
  const { data, me, commission, project, canManage, run, busy, development } =
    React.useContext(FormState);
  const global = me.role === 'admin' || me.role === 'coordination';
  const choices = data.commissions.filter(
    (c) =>
      canManage(c.id) &&
      (!project || c.projectId === project) &&
      data.projects.find((p) => p.id === c.projectId)?.archived !== 'true',
  );
  const [cid, setCid] = useState(commission || (!global ? choices[0]?.id || '' : '')),
    [mode, setMode] = useState('single'),
    [addresses, setAddresses] = useState(''),
    [role, setRole] = useState('scouter'),
    [result, setResult] = useState<{
      created: string[];
      skipped: { email: string; reason: string }[];
    } | null>(null);
  const values = addresses.trim()
    ? addresses
        .trim()
        .split(/[\s,;]+/)
        .map((v) => v.toLowerCase())
    : [];
  const unique = [...new Set(values)];
  const invalid = unique.filter((v) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v));
  return (
    <form
      className="invite-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setResult(null);
        await run(
          async () => {
            setResult(
              await api(
                commission
                  ? `/commissions/${commission}/invitations`
                  : project
                    ? `/projects/${project}/invitations`
                    : '/invitations',
                'POST',
                {
                  commissionId: commission || (!project ? cid : null) || null,
                  projectId: !commission && project ? project : null,
                  emails: unique,
                  role: commission || (!project && cid) ? role : 'scouter',
                },
              ),
            );
          },
          development
            ? 'Invitaciones registradas en la bandeja de desarrollo'
            : 'Invitaciones preparadas para envío',
        );
      }}
    >
      <p className="hint">
        Invita a una persona o pega una lista. No se crean cuentas duplicadas ni se cambian roles de
        personas que ya pertenecen al equipo.
      </p>
      {commission || project ? (
        <div className="invitation-destination">
          <span>Destino de la invitación</span>
          <strong>
            {commission
              ? data.commissions.find((c) => c.id === commission)?.name
              : data.projects.find((p) => p.id === project)?.name}
          </strong>
        </div>
      ) : (
        <label>
          Destino de la invitación
          <Select value={cid} required={!global} onChange={(e) => setCid(e.target.value)}>
            {global && <option value="">Grupo · sin comisión por ahora</option>}
            {choices.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} · {data.projects.find((p) => p.id === c.projectId)?.name}
              </option>
            ))}
          </Select>
        </label>
      )}
      {(commission || (!project && cid)) && (
        <label>
          Rol en la comisión
          <Select value={role} onChange={(e) => setRole(e.target.value)}>
            <option value="scouter">Scouter</option>
            <option value="responsible">Responsable</option>
          </Select>
        </label>
      )}
      <div className="invitation-mode">
        <label>
          <input
            type="radio"
            name="mode"
            checked={mode === 'single'}
            onChange={() => {
              setMode('single');
              setAddresses('');
              setResult(null);
            }}
          />
          Un correo
        </label>
        <label>
          <input
            type="radio"
            name="mode"
            checked={mode === 'bulk'}
            onChange={() => {
              setMode('bulk');
              setAddresses('');
              setResult(null);
            }}
          />
          Lista de correos
        </label>
      </div>
      {mode === 'single' ? (
        <label>
          Correo electrónico
          <input
            type="email"
            required
            value={addresses}
            onChange={(e) => setAddresses(e.target.value)}
            placeholder="persona@ejemplo.org"
          />
        </label>
      ) : (
        <label>
          Correos electrónicos
          <textarea
            required
            value={addresses}
            onChange={(e) => setAddresses(e.target.value)}
            placeholder={'ana@ejemplo.org\ncarlos@ejemplo.org'}
          />
          <small>Separados por comas, punto y coma o saltos de línea. Máximo 100 por envío.</small>
        </label>
      )}
      {values.length > 0 && (
        <p className="hint">
          {unique.length} direcciones únicas
          {values.length > unique.length
            ? ` · ${values.length - unique.length} repetidas omitidas`
            : ''}
        </p>
      )}
      {invalid.length > 0 && (
        <p role="alert" className="error">
          Revisa estas direcciones: {invalid.join(', ')}
        </p>
      )}
      {unique.length > 100 && (
        <p role="alert" className="error">
          Divide la lista en grupos de hasta 100 correos.
        </p>
      )}
      <button
        className="primary"
        disabled={
          busy ||
          !unique.length ||
          !!invalid.length ||
          unique.length > 100 ||
          (!global && !commission && !project && !cid)
        }
      >
        <Mail size={16} />
        {mode === 'single' ? 'Enviar invitación' : 'Enviar invitaciones'}
      </button>
      {result && (
        <div className="invitation-result" role="status">
          <strong>
            {result.created.length} invitaciones preparadas
            {development ? ' · previsualización, sin envío real' : ''}
          </strong>
          {result.created.length > 0 && (
            <ul>
              {result.created.map((address) => (
                <li key={address}>{address}</li>
              ))}
            </ul>
          )}
          {result.skipped.length > 0 && (
            <>
              <p>{result.skipped.length} direcciones omitidas:</p>
              <ul>
                {result.skipped.map((item) => (
                  <li key={item.email}>
                    {item.email}: {item.reason}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </form>
  );
}

function ProjectForm() {
  const {
    data,
    me,
    view,
    project,
    commission,
    development,
    busy,
    canManage,
    scoped,
    usersOf,
    run,
    navigate,
    setAssignee,
    setTab,
    setView,
    setModal,
    setToast,
    setSelected,
    pOf,
  } = React.useContext(FormState);
  const [kind, setKind] = useState('general');
  const [artworkTheme, setArtworkTheme] = useState('scout');
  const [projectName, setProjectName] = useState('');
  const automaticChristmas = inferArtworkTheme(projectName) === 'christmas';
  const [themeChosen, setThemeChosen] = useState(false);
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        if (
          await run(async () => {
            const p = await api('/projects', 'POST', {
              name: f.get('name'),
              type: kind,
              artworkTheme: automaticChristmas ? 'christmas' : artworkTheme,
              starts: f.get('starts'),
              ends: f.get('ends'),
            });
            navigate('project', p.id);
          }, 'Proyecto creado')
        )
          setModal('');
      }}
    >
      <label>
        Nombre
        <input
          name="name"
          required
          maxLength={200}
          onChange={(event) => {
            setProjectName(event.target.value);
            if (!themeChosen) setArtworkTheme(inferArtworkTheme(event.target.value));
          }}
        />
      </label>
      <label>
        Tipo (opcional)
        <Select
          aria-label="Tipo de proyecto"
          value={kind}
          onChange={(e) => setKind(e.target.value)}
        >
          {projectTypes.map((type) => (
            <option key={type.id} value={type.id}>
              {type.name}
            </option>
          ))}
        </Select>
      </label>
      <label>
        Colección de iconos
        <Select
          value={automaticChristmas ? 'christmas' : artworkTheme}
          disabled={automaticChristmas}
          onChange={(event) => {
            setThemeChosen(true);
            setArtworkTheme(event.target.value);
          }}
        >
          {artworkThemes.map((theme) => (
            <option key={theme.id} value={theme.id}>
              {theme.name}
            </option>
          ))}
        </Select>
      </label>
      <div className="form-grid">
        <label>
          Inicio
          <input type="date" name="starts" required />
        </label>
        <label>
          Fin
          <input type="date" name="ends" required />
        </label>
      </div>
      <button className="primary" disabled={busy}>
        Crear proyecto
      </button>
    </form>
  );
}
function Empty({ text, sub }: { text: string; sub: string }) {
  return (
    <div className="empty">
      <h3>{text}</h3>
      <p>{sub}</p>
    </div>
  );
}
function Dialog({
  title,
  onClose,
  children,
  side = false,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  side?: boolean;
}) {
  const ref = React.useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const releaseScroll = lockBodyScroll();
    const root = ref.current;
    const focus = () =>
      Array.from(
        root?.querySelectorAll<HTMLElement>(
          'button,input,select,textarea,a[href],summary,[tabindex="0"]',
        ) || [],
      ).filter((el) => el.offsetParent !== null && !el.hasAttribute('disabled'));
    focus()[0]?.focus();
    const trap = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const els = focus(),
        first = els[0],
        last = els.at(-1);
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last?.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first?.focus();
      }
    };
    root?.addEventListener('keydown', trap);
    return () => {
      releaseScroll();
      root?.removeEventListener('keydown', trap);
      previous?.focus({ preventScroll: true });
    };
  }, []);
  return (
    <div
      className={`modal-backdrop ${side ? 'side' : ''}`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div ref={ref} role="dialog" aria-modal="true" aria-label={title} className="dialog">
        <header>
          <strong>{title}</strong>
          <button aria-label="Cerrar" className="icon-button" onClick={onClose}>
            <X size={20} />
          </button>
        </header>
        <div className="dialog-body">{children}</div>
      </div>
    </div>
  );
}
installMobilePwaZoom();
const manifest = document.querySelector<HTMLLinkElement>('link[rel=manifest]');
if (manifest && groupBasePath()) manifest.href = groupBasePath() + '/manifest.webmanifest';
createRoot(document.getElementById('root')!).render(<AppRecovery><App /></AppRecovery>);
if ('serviceWorker' in navigator && import.meta.env.PROD)
  navigator.serviceWorker.register(groupBasePath() + '/sw.js').catch(() => {});
