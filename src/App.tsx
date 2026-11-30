import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { Layout } from './components/Layout';
import { AuthProvider, useAuth } from './hooks/useAuth';
import { ThemeProvider } from './hooks/useTheme';
import { AkunPage } from './pages/AkunPage';
import { AuthPage } from './pages/AuthPage';
import { BerandaPage } from './pages/BerandaPage';
import { LaporanPage } from './pages/LaporanPage';
import { RekeningPage } from './pages/RekeningPage';

function LoadingScreen() {
  return (
    <div className="max-w-md md:max-w-3xl lg:max-w-5xl mx-auto min-h-screen bg-app md:border-x border-hairline flex flex-col items-center justify-center gap-3 text-muted">
      <Loader2 className="w-5 h-5 animate-spin text-income" aria-hidden="true" />
      <p className="text-xs">Memuat sesi...</p>
    </div>
  );
}

function AppRoutes() {
  const { user, loading } = useAuth();

  if (loading) {
    return <LoadingScreen />;
  }

  return (
    <Routes>
      <Route path="/auth" element={user ? <Navigate to="/" replace /> : <AuthPage />} />
      <Route element={user ? <Layout /> : <Navigate to="/auth" replace />}>
        <Route path="/" element={<BerandaPage />} />
        <Route path="/rekening" element={<RekeningPage />} />
        <Route path="/laporan" element={<LaporanPage />} />
        <Route path="/akun" element={<AkunPage />} />
      </Route>
      <Route path="*" element={<Navigate to={user ? '/' : '/auth'} replace />} />
    </Routes>
  );
}

export function App() {
  return (
    <ThemeProvider>
      <BrowserRouter>
        <AuthProvider>
          <AppRoutes />
        </AuthProvider>
      </BrowserRouter>
    </ThemeProvider>
  );
}

export default App;
