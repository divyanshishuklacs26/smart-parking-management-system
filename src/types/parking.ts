export type UserRole = 'driver' | 'attendant' | 'admin';

export type SlotType = 'standard' | 'ev' | 'accessible' | 'compact';
export type ManualSlotStatus = 'auto' | 'occupied_manual' | 'maintenance';
export type DerivedSlotStatus = 'available' | 'reserved' | 'occupied' | 'maintenance';

export type ReservationStatus =
  | 'reserved'
  | 'checked_in'
  | 'completed'
  | 'cancelled'
  | 'expired';

export interface UserProfile {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  vehicleNumber: string;
  vehicleType: string;
  studentId?: string;
  phone?: string;
}

export interface Zone {
  id: string;
  label: string;
  description: string;
  distanceLabel: string;
  totalSlots?: number;
}

export interface SlotOverview {
  id: string;
  zoneId: string;
  zoneLabel: string;
  label: string;
  type: SlotType;
  isActive: boolean;
  manualStatus: ManualSlotStatus;
  currentStatus: DerivedSlotStatus;
  activeReservation: {
    id: string;
    driverName: string;
    vehicleNumber: string;
    vehicleType: string;
    startAt: string;
    endAt: string;
    status: ReservationStatus;
  } | null;
  upcomingCount: number;
}

export interface ReservationRecord {
  id: string;
  slotId: string;
  slotLabel: string;
  slotType: SlotType;
  zoneId: string;
  zoneLabel: string;
  userId: string;
  driverName: string;
  vehicleNumber: string;
  vehicleType: string;
  startAt: string;
  endAt: string;
  status: ReservationStatus;
  notes: string;
  qrToken: string;
  createdAt: string;
  cancelledAt?: string | null;
  visit: {
    enteredAt: string;
    exitedAt: string | null;
    checkedInBy: string | null;
    checkedOutBy: string | null;
  } | null;
}

export interface QrVerificationResponse {
  verified: boolean;
  method: 'qr_token' | 'manual_id';
  reservation: ReservationRecord;
  canCheckIn: boolean;
  canCheckOut: boolean;
  statusMessage: string;
}

export interface ActivityLog {
  id: number;
  action: string;
  entityType: string;
  entityId: string;
  actorName: string;
  actorRole: string;
  summary: string;
  createdAt: string;
}

export interface RecentBookingSummary {
  id: string;
  slotLabel: string;
  zoneLabel: string;
  vehicleType: string;
  vehicleLabel: string;
  startAt: string;
  endAt: string;
  status: ReservationStatus;
}

export interface OverviewResponse {
  summary: {
    total: number;
    available: number;
    occupied: number;
    reserved: number;
    maintenance: number;
  };
  zones: Array<
    Zone & {
      total: number;
      available: number;
      occupied: number;
      reserved: number;
      maintenance: number;
    }
  >;
  slots: SlotOverview[];
  recentActivity: ActivityLog[];
  recentBookings: RecentBookingSummary[];
  trackingNotice: string;
}

export interface SlotAvailabilityItem {
  id: string;
  zoneId: string;
  zoneLabel: string;
  label: string;
  type: SlotType;
  isActive?: boolean;
  manualStatus: ManualSlotStatus;
  availableForWindow: boolean;
  conflictReason: string | null;
}

export interface AiRecommendationResponse {
  bestSlotId: string | null;
  bestSlotLabel: string | null;
  bestSlotZoneLabel: string | null;
  bestSlotReason: string;
  nearbySlots: Array<{
    slotId: string;
    slotLabel: string;
    zoneLabel: string;
    slotType: SlotType;
    reason: string;
  }>;
  availabilitySummary: string;
  sourceNotice: string;
}

export interface AnalyticsComparisonMetrics {
  label: string;
  rangeLabel: string;
  totalBookings: number;
  checkedInOrCompleted: number;
  cancelledCount: number;
  cancellationRate: number;
  avgDurationMinutes: number;
  peakHourLabel: string | null;
}

export interface AnalyticsResponse {
  filters: {
    startDate: string;
    endDate: string;
    zoneId: string;
    compareDayA: string;
    compareDayB: string;
  };
  dataSource: {
    mode: 'live' | 'sample_only' | 'empty';
    totalRecordsInRange: number;
    userCreatedCount: number;
    sampleRecordCount: number;
    notice: string;
  };
  visitMetrics: {
    totalVisits: number;
    activeGateVisits: number;
    completedVisits: number;
    avgDurationMinutes: number;
  };
  summaryRates: {
    totalReservations: number;
    cancelledCount: number;
    expiredCount: number;
    completedCount: number;
    activeCount: number;
    cancellationRate: number;
    completionRate: number;
    overallOccupancyRate: number;
    peakHourLabel: string | null;
    peakHourCount: number;
  };
  hourlyDemand: Array<{
    hourLabel: string;
    hour: number;
    bookedCount: number;
    checkedInCount: number;
  }>;
  dailyOccupancy: Array<{
    date: string;
    label: string;
    totalBookings: number;
    occupiedOrCompleted: number;
    reserved: number;
    cancelled: number;
    occupancyRate: number;
  }>;
  weeklyTrends: Array<{
    periodKey: string;
    label: string;
    totalBookings: number;
    completedOrActive: number;
    cancelled: number;
    cancellationRate: number;
    avgDurationMinutes: number;
  }>;
  monthlyTrends: Array<{
    periodKey: string;
    label: string;
    totalBookings: number;
    completedOrActive: number;
    cancelled: number;
    cancellationRate: number;
    avgDurationMinutes: number;
  }>;
  statusBreakdown: Array<{
    status: ReservationStatus;
    count: number;
  }>;
  slotTypeBreakdown: Array<{
    type: SlotType;
    totalSlots: number;
    reservationsCount: number;
  }>;
  zoneUtilization: Array<{
    zoneId: string;
    zoneLabel: string;
    total: number;
    available: number;
    occupied: number;
    reserved: number;
    maintenance: number;
    occupancyRate: number;
    periodBookings: number;
    periodCancellations: number;
    avgDurationMinutes: number;
  }>;
  topBookedSlots: Array<{
    slotId: string;
    slotLabel: string;
    zoneId: string;
    zoneLabel: string;
    slotType: SlotType;
    bookingsCount: number;
    completedVisitsCount: number;
    cancelledCount: number;
    sharePercent: number;
  }>;
  comparisons: {
    dayA: AnalyticsComparisonMetrics;
    dayB: AnalyticsComparisonMetrics;
    thisWeek: AnalyticsComparisonMetrics;
    previousWeek: AnalyticsComparisonMetrics;
  };
}

export interface NotificationItem {
  id: string;
  category: 'reminder' | 'activity';
  title: string;
  message: string;
  createdAt: string;
  unread: boolean;
  entityId: string;
}

export interface AssistantRecommendedSlot {
  slotId: string;
  slotLabel: string;
  zoneId: string;
  zoneLabel: string;
  slotType: SlotType;
  entranceDistanceLabel: string;
  startAt: string;
  endAt: string;
  vehicleTypeMatch: string;
  reason: string;
  availableForWindow: boolean;
}

export interface AssistantChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  recommendations?: AssistantRecommendedSlot[];
  toolsUsed?: string[];
  sourceNotice?: string;
  timestamp: string;
}

export interface AssistantChatResponse {
  reply: string;
  recommendations: AssistantRecommendedSlot[];
  toolsUsed: string[];
  sourceNotice: string;
}


