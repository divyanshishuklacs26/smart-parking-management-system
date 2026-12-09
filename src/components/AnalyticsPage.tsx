import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  BarChart3,
  Clock,
  Download,
  Filter,
  Info,
  Layers,
  Percent,
  RefreshCw,
  RotateCcw,
  TrendingUp,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatSlotType, ReservationStatusLabel } from './StatusLabel';
import type { AnalyticsResponse, Zone } from '../types/parking';

interface AnalyticsPageProps {
  analytics: AnalyticsResponse | null;
  zones: Zone[];
  loading: boolean;
  onRefresh: () => void;
  onNotify?: (type: 'success' | 'error', message: string) => void;
}

function getLocalTodayYmd(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function shiftLocalYmd(baseYmd: string, deltaDays: number): string {
  const [y, m, d] = baseYmd.split('-').map(Number);
  const dt = new Date(y, m - 1, d + deltaDays);
  const yy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function formatDurationHuman(minutes: number): string {
  if (!minutes || minutes <= 0) return '0m';
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m}m`;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

function formatDelta(current: number, previous: number, suffix = ''): {
  text: string;
  tone: string;
} {
  const diff = Math.round((current - previous) * 10) / 10;
  if (diff > 0) return { text: `+${diff}${suffix} vs prior`, tone: 'text-emerald-700' };
  if (diff < 0) return { text: `${diff}${suffix} vs prior`, tone: 'text-amber-700' };
  return { text: `No change`, tone: 'text-slate-500' };
}

export function AnalyticsPage({
  analytics: initialAnalytics,
  zones,
  loading: parentLoading,
  onRefresh,
  onNotify,
}: AnalyticsPageProps) {
  const todayYmd = useMemo(() => getLocalTodayYmd(), []);
  const yesterdayYmd = useMemo(() => shiftLocalYmd(todayYmd, -1), [todayYmd]);

  const [preset, setPreset] = useState<'today' | '7d' | '30d' | '90d' | 'custom'>('30d');
  const [startDate, setStartDate] = useState<string>(() => shiftLocalYmd(todayYmd, -29));
  const [endDate, setEndDate] = useState<string>(todayYmd);
  const [zoneId, setZoneId] = useState<string>('all');
  const [compareDayA, setCompareDayA] = useState<string>(todayYmd);
  const [compareDayB, setCompareDayB] = useState<string>(yesterdayYmd);

  const [trendMode, setTrendMode] = useState<'weekly' | 'monthly'>('weekly');
  const [hoveredDayIdx, setHoveredDayIdx] = useState<number | null>(null);
  const [hoveredHour, setHoveredHour] = useState<number | null>(null);

  const [data, setData] = useState<AnalyticsResponse | null>(initialAnalytics);
  const [fetching, setFetching] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const buildQueryParams = useCallback(() => {
    const params = new URLSearchParams();
    params.set('startDate', startDate);
    params.set('endDate', endDate);
    params.set('zoneId', zoneId);
    params.set('compareDayA', compareDayA);
    params.set('compareDayB', compareDayB);
    params.set('tzOffsetMinutes', String(new Date().getTimezoneOffset()));
    return params.toString();
  }, [startDate, endDate, zoneId, compareDayA, compareDayB]);

  const fetchFilteredAnalytics = useCallback(async () => {
    setFetching(true);
    setFetchError(null);
    try {
      const res = await apiFetch<{ analytics: AnalyticsResponse }>(
        `/api/analytics?${buildQueryParams()}`
      );
      setData(res.analytics);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to load analytics.';
      setFetchError(msg);
    } finally {
      setFetching(false);
    }
  }, [buildQueryParams]);

  useEffect(() => {
    fetchFilteredAnalytics();
  }, [fetchFilteredAnalytics]);

  // Keep synced if parent triggered a global refresh (e.g., new reservation created)
  useEffect(() => {
    if (initialAnalytics && !fetching) {
      fetchFilteredAnalytics();
    }
  }, [initialAnalytics]);

  function applyPreset(nextPreset: 'today' | '7d' | '30d' | '90d') {
    setPreset(nextPreset);
    setEndDate(todayYmd);
    if (nextPreset === 'today') setStartDate(todayYmd);
    else if (nextPreset === '7d') setStartDate(shiftLocalYmd(todayYmd, -6));
    else if (nextPreset === '30d') setStartDate(shiftLocalYmd(todayYmd, -29));
    else if (nextPreset === '90d') setStartDate(shiftLocalYmd(todayYmd, -89));
  }

  function handleResetFilters() {
    setPreset('30d');
    setStartDate(shiftLocalYmd(todayYmd, -29));
    setEndDate(todayYmd);
    setZoneId('all');
    setCompareDayA(todayYmd);
    setCompareDayB(yesterdayYmd);
  }

  async function handleExportCsv() {
    setExporting(true);
    try {
      const response = await fetch(`/api/analytics/export?${buildQueryParams()}`);
      if (!response.ok) {
        throw new Error('Failed to generate CSV report.');
      }
      const csvText = await response.text();
      const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `campuspark-analytics-${startDate}-to-${endDate}-${zoneId}.csv`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      onNotify?.('success', 'Analytics CSV report downloaded.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not export CSV report.';
      onNotify?.('error', msg);
    } finally {
      setExporting(false);
    }
  }

  const isLoading = (fetching || parentLoading) && !data;

  if (isLoading) {
    return (
      <div className="space-y-6">
        <div className="h-24 rounded-xl border border-slate-200 bg-white animate-pulse" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-28 rounded-xl border border-slate-200 bg-white animate-pulse" />
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 h-72 rounded-xl border border-slate-200 bg-white animate-pulse" />
          <div className="lg:col-span-5 h-72 rounded-xl border border-slate-200 bg-white animate-pulse" />
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-8 text-center">
        <p className="text-sm text-slate-600">{fetchError || 'Unable to load parking analytics.'}</p>
        <button
          type="button"
          onClick={() => {
            onRefresh();
            fetchFilteredAnalytics();
          }}
          className="mt-4 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white"
        >
          Retry
        </button>
      </div>
    );
  }

  // Daily chart calculations
  const dailySeries = data.dailyOccupancy;
  const maxDailyBookings = Math.max(1, ...dailySeries.map((d) => d.totalBookings));
  const activeDayDetail =
    hoveredDayIdx !== null && dailySeries[hoveredDayIdx]
      ? dailySeries[hoveredDayIdx]
      : dailySeries[dailySeries.length - 1] ?? null;

  // Hourly calculations
  const maxHourly = Math.max(
    1,
    ...data.hourlyDemand.map((h) => h.bookedCount + h.checkedInCount)
  );
  const activeHourDetail =
    hoveredHour !== null
      ? data.hourlyDemand.find((h) => h.hour === hoveredHour) ?? null
      : null;

  // Weekly / Monthly series
  const activeTrendSeries = trendMode === 'weekly' ? data.weeklyTrends : data.monthlyTrends;
  const maxTrendBookings = Math.max(1, ...activeTrendSeries.map((t) => t.totalBookings));

  // Status donut segments
  const totalStatusCount = Math.max(
    0,
    data.statusBreakdown.reduce((sum, s) => sum + s.count, 0)
  );
  const statusColors: Record<string, string> = {
    completed: '#16a34a',
    checked_in: '#dc2626',
    reserved: '#d97706',
    cancelled: '#64748b',
    expired: '#cbd5e1',
  };
  const donutRadius = 46;
  const donutCircumference = 2 * Math.PI * donutRadius;
  let runningOffset = 0;
  const donutSegments =
    totalStatusCount > 0
      ? data.statusBreakdown
          .filter((s) => s.count > 0)
          .map((s) => {
            const fraction = s.count / totalStatusCount;
            const dash = fraction * donutCircumference;
            const seg = {
              status: s.status,
              count: s.count,
              pct: Math.round(fraction * 1000) / 10,
              dash,
              offset: runningOffset,
              color: statusColors[s.status] || '#2563eb',
            };
            runningOffset += dash;
            return seg;
          })
      : [];

  // Daily SVG polyline points
  const chartW = 680;
  const chartH = 170;
  const padX = 20;
  const padY = 16;
  const plotW = chartW - padX * 2;
  const plotH = chartH - padY * 2;

  const dailyCoords = dailySeries.map((d, idx) => {
    const x =
      dailySeries.length <= 1
        ? padX + plotW / 2
        : padX + (idx / (dailySeries.length - 1)) * plotW;
    const y = padY + plotH - (d.occupancyRate / 100) * plotH;
    return { x, y, item: d, idx };
  });

  const linePath = dailyCoords
    .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`)
    .join(' ');
  const areaPath =
    dailyCoords.length > 0
      ? `${linePath} L ${dailyCoords[dailyCoords.length - 1].x.toFixed(1)} ${(
          padY + plotH
        ).toFixed(1)} L ${dailyCoords[0].x.toFixed(1)} ${(padY + plotH).toFixed(1)} Z`
      : '';

  const dayBookingsDelta = formatDelta(
    data.comparisons.dayA.totalBookings,
    data.comparisons.dayB.totalBookings
  );
  const weekBookingsDelta = formatDelta(
    data.comparisons.thisWeek.totalBookings,
    data.comparisons.previousWeek.totalBookings
  );
  const weekCancelDelta = formatDelta(
    data.comparisons.thisWeek.cancellationRate,
    data.comparisons.previousWeek.cancellationRate,
    '%'
  );

  return (
    <div className="space-y-6">
      {/* Header & Export Action */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-950 font-display">
            Administrator Parking Analytics
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Occupancy, hourly demand, zone utilization, cancellations, and period comparisons from
            persisted database records.
          </p>
        </div>
        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => {
              onRefresh();
              fetchFilteredAnalytics();
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${fetching ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            disabled={exporting}
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50 transition-colors whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{exporting ? 'Exporting...' : 'Export Report (CSV)'}</span>
          </button>
        </div>
      </div>

      {/* Filter Bar */}
      <section className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-700">
            <Filter className="w-3.5 h-3.5 text-blue-700" />
            <span>Date Range &amp; Zone Filters</span>
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {(
              [
                ['today', 'Today'],
                ['7d', '7 Days'],
                ['30d', '30 Days'],
                ['90d', '90 Days'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => applyPreset(key)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  preset === key
                    ? 'bg-white text-slate-950 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
          <div>
            <label className="block text-[11px] font-medium text-slate-600 mb-1">From Date</label>
            <input
              type="date"
              value={startDate}
              max={endDate}
              onChange={(e) => {
                setPreset('custom');
                setStartDate(e.target.value);
              }}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono bg-white focus:border-blue-600 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-600 mb-1">To Date</label>
            <input
              type="date"
              value={endDate}
              min={startDate}
              onChange={(e) => {
                setPreset('custom');
                setEndDate(e.target.value);
              }}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono bg-white focus:border-blue-600 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-600 mb-1">
              Parking Zone
            </label>
            <select
              value={zoneId}
              onChange={(e) => setZoneId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs bg-white focus:border-blue-600 focus:outline-none"
            >
              <option value="all">All Campus Zones</option>
              {zones.map((z) => (
                <option key={z.id} value={z.id}>
                  {z.label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={handleResetFilters}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset Filters</span>
            </button>
          </div>
        </div>

        {/* Data Provenance / Sample vs Live Notice */}
        <div
          className={`rounded-lg border px-3.5 py-2.5 text-xs flex items-start gap-2.5 ${
            data.dataSource.mode === 'empty'
              ? 'border-amber-200 bg-amber-50/70 text-amber-900'
              : data.dataSource.mode === 'sample_only'
              ? 'border-blue-200 bg-blue-50/60 text-slate-800'
              : 'border-emerald-200 bg-emerald-50/60 text-emerald-950'
          }`}
        >
          <Info
            className={`w-4 h-4 shrink-0 mt-0.5 ${
              data.dataSource.mode === 'empty'
                ? 'text-amber-700'
                : data.dataSource.mode === 'sample_only'
                ? 'text-blue-700'
                : 'text-emerald-700'
            }`}
          />
          <div className="flex-1 min-w-0">
            <span className="font-semibold">
              {data.dataSource.mode === 'live'
                ? 'Live Database Records'
                : data.dataSource.mode === 'sample_only'
                ? 'Sample Data Labelled'
                : 'Empty Filter Range'}
              :{' '}
            </span>
            <span>{data.dataSource.notice}</span>
          </div>
        </div>

        {fetchError && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-xs text-red-700 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{fetchError}</span>
          </div>
        )}
      </section>

      {/* Top KPI Cards */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Filtered Bookings</span>
            <Activity className="w-4 h-4 text-blue-700" />
          </div>
          <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-slate-950">
            {data.summaryRates.totalReservations}
          </p>
          <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
            {data.visitMetrics.totalVisits} gate visits · {data.visitMetrics.activeGateVisits} active
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Avg Parking Duration</span>
            <Clock className="w-4 h-4 text-blue-700" />
          </div>
          <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-slate-950">
            {data.visitMetrics.avgDurationMinutes}
            <span className="text-sm font-normal text-slate-500 ml-1">min</span>
          </p>
          <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
            {formatDurationHuman(data.visitMetrics.avgDurationMinutes)} avg ·{' '}
            {data.visitMetrics.completedVisits} completed visits
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Cancellation Rate</span>
            <Percent className="w-4 h-4 text-amber-600" />
          </div>
          <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-amber-700">
            {data.summaryRates.cancellationRate}%
          </p>
          <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
            {data.summaryRates.cancelledCount} cancelled · {data.summaryRates.completionRate}% completed
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Peak Parking Hour</span>
            <TrendingUp className="w-4 h-4 text-emerald-700" />
          </div>
          <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-slate-950">
            {data.summaryRates.peakHourLabel ?? '—'}
          </p>
          <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
            {data.summaryRates.peakHourCount} concurrent bays · {data.summaryRates.overallOccupancyRate}% live util
          </p>
        </div>
      </section>

      {/* Row 1: Daily Parking Occupancy + Weekly/Monthly Trends */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Daily Parking Occupancy Chart */}
        <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-6 flex flex-col justify-between">
          <div>
            <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
              <div>
                <h3 className="text-base font-semibold text-slate-950 font-display">
                  Daily Parking Occupancy
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Daily bay utilization (%) and booking volume across {dailySeries.length} day
                  {dailySeries.length === 1 ? '' : 's'}
                </p>
              </div>
              {activeDayDetail && (
                <div className="text-right text-xs font-mono tabular-nums">
                  <p className="font-semibold text-slate-900">
                    {activeDayDetail.label} ({activeDayDetail.date})
                  </p>
                  <p className="text-slate-600">
                    {activeDayDetail.occupancyRate}% occupancy · {activeDayDetail.totalBookings} bookings
                  </p>
                </div>
              )}
            </div>

            {dailySeries.length === 0 ? (
              <div className="h-48 flex items-center justify-center text-xs text-slate-500">
                No days in selected date range.
              </div>
            ) : (
              <div className="w-full overflow-x-auto">
                <svg
                  viewBox={`0 0 ${chartW} ${chartH}`}
                  className="w-full h-48 overflow-visible"
                  role="img"
                  aria-label="Daily parking occupancy line chart"
                >
                  <defs>
                    <linearGradient id="dailyOccGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#1d4ed8" stopOpacity="0.22" />
                      <stop offset="100%" stopColor="#1d4ed8" stopOpacity="0.01" />
                    </linearGradient>
                  </defs>

                  {[0, 25, 50, 75, 100].map((pct) => {
                    const y = padY + plotH - (pct / 100) * plotH;
                    return (
                      <g key={pct}>
                        <line
                          x1={padX}
                          y1={y}
                          x2={chartW - padX}
                          y2={y}
                          stroke="#e2e8f0"
                          strokeWidth="1"
                        />
                        <text
                          x={padX - 4}
                          y={y + 3}
                          textAnchor="end"
                          className="fill-slate-400 text-[9px] font-mono"
                        >
                          {pct}%
                        </text>
                      </g>
                    );
                  })}

                  {/* Secondary subtle bar volume indicator */}
                  {dailyCoords.map((pt) => {
                    const barH =
                      pt.item.totalBookings > 0
                        ? Math.max(4, (pt.item.totalBookings / maxDailyBookings) * (plotH * 0.45))
                        : 0;
                    const barW = Math.min(18, Math.max(4, plotW / Math.max(dailyCoords.length, 6) - 3));
                    return (
                      <rect
                        key={`bar-${pt.item.date}`}
                        x={pt.x - barW / 2}
                        y={padY + plotH - barH}
                        width={barW}
                        height={barH}
                        rx="2"
                        className={
                          hoveredDayIdx === pt.idx ? 'fill-blue-300' : 'fill-slate-200/80'
                        }
                      />
                    );
                  })}

                  {areaPath && <path d={areaPath} fill="url(#dailyOccGrad)" />}
                  {linePath && (
                    <path
                      d={linePath}
                      fill="none"
                      stroke="#1d4ed8"
                      strokeWidth="2.2"
                      strokeLinejoin="round"
                    />
                  )}

                  {dailyCoords.map((pt) => (
                    <g
                      key={pt.item.date}
                      onMouseEnter={() => setHoveredDayIdx(pt.idx)}
                      onMouseLeave={() => setHoveredDayIdx(null)}
                      className="cursor-pointer"
                    >
                      <rect
                        x={pt.x - Math.max(8, plotW / Math.max(dailyCoords.length * 2, 10))}
                        y={padY}
                        width={Math.max(16, plotW / Math.max(dailyCoords.length, 5))}
                        height={plotH}
                        fill="transparent"
                      />
                      <circle
                        cx={pt.x}
                        cy={pt.y}
                        r={hoveredDayIdx === pt.idx ? 5 : pt.item.totalBookings > 0 ? 3.5 : 2}
                        className={
                          hoveredDayIdx === pt.idx
                            ? 'fill-slate-950 stroke-white stroke-2'
                            : pt.item.totalBookings > 0
                            ? 'fill-blue-700'
                            : 'fill-slate-300'
                        }
                      />
                    </g>
                  ))}
                </svg>

                <div className="flex items-center justify-between text-[10px] font-mono text-slate-500 px-4 mt-1">
                  <span>{dailySeries[0]?.label}</span>
                  {dailySeries.length > 2 && (
                    <span>{dailySeries[Math.floor(dailySeries.length / 2)]?.label}</span>
                  )}
                  <span>{dailySeries[dailySeries.length - 1]?.label}</span>
                </div>
              </div>
            )}
          </div>

          {activeDayDetail && (
            <div className="mt-4 pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
              <div className="flex items-center gap-4">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-0.5 bg-blue-700 inline-block" aria-hidden="true" />
                  Occupancy Rate (%)
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-slate-200 inline-block" aria-hidden="true" />
                  Daily Booking Volume
                </span>
              </div>
              <span className="font-mono tabular-nums">
                {activeDayDetail.occupiedOrCompleted} completed/active · {activeDayDetail.reserved} reserved ·{' '}
                {activeDayDetail.cancelled} cancelled
              </span>
            </div>
          )}
        </div>

        {/* Weekly & Monthly Trends Chart */}
        <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-6 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-3 mb-4">
              <div>
                <h3 className="text-base font-semibold text-slate-950 font-display">
                  Weekly &amp; Monthly Trends
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Volume, cancellations, and stay duration
                </p>
              </div>
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg shrink-0">
                <button
                  type="button"
                  onClick={() => setTrendMode('weekly')}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                    trendMode === 'weekly'
                      ? 'bg-white text-slate-950 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Weekly
                </button>
                <button
                  type="button"
                  onClick={() => setTrendMode('monthly')}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                    trendMode === 'monthly'
                      ? 'bg-white text-slate-950 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Monthly
                </button>
              </div>
            </div>

            {activeTrendSeries.length === 0 ? (
              <div className="h-44 flex items-center justify-center text-xs text-slate-500">
                No {trendMode} buckets in selected range.
              </div>
            ) : (
              <div className="space-y-3 max-h-60 overflow-y-auto pr-1">
                {activeTrendSeries.map((bucket) => {
                  const activeWidth = Math.round(
                    (bucket.completedOrActive / maxTrendBookings) * 100
                  );
                  const cancelWidth = Math.round((bucket.cancelled / maxTrendBookings) * 100);
                  return (
                    <div key={bucket.periodKey} className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-medium text-slate-900">{bucket.label}</span>
                        <span className="font-mono tabular-nums text-slate-600">
                          <strong className="text-slate-950">{bucket.totalBookings}</strong> bookings
                          · {bucket.cancellationRate}% cancel
                        </span>
                      </div>
                      <div className="h-2.5 w-full rounded-full bg-slate-100 overflow-hidden flex">
                        {activeWidth > 0 && (
                          <div
                            className="h-full bg-blue-700"
                            style={{ width: `${activeWidth}%` }}
                            title={`${bucket.completedOrActive} completed/active`}
                          />
                        )}
                        {cancelWidth > 0 && (
                          <div
                            className="h-full bg-amber-500"
                            style={{ width: `${cancelWidth}%` }}
                            title={`${bucket.cancelled} cancelled`}
                          />
                        )}
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-slate-500 font-mono tabular-nums">
                        <span>{bucket.completedOrActive} active/completed</span>
                        <span>
                          {bucket.avgDurationMinutes > 0
                            ? `${bucket.avgDurationMinutes}m avg stay`
                            : 'No completed stays'}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="mt-4 pt-3 border-t border-slate-100 flex items-center gap-4 text-xs text-slate-500">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-blue-700" aria-hidden="true" />
              Active / Completed
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-amber-500" aria-hidden="true" />
              Cancelled
            </span>
          </div>
        </div>
      </section>

      {/* Row 2: Peak Parking Hours + Cancellation Rate & Lifecycle */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-6">
          <div className="flex flex-wrap items-start justify-between gap-3 mb-5">
            <div>
              <h3 className="text-base font-semibold text-slate-950 font-display">
                Peak Parking Hours (06:00 – 22:00)
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Overlapping bookings and gate check-ins by hour across filtered days
              </p>
            </div>
            {activeHourDetail ? (
              <span className="text-xs font-mono tabular-nums text-slate-700 font-semibold">
                {activeHourDetail.hourLabel}:{' '}
                {activeHourDetail.bookedCount + activeHourDetail.checkedInCount} total (
                {activeHourDetail.checkedInCount} checked in)
              </span>
            ) : (
              data.summaryRates.peakHourLabel && (
                <span className="text-xs font-mono tabular-nums text-blue-700 font-semibold">
                  Peak: {data.summaryRates.peakHourLabel} ({data.summaryRates.peakHourCount} bays)
                </span>
              )
            )}
          </div>

          <div className="h-52 flex items-end gap-1.5 sm:gap-2">
            {data.hourlyDemand.map((item) => {
              const count = item.bookedCount + item.checkedInCount;
              const pct = Math.max(6, Math.round((count / maxHourly) * 100));
              const isPeak =
                data.summaryRates.peakHourLabel === item.hourLabel && count > 0;
              return (
                <div
                  key={item.hour}
                  onMouseEnter={() => setHoveredHour(item.hour)}
                  onMouseLeave={() => setHoveredHour(null)}
                  className="flex-1 flex flex-col items-center justify-end h-full gap-1.5 group cursor-pointer"
                  title={`${item.hourLabel}: ${count} total (${item.checkedInCount} checked in)`}
                >
                  <span className="text-[10px] font-mono tabular-nums text-slate-700 font-semibold">
                    {count > 0 ? count : ''}
                  </span>
                  <div className="w-full max-w-[28px] flex-1 flex items-end">
                    <div
                      className={`w-full rounded-t-md transition-all duration-150 ${
                        count === 0
                          ? 'bg-slate-100'
                          : isPeak
                          ? 'bg-slate-950 group-hover:bg-slate-800'
                          : 'bg-blue-700 group-hover:bg-blue-600'
                      }`}
                      style={{ height: `${count > 0 ? pct : 6}%` }}
                    />
                  </div>
                  <span
                    className={`text-[10px] font-mono tabular-nums ${
                      isPeak ? 'font-bold text-slate-950' : 'text-slate-500'
                    }`}
                  >
                    {String(item.hour).padStart(2, '0')}
                  </span>
                </div>
              );
            })}
          </div>

          <div className="mt-4 pt-3 border-t border-slate-100 flex flex-wrap items-center gap-4 text-xs text-slate-500">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-slate-950" aria-hidden="true" />
              Peak Hour
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-blue-700" aria-hidden="true" />
              Active / Scheduled Demand
            </span>
          </div>
        </div>

        {/* Cancellation Rates & Status Breakdown Donut */}
        <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-6 flex flex-col justify-between">
          <div>
            <h3 className="text-base font-semibold text-slate-950 font-display">
              Cancellation Rate &amp; Lifecycle
            </h3>
            <p className="text-xs text-slate-500 mt-0.5 mb-4">
              Reservation outcomes inside filtered range
            </p>

            <div className="flex flex-col sm:flex-row items-center gap-6">
              <div className="relative w-32 h-32 shrink-0 flex items-center justify-center">
                <svg viewBox="0 0 120 120" className="w-32 h-32 -rotate-90">
                  <circle
                    cx="60"
                    cy="60"
                    r={donutRadius}
                    fill="none"
                    stroke="#f1f5f9"
                    strokeWidth="14"
                  />
                  {donutSegments.map((seg) => (
                    <circle
                      key={seg.status}
                      cx="60"
                      cy="60"
                      r={donutRadius}
                      fill="none"
                      stroke={seg.color}
                      strokeWidth="14"
                      strokeDasharray={`${seg.dash} ${donutCircumference - seg.dash}`}
                      strokeDashoffset={-seg.offset}
                    />
                  ))}
                </svg>
                <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
                  <span className="text-lg font-bold font-mono tabular-nums text-slate-950">
                    {data.summaryRates.cancellationRate}%
                  </span>
                  <span className="text-[10px] text-slate-500">Cancelled</span>
                </div>
              </div>

              <div className="flex-1 w-full space-y-2.5">
                {data.statusBreakdown.map((row) => {
                  const pct =
                    totalStatusCount > 0
                      ? Math.round((row.count / totalStatusCount) * 1000) / 10
                      : 0;
                  return (
                    <div
                      key={row.status}
                      className="flex items-center justify-between gap-2 text-xs"
                    >
                      <ReservationStatusLabel status={row.status} />
                      <span className="font-mono tabular-nums text-slate-700">
                        {row.count} ({pct}%)
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="mt-5 pt-4 border-t border-slate-100 grid grid-cols-3 gap-3 text-xs">
            {data.zoneUtilization.map((z) => (
              <div key={z.zoneId} className="space-y-0.5">
                <p className="text-slate-500 truncate">{z.zoneLabel.split(' — ')[0]}</p>
                <p className="font-mono tabular-nums font-semibold text-slate-950">
                  {z.avgDurationMinutes > 0 ? `${z.avgDurationMinutes}m` : '—'}
                </p>
                <p className="text-[10px] text-slate-400">avg stay</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Row 3: Zone-Wise Utilization & Most Frequently Booked Slots */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-semibold text-slate-950 font-display">
                Zone-Wise Parking Utilization
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Click any zone row to filter dashboard metrics to that zone
              </p>
            </div>
            <Layers className="w-4 h-4 text-slate-400 shrink-0" />
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">Campus Zone</th>
                  <th className="py-3 px-3 text-right">Bays</th>
                  <th className="py-3 px-3 text-right">Avail</th>
                  <th className="py-3 px-3 text-right">Occ</th>
                  <th className="py-3 px-3 text-right">Rsv</th>
                  <th className="py-3 px-3 text-right">Bookings</th>
                  <th className="py-3 px-3 text-right">Avg Stay</th>
                  <th className="py-3 px-4 text-right">Live Util</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {data.zoneUtilization.map((z) => {
                  const isFocused = zoneId === z.zoneId;
                  return (
                    <tr
                      key={z.zoneId}
                      onClick={() => setZoneId(isFocused ? 'all' : z.zoneId)}
                      className={`cursor-pointer transition-colors ${
                        isFocused ? 'bg-blue-50/70' : 'hover:bg-slate-50/80'
                      }`}
                    >
                      <td className="py-3 px-4">
                        <p className="font-medium text-slate-950">{z.zoneLabel}</p>
                        <div className="mt-1.5 h-1.5 w-28 rounded-full bg-slate-100 overflow-hidden flex">
                          <div
                            className="h-full bg-red-600"
                            style={{
                              width: `${z.total > 0 ? (z.occupied / z.total) * 100 : 0}%`,
                            }}
                          />
                          <div
                            className="h-full bg-amber-500"
                            style={{
                              width: `${z.total > 0 ? (z.reserved / z.total) * 100 : 0}%`,
                            }}
                          />
                          <div
                            className="h-full bg-emerald-600"
                            style={{
                              width: `${z.total > 0 ? (z.available / z.total) * 100 : 0}%`,
                            }}
                          />
                        </div>
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums">{z.total}</td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-emerald-700 font-semibold">
                        {z.available}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-red-700">
                        {z.occupied}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-amber-700">
                        {z.reserved}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-800">
                        {z.periodBookings}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-600">
                        {z.avgDurationMinutes > 0 ? `${z.avgDurationMinutes}m` : '—'}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-slate-950">
                        {z.occupancyRate}%
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Most Frequently Booked Slots */}
        <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-6">
          <div className="flex items-center justify-between gap-2 mb-4">
            <div>
              <h3 className="text-base font-semibold text-slate-950 font-display">
                Most Frequently Booked Slots
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Ranked bays by reservation count in filtered period
              </p>
            </div>
            <BarChart3 className="w-4 h-4 text-blue-700 shrink-0" />
          </div>

          {data.topBookedSlots.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500">
              No slot bookings found in this filter range.
            </div>
          ) : (
            <div className="space-y-3">
              {data.topBookedSlots.map((slot) => {
                const maxSlotBookings = Math.max(1, data.topBookedSlots[0]?.bookingsCount ?? 1);
                const barPct = Math.round((slot.bookingsCount / maxSlotBookings) * 100);
                return (
                  <div key={slot.slotId} className="space-y-1">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <span className="font-mono font-bold text-slate-950">
                          {slot.slotLabel}
                        </span>
                        <span className="text-slate-500 ml-2">
                          {slot.zoneLabel.split(' — ')[0]} · {formatSlotType(slot.slotType)}
                        </span>
                      </div>
                      <span className="font-mono tabular-nums text-slate-800 font-semibold shrink-0">
                        {slot.bookingsCount} ({slot.sharePercent}%)
                      </span>
                    </div>
                    <div className="h-2 w-full rounded-full bg-slate-100 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-blue-700"
                        style={{ width: `${barPct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* Row 4: Day-over-Day & Week-over-Week Comparison */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Day Comparison */}
        <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-base font-semibold text-slate-950 font-display">
                Day-over-Day Comparison
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Compare parking demand and cancellations between two calendar dates
              </p>
            </div>
            <span className={`text-xs font-mono font-semibold ${dayBookingsDelta.tone}`}>
              {dayBookingsDelta.text}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-slate-600 mb-1">
                Primary Day (Day A)
              </label>
              <input
                type="date"
                value={compareDayA}
                onChange={(e) => setCompareDayA(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-mono bg-white focus:border-blue-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-600 mb-1">
                Comparison Day (Day B)
              </label>
              <input
                type="date"
                value={compareDayB}
                onChange={(e) => setCompareDayB(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-mono bg-white focus:border-blue-600 focus:outline-none"
              />
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 font-medium">Metric</th>
                  <th className="py-2 text-right font-mono">{data.comparisons.dayA.rangeLabel}</th>
                  <th className="py-2 text-right font-mono">{data.comparisons.dayB.rangeLabel}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                <tr>
                  <td className="py-2.5 text-slate-700">Total Bookings</td>
                  <td className="py-2.5 text-right font-mono tabular-nums font-semibold text-slate-950">
                    {data.comparisons.dayA.totalBookings}
                  </td>
                  <td className="py-2.5 text-right font-mono tabular-nums text-slate-700">
                    {data.comparisons.dayB.totalBookings}
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 text-slate-700">Checked-In / Completed</td>
                  <td className="py-2.5 text-right font-mono tabular-nums font-semibold text-emerald-700">
                    {data.comparisons.dayA.checkedInOrCompleted}
                  </td>
                  <td className="py-2.5 text-right font-mono tabular-nums text-slate-700">
                    {data.comparisons.dayB.checkedInOrCompleted}
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 text-slate-700">Cancellation Rate</td>
                  <td className="py-2.5 text-right font-mono tabular-nums font-semibold text-amber-700">
                    {data.comparisons.dayA.cancellationRate}%
                  </td>
                  <td className="py-2.5 text-right font-mono tabular-nums text-slate-700">
                    {data.comparisons.dayB.cancellationRate}%
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 text-slate-700">Avg Duration</td>
                  <td className="py-2.5 text-right font-mono tabular-nums text-slate-900">
                    {data.comparisons.dayA.avgDurationMinutes}m
                  </td>
                  <td className="py-2.5 text-right font-mono tabular-nums text-slate-700">
                    {data.comparisons.dayB.avgDurationMinutes}m
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 text-slate-700">Peak Hour</td>
                  <td className="py-2.5 text-right font-mono tabular-nums text-slate-900">
                    {data.comparisons.dayA.peakHourLabel ?? '—'}
                  </td>
                  <td className="py-2.5 text-right font-mono tabular-nums text-slate-700">
                    {data.comparisons.dayB.peakHourLabel ?? '—'}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        {/* Week-over-Week Comparison */}
        <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-base font-semibold text-slate-950 font-display">
                Week-over-Week Comparison
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                7-day window ending {endDate} vs preceding 7 days
              </p>
            </div>
            <div className="text-right text-xs font-mono">
              <span className={`font-semibold ${weekBookingsDelta.tone}`}>
                {weekBookingsDelta.text} bookings
              </span>
            </div>
          </div>

          <div className="overflow-x-auto pt-1">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 font-medium">Metric</th>
                  <th className="py-2 text-right font-mono">
                    {data.comparisons.thisWeek.rangeLabel}
                  </th>
                  <th className="py-2 text-right font-mono">
                    {data.comparisons.previousWeek.rangeLabel}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                <tr>
                  <td className="py-2.5 text-slate-700">Total Bookings</td>
                  <td className="py-2.5 text-right font-mono tabular-nums font-semibold text-slate-950">
                    {data.comparisons.thisWeek.totalBookings}
                  </td>
                  <td className="py-2.5 text-right font-mono tabular-nums text-slate-700">
                    {data.comparisons.previousWeek.totalBookings}
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 text-slate-700">Checked-In / Completed</td>
                  <td className="py-2.5 text-right font-mono tabular-nums font-semibold text-emerald-700">
                    {data.comparisons.thisWeek.checkedInOrCompleted}
                  </td>
                  <td className="py-2.5 text-right font-mono tabular-nums text-slate-700">
                    {data.comparisons.previousWeek.checkedInOrCompleted}
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 text-slate-700">Cancelled Reservations</td>
                  <td className="py-2.5 text-right font-mono tabular-nums text-slate-900">
                    {data.comparisons.thisWeek.cancelledCount}
                  </td>
                  <td className="py-2.5 text-right font-mono tabular-nums text-slate-700">
                    {data.comparisons.previousWeek.cancelledCount}
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 text-slate-700">Cancellation Rate</td>
                  <td className="py-2.5 text-right font-mono tabular-nums font-semibold text-amber-700">
                    {data.comparisons.thisWeek.cancellationRate}%
                  </td>
                  <td className="py-2.5 text-right font-mono tabular-nums text-slate-700">
                    {data.comparisons.previousWeek.cancellationRate}%{' '}
                    <span className="text-[10px] text-slate-500">({weekCancelDelta.text})</span>
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 text-slate-700">Avg Duration</td>
                  <td className="py-2.5 text-right font-mono tabular-nums text-slate-900">
                    {data.comparisons.thisWeek.avgDurationMinutes}m
                  </td>
                  <td className="py-2.5 text-right font-mono tabular-nums text-slate-700">
                    {data.comparisons.previousWeek.avgDurationMinutes}m
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 text-slate-700">Peak Hour</td>
                  <td className="py-2.5 text-right font-mono tabular-nums text-slate-900">
                    {data.comparisons.thisWeek.peakHourLabel ?? '—'}
                  </td>
                  <td className="py-2.5 text-right font-mono tabular-nums text-slate-700">
                    {data.comparisons.previousWeek.peakHourLabel ?? '—'}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </div>
  );
}
