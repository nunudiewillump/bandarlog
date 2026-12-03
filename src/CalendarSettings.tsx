import { Folder, Users } from 'lucide-react';
import { DisclosureSummary } from './DisclosureSummary';
import { useRef, useState } from 'react';
import { Apple, Calendar, CalendarDays, Copy, Link2, Mail } from 'lucide-react';
import type { CalendarPreferences, CalendarSettings as Settings } from '../shared/calendar-sync';
import { api } from './api';
import { NeckerchiefMascot } from './NeckerchiefMascot';

const path = '/calendar/settings';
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
      className="calendar-settings"
      onToggle={(event) => {
        if (event.target === event.currentTarget && event.currentTarget.open) void load();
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
                  onClick={() => setProvider(name)}
                >
                  <Icon size={17} aria-hidden="true" /> {name}
                </button>
              ))}
            </div>
            <div className="calendar-actions">
              {provider === 'Apple Calendar' && appleHref && !busy ? (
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
              {provider === 'Google Calendar' && link && (
                <a className="text-link" href="https://calendar.google.com/" target="_blank" rel="noopener noreferrer">
                  Abrir Google Calendar
                </a>
              )}
            </div>
          </div>
          <NeckerchiefMascot kind="calendar" className="calendar-mascot-desktop" />
        </div>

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
      </section>
    </details>
  );
}
