import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from '@/auth/AuthContext';
import { RealtimeProvider } from '@/lib/realtime';
import { Shell } from '@/layout/Shell';
import { ChangePasswordPage, FullScreenLoader, LoginPage, SetupPage, usePublicInfo } from '@/pages/Auth';
import Dashboard from '@/pages/Dashboard';
import { NAV } from '@/layout/nav';
import { Empty } from '@/components/ui';
import { Lock } from 'lucide-react';

export default function App() {
  const { me, loading } = useAuth();
  const info = usePublicInfo();

  if (loading || (!me && info.isLoading)) return <FullScreenLoader />;
  if (!me) {
    if (info.isError) return <FullScreenLoader error="Impossible de joindre le serveur TF POOL. Vérifiez qu’il est démarré et que ce poste est sur le même réseau." onRetry={() => void info.refetch()} />;
    return info.data?.needsSetup ? <SetupPage /> : <LoginPage />;
  }
  if (me.user.mustChangePassword) return <ChangePasswordPage />;

  return (
    <RealtimeProvider>
      <Routes>
        <Route element={<Shell />}>
          <Route index element={<Guard perms={['dashboard.view']}><Dashboard /></Guard>} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </RealtimeProvider>
  );
}

function Guard({ perms, children }: { perms: Parameters<ReturnType<typeof useAuth>['can']>; children: React.ReactNode }) {
  const { can } = useAuth();
  if (!can(...perms)) return <Empty icon={<Lock size={26} />} title="Accès non autorisé">Votre rôle ne permet pas d’accéder à cette rubrique. Contactez le gérant si nécessaire.</Empty>;
  return <>{children}</>;
}
void NAV;
