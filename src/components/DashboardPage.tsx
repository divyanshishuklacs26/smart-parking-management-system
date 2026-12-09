import {
  ArrowRight,
  CalendarPlus,
  CheckCircle2,
  Clock,
  Info,
  Map as MapIcon,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { formatDateTime, formatTimeOnly } from '../lib/api';
import { ReservationStatusLabel } from './StatusLabel';
import type { AnalyticsResponse, OverviewResponse, UserProfile } from '../types/parking';
import type { AppPage } from './LandingPage';

interface DashboardPageProps {
  user: UserProfile | null;
  overview: OverviewResponse | null;
  analytics: AnalyticsResponse | null;
  loading: boolean;
  onRefresh: () => void;
  onNavigate: (page: AppPage, zoneId?: string) => void;
}

export function DashboardPage({
  user,
  overview,
  analytics,
  loading,
  onRefresh,
  onNavigate,
}: DashboardPageProps) {
  if (loading && !overview) {
    return (
      <div className="space-y-6">
        <div className="h-32 rounded-xl border border-slate-200 bg-white animate-pulse" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-28 rounded-xl border border-slate-200 bg-white animate-pulse" />
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="h-72 rounded-xl border border-slate-200 bg-white animate-pulse" />
          <div className="h-72 rounded-xl border border-slate-200 bg-white animate-pulse" />
        </div>
      </div>
    );
  }

  if (!overview) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-8 text-center">
        <p className="text-sm text-slate-600">Unable to load dashboard data.</p>
        <button
          type="button"
          onClick={onRefresh}
          className="mt-4 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white"
        >
          Retry
        </button>
      </div>
    );
  }

  const total = Math.max(1, overview.summary.total);
  const availablePct = Math.round((overview.summary.available / total) * 100);
  const occupiedPct = Math.round((overview.summary.occupied / total) * 100);
  const reservedPct = Math.round((overview.summary.reserved / total) * 100);

  const hourly = analytics?.hourlyDemand ?? [];
  const maxHourlyCount = Math.max(
    1,
    ...hourly.map((h) => h.bookedCount + h.checkedInCount)
  );

  const hour = new Date().getHours();
  const greeting =
    hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';

  return (
    <div className="space-y-6">
      {/* Welcome Banner */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
        <div className="space-y-2 max-w-2xl">
          <p className="text-xs font-medium text-blue-700">
            Campus Parking Operations · {new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })}
          </p>
          <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-950 font-display">
            {user ? `${greeting}, ${user.name}` : `${greeting} — Welcome to CampusPark`}
          </h2>
          <p className="text-sm text-slate-600 leading-relaxed">
            Monitor real-time campus bay availability, reserve conflict-free time slots, and review
            zone occupancy across Zones A, B, and C.
          </p>
          <p className="text-xs text-slate-500 flex items-center gap-1.5 pt-1">
            <Info className="w-3.5 h-3.5 text-blue-700 shrink-0" />
            <span>{overview.trackingNotice}</span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('reserve')}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2.5 text-xs font-semibold text-white hover:bg-blue-800 transition-colors whitespace-nowrap"
          >
            <CalendarPlus className="w-4 h-4" />
            <span>Find Parking</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('assistant')}
            className="inline-flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-4 py-2.5 text-xs font-semibold text-blue-800 hover:bg-blue-100 transition-colors whitespace-nowrap"
          >
            <Sparkles className="w-4 h-4 text-blue-700" />
            <span>AI Assistant</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('map')}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap"
          >
            <MapIcon className="w-4 h-4 text-slate-600" />
            <span>Parking Map</span>
          </button>
          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors"
            title="Refresh dashboard data"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </section>

      {/* Occupancy Statistics KPI Grid */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200 bg-white p-5 hover:border-slate-300 transition-colors">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-slate-500">Total Capacity</p>
            <span className="text-[11px] font-mono text-slate-500">3 zones</span>
          </div>
          <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-slate-950">
            {overview.summary.total}
          </p>
          <div className="mt-3 h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
            <div className="h-full bg-slate-900 rounded-full" style={{ width: '100%' }} />
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 hover:border-emerald-300 transition-colors">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-semibold text-emerald-700">Available Now</p>
            <span className="text-[11px] font-mono tabular-nums text-emerald-700 font-semibold">
              {availablePct}%
            </span>
          </div>
          <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-emerald-700">
            {overview.summary.available}
          </p>
          <div className="mt-3 h-1.5 w-full rounded-full bg-emerald-50 overflow-hidden">
            <div
              className="h-full bg-emerald-600 rounded-full transition-all duration-300"
              style={{ width: `${availablePct}%` }}
            />
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 hover:border-red-300 transition-colors">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-semibold text-red-700">Occupied (Gate In)</p>
            <span className="text-[11px] font-mono tabular-nums text-red-700 font-semibold">
              {occupiedPct}%
            </span>
          </div>
          <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-red-700">
            {overview.summary.occupied}
          </p>
          <div className="mt-3 h-1.5 w-full rounded-full bg-red-50 overflow-hidden">
            <div
              className="h-full bg-red-600 rounded-full transition-all duration-300"
              style={{ width: `${occupiedPct}%` }}
            />
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 hover:border-amber-300 transition-colors">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-semibold text-amber-700">Reserved Upcoming</p>
            <span className="text-[11px] font-mono tabular-nums text-amber-700 font-semibold">
              {reservedPct}%
            </span>
          </div>
          <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-amber-700">
            {overview.summary.reserved}
          </p>
          <div className="mt-3 h-1.5 w-full rounded-full bg-amber-50 overflow-hidden">
            <div
              className="h-full bg-amber-500 rounded-full transition-all duration-300"
              style={{ width: `${reservedPct}%` }}
            />
          </div>
        </div>
      </section>

      {/* Parking Availability Charts Row */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Zone Availability Chart */}
        <div className="lg:col-span-6 rounded-xl border border-slate-200 bg-white p-6 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-3 mb-5">
              <div>
                <h3 className="text-base font-semibold text-slate-950 font-display">
                  Zone Availability Breakdown
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Live bay distribution across campus lots
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('map')}
                className="text-xs font-semibold text-blue-700 hover:underline whitespace-nowrap"
              >
                Inspect map
              </button>
            </div>

            <div className="space-y-5">
              {overview.zones.map((z) => {
                const zTotal = Math.max(1, z.total);
                const availW = (z.available / zTotal) * 100;
                const occW = (z.occupied / zTotal) * 100;
                const rsvW = (z.reserved / zTotal) * 100;
                const maintW = (z.maintenance / zTotal) * 100;

                return (
                  <div key={z.id} className="space-y-2">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => onNavigate('reserve', z.id)}
                        className="font-semibold text-slate-900 hover:text-blue-700 text-left truncate"
                      >
                        {z.label}
                      </button>
                      <span className="font-mono tabular-nums text-slate-600 shrink-0">
                        <strong className="text-emerald-700">{z.available}</strong> / {z.total} free
                      </span>
                    </div>

                    <div className="h-3 w-full rounded-md bg-slate-100 overflow-hidden flex">
                      {availW > 0 && (
                        <div
                          className="h-full bg-emerald-600 transition-all duration-300"
                          style={{ width: `${availW}%` }}
                          title={`${z.available} Available`}
                        />
                      )}
                      {rsvW > 0 && (
                        <div
                          className="h-full bg-amber-500 transition-all duration-300"
                          style={{ width: `${rsvW}%` }}
                          title={`${z.reserved} Reserved`}
                        />
                      )}
                      {occW > 0 && (
                        <div
                          className="h-full bg-red-600 transition-all duration-300"
                          style={{ width: `${occW}%` }}
                          title={`${z.occupied} Occupied`}
                        />
                      )}
                      {maintW > 0 && (
                        <div
                          className="h-full bg-slate-400 transition-all duration-300"
                          style={{ width: `${maintW}%` }}
                          title={`${z.maintenance} Maintenance`}
                        />
                      )}
                    </div>

                    <div className="flex items-center justify-between text-[11px] text-slate-500">
                      <span>{z.distanceLabel}</span>
                      <span className="font-mono tabular-nums">
                        {z.occupied} occ · {z.reserved} rsv
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="mt-6 pt-4 border-t border-slate-100 flex flex-wrap items-center gap-5 text-xs text-slate-600">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-emerald-600" aria-hidden="true" />
              Available
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-amber-500" aria-hidden="true" />
              Reserved
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-red-600" aria-hidden="true" />
              Occupied
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-slate-400" aria-hidden="true" />
              Maintenance
            </span>
          </div>
        </div>

        {/* Hourly Parking Demand Chart */}
        <div className="lg:col-span-6 rounded-xl border border-slate-200 bg-white p-6 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-3 mb-5">
              <div>
                <h3 className="text-base font-semibold text-slate-950 font-display">
                  Today&apos;s Hourly Parking Demand
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Reserved and checked-in slots by hour (07:00 – 20:00)
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('analytics')}
                className="text-xs font-semibold text-blue-700 hover:underline whitespace-nowrap"
              >
                Full analytics
              </button>
            </div>

            {hourly.length === 0 ? (
              <div className="h-44 flex items-center justify-center text-xs text-slate-500">
                Loading hourly schedule metrics...
              </div>
            ) : (
              <div className="h-48 flex items-end gap-1.5 sm:gap-2 pt-4">
                {hourly.map((slot) => {
                  const totalForHour = slot.bookedCount + slot.checkedInCount;
                  const heightPct = Math.max(6, Math.round((totalForHour / maxHourlyCount) * 100));
                  const checkedPct =
                    totalForHour > 0 ? Math.round((slot.checkedInCount / totalForHour) * 100) : 0;

                  return (
                    <div
                      key={slot.hour}
                      className="flex-1 flex flex-col items-center gap-1.5 h-full justify-end group"
                      title={`${slot.hourLabel}: ${totalForHour} active bookings (${slot.checkedInCount} checked in)`}
                    >
                      <span className="text-[10px] font-mono tabular-nums text-slate-500 opacity-0 group-hover:opacity-100 transition-opacity">
                        {totalForHour}
                      </span>
                      <div className="w-full max-w-[26px] flex-1 flex items-end">
                        <div
                          className="w-full rounded-t-md bg-blue-100 group-hover:bg-blue-200 transition-all duration-150 overflow-hidden flex flex-col justify-end"
                          style={{ height: `${totalForHour === 0 ? 6 : heightPct}%` }}
                        >
                          {totalForHour > 0 && (
                            <>
                              <div
                                className="w-full bg-blue-600"
                                style={{ height: `${100 - checkedPct}%` }}
                              />
                              {checkedPct > 0 && (
                                <div
                                  className="w-full bg-slate-900"
                                  style={{ height: `${checkedPct}%` }}
                                />
                              )}
                            </>
                          )}
                        </div>
                      </div>
                      <span className="text-[10px] font-mono tabular-nums text-slate-500">
                        {String(slot.hour).padStart(2, '0')}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="mt-6 pt-4 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
            <div className="flex items-center gap-4">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-blue-600" aria-hidden="true" />
                Scheduled Bookings
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-slate-900" aria-hidden="true" />
                Checked-In Visits
              </span>
            </div>
            <span className="font-mono tabular-nums">
              Avg stay: {analytics?.visitMetrics.avgDurationMinutes ?? 0} min
            </span>
          </div>
        </div>
      </section>

      {/* Recent Bookings Table + Recent Activity */}
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-7 rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-semibold text-slate-950 font-display">
                Recent Bookings
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Latest campus parking reservations stored in the database
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('reservations')}
              className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 hover:underline whitespace-nowrap"
            >
              <span>My Reservations</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {overview.recentBookings.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No bookings recorded yet. Reserve a slot to get started.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                    <th className="py-2.5 px-4">Booking ID</th>
                    <th className="py-2.5 px-4">Slot &amp; Zone</th>
                    <th className="py-2.5 px-4">Vehicle</th>
                    <th className="py-2.5 px-4">Schedule</th>
                    <th className="py-2.5 px-4">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {overview.recentBookings.slice(0, 6).map((b) => (
                    <tr key={b.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="py-3 px-4 font-mono font-semibold text-slate-950 whitespace-nowrap">
                        {b.id}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span className="font-mono font-bold text-slate-900">{b.slotLabel}</span>
                        <span className="text-slate-500 ml-1.5">
                          ({b.zoneLabel.split(' — ')[0]})
                        </span>
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-700 whitespace-nowrap">
                        {b.vehicleLabel}
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                        {formatTimeOnly(b.startAt)} – {formatTimeOnly(b.endAt)}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <ReservationStatusLabel status={b.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Recent Campus Activity Feed */}
        <div className="xl:col-span-5 rounded-xl border border-slate-200 bg-white p-6">
          <div className="flex items-center justify-between gap-3 mb-4">
            <div>
              <h3 className="text-base font-semibold text-slate-950 font-display">
                Recent Lot Activity
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Verified check-ins, releases, and bookings
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('notifications')}
              className="text-xs font-semibold text-blue-700 hover:underline whitespace-nowrap"
            >
              Notifications
            </button>
          </div>

          {overview.recentActivity.length === 0 ? (
            <p className="text-xs text-slate-500 py-6 text-center">No recent activity logged.</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {overview.recentActivity.slice(0, 6).map((item) => (
                <div key={item.id} className="py-3 first:pt-0 last:pb-0 flex items-start gap-3">
                  <CheckCircle2 className="w-4 h-4 text-blue-700 shrink-0 mt-0.5" />
                  <div className="min-w-0 flex-1">
                    <p className="text-xs text-slate-800 leading-snug">{item.summary}</p>
                    <div className="mt-1 flex items-center gap-2 text-[11px] text-slate-500">
                      <Clock className="w-3 h-3 shrink-0" />
                      <span className="font-mono tabular-nums">
                        {formatDateTime(item.createdAt)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="truncate">{item.actorName}</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
