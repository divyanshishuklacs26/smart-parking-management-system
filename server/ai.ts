import {
  FunctionDeclaration,
  GoogleGenAI,
  Type,
  type Content,
  type Part,
} from '@google/genai';
import {
  getAllZones,
  getAnalyticsData,
  getEntranceProximityMap,
  getParkingOverview,
  getReservationsForUser,
  getWindowAvailability,
} from './db.ts';
import { isSupabaseConfigured } from './supabase.ts';
import {
  sbGetAnalyticsData,
  sbGetEntranceProximityMap,
  sbGetParkingOverview,
  sbGetReservationsForUser,
  sbGetWindowAvailability,
  sbGetZones,
} from './supabase-backend.ts';
import type {
  AiRecommendationResponse,
  AssistantChatResponse,
  AssistantRecommendedSlot,
  SlotAvailabilityItem,
  SlotType,
  Zone,
} from '../src/types/parking.ts';

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export async function generateParkingRecommendation(params: {
  requestedZoneId: string;
  vehicleType: string;
  startAt: string;
  endAt: string;
  zones: Zone[];
  allWindowAvailability: SlotAvailabilityItem[];
}): Promise<AiRecommendationResponse> {
  const { requestedZoneId, vehicleType, startAt, endAt, zones, allWindowAvailability } = params;

  const availableSlots = allWindowAvailability.filter((s) => s.availableForWindow);
  const requestedZone = zones.find((z) => z.id === requestedZoneId);
  const requestedZoneLabel = requestedZone?.label ?? 'Any Campus Zone';

  const zoneCounts = zones.map((z) => {
    const zAll = allWindowAvailability.filter((s) => s.zoneId === z.id);
    const zFree = zAll.filter((s) => s.availableForWindow);
    return {
      zoneId: z.id,
      zoneLabel: z.label,
      distanceLabel: z.distanceLabel,
      totalSlots: zAll.length,
      availableSlotsCount: zFree.length,
      availableSlotList: zFree.map((s) => ({
        slotId: s.id,
        label: s.label,
        type: s.type,
      })),
    };
  });

  if (availableSlots.length === 0) {
    return {
      bestSlotId: null,
      bestSlotLabel: null,
      bestSlotZoneLabel: null,
      bestSlotReason: 'No slots are free during this exact time window across all campus zones.',
      nearbySlots: [],
      availabilitySummary:
        'All campus slots are reserved, occupied, or under maintenance during the selected time window. Try shifting your start or end time.',
      sourceNotice:
        'Software-generated recommendation based on current reservation records (not physical sensor detection).',
    };
  }

  const ai = getGeminiClient();

  const prompt = `
You are a campus parking assistant for a university Smart Parking Management System.
Analyze the verified reservation availability snapshot below and recommend the best parking slot for the driver.
STRICT RULES:
1. Only recommend slotIds that appear in the "availableSlotList" arrays below. Never invent or guess a slotId.
2. Match vehicleType ("${vehicleType}") appropriately: prefer 'ev' slots for EVs, 'compact' or 'standard' for Compact vehicles, 'standard' or 'ev' for Sedan/SUV, and mention if an accessible slot is available only when appropriate or as fallback.
3. Prioritize the driver's requested zone ("${requestedZoneLabel}", id "${requestedZoneId}") if slots are available there; otherwise explain clearly and recommend the nearest available zone.
4. Keep explanations clear, concise, and factual. Never claim to use cameras or physical sensors—explicitly base advice on reservation records.

Requested window: ${startAt} to ${endAt}
Vehicle type: ${vehicleType}
Availability snapshot by zone:
${JSON.stringify(zoneCounts, null, 2)}
`;

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: prompt,
    config: {
      systemInstruction:
        'You recommend campus parking slots strictly from the provided verified reservation database snapshot.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          bestSlotId: {
            type: Type.STRING,
            description: 'The exact slotId from availableSlotList that best matches the request.',
          },
          bestSlotReason: {
            type: Type.STRING,
            description: '1-2 concise sentences explaining why this slot is recommended.',
          },
          nearbySlotIds: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'Up to 3 alternative available slotIds in the same or nearby zones.',
          },
          nearbyReasons: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'Matching 1-sentence reason for each nearbySlotId.',
          },
          availabilitySummary: {
            type: Type.STRING,
            description: 'A 2-sentence overview of campus parking availability for this window.',
          },
        },
        required: [
          'bestSlotId',
          'bestSlotReason',
          'nearbySlotIds',
          'nearbyReasons',
          'availabilitySummary',
        ],
      },
    },
  });

  const rawText = (response.text ?? '{}').trim();
  const parsed = JSON.parse(rawText) as {
    bestSlotId?: string;
    bestSlotReason?: string;
    nearbySlotIds?: string[];
    nearbyReasons?: string[];
    availabilitySummary?: string;
  };

  const availableMap = new Map(availableSlots.map((s) => [s.id, s]));
  const inZoneAvailable = availableSlots.filter((s) => s.zoneId === requestedZoneId);
  const fallbackBest = inZoneAvailable[0] ?? availableSlots[0];

  const validBest =
    parsed.bestSlotId && availableMap.has(parsed.bestSlotId)
      ? availableMap.get(parsed.bestSlotId)!
      : fallbackBest;

  const nearbySlots: AiRecommendationResponse['nearbySlots'] = [];
  const candidateNearbyIds = Array.isArray(parsed.nearbySlotIds) ? parsed.nearbySlotIds : [];
  candidateNearbyIds.forEach((id, idx) => {
    const slot = availableMap.get(id);
    if (slot && slot.id !== validBest.id && nearbySlots.length < 3) {
      nearbySlots.push({
        slotId: slot.id,
        slotLabel: slot.label,
        zoneLabel: slot.zoneLabel,
        slotType: slot.type,
        reason:
          parsed.nearbyReasons?.[idx] ||
          `Available ${slot.type} slot in ${slot.zoneLabel}.`,
      });
    }
  });

  if (nearbySlots.length === 0) {
    for (const s of availableSlots) {
      if (s.id !== validBest.id && nearbySlots.length < 3) {
        nearbySlots.push({
          slotId: s.id,
          slotLabel: s.label,
          zoneLabel: s.zoneLabel,
          slotType: s.type,
          reason: `Available ${s.type} bay in ${s.zoneLabel}.`,
        });
      }
    }
  }

  return {
    bestSlotId: validBest.id,
    bestSlotLabel: validBest.label,
    bestSlotZoneLabel: validBest.zoneLabel,
    bestSlotReason:
      parsed.bestSlotReason ||
      `Slot ${validBest.label} in ${validBest.zoneLabel} is available for your ${vehicleType} during this time window.`,
    nearbySlots,
    availabilitySummary:
      parsed.availabilitySummary ||
      `${availableSlots.length} of ${allWindowAvailability.length} campus parking slots are open for your selected window.`,
    sourceNotice:
      'Software-generated recommendation based on current reservation records (not physical sensor detection).',
  };
}

