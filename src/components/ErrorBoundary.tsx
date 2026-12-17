import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
  /** Muda ao navegar: a tela com erro é descartada e a próxima abre normalmente. */
  resetKey?: string;
}

interface State {
  failed: boolean;
  resetKey?: string;
}

/**
 * Se uma tela quebrar, o resto do app continua de pé: a pessoa vê um aviso curto,
 * pode recarregar ou voltar ao início, e o que ela guardou (freezer, planner, lista) não é tocado.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { failed: false, resetKey: this.props.resetKey };

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true };
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    return props.resetKey !== state.resetKey ? { failed: false, resetKey: props.resetKey } : null;
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // Só no console do aparelho: nada de dados da pessoa sai daqui.
    console.error('Tela com erro:', error, info.componentStack);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="page">
        <section className="card crash" role="alert">
          <h1>Esta tela não abriu</h1>
          <p>Seus dados estão salvos. Recarregue ou volte ao início.</p>
          <button type="button" className="btn" onClick={() => window.location.reload()}>
            Recarregar
          </button>{' '}
          <a className="btn ghost" href="#/">
            Ir para o início
          </a>
        </section>
      </div>
    );
  }
}
