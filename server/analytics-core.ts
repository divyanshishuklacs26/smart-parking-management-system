import type {
  AnalyticsComparisonMetrics,
  AnalyticsResponse,
  OverviewResponse,
  ReservationStatus,
  SlotType,
} from '../src/types/parking.ts';

export interface AnalyticsReservationRow {
  id: string;
  slot_id: string;
  slot_label: string;
  slot_type: SlotType;
  zone_id: string;
  zone_label: string;
  start_at: string;
  end_at: string;
  status: ReservationStatus;
  user_is_sample: number;
  entered_at: string | null;
  exited_at: string | null;
}

export interface AnalyticsQueryOptions {
  startDate?: string;
  endDate?: string;
  zoneId?: string;
  compareDayA?: string;
  compareDayB?: string;
  tzOffsetMinutes?: number;
}

export const SEEDED_SAMPLE_RESERVATION_IDS = new Set([
  'RES-2026-0994',
  'RES-2026-0995',
  'RES-2026-0996',
  'RES-2026-1001',
  'RES-2026-1002',
  'RES-2026-1003',
  'RES-2026-1004',
  'RES-2026-1005',
  'RES-2026-1006',
  'RES-2026-1007',
  'RES-2026-1008',
]);

export function isVehicleCompatibleWithSlotCore(slotType: SlotType, vehicleType: string): {
  compatible: boolean;
  reason: string | null;
} {
  const vt = vehicleType.trim().toLowerCase();
  if (slotType === 'ev' && vt !== 'ev') {
    return {
      compatible: false,
      reason: 'EV charging bay is reserved for electric vehicles (EV)',
    };
  }
  if (slotType === 'compact' && vt === 'suv') {
    return {
      compatible: false,
      reason: 'Compact bay does not accommodate full-size SUVs',
    };
  }
  return { compatible: true, reason: null };
}

function isValidYmd(val?: string): val is string {
  return Boolean(val && /^\d{4}-\d{2}-\d{2}$/.test(val));
}

function toLocalYmd(ms: number, tzOffsetMinutes: number): string {
  return new Date(ms - tzOffsetMinutes * 60_000).toISOString().slice(0, 10);
}

function localDayStartMs(ymd: string, tzOffsetMinutes: number): number {
  const [y, m, d] = ymd.split('-').map(Number);
  return Date.UTC(y, m - 1, d, 0, 0, 0, 0) + tzOffsetMinutes * 60_000;
}

function shiftYmd(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays, 0, 0, 0, 0));
  return dt.toISOString().slice(0, 10);
}

function formatShortDayLabel(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

function getLocalWeekMonday(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const day = dt.getUTCDay();
  const diffToMon = day === 0 ? -6 : 1 - day;
  dt.setUTCDate(dt.getUTCDate() + diffToMon);
  return dt.toISOString().slice(0, 10);
}

function formatMonthLabel(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, 1));
  return dt.toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
}

function computeComparisonBlock(
  label: string,
  rangeStartYmd: string,
  rangeEndYmd: string,
  rows: AnalyticsReservationRow[],
  tzOffsetMinutes: number
): AnalyticsComparisonMetrics {
  const startMs = localDayStartMs(rangeStartYmd, tzOffsetMinutes);
  const endMs = localDayStartMs(rangeEndYmd, tzOffsetMinutes) + 86_400_000;

  const matching = rows.filter((r) => {
    const s = Date.parse(r.start_at);
    const e = Date.parse(r.end_at);
    return s < endMs && e > startMs;
  });

  const totalBookings = matching.length;
  const checkedInOrCompleted = matching.filter(
    (r) => r.status === 'checked_in' || r.status === 'completed'
  ).length;
  const cancelledCount = matching.filter((r) => r.status === 'cancelled').length;
  const cancellationRate =
    totalBookings > 0 ? Math.round((cancelledCount / totalBookings) * 1000) / 10 : 0;

  const durations: number[] = [];
  for (const r of matching) {
    if (r.entered_at && r.exited_at) {
      const mins = (Date.parse(r.exited_at) - Date.parse(r.entered_at)) / 60_000;
      if (mins >= 0) durations.push(mins);
    }
  }
  const avgDurationMinutes =
    durations.length > 0
      ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length)
      : 0;

  const hourCounts = new Map<number, number>();
  for (const r of matching) {
    if (r.status === 'cancelled' || r.status === 'expired') continue;
    const s = Math.max(Date.parse(r.start_at), startMs);
    const e = Math.min(Date.parse(r.end_at), endMs);
    for (let h = 6; h <= 22; h++) {
      let overlapsHour = false;
      for (let dYmd = rangeStartYmd; dYmd <= rangeEndYmd; dYmd = shiftYmd(dYmd, 1)) {
        const hStart = localDayStartMs(dYmd, tzOffsetMinutes) + h * 3_600_000;
        const hEnd = hStart + 3_600_000;
        if (s < hEnd && e > hStart) {
          overlapsHour = true;
          break;
        }
      }
      if (overlapsHour) {
        hourCounts.set(h, (hourCounts.get(h) ?? 0) + 1);
      }
    }
  }

  let peakHourLabel: string | null = null;
  let peakVal = 0;
  for (const [h, count] of hourCounts.entries()) {
    if (count > peakVal) {
      peakVal = count;
      peakHourLabel = `${String(h).padStart(2, '0')}:00`;
    }
  }

  const rangeLabel =
    rangeStartYmd === rangeEndYmd
      ? formatShortDayLabel(rangeStartYmd)
      : `${formatShortDayLabel(rangeStartYmd)} – ${formatShortDayLabel(rangeEndYmd)}`;

  return {
    label,
    rangeLabel,
    totalBookings,
    checkedInOrCompleted,
    cancelledCount,
    cancellationRate,
    avgDurationMinutes,
    peakHourLabel,
  };
}

