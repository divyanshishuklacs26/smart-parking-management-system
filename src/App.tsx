import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from './lib/api';
import { LandingPage, type AppPage } from './components/LandingPage';
import { WorkspaceShell } from './components/WorkspaceShell';
import { DashboardPage } from './components/DashboardPage';
import { OverviewDashboard } from './components/OverviewDashboard';
import { ReserveSlotPage } from './components/ReserveSlotPage';
import { MyReservationsPage } from './components/MyReservationsPage';
import { AnalyticsPage } from './components/AnalyticsPage';
import { NotificationsPage } from './components/NotificationsPage';
import { SettingsPage } from './components/SettingsPage';
import { AttendantConsolePage } from './components/AttendantConsolePage';
import { ParkingAssistantPage } from './components/ParkingAssistantPage';
import { AuthModal } from './components/AuthModal';
import { ToastStack, type ToastMessage } from './components/Toast';
import type {
  AnalyticsResponse,
  NotificationItem,
  OverviewResponse,
  UserProfile,
} from './types/parking';

export default function App() {
  const [page, setPage] = useState<AppPage>('landing');
  const [preselectedZoneId, setPreselectedZoneId] = useState<string | undefined>(undefined);
  const [preselectedSlotId, setPreselectedSlotId] = useState<string | undefined>(undefined);

  // Auth session strictly in React memory (never localStorage/sessionStorage)
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<UserProfile | null>(null);

  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<
    'driver-login' | 'driver-register' | 'attendant' | 'admin'
  >('driver-login');

  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [analytics, setAnalytics] = useState<AnalyticsResponse | null>(null);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loadingWorkspace, setLoadingWorkspace] = useState(true);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const notify = useCallback((type: 'success' | 'error', message: string) => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev, { id, type, message }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const refreshAllData = useCallback(async () => {
    setLoadingWorkspace(true);
    try {
      const tzOffset = new Date().getTimezoneOffset();
      const [overviewData, analyticsData, notifData] = await Promise.all([
        apiFetch<OverviewResponse>('/api/overview', {}, token),
        apiFetch<{ analytics: AnalyticsResponse }>(
          `/api/analytics?tzOffsetMinutes=${encodeURIComponent(String(tzOffset))}`,
          {},
          token
        ),
        apiFetch<{ notifications: NotificationItem[]; unreadCount: number }>(
          '/api/notifications',
          {},
          token
        ),
      ]);
      setOverview(overviewData);
      setAnalytics(analyticsData.analytics);
      setNotifications(notifData.notifications);
      setUnreadCount(notifData.unreadCount);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Unable to refresh parking lot data.');
    } finally {
      setLoadingWorkspace(false);
    }
  }, [token, notify]);

  useEffect(() => {
    refreshAllData();
  }, [refreshAllData]);

  useEffect(() => {
    if (typeof EventSource === 'undefined') return;
    const source = new EventSource('/api/events');
    let timer: ReturnType<typeof setTimeout> | null = null;

    const handleParkingUpdated = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        refreshAllData();
      }, 250);
    };

    source.addEventListener('parking_updated', handleParkingUpdated);
    return () => {
      if (timer) clearTimeout(timer);
      source.removeEventListener('parking_updated', handleParkingUpdated);
      source.close();
    };
  }, [refreshAllData]);

  function handleNavigate(nextPage: AppPage, zoneId?: string, slotId?: string) {
    setPreselectedZoneId(zoneId);
    setPreselectedSlotId(slotId);
    setPage(nextPage);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function handleOpenAuth(
    mode: 'driver-login' | 'driver-register' | 'attendant' | 'admin' = 'driver-login'
  ) {
    setAuthModalMode(mode);
    setAuthModalOpen(true);
  }

  function handleAuthenticated(nextToken: string, nextUser: UserProfile) {
    setToken(nextToken);
    setUser(nextUser);
  }

  function handleSignOut() {
    setToken(null);
    setUser(null);
    notify('success', 'Signed out cleanly.');
  }

  async function handleMarkAllRead() {
    if (!token) return;
    try {
      await apiFetch('/api/notifications/read', { method: 'POST' }, token);
      setNotifications((prev) => prev.map((n) => ({ ...n, unread: false })));
      setUnreadCount(0);
      notify('success', 'All notifications marked as read.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Could not mark notifications read.');
    }
  }

  return (
    <>
      {page === 'landing' ? (
        <LandingPage
          overview={overview}
          user={user}
          onNavigate={(p, z) => handleNavigate(p, z)}
          onOpenAuth={handleOpenAuth}
        />
      ) : (
        <WorkspaceShell
          activePage={page}
          user={user}
          unreadNotifications={unreadCount}
          availableCount={overview?.summary.available}
          totalCount={overview?.summary.total}
          onNavigate={(p) => handleNavigate(p)}
          onOpenAuth={handleOpenAuth}
          onSignOut={handleSignOut}
        >
          {page === 'dashboard' && (
            <DashboardPage
              user={user}
              overview={overview}
              analytics={analytics}
              loading={loadingWorkspace}
              onRefresh={refreshAllData}
              onNavigate={(p, z) => handleNavigate(p, z)}
            />
          )}

          {page === 'map' && (
            <OverviewDashboard
              overview={overview}
              loading={loadingWorkspace}
              onRefresh={refreshAllData}
              onReserveSlot={(zId, sId) => handleNavigate('reserve', zId, sId)}
              onNavigate={(p) => handleNavigate(p)}
            />
          )}

          {page === 'reserve' && (
            <ReserveSlotPage
              zones={overview?.zones ?? []}
              initialZoneId={preselectedZoneId}
              initialSlotId={preselectedSlotId}
              user={user}
              token={token}
              onRequireAuth={() => handleOpenAuth('driver-login')}
              onAuthenticated={handleAuthenticated}
              onReservationCreated={refreshAllData}
              onNavigate={(p) => handleNavigate(p)}
              onNotify={notify}
            />
          )}

          {page === 'assistant' && (
            <ParkingAssistantPage
              user={user}
              token={token}
              overview={overview}
              onOpenAuth={handleOpenAuth}
              onAuthenticated={handleAuthenticated}
              onReservationCreated={refreshAllData}
              onNavigate={(p, z, s) => handleNavigate(p, z, s)}
              onNotify={notify}
            />
          )}

          {page === 'reservations' && (
            <MyReservationsPage
              user={user}
              token={token}
              onOpenAuth={handleOpenAuth}
              onAuthenticated={handleAuthenticated}
              onMutated={refreshAllData}
              onNavigate={(p) => handleNavigate(p)}
              onNotify={notify}
            />
          )}

          {page === 'analytics' && (
            <AnalyticsPage
              analytics={analytics}
              zones={overview?.zones ?? []}
              loading={loadingWorkspace}
              onRefresh={refreshAllData}
              onNotify={notify}
            />
          )}

          {page === 'notifications' && (
            <NotificationsPage
              user={user}
              notifications={notifications}
              unreadCount={unreadCount}
              loading={loadingWorkspace}
              onRefresh={refreshAllData}
              onMarkAllRead={handleMarkAllRead}
              onOpenAuth={() => handleOpenAuth('driver-login')}
            />
          )}

          {page === 'settings' && (
            <SettingsPage
              user={user}
              token={token}
              onProfileUpdated={setUser}
              onOpenAuth={handleOpenAuth}
              onSignOut={handleSignOut}
              onNotify={notify}
            />
          )}

          {page === 'attendant' && (
            <AttendantConsolePage
              user={user}
              token={token}
              overview={overview}
              onAuthenticated={handleAuthenticated}
              onOpenAuth={handleOpenAuth}
              onMutated={refreshAllData}
              onNotify={notify}
            />
          )}
        </WorkspaceShell>
      )}

      <AuthModal
        open={authModalOpen}
        initialMode={authModalMode}
        onClose={() => setAuthModalOpen(false)}
        onAuthenticated={handleAuthenticated}
        onNotify={notify}
      />

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </>
  );
}
