import 'dotenv/config';
import express from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import {
  type AnalyticsQueryOptions,
  buildAnalyticsCsvReport,
  db,
  expireStaleReservations,
  getAllZones,
  getAnalyticsData,
  getNotificationsForUser,
  getParkingOverview,
  getWindowAvailability,
  initDatabase,
  logActivity,
  makeQrToken,
  mapReservationRows,
  markNotificationsRead,
} from './server/db.ts';
import {
  type AuthenticatedRequest,
  hashPassword,
  optionalAuth,
  requireAuth,
  requireRole,
  signSessionToken,
  timingSafeEqualStrings,
  verifyPassword,
} from './server/auth.ts';
import { generateParkingRecommendation, runParkingAssistantChat } from './server/ai.ts';
import type { ManualSlotStatus, SlotType, UserProfile } from './src/types/parking.ts';

initDatabase();

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.json({ limit: '1mb' }));

const RESERVATION_SELECT_SQL = `
  SELECT
    r.id,
    r.slot_id,
    s.label AS slot_label,
    s.type AS slot_type,
    s.zone_id,
    z.label AS zone_label,
    r.user_id,
    r.driver_name,
    r.vehicle_number,
    r.vehicle_type,
    r.start_at,
    r.end_at,
    r.status,
    r.notes,
    r.qr_token,
    r.created_at,
    v.entered_at,
    v.exited_at,
    v.checked_in_by,
    v.checked_out_by
  FROM reservations r
  JOIN slots s ON s.id = r.slot_id
  JOIN zones z ON z.id = s.zone_id
  LEFT JOIN visits v ON v.reservation_id = r.id
`;

function toUserProfile(row: {
  id: string;
  name: string;
  email: string;
  role: 'driver' | 'attendant';
  vehicle_number: string;
  vehicle_type: string;
}): UserProfile {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    vehicleNumber: row.vehicle_number,
    vehicleType: row.vehicle_type,
  };
}

