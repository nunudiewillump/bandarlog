import { useLayoutEffect, useRef } from 'react';
import { NeckerchiefMascot } from './NeckerchiefMascot';
import './mobile-completion-vine.css';

export function MobileCompletionVine({ eventId }: { eventId: number }) {
  const layer = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const stage = layer.current;
    const header = stage?.parentElement;
    const workspace = stage?.closest('.workspace');
    const home = workspace?.querySelector('.mobile-focus');
    if (!stage || !header || !home) return;

    const alignVine = () => {
      const summary = home.querySelector('.focus-counts');
      if (!summary?.getClientRects().length) {
        stage.removeAttribute('data-home-vine-ready');
        return;
      }
      stage.style.setProperty('--home-vine-drop', `${Math.round(summary.getBoundingClientRect().bottom)}px`);
      stage.style.setProperty('--home-vine-header-bottom', `${Math.round(header.getBoundingClientRect().bottom)}px`);
      stage.setAttribute('data-home-vine-ready', '');
    };
    alignVine();
    const observer = new ResizeObserver(alignVine);
    observer.observe(header);
    observer.observe(home);
    const notices = workspace?.querySelector('.home-notices');
    if (notices) observer.observe(notices);
    window.addEventListener('scroll', alignVine, { passive: true, capture: true });
    return () => {
      observer.disconnect();
      window.removeEventListener('scroll', alignVine, true);
    };
  }, []);

  return (
    <div ref={layer} className="task-celebration" aria-hidden="true" data-completion-event={eventId}>
      <div className="vine-swing"><NeckerchiefMascot kind="task" /></div>
    </div>
  );
}
