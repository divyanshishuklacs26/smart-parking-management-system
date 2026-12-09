import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  Calendar,
  Car,
  CheckCircle2,
  Database,
  Info,
  MapPin,
  RotateCcw,
  Send,
  Sparkles,
  User,
  X,
  AlertCircle,
  ArrowUpRight,
} from 'lucide-react';
import { apiFetch, formatDateTime, formatTimeOnly } from '../lib/api';
import { formatSlotType } from './StatusLabel';
import { QrPassCard } from './QrPassCard';
import type {
  AssistantChatMessage,
  AssistantChatResponse,
  AssistantRecommendedSlot,
  OverviewResponse,
  ReservationRecord,
  UserProfile,
} from '../types/parking';
import type { AppPage } from './LandingPage';

interface ParkingAssistantPageProps {
  user: UserProfile | null;
  token: string | null;
  overview: OverviewResponse | null;
  onOpenAuth: (mode?: 'driver-login' | 'driver-register' | 'attendant') => void;
  onAuthenticated: (token: string, user: UserProfile) => void;
  onReservationCreated: () => void;
  onNavigate: (page: AppPage, zoneId?: string, slotId?: string) => void;
  onNotify: (type: 'success' | 'error', message: string) => void;
}

const SUGGESTED_QUESTIONS = [
  'Find an available parking slot for 2 PM.',
  'Which parking zone is least occupied?',
  'Which slots are closest to the selected zone entrance?',
  'What are the busiest parking hours?',
  'Summarise my reservations.',
];

const TOOL_LABELS: Record<string, string> = {
  find_available_slots: 'Slot Availability Check',
  get_zone_occupancy: 'Zone Occupancy Lookup',
  get_entrance_proximity_slots: 'Entrance Distance Lookup',
  get_busiest_parking_hours: 'Hourly Demand Analytics',
  get_my_reservations: 'User Reservations Query',
};

function renderFormattedText(text: string) {
  const lines = text.split('\n');
  return lines.map((line, lineIdx) => {
    const segments = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
    return (
      <Fragment key={lineIdx}>
        {segments.map((seg, segIdx) => {
          if (seg.startsWith('**') && seg.endsWith('**') && seg.length > 4) {
            return (
              <strong key={segIdx} className="font-semibold text-slate-950">
                {seg.slice(2, -2)}
              </strong>
            );
          }
          if (seg.startsWith('`') && seg.endsWith('`') && seg.length > 2) {
            return (
              <code
                key={segIdx}
                className="font-mono text-[13px] text-slate-900 bg-slate-100 px-1 py-0.5 rounded"
              >
                {seg.slice(1, -1)}
              </code>
            );
          }
          return <Fragment key={segIdx}>{seg}</Fragment>;
        })}
        {lineIdx < lines.length - 1 && <br />}
      </Fragment>
    );
  });
}

function makeWelcomeMessage(): AssistantChatMessage {
  return {
    id: 'welcome-msg',
    role: 'assistant',
    text:
      'Ask me about available campus parking slots, least occupied zones, bays closest to an entrance, peak hours, or your current reservations. Every answer queries the live reservation database—never physical sensor claims.',
    timestamp: new Date().toISOString(),
  };
}

