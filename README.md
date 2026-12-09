# CampusPark — Smart Campus Parking Management System

CampusPark is a full-stack web application for managing small-campus parking zones, time-window slot reservations, QR-verified gate check-in/check-out operations, utilization analytics, and AI-assisted slot recommendations.

All parking availability and bay statuses are **software-tracked** from verified reservations, gate check-in/check-out records, and attendant overrides stored in SQLite—the application does not claim or simulate physical IoT sensors or cameras.

---

## Table of Contents

- [Project Overview & Features](#project-overview--features)
- [Technologies Used](#technologies-used)
- [Installation & Setup Instructions](#installation--setup-instructions)
- [Environment Variables](#environment-variables)
- [Database Setup & Seed Instructions](#database-setup--seed-instructions)
- [How Zones, Slots, and Reservations Are Stored](#how-zones-slots-and-reservations-are-stored)
- [Permissions Matrix (Admin, Attendant, User)](#permissions-matrix-admin-attendant-user)
- [Project Tests & Verification Status](#project-tests--verification-status)
- [AI Assistive Features (Real API vs. Mock)](#ai-assistive-features-real-api-vs-mock)
- [API Endpoints Summary](#api-endpoints-summary)

---

## Project Overview & Features

### Driver & Public Features
- **Landing Overview (`LandingPage.tsx`)**: Campus parking summary strip, live zone counts (`Zone A — Science & Engineering`, `Zone B — Central Library`, `Zone C — Visitor & EV Hub`), and direct entry into workspace views.
- **Dashboard (`DashboardPage.tsx`)**: Time-of-day greeting, campus capacity KPI cards (`Total Capacity`, `Available Now`, `Occupied (Gate In)`, `Reserved Upcoming`), clickable zone breakdown bars, today's hourly demand chart (`07:00`–`20:00`), recent bookings table, and live lot activity feed.
- **Find Parking & Reserve Slot (`ReserveSlotPage.tsx`)**: Time-window availability lookup (`startAt` to `endAt`) with backend overlap prevention, vehicle registration form (`Sedan`, `SUV`, `EV`, `Compact`, `Motorcycle`), live color-coded bay picker, inline AI slot recommendation card, and confirmed reservation pass with QR code.
- **AI Parking Assistant (`ParkingAssistantPage.tsx`)**: Conversational chat UI with zone/vehicle context selectors, suggested prompts (e.g., 2 PM slot lookup, least occupied zone, closest to entrance, busiest hours, personal reservation summary), database-grounded interactive recommendation cards, and an in-chat reservation confirmation modal.
- **My Reservations & QR Pass (`MyReservationsPage.tsx`, `QrPassCard.tsx`)**: Filterable (`All`, `Active`, `Past & Cancelled`) booking list, reservation cancellation, early slot release, and a downloadable/copyable QR Verification Pass (`CPQR.<reservationId>.<token>`). Explicitly states that displaying a QR code does not constitute completed check-in until verified at the gate.
- **Parking Map (`OverviewDashboard.tsx`)**: Interactive zone and status-filtered bay grid (`Available`, `Reserved`, `Occupied`, `Maintenance`) with a sticky Slot Details Inspector and direct booking trigger.
- **Notifications (`NotificationsPage.tsx`)**: Filterable alerts (`All`, `My Reminders`, `Lot Activity`) with unread tracking and `Mark All Read` persistence.
- **Settings (`SettingsPage.tsx`)**: Driver profile & default vehicle registration management (`Display Name`, `Default Vehicle Plate`, `Default Vehicle Type`) and role/session switching.

### Gate Attendant & Analytics Features
- **Parking Attendant Console (`AttendantConsolePage.tsx`, `QrScannerPanel.tsx`)**:
  - **QR Gate Scanner**: Browser camera QR scanning (`navigator.mediaDevices.getUserMedia` + `jsQR`) with manual Reservation ID / `CPQR` token fallback lookup, followed by explicit backend-validated `Check In` and `Check Out` actions.
  - **Gate Check-In / Out Table**: Searchable (`ID`, `vehicleNumber`, `driverName`, `slotLabel`) and status-filterable reservation operations table.
  - **Slot Management**: Create new slots, update slot type (`standard`, `ev`, `accessible`, `compact`), apply manual overrides (`auto`, `occupied_manual`, `maintenance`), or delete unused slots.
  - **Activity Log**: Chronological audit trail of system, driver, and gate actions.
- **Administrator Parking Analytics (`AnalyticsPage.tsx`)**: Date-range presets (`Today`, `7 Days`, `30 Days`, `90 Days`), custom date and zone filters, data-provenance indicator (`live` vs. `sample_only` vs. `empty`), daily occupancy SVG chart, weekly/monthly trends toggle, peak hours (`06:00`–`22:00`), cancellation donut & lifecycle metrics, zone-wise utilization table, top booked slots, Day-over-Day and Week-over-Week comparisons, and downloadable CSV report export (`/api/analytics/export`).

---

## Technologies Used

Verified directly from `package.json`, `server/`, and `src/`:

### Frontend
- **React 19** (`react@^19.0.1`, `react-dom@^19.0.1`) & **TypeScript** (`typescript@^7.0.2`)
- **Vite** (`vite@^8.3.0`, `@vitejs/plugin-react@^6.1.1`)
- **Tailwind CSS v4** (`tailwindcss@^4.3.3`, `@tailwindcss/vite@^4.3.3`, `autoprefixer@^10.4.21`)
- **Lucide React** (`lucide-react@^0.546.0`) for icons
- **QR Code Generation & Scanning**: `qrcode@^1.5.4` (renders `CPQR` tokens as PNG data URLs) and `jsqr@^1.4.0` (decodes QR frames from browser camera canvas)
- **Installed but unused**: `motion@^12.23.24` is listed in `package.json`, though UI transitions currently use Tailwind CSS utility classes.

### Backend & Storage
- **Node.js + Express 4** (`express@^4.21.2`) running on port `3000`, mounted with Vite middleware in development (`tsx server.ts`) and serving `dist/` in production (`esbuild` bundle `server.js`)
- **SQLite** via `better-sqlite3@^13.2.0` (`campuspark.db` with WAL journaling and foreign-key enforcement)
- **Google GenAI SDK** (`@google/genai@^3.8.0`) using model `gemini-4-hydrogen`
- **Node Crypto (`crypto`)**: `scrypt` password hashing with per-user salts, HMAC-SHA256 signed bearer session tokens, timing-safe token comparisons, and unique `CPQR` pass generation
- **Environment Loading**: `dotenv@^17.2.3`

---

## Installation & Setup Instructions

### Prerequisites
- Node.js (with `npm`)
- A valid `GEMINI_API_KEY` if you want to run the AI Slot Assistant or AI Chat features

### 1. Install Dependencies
```bash
npm install
```

### 2. Configure Environment Variables
Copy `.env.example` to `.env` (or configure secrets in your runtime environment):
```bash
cp .env.example .env
```
Populate `GEMINI_API_KEY` (and optionally `ATTENDANT_PASSCODE` and `SESSION_SECRET`).

### 3. Run in Development Mode
Starts Express on `http://0.0.0.0:3000` with Vite middleware (`tsx server.ts`):
```bash
npm run dev
```

### 4. Build & Run in Production Mode
Builds the Vite frontend into `dist/` and bundles `server.ts` into `server.js` via `esbuild`:
```bash
npm run build
npm start
```

### Additional Scripts in `package.json`
- `npm run lint` — Runs TypeScript type-checking (`tsc --noEmit`).
- `npm run preview` — Runs `vite preview`.
- `npm run clean` — Removes `dist` and `server.js`.

---

## Environment Variables

Defined in `.env.example` and read in `server.ts`, `server/ai.ts`, `server/auth.ts`, and `vite.config.ts`:

| Variable | Required? | Purpose |
| --- | --- | --- |
| `GEMINI_API_KEY` | Required for AI routes | Authenticates `GoogleGenAI` calls in `/api/ai/recommend` and `/api/ai/chat`. If unset, non-AI parking features still run, while AI endpoints return HTTP `502`. |
| `APP_URL` | Optional / Runtime | Hosted URL of the application (configured in `.env.example`). |
| `ATTENDANT_PASSCODE` | Optional | Shared secret passcode for unlocking the Attendant Console via `POST /api/auth/attendant/login`. If left empty/unset, the first operator can claim an email/password attendant account in the UI (`POST /api/auth/attendant/claim`). |
| `SESSION_SECRET` | Optional | Secret (>= 16 chars) used to HMAC-sign 12-hour bearer session tokens (`server/auth.ts`). If omitted or shorter than 16 chars, an ephemeral random secret is generated per server restart (invalidating prior tokens on restart). |
| `NODE_ENV` | Optional | Set to `production` by `npm start` to serve static files from `dist/` instead of Vite dev middleware. |
| `DISABLE_HMR` | Optional | Set to `true` in `vite.config.ts` to disable Vite HMR and file watching. |

---

## Database Setup & Seed Instructions

### Automatic Initialization
There are **no separate migration or seed CLI commands**. Calling `initDatabase()` inside `server/db.ts` executes automatically every time `server.ts` starts:
1. Opens (or creates) `campuspark.db` in the project root with:
   - `PRAGMA journal_mode = WAL;`
   - `PRAGMA foreign_keys = ON;`
2. Runs `CREATE TABLE IF NOT EXISTS` and creates indexes (`idx_reservations_slot_time`, `idx_reservations_user`, `idx_reservations_qr_token`).
3. Backfills `qr_token` on any existing reservation row missing one (`ensureQrTokenColumnAndBackfill()`).
4. Runs `seedSampleDataIfEmpty()`, which checks `SELECT COUNT(*) FROM zones` and seeds sample records **only if `zones` is empty**.

### Seeded Sample Data Contents
When `zones` is empty on first boot, CampusPark seeds:
- **3 Zones**:
  - `zone-a`: `Zone A — Science & Engineering` (10 slots: `A-01`–`A-10`, including 2 accessible, 2 EV, 4 standard, 2 compact)
  - `zone-b`: `Zone B — Central Library` (8 slots: `B-01`–`B-08`, including 1 accessible, 5 standard, 2 compact)
  - `zone-c`: `Zone C — Visitor & EV Hub` (6 slots: `C-01`–`C-06`, including 3 EV, 2 standard, 1 compact)
- **5 Sample Driver Users** (`is_sample = 1`, `password_hash = NULL`): including `usr-demo-driver` (**Aarav Mehta**, `aarav.mehta@campus.edu`, `KA-05-MJ-4821`, `Sedan`) used by the one-click `Continue as Demo Driver` login.
- **11 Sample Reservations** (`RES-2026-0994` to `RES-2026-1008`): 4 `checked_in`, 4 `reserved`, 2 `completed`, 1 `cancelled`, offset dynamically relative to current server startup time.
- **6 Visit Records** and **5 Activity Logs**.

### Resetting / Re-seeding the Database
To wipe all live data and re-run initial seeding:
1. Stop the running server.
2. Delete `campuspark.db`, `campuspark.db-wal`, and `campuspark.db-shm`.
3. Restart the server (`npm run dev` or `npm start`)—`initDatabase()` will recreate the schema and re-seed fresh sample data.

---

## How Zones, Slots, and Reservations Are Stored

Database schema in `server/db.ts` (`campuspark.db`):

1. **`zones`**
   - `id TEXT PRIMARY KEY` (e.g., `zone-a`)
   - `label TEXT NOT NULL`
   - `description TEXT NOT NULL DEFAULT ''`
   - `distance_label TEXT NOT NULL DEFAULT ''`

2. **`slots`**
   - `id TEXT PRIMARY KEY` (e.g., `A-01`)
   - `zone_id TEXT NOT NULL` → `FOREIGN KEY (zone_id) REFERENCES zones(id) ON DELETE CASCADE`
   - `label TEXT NOT NULL`
   - `type TEXT NOT NULL CHECK(type IN ('standard', 'ev', 'accessible', 'compact'))`
   - `manual_status TEXT NOT NULL DEFAULT 'auto' CHECK(manual_status IN ('auto', 'occupied_manual', 'maintenance'))`

3. **`users`**
   - `id TEXT PRIMARY KEY`
   - `name TEXT NOT NULL`
   - `email TEXT NOT NULL UNIQUE`
   - `password_hash TEXT` (nullable for sample/demo drivers and env-passcode attendant operator)
   - `role TEXT NOT NULL CHECK(role IN ('driver', 'attendant'))`
   - `vehicle_number TEXT NOT NULL DEFAULT ''`
   - `vehicle_type TEXT NOT NULL DEFAULT 'Sedan'`
   - `is_sample INTEGER NOT NULL DEFAULT 0`
   - `created_at TEXT NOT NULL`

4. **`reservations`**
   - `id TEXT PRIMARY KEY` (generated as `RES-<YEAR>-<random>`)
   - `slot_id TEXT NOT NULL` → `FOREIGN KEY (slot_id) REFERENCES slots(id) ON DELETE CASCADE`
   - `user_id TEXT NOT NULL` → `FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE`
   - `driver_name TEXT NOT NULL`, `vehicle_number TEXT NOT NULL`, `vehicle_type TEXT NOT NULL`
   - `start_at TEXT NOT NULL`, `end_at TEXT NOT NULL` (UTC ISO-8601 timestamps)
   - `status TEXT NOT NULL CHECK(status IN ('reserved', 'checked_in', 'completed', 'cancelled', 'expired'))`
   - `notes TEXT NOT NULL DEFAULT ''`
   - `qr_token TEXT NOT NULL DEFAULT ''` (unique index `idx_reservations_qr_token`; formatted as `CPQR.<reservationId>.<12-byte base64url>`)
   - `created_at TEXT NOT NULL`
   - **Overlap & Lifecycle Rules**:
     - Double-booking is prevented inside a synchronous SQLite `db.transaction` (`start_at < requestedEnd AND end_at > requestedStart` where `status IN ('reserved', 'checked_in')`), alongside checks against `manual_status` (`maintenance`, `occupied_manual`).
     - `expireStaleReservations()` automatically transitions any `'reserved'` booking whose `end_at <= now` to `'expired'` before availability, overview, reservation, and analytics queries.

5. **Supporting Tables**
   - **`visits`**: `id`, `reservation_id` (UNIQUE FK to `reservations.id`), `entered_at`, `exited_at`, `checked_in_by`, `checked_out_by`.
   - **`activity_logs`**: `id`, `action`, `entity_type`, `entity_id`, `actor_name`, `actor_role`, `summary`, `created_at`.
   - **`notification_reads`**: `user_id PRIMARY KEY`, `read_at` (tracks when a user last marked alerts as read).

6. **Derived Live Slot Status (`getParkingOverview`)**
   - Slot state is not stored redundantly as `available`/`reserved`/`occupied`; instead, it is computed live:
     - `maintenance` if `manual_status = 'maintenance'`
     - `occupied` if `manual_status = 'occupied_manual'` OR a `checked_in` reservation exists
     - `reserved` if a `reserved` booking starts within the next 4 hours and hasn't ended
     - `available` otherwise

---

## Permissions Matrix (Admin, Attendant, User)

**Important Note on Roles in the Codebase:**  
The `users` table (`CHECK(role IN ('driver', 'attendant'))`) and auth middleware (`requireRole(role)` in `server/auth.ts`) implement **two authenticated roles only**: **`driver`** (User) and **`attendant`** (Attendant). **There is no separate `admin` role in the database or backend RBAC.** In the UI, the *Administrator Parking Analytics* dashboard (`AnalyticsPage.tsx`) is publicly readable via `/api/analytics` and `/api/analytics/export` without requiring authentication, while administrative slot CRUD and gate operations are assigned to the **`attendant`** role.

Auth tokens are stored **in React memory only** (`App.tsx`)—not in `localStorage` or `sessionStorage`.

| Capability / Endpoint | Public (Unauthenticated) | User (`driver`) | Attendant (`attendant`) | Admin (Actual Status) |
| --- | --- | --- | --- | --- |
| View Overview & Parking Map (`GET /api/overview`, `GET /api/zones`) | Yes (driver names & plates masked as `"Campus Permit Holder"` / `"Registered Vehicle"`) | Yes (masked) | Yes (**unmasked** driver names, plates, and actor names) | No separate `admin` role |
| Query Window Availability (`GET /api/slots/availability`) | Yes | Yes | Yes | No separate `admin` role |
| View Analytics & Export CSV (`GET /api/analytics`, `GET /api/analytics/export`) | **Yes (unauthenticated)** | Yes | Yes | UI titled *"Administrator Parking Analytics"*, but not gated by an `admin` role |
| View Notifications (`GET /api/notifications`) | Public lot activity only | Personal reminders + lot activity + unread count | Personal reminders + lot activity (with actor names) + unread count | No separate `admin` role |
| Mark Notifications Read (`POST /api/notifications/read`) | No (`401`) | Yes (own `user_id`) | Yes (own `user_id`) | No separate `admin` role |
| Update Profile & Vehicle (`PATCH /api/auth/profile`) | No (`401`) | Yes (own account) | Yes (own account) | No separate `admin` role |
| Create Reservation (`POST /api/reservations`) | No (`401`) | Yes | Yes | No separate `admin` role |
| View Own Reservations (`GET /api/reservations/mine`) | No (`401`) | Yes (own only) | Yes (own only) | No separate `admin` role |
| Cancel / Release Own Reservation (`POST /api/reservations/:id/cancel`, `/release`) | No (`401`) | Yes (own only; `403` for others) | Yes (any reservation) | No separate `admin` role |
| Search All Reservations (`GET /api/reservations/search`) | No (`401`) | No (`403`) | Yes | No separate `admin` role |
| Verify QR / Manual ID (`POST /api/reservations/verify-qr`) | No (`401`) | No (`403`) | Yes | No separate `admin` role |
| Gate Check-In & Check-Out (`POST /api/reservations/:id/check-in`, `/check-out`) | No (`401`) | No (`403`) | Yes | No separate `admin` role |
| Create / Update / Delete Slots & Manual Overrides (`POST/PATCH/DELETE /api/slots*`) | No (`401`) | No (`403`) | Yes | Handled by `attendant` role |
| View Full Audit Activity Log (`GET /api/activity`) | No (`401`) | No (`403`) | Yes | Handled by `attendant` role |
| AI Slot Recommendation & Chat (`POST /api/ai/recommend`, `/api/ai/chat`) | Yes (chat excludes `get_my_reservations`) | Yes (includes own reservation summary tool) | Yes | No separate `admin` role |

---

## Project Tests & Verification Status

### Status of "Six Project Tests"
Upon inspecting the entire repository (`package.json`, root directory, `src/`, and `server/`):
- **There are no automated test files** (`*.test.*`, `*.spec.*`) and **no test runner** (`vitest`, `jest`, `playwright`, `mocha`, etc.) configured in the codebase.
- Consequently, **no automated "six project tests" script exists to execute in this repository**, and no fabricated test commands or results are reported here.

### Existing Verification Commands & Actual Results
The only static verification/build scripts defined in `package.json` are `lint` and `build`:

1. **TypeScript Check (`npm run lint`)**
   - Command:
     ```bash
     npm run lint
     ```
   - Executes: `tsc --noEmit`
   - **Observed Result**: Exited with code `0` (no TypeScript errors).

2. **Production Build (`npm run build`)**
   - Command:
     ```bash
     npm run build
     ```
   - Executes: `vite build && esbuild server.ts --bundle --platform=node --format=esm --packages=external --outfile=server.js`

---

## AI Assistive Features (Real API vs. Mock)

The assistive features in `server/ai.ts` use the **real Google Gemini API** (`@google/genai`, model `gemini-4-hydrogen`) authenticated via `GEMINI_API_KEY`—**not a mock LLM**:

1. **Find Parking Quick Suggestion (`POST /api/ai/recommend` → `generateParkingRecommendation`)**:
   - Computes real slot availability for the requested time window from SQLite (`getWindowAvailability()`).
   - **Short-circuit edge case**: If `0` slots are open across all campus zones, it immediately returns a deterministic "all slots busy" message without making an API call.
   - Otherwise, sends the verified zone/slot availability snapshot to `ai.models.generateContent` (`gemini-4-hydrogen`) with a strict JSON `responseSchema`, then cross-checks returned `slotId`s against the live SQLite availability map so invented IDs are rejected.
   - If `GEMINI_API_KEY` is missing or the API call fails, the endpoint returns HTTP `502` (no fake/mock fallback response).

2. **Conversational AI Parking Assistant (`POST /api/ai/chat` → `runParkingAssistantChat`)**:
   - Runs a real multi-turn Gemini tool-calling loop (up to 4 steps) using `gemini-4-hydrogen` with five SQLite-backed `FunctionDeclaration` tools:
     - `find_available_slots`
     - `get_zone_occupancy`
     - `get_entrance_proximity_slots`
     - `get_busiest_parking_hours`
     - `get_my_reservations` (requires signed-in user; prompts login if anonymous)
   - Re-verifies every candidate recommendation card against `getWindowAvailability()` right before returning the response.
   - Always attaches a transparency notice stating that recommendations are grounded in live SQLite records (software-tracked, no physical sensors) and require backend reservation validation to confirm a booking.
   - If `GEMINI_API_KEY` is missing or the Gemini request fails, the route returns HTTP `502` rather than a mocked reply.

*(Separate from AI responses, `AnalyticsPage.tsx` includes a `Data Provenance` banner that explicitly labels whether displayed metrics come from `sample_only` pre-seeded records, `live` user-created records, or an `empty` filter window.)*

---

## API Endpoints Summary

- **Auth**: `GET /api/auth/me`, `PATCH /api/auth/profile`, `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/demo-driver`, `GET /api/auth/attendant/status`, `POST /api/auth/attendant/claim`, `POST /api/auth/attendant/login`
- **Parking & Slots**: `GET /api/overview`, `GET /api/zones`, `GET /api/slots/availability`, `POST /api/slots`, `PATCH /api/slots/:id`, `DELETE /api/slots/:id`
- **Reservations & QR Gate**: `GET /api/reservations/mine`, `GET /api/reservations/search`, `POST /api/reservations`, `POST /api/reservations/:id/cancel`, `POST /api/reservations/:id/release`, `POST /api/reservations/verify-qr`, `POST /api/reservations/:id/check-in`, `POST /api/reservations/:id/check-out`
- **Analytics, Notifications & Audit**: `GET /api/analytics`, `GET /api/analytics/export`, `GET /api/notifications`, `POST /api/notifications/read`, `GET /api/activity`
- **AI Assistant**: `POST /api/ai/recommend`, `POST /api/ai/chat`
