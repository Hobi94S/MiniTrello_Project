import { Navigate, Outlet, Route, Routes } from 'react-router-dom';
import { RealtimeProvider } from '@neon/realtime-react';
import { AppProvider } from './contexts/AppContext';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { CardDetailsProvider } from './contexts/CardDetailsContext';
import { CardProvider } from './contexts/CardContext';
import { AppShell } from './components/AppShell';
import { AuthPage } from './pages/AuthPage';
import { BoardPage } from './pages/BoardPage';
import { HomePage } from './pages/HomePage';
import { NotFoundPage } from './pages/Pages';
import { ProjectsPage } from './pages/ProjectsPage';
import { UsersPage } from './pages/UsersPage';
import { realtimeClient } from './lib/backend';

function ProtectedRoutes() {
  const { user, loading } = useAuth();
  if (loading) return <main className="setup-page"><p role="status">Verificando sessão…</p></main>;
  if (!user) return <Navigate to="/entrar" replace />;

  const content = (
    <CardDetailsProvider>
      <CardProvider><Outlet /></CardProvider>
    </CardDetailsProvider>
  );
  return realtimeClient
    ? <RealtimeProvider client={realtimeClient}>{content}</RealtimeProvider>
    : content;
}

export function App() {
  return (
    <AppProvider>
      <AuthProvider>
        <Routes>
          <Route path="/entrar" element={<AuthPage />} />
          <Route element={<ProtectedRoutes />}>
            <Route element={<AppShell />}>
              <Route index element={<Navigate to="/inicio" replace />} />
              <Route path="inicio" element={<HomePage />} />
              <Route path="projetos" element={<ProjectsPage />} />
              <Route path="projetos/:projectId" element={<BoardPage />} />
              <Route path="usuarios" element={<UsersPage />} />
              <Route path="*" element={<NotFoundPage />} />
            </Route>
          </Route>
        </Routes>
      </AuthProvider>
    </AppProvider>
  );
}