export function computeAnalyticsFromRows(params: {
  options?: AnalyticsQueryOptions;
  overview: OverviewResponse;
  allReservations: AnalyticsReservationRow[];
  slots: Array<{ id: string; zone_id: string; label: string; type: SlotType }>;
}): AnalyticsResponse {
  const options = params.options ?? {};
  const { overview } = params;

  const tzOffsetMinutes =
    typeof options.tzOffsetMinutes === 'number' &&
    Number.isFinite(options.tzOffsetMinutes) &&
    Math.abs(options.tzOffsetMinutes) <= 840
      ? Math.trunc(options.tzOffsetMinutes)
      : 0;

  const todayYmd = toLocalYmd(Date.now(), tzOffsetMinutes);
  let endDate = isValidYmd(options.endDate) ? options.endDate : todayYmd;
  let startDate = isValidYmd(options.startDate) ? options.startDate : shiftYmd(endDate, -29);
  if (startDate > endDate) {
    const tmp = startDate;
    startDate = endDate;
    endDate = tmp;
  }

  const zoneIdFilter =
    options.zoneId && options.zoneId !== 'all' ? options.zoneId.trim() : 'all';

  const compareDayA = isValidYmd(options.compareDayA) ? options.compareDayA : endDate;
  const compareDayB = isValidYmd(options.compareDayB)
    ? options.compareDayB
    : shiftYmd(endDate, -1);

  const rangeStartMs = localDayStartMs(startDate, tzOffsetMinutes);
  const rangeEndMs = localDayStartMs(endDate, tzOffsetMinutes) + 86_400_000;

  const allZoneReservations =
    zoneIdFilter !== 'all'
      ? params.allReservations.filter((r) => r.zone_id === zoneIdFilter)
      : params.allReservations;

  const rangeReservations = allZoneReservations.filter((r) => {
    const s = Date.parse(r.start_at);
    const e = Date.parse(r.end_at);
    return s < rangeEndMs && e > rangeStartMs;
  });

  let userCreatedCount = 0;
  let sampleRecordCount = 0;
  for (const r of rangeReservations) {
    const isSeeded = r.user_is_sample === 1 && SEEDED_SAMPLE_RESERVATION_IDS.has(r.id);
    if (isSeeded) sampleRecordCount++;
    else userCreatedCount++;
  }

  let dataMode: 'live' | 'sample_only' | 'empty' = 'live';
  let dataNotice = `Showing metrics computed from ${rangeReservations.length} stored reservations (${userCreatedCount} live user booking${userCreatedCount === 1 ? '' : 's'}).`;
  if (rangeReservations.length === 0) {
    dataMode = 'empty';
    dataNotice =
      'No stored reservations or gate visits match this date and zone selection. Reset filters or create a reservation to populate charts.';
  } else if (userCreatedCount === 0) {
    dataMode = 'sample_only';
    dataNotice = `Sample Dataset Active — Showing ${sampleRecordCount} pre-seeded campus sample records because no user-created bookings match this window yet.`;
  }

  let totalVisits = 0;
  let activeGateVisits = 0;
  let completedVisits = 0;
  const completedDurations: number[] = [];

  for (const r of rangeReservations) {
    if (r.entered_at) {
      totalVisits++;
      if (!r.exited_at) {
        activeGateVisits++;
      } else {
        completedVisits++;
        const mins = (Date.parse(r.exited_at) - Date.parse(r.entered_at)) / 60_000;
        if (mins >= 0) completedDurations.push(mins);
      }
    }
  }
  const avgDurationMinutes =
    completedDurations.length > 0
      ? Math.round(completedDurations.reduce((a, b) => a + b, 0) / completedDurations.length)
      : 0;

  const allStatuses: ReservationStatus[] = [
    'reserved',
    'checked_in',
    'completed',
    'cancelled',
    'expired',
  ];
  const statusMap = new Map<ReservationStatus, number>();
  for (const r of rangeReservations) {
    statusMap.set(r.status, (statusMap.get(r.status) ?? 0) + 1);
  }
  const statusBreakdown = allStatuses.map((status) => ({
    status,
    count: statusMap.get(status) ?? 0,
  }));

  const totalReservations = rangeReservations.length;
  const cancelledCount = statusMap.get('cancelled') ?? 0;
  const expiredCount = statusMap.get('expired') ?? 0;
  const completedCount = statusMap.get('completed') ?? 0;
  const activeCount = (statusMap.get('reserved') ?? 0) + (statusMap.get('checked_in') ?? 0);
  const cancellationRate =
    totalReservations > 0 ? Math.round((cancelledCount / totalReservations) * 1000) / 10 : 0;
  const completionRate =
    totalReservations > 0 ? Math.round((completedCount / totalReservations) * 1000) / 10 : 0;

  const relevantZones =
    zoneIdFilter !== 'all'
      ? overview.zones.filter((z) => z.id === zoneIdFilter)
      : overview.zones;
  const filteredTotalCapacity = Math.max(
    1,
    relevantZones.reduce((sum, z) => sum + z.total, 0)
  );
  const filteredCurrentUsed = relevantZones.reduce((sum, z) => sum + z.occupied + z.reserved, 0);
  const overallOccupancyRate = Math.round((filteredCurrentUsed / filteredTotalCapacity) * 100);

  const slotRows =
    zoneIdFilter !== 'all'
      ? params.slots.filter((s) => s.zone_id === zoneIdFilter)
      : params.slots;

  const slotTypeTotals = new Map<SlotType, number>();
  for (const s of slotRows) {
    slotTypeTotals.set(s.type, (slotTypeTotals.get(s.type) ?? 0) + 1);
  }
  const slotTypeBookings = new Map<SlotType, number>();
  for (const r of rangeReservations) {
    slotTypeBookings.set(r.slot_type, (slotTypeBookings.get(r.slot_type) ?? 0) + 1);
  }
  const slotTypesOrder: SlotType[] = ['standard', 'ev', 'compact', 'accessible'];
  const slotTypeBreakdown = slotTypesOrder
    .filter((t) => (slotTypeTotals.get(t) ?? 0) > 0 || (slotTypeBookings.get(t) ?? 0) > 0)
    .map((type) => ({
      type,
      totalSlots: slotTypeTotals.get(type) ?? 0,
      reservationsCount: slotTypeBookings.get(type) ?? 0,
    }));

  const hours = [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22];
  const dayList: string[] = [];
  for (let d = startDate; d <= endDate && dayList.length < 90; d = shiftYmd(d, 1)) {
    dayList.push(d);
  }

  const activeRangeRows = rangeReservations.filter(
    (r) => r.status === 'reserved' || r.status === 'checked_in' || r.status === 'completed'
  );

  const hourlyDemand = hours.map((hour) => {
    let bookedCount = 0;
    let checkedInCount = 0;

    for (const r of activeRangeRows) {
      const s = Date.parse(r.start_at);
      const e = Date.parse(r.end_at);
      for (const ymd of dayList) {
        const winStart = localDayStartMs(ymd, tzOffsetMinutes) + hour * 3_600_000;
        const winEnd = winStart + 3_600_000;
        if (s < winEnd && e > winStart) {
          if (r.status === 'checked_in') checkedInCount++;
          else bookedCount++;
          break;
        }
      }
    }

    return {
      hour,
      hourLabel: `${String(hour).padStart(2, '0')}:00`,
      bookedCount,
      checkedInCount,
    };
  });

  let peakHourLabel: string | null = null;
  let peakHourCount = 0;
  for (const h of hourlyDemand) {
    const total = h.bookedCount + h.checkedInCount;
    if (total > peakHourCount) {
      peakHourCount = total;
      peakHourLabel = h.hourLabel;
    }
  }

  const displayDays = dayList.length > 31 ? dayList.slice(-31) : dayList;
  const dailyOccupancy = displayDays.map((ymd) => {
    const dStart = localDayStartMs(ymd, tzOffsetMinutes);
    const dEnd = dStart + 86_400_000;
    const dayRows = rangeReservations.filter((r) => {
      const s = Date.parse(r.start_at);
      const e = Date.parse(r.end_at);
      return s < dEnd && e > dStart;
    });

    const occupiedOrCompleted = dayRows.filter(
      (r) => r.status === 'checked_in' || r.status === 'completed'
    ).length;
    const reserved = dayRows.filter((r) => r.status === 'reserved').length;
    const cancelled = dayRows.filter((r) => r.status === 'cancelled').length;
    const uniqueUsedSlots = new Set(
      dayRows
        .filter((r) => r.status === 'reserved' || r.status === 'checked_in' || r.status === 'completed')
        .map((r) => r.slot_id)
    ).size;

    return {
      date: ymd,
      label: formatShortDayLabel(ymd),
      totalBookings: dayRows.length,
      occupiedOrCompleted,
      reserved,
      cancelled,
      occupancyRate: Math.min(100, Math.round((uniqueUsedSlots / filteredTotalCapacity) * 100)),
    };
  });

  const weekBuckets = new Map<string, AnalyticsReservationRow[]>();
  for (const r of rangeReservations) {
    const localStartYmd = toLocalYmd(Date.parse(r.start_at), tzOffsetMinutes);
    const weekMon = getLocalWeekMonday(localStartYmd);
    const arr = weekBuckets.get(weekMon) ?? [];
    arr.push(r);
    weekBuckets.set(weekMon, arr);
  }
  const endWeekMon = getLocalWeekMonday(endDate);
  const startWeekMon = getLocalWeekMonday(startDate);
  for (let w = startWeekMon; w <= endWeekMon && weekBuckets.size < 16; w = shiftYmd(w, 7)) {
    if (!weekBuckets.has(w)) weekBuckets.set(w, []);
  }
  const weeklyTrends = Array.from(weekBuckets.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-12)
    .map(([weekMon, rows]) => {
      const completedOrActive = rows.filter(
        (r) => r.status === 'checked_in' || r.status === 'completed' || r.status === 'reserved'
      ).length;
      const cancelled = rows.filter((r) => r.status === 'cancelled').length;
      const durs = rows
        .filter((r) => r.entered_at && r.exited_at)
        .map((r) => (Date.parse(r.exited_at!) - Date.parse(r.entered_at!)) / 60_000)
        .filter((m) => m >= 0);
      return {
        periodKey: weekMon,
        label: `Wk ${formatShortDayLabel(weekMon)}`,
        totalBookings: rows.length,
        completedOrActive,
        cancelled,
        cancellationRate:
          rows.length > 0 ? Math.round((cancelled / rows.length) * 1000) / 10 : 0,
        avgDurationMinutes:
          durs.length > 0 ? Math.round(durs.reduce((a, b) => a + b, 0) / durs.length) : 0,
      };
    });

  const monthBuckets = new Map<string, AnalyticsReservationRow[]>();
  for (const r of rangeReservations) {
    const ym = toLocalYmd(Date.parse(r.start_at), tzOffsetMinutes).slice(0, 7);
    const arr = monthBuckets.get(ym) ?? [];
    arr.push(r);
    monthBuckets.set(ym, arr);
  }
  const endYm = endDate.slice(0, 7);
  if (!monthBuckets.has(endYm)) monthBuckets.set(endYm, []);

  const monthlyTrends = Array.from(monthBuckets.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-12)
    .map(([ym, rows]) => {
      const completedOrActive = rows.filter(
        (r) => r.status === 'checked_in' || r.status === 'completed' || r.status === 'reserved'
      ).length;
      const cancelled = rows.filter((r) => r.status === 'cancelled').length;
      const durs = rows
        .filter((r) => r.entered_at && r.exited_at)
        .map((r) => (Date.parse(r.exited_at!) - Date.parse(r.entered_at!)) / 60_000)
        .filter((m) => m >= 0);
      return {
        periodKey: ym,
        label: formatMonthLabel(ym),
        totalBookings: rows.length,
        completedOrActive,
        cancelled,
        cancellationRate:
          rows.length > 0 ? Math.round((cancelled / rows.length) * 1000) / 10 : 0,
        avgDurationMinutes:
          durs.length > 0 ? Math.round(durs.reduce((a, b) => a + b, 0) / durs.length) : 0,
      };
    });

  const zoneUtilization = overview.zones.map((z) => {
    const used = z.occupied + z.reserved;
    const zRows = rangeReservations.filter((r) => r.zone_id === z.id);
    const zCancels = zRows.filter((r) => r.status === 'cancelled').length;
    const zDurs = zRows
      .filter((r) => r.entered_at && r.exited_at)
      .map((r) => (Date.parse(r.exited_at!) - Date.parse(r.entered_at!)) / 60_000)
      .filter((m) => m >= 0);
    return {
      zoneId: z.id,
      zoneLabel: z.label,
      total: z.total,
      available: z.available,
      occupied: z.occupied,
      reserved: z.reserved,
      maintenance: z.maintenance,
      occupancyRate: z.total > 0 ? Math.round((used / z.total) * 100) : 0,
      periodBookings: zRows.length,
      periodCancellations: zCancels,
      avgDurationMinutes:
        zDurs.length > 0 ? Math.round(zDurs.reduce((a, b) => a + b, 0) / zDurs.length) : 0,
    };
  });

  const slotAgg = new Map<
    string,
    {
      slotId: string;
      slotLabel: string;
      zoneId: string;
      zoneLabel: string;
      slotType: SlotType;
      bookingsCount: number;
      completedVisitsCount: number;
      cancelledCount: number;
    }
  >();
  for (const r of rangeReservations) {
    const existing = slotAgg.get(r.slot_id) ?? {
      slotId: r.slot_id,
      slotLabel: r.slot_label,
      zoneId: r.zone_id,
      zoneLabel: r.zone_label,
      slotType: r.slot_type,
      bookingsCount: 0,
      completedVisitsCount: 0,
      cancelledCount: 0,
    };
    existing.bookingsCount++;
    if (r.status === 'completed' || r.status === 'checked_in') {
      existing.completedVisitsCount++;
    }
    if (r.status === 'cancelled') {
      existing.cancelledCount++;
    }
    slotAgg.set(r.slot_id, existing);
  }
  const topBookedSlots = Array.from(slotAgg.values())
    .sort((a, b) => b.bookingsCount - a.bookingsCount || a.slotLabel.localeCompare(b.slotLabel))
    .slice(0, 8)
    .map((s) => ({
      ...s,
      sharePercent:
        totalReservations > 0 ? Math.round((s.bookingsCount / totalReservations) * 1000) / 10 : 0,
    }));

  const dayA = computeComparisonBlock('Day A', compareDayA, compareDayA, allZoneReservations, tzOffsetMinutes);
  const dayB = computeComparisonBlock('Day B', compareDayB, compareDayB, allZoneReservations, tzOffsetMinutes);
  const thisWeek = computeComparisonBlock(
    'Selected 7-Day Window',
    shiftYmd(endDate, -6),
    endDate,
    allZoneReservations,
    tzOffsetMinutes
  );
  const previousWeek = computeComparisonBlock(
    'Prior 7-Day Window',
    shiftYmd(endDate, -13),
    shiftYmd(endDate, -7),
    allZoneReservations,
    tzOffsetMinutes
  );

  return {
    filters: {
      startDate,
      endDate,
      zoneId: zoneIdFilter,
      compareDayA,
      compareDayB,
    },
    dataSource: {
      mode: dataMode,
      totalRecordsInRange: rangeReservations.length,
      userCreatedCount,
      sampleRecordCount,
      notice: dataNotice,
    },
    visitMetrics: {
      totalVisits,
      activeGateVisits,
      completedVisits,
      avgDurationMinutes,
    },
    summaryRates: {
      totalReservations,
      cancelledCount,
      expiredCount,
      completedCount,
      activeCount,
      cancellationRate,
      completionRate,
      overallOccupancyRate,
      peakHourLabel,
      peakHourCount,
    },
    hourlyDemand,
    dailyOccupancy,
    weeklyTrends,
    monthlyTrends,
    statusBreakdown,
    slotTypeBreakdown,
    zoneUtilization,
    topBookedSlots,
    comparisons: {
      dayA,
      dayB,
      thisWeek,
      previousWeek,
    },
  };
}