export function ParkingAssistantPage({
  user,
  token,
  overview,
  onOpenAuth,
  onAuthenticated,
  onReservationCreated,
  onNavigate,
  onNotify,
}: ParkingAssistantPageProps) {
  const zones = overview?.zones ?? [];

  const [preferredZoneId, setPreferredZoneId] = useState<string>('all');
  const [vehicleType, setVehicleType] = useState<string>(user?.vehicleType || 'Sedan');
  const [messages, setMessages] = useState<AssistantChatMessage[]>([makeWelcomeMessage()]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);

  // Quick-Reserve modal state backed by POST /api/reservations
  const [bookingCandidate, setBookingCandidate] = useState<AssistantRecommendedSlot | null>(null);
  const [driverName, setDriverName] = useState(user?.name || '');
  const [vehicleNumber, setVehicleNumber] = useState(user?.vehicleNumber || '');
  const [bookingVehicleType, setBookingVehicleType] = useState(user?.vehicleType || vehicleType);
  const [bookingNotes, setBookingNotes] = useState('');
  const [bookingBusy, setBookingBusy] = useState(false);
  const [bookingError, setBookingError] = useState<string | null>(null);
  const [confirmedReservation, setConfirmedReservation] = useState<ReservationRecord | null>(null);

  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (user) {
      if (user.vehicleType) {
        setVehicleType(user.vehicleType);
        setBookingVehicleType(user.vehicleType);
      }
      if (!driverName) setDriverName(user.name);
      if (!vehicleNumber && user.vehicleNumber) setVehicleNumber(user.vehicleNumber);
    }
  }, [user]);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, sending]);

  const activeZoneLabel = useMemo(() => {
    if (preferredZoneId === 'all') return 'All Campus Zones';
    return zones.find((z) => z.id === preferredZoneId)?.label ?? preferredZoneId;
  }, [preferredZoneId, zones]);

  async function sendMessage(rawPrompt: string) {
    const prompt = rawPrompt.trim();
    if (!prompt || sending) return;

    setChatError(null);
    const userMsg: AssistantChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      text: prompt,
      timestamp: new Date().toISOString(),
    };

    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    setInput('');
    setSending(true);

    try {
      const apiMessages = nextHistory
        .filter((m) => m.id !== 'welcome-msg')
        .map((m) => ({ role: m.role, text: m.text }));

      const res = await apiFetch<AssistantChatResponse>(
        '/api/ai/chat',
        {
          method: 'POST',
          body: JSON.stringify({
            messages: apiMessages,
            preferences: {
              zoneId: preferredZoneId,
              vehicleType,
              tzOffsetMinutes: new Date().getTimezoneOffset(),
            },
          }),
        },
        token
      );

      const assistantMsg: AssistantChatMessage = {
        id: `a-${Date.now()}`,
        role: 'assistant',
        text: res.reply,
        recommendations: res.recommendations,
        toolsUsed: res.toolsUsed,
        sourceNotice: res.sourceNotice,
        timestamp: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, assistantMsg]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to reach Parking Assistant.';
      setChatError(msg);
    } finally {
      setSending(false);
    }
  }

  function handleFormSubmit(e: React.FormEvent) {
    e.preventDefault();
    sendMessage(input);
  }

  function openReserveModal(slot: AssistantRecommendedSlot) {
    setBookingError(null);
    setConfirmedReservation(null);
    setBookingCandidate(slot);
    setDriverName(user?.name || driverName);
    setVehicleNumber(user?.vehicleNumber || vehicleNumber);
    setBookingVehicleType(vehicleType || user?.vehicleType || 'Sedan');
    setBookingNotes('Booked via Parking Assistant recommendation');
  }

  async function handleDemoDriverInline() {
    try {
      const res = await apiFetch<{ token: string; user: UserProfile }>('/api/auth/demo-driver', {
        method: 'POST',
      });
      onAuthenticated(res.token, res.user);
      setDriverName(res.user.name);
      setVehicleNumber(res.user.vehicleNumber);
      setBookingVehicleType(res.user.vehicleType);
      setVehicleType(res.user.vehicleType);
      onNotify('success', `Signed in as ${res.user.name}.`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to start demo session.');
    }
  }

  async function handleConfirmAssistantBooking(e: React.FormEvent) {
    e.preventDefault();
    if (!bookingCandidate) return;

    if (!token || !user) {
      setBookingError('Please sign in or use Demo Driver before confirming this reservation.');
      return;
    }

    setBookingBusy(true);
    setBookingError(null);
    try {
      const res = await apiFetch<{ reservation: ReservationRecord }>(
        '/api/reservations',
        {
          method: 'POST',
          body: JSON.stringify({
            slotId: bookingCandidate.slotId,
            driverName,
            vehicleNumber,
            vehicleType: bookingVehicleType,
            startAt: bookingCandidate.startAt,
            endAt: bookingCandidate.endAt,
            notes: bookingNotes,
          }),
        },
        token
      );

      setConfirmedReservation(res.reservation);
      // Mark this card locally as reserved so the user sees immediate confirmation state
      setMessages((prev) =>
        prev.map((m) => ({
          ...m,
          recommendations: m.recommendations?.map((rec) =>
            rec.slotId === bookingCandidate.slotId &&
            rec.startAt === bookingCandidate.startAt
              ? { ...rec, availableForWindow: false }
              : rec
          ),
        }))
      );
      onReservationCreated();
      onNotify(
        'success',
        `Reservation ${res.reservation.id} confirmed for slot ${res.reservation.slotLabel}.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not confirm reservation.';
      setBookingError(msg);
      onNotify('error', msg);
    } finally {
      setBookingBusy(false);
    }
  }

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
      {/* Left Rail: Preferences, Suggested Prompts & Grounding Context */}
      <div className="xl:col-span-4 space-y-5">
        <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div>
            <h2 className="text-base font-semibold text-slate-950 font-display">
              Assistant Context
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Zone and vehicle preferences guide slot recommendations.
            </p>
          </div>

          <div className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Preferred Parking Zone
              </label>
              <select
                value={preferredZoneId}
                onChange={(e) => setPreferredZoneId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white focus:border-blue-600 focus:outline-none"
              >
                <option value="all">All Campus Zones (Best Overall)</option>
                {zones.map((z) => (
                  <option key={z.id} value={z.id}>
                    {z.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Vehicle Type
              </label>
              <select
                value={vehicleType}
                onChange={(e) => setVehicleType(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white focus:border-blue-600 focus:outline-none"
              >
                <option value="Sedan">Sedan</option>
                <option value="SUV">SUV</option>
                <option value="EV">EV (Electric Vehicle)</option>
                <option value="Compact">Compact</option>
                <option value="Motorcycle">Motorcycle</option>
              </select>
            </div>
          </div>

          <div className="pt-3 border-t border-slate-100">
            {user ? (
              <div className="flex items-center justify-between gap-2 text-xs">
                <div className="min-w-0">
                  <p className="font-semibold text-slate-900 truncate">{user.name}</p>
                  <p className="text-slate-500 font-mono truncate">
                    {user.vehicleNumber || 'No plate saved'} · {user.role}
                  </p>
                </div>
                <span className="text-emerald-700 font-medium shrink-0">Signed in</span>
              </div>
            ) : (
              <div className="space-y-2.5">
                <p className="text-xs text-slate-600">
                  Sign in to summarize personal reservations or confirm bookings with one click.
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleDemoDriverInline}
                    className="flex-1 rounded-lg bg-blue-700 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-800 transition-colors whitespace-nowrap"
                  >
                    Demo Driver
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenAuth('driver-login')}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap"
                  >
                    Sign In
                  </button>
                </div>
              </div>
            )}
          </div>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-slate-950 font-display">
              Suggested Questions
            </h3>
            <span className="text-[11px] font-mono text-slate-500">1-click ask</span>
          </div>
          <div className="space-y-2">
            {SUGGESTED_QUESTIONS.map((q) => (
              <button
                key={q}
                type="button"
                disabled={sending}
                onClick={() => sendMessage(q)}
                className="w-full text-left rounded-lg border border-slate-200 bg-slate-50/70 hover:bg-blue-50 hover:border-blue-200 px-3.5 py-2.5 text-xs font-medium text-slate-800 hover:text-blue-900 transition-colors flex items-center justify-between gap-2 disabled:opacity-50"
              >
                <span>{q}</span>
                <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              </button>
            ))}
          </div>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-2.5 text-xs text-slate-600">
          <div className="flex items-center gap-2 font-semibold text-slate-900">
            <Database className="w-4 h-4 text-blue-700 shrink-0" />
            <span>Verified Database Grounding</span>
          </div>
          <p className="leading-relaxed">
            Answers read live slot availability, reservation schedules, entrance distances, and
            hourly demand directly from the campus parking database.
          </p>
          <p className="text-[11px] text-slate-500 leading-relaxed pt-1 border-t border-slate-100">
            No physical IoT sensors are used. Bookings are only confirmed after server-side conflict
            validation.
          </p>
          {overview && (
            <div className="pt-2 border-t border-slate-100 flex items-center justify-between font-mono tabular-nums text-[11px] text-slate-700">
              <span>{overview.summary.available} open now</span>
              <span aria-hidden="true">·</span>
              <span>{overview.summary.reserved} reserved</span>
              <span aria-hidden="true">·</span>
              <span>{overview.summary.occupied} occupied</span>
            </div>
          )}
        </section>
      </div>

      {/* Right Column: Modern Chat Interface */}
      <section className="xl:col-span-8 rounded-xl border border-slate-200 bg-white flex flex-col min-h-[620px] max-h-[780px] overflow-hidden">
        {/* Chat Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-slate-950 text-white flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4 text-blue-300" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-slate-950 font-display truncate">
                AI Parking Assistant
              </h2>
              <p className="text-xs text-slate-500 truncate">
                {activeZoneLabel} · {vehicleType}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              setMessages([makeWelcomeMessage()]);
              setChatError(null);
            }}
            disabled={sending || messages.length <= 1}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>New Chat</span>
          </button>
        </div>

        {/* Message Stream */}
        <div className="flex-1 overflow-y-auto px-5 sm:px-6 py-5 space-y-5 bg-slate-50/40">
          {messages.map((msg) => {
            const isUser = msg.role === 'user';
            return (
              <div
                key={msg.id}
                className={`flex items-start gap-3 ${isUser ? 'flex-row-reverse' : 'flex-row'}`}
              >
                <div
                  className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${
                    isUser
                      ? 'bg-blue-700 text-white'
                      : 'bg-slate-900 text-white'
                  }`}
                >
                  {isUser ? <User className="w-4 h-4" /> : <Bot className="w-4 h-4" />}
                </div>

                <div
                  className={`max-w-[88%] sm:max-w-[82%] space-y-3 ${
                    isUser ? 'items-end flex flex-col' : 'flex-1'
                  }`}
                >
                  <div
                    className={`rounded-xl px-4 py-3 text-sm leading-relaxed ${
                      isUser
                        ? 'bg-slate-900 text-white'
                        : 'bg-white border border-slate-200 text-slate-800'
                    }`}
                  >
                    {isUser ? msg.text : renderFormattedText(msg.text)}
                  </div>

                  {/* Tool grounding metadata (quiet unboxed text, zero pill clutter) */}
                  {!isUser && msg.toolsUsed && msg.toolsUsed.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 px-1">
                      <Database className="w-3 h-3 text-blue-700 shrink-0" />
                      <span>
                        Checked{' '}
                        {msg.toolsUsed
                          .map((t) => TOOL_LABELS[t] || t)
                          .join(' · ')}
                      </span>
                    </div>
                  )}

                  {/* Interactive Recommendation Cards */}
                  {!isUser && msg.recommendations && msg.recommendations.length > 0 && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
                      {msg.recommendations.map((rec) => (
                        <div
                          key={`${rec.slotId}-${rec.startAt}`}
                          className="rounded-xl border border-slate-200 bg-white p-4 flex flex-col justify-between gap-3 hover:border-blue-300 transition-colors"
                        >
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono text-base font-bold text-slate-950">
                                Slot {rec.slotLabel}
                              </span>
                              <span
                                className={`text-[11px] font-semibold ${
                                  rec.availableForWindow ? 'text-emerald-700' : 'text-slate-500'
                                }`}
                              >
                                {rec.availableForWindow ? 'Available' : 'Reserved'}
                              </span>
                            </div>

                            <p className="text-xs font-medium text-slate-700">
                              {rec.zoneLabel} · {formatSlotType(rec.slotType)}
                            </p>

                            <div className="text-[11px] text-slate-500 space-y-1 pt-1">
                              <p className="flex items-center gap-1.5">
                                <MapPin className="w-3 h-3 text-slate-400 shrink-0" />
                                <span className="truncate">{rec.entranceDistanceLabel}</span>
                              </p>
                              <p className="flex items-center gap-1.5 font-mono tabular-nums">
                                <Calendar className="w-3 h-3 text-slate-400 shrink-0" />
                                <span>
                                  {formatDateTime(rec.startAt)} – {formatTimeOnly(rec.endAt)}
                                </span>
                              </p>
                              <p className="flex items-center gap-1.5">
                                <Car className="w-3 h-3 text-slate-400 shrink-0" />
                                <span>{rec.vehicleTypeMatch}</span>
                              </p>
                            </div>

                            <p className="text-xs text-slate-600 pt-1 leading-snug">
                              {rec.reason}
                            </p>
                          </div>

                          <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-2">
                            <button
                              type="button"
                              disabled={!rec.availableForWindow}
                              onClick={() => openReserveModal(rec)}
                              className="rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:bg-slate-200 disabled:text-slate-500 transition-colors whitespace-nowrap"
                            >
                              {rec.availableForWindow ? 'Reserve' : 'Reserved'}
                            </button>
                            <button
                              type="button"
                              onClick={() => onNavigate('reserve', rec.zoneId, rec.slotId)}
                              className="text-xs font-medium text-slate-600 hover:text-blue-700 hover:underline whitespace-nowrap"
                            >
                              Open in Form
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {!isUser && msg.sourceNotice && (
                    <p className="flex items-center gap-1.5 text-[11px] text-slate-500 px-1">
                      <Info className="w-3 h-3 text-slate-400 shrink-0" />
                      <span>{msg.sourceNotice}</span>
                    </p>
                  )}
                </div>
              </div>
            );
          })}

          {sending && (
            <div className="flex items-start gap-3">
              <div className="w-8 h-8 rounded-lg bg-slate-900 text-white flex items-center justify-center shrink-0">
                <Bot className="w-4 h-4" />
              </div>
              <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs text-slate-600">
                Checking parking database records...
              </div>
            </div>
          )}

          <div ref={scrollEndRef} />
        </div>

        {/* Error Strip */}
        {chatError && (
          <div className="mx-6 mb-3 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700 flex items-center justify-between gap-2">
            <span className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{chatError}</span>
            </span>
            <button
              type="button"
              onClick={() => setChatError(null)}
              className="text-red-500 hover:text-red-800"
              aria-label="Dismiss error"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Composer */}
        <form
          onSubmit={handleFormSubmit}
          className="px-5 py-4 border-t border-slate-200 bg-white flex items-center gap-3 shrink-0"
        >
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask about available slots at 2 PM, least occupied zone, entrance distance, busy hours, or your bookings..."
            disabled={sending}
            className="flex-1 rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-blue-600 focus:outline-none disabled:bg-slate-50"
          />
          <button
            type="submit"
            disabled={sending || !input.trim()}
            className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            <Send className="w-4 h-4" />
            <span>Send</span>
          </button>
        </form>
      </section>

      {/* Validated Reservation Confirmation Modal triggered by clicking Reserve on an AI card */}
      {bookingCandidate && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 overflow-y-auto">
          <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-6 space-y-5 my-8">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold text-blue-700">
                  {confirmedReservation
                    ? 'Backend Validation Complete'
                    : 'Confirm Slot Reservation'}
                </p>
                <h3 className="text-lg font-bold text-slate-950 font-display mt-0.5">
                  {confirmedReservation
                    ? `Slot ${confirmedReservation.slotLabel} Reserved`
                    : `Reserve Slot ${bookingCandidate.slotLabel}`}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => {
                  setBookingCandidate(null);
                  setConfirmedReservation(null);
                }}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
                aria-label="Close reservation dialog"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {confirmedReservation ? (
              <div className="space-y-4">
                <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-4 flex items-start gap-3 text-xs text-emerald-900">
                  <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold">
                      Reservation {confirmedReservation.id} confirmed by server
                    </p>
                    <p className="mt-0.5 text-emerald-800">
                      {confirmedReservation.zoneLabel} ·{' '}
                      {formatDateTime(confirmedReservation.startAt)} –{' '}
                      {formatTimeOnly(confirmedReservation.endAt)}
                    </p>
                  </div>
                </div>

                <QrPassCard reservation={confirmedReservation} compact />

                <div className="flex items-center justify-end gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      setBookingCandidate(null);
                      setConfirmedReservation(null);
                      onNavigate('reservations');
                    }}
                    className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                  >
                    View My Reservations
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setBookingCandidate(null);
                      setConfirmedReservation(null);
                    }}
                    className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Done
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleConfirmAssistantBooking} className="space-y-4">
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs space-y-1">
                  <div className="flex justify-between gap-3">
                    <span className="text-slate-500">Selected Bay</span>
                    <span className="font-mono font-semibold text-slate-950">
                      {bookingCandidate.slotLabel} · {formatSlotType(bookingCandidate.slotType)}
                    </span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-slate-500">Zone</span>
                    <span className="text-slate-900 text-right">{bookingCandidate.zoneLabel}</span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-slate-500">Time Window</span>
                    <span className="font-mono tabular-nums text-slate-900 text-right">
                      {formatDateTime(bookingCandidate.startAt)} –{' '}
                      {formatTimeOnly(bookingCandidate.endAt)}
                    </span>
                  </div>
                </div>

                {!user && (
                  <div className="rounded-lg border border-blue-200 bg-blue-50/70 p-3.5 flex items-center justify-between gap-3 text-xs">
                    <span className="text-slate-700">
                      Sign in required to validate and save your booking.
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={handleDemoDriverInline}
                        className="rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800"
                      >
                        Demo Driver
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenAuth('driver-login')}
                        className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700"
                      >
                        Sign In
                      </button>
                    </div>
                  </div>
                )}

                {bookingError && (
                  <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700 flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{bookingError}</span>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Driver Name
                  </label>
                  <input
                    type="text"
                    required
                    value={driverName}
                    onChange={(e) => setDriverName(e.target.value)}
                    placeholder="e.g. Aarav Mehta"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Vehicle Number
                    </label>
                    <input
                      type="text"
                      required
                      value={vehicleNumber}
                      onChange={(e) => setVehicleNumber(e.target.value.toUpperCase())}
                      placeholder="KA-05-MJ-4821"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-blue-600 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Vehicle Type
                    </label>
                    <select
                      value={bookingVehicleType}
                      onChange={(e) => setBookingVehicleType(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white focus:border-blue-600 focus:outline-none"
                    >
                      <option value="Sedan">Sedan</option>
                      <option value="SUV">SUV</option>
                      <option value="EV">EV</option>
                      <option value="Compact">Compact</option>
                      <option value="Motorcycle">Motorcycle</option>
                    </select>
                  </div>
                </div>

                <div className="flex items-center justify-end gap-3 pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => setBookingCandidate(null)}
                    className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={bookingBusy || !user}
                    className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
                  >
                    {bookingBusy ? 'Validating...' : 'Confirm Reservation'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
