import { Folder, Users } from 'lucide-react';
import { DisclosureSummary } from './DisclosureSummary';
import { useEffect, useRef, useState } from 'react';
import { Apple, Calendar, CalendarDays, Copy, Link2, Mail } from 'lucide-react';
import type { CalendarPreferences, CalendarSettings as Settings } from '../shared/calendar-sync';
import { api } from './api';
import { NeckerchiefMascot } from './NeckerchiefMascot';

const path = '/calendar/settings';
const providersPath = '/calendar/providers';
type AutomaticProvider = 'google' | 'outlook';
type ProviderConnection = {
  provider: AutomaticProvider;
  status: 'disconnected' | 'pending' | 'connected' | 'reconnect_required';
  lastSyncAt?: string | null;
};
const providerIds = {
  'Google Calendar': 'google',
  Outlook: 'outlook',
} as const;

function providerId(name: string | undefined): AutomaticProvider | undefined {
  return name === 'Google Calendar' || name === 'Outlook' ? providerIds[name] : undefined;
}

function oauthTarget(value: string, provider: AutomaticProvider): URL {
  const url = new URL(value);
  const expected = new URL(provider === 'google'
    ? 'https://accounts.google.com/o/oauth2/v2/auth'
    : 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize');
  if (url.origin !== expected.origin || url.pathname !== expected.pathname ||
      url.username || url.password || url.hash)
    throw new Error('Invalid calendar authorization URL');
  return url;
}
const providers = [
  ['Apple Calendar', Apple],
  ['Google Calendar', Calendar],
  ['Outlook', Mail],
  ['Otros calendarios', Link2],
] as const;

function installedOnIOS() {
  const appleNavigator = navigator as Navigator & { standalone?: boolean };
  return appleNavigator.standalone === true || (
    window.matchMedia('(display-mode: standalone)').matches &&
    (/iPhone|iPad|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1))
  );
}

function installedAppleURL(input: string): string | undefined {
  const url = new URL(input);
  const scope = window.location.pathname.match(/^\/g\/[a-f0-9]{32}(?=\/|$)/)?.[0] ?? '';
  if (url.origin !== window.location.origin || url.pathname !== '/api/calendar/feed.ics')
    return undefined;
  url.pathname = scope + url.pathname;
  return url.href;
}

