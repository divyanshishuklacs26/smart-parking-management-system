import { useState } from 'react';
import { ArrowRight, Car, ShieldCheck, Sparkles, MapPin } from 'lucide-react';
import type { OverviewResponse, UserProfile } from '../types/parking';

export type AppPage =
  | 'landing'
  | 'dashboard'
  | 'reserve'
  | 'assistant'
  | 'reservations'
  | 'map'
  | 'analytics'
  | 'notifications'
  | 'settings'
  | 'attendant';

interface LandingPageProps {
  overview: OverviewResponse | null;
  user: UserProfile | null;
  onNavigate: (page: AppPage, zoneId?: string) => void;
  onOpenAuth: (mode: 'driver-login' | 'driver-register' | 'attendant' | 'admin') => void;
}

export function LandingPage({
  overview,
  user,
  onNavigate,
  onOpenAuth,
}: LandingPageProps) {
  const [heroImgFailed, setHeroImgFailed] = useState(false);
  const [zoneImgFailed, setZoneImgFailed] = useState(false);

  const total = overview?.summary.total ?? 30;
  const available = overview?.summary.available ?? 0;
  const occupied = overview?.summary.occupied ?? 0;
  const reserved = overview?.summary.reserved ?? 0;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* 3-Zone Top Bar Contract */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-30">
        <div className="max-w-7xl mx-auto px-6 py-4 flex items-center justify-between gap-8">
          <button
            type="button"
            onClick={() => onNavigate('landing')}
            className="text-lg font-bold tracking-tight text-slate-950 font-display whitespace-nowrap shrink-0 text-left"
          >
            CampusPark
          </button>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
            <button
              type="button"
              onClick={() => onNavigate('dashboard')}
              className="hover:text-slate-950 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Dashboard
            </button>
            <button
              type="button"
              onClick={() => onNavigate('reserve')}
              className="hover:text-slate-950 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Find Parking
            </button>
            <button
              type="button"
              onClick={() => onNavigate('reservations')}
              className="hover:text-slate-950 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              My Reservations
            </button>
            <button
              type="button"
              onClick={() => onNavigate('attendant')}
              className="hover:text-slate-950 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Attendant
            </button>
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('dashboard')}
              className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0"
            >
              Open Dashboard
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1">
        {/* Hero Split */}
        <section className="bg-slate-950 text-white border-b border-slate-800">
          <div className="max-w-7xl mx-auto px-6 py-14 lg:py-20">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-stretch">
              <div className="lg:col-span-6 flex flex-col justify-center">
                <p className="text-xs font-medium text-blue-300 tracking-wide mb-3">
                  University Campus Parking Operations · Zones A, B &amp; C
                </p>
                <h1
                  className="font-display font-bold tracking-tight text-white leading-[1.08] mb-5"
                  style={{ fontSize: 'clamp(2.25rem, 4vw, 3.5rem)', textWrap: 'balance' }}
                >
                  Smart Campus Parking, Booked Without Guesswork
                </h1>
                <p className="text-base text-slate-300 leading-relaxed max-w-xl mb-8">
                  Reserve campus parking bays by time window, prevent double-booking automatically,
                  and manage gate check-ins and early slot releases from one unified database.
                </p>

                <div className="flex flex-wrap items-center gap-4">
                  <button
                    type="button"
                    onClick={() => onNavigate('dashboard')}
                    className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-5 py-3 text-sm font-semibold text-white hover:bg-blue-500 transition-colors whitespace-nowrap shrink-0"
                  >
                    <span>Open Live Dashboard</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate('reserve')}
                    className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-5 py-3 text-sm font-medium text-slate-100 hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
                  >
                    <span>Find Parking</span>
                  </button>
                </div>

                <div className="mt-8 pt-6 border-t border-slate-800 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-slate-400">
                  <span>Software-tracked reservations &amp; gate check-ins</span>
                  <span aria-hidden="true">·</span>
                  <span>No physical IoT sensors required</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {user
                      ? `Signed in as ${user.name} (${user.role})`
                      : 'Driver & Attendant role access'}
                  </span>
                </div>
              </div>

              <div className="lg:col-span-6">
                <div className="h-full min-h-[300px] lg:min-h-[400px] rounded-xl overflow-hidden border border-slate-800 bg-slate-900 relative">
                  {!heroImgFailed ? (
                    <img
                      src="/src/assets/images/hero_campus_parking_1796797553759.jpg"
                      alt="Modern university campus parking plaza with marked bays and brick academic building"
                      referrerPolicy="no-referrer"
                      onError={() => setHeroImgFailed(true)}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full flex flex-col items-center justify-center p-8 text-center bg-slate-900 text-slate-300">
                      <Car className="w-10 h-10 text-blue-400 mb-3" />
                      <p className="text-sm font-semibold text-white">University Campus Parking Plaza</p>
                      <p className="text-xs text-slate-400 mt-1">
                        3 zones · 30 managed slots · Verified reservation schedules
                      </p>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Full-Width 4-Column Live Campus KPI Strip */}
            <div className="mt-10 grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="rounded-xl border border-slate-800 bg-slate-900/90 px-5 py-4">
                <p className="text-xs text-slate-400">Total Campus Slots</p>
                <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-white">{total}</p>
                <p className="mt-1 text-xs text-slate-400">Across Zones A, B, and C</p>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-900/90 px-5 py-4">
                <p className="text-xs text-emerald-400 font-medium">Available Now</p>
                <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-white">
                  {available}
                </p>
                <p className="mt-1 text-xs text-slate-400">Open for immediate reservation</p>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-900/90 px-5 py-4">
                <p className="text-xs text-amber-400 font-medium">Reserved Upcoming</p>
                <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-white">
                  {reserved}
                </p>
                <p className="mt-1 text-xs text-slate-400">Confirmed active windows</p>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-900/90 px-5 py-4">
                <p className="text-xs text-red-400 font-medium">Checked-In Occupied</p>
                <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-white">
                  {occupied}
                </p>
                <p className="mt-1 text-xs text-slate-400">Verified at campus gate</p>
              </div>
            </div>
          </div>
        </section>

        {/* Mechanism & Campus Zones Section */}
        <section className="max-w-7xl mx-auto px-6 py-16">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
            <div className="lg:col-span-5">
              <div className="rounded-xl overflow-hidden border border-slate-200 bg-white aspect-[4/3]">
                {!zoneImgFailed ? (
                  <img
                    src="/src/assets/images/campus_zone_aerial_1796797551650.jpg"
                    alt="Aerial view of campus solar canopy parking bays and EV charging stations"
                    referrerPolicy="no-referrer"
                    onError={() => setZoneImgFailed(true)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full flex flex-col items-center justify-center p-8 bg-slate-100 text-slate-600 text-center">
                    <MapPin className="w-8 h-8 text-blue-700 mb-2" />
                    <p className="text-sm font-semibold text-slate-900">Campus Zones Overview</p>
                  </div>
                )}
              </div>
            </div>

            <div className="lg:col-span-7 space-y-6">
              <div>
                <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-950 font-display">
                  Built for Campus Drivers and Gate Attendants
                </h2>
                <p className="mt-2 text-sm sm:text-base text-slate-600 leading-relaxed">
                  Every slot status is backed by persistent database transactions—preventing
                  overlapping bookings, expiring unclaimed reservations automatically, and recording
                  real vehicle entry and exit logs.
                </p>
              </div>

              <div className="divide-y divide-slate-200 border-t border-b border-slate-200">
                <div className="py-4 flex flex-col sm:flex-row sm:items-start gap-3">
                  <span className="text-xs font-mono font-semibold text-blue-700 w-8 shrink-0 pt-0.5">
                    01.
                  </span>
                  <div>
                    <h3 className="text-base font-semibold text-slate-900">
                      Overlap-Safe Time Window Reservations
                    </h3>
                    <p className="text-sm text-slate-600 mt-1">
                      Select a campus zone, date, start time, and end time. The backend verifies
                      zero conflicting reservations atomically before issuing a unique Reservation
                      ID.
                    </p>
                  </div>
                </div>

                <div className="py-4 flex flex-col sm:flex-row sm:items-start gap-3">
                  <span className="text-xs font-mono font-semibold text-blue-700 w-8 shrink-0 pt-0.5">
                    02.
                  </span>
                  <div>
                    <h3 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                      <span>AI-Assisted Slot Matching</span>
                      <Sparkles className="w-4 h-4 text-blue-700" />
                    </h3>
                    <p className="text-sm text-slate-600 mt-1">
                      Get software-generated slot suggestions and nearby alternatives tailored to
                      your vehicle type and schedule—transparently computed from reservation records,
                      never simulated sensors.
                    </p>
                  </div>
                </div>

                <div className="py-4 flex flex-col sm:flex-row sm:items-start gap-3">
                  <span className="text-xs font-mono font-semibold text-blue-700 w-8 shrink-0 pt-0.5">
                    03.
                  </span>
                  <div>
                    <h3 className="text-base font-semibold text-slate-900">
                      Attendant Gate Console &amp; Instant Slot Release
                    </h3>
                    <p className="text-sm text-slate-600 mt-1">
                      Drivers can cancel or release a bay early, while parking attendants check
                      vehicles in and out, search by plate or reservation ID, and manage lot
                      capacity.
                    </p>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => onNavigate('reserve')}
                  className="rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800 transition-colors whitespace-nowrap"
                >
                  Book a Campus Slot
                </button>
                <button
                  type="button"
                  onClick={() => onOpenAuth('attendant')}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-100 transition-colors whitespace-nowrap"
                >
                  <ShieldCheck className="w-4 h-4 text-blue-700" />
                  <span>Attendant Sign In</span>
                </button>
              </div>
            </div>
          </div>

          {/* Live Zone Breakdown Cards */}
          {overview && overview.zones.length > 0 && (
            <div className="mt-14">
              <div className="flex flex-wrap items-end justify-between gap-4 mb-6">
                <div>
                  <h2 className="text-xl font-bold text-slate-950 font-display">
                    Campus Parking Zones
                  </h2>
                  <p className="text-sm text-slate-600 mt-1">
                    Select any zone to inspect individual bays or start a reservation.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate('map')}
                  className="text-sm font-medium text-blue-700 hover:text-blue-800 hover:underline underline-offset-4 whitespace-nowrap"
                >
                  View parking map
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
                {overview.zones.map((zone) => (
                  <div
                    key={zone.id}
                    className="rounded-xl border border-slate-200 bg-white p-5 flex flex-col justify-between hover:border-slate-300 transition-colors"
                  >
                    <div>
                      <p className="text-xs text-slate-500">{zone.distanceLabel}</p>
                      <h3 className="text-base font-semibold text-slate-900 mt-1">{zone.label}</h3>
                      <p className="text-sm text-slate-600 mt-2 leading-relaxed">
                        {zone.description}
                      </p>
                    </div>

                    <div className="mt-5 pt-4 border-t border-slate-100 flex items-center justify-between gap-4">
                      <div className="flex items-center gap-3 text-xs font-mono tabular-nums">
                        <span className="text-emerald-700 font-semibold">
                          {zone.available} Free
                        </span>
                        <span className="text-amber-700">{zone.reserved} Rsv</span>
                        <span className="text-red-700">{zone.occupied} Occ</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => onNavigate('reserve', zone.id)}
                        className="text-xs font-semibold text-blue-700 hover:text-blue-800 whitespace-nowrap"
                      >
                        Reserve
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      </main>

      <footer className="bg-white border-t border-slate-200 py-6">
        <div className="max-w-7xl mx-auto px-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-500">
          <span>CampusPark Smart Parking Management System</span>
          <div className="flex items-center gap-6">
            <button
              type="button"
              onClick={() => onNavigate('dashboard')}
              className="hover:text-slate-900"
            >
              Dashboard
            </button>
            <button
              type="button"
              onClick={() => onNavigate('reserve')}
              className="hover:text-slate-900"
            >
              Find Parking
            </button>
            <button
              type="button"
              onClick={() => onNavigate('map')}
              className="hover:text-slate-900"
            >
              Parking Map
            </button>
            <button
              type="button"
              onClick={() => onNavigate('attendant')}
              className="hover:text-slate-900"
            >
              Attendant Console
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
