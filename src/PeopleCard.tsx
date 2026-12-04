import type { ReactNode } from 'react';
import type { User } from './types';
import './people-grid.css';

export const peopleRoleNames: Record<User['role'], string> = {
  admin: 'Administrador',
  coordination: 'Coordinación',
  member: 'Miembro',
};

export function peopleGridColumns(count: number) {
  return count > 100 ? 8 : count > 50 ? 4 : 3;
}

function dismissPreview(card: HTMLDetailsElement) {
  if (card.dataset.preview !== 'true') return;
  delete card.dataset.preview;
  card.open = false;
}

export function PeopleCard({
  name,
  photo,
  role,
  group,
  children,
}: {
  name: string;
  photo: ReactNode;
  role: string;
  group: string;
  children: ReactNode;
}) {
  return (
    <details
      className="people-card"
      name={group}
      onPointerEnter={({ currentTarget, pointerType }) => {
        if (pointerType !== 'mouse' || currentTarget.open) return;
        currentTarget.dataset.preview = 'true';
        currentTarget.open = true;
      }}
      onPointerLeave={({ currentTarget }) => {
        if (!currentTarget.contains(document.activeElement)) dismissPreview(currentTarget);
      }}
      onBlur={({ currentTarget, relatedTarget }) => {
        if (!currentTarget.contains(relatedTarget) && !currentTarget.matches(':hover')) {
          dismissPreview(currentTarget);
        }
      }}
      onKeyDown={(event) => {
        const card = event.currentTarget;
        if (event.key !== 'Escape' || event.defaultPrevented || !card.open) return;
        event.preventDefault();
        delete card.dataset.preview;
        card.open = false;
        card.querySelector('summary')?.focus();
      }}
    >
      <summary
        className="people-card-summary"
        onClick={(event) => {
          const card = event.currentTarget.parentElement as HTMLDetailsElement;
          if (!card.open || card.dataset.preview !== 'true') return;
          // A click on a preview keeps it open; a second click uses the native toggle.
          event.preventDefault();
          delete card.dataset.preview;
        }}
      >
        {photo}
        <span className="people-card-identity">
          <strong>{name}</strong>
          <small>{role}</small>
        </span>
      </summary>
      <div
        className="people-card-detail"
        onPointerDown={(event) => {
          // Keep the card open while using a nested disclosure or a portaled select.
          const card = event.currentTarget.parentElement as HTMLDetailsElement;
          delete card.dataset.preview;
        }}
      >
        {children}
      </div>
    </details>
  );
}