// ---------------------------------------------------------------------------
// Conversational AI Parking Assistant (Gemini Function Calling -> SQLite)
// ---------------------------------------------------------------------------

function normalizeQueryWindow(
  startAtRaw?: string,
  endAtRaw?: string
): { startAt: string; endAt: string; adjustedToNextDay: boolean } {
  const nowMs = Date.now();
  let startMs = startAtRaw ? Date.parse(startAtRaw) : Number.NaN;
  let endMs = endAtRaw ? Date.parse(endAtRaw) : Number.NaN;

  if (Number.isNaN(startMs)) {
    // Round up to next 15 minutes
    const rounded = new Date(nowMs + 10 * 60_000);
    rounded.setMinutes(Math.ceil(rounded.getMinutes() / 15) * 15, 0, 0);
    startMs = rounded.getTime();
  }

  let durationMs =
    !Number.isNaN(endMs) && endMs > startMs ? endMs - startMs : 2 * 60 * 60_000;
  durationMs = Math.min(Math.max(durationMs, 30 * 60_000), 12 * 60 * 60_000);

  let adjustedToNextDay = false;
  // If user asked for a specific time of day (e.g. "2 PM") that already passed today, advance to tomorrow's window
  if (startMs + durationMs <= nowMs + 5 * 60_000) {
    startMs += 24 * 60 * 60_000;
    adjustedToNextDay = true;
  }

  endMs = startMs + durationMs;

  return {
    startAt: new Date(startMs).toISOString(),
    endAt: new Date(endMs).toISOString(),
    adjustedToNextDay,
  };
}

