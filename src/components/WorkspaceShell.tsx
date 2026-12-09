import { useState, type ReactNode } from 'react';
import {
  LayoutDashboard,
  Search,
  BookmarkCheck,
  Map as MapIcon,
  BarChart3,
  Bell,
  Settings,
  ShieldCheck,
  LogOut,
  LogIn,
  Menu,
  X,
  PanelLeftClose,
  PanelLeftOpen,
  Car,
  Sparkles,
} from 'lucide-react';
import type { AppPage } from './LandingPage';
import type { UserProfile } from '../types/parking';

interface WorkspaceShellProps {
  activePage: Exclude<AppPage, 'landing'>;
  user: UserProfile | null;
  unreadNotifications: number;
  availableCount?: number;
  totalCount?: number;
  onNavigate: (page: AppPage) => void;
  onOpenAuth: (mode?: 'driver-login' | 'driver-register' | 'attendant' | 'admin') => void;
  onSignOut: () => void;
  children: ReactNode;
}

const PAGE_TITLES: Record<Exclude<AppPage, 'landing'>, string> = {
  dashboard: 'Dashboard',
  reserve: 'Find Parking',
  assistant: 'AI Assistant',
  reservations: 'My Reservations',
  map: 'Parking Map',
  analytics: 'Analytics',
  notifications: 'Notifications',
  settings: 'Settings',
  attendant: 'Attendant Console',
};

