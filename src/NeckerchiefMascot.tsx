import { FriendshipKnot } from './Neckerchief';

const poses = {
  task: ['/monkey-vine-2d.webp', 569, 650],
  evaluation: ['/evaluation-pending-long-vine.webp', 560, 820],
  wave: ['/monkey-wave-2d.png', 210, 240],
  horn: ['/monkey-trumpeter-2d.webp', 350, 400],
  calendar: ['/calendar-monkey.webp', 360, 400],
} as const;

export function NeckerchiefMascot({
  kind,
  className = '',
}: {
  kind: keyof typeof poses;
  className?: string;
}) {
  const [src, width, height] = poses[kind];
  return (
    <span
      className={`neckerchief-mascot neckerchief-mascot-${kind} ${className}`}
      aria-hidden="true"
    >
      <img src={src} width={width} height={height} alt="" decoding="async" />
      {kind !== 'horn' && (
        <svg className="mascot-friendship-knot" viewBox="0 0 20 20" focusable="false">
          <FriendshipKnot />
        </svg>
      )}
    </span>
  );
}
