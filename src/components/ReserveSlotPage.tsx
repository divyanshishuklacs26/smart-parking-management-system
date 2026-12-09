import { useEffect, useMemo, useState } from 'react';
import {
  Sparkles,
  CheckCircle2,
  Calendar,
  Car,
  AlertCircle,
  Info,
} from 'lucide-react';
import {
  apiFetch,
  combineLocalDateAndTime,
  formatDateInputDefault,
  formatDateTime,
} from '../lib/api';
import { formatSlotType } from './StatusLabel';
import { QrPassCard } from './QrPassCard';
import type {
  AiRecommendationResponse,
  ReservationRecord,
  SlotAvailabilityItem,
  UserProfile,
  Zone,
} from '../types/parking';
import type { AppPage } from './LandingPage';

interface ReserveSlotPageProps {
  zones: Zone[];
  initialZoneId?: string;
  initialSlotId?: string;
  user: UserProfile | null;
  token: string | null;
  onRequireAuth: () => void;
  onAuthenticated: (token: string, user: UserProfile) => void;
  onReservationCreated: () => void;
  onNavigate: (page: AppPage) => void;
  onNotify: (type: 'success' | 'error', message: string) => void;
}

export function ReserveSlotPage({
  zones,
  initialZoneId,
  initialSlotId,
  user,
  token,
  onRequireAuth,
  onAuthenticated,
  onReservationCreated,
  onNavigate,
  onNotify,
}: ReserveSlotPageProps) {
  const defaults = useMemo(() => formatDateInputDefault(10), []);

  const [zoneId, setZoneId] = useState(initialZoneId || zones[0]?.id || 'zone-a');
  const [date, setDate] = useState(defaults.date);
  const [startTime, setStartTime] = useState(defaults.startTime);
  const [endTime, setEndTime] = useState(defaults.endTime);

  const [driverName, setDriverName] = useState(user?.name || '');
  const [vehicleNumber, setVehicleNumber] = useState(user?.vehicleNumber || '');
  const [vehicleType, setVehicleType] = useState(user?.vehicleType || 'Sedan');
  const [notes, setNotes] = useState('');

  const [selectedSlotId, setSelectedSlotId] = useState<string>(initialSlotId || '');
  const [windowSlots, setWindowSlots] = useState<SlotAvailabilityItem[]>([]);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [slotFetchError, setSlotFetchError] = useState<string | null>(null);

  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiResult, setAiResult] = useState<AiRecommendationResponse | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [confirmedReservation, setConfirmedReservation] = useState<ReservationRecord | null>(null);

  useEffect(() => {
    if (initialZoneId) setZoneId(initialZoneId);
  }, [initialZoneId]);

  useEffect(() => {
    if (initialSlotId) setSelectedSlotId(initialSlotId);
  }, [initialSlotId]);

  useEffect(() => {
    if (user) {
      if (!driverName) setDriverName(user.name);
      if (!vehicleNumber && user.vehicleNumber) setVehicleNumber(user.vehicleNumber);
      if (user.vehicleType) setVehicleType(user.vehicleType);
    }
  }, [user]);

  const startIso = combineLocalDateAndTime(date, startTime);
  const endIso = combineLocalDateAndTime(date, endTime);

  const timeRangeValid = Boolean(startIso && endIso && Date.parse(startIso) < Date.parse(endIso));

  useEffect(() => {
    if (!startIso || !endIso || !timeRangeValid) {
      setWindowSlots([]);
      return;
    }

    let cancelled = false;
    setLoadingSlots(true);
    setSlotFetchError(null);

    apiFetch<{ slots: SlotAvailabilityItem[] }>(
      `/api/slots/availability?startAt=${encodeURIComponent(startIso)}&endAt=${encodeURIComponent(
        endIso
      )}&zoneId=${encodeURIComponent(zoneId)}&vehicleType=${encodeURIComponent(vehicleType)}`
    )
      .then((res) => {
        if (cancelled) return;
        setWindowSlots(res.slots);
        // Clear selected slot if it is no longer available or not in current zone
        setSelectedSlotId((prev) => {
          const match = res.slots.find((s) => s.id === prev);
          if (match && match.availableForWindow) return prev;
          return '';
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setSlotFetchError(err instanceof Error ? err.message : 'Unable to check slot availability.');
      })
      .finally(() => {
        if (!cancelled) setLoadingSlots(false);
      });

    return () => {
      cancelled = true;
    };
  }, [zoneId, startIso, endIso, timeRangeValid, vehicleType]);

  async function handleAskAi() {
    if (!startIso || !endIso || !timeRangeValid) {
      setAiError('Select a valid date and time window first.');
      return;
    }
    setAiLoading(true);
    setAiError(null);

    try {
      const res = await apiFetch<{ recommendation: AiRecommendationResponse }>('/api/ai/recommend', {
        method: 'POST',
        body: JSON.stringify({
          zoneId,
          vehicleType,
          startAt: startIso,
          endAt: endIso,
        }),
      });
      setAiResult(res.recommendation);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'AI recommendation request failed.');
    } finally {
      setAiLoading(false);
    }
  }

  function applySuggestedSlot(slotId: string) {
    // Find which zone this slot belongs to from prefix if cross-zone
    const prefix = slotId.split('-')[0]?.toLowerCase();
    if (prefix === 'a') setZoneId('zone-a');
    else if (prefix === 'b') setZoneId('zone-b');
    else if (prefix === 'c') setZoneId('zone-c');
    setSelectedSlotId(slotId);
    onNotify('success', `Selected slot ${slotId} from recommendation.`);
  }

  async function handleDemoSignInInline() {
    try {
      const res = await apiFetch<{ token: string; user: UserProfile }>('/api/auth/demo-driver', {
        method: 'POST',
      });
      onAuthenticated(res.token, res.user);
      setDriverName(res.user.name);
      setVehicleNumber(res.user.vehicleNumber);
      setVehicleType(res.user.vehicleType);
      onNotify('success', `Signed in as ${res.user.name}.`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to sign in.');
    }
  }

  async function handleSubmitReservation(e: React.FormEvent) {
    e.preventDefault();
    setSubmitError(null);

    if (!token || !user) {
      onRequireAuth();
      return;
    }
    if (!selectedSlotId) {
      setSubmitError('Please select an available parking slot from the grid.');
      return;
    }
    if (!startIso || !endIso || !timeRangeValid) {
      setSubmitError('End time must be after start time.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiFetch<{ reservation: ReservationRecord }>(
        '/api/reservations',
        {
          method: 'POST',
          body: JSON.stringify({
            slotId: selectedSlotId,
            driverName,
            vehicleNumber,
            vehicleType,
            startAt: startIso,
            endAt: endIso,
            notes,
          }),
        },
        token
      );
      setConfirmedReservation(res.reservation);
      onReservationCreated();
      onNotify('success', `Reservation ${res.reservation.id} confirmed for ${selectedSlotId}.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not complete reservation.';
      setSubmitError(msg);
      onNotify('error', msg);
    } finally {
      setSubmitting(false);
    }
  }

  if (confirmedReservation) {
    return (
      <div className="max-w-2xl mx-auto rounded-xl border border-emerald-200 bg-white p-8">
        <div className="flex items-start gap-4">
          <div className="rounded-lg bg-emerald-50 p-3 text-emerald-700 shrink-0">
            <CheckCircle2 className="w-6 h-6" />
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-xs font-semibold text-emerald-700 uppercase tracking-wide">
              Reservation Confirmed
            </p>
            <h2 className="mt-1 text-2xl font-bold text-slate-950 font-display">
              Slot {confirmedReservation.slotLabel} Reserved
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Show your unique Reservation ID to the campus gate attendant upon arrival.
            </p>
          </div>
        </div>

        <div className="mt-6 rounded-lg border border-slate-200 bg-slate-50 p-5 space-y-3 text-sm">
          <div className="flex justify-between gap-4">
            <span className="text-slate-500">Reservation ID</span>
            <span className="font-mono font-bold text-slate-950">{confirmedReservation.id}</span>
          </div>
          <div className="flex justify-between gap-4">
            <span className="text-slate-500">Parking Zone &amp; Slot</span>
            <span className="font-medium text-slate-900 text-right">
              {confirmedReservation.zoneLabel} · {confirmedReservation.slotLabel}
            </span>
          </div>
          <div className="flex justify-between gap-4">
            <span className="text-slate-500">Driver &amp; Vehicle</span>
            <span className="font-mono text-slate-900 text-right">
              {confirmedReservation.driverName} · {confirmedReservation.vehicleNumber} (
              {confirmedReservation.vehicleType})
            </span>
          </div>
          <div className="flex justify-between gap-4">
            <span className="text-slate-500">Reserved Window</span>
            <span className="font-mono tabular-nums text-slate-900 text-right">
              {formatDateTime(confirmedReservation.startAt)} —{' '}
              {formatDateTime(confirmedReservation.endAt)}
            </span>
          </div>
        </div>

        <div className="mt-5">
          <QrPassCard reservation={confirmedReservation} compact />
        </div>

        <div className="mt-6 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => onNavigate('reservations')}
            className="rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800 transition-colors"
          >
            View My Reservations
          </button>
          <button
            type="button"
            onClick={() => {
              setConfirmedReservation(null);
              setSelectedSlotId('');
            }}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 transition-colors"
          >
            Book Another Slot
          </button>
          <button
            type="button"
            onClick={() => onNavigate('dashboard')}
            className="text-sm font-medium text-blue-700 hover:underline px-2"
          >
            Back to Dashboard
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
      {/* Left Form + AI Recommendation */}
      <div className="xl:col-span-5 space-y-6">
        {!user && (
          <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-xs text-slate-700">
              <p className="font-semibold text-slate-900">Sign in to confirm your booking</p>
              <p className="mt-0.5 text-slate-600">
                Browse open slots freely, then sign in or use the Demo Driver profile to book.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleDemoSignInInline}
                className="rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 whitespace-nowrap"
              >
                Demo Driver
              </button>
              <button
                type="button"
                onClick={onRequireAuth}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                Sign In
              </button>
            </div>
          </div>
        )}

        <form
          onSubmit={handleSubmitReservation}
          className="rounded-xl border border-slate-200 bg-white p-6 space-y-4"
        >
          <h2 className="text-base font-semibold text-slate-950 font-display">
            1. Schedule &amp; Vehicle Details
          </h2>

          {submitError && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{submitError}</span>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Parking Zone</label>
            <select
              value={zoneId}
              onChange={(e) => setZoneId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white focus:border-blue-600 focus:outline-none"
            >
              {zones.map((z) => (
                <option key={z.id} value={z.id}>
                  {z.label}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Date</label>
              <input
                type="date"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-blue-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Start Time</label>
              <input
                type="time"
                required
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-blue-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">End Time</label>
              <input
                type="time"
                required
                value={endTime}
                onChange={(e) => setEndTime(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-blue-600 focus:outline-none"
              />
            </div>
          </div>

          {!timeRangeValid && (
            <p className="text-xs text-red-600">
              End time must be later than start time on the selected date.
            </p>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Driver Name</label>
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
              <label className="block text-xs font-medium text-slate-700 mb-1">Vehicle Type</label>
              <select
                value={vehicleType}
                onChange={(e) => setVehicleType(e.target.value)}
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

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Purpose / Notes (Optional)
            </label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Afternoon lecture at Science Block"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
            />
          </div>

          <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-3">
            <div className="text-xs text-slate-600">
              Selected Slot:{' '}
              <span className="font-mono font-bold text-slate-950">
                {selectedSlotId || 'None selected'}
              </span>
            </div>
            <button
              type="submit"
              disabled={submitting || !timeRangeValid}
              className="rounded-lg bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              {submitting ? 'Confirming...' : 'Confirm Reservation'}
            </button>
          </div>
        </form>

        {/* AI-Assisted Recommendation Panel */}
        <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-950 font-display flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-blue-700" />
                <span>AI Parking Slot Assistant</span>
              </h2>
              <p className="text-xs text-slate-500 mt-1">
                Software-generated suggestions from reservation records (not physical sensors).
              </p>
            </div>
            <button
              type="button"
              onClick={handleAskAi}
              disabled={aiLoading || !timeRangeValid}
              className="rounded-lg border border-blue-200 bg-blue-50 px-3.5 py-2 text-xs font-semibold text-blue-800 hover:bg-blue-100 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              {aiLoading ? 'Analyzing...' : 'Suggest Best Slot'}
            </button>
          </div>

          {aiError && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
              {aiError}
            </div>
          )}

          {aiResult && (
            <div className="space-y-3 pt-2 border-t border-slate-100">
              <div className="rounded-lg border border-blue-200 bg-blue-50/50 p-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="text-xs text-blue-800 font-semibold">Recommended Slot</p>
                    <p className="text-base font-bold font-mono text-slate-950 mt-0.5">
                      {aiResult.bestSlotLabel || 'None open'}{' '}
                      <span className="font-sans text-xs font-normal text-slate-600">
                        {aiResult.bestSlotZoneLabel ? `· ${aiResult.bestSlotZoneLabel}` : ''}
                      </span>
                    </p>
                  </div>
                  {aiResult.bestSlotId && (
                    <button
                      type="button"
                      onClick={() => applySuggestedSlot(aiResult.bestSlotId!)}
                      className="rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 whitespace-nowrap"
                    >
                      Select {aiResult.bestSlotLabel}
                    </button>
                  )}
                </div>
                <p className="mt-2 text-xs text-slate-700 leading-relaxed">
                  {aiResult.bestSlotReason}
                </p>
              </div>

              {aiResult.nearbySlots.length > 0 && (
                <div>
                  <p className="text-xs font-semibold text-slate-700 mb-2">
                    Nearby Open Alternatives
                  </p>
                  <div className="space-y-2">
                    {aiResult.nearbySlots.map((alt) => (
                      <div
                        key={alt.slotId}
                        className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2 text-xs"
                      >
                        <div className="min-w-0">
                          <span className="font-mono font-semibold text-slate-900">
                            {alt.slotLabel}
                          </span>{' '}
                          <span className="text-slate-500">({alt.zoneLabel})</span>
                          <p className="text-slate-600 truncate mt-0.5">{alt.reason}</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => applySuggestedSlot(alt.slotId)}
                          className="text-blue-700 font-semibold hover:underline shrink-0"
                        >
                          Use
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="text-xs text-slate-600 space-y-1.5 pt-1">
                <p>{aiResult.availabilitySummary}</p>
                <p className="flex items-center gap-1.5 text-[11px] text-slate-500">
                  <Info className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span>{aiResult.sourceNotice}</span>
                </p>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Right Column: Live Window Slot Picker */}
      <div className="xl:col-span-7 rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-100">
          <div>
            <h2 className="text-base font-semibold text-slate-950 font-display">
              2. Select an Available Slot
            </h2>
            <p className="text-xs text-slate-500 mt-0.5 flex items-center gap-1.5">
              <Calendar className="w-3.5 h-3.5" />
              <span>
                Checking conflicts for{' '}
                <span className="font-mono text-slate-800">
                  {date} {startTime}–{endTime}
                </span>
              </span>
            </p>
          </div>
          <div className="text-xs font-mono tabular-nums text-emerald-700 font-semibold">
            {windowSlots.filter((s) => s.availableForWindow).length} of {windowSlots.length}{' '}
            available
          </div>
        </div>

        {slotFetchError && (
          <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
            {slotFetchError}
          </div>
        )}

        {loadingSlots ? (
          <div className="mt-5 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
            {[1, 2, 3, 4, 5, 6, 7, 8].map((i) => (
              <div key={i} className="h-24 rounded-lg border border-slate-200 bg-slate-50 animate-pulse" />
            ))}
          </div>
        ) : windowSlots.length === 0 ? (
          <div className="py-12 text-center text-sm text-slate-500">
            Select a valid date and time window to view slot availability.
          </div>
        ) : (
          <div className="mt-5 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
            {windowSlots.map((slot) => {
              const isSelected = selectedSlotId === slot.id;
              return (
                <button
                  key={slot.id}
                  type="button"
                  disabled={!slot.availableForWindow}
                  onClick={() => setSelectedSlotId(slot.id)}
                  className={`rounded-lg border p-3.5 text-left transition-all ${
                    !slot.availableForWindow
                      ? 'border-red-200 bg-red-50/40 text-slate-400 cursor-not-allowed'
                      : isSelected
                      ? 'border-blue-700 bg-blue-50 ring-2 ring-blue-700'
                      : 'border-emerald-300 bg-emerald-50/50 hover:border-emerald-500'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-mono text-sm font-bold text-slate-950">
                      {slot.label}
                    </span>
                    <Car
                      className={`w-3.5 h-3.5 ${
                        slot.availableForWindow ? 'text-emerald-700' : 'text-red-400'
                      }`}
                    />
                  </div>
                  <p className="mt-1 text-xs text-slate-600">{formatSlotType(slot.type)}</p>
                  <p
                    className={`mt-2 text-[11px] font-semibold ${
                      slot.availableForWindow
                        ? isSelected
                          ? 'text-blue-800'
                          : 'text-emerald-700'
                        : 'text-red-600'
                    }`}
                  >
                    {slot.availableForWindow
                      ? isSelected
                        ? 'Selected'
                        : 'Available'
                      : 'Unavailable'}
                  </p>
                  {slot.conflictReason && (
                    <p className="mt-0.5 text-[10px] text-slate-500 leading-tight line-clamp-2">
                      {slot.conflictReason}
                    </p>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
