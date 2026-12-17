import { Suspense, lazy } from 'react';
import { AuthProvider, useAuth } from './lib/auth';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Login } from './screens/Login';

const AuthenticatedApp = lazy(() => import('./AuthenticatedApp'));

function AppRoutes() {
  const { user, loading, connectionError, refresh } = useAuth();

  if (loading) {
    return (
      <div className="auth-shell">
        <div className="card pad-card">
          <p className="small">Verificando acesso à área de membros…</p>
        </div>
      </div>
    );
  }

  if (!user && connectionError) {
    return (
      <div className="auth-shell">
        <div className="card pad-card" role="alert">
          <h1>Sem conexão</h1>
          <p className="small">Não consegui falar com o servidor. Confira a internet e tente de novo.</p>
          <button type="button" className="btn" onClick={() => void refresh()}>
            Tentar de novo
          </button>
        </div>
      </div>
    );
  }

  if (!user) {
    return <Login />;
  }

  return (
    <Suspense
      fallback={
        <div className="auth-shell">
          <div className="card pad-card">
            <p className="small">Preparando sua área de membros…</p>
          </div>
        </div>
      }
    >
      <AuthenticatedApp />
    </Suspense>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <AppRoutes />
      </AuthProvider>
    </ErrorBoundary>
  );
}
