import { useState } from 'react';
import { RefreshCw, Info, CalendarPlus } from 'lucide-react';
import { formatTimeOnly } from '../lib/api';
import { SlotStatusLabel, formatSlotType } from './StatusLabel';
import type { DerivedSlotStatus, OverviewResponse, SlotOverview } from '../types/parking';
import type { AppPage } from './LandingPage';

interface OverviewDashboardProps {
  overview: OverviewResponse | null;
  loading: boolean;
  onRefresh: () => void;
  onReserveSlot: (zoneId: string, slotId?: string) => void;
  onNavigate: (page: AppPage) => void;
}

export function OverviewDashboard({
  overview,
  loading,
  onRefresh,
  onReserveSlot,
}: OverviewDashboardProps) {
  const [selectedZone, setSelectedZone] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | DerivedSlotStatus>('all');
  const [inspectedSlot, setInspectedSlot] = useState<SlotOverview | null>(null);

  if (loading && !overview) {
    return (
      <div className="space-y-6">
        <div className="h-20 rounded-xl border border-slate-200 bg-white animate-pulse" />
        <div className="h-96 rounded-xl border border-slate-200 bg-white animate-pulse" />
      </div>
    );
  }

  if (!overview) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-8 text-center">
        <p className="text-sm text-slate-600">Unable to load campus parking map.</p>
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

  const filteredZones =
    selectedZone === 'all'
      ? overview.zones
      : overview.zones.filter((z) => z.id === selectedZone);

  const slotCardStyles: Record<DerivedSlotStatus, string> = {
    available: 'border-emerald-300 bg-emerald-50/70 hover:border-emerald-500 hover:-translate-y-0.5',
    occupied: 'border-red-300 bg-red-50/70 hover:border-red-500 hover:-translate-y-0.5',
    reserved: 'border-amber-300 bg-amber-50/70 hover:border-amber-500 hover:-translate-y-0.5',
    maintenance: 'border-slate-300 bg-slate-100 hover:border-slate-400',
  };

  return (
    <div className="space-y-6">
      {/* Toolbar & Filters */}
      <div className="rounded-xl border border-slate-200 bg-white px-5 py-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="flex items-start gap-2.5 text-xs text-slate-600">
          <Info className="w-4 h-4 text-blue-700 shrink-0 mt-0.5" />
          <span>{overview.trackingNotice}</span>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => setSelectedZone('all')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                selectedZone === 'all'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              All Zones
            </button>
            {overview.zones.map((z) => (
              <button
                key={z.id}
                type="button"
                onClick={() => setSelectedZone(z.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  selectedZone === z.id
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {z.label.split(' — ')[0]}
              </button>
            ))}
          </div>

          <select
            aria-label="Filter slots by status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | DerivedSlotStatus)}
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 focus:border-blue-600 focus:outline-none"
          >
            <option value="all">All Statuses</option>
            <option value="available">Available Only</option>
            <option value="reserved">Reserved Only</option>
            <option value="occupied">Occupied Only</option>
          </select>

          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Main Map Grid + Slot Inspector */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-8 space-y-6">
          {filteredZones.map((zone) => {
            const zoneSlots = overview.slots.filter(
              (s) =>
                s.zoneId === zone.id &&
                (statusFilter === 'all' || s.currentStatus === statusFilter)
            );

            return (
              <section
                key={zone.id}
                className="rounded-xl border border-slate-200 bg-white overflow-hidden"
              >
                <div className="px-5 py-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-semibold text-slate-950 font-display">
                      {zone.label}
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">{zone.distanceLabel}</p>
                  </div>
                  <div className="flex items-center gap-4 text-xs font-mono tabular-nums">
                    <span className="text-emerald-700 font-semibold">
                      {zone.available} Available
                    </span>
                    <span className="text-amber-700">{zone.reserved} Reserved</span>
                    <span className="text-red-700">{zone.occupied} Occupied</span>
                  </div>
                </div>

                {zoneSlots.length === 0 ? (
                  <div className="p-8 text-center text-sm text-slate-500">
                    No parking slots match the selected status filter in this zone.
                  </div>
                ) : (
                  <div className="p-5 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-3">
                    {zoneSlots.map((slot) => {
                      const isInspected = inspectedSlot?.id === slot.id;
                      return (
                        <button
                          key={slot.id}
                          type="button"
                          onClick={() => setInspectedSlot(slot)}
                          className={`rounded-lg border p-3 text-left transition-all duration-150 ${
                            slotCardStyles[slot.currentStatus]
                          } ${isInspected ? 'ring-2 ring-blue-700 ring-offset-1' : ''}`}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="font-mono text-sm font-bold text-slate-950 tabular-nums">
                              {slot.label}
                            </span>
                            <span className="text-[11px] text-slate-600 uppercase font-medium">
                              {slot.type === 'accessible'
                                ? 'ADA'
                                : slot.type === 'ev'
                                ? 'EV'
                                : slot.type === 'compact'
                                ? 'CMP'
                                : 'STD'}
                            </span>
                          </div>
                          <div className="mt-2.5">
                            <SlotStatusLabel status={slot.currentStatus} />
                          </div>
                          {slot.activeReservation && (
                            <p className="mt-1.5 text-[11px] text-slate-600 font-mono tabular-nums truncate">
                              {formatTimeOnly(slot.activeReservation.startAt)}–
                              {formatTimeOnly(slot.activeReservation.endAt)}
                            </p>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })}
        </div>

        {/* Sticky Slot Details Inspector */}
        <div className="xl:col-span-4 space-y-6 xl:sticky xl:top-20">
          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <h2 className="text-sm font-semibold text-slate-950 font-display mb-3">
              Slot Details Inspector
            </h2>

            {inspectedSlot ? (
              <div className="space-y-4">
                <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                  <div>
                    <p className="text-xl font-bold font-mono text-slate-950">
                      {inspectedSlot.label}
                    </p>
                    <p className="text-xs text-slate-500">
                      {inspectedSlot.zoneLabel} · {formatSlotType(inspectedSlot.type)}
                    </p>
                  </div>
                  <SlotStatusLabel status={inspectedSlot.currentStatus} />
                </div>

                {inspectedSlot.activeReservation ? (
                  <div className="space-y-2.5 text-xs">
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-500">Booking ID</span>
                      <span className="font-mono font-medium text-slate-900">
                        {inspectedSlot.activeReservation.id}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-500">Driver</span>
                      <span className="font-medium text-slate-900">
                        {inspectedSlot.activeReservation.driverName}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-500">Vehicle</span>
                      <span className="font-mono text-slate-900">
                        {inspectedSlot.activeReservation.vehicleNumber} (
                        {inspectedSlot.activeReservation.vehicleType})
                      </span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-500">Window</span>
                      <span className="font-mono tabular-nums text-slate-900">
                        {formatTimeOnly(inspectedSlot.activeReservation.startAt)} –{' '}
                        {formatTimeOnly(inspectedSlot.activeReservation.endAt)}
                      </span>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-slate-600 leading-relaxed">
                    {inspectedSlot.currentStatus === 'maintenance'
                      ? 'This bay is temporarily paused for maintenance by campus operations.'
                      : 'No active or imminent booking on this bay right now.'}
                  </p>
                )}

                {inspectedSlot.currentStatus !== 'maintenance' && (
                  <button
                    type="button"
                    onClick={() => onReserveSlot(inspectedSlot.zoneId, inspectedSlot.id)}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-blue-700 px-4 py-2.5 text-xs font-semibold text-white hover:bg-blue-800 transition-colors"
                  >
                    <CalendarPlus className="w-4 h-4" />
                    <span>
                      {inspectedSlot.currentStatus === 'available'
                        ? `Reserve Slot ${inspectedSlot.label}`
                        : `Schedule Another Window on ${inspectedSlot.label}`}
                    </span>
                  </button>
                )}
              </div>
            ) : (
              <p className="text-xs text-slate-500 leading-relaxed">
                Click any parking bay on the map to inspect its current booking schedule, bay type,
                and reserve it directly.
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
