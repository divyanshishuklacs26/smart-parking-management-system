import { useCallback, useEffect, useState } from 'react';
import { CalendarPlus, LogOut, XCircle, RefreshCw, Car, QrCode } from 'lucide-react';
import { apiFetch, formatDateTime } from '../lib/api';
import { ReservationStatusLabel, formatSlotType } from './StatusLabel';
import { QrPassCard } from './QrPassCard';
import type { ReservationRecord, UserProfile } from '../types/parking';
import type { AppPage } from './LandingPage';

interface MyReservationsPageProps {
  user: UserProfile | null;
  token: string | null;
  onOpenAuth: (mode?: 'driver-login' | 'driver-register' | 'attendant') => void;
  onAuthenticated: (token: string, user: UserProfile) => void;
  onMutated: () => void;
  onNavigate: (page: AppPage) => void;
  onNotify: (type: 'success' | 'error', message: string) => void;
}

export function MyReservationsPage({
  user,
  token,
  onOpenAuth,
  onAuthenticated,
  onMutated,
  onNavigate,
  onNotify,
}: MyReservationsPageProps) {
  const [reservations, setReservations] = useState<ReservationRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<'active' | 'past' | 'all'>('all');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [selectedQrId, setSelectedQrId] = useState<string | null>(null);

  const loadReservations = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ reservations: ReservationRecord[] }>(
        '/api/reservations/mine',
        {},
        token
      );
      setReservations(res.reservations);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load reservations.');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    if (token) {
      loadReservations();
    } else {
      setReservations([]);
    }
  }, [token, loadReservations]);

  async function handleDemoDriver() {
    try {
      const res = await apiFetch<{ token: string; user: UserProfile }>('/api/auth/demo-driver', {
        method: 'POST',
      });
      onAuthenticated(res.token, res.user);
      onNotify('success', `Signed in as demo driver ${res.user.name}.`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to start demo session.');
    }
  }

  async function handleAction(resId: string, action: 'cancel' | 'release') {
    if (!token) return;
    setBusyId(resId);
    try {
      await apiFetch(
        `/api/reservations/${encodeURIComponent(resId)}/${action}`,
        { method: 'POST' },
        token
      );
      onNotify(
        'success',
        action === 'cancel'
          ? `Reservation ${resId} cancelled and slot released.`
          : `Slot released for ${resId}. Availability updated across campus.`
      );
      await loadReservations();
      onMutated();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setBusyId(null);
    }
  }

  if (!user || !token) {
    return (
      <div className="max-w-lg mx-auto rounded-xl border border-slate-200 bg-white p-8 text-center">
        <Car className="w-9 h-9 text-blue-700 mx-auto mb-3" />
        <h2 className="text-lg font-bold text-slate-950 font-display">
          Sign In to View Your Reservations
        </h2>
        <p className="mt-2 text-sm text-slate-600">
          View your upcoming campus bookings, cancel reservations, or release your slot early when
          you leave.
        </p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={handleDemoDriver}
            className="rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-800 transition-colors"
          >
            Continue as Demo Driver
          </button>
          <button
            type="button"
            onClick={() => onOpenAuth('driver-login')}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 transition-colors"
          >
            Sign In / Register
          </button>
        </div>
      </div>
    );
  }

  const filtered = reservations.filter((r) => {
    if (filter === 'active') return r.status === 'reserved' || r.status === 'checked_in';
    if (filter === 'past')
      return r.status === 'completed' || r.status === 'cancelled' || r.status === 'expired';
    return true;
  });

  const activePasses = reservations.filter(
    (r) => r.status === 'reserved' || r.status === 'checked_in'
  );
  const spotlightReservation =
    reservations.find((r) => r.id === selectedQrId) ?? activePasses[0] ?? null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
          {(['all', 'active', 'past'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setFilter(tab)}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                filter === tab
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab === 'all'
                ? `All (${reservations.length})`
                : tab === 'active'
                ? `Active (${
                    reservations.filter((r) => r.status === 'reserved' || r.status === 'checked_in')
                      .length
                  })`
                : 'Past & Cancelled'}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={loadReservations}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('reserve')}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800"
          >
            <CalendarPlus className="w-3.5 h-3.5" />
            <span>New Reservation</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      {/* Dedicated Gate QR Verification Pass Section */}
      {spotlightReservation && (
        <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-950 font-display flex items-center gap-2">
                <QrCode className="w-4 h-4 text-blue-700" />
                <span>Gate QR Verification Pass</span>
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Present this QR code to the campus parking attendant for gate check-in or check-out.
              </p>
            </div>
            {activePasses.length > 1 && (
              <select
                aria-label="Select reservation for QR pass"
                value={spotlightReservation.id}
                onChange={(e) => setSelectedQrId(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-mono focus:border-blue-600 focus:outline-none"
              >
                {activePasses.map((ap) => (
                  <option key={ap.id} value={ap.id}>
                    {ap.id} · Slot {ap.slotLabel}
                  </option>
                ))}
              </select>
            )}
          </div>
          <QrPassCard reservation={spotlightReservation} />
        </section>
      )}

      {loading && reservations.length === 0 ? (
        <div className="space-y-3">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-28 rounded-xl border border-slate-200 bg-white animate-pulse" />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
          <p className="text-sm font-medium text-slate-800">
            No reservations match this filter yet.
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Book an open bay in Zones A, B, or C to see your pass and manage arrival.
          </p>
          <button
            type="button"
            onClick={() => onNavigate('reserve')}
            className="mt-4 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
          >
            Reserve a Parking Slot
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          {filtered.map((res) => (
            <div
              key={res.id}
              className="rounded-xl border border-slate-200 bg-white p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-5"
            >
              <div className="space-y-2 min-w-0">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="font-mono text-sm font-bold text-slate-950">{res.id}</span>
                  <span className="text-slate-300" aria-hidden="true">
                    ·
                  </span>
                  <ReservationStatusLabel status={res.status} />
                  <span className="text-slate-300" aria-hidden="true">
                    ·
                  </span>
                  <span className="text-xs text-slate-600">
                    Slot <strong className="font-mono text-slate-900">{res.slotLabel}</strong> (
                    {formatSlotType(res.slotType)})
                  </span>
                </div>

                <p className="text-sm font-medium text-slate-900">{res.zoneLabel}</p>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                  <span className="font-mono">
                    {res.vehicleNumber} ({res.vehicleType})
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">
                    {formatDateTime(res.startAt)} — {formatDateTime(res.endAt)}
                  </span>
                </div>

                {res.visit && (
                  <p className="text-xs text-slate-500 font-mono tabular-nums">
                    Entered: {formatDateTime(res.visit.enteredAt)}
                    {res.visit.exitedAt ? ` · Exited: ${formatDateTime(res.visit.exitedAt)}` : ''}
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedQrId(res.id);
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap"
                >
                  <QrCode className="w-3.5 h-3.5 text-blue-700" />
                  <span>Show QR Pass</span>
                </button>

                {res.status === 'reserved' && (
                  <>
                    <button
                      type="button"
                      disabled={busyId === res.id}
                      onClick={() => handleAction(res.id, 'cancel')}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3.5 py-2 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50 transition-colors whitespace-nowrap"
                    >
                      <XCircle className="w-3.5 h-3.5" />
                      <span>Cancel Reservation</span>
                    </button>
                    <button
                      type="button"
                      disabled={busyId === res.id}
                      onClick={() => handleAction(res.id, 'release')}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      <span>Release Slot</span>
                    </button>
                  </>
                )}

                {res.status === 'checked_in' && (
                  <button
                    type="button"
                    disabled={busyId === res.id}
                    onClick={() => handleAction(res.id, 'release')}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 transition-colors whitespace-nowrap"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>Depart &amp; Release Slot</span>
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
