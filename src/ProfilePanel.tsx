import { CircleHelp, Settings, SlidersHorizontal } from 'lucide-react';
import { DisclosureSummary } from './DisclosureSummary';
import { lazy, Suspense, useRef, useState, type MouseEvent } from 'react';
import { Neckerchief } from './Neckerchief';
import { SessionSettings } from './SessionSettings';
import { LogOut, Pencil } from 'lucide-react';
import type { User, ScoutGroup } from './types';
import { api } from './api';
import { ProfileForm, profilePreferences } from './ProfileForm';
import './profile-panel.css';
import { TutorialStats } from './TutorialStats';
import { DeviceNotifications } from './DeviceNotifications';

const CalendarSettings = lazy(() => import('./CalendarSettings'));
const ProductFeedback = lazy(() => import('./ProductFeedback').then(({ ProductFeedback }) => ({
  default: ProductFeedback,
})));

type Props = {
  group?: ScoutGroup;
  calendarSyncEnabled: boolean;
  productFeedbackEnabled: boolean;
  onViewPresentation?: (event: MouseEvent<HTMLButtonElement>) => void;
  onReplayTutorial?: () => void;
  onReplayAdminGuide?: () => void;
  onPreviewAdminGuide?: () => void;
  user: User;
  busy: boolean;
  run: (fn: () => Promise<void>, message?: string) => Promise<boolean>;
  onSaved: (user: User) => void;
  onLogout: () => void | Promise<void>;
};
export function ProfilePanel({
  group,
  calendarSyncEnabled,
  productFeedbackEnabled,
  user,
  busy,
  run,
  onSaved,
  onLogout,
  onReplayTutorial,
  onViewPresentation,
  onReplayAdminGuide,
  onPreviewAdminGuide,
}: Props) {
  const [editing, setEditing] = useState<'profile' | 'notifications' | null>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const noticeButton = useRef<HTMLButtonElement>(null);
  const current = profilePreferences(user);
  const days = Array.isArray(current.reminderDays) ? current.reminderDays : [7, 3];
  const initials = user.name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0])
    .join('')
    .toUpperCase();
  function finish() {
    const target = editing === 'profile' ? editButton : noticeButton;
    setEditing(null);
    requestAnimationFrame(() => target.current?.focus());
  }
  return (
    <div className="profile-overview">
      <section className="profile-identity" aria-label="Información personal">
        {editing === 'profile' ? (
          <ProfileForm
            key="profile"
            mode="profile"
            user={user}
            busy={busy}
            run={run}
            onSaved={onSaved}
            onDone={finish}
            onCancel={finish}
          />
        ) : (
          <>
            <div className="profile-photo-display">
              {user.avatarUrl ? (
                <img src={user.avatarUrl} alt="Tu foto de perfil" />
              ) : (
                <span aria-label="Foto de perfil sin configurar">{initials || '?'}</span>
              )}
            </div>
            <dl className="profile-information">
              <div>
                <dt>Nombre</dt>
                <dd>{user.name}</dd>
              </div>
              <div>
                <dt>Correo electrónico</dt>
                <dd>{user.email}</dd>
              </div>
              <div>
                <dt>Grupo Scout</dt>
                <dd className="profile-group">
                  <Neckerchief group={group} />
                  <span>{group?.name || 'Tu grupo'}</span>
                </dd>
              </div>
            </dl>
            <button
              type="button"
              className="secondary profile-edit-trigger"
              ref={editButton}
              disabled={busy}
              onClick={() => setEditing('profile')}
            >
              <Pencil size={17} />
              Editar perfil
            </button>
          </>
        )}
      </section>
      <div className="profile-sections">
        {group && user.role === 'admin' && (
          <details className="profile-group-settings">
            <DisclosureSummary icon={Settings}>Configurar grupo</DisclosureSummary>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                void run(async () => {
                  await api('/group', 'PATCH', {
                    name: f.get('groupName'),
                    colorPrimary: f.get('colorPrimary'),
                    colorSecondary: f.get('colorSecondary'),
                  });
                });
              }}
            >
              <label>
                Nombre del grupo
                <input name="groupName" defaultValue={group.name} required maxLength={100} />
              </label>
              <label>
                Primer color de la pañoleta
                <input type="color" name="colorPrimary" defaultValue={group.colorPrimary} />
              </label>
              <label>
                Segundo color de la pañoleta
                <input type="color" name="colorSecondary" defaultValue={group.colorSecondary} />
              </label>
              <p>Enlace privado del grupo</p>
              <a href={'/g/' + group.privateId + '/'}>
                {location.origin + '/g/' + group.privateId + '/'}
              </a>
              <button className="primary" disabled={busy}>
                Guardar grupo
              </button>
            </form>
          </details>
        )}
        <details
          className="profile-preferences"
          onToggle={(event) => {
            if (!event.currentTarget.open && editing === 'notifications') setEditing(null);
          }}
        >
          <DisclosureSummary icon={SlidersHorizontal}>Preferencias</DisclosureSummary>
          <div className="profile-preferences-content">
            {editing === 'notifications' ? (
              <ProfileForm
                key="notifications"
                mode="notifications"
                user={user}
                busy={busy}
                run={run}
                onSaved={onSaved}
                onDone={finish}
                onCancel={finish}
              />
            ) : (
              <section className="profile-notice-summary">
                <h2>Avisos de tareas</h2>
                <p>
                  {current.notifications === false
                    ? 'Avisos por correo desactivados.'
                    : days.length
                      ? `Recordatorios ${days.join(' y ')} días antes del vencimiento.`
                      : 'Sin recordatorios previos al vencimiento.'}
                </p>
                {current.notifications !== false && (
                  <p>
                    {[
                      current.evaluations !== false && "Evaluaciones",
                      current.creation !== false && 'Creación',
                      current.updates !== false && 'actualizaciones',
                      current.onDue !== false && 'vencimiento',
                      current.overdueWeekly !== false && 'vencidas cada semana',
                      current.overdueDaily === true && 'vencidas cada día',
                    ]
                      .filter(Boolean)
                      .join(' · ') || 'Sin avisos adicionales.'}
                  </p>
                )}
                <button
                  type="button"
                  className="secondary"
                  ref={noticeButton}
                  disabled={busy}
                  onClick={() => setEditing('notifications')}
                >
                  Configurar avisos
                </button>
              </section>
            )}
            <DeviceNotifications userId={user.id} />
            <section className="profile-appearance">
              <h2>Apariencia</h2>
              <label className="checkbox-line">
                <input
                  type="checkbox"
                  checked={current.forestEffects !== false}
                  disabled={busy}
                  onChange={(event) => {
                    const forestEffects = event.currentTarget.checked;
                    void run(
                      async () => {
                        await api('/profile', 'PATCH', { forestEffects });
                        const session = await api('/me');
                        onSaved(session.user);
                      },
                      forestEffects ? 'Copa y hojas activadas' : 'Copa y hojas ocultas',
                    );
                  }}
                />
                Mostrar copa y hojas
              </label>
              <p>Reacción al toque o al ratón, brisa y hojas que caen.</p>
            </section>
          </div>
        </details>
        {(onReplayTutorial || onViewPresentation) && (
          <details className="profile-help">
            <DisclosureSummary icon={CircleHelp}>Ayuda</DisclosureSummary>
            {onReplayTutorial && <button type="button" className="secondary" onClick={onReplayTutorial}>
              Repetir tutorial
            </button>}
            {onViewPresentation && <button type="button" className="secondary" onClick={onViewPresentation}>
              Ver presentación de Bandarlog
            </button>}
            {onPreviewAdminGuide && (
              <button type="button" className="secondary" onClick={onPreviewAdminGuide}>
                Probar bienvenida del administrador
              </button>
            )}
            {onReplayAdminGuide && (
              <button type="button" className="secondary" onClick={onReplayAdminGuide}>
                Repetir guía de administración
              </button>
            )}
            {user.role === 'admin' && <TutorialStats />}
          </details>
        )}
        {calendarSyncEnabled && (
          <Suspense fallback={<p role="status">Cargando Calendarios…</p>}>
            <CalendarSettings key={group?.id + user.id} />
          </Suspense>
        )}
        <SessionSettings />
        {productFeedbackEnabled && (
          <Suspense fallback={<p role="status">Cargando…</p>}>
            <ProductFeedback key={user.id} />
          </Suspense>
        )}
        <button
          type="button"
          className="text-link profile-logout"
          disabled={busy}
          onClick={() => void onLogout()}
        >
          <LogOut size={17} />
          Cerrar sesión
        </button>
      </div>
    </div>
  );
}
