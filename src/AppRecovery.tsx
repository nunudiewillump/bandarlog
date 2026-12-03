import { Component, type ReactNode } from 'react';
import './app-recovery.css';

export class AppRecovery extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="app-recovery" aria-labelledby="app-recovery-title">
        <section>
          <h1 id="app-recovery-title">No se pudo mostrar esta pantalla</h1>
          <p>Recarga Bandarlog para volver a abrirla.</p>
          <button type="button" className="primary" onClick={() => window.location.reload()}>
            Recargar Bandarlog
          </button>
        </section>
      </main>
    );
  }
}