function vehicleSuitabilityScore(
  slotType: SlotType,
  vehicleType: string
): { score: number; matchLabel: string } {
  const vt = vehicleType.trim().toLowerCase();
  if (vt === 'ev') {
    if (slotType === 'ev') return { score: 100, matchLabel: 'Ideal EV Charger Bay' };
    if (slotType === 'standard') return { score: 65, matchLabel: 'Compatible Standard Bay' };
    if (slotType === 'compact') return { score: 45, matchLabel: 'Compact Bay' };
    return { score: 20, matchLabel: 'Accessible Priority Bay' };
  }
  if (vt === 'compact' || vt === 'motorcycle') {
    if (slotType === 'compact') return { score: 95, matchLabel: 'Best Fit Compact Bay' };
    if (slotType === 'standard') return { score: 80, matchLabel: 'Standard Bay' };
    if (slotType === 'ev') return { score: 50, matchLabel: 'EV Bay' };
    return { score: 20, matchLabel: 'Accessible Priority Bay' };
  }
  if (vt === 'suv') {
    if (slotType === 'standard') return { score: 95, matchLabel: 'Full-Size Standard Bay' };
    if (slotType === 'ev') return { score: 70, matchLabel: 'EV / Standard Width Bay' };
    if (slotType === 'compact') return { score: 25, matchLabel: 'Tight Fit (Compact Bay)' };
    return { score: 20, matchLabel: 'Accessible Priority Bay' };
  }
  // Sedan / default
  if (slotType === 'standard') return { score: 95, matchLabel: 'Standard Sedan Bay' };
  if (slotType === 'compact') return { score: 75, matchLabel: 'Compact Compatible Bay' };
  if (slotType === 'ev') return { score: 65, matchLabel: 'EV Bay' };
  return { score: 20, matchLabel: 'Accessible Priority Bay' };
}

function formatOffsetLocalClock(dateMs: number, tzOffsetMinutes: number): string {
  // JS getTimezoneOffset returns (UTC - local) in minutes
  const shifted = new Date(dateMs - tzOffsetMinutes * 60_000);
  return shifted.toISOString().replace('T', ' ').slice(0, 16);
}

const findAvailableSlotsDecl: FunctionDeclaration = {
  name: 'find_available_slots',
  description:
    'Query the real parking database for available slots in a given time window, considering zone preference, vehicle type, and entrance proximity.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      startAtIso: {
        type: Type.STRING,
        description:
          'ISO 8601 start timestamp with timezone offset (e.g. 2026-12-08T14:00:00-08:00). Omit to default to the next available 2-hour window starting soon.',
      },
      endAtIso: {
        type: Type.STRING,
        description:
          'ISO 8601 end timestamp with timezone offset. Defaults to 2 hours after startAtIso if omitted.',
      },
      zoneId: {
        type: Type.STRING,
        description:
          'Optional zone filter: zone-a, zone-b, or zone-c. Omit to check all zones.',
      },
      vehicleType: {
        type: Type.STRING,
        description: 'Driver vehicle type: Sedan, SUV, EV, Compact, or Motorcycle.',
      },
      preferNearestEntrance: {
        type: Type.BOOLEAN,
        description: 'Set true when the driver asks for slots closest to an entrance.',
      },
    },
  },
};

const getZoneOccupancyDecl: FunctionDeclaration = {
  name: 'get_zone_occupancy',
  description:
    'Get real-time software-tracked occupancy counts and availability rates across all campus parking zones (Zone A, Zone B, Zone C) to identify the least or most occupied zone.',
  parameters: {
    type: Type.OBJECT,
    properties: {},
  },
};

const getEntranceProximitySlotsDecl: FunctionDeclaration = {
  name: 'get_entrance_proximity_slots',
  description:
    'List parking slots ordered by walking distance to a zone entrance along with their live availability for the target time window.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      zoneId: {
        type: Type.STRING,
        description: 'Target zone ID (zone-a, zone-b, or zone-c). Uses selected preference if omitted.',
      },
      startAtIso: {
        type: Type.STRING,
        description: 'Optional ISO start timestamp to verify booking conflicts.',
      },
      endAtIso: {
        type: Type.STRING,
        description: 'Optional ISO end timestamp to verify booking conflicts.',
      },
      vehicleType: {
        type: Type.STRING,
        description: 'Optional vehicle type for fit scoring.',
      },
    },
  },
};

