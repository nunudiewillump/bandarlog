import { Folder, Users } from 'lucide-react';
import { DisclosureSummary } from './DisclosureSummary';
import { useEffect, useId, useRef, useState } from 'react';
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
  [
    'Apple Calendar',
    Apple,
    'Abre el enlace y sigue los pasos de Calendario. Si no se abre, copia el enlace y pégalo en Calendarios → Añadir calendario → Añadir suscripción a calendario. En Mac: Archivo → Nueva suscripción a calendario.',
  ],
  [
    'Google Calendar',
    Calendar,
    'En un ordenador, abre Google Calendar. Junto a «Otros calendarios», pulsa +, elige «Desde URL» y pega el enlace. Luego lo verás también en el móvil.',
  ],
  [
    'Outlook',
    Mail,
    'En Outlook web, elige «Agregar calendario» y «Suscribirse desde la web». Pega el enlace.',
  ],
  [
    'Otros calendarios',
    Link2,
    'Elige «Añadir calendario por URL» o «Suscribirse a un calendario» y pega el enlace.',
  ],
] as const;

export default function CalendarSettings() {
  const title = useId();
  const instructionsId = useId();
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
  const instructions = providers.find(([name]) => name === provider)?.[2];
  const urlInput = useRef<HTMLInputElement>(null);
  const confirmationTrigger = useRef<HTMLButtonElement>(null);
  const requestInFlight = useRef(false);
  const [settings, setSettings] = useState<Settings>();
  const [draft, setDraft] = useState<CalendarPreferences>();
  const [link, setLink] = useState('');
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

  async function save(action: 'enable' | 'save' | 'rotate' | 'disable') {
    if (!settings || requestInFlight.current) return;
    requestInFlight.current = true;
    setBusy(true);
    setError('');
    setMessage('');
    setConfirm(undefined);
    try {
      apply(
        await api(path, 'POST', {
          action,
          version: settings.version,
          ...(action === 'enable' || action === 'save' ? { preferences: draft } : {}),
        }),
      );
      setMessage(
        {
          enable: 'Enlace generado.',
          save: 'Preferencias guardadas.',
          rotate: 'Sustituye el enlace anterior en tu calendario.',
          disable: 'Sincronización desactivada.',
        }[action],
      );
    } catch (reason) {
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
      <section className="profile-preferences-content" aria-labelledby={title} aria-busy={busy}>
        <div className="calendar-hero">
          <div>
            <h2 id={title}>Tus tareas, también en tu calendario.</h2>
            <p>Consulta tus próximos compromisos desde tu calendario habitual.</p>
          </div>
          <NeckerchiefMascot kind="calendar" className="calendar-mascot-desktop" />
        </div>

        <div className="calendar-providers" aria-label="Cómo suscribirte" role="group">
          {providers.map(([name, Icon]) => (
            <button
              key={name}
              type="button"
              className="secondary"
              aria-pressed={name === provider}
              aria-controls={instructionsId}
              disabled={providerBusy}
              onClick={() => {
                setProvider(name === provider ? undefined : name);
                setProviderError('');
                setConfirmDisconnect(undefined);
              }}
            >
              <Icon size={17} aria-hidden="true" /> {name}
            </button>
          ))}
        </div>
        <div id={instructionsId} hidden={!provider} className="calendar-provider-instructions">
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
          ) : <p>{instructions}</p>}
          {id && (providerError || callbackError === id) &&
            <p role="alert">{providerError || 'No se completó la autorización del calendario.'}</p>}
          {provider === 'Apple Calendar' && link && (
            <a className="text-link" href={link} target="_blank" rel="noopener noreferrer">
              Sincronizar con Apple Calendar
            </a>
          )}
          {provider === 'Google Calendar' && !automatic && !providerLoading && !providerUnavailable && (
            <a
              className="text-link"
              href="https://calendar.google.com/"
              target="_blank"
              rel="noreferrer"
            >
              Abrir Google Calendar
            </a>
          )}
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
          <>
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
            <div className="calendar-actions">
              {settings.enabled ? (
                changed && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() => void save('save')}
                  >
                    Guardar preferencias
                  </button>
                )
              ) : (
                <button
                  type="button"
                  className="primary"
                  disabled={busy}
                  onClick={() => void save('enable')}
                >
                  Conectar calendario
                </button>
              )}
            </div>
            {link && (
              <>
                <div className="calendar-actions">
                  <button type="button" className="primary" onClick={() => void copy()}>
                    <Copy size={16} aria-hidden="true" /> Copiar enlace
                  </button>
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
            {settings.enabled && !link && <p>Reutiliza el enlace guardado o genera uno nuevo.</p>}
          </>
        )}
        {settings?.enabled && (
          <>
            <p>Este enlace es privado. Quien lo tenga puede ver las tareas incluidas.</p>
            <p>Las actualizaciones dependen de tu proveedor.</p>
            <details className="calendar-scope-options calendar-link-management">
              <DisclosureSummary icon={Link2}>Gestionar enlace</DisclosureSummary>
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
          </>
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
