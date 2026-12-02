import { useEffect, useRef, useState } from 'react';
import { lockBodyScroll } from './body-scroll';

export function useProjectMapFullscreen() {
  const [expanded, setExpanded] = useState(false);
  const native = useRef(false);

  useEffect(() => {
    function changed() {
      if (native.current && !document.fullscreenElement) {
        native.current = false;
        setExpanded(false);
      }
    }
    document.addEventListener('fullscreenchange', changed);
    return () => {
      document.removeEventListener('fullscreenchange', changed);
      if (native.current && document.fullscreenElement === document.documentElement)
        void document.exitFullscreen().catch(() => {});
    };
  }, []);

  useEffect(() => {
    if (expanded) return lockBodyScroll();
  }, [expanded]);

  async function toggleFullscreen() {
    if (expanded) {
      setExpanded(false);
      if (native.current && document.fullscreenElement === document.documentElement)
        await document.exitFullscreen().catch(() => {});
      native.current = false;
      return;
    }
    setExpanded(true);
    // Keep application dialogs and the map in the same fullscreen tree.
    if (document.fullscreenEnabled && !document.fullscreenElement) {
      try {
        await document.documentElement.requestFullscreen();
        native.current = true;
      } catch {
        // The fixed expanded map also supports embedded browsers.
      }
    }
  }

  return { fullscreen: expanded, toggleFullscreen };
}