const getBusiestParkingHoursDecl: FunctionDeclaration = {
  name: 'get_busiest_parking_hours',
  description:
    'Retrieve hourly reservation and check-in demand metrics from the database to answer questions about peak or quiet parking hours.',
  parameters: {
    type: Type.OBJECT,
    properties: {},
  },
};

const getMyReservationsDecl: FunctionDeclaration = {
  name: 'get_my_reservations',
  description:
    'Retrieve and summarize the currently signed-in user personal parking reservations from the database.',
  parameters: {
    type: Type.OBJECT,
    properties: {},
  },
};

const ASSISTANT_TOOLS = [
  {
    functionDeclarations: [
      findAvailableSlotsDecl,
      getZoneOccupancyDecl,
      getEntranceProximitySlotsDecl,
      getBusiestParkingHoursDecl,
      getMyReservationsDecl,
    ],
  },
];

export async function runParkingAssistantChat(params: {
  messages: Array<{ role: 'user' | 'assistant'; text: string }>;
  authUser: {
    id: string;
    name: string;
    role: string;
    vehicleType: string;
    vehicleNumber: string;
  } | null;
  preferences: {
    zoneId?: string;
    vehicleType?: string;
    tzOffsetMinutes?: number;
  };
}): Promise<AssistantChatResponse> {
  const { messages, authUser, preferences } = params;
  const ai = getGeminiClient();

  const useSupabase = isSupabaseConfigured();
  const dbEngineLabel = useSupabase ? 'Supabase PostgreSQL' : 'SQLite';
  const sourceNotice = `Grounded in live ${dbEngineLabel} reservation records (software-tracked, no physical sensors). Bookings are confirmed only after backend validation.`;

  const zones = useSupabase ? await sbGetZones() : getAllZones();
  const proximityMap = useSupabase
    ? await sbGetEntranceProximityMap()
    : getEntranceProximityMap();
  const tzOffset =
    typeof preferences.tzOffsetMinutes === 'number' &&
    Number.isFinite(preferences.tzOffsetMinutes)
      ? preferences.tzOffsetMinutes
      : 0;

  const preferredZone = zones.find((z) => z.id === preferences.zoneId) ?? null;
  const effectiveVehicleType =
    preferences.vehicleType?.trim() || authUser?.vehicleType || 'Sedan';

  const nowMs = Date.now();
  const localNowStr = formatOffsetLocalClock(nowMs, tzOffset);
  const sign = tzOffset <= 0 ? '+' : '-';
  const absMins = Math.abs(tzOffset);
  const tzString = `${sign}${String(Math.floor(absMins / 60)).padStart(2, '0')}:${String(
    absMins % 60
  ).padStart(2, '0')}`;

  const systemInstruction = `
You are CampusPark AI Assistant, a helpful, factual campus parking advisor backed by real ${dbEngineLabel} database functions.
Current user local time: ${localNowStr} (UTC${tzString}).
Preferred zone filter selected by user: ${preferredZone ? `${preferredZone.id} (${preferredZone.label})` : 'Any zone (no restriction)'}.
User vehicle type: ${effectiveVehicleType}.
Signed-in account: ${authUser ? `${authUser.name} (${authUser.role}, vehicle ${authUser.vehicleNumber || 'not set'})` : 'Not signed in (anonymous guest)'}.

CRITICAL RULES — NEVER VIOLATE:
1. Always call the database tool functions before answering questions about availability, zones, entrance proximity, busy hours, or user reservations.
2. NEVER invent slot IDs, availability, reservation IDs, or occupancy numbers. Only cite slots and metrics explicitly returned by tool responses.
3. NEVER claim a reservation is confirmed or booked inside chat—explain that users must click the "Reserve" button on a verified recommendation card so the backend reservation transaction validates and confirms it.
4. NEVER claim to read physical IoT sensors, cameras, or hardware detectors. Always be clear that data comes from verified software reservation and gate check-in records.
5. When the user asks for an available slot at a time (e.g. "2 PM"), convert it cleanly using their timezone UTC${tzString} (and if that time today has already passed, note clearly that you checked the next upcoming occurrence).
6. When recommending slots, consider slot availability, requested time window, vehicle type (${effectiveVehicleType}), and zone preference (${preferredZone ? preferredZone.label : 'all zones'}). Keep responses concise, structured, and easy to scan.
`;

  const conversationHistory: Content[] = messages.slice(-10).map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.text }],
  }));

  const toolsUsed = new Set<string>();
  const candidatePool = new Map<string, AssistantRecommendedSlot>();

  const registerCandidate = (
    slot: SlotAvailabilityItem,
    startAt: string,
    endAt: string,
    vehicleType: string,
    reason: string
  ) => {
    if (!slot.availableForWindow) return;
    const prox = proximityMap.get(slot.id);
    const fit = vehicleSuitabilityScore(slot.type, vehicleType);
    candidatePool.set(slot.id, {
      slotId: slot.id,
      slotLabel: slot.label,
      zoneId: slot.zoneId,
      zoneLabel: slot.zoneLabel,
      slotType: slot.type,
      entranceDistanceLabel: prox?.entranceDistanceLabel ?? 'Standard walkway access',
      startAt,
      endAt,
      vehicleTypeMatch: fit.matchLabel,
      reason,
      availableForWindow: true,
    });
  };

  const executeTool = async (
    name: string,
    rawArgs: Record<string, unknown> | undefined
  ): Promise<Record<string, unknown>> => {
    toolsUsed.add(name);
    const args = rawArgs ?? {};

    if (name === 'find_available_slots') {
      const requestedZone =
        typeof args.zoneId === 'string' && args.zoneId.trim()
          ? args.zoneId.trim()
          : preferences.zoneId && preferences.zoneId !== 'all'
          ? preferences.zoneId
          : undefined;
      const vt =
        typeof args.vehicleType === 'string' && args.vehicleType.trim()
          ? args.vehicleType.trim()
          : effectiveVehicleType;
      const preferNearest = Boolean(args.preferNearestEntrance);

      const win = normalizeQueryWindow(
        typeof args.startAtIso === 'string' ? args.startAtIso : undefined,
        typeof args.endAtIso === 'string' ? args.endAtIso : undefined
      );

      // Query all zones so if preferred zone is full we can offer nearest cross-zone fallback
      const allSlots = useSupabase
        ? await sbGetWindowAvailability(win.startAt, win.endAt)
        : getWindowAvailability(win.startAt, win.endAt);
      const openSlots = allSlots.filter((s) => s.availableForWindow);

      const ranked = openSlots
        .map((s) => {
          const prox = proximityMap.get(s.id);
          const fit = vehicleSuitabilityScore(s.type, vt);
          const zoneMatchBonus = requestedZone && s.zoneId === requestedZone ? 200 : 0;
          const proximityBonus = prox
            ? Math.max(0, 20 - prox.entranceRank) * (preferNearest ? 8 : 2)
            : 0;
          return {
            slot: s,
            prox,
            fit,
            rankScore: zoneMatchBonus + fit.score + proximityBonus,
          };
        })
        .sort((a, b) => b.rankScore - a.rankScore);

      const topMatches = ranked.slice(0, 6);
      for (const item of topMatches) {
        const reason = `${item.fit.matchLabel} · ${
          item.prox?.entranceDistanceLabel ?? 'Zone access'
        }${
          requestedZone && item.slot.zoneId === requestedZone
            ? ' in your preferred zone'
            : ''
        }`;
        registerCandidate(item.slot, win.startAt, win.endAt, vt, reason);
      }

      const requestedZoneOpenCount = requestedZone
        ? openSlots.filter((s) => s.zoneId === requestedZone).length
        : openSlots.length;

      return {
        windowStartIso: win.startAt,
        windowEndIso: win.endAt,
        windowStartLocal: formatOffsetLocalClock(Date.parse(win.startAt), tzOffset),
        windowEndLocal: formatOffsetLocalClock(Date.parse(win.endAt), tzOffset),
        adjustedToNextDay: win.adjustedToNextDay,
        requestedZoneId: requestedZone ?? 'all',
        vehicleTypeConsidered: vt,
        totalOpenAcrossCampus: openSlots.length,
        requestedZoneOpenCount,
        recommendedSlots: topMatches.map((m) => ({
          slotId: m.slot.id,
          slotLabel: m.slot.label,
          zoneId: m.slot.zoneId,
          zoneLabel: m.slot.zoneLabel,
          slotType: m.slot.type,
          vehicleMatch: m.fit.matchLabel,
          entranceDistance: m.prox?.entranceDistanceLabel ?? 'Standard access',
          distanceMeters: m.prox?.distanceMeters ?? 50,
          availableForWindow: true,
        })),
        dataSource: `${dbEngineLabel} reservations + slots tables (software-tracked, no physical sensors)`,
      };
    }

    if (name === 'get_zone_occupancy') {
      const overview = useSupabase ? await sbGetParkingOverview(false) : getParkingOverview(false);
      const rankedZones = overview.zones
        .map((z) => {
          const used = z.occupied + z.reserved;
          const occupancyPercent = z.total > 0 ? Math.round((used / z.total) * 100) : 0;
          return {
            zoneId: z.id,
            zoneLabel: z.label,
            distanceLabel: z.distanceLabel,
            totalSlots: z.total,
            availableNow: z.available,
            occupiedNow: z.occupied,
            reservedUpcoming: z.reserved,
            maintenance: z.maintenance,
            occupancyPercent,
          };
        })
        .sort((a, b) => a.occupancyPercent - b.occupancyPercent || b.availableNow - a.availableNow);

      return {
        campusSummary: overview.summary,
        zonesLeastToMostOccupied: rankedZones,
        leastOccupiedZone: rankedZones[0] ?? null,
        trackingNotice: overview.trackingNotice,
      };
    }

    if (name === 'get_entrance_proximity_slots') {
      const targetZone =
        typeof args.zoneId === 'string' && args.zoneId.trim()
          ? args.zoneId.trim()
          : preferences.zoneId && preferences.zoneId !== 'all'
          ? preferences.zoneId
          : undefined;
      const vt =
        typeof args.vehicleType === 'string' && args.vehicleType.trim()
          ? args.vehicleType.trim()
          : effectiveVehicleType;
      const win = normalizeQueryWindow(
        typeof args.startAtIso === 'string' ? args.startAtIso : undefined,
        typeof args.endAtIso === 'string' ? args.endAtIso : undefined
      );

      const slots = useSupabase
        ? await sbGetWindowAvailability(win.startAt, win.endAt, targetZone)
        : getWindowAvailability(win.startAt, win.endAt, targetZone);
      const ordered = slots
        .map((s) => {
          const prox = proximityMap.get(s.id);
          const fit = vehicleSuitabilityScore(s.type, vt);
          return {
            slot: s,
            prox,
            fit,
          };
        })
        .sort(
          (a, b) =>
            (a.prox?.distanceMeters ?? 999) - (b.prox?.distanceMeters ?? 999)
        );

      const availableNearest = ordered.filter((o) => o.slot.availableForWindow).slice(0, 4);
      for (const item of availableNearest) {
        registerCandidate(
          item.slot,
          win.startAt,
          win.endAt,
          vt,
          `Closest available bay (${item.prox?.entranceDistanceLabel ?? 'Near entrance'}) · ${item.fit.matchLabel}`
        );
      }

      return {
        zoneFilter: targetZone ?? 'all zones',
        windowStartLocal: formatOffsetLocalClock(Date.parse(win.startAt), tzOffset),
        windowEndLocal: formatOffsetLocalClock(Date.parse(win.endAt), tzOffset),
        slotsClosestToEntrance: ordered.slice(0, 8).map((o) => ({
          slotId: o.slot.id,
          slotLabel: o.slot.label,
          zoneId: o.slot.zoneId,
          zoneLabel: o.slot.zoneLabel,
          slotType: o.slot.type,
          entranceRank: o.prox?.entranceRank ?? 99,
          distanceMeters: o.prox?.distanceMeters ?? 99,
          entranceDistanceLabel: o.prox?.entranceDistanceLabel ?? 'Zone walkway',
          availableForWindow: o.slot.availableForWindow,
          conflictReason: o.slot.conflictReason,
          vehicleMatch: o.fit.matchLabel,
        })),
      };
    }

    if (name === 'get_busiest_parking_hours') {
      const analytics = useSupabase ? await sbGetAnalyticsData() : getAnalyticsData();
      const rankedHours = analytics.hourlyDemand
        .map((h) => ({
          hourLabel: h.hourLabel,
          totalActiveBookings: h.bookedCount + h.checkedInCount,
          scheduledBookings: h.bookedCount,
          checkedInVisits: h.checkedInCount,
        }))
        .sort((a, b) => b.totalActiveBookings - a.totalActiveBookings);

      return {
        peakHours: rankedHours.slice(0, 4),
        quietestHours: rankedHours.slice(-4).reverse(),
        allHours: rankedHours,
        visitMetrics: analytics.visitMetrics,
        zoneUtilization: analytics.zoneUtilization,
      };
    }

    if (name === 'get_my_reservations') {
      if (!authUser) {
        return {
          authenticated: false,
          message:
            'The visitor is not signed in. Invite them to click Sign In or Demo Driver to load their personal reservation summary.',
        };
      }
      const list = useSupabase
        ? await sbGetReservationsForUser(authUser.id)
        : getReservationsForUser(authUser.id);
      const counts = {
        total: list.length,
        reserved: list.filter((r) => r.status === 'reserved').length,
        checked_in: list.filter((r) => r.status === 'checked_in').length,
        completed: list.filter((r) => r.status === 'completed').length,
        cancelled: list.filter((r) => r.status === 'cancelled').length,
        expired: list.filter((r) => r.status === 'expired').length,
      };
      return {
        authenticated: true,
        driverName: authUser.name,
        counts,
        reservations: list.slice(0, 12).map((r) => ({
          id: r.id,
          slotLabel: r.slotLabel,
          zoneLabel: r.zoneLabel,
          slotType: r.slotType,
          vehicleNumber: r.vehicleNumber,
          vehicleType: r.vehicleType,
          status: r.status,
          startLocal: formatOffsetLocalClock(Date.parse(r.startAt), tzOffset),
          endLocal: formatOffsetLocalClock(Date.parse(r.endAt), tzOffset),
          notes: r.notes,
          checkedInAt: r.visit?.enteredAt
            ? formatOffsetLocalClock(Date.parse(r.visit.enteredAt), tzOffset)
            : null,
          checkedOutAt: r.visit?.exitedAt
            ? formatOffsetLocalClock(Date.parse(r.visit.exitedAt), tzOffset)
            : null,
        })),
      };
    }

    return { error: `Unknown tool: ${name}` };
  };

  let workingContents: Content[] = [...conversationHistory];
  let finalReply = '';

  for (let step = 0; step < 4; step++) {
    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: workingContents,
      config: {
        systemInstruction,
        tools: ASSISTANT_TOOLS,
      },
    });

    const modelContent = response.candidates?.[0]?.content;
    const functionCalls = response.functionCalls;

    if (functionCalls && functionCalls.length > 0 && modelContent) {
      workingContents.push(modelContent);
      const responseParts: Part[] = await Promise.all(
        functionCalls.map(async (fc) => {
          const result = await executeTool(
            fc.name ?? 'unknown',
            fc.args as Record<string, unknown> | undefined
          );
          return {
            functionResponse: {
              id: fc.id,
              name: fc.name ?? 'unknown',
              response: { result },
            },
          };
        })
      );
      workingContents.push({
        role: 'user',
        parts: responseParts,
      });
      continue;
    }

    finalReply = (response.text ?? '').trim();
    break;
  }

  if (!finalReply) {
    finalReply =
      'I checked the campus parking database, but could not generate a complete response. Please try rephrasing your question.';
  }

  // Re-verify any candidate recommendation cards right before returning so stale/unavailable slots never appear
  const verifiedRecommendations: AssistantRecommendedSlot[] = [];
  if (candidatePool.size > 0) {
    const candidates = Array.from(candidatePool.values());
    // Prioritize candidates explicitly mentioned in the AI reply text
    const mentionedFirst = [
      ...candidates.filter((c) => finalReply.includes(c.slotLabel)),
      ...candidates.filter((c) => !finalReply.includes(c.slotLabel)),
    ];

    const windowCache = new Map<string, Map<string, SlotAvailabilityItem>>();
    for (const card of mentionedFirst) {
      if (verifiedRecommendations.length >= 3) break;
      const winKey = `${card.startAt}|${card.endAt}`;
      let availMap = windowCache.get(winKey);
      if (!availMap) {
        const fresh = useSupabase
          ? await sbGetWindowAvailability(card.startAt, card.endAt)
          : getWindowAvailability(card.startAt, card.endAt);
        availMap = new Map(fresh.map((s) => [s.id, s]));
        windowCache.set(winKey, availMap);
      }
      const liveSlot = availMap.get(card.slotId);
      if (liveSlot && liveSlot.availableForWindow) {
        verifiedRecommendations.push({
          ...card,
          availableForWindow: true,
        });
      }
    }
  }

  return {
    reply: finalReply,
    recommendations: verifiedRecommendations,
    toolsUsed: Array.from(toolsUsed),
    sourceNotice,
  };
}
