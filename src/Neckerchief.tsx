import { useId } from 'react';
import type { ScoutGroup } from './types';

export function FriendshipKnot() {
  return (
    <g stroke="#22170e" strokeOpacity=".24" strokeWidth=".7" strokeLinejoin="round">
      <path d="M1 4Q1 1 4 1H11L13 5 10 11 2 9Z" fill="var(--mascot-primary, #d75a9e)" />
      <path d="M16 1Q19 1 19 4V11L15 13 9 10 11 2Z" fill="var(--mascot-secondary, #7b3d93)" />
      <path d="M19 16Q19 19 16 19H9L7 15 10 9 18 11Z" fill="var(--mascot-primary, #d75a9e)" />
      <path d="M4 19Q1 19 1 16V9L5 7 11 10 9 18Z" fill="var(--mascot-secondary, #7b3d93)" />
    </g>
  );
}

export function Neckerchief({
  group,
}: {
  group?: Pick<ScoutGroup, 'colorPrimary' | 'colorSecondary'>;
}) {
  const shapeId = useId();
  const shape =
    'M6 4Q26 10 46 4L45 13Q39 23 30 30L41 49Q45 57 42 57Q31 54 26 39Q20 53 9 57Q7 56 10 49L22 30Q13 23 7 13Z M14 13Q19 20 26 25Q33 20 38 13Q26 17 14 13Z';
  return (
    <svg
      className="profile-neckerchief"
      viewBox="0 0 52 60"
      aria-hidden="true"
      focusable="false"
      style={{
        '--mascot-primary': group?.colorPrimary,
        '--mascot-secondary': group?.colorSecondary,
      } as React.CSSProperties}
    >
      <defs>
        <clipPath id={shapeId}>
          <path d={shape} clipRule="evenodd" />
        </clipPath>
      </defs>
      <path d={shape} fillRule="evenodd" fill="var(--mascot-primary, #d75a9e)" />
      <g clipPath={`url(#${shapeId})`} fill="var(--mascot-secondary, #7b3d93)">
        <path d="M3 9 13 4 17 9 4 15ZM8 20 22 13 25 17 11 26ZM49 9 39 4 35 9 48 15ZM44 20 30 13 27 17 41 26Z" />
        <path d="M12 38 22 47 20 52 9 43ZM5 50 14 56 11 60 4 57ZM40 38 30 47 32 52 43 43ZM47 50 38 56 41 60 48 57Z" />
      </g>
      <g transform="translate(18 24) rotate(-8 8 8) scale(.8)">
        <FriendshipKnot />
      </g>
    </svg>
  );
}