export function WorkspaceShell({
  activePage,
  user,
  unreadNotifications,
  availableCount,
  totalCount,
  onNavigate,
  onOpenAuth,
  onSignOut,
  children,
}: WorkspaceShellProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const primaryNav: Array<{
    id: Exclude<AppPage, 'landing'>;
    label: string;
    icon: typeof LayoutDashboard;
    badge?: number;
  }> = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'reserve', label: 'Find Parking', icon: Search },
    { id: 'assistant', label: 'AI Assistant', icon: Sparkles },
    { id: 'reservations', label: 'My Reservations', icon: BookmarkCheck },
    { id: 'map', label: 'Parking Map', icon: MapIcon },
    { id: 'analytics', label: 'Analytics', icon: BarChart3 },
    {
      id: 'notifications',
      label: 'Notifications',
      icon: Bell,
      badge: unreadNotifications > 0 ? unreadNotifications : undefined,
    },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  const renderNavItem = (
    item: {
      id: Exclude<AppPage, 'landing'>;
      label: string;
      icon: typeof LayoutDashboard;
      badge?: number;
    },
    isCollapsed: boolean,
    isMobile = false
  ) => {
    const Icon = item.icon;
    const isActive = activePage === item.id;
    return (
      <button
        key={item.id}
        type="button"
        title={isCollapsed ? item.label : undefined}
        onClick={() => {
          onNavigate(item.id);
          if (isMobile) setMobileMenuOpen(false);
        }}
        className={`w-full flex items-center ${
          isCollapsed ? 'justify-center px-2.5' : 'justify-between px-3.5'
        } py-2.5 rounded-lg text-sm font-medium transition-colors duration-150 whitespace-nowrap ${
          isActive
            ? 'bg-blue-600 text-white shadow-sm'
            : 'text-slate-300 hover:bg-slate-900 hover:text-white'
        }`}
      >
        <span className="flex items-center gap-3 min-w-0">
          <Icon className="w-4 h-4 shrink-0" />
          {!isCollapsed && <span className="truncate">{item.label}</span>}
        </span>
        {!isCollapsed && item.badge !== undefined && (
          <span
            className={`ml-2 font-mono text-[11px] tabular-nums font-semibold px-1.5 py-0.5 rounded ${
              isActive ? 'bg-blue-700 text-white' : 'bg-slate-800 text-blue-300'
            }`}
          >
            {item.badge}
          </span>
        )}
      </button>
    );
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      {/* Collapsible Dark Navy Desktop Sidebar */}
      <aside
        className={`hidden lg:flex lg:flex-col bg-slate-950 text-slate-100 border-r border-slate-800 shrink-0 transition-[width] duration-200 ease-out sticky top-0 h-screen ${
          collapsed ? 'w-[74px]' : 'w-64'
        }`}
      >
        <div
          className={`px-4 py-4 border-b border-slate-800 flex items-center ${
            collapsed ? 'justify-center' : 'justify-between'
          } gap-2`}
        >
          {!collapsed && (
            <button
              type="button"
              onClick={() => onNavigate('landing')}
              className="flex items-center gap-2.5 text-left min-w-0"
            >
              <span className="w-8 h-8 rounded-lg bg-blue-600 flex items-center justify-center text-white shrink-0">
                <Car className="w-4 h-4" />
              </span>
              <span className="text-base font-bold tracking-tight text-white font-display whitespace-nowrap truncate">
                CampusPark
              </span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setCollapsed((prev) => !prev)}
            className="text-slate-400 hover:text-white hover:bg-slate-900 p-1.5 rounded-lg transition-colors"
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {collapsed ? (
              <PanelLeftOpen className="w-4 h-4" />
            ) : (
              <PanelLeftClose className="w-4 h-4" />
            )}
          </button>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
          {!collapsed && (
            <p className="px-3 pb-1.5 text-[11px] font-medium text-slate-500">Workspace</p>
          )}
          {primaryNav.map((item) => renderNavItem(item, collapsed))}

          <div className="pt-4 mt-4 border-t border-slate-800/80">
            {!collapsed && (
              <p className="px-3 pb-1.5 text-[11px] font-medium text-slate-500">Gate Operations</p>
            )}
            {renderNavItem(
              { id: 'attendant', label: 'Attendant Console', icon: ShieldCheck },
              collapsed
            )}
          </div>
        </nav>

        <div className="p-3.5 border-t border-slate-800">
          {user ? (
            collapsed ? (
              <div className="flex flex-col items-center gap-2">
                <button
                  type="button"
                  onClick={() => onNavigate('settings')}
                  title={`${user.name} (${user.role})`}
                  className="w-9 h-9 rounded-lg bg-slate-800 text-xs font-bold text-white flex items-center justify-center hover:bg-slate-700"
                >
                  {user.name
                    .split(' ')
                    .map((n) => n[0])
                    .join('')
                    .slice(0, 2)
                    .toUpperCase()}
                </button>
                <button
                  type="button"
                  onClick={onSignOut}
                  title="Sign Out"
                  aria-label="Sign Out"
                  className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-900"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="px-1">
                  <p className="text-[11px] text-blue-300 font-medium capitalize">
                    {user.role} account
                  </p>
                  <p className="text-sm font-semibold text-white truncate">{user.name}</p>
                  <p className="text-xs text-slate-400 truncate">{user.email}</p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      onOpenAuth(user.role === 'driver' ? 'attendant' : 'driver-login')
                    }
                    className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 transition-colors whitespace-nowrap"
                  >
                    Switch Role
                  </button>
                  <button
                    type="button"
                    onClick={onSignOut}
                    className="inline-flex items-center justify-center rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-300 hover:text-white hover:bg-slate-800 transition-colors"
                    title="Sign Out"
                    aria-label="Sign Out"
                  >
                    <LogOut className="w-4 h-4" />
                  </button>
                </div>
              </div>
            )
          ) : (
            <button
              type="button"
              onClick={() => onOpenAuth('driver-login')}
              title="Sign In / Demo Access"
              className={`w-full inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 ${
                collapsed ? 'px-2 py-2' : 'px-4 py-2'
              } text-xs font-semibold text-white hover:bg-blue-500 transition-colors whitespace-nowrap`}
            >
              <LogIn className="w-4 h-4 shrink-0" />
              {!collapsed && <span>Sign In / Demo</span>}
            </button>
          )}
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/60"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative w-72 max-w-[85vw] bg-slate-950 text-slate-100 flex flex-col z-10">
            <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
              <button
                type="button"
                onClick={() => {
                  onNavigate('landing');
                  setMobileMenuOpen(false);
                }}
                className="flex items-center gap-2.5 text-white"
              >
                <span className="w-7 h-7 rounded-lg bg-blue-600 flex items-center justify-center">
                  <Car className="w-4 h-4" />
                </span>
                <span className="text-base font-bold font-display">CampusPark</span>
              </button>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="text-slate-400 hover:text-white p-1"
                aria-label="Close navigation menu"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
              {primaryNav.map((item) => renderNavItem(item, false, true))}
              <div className="pt-3 mt-3 border-t border-slate-800">
                {renderNavItem(
                  { id: 'attendant', label: 'Attendant Console', icon: ShieldCheck },
                  false,
                  true
                )}
              </div>
            </nav>
            <div className="p-4 border-t border-slate-800">
              {user ? (
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-white truncate">{user.name}</p>
                    <p className="text-xs text-slate-400 capitalize">{user.role}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onSignOut();
                      setMobileMenuOpen(false);
                    }}
                    className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-200"
                  >
                    Sign Out
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onOpenAuth('driver-login');
                  }}
                  className="w-full rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white"
                >
                  Sign In / Demo Access
                </button>
              )}
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="bg-white border-b border-slate-200 px-4 sm:px-8 py-3.5 flex items-center justify-between gap-4 sticky top-0 z-20">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-1.5 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-100"
              aria-label="Open navigation menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <button
                type="button"
                onClick={() => onNavigate('landing')}
                className="text-slate-500 hover:text-slate-900 hidden sm:inline whitespace-nowrap transition-colors"
              >
                CampusPark
              </button>
              <span className="text-slate-300 hidden sm:inline" aria-hidden="true">
                /
              </span>
              <h1 className="font-semibold text-slate-950 font-display truncate">
                {PAGE_TITLES[activePage]}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {availableCount !== undefined && totalCount !== undefined && (
              <span className="hidden md:inline-block text-xs text-slate-500 font-mono tabular-nums whitespace-nowrap">
                {availableCount}/{totalCount} bays open
              </span>
            )}
            <button
              type="button"
              onClick={() => onNavigate('notifications')}
              className="relative p-2 rounded-lg border border-slate-200 bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-50 transition-colors"
              aria-label="View notifications"
              title="Notifications"
            >
              <Bell className="w-4 h-4" />
              {unreadNotifications > 0 && (
                <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded bg-blue-700 text-[10px] font-mono font-bold text-white flex items-center justify-center">
                  {unreadNotifications}
                </span>
              )}
            </button>
            {activePage !== 'reserve' && (
              <button
                type="button"
                onClick={() => onNavigate('reserve')}
                className="rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0"
              >
                Find Parking
              </button>
            )}
            {!user && (
              <button
                type="button"
                onClick={() => onOpenAuth('driver-login')}
                className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
              >
                Sign In
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-8 max-w-7xl w-full mx-auto">{children}</main>
      </div>
    </div>
  );
}
