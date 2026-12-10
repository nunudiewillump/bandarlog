import { ChefHat, Drama, Heart, Megaphone, Tent, Wrench } from 'lucide-react';

const icons = new Map([
  ['chef', ChefHat],
  ['tent', Tent],
  ['megaphone', Megaphone],
  ['drama', Drama],
  ['tools', Wrench],
  ['heart', Heart],
]);

export function CommissionIcon({ c }: { c: { icon?: string; iconUrl?: string | null } }) {
  const Icon = (c.icon && icons.get(c.icon)) || Tent;
  return (
    <span className={'commission-icon ' + (c.icon ?? '')} aria-hidden="true">
      {c.iconUrl ? <img className="generated-icon" src={c.iconUrl} alt="" /> : <Icon size={28} />}
    </span>
  );
}
