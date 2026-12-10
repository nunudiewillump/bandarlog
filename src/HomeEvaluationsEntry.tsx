import { useEffect, useState } from 'react';
import { api } from './api';
import { NeckerchiefMascot } from './NeckerchiefMascot';

export default function HomeEvaluationsEntry({
  onOpen,
  desktop = false,
}: {
  onOpen: (id?: string) => void;
  desktop?: boolean;
}) {
  const [pending, setPending] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void api('/group-evaluations/pending')
      .then((result) => {
        if (active && typeof result?.id === 'string') setPending(result.id);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  if (!pending) return null;
  return (
    <div className={desktop ? 'desktop-evaluation-sign' : 'mobile-evaluation-entry'}>
      <button type="button" className="pending-evaluation-sign" onClick={() => onOpen(pending)}>
        <span className="pending-evaluation-art">
          <NeckerchiefMascot kind="evaluation" />
          <span className="pending-evaluation-label">Evaluación pendiente</span>
        </span>
      </button>
    </div>
  );
}