function generateUniqueReservationId(): string {
  const year = new Date().getFullYear();
  for (let i = 0; i < 8; i++) {
    const suffix = crypto.randomInt(1000, 999999).toString().padStart(4, '0');
    const candidate = `RES-${year}-${suffix}`;
    const exists = db.prepare('SELECT 1 FROM reservations WHERE id = ?').get(candidate);
    if (!exists) return candidate;
  }
  return `RES-${year}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

function getReservationById(id: string) {
  const row = db.prepare(`${RESERVATION_SELECT_SQL} WHERE r.id = ?`).get(id) as
    | Parameters<typeof mapReservationRows>[0][number]
    | undefined;
  return row ? mapReservationRows([row])[0] : null;
}

// ---------------------------------------------------------------------------
// Auth Routes
// ---------------------------------------------------------------------------

app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
  const userRow = db
    .prepare(
      'SELECT id, name, email, role, vehicle_number, vehicle_type FROM users WHERE id = ?'
    )
    .get(req.authUser!.sub) as
    | {
        id: string;
        name: string;
        email: string;
        role: 'driver' | 'attendant';
        vehicle_number: string;
        vehicle_type: string;
      }
    | undefined;

  if (!userRow) {
    res.status(401).json({ error: 'Account not found.' });
    return;
  }
  res.json({ user: toUserProfile(userRow) });
});

app.patch('/api/auth/profile', requireAuth, (req: AuthenticatedRequest, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const vehicleNumber =
    typeof req.body?.vehicleNumber === 'string'
      ? req.body.vehicleNumber.trim().toUpperCase()
      : '';
  const vehicleType =
    typeof req.body?.vehicleType === 'string' && req.body.vehicleType.trim()
      ? req.body.vehicleType.trim()
      : 'Sedan';

  if (name.length < 2 || name.length > 80) {
    res.status(400).json({ error: 'Display name must be between 2 and 80 characters.' });
    return;
  }
  if (vehicleNumber && !/^[A-Z0-9- ]{4,20}$/.test(vehicleNumber)) {
    res.status(400).json({
      error: 'Vehicle plate must be 4-20 alphanumeric characters or hyphens.',
    });
    return;
  }

  db.prepare(
    `UPDATE users SET name = ?, vehicle_number = ?, vehicle_type = ? WHERE id = ?`
  ).run(name, vehicleNumber, vehicleType, req.authUser!.sub);

  const updated = db
    .prepare(
      'SELECT id, name, email, role, vehicle_number, vehicle_type FROM users WHERE id = ?'
    )
    .get(req.authUser!.sub) as {
    id: string;
    name: string;
    email: string;
    role: 'driver' | 'attendant';
    vehicle_number: string;
    vehicle_type: string;
  };

  res.json({ user: toUserProfile(updated) });
});

app.post('/api/auth/register', (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const vehicleNumber =
    typeof req.body?.vehicleNumber === 'string'
      ? req.body.vehicleNumber.trim().toUpperCase()
      : '';
  const vehicleType =
    typeof req.body?.vehicleType === 'string' && req.body.vehicleType.trim()
      ? req.body.vehicleType.trim()
      : 'Sedan';

  if (name.length < 2 || name.length > 80) {
    res.status(400).json({ error: 'Please enter your full name (2-80 characters).' });
    return;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ error: 'Please enter a valid campus or personal email address.' });
    return;
  }
  if (password.length < 6) {
    res.status(400).json({ error: 'Password must be at least 6 characters long.' });
    return;
  }

  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (existing) {
    res.status(409).json({ error: 'An account with this email already exists.' });
    return;
  }

  const id = `usr-${crypto.randomUUID().slice(0, 8)}`;
  const passwordHash = hashPassword(password);
  const nowIso = new Date().toISOString();

  db.prepare(
    `INSERT INTO users (id, name, email, password_hash, role, vehicle_number, vehicle_type, is_sample, created_at)
     VALUES (?, ?, ?, ?, 'driver', ?, ?, 0, ?)`
  ).run(id, name, email, passwordHash, vehicleNumber, vehicleType, nowIso);

  const user: UserProfile = {
    id,
    name,
    email,
    role: 'driver',
    vehicleNumber,
    vehicleType,
  };
  const token = signSessionToken(user);
  res.status(201).json({ token, user });
});

app.post('/api/auth/login', (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';

  if (!email || !password) {
    res.status(400).json({ error: 'Email and password are required.' });
    return;
  }

  const row = db
    .prepare(
      'SELECT id, name, email, password_hash, role, vehicle_number, vehicle_type FROM users WHERE email = ?'
    )
    .get(email) as
    | {
        id: string;
        name: string;
        email: string;
        password_hash: string | null;
        role: 'driver' | 'attendant';
        vehicle_number: string;
        vehicle_type: string;
      }
    | undefined;

  if (!row || !verifyPassword(password, row.password_hash)) {
    res.status(401).json({ error: 'Invalid email or password.' });
    return;
  }

  const user = toUserProfile(row);
  const token = signSessionToken(user);
  res.json({ token, user });
});

app.post('/api/auth/demo-driver', (_req, res) => {
  const row = db
    .prepare(
      `SELECT id, name, email, role, vehicle_number, vehicle_type
       FROM users WHERE id = 'usr-demo-driver' AND role = 'driver'`
    )
    .get() as
    | {
        id: string;
        name: string;
        email: string;
        role: 'driver' | 'attendant';
        vehicle_number: string;
        vehicle_type: string;
      }
    | undefined;

  if (!row) {
    res.status(404).json({ error: 'Demo driver profile is unavailable.' });
    return;
  }

  const user = toUserProfile(row);
  const token = signSessionToken(user);
  res.json({ token, user });
});

app.get('/api/auth/attendant/status', (_req, res) => {
  const hasPasscodeEnv = Boolean(process.env.ATTENDANT_PASSCODE?.trim());
  const row = db
    .prepare(`SELECT COUNT(*) AS count FROM users WHERE role = 'attendant' AND password_hash IS NOT NULL`)
    .get() as { count: number };
  res.json({
    hasPasscodeEnv,
    hasClaimedAttendant: row.count > 0,
  });
});

app.post('/api/auth/attendant/claim', (req, res) => {
  const envPasscode = process.env.ATTENDANT_PASSCODE?.trim();
  if (envPasscode) {
    res.status(403).json({
      error: 'Attendant access is governed by the configured ATTENDANT_PASSCODE secret.',
    });
    return;
  }

  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';

  if (name.length < 2 || name.length > 80) {
    res.status(400).json({ error: 'Please provide an attendant name (2-80 characters).' });
    return;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ error: 'Please provide a valid attendant email.' });
    return;
  }
  if (password.length < 8) {
    res.status(400).json({ error: 'Attendant password must be at least 8 characters.' });
    return;
  }

  try {
    const claimedUser = db.transaction(() => {
      const existingAttendant = db
        .prepare(`SELECT id FROM users WHERE role = 'attendant' AND password_hash IS NOT NULL LIMIT 1`)
        .get();
      if (existingAttendant) {
        throw new Error('ALREADY_CLAIMED');
      }
      const emailTaken = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
      if (emailTaken) {
        throw new Error('EMAIL_TAKEN');
      }

      const id = `att-${crypto.randomUUID().slice(0, 8)}`;
      const nowIso = new Date().toISOString();
      db.prepare(
        `INSERT INTO users (id, name, email, password_hash, role, vehicle_number, vehicle_type, is_sample, created_at)
         VALUES (?, ?, ?, ?, 'attendant', '', 'Sedan', 0, ?)`
      ).run(id, name, email, hashPassword(password), nowIso);

      return {
        id,
        name,
        email,
        role: 'attendant' as const,
        vehicleNumber: '',
        vehicleType: 'Sedan',
      };
    })();

    logActivity(
      'attendant_claim',
      'user',
      claimedUser.id,
      claimedUser.name,
      'attendant',
      `Initialized primary attendant operator credentials (${claimedUser.email})`
    );

    const token = signSessionToken(claimedUser);
    res.status(201).json({ token, user: claimedUser });
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg === 'ALREADY_CLAIMED') {
      res.status(409).json({
        error: 'An attendant account has already been claimed. Please sign in with your attendant credentials.',
      });
      return;
    }
    if (msg === 'EMAIL_TAKEN') {
      res.status(409).json({ error: 'That email is already registered to another user.' });
      return;
    }
    res.status(500).json({ error: 'Failed to initialize attendant account.' });
  }
});

app.post('/api/auth/attendant/login', (req, res) => {
  const envPasscode = process.env.ATTENDANT_PASSCODE?.trim();
  const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';

  if (envPasscode) {
    if (!passcode || !timingSafeEqualStrings(passcode, envPasscode)) {
      res.status(401).json({ error: 'Invalid attendant passcode.' });
      return;
    }

    let attendantRow = db
      .prepare(
        `SELECT id, name, email, role, vehicle_number, vehicle_type FROM users WHERE id = 'att-env-operator'`
      )
      .get() as
      | {
          id: string;
          name: string;
          email: string;
          role: 'driver' | 'attendant';
          vehicle_number: string;
          vehicle_type: string;
        }
      | undefined;

    if (!attendantRow) {
      const nowIso = new Date().toISOString();
      db.prepare(
        `INSERT INTO users (id, name, email, password_hash, role, vehicle_number, vehicle_type, is_sample, created_at)
         VALUES ('att-env-operator', 'Gate Attendant Desk', 'attendant@campus.edu', NULL, 'attendant', '', 'Sedan', 0, ?)`
      ).run(nowIso);
      attendantRow = {
        id: 'att-env-operator',
        name: 'Gate Attendant Desk',
        email: 'attendant@campus.edu',
        role: 'attendant',
        vehicle_number: '',
        vehicle_type: 'Sedan',
      };
    }

    const user = toUserProfile(attendantRow);
    const token = signSessionToken(user);
    res.json({ token, user });
    return;
  }

  if (!email || !password) {
    res.status(400).json({ error: 'Attendant email and password are required.' });
    return;
  }

  const row = db
    .prepare(
      `SELECT id, name, email, password_hash, role, vehicle_number, vehicle_type
       FROM users WHERE email = ? AND role = 'attendant'`
    )
    .get(email) as
    | {
        id: string;
        name: string;
        email: string;
        password_hash: string | null;
        role: 'driver' | 'attendant';
        vehicle_number: string;
        vehicle_type: string;
      }
    | undefined;

  if (!row || !verifyPassword(password, row.password_hash)) {
    res.status(401).json({ error: 'Invalid attendant credentials.' });
    return;
  }

  const user = toUserProfile(row);
  const token = signSessionToken(user);
  res.json({ token, user });
});

// ---------------------------------------------------------------------------
// Parking Overview, Zones & Slots Routes
// ---------------------------------------------------------------------------

app.get('/api/overview', optionalAuth, (req: AuthenticatedRequest, res) => {
  const isAttendant = req.authUser?.role === 'attendant';
  const overview = getParkingOverview(isAttendant);
  res.json(overview);
});

app.get('/api/zones', (_req, res) => {
  res.json({ zones: getAllZones() });
});

function parseAnalyticsQuery(query: Record<string, unknown>): AnalyticsQueryOptions {
  const startDate = typeof query.startDate === 'string' ? query.startDate.trim() : undefined;
  const endDate = typeof query.endDate === 'string' ? query.endDate.trim() : undefined;
  const zoneId = typeof query.zoneId === 'string' ? query.zoneId.trim() : undefined;
  const compareDayA = typeof query.compareDayA === 'string' ? query.compareDayA.trim() : undefined;
  const compareDayB = typeof query.compareDayB === 'string' ? query.compareDayB.trim() : undefined;
  const tzRaw = Number(query.tzOffsetMinutes);
  const tzOffsetMinutes =
    Number.isFinite(tzRaw) && Math.abs(tzRaw) <= 840 ? Math.trunc(tzRaw) : 0;

  return {
    startDate,
    endDate,
    zoneId,
    compareDayA,
    compareDayB,
    tzOffsetMinutes,
  };
}

app.get('/api/analytics', (req, res) => {
  const opts = parseAnalyticsQuery(req.query as Record<string, unknown>);
  res.json({ analytics: getAnalyticsData(opts) });
});

app.get('/api/analytics/export', (req, res) => {
  const opts = parseAnalyticsQuery(req.query as Record<string, unknown>);
  const analytics = getAnalyticsData(opts);
  const csv = buildAnalyticsCsvReport(analytics);
  const safeStart = analytics.filters.startDate.replace(/[^0-9-]/g, '');
  const safeEnd = analytics.filters.endDate.replace(/[^0-9-]/g, '');
  const safeZone = analytics.filters.zoneId.replace(/[^a-zA-Z0-9-]/g, '');
  const filename = `campuspark-analytics-${safeStart}-to-${safeEnd}-${safeZone}.csv`;

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(csv);
});

app.get('/api/notifications', optionalAuth, (req: AuthenticatedRequest, res) => {
  const notifications = getNotificationsForUser(
    req.authUser?.sub ?? null,
    req.authUser?.role ?? null
  );
  res.json({
    notifications,
    unreadCount: notifications.filter((n) => n.unread).length,
  });
});

app.post('/api/notifications/read', requireAuth, (req: AuthenticatedRequest, res) => {
  const readAt = markNotificationsRead(req.authUser!.sub);
  res.json({ readAt });
});

app.get('/api/slots/availability', (req, res) => {
  const startAt = typeof req.query.startAt === 'string' ? req.query.startAt : '';
  const endAt = typeof req.query.endAt === 'string' ? req.query.endAt : '';
  const zoneId = typeof req.query.zoneId === 'string' && req.query.zoneId.trim() ? req.query.zoneId.trim() : undefined;

  const startMs = Date.parse(startAt);
  const endMs = Date.parse(endAt);

  if (Number.isNaN(startMs) || Number.isNaN(endMs) || startMs >= endMs) {
    res.status(400).json({ error: 'Valid startAt and endAt ISO timestamps (startAt < endAt) are required.' });
    return;
  }

  const slots = getWindowAvailability(new Date(startMs).toISOString(), new Date(endMs).toISOString(), zoneId);
  res.json({ slots });
});

const VALID_SLOT_TYPES: SlotType[] = ['standard', 'ev', 'accessible', 'compact'];
const VALID_MANUAL_STATUSES: ManualSlotStatus[] = ['auto', 'occupied_manual', 'maintenance'];

app.post('/api/slots', requireAuth, requireRole('attendant'), (req: AuthenticatedRequest, res) => {
  const zoneId = typeof req.body?.zoneId === 'string' ? req.body.zoneId.trim() : '';
  const label = typeof req.body?.label === 'string' ? req.body.label.trim().toUpperCase() : '';
  const type = req.body?.type as SlotType;

  if (!zoneId || !label || label.length > 16) {
    res.status(400).json({ error: 'Zone and slot label (1-16 characters) are required.' });
    return;
  }
  if (!VALID_SLOT_TYPES.includes(type)) {
    res.status(400).json({ error: 'Invalid slot type.' });
    return;
  }

  const zone = db.prepare('SELECT id, label FROM zones WHERE id = ?').get(zoneId) as
    | { id: string; label: string }
    | undefined;
  if (!zone) {
    res.status(404).json({ error: 'Selected parking zone does not exist.' });
    return;
  }

  const existing = db.prepare('SELECT id FROM slots WHERE id = ? OR label = ?').get(label, label);
  if (existing) {
    res.status(409).json({ error: `Slot "${label}" already exists.` });
    return;
  }

  db.prepare(
    `INSERT INTO slots (id, zone_id, label, type, manual_status) VALUES (?, ?, ?, ?, 'auto')`
  ).run(label, zoneId, label, type);

  logActivity(
    'slot_create',
    'slot',
    label,
    req.authUser!.name,
    'attendant',
    `Added new ${type} slot ${label} in ${zone.label}`
  );

  res.status(201).json({
    slot: { id: label, zoneId, label, type, manualStatus: 'auto' },
  });
});

app.patch('/api/slots/:id', requireAuth, requireRole('attendant'), (req: AuthenticatedRequest, res) => {
  const slotId = req.params.id;
  const existing = db
    .prepare('SELECT id, zone_id, label, type, manual_status FROM slots WHERE id = ?')
    .get(slotId) as
    | {
        id: string;
        zone_id: string;
        label: string;
        type: SlotType;
        manual_status: ManualSlotStatus;
      }
    | undefined;

  if (!existing) {
    res.status(404).json({ error: 'Parking slot not found.' });
    return;
  }

  const nextType = (req.body?.type ?? existing.type) as SlotType;
  const nextManualStatus = (req.body?.manualStatus ?? existing.manual_status) as ManualSlotStatus;
  const nextZoneId = typeof req.body?.zoneId === 'string' ? req.body.zoneId.trim() : existing.zone_id;

  if (!VALID_SLOT_TYPES.includes(nextType)) {
    res.status(400).json({ error: 'Invalid slot type.' });
    return;
  }
  if (!VALID_MANUAL_STATUSES.includes(nextManualStatus)) {
    res.status(400).json({ error: 'Invalid manual slot status.' });
    return;
  }

  expireStaleReservations();

  if (nextManualStatus !== 'auto') {
    const activeVisit = db
      .prepare(`SELECT id FROM reservations WHERE slot_id = ? AND status = 'checked_in' LIMIT 1`)
      .get(slotId) as { id: string } | undefined;
    if (activeVisit) {
      res.status(409).json({
        error: `Slot ${existing.label} currently has a checked-in vehicle (${activeVisit.id}). Check out the vehicle before changing manual slot status.`,
      });
      return;
    }

    if (nextManualStatus === 'maintenance') {
      const upcomingRes = db
        .prepare(
          `SELECT id FROM reservations WHERE slot_id = ? AND status = 'reserved' AND start_at <= ? LIMIT 1`
        )
        .get(slotId, new Date(Date.now() + 2 * 60 * 60_000).toISOString()) as
        | { id: string }
        | undefined;
      if (upcomingRes) {
        res.status(409).json({
          error: `Slot ${existing.label} has an active or imminent reservation (${upcomingRes.id}). Cancel or reassign it before marking maintenance.`,
        });
        return;
      }
    }
  }

  db.prepare(`UPDATE slots SET zone_id = ?, type = ?, manual_status = ? WHERE id = ?`).run(
    nextZoneId,
    nextType,
    nextManualStatus,
    slotId
  );

  logActivity(
    'slot_update',
    'slot',
    slotId,
    req.authUser!.name,
    'attendant',
    `Updated slot ${existing.label}: type=${nextType}, status=${nextManualStatus}`
  );

  res.json({
    slot: {
      id: slotId,
      zoneId: nextZoneId,
      label: existing.label,
      type: nextType,
      manualStatus: nextManualStatus,
    },
  });
});

app.delete('/api/slots/:id', requireAuth, requireRole('attendant'), (req: AuthenticatedRequest, res) => {
  const slotId = req.params.id;
  const existing = db.prepare('SELECT id, label FROM slots WHERE id = ?').get(slotId) as
    | { id: string; label: string }
    | undefined;

  if (!existing) {
    res.status(404).json({ error: 'Parking slot not found.' });
    return;
  }

  expireStaleReservations();
  const active = db
    .prepare(
      `SELECT id FROM reservations WHERE slot_id = ? AND status IN ('reserved', 'checked_in') LIMIT 1`
    )
    .get(slotId) as { id: string } | undefined;

  if (active) {
    res.status(409).json({
      error: `Cannot delete slot ${existing.label} while reservation ${active.id} is active.`,
    });
    return;
  }

  db.prepare('DELETE FROM slots WHERE id = ?').run(slotId);
  logActivity(
    'slot_delete',
    'slot',
    slotId,
    req.authUser!.name,
    'attendant',
    `Removed parking slot ${existing.label}`
  );

  res.json({ deleted: true, id: slotId });
});

// ---------------------------------------------------------------------------
// Reservations & Visits Routes
// ---------------------------------------------------------------------------

app.get('/api/reservations/mine', requireAuth, (req: AuthenticatedRequest, res) => {
  expireStaleReservations();
  const rows = db
    .prepare(`${RESERVATION_SELECT_SQL} WHERE r.user_id = ? ORDER BY r.start_at DESC`)
    .all(req.authUser!.sub) as Parameters<typeof mapReservationRows>[0];

  res.json({ reservations: mapReservationRows(rows) });
});

app.get('/api/reservations/search', requireAuth, requireRole('attendant'), (req, res) => {
  expireStaleReservations();
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const status = typeof req.query.status === 'string' ? req.query.status.trim() : '';

  const whereClauses: string[] = [];
  const params: string[] = [];

  if (q) {
    const pattern = `%${q}%`;
    whereClauses.push(
      `(r.id LIKE ? OR r.vehicle_number LIKE ? OR r.driver_name LIKE ? OR s.label LIKE ?)`
    );
    params.push(pattern, pattern, pattern, pattern);
  }

  if (status && status !== 'all') {
    whereClauses.push('r.status = ?');
    params.push(status);
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
  const rows = db
    .prepare(`${RESERVATION_SELECT_SQL} ${whereSql} ORDER BY r.start_at DESC LIMIT 100`)
    .all(...params) as Parameters<typeof mapReservationRows>[0];

  res.json({ reservations: mapReservationRows(rows) });
});

app.post('/api/reservations', requireAuth, (req: AuthenticatedRequest, res) => {
  const slotId = typeof req.body?.slotId === 'string' ? req.body.slotId.trim() : '';
  const driverName = typeof req.body?.driverName === 'string' ? req.body.driverName.trim() : '';
  const vehicleNumber =
    typeof req.body?.vehicleNumber === 'string'
      ? req.body.vehicleNumber.trim().toUpperCase()
      : '';
  const vehicleType =
    typeof req.body?.vehicleType === 'string' && req.body.vehicleType.trim()
      ? req.body.vehicleType.trim()
      : 'Sedan';
  const startAtRaw = typeof req.body?.startAt === 'string' ? req.body.startAt : '';
  const endAtRaw = typeof req.body?.endAt === 'string' ? req.body.endAt : '';
  const notes = typeof req.body?.notes === 'string' ? req.body.notes.trim().slice(0, 200) : '';

  if (!slotId || !driverName || !vehicleNumber) {
    res.status(400).json({ error: 'Slot, driver name, and vehicle registration number are required.' });
    return;
  }
  if (!/^[A-Z0-9- ]{4,20}$/.test(vehicleNumber)) {
    res.status(400).json({
      error: 'Please enter a valid vehicle plate number (4-20 alphanumeric characters or hyphens).',
    });
    return;
  }

  const startMs = Date.parse(startAtRaw);
  const endMs = Date.parse(endAtRaw);
  const nowMs = Date.now();

  if (Number.isNaN(startMs) || Number.isNaN(endMs)) {
    res.status(400).json({ error: 'Invalid reservation start or end time.' });
    return;
  }
  if (startMs >= endMs) {
    res.status(400).json({ error: 'End time must be after start time.' });
    return;
  }
  if (endMs <= nowMs) {
    res.status(400).json({ error: 'Reservation end time must be in the future.' });
    return;
  }
  const durationMinutes = (endMs - startMs) / 60_000;
  if (durationMinutes < 15 || durationMinutes > 24 * 60) {
    res.status(400).json({ error: 'Reservation duration must be between 15 minutes and 24 hours.' });
    return;
  }

  const startAt = new Date(startMs).toISOString();
  const endAt = new Date(endMs).toISOString();

  try {
    const createdId = db.transaction(() => {
      expireStaleReservations();

      const slot = db
        .prepare(
          `SELECT s.id, s.label, s.zone_id, z.label AS zone_label, s.manual_status
           FROM slots s JOIN zones z ON z.id = s.zone_id
           WHERE s.id = ?`
        )
        .get(slotId) as
        | {
            id: string;
            label: string;
            zone_id: string;
            zone_label: string;
            manual_status: ManualSlotStatus;
          }
        | undefined;

      if (!slot) {
        throw new Error('SLOT_NOT_FOUND');
      }
      if (slot.manual_status === 'maintenance') {
        throw new Error('SLOT_MAINTENANCE');
      }
      if (slot.manual_status === 'occupied_manual') {
        throw new Error('SLOT_OCCUPIED_MANUAL');
      }

      const overlap = db
        .prepare(
          `SELECT id, start_at, end_at FROM reservations
           WHERE slot_id = ?
             AND status IN ('reserved', 'checked_in')
             AND start_at < ?
             AND end_at > ?
           LIMIT 1`
        )
        .get(slotId, endAt, startAt) as
        | { id: string; start_at: string; end_at: string }
        | undefined;

      if (overlap) {
        const err = new Error('SLOT_OVERLAP');
        (err as Error & { overlapId?: string }).overlapId = overlap.id;
        throw err;
      }

      const resId = generateUniqueReservationId();
      const qrToken = makeQrToken(resId);
      const nowIso = new Date().toISOString();

      db.prepare(
        `INSERT INTO reservations (id, slot_id, user_id, driver_name, vehicle_number, vehicle_type, start_at, end_at, status, notes, qr_token, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'reserved', ?, ?, ?)`
      ).run(
        resId,
        slotId,
        req.authUser!.sub,
        driverName,
        vehicleNumber,
        vehicleType,
        startAt,
        endAt,
        notes,
        qrToken,
        nowIso
      );

      db.prepare(
        `UPDATE users SET vehicle_number = ?, vehicle_type = ? WHERE id = ? AND vehicle_number = ''`
      ).run(vehicleNumber, vehicleType, req.authUser!.sub);

      logActivity(
        'reserve',
        'reservation',
        resId,
        driverName,
        req.authUser!.role,
        `Reserved slot ${slot.label} (${slot.zone_label}) for ${vehicleNumber}`
      );

      return resId;
    })();

    const reservation = getReservationById(createdId);
    res.status(201).json({ reservation });
  } catch (err) {
    const code = err instanceof Error ? err.message : '';
    if (code === 'SLOT_NOT_FOUND') {
      res.status(404).json({ error: 'Selected parking slot does not exist.' });
      return;
    }
    if (code === 'SLOT_MAINTENANCE') {
      res.status(409).json({ error: 'This slot is currently closed for maintenance.' });
      return;
    }
    if (code === 'SLOT_OCCUPIED_MANUAL') {
      res.status(409).json({ error: 'This slot is currently marked occupied at the gate.' });
      return;
    }
    if (code === 'SLOT_OVERLAP') {
      res.status(409).json({
        error: 'Double-booking prevented: this slot already has an overlapping reservation in that time window.',
      });
      return;
    }
    res.status(500).json({ error: 'Could not complete reservation. Please try again.' });
  }
});

app.post('/api/reservations/:id/cancel', requireAuth, (req: AuthenticatedRequest, res) => {
  const resId = req.params.id;
  expireStaleReservations();

  const existing = getReservationById(resId);
  if (!existing) {
    res.status(404).json({ error: 'Reservation not found.' });
    return;
  }

  const isAttendant = req.authUser!.role === 'attendant';
  if (!isAttendant && existing.userId !== req.authUser!.sub) {
    res.status(403).json({ error: 'You can only cancel your own reservations.' });
    return;
  }

  if (existing.status !== 'reserved') {
    res.status(409).json({
      error: `Only upcoming reserved bookings can be cancelled (current status: ${existing.status}).`,
    });
    return;
  }

  db.prepare(`UPDATE reservations SET status = 'cancelled' WHERE id = ?`).run(resId);
  logActivity(
    'cancel',
    'reservation',
    resId,
    req.authUser!.name,
    req.authUser!.role,
    `Cancelled reservation ${resId} and released slot ${existing.slotLabel}`
  );

  res.json({ reservation: getReservationById(resId) });
});

app.post('/api/reservations/:id/release', requireAuth, (req: AuthenticatedRequest, res) => {
  const resId = req.params.id;
  expireStaleReservations();

  const existing = getReservationById(resId);
  if (!existing) {
    res.status(404).json({ error: 'Reservation not found.' });
    return;
  }

  const isAttendant = req.authUser!.role === 'attendant';
  if (!isAttendant && existing.userId !== req.authUser!.sub) {
    res.status(403).json({ error: 'You can only release your own reservations.' });
    return;
  }

  if (existing.status !== 'reserved' && existing.status !== 'checked_in') {
    res.status(409).json({
      error: `Reservation ${resId} is already ${existing.status} and cannot be released.`,
    });
    return;
  }

  const nowIso = new Date().toISOString();
  db.transaction(() => {
    if (existing.status === 'checked_in') {
      const clampedEnd = Date.parse(existing.endAt) > Date.now() ? nowIso : existing.endAt;
      db.prepare(`UPDATE reservations SET status = 'completed', end_at = ? WHERE id = ?`).run(
        clampedEnd,
        resId
      );
      db.prepare(
        `UPDATE visits SET exited_at = COALESCE(exited_at, ?), checked_out_by = COALESCE(checked_out_by, ?) WHERE reservation_id = ?`
      ).run(nowIso, req.authUser!.name, resId);
    } else {
      db.prepare(`UPDATE reservations SET status = 'cancelled' WHERE id = ?`).run(resId);
    }

    logActivity(
      'release',
      'reservation',
      resId,
      req.authUser!.name,
      req.authUser!.role,
      `Released slot ${existing.slotLabel} (${existing.vehicleNumber}) — slot is now available`
    );
  })();

  res.json({ reservation: getReservationById(resId) });
});

app.post('/api/reservations/verify-qr', requireAuth, requireRole('attendant'), (req: AuthenticatedRequest, res) => {
  const qrPayloadRaw = typeof req.body?.qrPayload === 'string' ? req.body.qrPayload.trim() : '';
  const manualIdRaw =
    typeof req.body?.reservationId === 'string' ? req.body.reservationId.trim().toUpperCase() : '';

  if (!qrPayloadRaw && !manualIdRaw) {
    res.status(400).json({ error: 'Provide either a scanned QR code payload or a reservation ID.' });
    return;
  }

  expireStaleReservations();

  let reservation: ReturnType<typeof getReservationById> = null;
  let method: 'qr_token' | 'manual_id' = 'manual_id';

  if (qrPayloadRaw) {
    method = 'qr_token';
    let tokenCandidate = qrPayloadRaw;
    if (qrPayloadRaw.startsWith('{')) {
      try {
        const parsed = JSON.parse(qrPayloadRaw) as { qrToken?: string; token?: string };
        tokenCandidate = (parsed.qrToken || parsed.token || '').trim();
      } catch {
        res.status(400).json({ error: 'Malformed QR payload.' });
        return;
      }
    }

    const parts = tokenCandidate.split('.');
    if (parts.length !== 3 || parts[0] !== 'CPQR' || !parts[1] || !parts[2]) {
      res.status(400).json({ error: 'Unrecognized QR format. Expected a CampusPark reservation pass.' });
      return;
    }

    const candidateRes = getReservationById(parts[1]);
    if (!candidateRes || !timingSafeEqualStrings(tokenCandidate, candidateRes.qrToken)) {
      res.status(404).json({ error: 'Invalid or forged QR reservation pass. Verification failed.' });
      return;
    }
    reservation = candidateRes;
  } else {
    reservation = getReservationById(manualIdRaw);
    if (!reservation) {
      res.status(404).json({ error: `No reservation found with ID "${manualIdRaw}".` });
      return;
    }
  }

  const canCheckIn = reservation.status === 'reserved';
  const canCheckOut = reservation.status === 'checked_in';

  let statusMessage = '';
  switch (reservation.status) {
    case 'reserved':
      statusMessage =
        'Verified valid reservation pass. Confirm vehicle plate and click Check In to record gate entry.';
      break;
    case 'checked_in':
      statusMessage =
        'Vehicle is already checked in. Duplicate check-in is blocked; use Check Out when departing.';
      break;
    case 'completed':
      statusMessage = 'This parking visit has already been completed and checked out.';
      break;
    case 'cancelled':
      statusMessage = 'This reservation was cancelled and cannot be used for check-in.';
      break;
    case 'expired':
      statusMessage = 'This reservation has expired and cannot be checked in.';
      break;
  }

  res.json({
    verified: true,
    method,
    reservation,
    canCheckIn,
    canCheckOut,
    statusMessage,
  });
});

app.post('/api/reservations/:id/check-in', requireAuth, requireRole('attendant'), (req: AuthenticatedRequest, res) => {
  const resId = req.params.id;
  const suppliedQrToken = typeof req.body?.qrToken === 'string' ? req.body.qrToken.trim() : '';

  try {
    db.transaction(() => {
      expireStaleReservations();

      const existing = getReservationById(resId);
      if (!existing) {
        throw new Error('NOT_FOUND');
      }
      if (suppliedQrToken && !timingSafeEqualStrings(suppliedQrToken, existing.qrToken)) {
        throw new Error('INVALID_QR_TOKEN');
      }
      if (existing.status === 'checked_in') {
        throw new Error('ALREADY_CHECKED_IN');
      }
      if (existing.status !== 'reserved') {
        throw new Error(`INVALID_STATUS:${existing.status}`);
      }

      const nowIso = new Date().toISOString();
      const updateResult = db
        .prepare(`UPDATE reservations SET status = 'checked_in' WHERE id = ? AND status = 'reserved'`)
        .run(resId);

      if (updateResult.changes !== 1) {
        throw new Error('CONCURRENT_MODIFICATION');
      }

      db.prepare(
        `INSERT INTO visits (reservation_id, entered_at, exited_at, checked_in_by, checked_out_by)
         VALUES (?, ?, NULL, ?, NULL)
         ON CONFLICT(reservation_id) DO UPDATE SET entered_at = excluded.entered_at, exited_at = NULL, checked_in_by = excluded.checked_in_by`
      ).run(resId, nowIso, req.authUser!.name);

      logActivity(
        'check_in',
        'reservation',
        resId,
        req.authUser!.name,
        'attendant',
        `Checked in ${existing.vehicleNumber} at slot ${existing.slotLabel}`
      );
    })();

    res.json({ reservation: getReservationById(resId) });
  } catch (err) {
    const code = err instanceof Error ? err.message : '';
    if (code === 'NOT_FOUND') {
      res.status(404).json({ error: 'Reservation not found.' });
      return;
    }
    if (code === 'INVALID_QR_TOKEN') {
      res.status(403).json({ error: 'QR verification token mismatch. Check-in rejected.' });
      return;
    }
    if (code === 'ALREADY_CHECKED_IN') {
      res.status(409).json({
        error: `Duplicate check-in prevented: reservation ${resId} is already checked in.`,
      });
      return;
    }
    if (code.startsWith('INVALID_STATUS:')) {
      const status = code.split(':')[1];
      res.status(409).json({
        error: `Cannot check in reservation ${resId} because its status is "${status}".`,
      });
      return;
    }
    res.status(409).json({ error: 'Check-in could not be completed because the reservation state changed.' });
  }
});

app.post('/api/reservations/:id/check-out', requireAuth, requireRole('attendant'), (req: AuthenticatedRequest, res) => {
  const resId = req.params.id;

  try {
    db.transaction(() => {
      expireStaleReservations();

      const existing = getReservationById(resId);
      if (!existing) {
        throw new Error('NOT_FOUND');
      }
      if (existing.status !== 'checked_in') {
        throw new Error(`INVALID_STATUS:${existing.status}`);
      }

      const nowIso = new Date().toISOString();
      const clampedEnd = Date.parse(existing.endAt) > Date.now() ? nowIso : existing.endAt;

      const updateResult = db
        .prepare(
          `UPDATE reservations SET status = 'completed', end_at = ? WHERE id = ? AND status = 'checked_in'`
        )
        .run(clampedEnd, resId);

      if (updateResult.changes !== 1) {
        throw new Error('CONCURRENT_MODIFICATION');
      }

      db.prepare(
        `UPDATE visits SET exited_at = ?, checked_out_by = ? WHERE reservation_id = ?`
      ).run(nowIso, req.authUser!.name, resId);

      logActivity(
        'check_out',
        'reservation',
        resId,
        req.authUser!.name,
        'attendant',
        `Checked out ${existing.vehicleNumber} from slot ${existing.slotLabel} (slot available)`
      );
    })();

    res.json({ reservation: getReservationById(resId) });
  } catch (err) {
    const code = err instanceof Error ? err.message : '';
    if (code === 'NOT_FOUND') {
      res.status(404).json({ error: 'Reservation not found.' });
      return;
    }
    if (code.startsWith('INVALID_STATUS:')) {
      const status = code.split(':')[1];
      res.status(409).json({
        error: `Cannot check out reservation ${resId} because it is not currently checked in (status: ${status}).`,
      });
      return;
    }
    res.status(409).json({ error: 'Check-out could not be completed because the reservation state changed.' });
  }
});

app.get('/api/activity', requireAuth, requireRole('attendant'), (_req, res) => {
  expireStaleReservations();
  const rows = db
    .prepare(
      `SELECT id, action, entity_type, entity_id, actor_name, actor_role, summary, created_at
       FROM activity_logs ORDER BY id DESC LIMIT 40`
    )
    .all() as Array<{
      id: number;
      action: string;
      entity_type: string;
      entity_id: string;
      actor_name: string;
      actor_role: string;
      summary: string;
      created_at: string;
    }>;

  res.json({
    activity: rows.map((r) => ({
      id: r.id,
      action: r.action,
      entityType: r.entity_type,
      entityId: r.entity_id,
      actorName: r.actor_name,
      actorRole: r.actor_role,
      summary: r.summary,
      createdAt: r.created_at,
    })),
  });
});

// ---------------------------------------------------------------------------
// AI-Assisted Parking Recommendation Route
// ---------------------------------------------------------------------------

app.post('/api/ai/recommend', async (req, res) => {
  const zoneId = typeof req.body?.zoneId === 'string' ? req.body.zoneId.trim() : 'zone-a';
  const vehicleType =
    typeof req.body?.vehicleType === 'string' && req.body.vehicleType.trim()
      ? req.body.vehicleType.trim()
      : 'Sedan';
  const startAtRaw = typeof req.body?.startAt === 'string' ? req.body.startAt : '';
  const endAtRaw = typeof req.body?.endAt === 'string' ? req.body.endAt : '';

  const startMs = Date.parse(startAtRaw);
  const endMs = Date.parse(endAtRaw);
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || startMs >= endMs) {
    res.status(400).json({ error: 'Please select a valid date and time range before requesting AI suggestions.' });
    return;
  }

  try {
    const startAt = new Date(startMs).toISOString();
    const endAt = new Date(endMs).toISOString();
    const zones = getAllZones();
    const allWindowAvailability = getWindowAvailability(startAt, endAt);

    const recommendation = await generateParkingRecommendation({
      requestedZoneId: zoneId,
      vehicleType,
      startAt,
      endAt,
      zones,
      allWindowAvailability,
    });

    res.json({ recommendation });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'AI recommendation service unavailable.';
    console.error('Gemini recommendation error:', msg);
    res.status(502).json({
      error: `AI slot assistant could not generate a recommendation: ${msg}`,
    });
  }
});

app.post('/api/ai/chat', optionalAuth, async (req: AuthenticatedRequest, res) => {
  const rawMessages = Array.isArray(req.body?.messages) ? req.body.messages : [];
  const sanitizedMessages: Array<{ role: 'user' | 'assistant'; text: string }> = [];

  for (const item of rawMessages.slice(-12)) {
    if (!item || typeof item !== 'object') continue;
    const role = item.role === 'assistant' ? 'assistant' : item.role === 'user' ? 'user' : null;
    const text = typeof item.text === 'string' ? item.text.trim().slice(0, 1200) : '';
    if (role && text) {
      sanitizedMessages.push({ role, text });
    }
  }

  if (
    sanitizedMessages.length === 0 ||
    sanitizedMessages[sanitizedMessages.length - 1].role !== 'user'
  ) {
    res.status(400).json({ error: 'Please enter a valid question for the Parking Assistant.' });
    return;
  }

  const rawZone =
    typeof req.body?.preferences?.zoneId === 'string'
      ? req.body.preferences.zoneId.trim()
      : undefined;
  const rawVehicleType =
    typeof req.body?.preferences?.vehicleType === 'string'
      ? req.body.preferences.vehicleType.trim().slice(0, 30)
      : undefined;
  const rawTzOffset = req.body?.preferences?.tzOffsetMinutes;
  const tzOffsetMinutes =
    typeof rawTzOffset === 'number' && Number.isFinite(rawTzOffset) && Math.abs(rawTzOffset) <= 840
      ? Math.trunc(rawTzOffset)
      : 0;

  let authUser: {
    id: string;
    name: string;
    role: string;
    vehicleType: string;
    vehicleNumber: string;
  } | null = null;

  if (req.authUser?.sub) {
    const userRow = db
      .prepare('SELECT id, name, role, vehicle_type, vehicle_number FROM users WHERE id = ?')
      .get(req.authUser.sub) as
      | {
          id: string;
          name: string;
          role: string;
          vehicle_type: string;
          vehicle_number: string;
        }
      | undefined;
    if (userRow) {
      authUser = {
        id: userRow.id,
        name: userRow.name,
        role: userRow.role,
        vehicleType: userRow.vehicle_type,
        vehicleNumber: userRow.vehicle_number,
      };
    }
  }

  try {
    const result = await runParkingAssistantChat({
      messages: sanitizedMessages,
      authUser,
      preferences: {
        zoneId: rawZone && rawZone !== 'all' ? rawZone : undefined,
        vehicleType: rawVehicleType || undefined,
        tzOffsetMinutes,
      },
    });
    res.json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'AI assistant service unavailable.';
    console.error('Gemini assistant chat error:', msg);
    res.status(502).json({
      error: `Parking Assistant could not complete your request: ${msg}`,
    });
  }
});

// ---------------------------------------------------------------------------
// Server Startup (Vite Dev Middleware or Production Static Bundle)
// ---------------------------------------------------------------------------

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production' && fs.existsSync(path.resolve(process.cwd(), 'dist'));

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`CampusPark server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
