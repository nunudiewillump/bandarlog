import type { ComponentProps } from 'react';
import type { LucideIcon } from 'lucide-react';

type Props = ComponentProps<'summary'> & { icon: LucideIcon };

export function DisclosureSummary({ icon: Icon, children, className, ...props }: Props) {
  return (
    <summary {...props} className={className ? 'disclosure-summary ' + className : 'disclosure-summary'}>
      <Icon className="disclosure-icon" size={19} aria-hidden="true" focusable="false" />
      <span className="disclosure-label">{children}</span>
    </summary>
  );
}
