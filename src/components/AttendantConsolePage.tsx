import { useCallback, useEffect, useState } from 'react';
import {
  Search,
  LogIn,
  LogOut,
  XCircle,
  Plus,
  Trash2,
  ShieldCheck,
  RefreshCw,
  QrCode,
  Users,
  MapPin,
} from 'lucide-react';
import { apiFetch, formatDateTime } from '../lib/api';
import { ReservationStatusLabel, SlotStatusLabel, formatSlotType } from './StatusLabel';
import { QrScannerPanel } from './QrScannerPanel';
import type {
  ActivityLog,
  ManualSlotStatus,
  OverviewResponse,
  ReservationRecord,
  SlotType,
  UserProfile,
  UserRole,
} from '../types/parking';

interface AdminUserRow {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  vehicleNumber: string;
  vehicleType: string;
  studentId?: string;
  isSample?: boolean;
  createdAt: string;
}

interface AttendantConsolePageProps {
  user: UserProfile | null;
  token: string | null;
  overview: OverviewResponse | null;
  onAuthenticated: (token: string, user: UserProfile) => void;
  onOpenAuth?: (mode?: 'driver-login' | 'driver-register' | 'attendant' | 'admin') => void;
  onMutated: () => void;
  onNotify: (type: 'success' | 'error', message: string) => void;
}

