import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from '@/auth/AuthContext';
import { RealtimeProvider } from '@/lib/realtime';
import { Shell } from '@/layout/Shell';
import { ChangePasswordPage, FullScreenLoader, LoginPage, SetupPage, usePublicInfo } from '@/pages/Auth';
import { PrintHost } from '@/components/Ticket';
import { OrderSavedHost } from '@/components/OrderSaved';
import { NAV } from '@/layout/nav';
import { Empty } from '@/components/ui';
import { Lock } from 'lucide-react';

const Dashboard = lazy(() => import('@/pages/Dashboard'));
const TablesPage = lazy(() => import('@/pages/tables/TablesPage'));
const CashPage = lazy(() => import('@/pages/Cash'));
const SettingsPage = lazy(() => import('@/pages/settings/SettingsPage'));
const OrdersPage = lazy(() => import('@/pages/orders/OrdersPage'));
const StockPage = lazy(() => import('@/pages/stock/StockPage'));
const CustomersPage = lazy(() => import('@/pages/customers/CustomersPage'));
const ReservationsPage = lazy(() => import('@/pages/reservations/ReservationsPage'));
const EmployeesPage = lazy(() => import('@/pages/employees/EmployeesPage'));
const JournalPage = lazy(() => import('@/pages/journal/JournalPage'));
const TournamentsPage = lazy(() => import('@/pages/tournaments/TournamentsPage'));
const FinancePage = lazy(() => import('@/pages/finance/FinancePage'));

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
      <PrintHost />
      <OrderSavedHost />
      <Routes>
        <Route element={<Shell />}>
          <Route index element={<Guard perms={['dashboard.view']}><Dashboard /></Guard>} />
          <Route path="tables" element={<Guard perms={['tables.view']}><TablesPage /></Guard>} />
          <Route path="caisse" element={<Guard perms={['cash.view', 'payments.create', 'cash.register']}><CashPage /></Guard>} />
          <Route path="commandes" element={<Guard perms={['orders.view']}><OrdersPage /></Guard>} />
          <Route path="stock" element={<Guard perms={['products.view', 'stock.view']}><StockPage /></Guard>} />
          <Route path="clients" element={<Guard perms={['customers.view']}><CustomersPage /></Guard>} />
          <Route path="reservations" element={<Guard perms={['reservations.view']}><ReservationsPage /></Guard>} />
          <Route path="employes" element={<Guard perms={['users.view']}><EmployeesPage /></Guard>} />
          <Route path="journal" element={<Guard perms={['activity.view']}><JournalPage /></Guard>} />
          <Route path="tournois" element={<Guard perms={['tournaments.view']}><TournamentsPage /></Guard>} />
          <Route path="finances" element={<Guard perms={['finance.view']}><FinancePage /></Guard>} />
          <Route path="parametres" element={<Guard perms={['settings.view', 'settings.manage', 'tariffs.view', 'tables.manage']}><SettingsPage /></Guard>} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </RealtimeProvider>
  );
}

function Guard({ perms, children }: { perms: Parameters<ReturnType<typeof useAuth>['can']>; children: React.ReactNode }) {
  const { can } = useAuth();
  if (!can(...perms)) return <Empty icon={<Lock size={26} />} title="Accès non autorisé">Votre rôle ne permet pas d’accéder à cette rubrique. Contactez le gérant si nécessaire.</Empty>;
  return <Suspense fallback={<div className="skeleton" style={{ height: 240, borderRadius: 20 }} />}>{children}</Suspense>;
}
void NAV;