export default function CalendarSettings() {
  const iosApp = installedOnIOS();
  const [provider, setProvider] = useState<(typeof providers)[number][0]>();
  const root = useRef<HTMLDetailsElement>(null);
  const [providerConnections, setProviderConnections] = useState<ProviderConnection[]>([]);
  const [providerLoading, setProviderLoading] = useState(false);
  const [providerBusy, setProviderBusy] = useState(false);
  const [providerUnavailable, setProviderUnavailable] = useState(false);
  const [providerError, setProviderError] = useState('');
  const [callbackError, setCallbackError] = useState<AutomaticProvider>();
  const [confirmDisconnect, setConfirmDisconnect] = useState<AutomaticProvider>();
  const providerRequest = useRef(false);
  const providerAction = useRef(false);
  const id = providerId(provider);
  const automatic = providerConnections.find((connection) => connection.provider === id);
  const manual = !id || (!automatic && !providerLoading && !providerUnavailable);
  const urlInput = useRef<HTMLInputElement>(null);
  const confirmationTrigger = useRef<HTMLButtonElement>(null);
  const requestInFlight = useRef(false);
  const [settings, setSettings] = useState<Settings>();
  const [draft, setDraft] = useState<CalendarPreferences>();
  const [link, setLink] = useState('');
  const appleHref = link && (iosApp ? installedAppleURL(link) : link);
  const [showUrl, setShowUrl] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState<'disable' | 'rotate'>();
  const changed = JSON.stringify(draft) !== JSON.stringify(settings?.preferences);

  async function loadProviders() {
    if (providerRequest.current) return;
    providerRequest.current = true;
    setProviderLoading(true);
    try {
      const result: { providers: ProviderConnection[] } = await api(providersPath);
      if (!Array.isArray(result?.providers)) throw new Error('Invalid calendar status');
      setProviderConnections(result.providers);
      setProviderUnavailable(false);
    } catch (reason) {
      // Old deployments deliberately have no automatic provider route.
      const missing = (reason as { status?: number }).status === 404;
      setProviderUnavailable(!missing);
      if (missing) setProviderConnections([]);
    } finally {
      providerRequest.current = false;
      setProviderLoading(false);
    }
  }

  useEffect(() => {
    const url = new URL(window.location.href);
    const returnedProvider = url.searchParams.get('calendarProvider');
    const status = url.searchParams.get('calendarStatus');
    if (!url.searchParams.has('calendarProvider') && !url.searchParams.has('calendarStatus')) return;
    url.searchParams.delete('calendarProvider');
    url.searchParams.delete('calendarStatus');
    history.replaceState(history.state, '', url.href);
    if ((returnedProvider === 'google' || returnedProvider === 'outlook') &&
        (status === 'connected' || status === 'error')) {
      setProvider(returnedProvider === 'google' ? 'Google Calendar' : 'Outlook');
      if (status === 'error') setCallbackError(returnedProvider);
      // The toggle handler reloads the actual provider state; URL parameters never imply a connection.
      if (root.current) root.current.open = true;
    }
  }, []);

  useEffect(() => {
    function restore(event: PageTransitionEvent) {
      // The user may go back without approving OAuth, restoring this page from browser cache.
      if (!event.persisted || !root.current?.open) return;
      providerAction.current = false;
      setProviderBusy(false);
      void loadProviders();
    }
    window.addEventListener('pageshow', restore);
    return () => window.removeEventListener('pageshow', restore);
  }, []);

  async function connect(selected: AutomaticProvider) {
    if (providerAction.current || providerRequest.current) return;
    providerAction.current = true;
    setProviderBusy(true);
    setCallbackError(undefined);
    setProviderError('');
    try {
      const { url }: { url: string } = await api(`${providersPath}/${selected}/connect`, 'POST');
      window.location.assign(oauthTarget(url, selected).href);
      // Leave the button busy while the browser is navigating away.
    } catch {
      setProviderError('No se pudo iniciar la conexión. Inténtalo de nuevo.');
      providerAction.current = false;
      setProviderBusy(false);
    }
  }

  async function disconnect(selected: AutomaticProvider) {
    if (providerAction.current || providerRequest.current) return;
    providerAction.current = true;
    setProviderBusy(true);
    setProviderError('');
    try {
      const result: { ok: boolean } = await api(`${providersPath}/${selected}`, 'DELETE');
      if (!result?.ok) throw new Error('Disconnect not acknowledged');
      setConfirmDisconnect(undefined);
      await loadProviders();
    } catch {
      setProviderError('No se pudo desconectar el calendario. Inténtalo de nuevo.');
    } finally {
      providerAction.current = false;
      setProviderBusy(false);
    }
  }

  function apply(next: Settings) {
    // The secret remains in the current view's memory. It never enters offline storage.
    if (next.subscriptionUrl) setLink(next.subscriptionUrl);
    else if (!next.enabled || settings?.linkVersion !== next.linkVersion) setLink('');
    const { subscriptionUrl: _secret, ...state } = next;
    setSettings(state);
    setDraft(state.preferences);
  }

  async function load() {
    if (requestInFlight.current) return;
    requestInFlight.current = true;
    setBusy(true);
    setError('');
    try {
      const next: Settings = await api(path);
      if (settings?.version === next.version) setSettings(next);
      else apply(next);
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      requestInFlight.current = false;
      setBusy(false);
    }
  }

  async function save(action: 'enable' | 'save' | 'rotate' | 'disable', launch?: Window | 'installed-apple') {
    if (!settings || requestInFlight.current) return;
    requestInFlight.current = true;
    setBusy(true);
    setError('');
    setMessage('');
    setConfirm(undefined);
    try {
      const next: Settings = await api(path, 'POST', {
        action,
        version: settings.version,
        ...(action === 'enable' || action === 'save' ? { preferences: draft } : {}),
      });
      apply(next);
      if (launch === 'installed-apple') {
        const destination = next.subscriptionUrl && installedAppleURL(next.subscriptionUrl);
        if (!destination) throw new Error('No se pudo abrir Calendario desde la app instalada.');
        window.location.assign(destination);
        return;
      }
      if (launch) {
        if (!next.subscriptionUrl || launch.closed) {
          launch.close();
          setError('No se abrió Calendario. Vuelve a pulsar Sincronizar.');
          return;
        }
        launch.location.replace(next.subscriptionUrl);
        return;
      }
      setMessage(
        {
          enable: 'Enlace generado.',
          save: 'Preferencias guardadas.',
          rotate: 'Sustituye el enlace anterior en tu calendario.',
          disable: 'Sincronización desactivada.',
        }[action],
      );
    } catch (reason) {
      if (launch && launch !== 'installed-apple') launch.close();
      setError((reason as Error).message);
      if ((reason as { status?: number }).status === 409) {
        setLink('');
        setSettings(undefined);
      }
    } finally {
      requestInFlight.current = false;
      setBusy(false);
    }
  }

  function connectApple() {
    if (!settings || settings.enabled || requestInFlight.current) return;
    if (iosApp) {
      void save('enable', 'installed-apple');
      return;
    }
    // Open during the tap, before the asynchronous creation of the private URL.
    const launch = window.open('about:blank', '_blank');
    if (!launch) {
      setError('Permite que Bandarlog abra una pestaña y vuelve a pulsar Sincronizar.');
      return;
    }
    try {
      launch.opener = null;
      const referrer = launch.document.createElement('meta');
      referrer.name = 'referrer';
      referrer.content = 'no-referrer';
      launch.document.head.append(referrer);
    } catch {
      launch.close();
      setError('No se pudo preparar la pestaña. Vuelve a pulsar Sincronizar.');
      return;
    }
    void save('enable', launch);
  }

  async function copy() {
    setMessage('');
    try {
      await navigator.clipboard.writeText(link);
      setMessage('Enlace privado copiado.');
    } catch {
      setShowUrl(true);
      requestAnimationFrame(() => {
        urlInput.current?.focus();
        urlInput.current?.select();
      });
      setMessage('Enlace seleccionado. Cópialo con el menú de tu dispositivo.');
    }
  }

  function scope(
    kind: 'commissions' | 'projects',
    key: 'commissionIds' | 'projectIds',
    label: string,
  ) {
    if (!draft || !settings) return null;
    const selected = draft[key];
    return (
      <div className="calendar-scope">
        <label className="checkbox-line">
          <input
            type="checkbox"
            checked={draft[kind]}
            onChange={(e) => setDraft({ ...draft, [kind]: e.target.checked })}
          />
          {label}
        </label>
        {draft[kind] && settings.options[kind].length > 0 && (
          <details className="calendar-scope-options">
            <DisclosureSummary icon={kind === 'commissions' ? Users : Folder}>{kind === 'commissions' ? 'Elegir comisiones' : 'Elegir proyectos'}</DisclosureSummary>
            <label className="checkbox-line">
              <input
                type="checkbox"
                checked={selected === null}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    [key]: e.target.checked ? null : [],
                  })
                }
              />
              {kind === 'commissions' ? 'Todas mis comisiones' : 'Todos mis proyectos'}
            </label>
            {selected !== null &&
              settings.options[kind].map((item) => (
                <label className="checkbox-line" key={item.id}>
                  <input
                    type="checkbox"
                    checked={selected.includes(item.id)}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        [key]: e.target.checked
                          ? [...selected, item.id]
                          : selected.filter((id) => id !== item.id),
                      })
                    }
                  />
                  {'project' in item ? item.name + ' · ' + item.project : item.name}
                </label>
              ))}
          </details>
        )}
      </div>
    );
  }

  return (
    <details
      ref={root}
      className="calendar-settings"
      onToggle={(event) => {
        if (event.target === event.currentTarget && event.currentTarget.open) {
          void load();
          void loadProviders();
        }
      }}
    >
      <DisclosureSummary icon={CalendarDays}>Calendarios</DisclosureSummary>
      <section className="profile-preferences-content" aria-label="Calendarios" aria-busy={busy}>
        <div className="calendar-hero">
          <div>
            <div className="calendar-providers" aria-label="Elegir calendario" role="group">
              {providers.map(([name, Icon]) => (
                <button
                  key={name}
                  type="button"
                  className="secondary"
                  aria-pressed={name === provider}
                  disabled={providerBusy}
                  onClick={() => {
                    setProvider(name);
                    setProviderError('');
                    setConfirmDisconnect(undefined);
                  }}
                >
                  <Icon size={17} aria-hidden="true" /> {name}
                </button>
              ))}
            </div>
            <div className="calendar-actions">
              {id && (providerLoading || providerUnavailable) ? (
            providerLoading ? <p>Cargando conexión…</p> : (
              <>
                <p>No se pudo consultar la conexión.</p>
                <button className="secondary" type="button" onClick={() => void loadProviders()}>
                  Volver a consultar
                </button>
              </>
            )
          ) : automatic ? (
            <>
              <div aria-live="polite">
                {automatic.status === 'connected' && <p>Calendario conectado.</p>}
                {automatic.status === 'pending' && <p>Conexión pendiente.</p>}
                {automatic.status === 'reconnect_required' && <p>Vuelve a conectar tu calendario.</p>}
              </div>
              {confirmDisconnect === automatic.provider ? (
                <div className="calendar-actions">
                  <button className="secondary" type="button" disabled={providerBusy}
                    onClick={() => void disconnect(automatic.provider)}>
                    Confirmar desconexión
                  </button>
                  <button className="text-link" type="button" disabled={providerBusy}
                    onClick={() => setConfirmDisconnect(undefined)}>
                    Cancelar
                  </button>
                </div>
              ) : (
                <div className="calendar-actions">
                  {automatic.status !== 'connected' && (
                    <button className="primary" type="button" disabled={providerBusy}
                      onClick={() => void connect(automatic.provider)}>
                      {providerBusy ? 'Conectando…' : automatic.status === 'reconnect_required'
                        ? 'Volver a conectar' : 'Sincronizar'}
                    </button>
                  )}
                  {automatic.status === 'pending' && (
                    <button className="text-link" type="button" disabled={providerBusy}
                      onClick={() => void loadProviders()}>
                      Comprobar conexión
                    </button>
                  )}
                  {(automatic.status === 'connected' || automatic.status === 'reconnect_required') && (
                    <button className="text-link" type="button" disabled={providerBusy}
                      onClick={() => setConfirmDisconnect(automatic.provider)}>
                      Desconectar calendario
                    </button>
                  )}
                </div>
              )}
            </>
          )
                : provider === 'Apple Calendar' && appleHref && !busy ? (
                <a
                  className="primary"
                  href={appleHref}
                  target={iosApp ? '_self' : '_blank'}
                  referrerPolicy="no-referrer"
                  rel="noopener noreferrer"
                >
                  Sincronizar
                </a>
              ) : provider && settings?.enabled && !link ? (
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={(event) => {
                    confirmationTrigger.current = event.currentTarget;
                    setConfirm('rotate');
                  }}
                >
                  Regenerar enlace
                </button>
              ) : provider === 'Apple Calendar' || !provider ? (
                <button
                  type="button"
                  className="primary"
                  disabled={!provider || !settings || settings.enabled || busy}
                  onClick={connectApple}
                >
                  Sincronizar
                </button>
              ) : (
                <button
                  type="button"
                  className="primary"
                  disabled={!settings || busy || (settings.enabled && !link)}
                  onClick={() => (link ? void copy() : void save('enable'))}
                >
                  {link ? 'Copiar enlace' : 'Generar enlace'}
                </button>
              )}
              {provider === 'Google Calendar' && manual && link && (
                <a className="text-link" href="https://calendar.google.com/" target="_blank" rel="noopener noreferrer">
                  Abrir Google Calendar
                </a>
              )}
            </div>
            {id && (providerError || callbackError === id) &&
              <p role="alert">{providerError || 'No se completó la autorización del calendario.'}</p>}
          </div>
          <NeckerchiefMascot kind="calendar" className="calendar-mascot-desktop" />
        </div>

        {manual && <>
        {error && <p role="alert">{error}</p>}
        {!settings &&
          (busy ? (
            <p role="status">Cargando configuración…</p>
          ) : (
            error && (
              <button className="secondary" type="button" onClick={() => void load()}>
                Volver a cargar
              </button>
            )
          ))}
        {settings && draft && (
          <details className="calendar-scope-options calendar-link-management">
            <DisclosureSummary icon={CalendarDays}>Opciones de calendario</DisclosureSummary>
            <p>
              <strong>
                {settings.enabled ? 'Sincronización habilitada' : 'Sincronización desactivada'}
              </strong>
              {settings.enabled &&
                (settings.lastReadAt ? ' · Enlace consultado' : ' · Pendiente de primera consulta')}
            </p>
            <fieldset disabled={busy}>
              <legend>Tareas incluidas</legend>
              <label className="checkbox-line">
                <input
                  type="checkbox"
                  checked={draft.assigned}
                  onChange={(e) => setDraft({ ...draft, assigned: e.target.checked })}
                />
                Mis tareas asignadas
              </label>
              {scope('commissions', 'commissionIds', 'Tareas de mis comisiones')}
              {scope('projects', 'projectIds', 'Tareas de mis proyectos')}
            </fieldset>
            {settings.enabled && changed && (
              <div className="calendar-actions">
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => void save('save')}
                >
                  Guardar preferencias
                </button>
              </div>
            )}
            {link && (
              <>
                <div className="calendar-actions">
                  {(!provider || provider === 'Apple Calendar') && (
                    <button type="button" className="secondary" onClick={() => void copy()}>
                      <Copy size={16} aria-hidden="true" /> Copiar enlace
                    </button>
                  )}
                  <button
                    type="button"
                    className="text-link"
                    aria-expanded={showUrl}
                    onClick={() => setShowUrl(!showUrl)}
                  >
                    {showUrl ? 'Ocultar enlace' : 'Ver enlace'}
                  </button>
                </div>
                {showUrl && (
                  <label>
                    Enlace privado de suscripción
                    <input
                      ref={urlInput}
                      value={link}
                      readOnly
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </label>
                )}
              </>
            )}
          </details>
        )}
        {settings?.enabled && (
          <details className="calendar-scope-options calendar-link-management">
            <DisclosureSummary icon={Link2}>Gestionar enlace</DisclosureSummary>
            <p>Este enlace es privado. Quien lo tenga puede ver las tareas incluidas.</p>
            <div className="calendar-actions">
              <button
                type="button"
                className="text-link"
                disabled={busy}
                onClick={(event) => {
                  confirmationTrigger.current = event.currentTarget;
                  setConfirm('rotate');
                }}
              >
                Regenerar enlace privado
              </button>
              <button
                type="button"
                className="text-link"
                disabled={busy}
                onClick={(event) => {
                  confirmationTrigger.current = event.currentTarget;
                  setConfirm('disable');
                }}
              >
                Desactivar sincronización
              </button>
            </div>
          </details>
        )}
        {confirm && (
          <div className="calendar-actions">
            <p>
              {confirm === 'rotate'
                ? 'El enlace anterior dejará de funcionar. Tendrás que suscribirte con el nuevo.'
                : 'Los calendarios suscritos dejarán de recibir actualizaciones.'}{' '}
              El proveedor puede conservar datos ya guardados.
            </p>
            <button type="button" className="primary" onClick={() => void save(confirm)}>
              Confirmar
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setConfirm(undefined);
                confirmationTrigger.current?.focus();
              }}
            >
              Cancelar
            </button>
          </div>
        )}
        {message && <p role="status">{message}</p>}
        {link && <NeckerchiefMascot kind="calendar" className="calendar-mascot-mobile" />}
        </>}
      </section>
    </details>
  );
}