export function AttendantConsolePage({
  user,
  token,
  overview,
  onAuthenticated,
  onOpenAuth,
  onMutated,
  onNotify,
}: AttendantConsolePageProps) {
  // Inline Attendant Sign-in / First-run Claim state
  const [attendantStatus, setAttendantStatus] = useState<{
    hasPasscodeEnv: boolean;
    hasClaimedAttendant: boolean;
  } | null>(null);
  const [authName, setAuthName] = useState('Gate Attendant Desk');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authPasscode, setAuthPasscode] = useState('');
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // Console tabs & filters
  const [activeTab, setActiveTab] = useState<
    'scanner' | 'reservations' | 'slots' | 'admin' | 'history'
  >('scanner');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [reservations, setReservations] = useState<ReservationRecord[]>([]);
  const [activityLogs, setActivityLogs] = useState<ActivityLog[]>([]);
  const [adminUsers, setAdminUsers] = useState<AdminUserRow[]>([]);
  const [loadingData, setLoadingData] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Admin new slot & zone forms
  const [newZoneId, setNewZoneId] = useState('zone-a');
  const [newSlotLabel, setNewSlotLabel] = useState('');
  const [newSlotType, setNewSlotType] = useState<SlotType>('standard');
  const [creatingSlot, setCreatingSlot] = useState(false);

  const [zoneName, setZoneName] = useState('');
  const [zoneDescription, setZoneDescription] = useState('');
  const [zoneDistance, setZoneDistance] = useState('');
  const [creatingZone, setCreatingZone] = useState(false);

  const isAdmin = user?.role === 'admin' && Boolean(token);
  const isPrivileged = (user?.role === 'attendant' || user?.role === 'admin') && Boolean(token);

  useEffect(() => {
    if (isPrivileged) return;
    apiFetch<{ hasPasscodeEnv: boolean; hasClaimedAttendant: boolean }>(
      '/api/auth/attendant/status'
    )
      .then(setAttendantStatus)
      .catch(() => setAttendantStatus({ hasPasscodeEnv: false, hasClaimedAttendant: false }));
  }, [isPrivileged]);

  const loadConsoleData = useCallback(async () => {
    if (!token || (user?.role !== 'attendant' && user?.role !== 'admin')) return;
    setLoadingData(true);
    try {
      const requests: [
        Promise<{ reservations: ReservationRecord[] }>,
        Promise<{ activity: ActivityLog[] }>,
        Promise<{ users: AdminUserRow[] } | null>,
      ] = [
        apiFetch<{ reservations: ReservationRecord[] }>(
          `/api/reservations/search?q=${encodeURIComponent(searchQuery)}&status=${encodeURIComponent(
            statusFilter
          )}`,
          {},
          token
        ),
        apiFetch<{ activity: ActivityLog[] }>('/api/activity', {}, token),
        user?.role === 'admin'
          ? apiFetch<{ users: AdminUserRow[] }>('/api/admin/users', {}, token)
          : Promise.resolve(null),
      ];
      const [resData, actData, usersData] = await Promise.all(requests);
      setReservations(resData.reservations);
      setActivityLogs(actData.activity);
      if (usersData) setAdminUsers(usersData.users);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to load attendant records.');
    } finally {
      setLoadingData(false);
    }
  }, [token, user?.role, searchQuery, statusFilter, onNotify]);

  useEffect(() => {
    if (isPrivileged) {
      loadConsoleData();
    }
  }, [isPrivileged, loadConsoleData, overview?.summary.available, overview?.summary.occupied]);

  async function handleAttendantAuth(e: React.FormEvent) {
    e.preventDefault();
    setAuthLoading(true);
    setAuthError(null);
    try {
      const isClaim =
        attendantStatus && !attendantStatus.hasPasscodeEnv && !attendantStatus.hasClaimedAttendant;
      const endpoint = isClaim ? '/api/auth/attendant/claim' : '/api/auth/attendant/login';
      const body = attendantStatus?.hasPasscodeEnv
        ? { passcode: authPasscode }
        : isClaim
        ? { name: authName, email: authEmail, password: authPassword }
        : { email: authEmail, password: authPassword };

      const res = await apiFetch<{ token: string; user: UserProfile }>(endpoint, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      onAuthenticated(res.token, res.user);
      onNotify('success', `Attendant console unlocked for ${res.user.name}.`);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Attendant authentication failed.');
    } finally {
      setAuthLoading(false);
    }
  }

  async function handleReservationAction(
    resId: string,
    action: 'check-in' | 'check-out' | 'cancel'
  ) {
    if (!token) return;
    setBusyId(resId);
    try {
      await apiFetch(
        `/api/reservations/${encodeURIComponent(resId)}/${action}`,
        { method: 'POST' },
        token
      );
      const label =
        action === 'check-in'
          ? 'Vehicle checked in and visit started.'
          : action === 'check-out'
          ? 'Vehicle checked out and slot released.'
          : 'Reservation cancelled.';
      onNotify('success', `${resId}: ${label}`);
      await loadConsoleData();
      onMutated();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Operation failed.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleAddSlot(e: React.FormEvent) {
    e.preventDefault();
    if (!token) return;
    setCreatingSlot(true);
    try {
      await apiFetch(
        '/api/slots',
        {
          method: 'POST',
          body: JSON.stringify({
            zoneId: newZoneId,
            label: newSlotLabel,
            type: newSlotType,
          }),
        },
        token
      );
      onNotify('success', `Added parking slot ${newSlotLabel.toUpperCase()}.`);
      setNewSlotLabel('');
      await loadConsoleData();
      onMutated();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Could not create slot.');
    } finally {
      setCreatingSlot(false);
    }
  }

  async function handleUpdateSlot(
    slotId: string,
    updates: { manualStatus?: ManualSlotStatus; type?: SlotType; isActive?: boolean }
  ) {
    if (!token) return;
    setBusyId(slotId);
    try {
      await apiFetch(
        `/api/slots/${encodeURIComponent(slotId)}`,
        {
          method: 'PATCH',
          body: JSON.stringify(updates),
        },
        token
      );
      onNotify('success', `Updated slot ${slotId}.`);
      await loadConsoleData();
      onMutated();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Slot update blocked.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleDeleteSlot(slotId: string) {
    if (!token) return;
    setBusyId(slotId);
    try {
      await apiFetch(`/api/slots/${encodeURIComponent(slotId)}`, { method: 'DELETE' }, token);
      onNotify('success', `Removed slot ${slotId}.`);
      await loadConsoleData();
      onMutated();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Cannot delete slot.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleCreateZone(e: React.FormEvent) {
    e.preventDefault();
    if (!token) return;
    setCreatingZone(true);
    try {
      await apiFetch(
        '/api/zones',
        {
          method: 'POST',
          body: JSON.stringify({
            label: zoneName,
            description: zoneDescription,
            distanceLabel: zoneDistance,
          }),
        },
        token
      );
      onNotify('success', `Created zone ${zoneName}.`);
      setZoneName('');
      setZoneDescription('');
      setZoneDistance('');
      await loadConsoleData();
      onMutated();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Could not create zone.');
    } finally {
      setCreatingZone(false);
    }
  }

  async function handleRoleChange(userId: string, role: UserRole) {
    if (!token) return;
    setBusyId(userId);
    try {
      await apiFetch(
        `/api/admin/users/${encodeURIComponent(userId)}/role`,
        {
          method: 'PATCH',
          body: JSON.stringify({ role }),
        },
        token
      );
      onNotify('success', `Updated user role to ${role}.`);
      await loadConsoleData();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Role update failed.');
    } finally {
      setBusyId(null);
    }
  }

  if (!isPrivileged) {
    const isClaim =
      attendantStatus && !attendantStatus.hasPasscodeEnv && !attendantStatus.hasClaimedAttendant;

    return (
      <div className="max-w-md mx-auto rounded-xl border border-slate-200 bg-white p-7">
        <div className="flex items-center gap-3 mb-4">
          <div className="rounded-lg bg-blue-50 p-2.5 text-blue-700">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-bold text-slate-950 font-display">
              {isClaim ? 'Claim Attendant Console Access' : 'Parking Attendant Sign In'}
            </h2>
            <p className="text-xs text-slate-500">
              {user?.role === 'driver'
                ? `Currently signed in as driver (${user.name}). Attendant or Admin role required.`
                : 'Gate operations require verified attendant or administrator credentials.'}
            </p>
          </div>
        </div>

        {authError && (
          <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
            {authError}
          </div>
        )}

        <form onSubmit={handleAttendantAuth} className="space-y-3.5">
          {attendantStatus?.hasPasscodeEnv ? (
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Attendant Passcode
              </label>
              <input
                type="password"
                required
                value={authPasscode}
                onChange={(e) => setAuthPasscode(e.target.value)}
                placeholder="Enter campus attendant passcode"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
              />
            </div>
          ) : (
            <>
              {isClaim && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Attendant Operator Name
                  </label>
                  <input
                    type="text"
                    required
                    value={authName}
                    onChange={(e) => setAuthName(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                  />
                </div>
              )}
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Attendant Email
                </label>
                <input
                  type="email"
                  required
                  value={authEmail}
                  onChange={(e) => setAuthEmail(e.target.value)}
                  placeholder="attendant@campus.edu"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Password</label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={authPassword}
                  onChange={(e) => setAuthPassword(e.target.value)}
                  placeholder="Minimum 8 characters"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                />
              </div>
            </>
          )}

          <button
            type="submit"
            disabled={authLoading || !attendantStatus}
            className="w-full rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60 transition-colors"
          >
            {authLoading
              ? 'Verifying...'
              : isClaim
              ? 'Initialize Attendant Account & Enter'
              : 'Sign In as Attendant'}
          </button>

          {onOpenAuth && (
            <button
              type="button"
              onClick={() => onOpenAuth('admin')}
              className="w-full rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors"
            >
              Sign In as Administrator
            </button>
          )}
        </form>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Top Attendant / Admin Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
          <button
            type="button"
            onClick={() => setActiveTab('scanner')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              activeTab === 'scanner'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <QrCode className="w-3.5 h-3.5" />
            <span>QR Gate Scanner</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('reservations')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              activeTab === 'reservations'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Gate Check-In / Out ({reservations.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('slots')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              activeTab === 'slots'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Slot Inventory ({overview?.slots.length ?? 0})
          </button>
          {isAdmin && (
            <button
              type="button"
              onClick={() => setActiveTab('admin')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                activeTab === 'admin'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              <span>Zones &amp; Users</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setActiveTab('history')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              activeTab === 'history'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Activity Log
          </button>
        </div>

        <button
          type="button"
          onClick={() => {
            loadConsoleData();
            onMutated();
          }}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loadingData ? 'animate-spin' : ''}`} />
          <span>Sync Lot Data</span>
        </button>
      </div>

      {activeTab === 'scanner' && token && (
        <QrScannerPanel
          token={token}
          onActionCompleted={() => {
            loadConsoleData();
            onMutated();
          }}
          onNotify={onNotify}
        />
      )}

      {activeTab === 'reservations' && (
        <div className="space-y-4">
          {/* Search & Status Filter */}
          <div className="rounded-xl border border-slate-200 bg-white p-4 flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by Reservation ID (RES-2026-...), Vehicle Plate, Driver, or Slot..."
                className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
              />
            </div>

            <select
              aria-label="Filter reservations by status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
            >
              <option value="all">All Statuses</option>
              <option value="reserved">Reserved (Awaiting Arrival)</option>
              <option value="checked_in">Checked In (Parked)</option>
              <option value="completed">Completed</option>
              <option value="cancelled">Cancelled</option>
              <option value="expired">Expired</option>
            </select>
          </div>

          {/* Reservations & Visits Table */}
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                    <th className="py-3 px-4">Reservation ID</th>
                    <th className="py-3 px-4">Slot &amp; Zone</th>
                    <th className="py-3 px-4">Driver &amp; Vehicle</th>
                    <th className="py-3 px-4">Window</th>
                    <th className="py-3 px-4">Gate Visit</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {reservations.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-sm text-slate-500">
                        No matching reservations found.
                      </td>
                    </tr>
                  ) : (
                    reservations.map((res) => (
                      <tr key={res.id} className="hover:bg-slate-50/70">
                        <td className="py-3 px-4 font-mono font-semibold text-slate-950 whitespace-nowrap">
                          {res.id}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <span className="font-mono font-bold text-slate-900">{res.slotLabel}</span>
                          <span className="block text-[11px] text-slate-500">
                            {res.zoneLabel.split(' — ')[0]}
                          </span>
                        </td>
                        <td className="py-3 px-4">
                          <span className="font-medium text-slate-900 block">{res.driverName}</span>
                          <span className="font-mono text-[11px] text-slate-600">
                            {res.vehicleNumber} · {res.vehicleType}
                          </span>
                        </td>
                        <td className="py-3 px-4 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                          <div>{formatDateTime(res.startAt)}</div>
                          <div>to {formatDateTime(res.endAt)}</div>
                        </td>
                        <td className="py-3 px-4 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                          {res.visit ? (
                            <div>
                              <div>In: {formatDateTime(res.visit.enteredAt)}</div>
                              {res.visit.exitedAt && (
                                <div>Out: {formatDateTime(res.visit.exitedAt)}</div>
                              )}
                            </div>
                          ) : (
                            <span className="text-slate-400">Not entered</span>
                          )}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <ReservationStatusLabel status={res.status} />
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-2">
                            {res.status === 'reserved' && (
                              <>
                                <button
                                  type="button"
                                  disabled={busyId === res.id}
                                  onClick={() => handleReservationAction(res.id, 'check-in')}
                                  className="inline-flex items-center gap-1 rounded-md bg-blue-700 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
                                >
                                  <LogIn className="w-3.5 h-3.5" />
                                  <span>Check In</span>
                                </button>
                                {isAdmin && (
                                  <button
                                    type="button"
                                    disabled={busyId === res.id}
                                    onClick={() => handleReservationAction(res.id, 'cancel')}
                                    className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                                  >
                                    <XCircle className="w-3.5 h-3.5" />
                                    <span>Cancel</span>
                                  </button>
                                )}
                              </>
                            )}
                            {res.status === 'checked_in' && (
                              <button
                                type="button"
                                disabled={busyId === res.id}
                                onClick={() => handleReservationAction(res.id, 'check-out')}
                                className="inline-flex items-center gap-1 rounded-md bg-emerald-700 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                              >
                                <LogOut className="w-3.5 h-3.5" />
                                <span>Check Out</span>
                              </button>
                            )}
                            {(res.status === 'completed' ||
                              res.status === 'cancelled' ||
                              res.status === 'expired') && (
                              <span className="text-slate-400">—</span>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'slots' && (
        <div className="space-y-6">
          {!isAdmin ? (
            <div className="rounded-xl border border-slate-200 bg-white p-4 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
              <span>
                Attendants can inspect all parking bays here. Creating, editing, or deactivating
                slots requires Administrator permissions.
              </span>
              {onOpenAuth && (
                <button
                  type="button"
                  onClick={() => onOpenAuth('admin')}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-800 hover:bg-slate-50"
                >
                  Sign In as Admin
                </button>
              )}
            </div>
          ) : (
            <form
              onSubmit={handleAddSlot}
              className="rounded-xl border border-slate-200 bg-white p-5 flex flex-col md:flex-row md:items-end gap-4"
            >
              <div className="flex-1">
                <label className="block text-xs font-medium text-slate-700 mb-1">Campus Zone</label>
                <select
                  value={newZoneId}
                  onChange={(e) => setNewZoneId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                >
                  {overview?.zones.map((z) => (
                    <option key={z.id} value={z.id}>
                      {z.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="w-full md:w-44">
                <label className="block text-xs font-medium text-slate-700 mb-1">Slot Label</label>
                <input
                  type="text"
                  required
                  value={newSlotLabel}
                  onChange={(e) => setNewSlotLabel(e.target.value.toUpperCase())}
                  placeholder="e.g. A-11"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-blue-600 focus:outline-none"
                />
              </div>
              <div className="w-full md:w-44">
                <label className="block text-xs font-medium text-slate-700 mb-1">Slot Type</label>
                <select
                  value={newSlotType}
                  onChange={(e) => setNewSlotType(e.target.value as SlotType)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                >
                  <option value="standard">Standard</option>
                  <option value="ev">EV Charging</option>
                  <option value="accessible">Accessible</option>
                  <option value="compact">Compact</option>
                </select>
              </div>
              <button
                type="submit"
                disabled={creatingSlot}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap"
              >
                <Plus className="w-4 h-4" />
                <span>{creatingSlot ? 'Adding...' : 'Add Slot'}</span>
              </button>
            </form>
          )}

          {/* Slot Matrix Table */}
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                    <th className="py-3 px-4">Slot</th>
                    <th className="py-3 px-4">Zone</th>
                    <th className="py-3 px-4">Type</th>
                    <th className="py-3 px-4">Live Status</th>
                    {isAdmin && <th className="py-3 px-4">Active / Control</th>}
                    {isAdmin && <th className="py-3 px-4 text-right">Delete</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {overview?.slots.map((slot) => (
                    <tr key={slot.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-4 font-mono font-bold text-slate-950">
                        {slot.label}
                      </td>
                      <td className="py-2.5 px-4 text-slate-700">{slot.zoneLabel}</td>
                      <td className="py-2.5 px-4">
                        {isAdmin ? (
                          <select
                            aria-label={`Change type for ${slot.label}`}
                            value={slot.type}
                            disabled={busyId === slot.id}
                            onChange={(e) =>
                              handleUpdateSlot(slot.id, { type: e.target.value as SlotType })
                            }
                            className="rounded border border-slate-200 bg-white px-2 py-1 text-xs"
                          >
                            <option value="standard">Standard</option>
                            <option value="ev">EV Charging</option>
                            <option value="accessible">Accessible</option>
                            <option value="compact">Compact</option>
                          </select>
                        ) : (
                          <span>{formatSlotType(slot.type)}</span>
                        )}
                      </td>
                      <td className="py-2.5 px-4">
                        <SlotStatusLabel status={slot.currentStatus} />
                        <span className="ml-2 text-[11px] text-slate-400">
                          ({formatSlotType(slot.type)})
                        </span>
                      </td>
                      {isAdmin && (
                        <td className="py-2.5 px-4">
                          <div className="flex items-center gap-2">
                            <select
                              aria-label={`Manual status override for ${slot.label}`}
                              value={slot.manualStatus}
                              disabled={busyId === slot.id}
                              onChange={(e) =>
                                handleUpdateSlot(slot.id, {
                                  manualStatus: e.target.value as ManualSlotStatus,
                                })
                              }
                              className="rounded border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium"
                            >
                              <option value="auto">Auto (Booking Driven)</option>
                              <option value="occupied_manual">Manual Occupied</option>
                              <option value="maintenance">Maintenance Hold</option>
                            </select>
                            <button
                              type="button"
                              disabled={busyId === slot.id}
                              onClick={() =>
                                handleUpdateSlot(slot.id, { isActive: !slot.isActive })
                              }
                              className={`rounded border px-2 py-1 text-[11px] font-medium ${
                                slot.isActive
                                  ? 'border-slate-300 text-slate-700 hover:bg-slate-50'
                                  : 'border-emerald-300 bg-emerald-50 text-emerald-700'
                              }`}
                            >
                              {slot.isActive ? 'Deactivate' : 'Activate'}
                            </button>
                          </div>
                        </td>
                      )}
                      {isAdmin && (
                        <td className="py-2.5 px-4 text-right">
                          <button
                            type="button"
                            disabled={busyId === slot.id}
                            onClick={() => handleDeleteSlot(slot.id)}
                            className="inline-flex items-center gap-1 rounded border border-red-200 px-2 py-1 text-xs text-red-700 hover:bg-red-50 disabled:opacity-40"
                            title={`Delete ${slot.label}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'admin' && isAdmin && (
        <div className="space-y-6">
          <form
            onSubmit={handleCreateZone}
            className="rounded-xl border border-slate-200 bg-white p-5 space-y-4"
          >
            <div className="flex items-center gap-2">
              <MapPin className="w-4 h-4 text-blue-700" />
              <h3 className="text-sm font-semibold text-slate-950">Create Parking Zone</h3>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <input
                type="text"
                required
                value={zoneName}
                onChange={(e) => setZoneName(e.target.value)}
                placeholder="Zone D — Sports Complex"
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
              />
              <input
                type="text"
                value={zoneDistance}
                onChange={(e) => setZoneDistance(e.target.value)}
                placeholder="3 min walk to Athletics Gate"
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
              />
              <input
                type="text"
                value={zoneDescription}
                onChange={(e) => setZoneDescription(e.target.value)}
                placeholder="Short campus location description"
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
              />
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={creatingZone}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{creatingZone ? 'Creating...' : 'Create Zone'}</span>
              </button>
            </div>
          </form>

          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-950">
                Registered Campus Accounts ({adminUsers.length})
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                    <th className="py-3 px-4">Name</th>
                    <th className="py-3 px-4">Email</th>
                    <th className="py-3 px-4">Vehicle</th>
                    <th className="py-3 px-4">Role</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {adminUsers.map((u) => (
                    <tr key={u.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-4 font-medium text-slate-900">
                        {u.name}
                        {u.studentId ? (
                          <span className="ml-2 font-mono text-[11px] text-slate-400">
                            {u.studentId}
                          </span>
                        ) : null}
                      </td>
                      <td className="py-2.5 px-4 text-slate-600">{u.email}</td>
                      <td className="py-2.5 px-4 font-mono text-slate-600">
                        {u.vehicleNumber ? `${u.vehicleNumber} (${u.vehicleType})` : '—'}
                      </td>
                      <td className="py-2.5 px-4">
                        <select
                          aria-label={`Role for ${u.email}`}
                          value={u.role}
                          disabled={busyId === u.id || u.id === user?.id}
                          onChange={(e) => handleRoleChange(u.id, e.target.value as UserRole)}
                          className="rounded border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium capitalize disabled:opacity-60"
                        >
                          <option value="driver">Driver</option>
                          <option value="attendant">Attendant</option>
                          <option value="admin">Admin</option>
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'history' && (
        <div className="rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
          {activityLogs.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No activity recorded yet.
            </div>
          ) : (
            activityLogs.map((log) => (
              <div
                key={log.id}
                className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
              >
                <div>
                  <p className="text-sm text-slate-900">{log.summary}</p>
                  <p className="text-slate-500 mt-0.5">
                    Actor: <span className="font-medium text-slate-700">{log.actorName}</span> (
                    {log.actorRole}) · Entity:{' '}
                    <span className="font-mono">{log.entityId}</span>
                  </p>
                </div>
                <span className="font-mono tabular-nums text-slate-500 shrink-0">
                  {formatDateTime(log.createdAt)}
                </span>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
