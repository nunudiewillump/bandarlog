import { useId } from 'react';
import type { ScoutGroup } from './types';

export function Neckerchief({
  group,
}: {
  group?: Pick<ScoutGroup, 'colorPrimary' | 'colorSecondary'>;
}) {
  const patternId = useId();
  return (
    <svg className="profile-neckerchief" viewBox="0 0 52 60" aria-hidden="true" focusable="false">
      <defs>
        <pattern
          id={patternId}
          patternUnits="userSpaceOnUse"
          width="12"
          height="12"
          patternTransform="rotate(35)"
        >
          <rect width="12" height="12" fill={group?.colorPrimary || '#d75a9e'} />
          <rect width="6" height="12" fill={group?.colorSecondary || '#7b3d93'} />
        </pattern>
      </defs>
      <path
        d="M4 8Q26-2 48 8L34 34 31 38 38 54 26 49 14 54 21 38 18 34Z M13 9Q26 16 39 9L26 30Z"
        fillRule="evenodd"
        fill={`url(#${patternId})`}
        stroke={group?.colorSecondary || '#633174'}
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <path
        d="M21 30 31 30 32 39 20 39Z"
        fill={`url(#${patternId})`}
        stroke={group?.colorSecondary || '#633174'}
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <path
        d="m23 32 6 5"
        stroke={group?.colorPrimary || '#ed9cc5'}
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}
