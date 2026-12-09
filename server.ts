import 'dotenv/config';
import express, { type Response as ExpressResponse } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import {
  type AnalyticsQueryOptions,
  buildAnalyticsCsvReport,
  createNotification,
  createZone,
  db,
  expireStaleReservations,
  getAllZones,
  getAnalyticsData,
  getNotificationsForUser,
  getParkingOverview,
  getWindowAvailability,
  initDatabase,
  isVehicleCompatibleWithSlot,
  listAllUsers,
  listAllVisits,
  logActivity,
  makeQrToken,
  mapReservationRows,
  markNotificationsRead,
  syncZoneTotalSlots,
  updateUserRole,
  updateZone,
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
import { isSupabaseConfigured } from './server/supabase.ts';
import {
  BackendHttpError,
  sbCancelReservation,
  sbChangePassword,
  sbCheckIn,
  sbCheckOut,
  sbClaimPrivilegedAccount,
  sbCreateReservation,
  sbCreateSlot,
  sbCreateZone,
  sbDeleteSlot,
  sbDemoDriverLogin,
  sbGetActivityLogs,
  sbGetAnalyticsData,
  sbGetNotifications,
  sbGetParkingOverview,
  sbGetPrivilegedStatus,
  sbGetReservationsForUser,
  sbGetWindowAvailability,
  sbGetZones,
  sbListUsers,
  sbListVisits,
  sbLoginPrivilegedAccount,
  sbLoginWithPassword,
  sbMarkNotificationsRead,
  sbRegisterDriver,
  sbReleaseReservation,
  sbResetPassword,
  sbSearchReservations,
  sbSubscribeRealtime,
  sbUpdateProfile,
  sbUpdateSlot,
  sbUpdateUserRole,
  sbUpdateZone,
  sbVerifyQr,
} from './server/supabase-backend.ts';
import type { ManualSlotStatus, SlotType, UserProfile, UserRole } from './src/types/parking.ts';

function handleRouteError(res: ExpressResponse, err: unknown, fallbackMessage: string) {
  if (err instanceof BackendHttpError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  const msg = err instanceof Error && err.message ? err.message : fallbackMessage;
  res.status(500).json({ error: msg });
}

const PORT = 3000;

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
    r.cancelled_at,
    v.entered_at,
    v.exited_at,
    v.checked_in_by,
    v.checked_out_by
  FROM reservations r
  JOIN slots s ON s.id = r.slot_id
  JOIN zones z ON z.id = s.zone_id
  LEFT JOIN visits v ON v.reservation_id = r.id
`;

interface DbUserRow {
  id: string;
  name: string;
  email: string;
  password_hash?: string | null;
  role: UserRole;
  vehicle_number: string;
  vehicle_type: string;
  student_id?: string;
  phone?: string;
}

function toUserProfile(row: DbUserRow): UserProfile {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    vehicleNumber: row.vehicle_number,
    vehicleType: row.vehicle_type,
    studentId: row.student_id ?? '',
    phone: row.phone ?? '',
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

const VALID_SLOT_TYPES: SlotType[] = ['standard', 'ev', 'accessible', 'compact'];
const VALID_MANUAL_STATUSES: ManualSlotStatus[] = ['auto', 'occupied_manual', 'maintenance'];
const VALID_USER_ROLES: UserRole[] = ['driver', 'attendant', 'admin'];

export function createApp() {
  const useSupabase = isSupabaseConfigured();
  if (!useSupabase) {
    initDatabase();
  }

  const app = express() as express.Express & { cleanup?: () => void };
  app.use(express.json({ limit: '1mb' }));

  // -------------------------------------------------------------------------
  // Real-Time Server-Sent Events (SSE) Broadcaster + Supabase Realtime Bridge
  // -------------------------------------------------------------------------
  const sseClients = new Set<ExpressResponse>();

  function broadcastParkingEvent(type: string, entityId = '') {
    const payload = JSON.stringify({
      type,
      entityId,
      timestamp: new Date().toISOString(),
    });
    const frame = `event: parking_updated\ndata: ${payload}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(frame);
      } catch {
        sseClients.delete(client);
      }
    }
  }

  const unsubscribeRealtime = useSupabase
    ? sbSubscribeRealtime((type, entityId) => broadcastParkingEvent(type, entityId))
    : () => {};

  app.cleanup = () => {
    unsubscribeRealtime();
    for (const client of sseClients) {
      try {
        client.end();
      } catch {
        // ignore
      }
    }
    sseClients.clear();
  };

  app.get('/api/backend/status', (_req, res) => {
    res.json({
      engine: isSupabaseConfigured() ? 'supabase' : 'sqlite',
      supabaseConfigured: isSupabaseConfigured(),
    });
  });

  app.get('/api/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    res.write(
      `event: connected\ndata: ${JSON.stringify({ timestamp: new Date().toISOString() })}\n\n`
    );
    sseClients.add(res);

    const heartbeat = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(heartbeat);
        sseClients.delete(res);
      }
    }, 25_000);
    heartbeat.unref?.();

    req.on('close', () => {
      clearInterval(heartbeat);
      sseClients.delete(res);
    });
  });

  // -------------------------------------------------------------------------
  // Auth & Profile Routes
  // -------------------------------------------------------------------------

  app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
    if (isSupabaseConfigured()) {
      if (!req.authProfile) {
        res.status(401).json({ error: 'Account not found.' });
        return;
      }
      res.json({ user: req.authProfile });
      return;
    }

    const userRow = db
      .prepare(
        'SELECT id, name, email, role, vehicle_number, vehicle_type, student_id, phone FROM users WHERE id = ?'
      )
      .get(req.authUser!.sub) as DbUserRow | undefined;

    if (!userRow) {
      res.status(401).json({ error: 'Account not found.' });
      return;
    }
    res.json({ user: toUserProfile(userRow) });
  });

  app.patch('/api/auth/profile', requireAuth, async (req: AuthenticatedRequest, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const vehicleNumber =
      typeof req.body?.vehicleNumber === 'string'
        ? req.body.vehicleNumber.trim().toUpperCase()
        : '';
    const vehicleType =
      typeof req.body?.vehicleType === 'string' && req.body.vehicleType.trim()
        ? req.body.vehicleType.trim()
        : 'Sedan';
    const studentId =
      typeof req.body?.studentId === 'string' ? req.body.studentId.trim().slice(0, 40) : '';
    const phone =
      typeof req.body?.phone === 'string' ? req.body.phone.trim().slice(0, 30) : '';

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

    if (isSupabaseConfigured()) {
      try {
        const user = await sbUpdateProfile(req.authUser!.sub, {
          name,
          vehicleNumber,
          vehicleType,
          studentId,
          phone,
        });
        res.json({ user });
      } catch (err) {
        handleRouteError(res, err, 'Failed to update profile.');
      }
      return;
    }

    // Role is intentionally never updated from /api/auth/profile
    db.prepare(
      `UPDATE users SET name = ?, vehicle_number = ?, vehicle_type = ?, student_id = ?, phone = ? WHERE id = ?`
    ).run(name, vehicleNumber, vehicleType, studentId, phone, req.authUser!.sub);

    const updated = db
      .prepare(
        'SELECT id, name, email, role, vehicle_number, vehicle_type, student_id, phone FROM users WHERE id = ?'
      )
      .get(req.authUser!.sub) as DbUserRow;

    res.json({ user: toUserProfile(updated) });
  });

  app.post('/api/auth/change-password', requireAuth, async (req: AuthenticatedRequest, res) => {
    const currentPassword =
      typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
    const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';

    if (newPassword.length < 8) {
      res.status(400).json({ error: 'New password must be at least 8 characters long.' });
      return;
    }

    if (isSupabaseConfigured()) {
      try {
        const result = await sbChangePassword(
          req.authUser!.sub,
          req.authUser!.email,
          currentPassword,
          newPassword
        );
        res.json(result);
      } catch (err) {
        handleRouteError(res, err, 'Failed to update password.');
      }
      return;
    }

    const row = db
      .prepare('SELECT id, password_hash FROM users WHERE id = ?')
      .get(req.authUser!.sub) as { id: string; password_hash: string | null } | undefined;

    if (!row) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }

    if (row.password_hash && !verifyPassword(currentPassword, row.password_hash)) {
      res.status(401).json({ error: 'Current password is incorrect.' });
      return;
    }

    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(
      hashPassword(newPassword),
      row.id
    );

    res.json({ updated: true });
  });

  app.post('/api/auth/register', async (req, res) => {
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
    const studentId =
      typeof req.body?.studentId === 'string' ? req.body.studentId.trim().slice(0, 40) : '';
    const phone =
      typeof req.body?.phone === 'string' ? req.body.phone.trim().slice(0, 30) : '';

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
    if (vehicleNumber && !/^[A-Z0-9- ]{4,20}$/.test(vehicleNumber)) {
      res.status(400).json({
        error: 'Vehicle plate must be 4-20 alphanumeric characters or hyphens.',
      });
      return;
    }

    if (isSupabaseConfigured()) {
      try {
        const result = await sbRegisterDriver({
          name,
          email,
          password,
          vehicleNumber,
          vehicleType,
          studentId,
          phone,
        });
        res.status(201).json(result);
      } catch (err) {
        handleRouteError(res, err, 'Unable to create driver account.');
      }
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

    // Server-enforced: public self-registration always assigns 'driver' role
    db.prepare(
      `INSERT INTO users (id, name, email, password_hash, role, vehicle_number, vehicle_type, student_id, phone, is_sample, created_at)
       VALUES (?, ?, ?, ?, 'driver', ?, ?, ?, ?, 0, ?)`
    ).run(id, name, email, passwordHash, vehicleNumber, vehicleType, studentId, phone, nowIso);

    const user: UserProfile = {
      id,
      name,
      email,
      role: 'driver',
      vehicleNumber,
      vehicleType,
      studentId,
      phone,
    };
    const token = signSessionToken(user);
    res.status(201).json({ token, user });
  });

  app.post('/api/auth/login', async (req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!email || !password) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }

    if (isSupabaseConfigured()) {
      try {
        const result = await sbLoginWithPassword(email, password);
        res.json(result);
      } catch (err) {
        handleRouteError(res, err, 'Invalid email or password.');
      }
      return;
    }

    const row = db
      .prepare(
        'SELECT id, name, email, password_hash, role, vehicle_number, vehicle_type, student_id, phone FROM users WHERE email = ?'
      )
      .get(email) as DbUserRow | undefined;

    if (!row || !verifyPassword(password, row.password_hash ?? null)) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const user = toUserProfile(row);
    const token = signSessionToken(user);
    res.json({ token, user });
  });

  app.post('/api/auth/reset-password', async (req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      res.status(400).json({ error: 'Please enter a valid email address.' });
      return;
    }

    if (!isSupabaseConfigured()) {
      res.status(400).json({
        error:
          'Password reset emails require Supabase Auth configuration. Signed-in users can update passwords in Settings.',
      });
      return;
    }

    try {
      const result = await sbResetPassword(email);
      res.json(result);
    } catch (err) {
      handleRouteError(res, err, 'Unable to send password reset email.');
    }
  });

  app.post('/api/auth/demo-driver', async (_req, res) => {
    if (isSupabaseConfigured()) {
      try {
        const result = await sbDemoDriverLogin();
        res.json(result);
      } catch (err) {
        handleRouteError(res, err, 'Demo driver profile is unavailable.');
      }
      return;
    }

    const row = db
      .prepare(
        `SELECT id, name, email, role, vehicle_number, vehicle_type, student_id, phone
         FROM users WHERE id = 'usr-demo-driver' AND role = 'driver'`
      )
      .get() as DbUserRow | undefined;

    if (!row) {
      res.status(404).json({ error: 'Demo driver profile is unavailable.' });
      return;
    }

    const user = toUserProfile(row);
    const token = signSessionToken(user);
    res.json({ token, user });
  });

  app.get('/api/auth/attendant/status', async (_req, res) => {
    if (isSupabaseConfigured()) {
      try {
        const status = await sbGetPrivilegedStatus('attendant');
        res.json({
          hasPasscodeEnv: status.hasPasscodeEnv,
          hasClaimedAttendant: status.hasClaimed,
        });
      } catch (err) {
        handleRouteError(res, err, 'Unable to check attendant status.');
      }
      return;
    }

    const hasPasscodeEnv = Boolean(process.env.ATTENDANT_PASSCODE?.trim());
    const row = db
      .prepare(`SELECT COUNT(*) AS count FROM users WHERE role = 'attendant' AND password_hash IS NOT NULL`)
      .get() as { count: number };
    res.json({
      hasPasscodeEnv,
      hasClaimedAttendant: row.count > 0,
    });
  });

  app.post('/api/auth/attendant/claim', async (req, res) => {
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

    if (isSupabaseConfigured()) {
      try {
        const result = await sbClaimPrivilegedAccount('attendant', name, email, password);
        res.status(201).json(result);
      } catch (err) {
        handleRouteError(res, err, 'Failed to initialize attendant account.');
      }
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
          studentId: '',
          phone: '',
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

  app.post('/api/auth/attendant/login', async (req, res) => {
    const envPasscode = process.env.ATTENDANT_PASSCODE?.trim();
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (isSupabaseConfigured()) {
      try {
        const result = await sbLoginPrivilegedAccount('attendant', { passcode, email, password });
        res.json(result);
      } catch (err) {
        handleRouteError(res, err, 'Invalid attendant credentials.');
      }
      return;
    }

    if (envPasscode) {
      if (!passcode || !timingSafeEqualStrings(passcode, envPasscode)) {
        res.status(401).json({ error: 'Invalid attendant passcode.' });
        return;
      }

      let attendantRow = db
        .prepare(
          `SELECT id, name, email, role, vehicle_number, vehicle_type, student_id, phone FROM users WHERE id = 'att-env-operator'`
        )
        .get() as DbUserRow | undefined;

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
        `SELECT id, name, email, password_hash, role, vehicle_number, vehicle_type, student_id, phone
         FROM users WHERE email = ? AND role = 'attendant'`
      )
      .get(email) as DbUserRow | undefined;

    if (!row || !verifyPassword(password, row.password_hash ?? null)) {
      res.status(401).json({ error: 'Invalid attendant credentials.' });
      return;
    }

    const user = toUserProfile(row);
    const token = signSessionToken(user);
    res.json({ token, user });
  });

  app.get('/api/auth/admin/status', async (_req, res) => {
    if (isSupabaseConfigured()) {
      try {
        const status = await sbGetPrivilegedStatus('admin');
        res.json({
          hasPasscodeEnv: status.hasPasscodeEnv,
          hasClaimedAdmin: status.hasClaimed,
        });
      } catch (err) {
        handleRouteError(res, err, 'Unable to check admin status.');
      }
      return;
    }

    const hasPasscodeEnv = Boolean(process.env.ADMIN_PASSCODE?.trim());
    const row = db
      .prepare(`SELECT COUNT(*) AS count FROM users WHERE role = 'admin' AND password_hash IS NOT NULL`)
      .get() as { count: number };
    res.json({
      hasPasscodeEnv,
      hasClaimedAdmin: row.count > 0,
    });
  });

  app.post('/api/auth/admin/claim', async (req, res) => {
    const envPasscode = process.env.ADMIN_PASSCODE?.trim();
    if (envPasscode) {
      res.status(403).json({
        error: 'Admin access is governed by the configured ADMIN_PASSCODE secret.',
      });
      return;
    }

    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (name.length < 2 || name.length > 80) {
      res.status(400).json({ error: 'Please provide an administrator name (2-80 characters).' });
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      res.status(400).json({ error: 'Please provide a valid administrator email.' });
      return;
    }
    if (password.length < 8) {
      res.status(400).json({ error: 'Administrator password must be at least 8 characters.' });
      return;
    }

    if (isSupabaseConfigured()) {
      try {
        const result = await sbClaimPrivilegedAccount('admin', name, email, password);
        res.status(201).json(result);
      } catch (err) {
        handleRouteError(res, err, 'Failed to initialize administrator account.');
      }
      return;
    }

    try {
      const claimedUser = db.transaction(() => {
        const existingAdmin = db
          .prepare(`SELECT id FROM users WHERE role = 'admin' AND password_hash IS NOT NULL LIMIT 1`)
          .get();
        if (existingAdmin) {
          throw new Error('ALREADY_CLAIMED');
        }
        const emailTaken = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
        if (emailTaken) {
          throw new Error('EMAIL_TAKEN');
        }

        const id = `adm-${crypto.randomUUID().slice(0, 8)}`;
        const nowIso = new Date().toISOString();
        db.prepare(
          `INSERT INTO users (id, name, email, password_hash, role, vehicle_number, vehicle_type, is_sample, created_at)
           VALUES (?, ?, ?, ?, 'admin', '', 'Sedan', 0, ?)`
        ).run(id, name, email, hashPassword(password), nowIso);

        return {
          id,
          name,
          email,
          role: 'admin' as const,
          vehicleNumber: '',
          vehicleType: 'Sedan',
          studentId: '',
          phone: '',
        };
      })();

      logActivity(
        'admin_claim',
        'user',
        claimedUser.id,
        claimedUser.name,
        'admin',
        `Initialized primary campus administrator credentials (${claimedUser.email})`
      );

      const token = signSessionToken(claimedUser);
      res.status(201).json({ token, user: claimedUser });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'ALREADY_CLAIMED') {
        res.status(409).json({
          error: 'An administrator account has already been claimed. Please sign in with admin credentials.',
        });
        return;
      }
      if (msg === 'EMAIL_TAKEN') {
        res.status(409).json({ error: 'That email is already registered to another user.' });
        return;
      }
      res.status(500).json({ error: 'Failed to initialize administrator account.' });
    }
  });

  app.post('/api/auth/admin/login', async (req, res) => {
    const envPasscode = process.env.ADMIN_PASSCODE?.trim();
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (isSupabaseConfigured()) {
      try {
        const result = await sbLoginPrivilegedAccount('admin', { passcode, email, password });
        res.json(result);
      } catch (err) {
        handleRouteError(res, err, 'Invalid administrator credentials.');
      }
      return;
    }

    if (envPasscode) {
      if (!passcode || !timingSafeEqualStrings(passcode, envPasscode)) {
        res.status(401).json({ error: 'Invalid administrator passcode.' });
        return;
      }

      let adminRow = db
        .prepare(
          `SELECT id, name, email, role, vehicle_number, vehicle_type, student_id, phone FROM users WHERE id = 'adm-env-operator'`
        )
        .get() as DbUserRow | undefined;

      if (!adminRow) {
        const nowIso = new Date().toISOString();
        db.prepare(
          `INSERT INTO users (id, name, email, password_hash, role, vehicle_number, vehicle_type, is_sample, created_at)
           VALUES ('adm-env-operator', 'Campus Parking Admin', 'admin@campus.edu', NULL, 'admin', '', 'Sedan', 0, ?)`
        ).run(nowIso);
        adminRow = {
          id: 'adm-env-operator',
          name: 'Campus Parking Admin',
          email: 'admin@campus.edu',
          role: 'admin',
          vehicle_number: '',
          vehicle_type: 'Sedan',
        };
      }

      const user = toUserProfile(adminRow);
      const token = signSessionToken(user);
      res.json({ token, user });
      return;
    }

    if (!email || !password) {
      res.status(400).json({ error: 'Administrator email and password are required.' });
      return;
    }

    const row = db
      .prepare(
        `SELECT id, name, email, password_hash, role, vehicle_number, vehicle_type, student_id, phone
         FROM users WHERE email = ? AND role = 'admin'`
      )
      .get(email) as DbUserRow | undefined;

    if (!row || !verifyPassword(password, row.password_hash ?? null)) {
      res.status(401).json({ error: 'Invalid administrator credentials.' });
      return;
    }

    const user = toUserProfile(row);
    const token = signSessionToken(user);
    res.json({ token, user });
  });

  // -------------------------------------------------------------------------
  // Parking Overview, Zones & Slots Routes
  // -------------------------------------------------------------------------

  app.get('/api/overview', optionalAuth, async (req: AuthenticatedRequest, res) => {
    const isPrivileged = req.authUser?.role === 'attendant' || req.authUser?.role === 'admin';
    if (isSupabaseConfigured()) {
      try {
        res.json(await sbGetParkingOverview(isPrivileged));
      } catch (err) {
        handleRouteError(res, err, 'Unable to load parking overview.');
      }
      return;
    }
    res.json(getParkingOverview(isPrivileged));
  });

  app.get('/api/zones', async (_req, res) => {
    if (isSupabaseConfigured()) {
      try {
        res.json({ zones: await sbGetZones() });
      } catch (err) {
        handleRouteError(res, err, 'Unable to load parking zones.');
      }
      return;
    }
    res.json({ zones: getAllZones() });
  });

  app.post('/api/zones', requireAuth, requireRole('admin'), async (req: AuthenticatedRequest, res) => {
    const label = typeof req.body?.label === 'string' ? req.body.label.trim() : '';
    const description =
      typeof req.body?.description === 'string' ? req.body.description.trim() : '';
    const distanceLabel =
      typeof req.body?.distanceLabel === 'string' ? req.body.distanceLabel.trim() : '';
    const rawId = typeof req.body?.id === 'string' ? req.body.id.trim().toLowerCase() : '';
    const id =
      rawId ||
      label
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 32);

    if (!id || !label) {
      res.status(400).json({ error: 'Zone name and valid identifier are required.' });
      return;
    }

    if (isSupabaseConfigured()) {
      try {
        const zone = await sbCreateZone(
          { id, label, description, distanceLabel },
          { name: req.authUser!.name, role: req.authUser!.role }
        );
        broadcastParkingEvent('zone_created', id);
        res.status(201).json({ zone });
      } catch (err) {
        handleRouteError(res, err, 'Failed to create zone.');
      }
      return;
    }

    const existing = db.prepare('SELECT id FROM zones WHERE id = ?').get(id);
    if (existing) {
      res.status(409).json({ error: `Zone "${id}" already exists.` });
      return;
    }

    const zone = createZone(id, label, description, distanceLabel);
    logActivity(
      'zone_create',
      'zone',
      id,
      req.authUser!.name,
      req.authUser!.role,
      `Created parking zone ${label}`
    );
    broadcastParkingEvent('zone_created', id);
    res.status(201).json({ zone });
  });

  app.patch('/api/zones/:id', requireAuth, requireRole('admin'), async (req: AuthenticatedRequest, res) => {
    const zoneId = req.params.id;

    if (isSupabaseConfigured()) {
      try {
        const updated = await sbUpdateZone(
          zoneId,
          {
            label: typeof req.body?.label === 'string' ? req.body.label : undefined,
            description:
              typeof req.body?.description === 'string' ? req.body.description : undefined,
            distanceLabel:
              typeof req.body?.distanceLabel === 'string' ? req.body.distanceLabel : undefined,
          },
          { name: req.authUser!.name, role: req.authUser!.role }
        );
        broadcastParkingEvent('zone_updated', zoneId);
        res.json({ zone: updated });
      } catch (err) {
        handleRouteError(res, err, 'Failed to update zone.');
      }
      return;
    }

    const existing = db
      .prepare('SELECT id, label, description, distance_label FROM zones WHERE id = ?')
      .get(zoneId) as
      | { id: string; label: string; description: string; distance_label: string }
      | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Parking zone not found.' });
      return;
    }

    const label =
      typeof req.body?.label === 'string' && req.body.label.trim()
        ? req.body.label.trim()
        : existing.label;
    const description =
      typeof req.body?.description === 'string'
        ? req.body.description.trim()
        : existing.description;
    const distanceLabel =
      typeof req.body?.distanceLabel === 'string'
        ? req.body.distanceLabel.trim()
        : existing.distance_label;

    const updated = updateZone(zoneId, label, description, distanceLabel);
    logActivity(
      'zone_update',
      'zone',
      zoneId,
      req.authUser!.name,
      req.authUser!.role,
      `Updated parking zone ${label}`
    );
    broadcastParkingEvent('zone_updated', zoneId);
    res.json({ zone: updated });
  });

  app.get('/api/analytics', async (req, res) => {
    const opts = parseAnalyticsQuery(req.query as Record<string, unknown>);
    if (isSupabaseConfigured()) {
      try {
        res.json({ analytics: await sbGetAnalyticsData(opts) });
      } catch (err) {
        handleRouteError(res, err, 'Unable to compute analytics.');
      }
      return;
    }
    res.json({ analytics: getAnalyticsData(opts) });
  });

  app.get('/api/analytics/export', async (req, res) => {
    const opts = parseAnalyticsQuery(req.query as Record<string, unknown>);
    try {
      const analytics = isSupabaseConfigured()
        ? await sbGetAnalyticsData(opts)
        : getAnalyticsData(opts);
      const csv = buildAnalyticsCsvReport(analytics);
      const safeStart = analytics.filters.startDate.replace(/[^0-9-]/g, '');
      const safeEnd = analytics.filters.endDate.replace(/[^0-9-]/g, '');
      const safeZone = analytics.filters.zoneId.replace(/[^a-zA-Z0-9-]/g, '');
      const filename = `campuspark-analytics-${safeStart}-to-${safeEnd}-${safeZone}.csv`;

      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.send(csv);
    } catch (err) {
      handleRouteError(res, err, 'Unable to export analytics report.');
    }
  });

  app.get('/api/notifications', optionalAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const notifications = isSupabaseConfigured()
        ? await sbGetNotifications(req.authUser?.sub ?? null, req.authUser?.role ?? null)
        : getNotificationsForUser(req.authUser?.sub ?? null, req.authUser?.role ?? null);
      res.json({
        notifications,
        unreadCount: notifications.filter((n) => n.unread).length,
      });
    } catch (err) {
      handleRouteError(res, err, 'Unable to fetch notifications.');
    }
  });

  app.post('/api/notifications/read', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const readAt = isSupabaseConfigured()
        ? await sbMarkNotificationsRead(req.authUser!.sub)
        : markNotificationsRead(req.authUser!.sub);
      res.json({ readAt });
    } catch (err) {
      handleRouteError(res, err, 'Unable to mark notifications read.');
    }
  });

  app.get('/api/slots/availability', async (req, res) => {
    const startAt = typeof req.query.startAt === 'string' ? req.query.startAt : '';
    const endAt = typeof req.query.endAt === 'string' ? req.query.endAt : '';
    const zoneId =
      typeof req.query.zoneId === 'string' && req.query.zoneId.trim()
        ? req.query.zoneId.trim()
        : undefined;
    const vehicleType =
      typeof req.query.vehicleType === 'string' && req.query.vehicleType.trim()
        ? req.query.vehicleType.trim()
        : undefined;

    const startMs = Date.parse(startAt);
    const endMs = Date.parse(endAt);

    if (Number.isNaN(startMs) || Number.isNaN(endMs) || startMs >= endMs) {
      res
        .status(400)
        .json({ error: 'Valid startAt and endAt ISO timestamps (startAt < endAt) are required.' });
      return;
    }

    const startIso = new Date(startMs).toISOString();
    const endIso = new Date(endMs).toISOString();

    try {
      const slots = isSupabaseConfigured()
        ? await sbGetWindowAvailability(startIso, endIso, zoneId, vehicleType)
        : getWindowAvailability(startIso, endIso, zoneId, vehicleType);
      res.json({ slots });
    } catch (err) {
      handleRouteError(res, err, 'Unable to check slot availability.');
    }
  });

  app.post('/api/slots', requireAuth, requireRole('admin'), async (req: AuthenticatedRequest, res) => {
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

    if (isSupabaseConfigured()) {
      try {
        const slot = await sbCreateSlot(
          { zoneId, label, type },
          { name: req.authUser!.name, role: req.authUser!.role }
        );
        broadcastParkingEvent('slot_created', label);
        res.status(201).json({ slot });
      } catch (err) {
        handleRouteError(res, err, 'Failed to create slot.');
      }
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
      `INSERT INTO slots (id, zone_id, label, type, is_active, manual_status) VALUES (?, ?, ?, ?, 1, 'auto')`
    ).run(label, zoneId, label, type);
    syncZoneTotalSlots(zoneId);

    logActivity(
      'slot_create',
      'slot',
      label,
      req.authUser!.name,
      req.authUser!.role,
      `Added new ${type} slot ${label} in ${zone.label}`
    );
    broadcastParkingEvent('slot_created', label);

    res.status(201).json({
      slot: { id: label, zoneId, label, type, isActive: true, manualStatus: 'auto' },
    });
  });

  app.patch('/api/slots/:id', requireAuth, requireRole('admin'), async (req: AuthenticatedRequest, res) => {
    const slotId = req.params.id;
    const reqType = req.body?.type as SlotType | undefined;
    const reqManualStatus = req.body?.manualStatus as ManualSlotStatus | undefined;

    if (reqType !== undefined && !VALID_SLOT_TYPES.includes(reqType)) {
      res.status(400).json({ error: 'Invalid slot type.' });
      return;
    }
    if (reqManualStatus !== undefined && !VALID_MANUAL_STATUSES.includes(reqManualStatus)) {
      res.status(400).json({ error: 'Invalid manual slot status.' });
      return;
    }

    if (isSupabaseConfigured()) {
      try {
        const slot = await sbUpdateSlot(
          slotId,
          {
            type: reqType,
            manualStatus: reqManualStatus,
            zoneId: typeof req.body?.zoneId === 'string' ? req.body.zoneId : undefined,
            isActive: typeof req.body?.isActive === 'boolean' ? req.body.isActive : undefined,
          },
          { name: req.authUser!.name, role: req.authUser!.role },
          req.isSupabaseJwt ? req.accessToken : undefined
        );
        broadcastParkingEvent(slot.isActive ? 'slot_updated' : 'slot_deactivated', slotId);
        res.json({ slot });
      } catch (err) {
        handleRouteError(res, err, 'Failed to update slot.');
      }
      return;
    }

    const existing = db
      .prepare('SELECT id, zone_id, label, type, is_active, manual_status FROM slots WHERE id = ?')
      .get(slotId) as
      | {
          id: string;
          zone_id: string;
          label: string;
          type: SlotType;
          is_active: number;
          manual_status: ManualSlotStatus;
        }
      | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Parking slot not found.' });
      return;
    }

    const nextType = (req.body?.type ?? existing.type) as SlotType;
    const nextManualStatus = (req.body?.manualStatus ?? existing.manual_status) as ManualSlotStatus;
    const nextZoneId =
      typeof req.body?.zoneId === 'string' && req.body.zoneId.trim()
        ? req.body.zoneId.trim()
        : existing.zone_id;
    const nextIsActive =
      typeof req.body?.isActive === 'boolean'
        ? req.body.isActive
          ? 1
          : 0
        : existing.is_active;

    expireStaleReservations();

    if (nextManualStatus !== 'auto' || nextIsActive === 0) {
      const activeVisit = db
        .prepare(`SELECT id FROM reservations WHERE slot_id = ? AND status = 'checked_in' LIMIT 1`)
        .get(slotId) as { id: string } | undefined;
      if (activeVisit) {
        res.status(409).json({
          error: `Slot ${existing.label} currently has a checked-in vehicle (${activeVisit.id}). Check out the vehicle before deactivating or changing slot status.`,
        });
        return;
      }

      if (nextManualStatus === 'maintenance' || nextIsActive === 0) {
        const upcomingRes = db
          .prepare(
            `SELECT id FROM reservations WHERE slot_id = ? AND status = 'reserved' AND end_at > ? LIMIT 1`
          )
          .get(slotId, new Date().toISOString()) as { id: string } | undefined;
        if (upcomingRes) {
          res.status(409).json({
            error: `Slot ${existing.label} has an active or upcoming reservation (${upcomingRes.id}). Cancel or reassign it before deactivating or marking maintenance.`,
          });
          return;
        }
      }
    }

    db.prepare(
      `UPDATE slots SET zone_id = ?, type = ?, is_active = ?, manual_status = ? WHERE id = ?`
    ).run(nextZoneId, nextType, nextIsActive, nextManualStatus, slotId);
    syncZoneTotalSlots();

    logActivity(
      'slot_update',
      'slot',
      slotId,
      req.authUser!.name,
      req.authUser!.role,
      `Updated slot ${existing.label}: active=${Boolean(nextIsActive)}, type=${nextType}, status=${nextManualStatus}`
    );
    broadcastParkingEvent(nextIsActive === 0 ? 'slot_deactivated' : 'slot_updated', slotId);

    res.json({
      slot: {
        id: slotId,
        zoneId: nextZoneId,
        label: existing.label,
        type: nextType,
        isActive: Boolean(nextIsActive),
        manualStatus: nextManualStatus,
      },
    });
  });

  app.delete('/api/slots/:id', requireAuth, requireRole('admin'), async (req: AuthenticatedRequest, res) => {
    const slotId = req.params.id;
    if (isSupabaseConfigured()) {
      try {
        const result = await sbDeleteSlot(slotId, {
          name: req.authUser!.name,
          role: req.authUser!.role,
        });
        broadcastParkingEvent('slot_deleted', slotId);
        res.json(result);
      } catch (err) {
        handleRouteError(res, err, 'Failed to delete slot.');
      }
      return;
    }

    const existing = db.prepare('SELECT id, zone_id, label FROM slots WHERE id = ?').get(slotId) as
      | { id: string; zone_id: string; label: string }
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
    syncZoneTotalSlots(existing.zone_id);
    logActivity(
      'slot_delete',
      'slot',
      slotId,
      req.authUser!.name,
      req.authUser!.role,
      `Removed parking slot ${existing.label}`
    );
    broadcastParkingEvent('slot_deleted', slotId);

    res.json({ deleted: true, id: slotId });
  });

  // -------------------------------------------------------------------------
  // Reservations & Gate Visits Routes
  // -------------------------------------------------------------------------

  app.get('/api/reservations/mine', requireAuth, async (req: AuthenticatedRequest, res) => {
    if (isSupabaseConfigured()) {
      try {
        res.json({ reservations: await sbGetReservationsForUser(req.authUser!.sub) });
      } catch (err) {
        handleRouteError(res, err, 'Unable to load reservations.');
      }
      return;
    }

    expireStaleReservations();
    const rows = db
      .prepare(`${RESERVATION_SELECT_SQL} WHERE r.user_id = ? ORDER BY r.start_at DESC`)
      .all(req.authUser!.sub) as Parameters<typeof mapReservationRows>[0];

    res.json({ reservations: mapReservationRows(rows) });
  });

  app.get(
    '/api/reservations/search',
    requireAuth,
    requireRole('attendant', 'admin'),
    async (req, res) => {
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      const status = typeof req.query.status === 'string' ? req.query.status.trim() : '';

      if (isSupabaseConfigured()) {
        try {
          res.json({ reservations: await sbSearchReservations(q, status) });
        } catch (err) {
          handleRouteError(res, err, 'Unable to search reservations.');
        }
        return;
      }

      expireStaleReservations();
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
    }
  );

  app.post('/api/reservations', requireAuth, async (req: AuthenticatedRequest, res) => {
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
      res
        .status(400)
        .json({ error: 'Slot, driver name, and vehicle registration number are required.' });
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
      res
        .status(400)
        .json({ error: 'Reservation duration must be between 15 minutes and 24 hours.' });
      return;
    }

    const startAt = new Date(startMs).toISOString();
    const endAt = new Date(endMs).toISOString();

    if (isSupabaseConfigured()) {
      try {
        const reservation = await sbCreateReservation(
          {
            userId: req.authUser!.sub,
            role: req.authUser!.role,
            slotId,
            driverName,
            vehicleNumber,
            vehicleType,
            startAt,
            endAt,
            notes,
          },
          req.accessToken ?? '',
          Boolean(req.isSupabaseJwt)
        );
        broadcastParkingEvent('reservation_created', reservation.id);
        res.status(201).json({ reservation });
      } catch (err) {
        handleRouteError(res, err, 'Could not complete reservation. Please try again.');
      }
      return;
    }

    try {
      const createdId = db.transaction(() => {
        expireStaleReservations();

        const slot = db
          .prepare(
            `SELECT s.id, s.label, s.type, s.is_active, s.zone_id, z.label AS zone_label, s.manual_status
             FROM slots s JOIN zones z ON z.id = s.zone_id
             WHERE s.id = ?`
          )
          .get(slotId) as
          | {
              id: string;
              label: string;
              type: SlotType;
              is_active: number;
              zone_id: string;
              zone_label: string;
              manual_status: ManualSlotStatus;
            }
          | undefined;

        if (!slot) {
          throw new Error('SLOT_NOT_FOUND');
        }
        if (slot.is_active === 0) {
          throw new Error('SLOT_INACTIVE');
        }
        if (slot.manual_status === 'maintenance') {
          throw new Error('SLOT_MAINTENANCE');
        }
        if (slot.manual_status === 'occupied_manual') {
          throw new Error('SLOT_OCCUPIED_MANUAL');
        }

        const compat = isVehicleCompatibleWithSlot(slot.type, vehicleType);
        if (!compat.compatible) {
          throw new Error(`INCOMPATIBLE_VEHICLE:${compat.reason}`);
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

        createNotification(
          req.authUser!.sub,
          `Reservation Confirmed · Slot ${slot.label}`,
          `Booked ${slot.label} (${slot.zone_label}) for ${vehicleNumber}. Present code ${resId} at gate arrival.`,
          resId
        );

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
      broadcastParkingEvent('reservation_created', createdId);
      res.status(201).json({ reservation });
    } catch (err) {
      const code = err instanceof Error ? err.message : '';
      if (code === 'SLOT_NOT_FOUND') {
        res.status(404).json({ error: 'Selected parking slot does not exist.' });
        return;
      }
      if (code === 'SLOT_INACTIVE') {
        res.status(409).json({ error: 'This parking slot has been deactivated by administration.' });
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
      if (code.startsWith('INCOMPATIBLE_VEHICLE:')) {
        res.status(400).json({ error: code.slice('INCOMPATIBLE_VEHICLE:'.length) });
        return;
      }
      if (code === 'SLOT_OVERLAP') {
        res.status(409).json({
          error:
            'Double-booking prevented: this slot already has an overlapping reservation in that time window.',
        });
        return;
      }
      res.status(500).json({ error: 'Could not complete reservation. Please try again.' });
    }
  });

  app.post('/api/reservations/:id/cancel', requireAuth, async (req: AuthenticatedRequest, res) => {
    const resId = req.params.id;
    if (isSupabaseConfigured()) {
      try {
        const reservation = await sbCancelReservation(
          resId,
          { id: req.authUser!.sub, name: req.authUser!.name, role: req.authUser!.role },
          req.accessToken ?? '',
          Boolean(req.isSupabaseJwt)
        );
        broadcastParkingEvent('reservation_cancelled', reservation.id);
        res.json({ reservation });
      } catch (err) {
        handleRouteError(res, err, 'Could not cancel reservation.');
      }
      return;
    }

    expireStaleReservations();

    const existing = getReservationById(resId);
    if (!existing) {
      res.status(404).json({ error: 'Reservation not found.' });
      return;
    }

    const isAdmin = req.authUser!.role === 'admin';
    if (!isAdmin && existing.userId !== req.authUser!.sub) {
      res.status(403).json({ error: 'Only the reservation owner or an admin can cancel this booking.' });
      return;
    }

    if (existing.status !== 'reserved') {
      res.status(409).json({
        error: `Only upcoming reserved bookings can be cancelled (current status: ${existing.status}).`,
      });
      return;
    }

    const nowIso = new Date().toISOString();
    db.prepare(`UPDATE reservations SET status = 'cancelled', cancelled_at = ? WHERE id = ?`).run(
      nowIso,
      resId
    );
    createNotification(
      existing.userId,
      `Reservation Cancelled · ${resId}`,
      `Reservation ${resId} for slot ${existing.slotLabel} was cancelled and the bay was released.`,
      resId
    );
    logActivity(
      'cancel',
      'reservation',
      resId,
      req.authUser!.name,
      req.authUser!.role,
      `Cancelled reservation ${resId} and released slot ${existing.slotLabel}`
    );
    broadcastParkingEvent('reservation_cancelled', resId);

    res.json({ reservation: getReservationById(resId) });
  });

  app.post('/api/reservations/:id/release', requireAuth, async (req: AuthenticatedRequest, res) => {
    const resId = req.params.id;
    if (isSupabaseConfigured()) {
      try {
        const reservation = await sbReleaseReservation(resId, {
          id: req.authUser!.sub,
          name: req.authUser!.name,
          role: req.authUser!.role,
        });
        broadcastParkingEvent('reservation_released', reservation.id);
        res.json({ reservation });
      } catch (err) {
        handleRouteError(res, err, 'Could not release reservation.');
      }
      return;
    }

    expireStaleReservations();

    const existing = getReservationById(resId);
    if (!existing) {
      res.status(404).json({ error: 'Reservation not found.' });
      return;
    }

    const isPrivileged = req.authUser!.role === 'attendant' || req.authUser!.role === 'admin';
    if (!isPrivileged && existing.userId !== req.authUser!.sub) {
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
        db.prepare(`UPDATE reservations SET status = 'cancelled', cancelled_at = ? WHERE id = ?`).run(
          nowIso,
          resId
        );
      }

      createNotification(
        existing.userId,
        `Slot Released · ${existing.slotLabel}`,
        `Slot ${existing.slotLabel} (${resId}) has been released.`,
        resId
      );

      logActivity(
        'release',
        'reservation',
        resId,
        req.authUser!.name,
        req.authUser!.role,
        `Released slot ${existing.slotLabel} (${existing.vehicleNumber}) — slot is now available`
      );
    })();

    broadcastParkingEvent('reservation_released', resId);
    res.json({ reservation: getReservationById(resId) });
  });

  app.post(
    '/api/reservations/verify-qr',
    requireAuth,
    requireRole('attendant', 'admin'),
    async (req: AuthenticatedRequest, res) => {
      const qrPayloadRaw = typeof req.body?.qrPayload === 'string' ? req.body.qrPayload.trim() : '';
      const manualIdRaw =
        typeof req.body?.reservationId === 'string'
          ? req.body.reservationId.trim().toUpperCase()
          : '';

      if (!qrPayloadRaw && !manualIdRaw) {
        res
          .status(400)
          .json({ error: 'Provide either a scanned QR code payload or a reservation ID.' });
        return;
      }

      if (isSupabaseConfigured()) {
        try {
          const verification = await sbVerifyQr(qrPayloadRaw, manualIdRaw);
          res.json(verification);
        } catch (err) {
          handleRouteError(res, err, 'Verification failed.');
        }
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
          res
            .status(400)
            .json({ error: 'Unrecognized QR format. Expected a CampusPark reservation pass.' });
          return;
        }

        const candidateRes = getReservationById(parts[1]);
        if (!candidateRes || !timingSafeEqualStrings(tokenCandidate, candidateRes.qrToken)) {
          res
            .status(404)
            .json({ error: 'Invalid or forged QR reservation pass. Verification failed.' });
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
    }
  );

  app.post(
    '/api/reservations/:id/check-in',
    requireAuth,
    requireRole('attendant', 'admin'),
    async (req: AuthenticatedRequest, res) => {
      const resId = req.params.id;
      const suppliedQrToken =
        typeof req.body?.qrToken === 'string' ? req.body.qrToken.trim() : '';

      if (isSupabaseConfigured()) {
        try {
          const reservation = await sbCheckIn(
            resId,
            suppliedQrToken,
            { id: req.authUser!.sub, name: req.authUser!.name, role: req.authUser!.role },
            req.accessToken ?? '',
            Boolean(req.isSupabaseJwt)
          );
          broadcastParkingEvent('vehicle_entered', reservation.id);
          res.json({ reservation });
        } catch (err) {
          handleRouteError(res, err, 'Check-in could not be completed.');
        }
        return;
      }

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

          createNotification(
            existing.userId,
            `Vehicle Checked In · Slot ${existing.slotLabel}`,
            `${existing.vehicleNumber} entered at gate (${resId}). Checked in by ${req.authUser!.name}.`,
            resId
          );

          logActivity(
            'check_in',
            'reservation',
            resId,
            req.authUser!.name,
            req.authUser!.role,
            `Checked in ${existing.vehicleNumber} at slot ${existing.slotLabel}`
          );
        })();

        broadcastParkingEvent('vehicle_entered', resId);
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
        res
          .status(409)
          .json({ error: 'Check-in could not be completed because the reservation state changed.' });
      }
    }
  );

  app.post(
    '/api/reservations/:id/check-out',
    requireAuth,
    requireRole('attendant', 'admin'),
    async (req: AuthenticatedRequest, res) => {
      const resId = req.params.id;

      if (isSupabaseConfigured()) {
        try {
          const reservation = await sbCheckOut(
            resId,
            { id: req.authUser!.sub, name: req.authUser!.name, role: req.authUser!.role },
            req.accessToken ?? '',
            Boolean(req.isSupabaseJwt)
          );
          broadcastParkingEvent('vehicle_exited', reservation.id);
          res.json({ reservation });
        } catch (err) {
          handleRouteError(res, err, 'Check-out could not be completed.');
        }
        return;
      }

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

          const visitRow = db
            .prepare(`SELECT id, exited_at FROM visits WHERE reservation_id = ?`)
            .get(resId) as { id: number; exited_at: string | null } | undefined;
          if (!visitRow || visitRow.exited_at) {
            throw new Error('NO_ACTIVE_VISIT');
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
            `UPDATE visits SET exited_at = ?, checked_out_by = ? WHERE reservation_id = ? AND exited_at IS NULL`
          ).run(nowIso, req.authUser!.name, resId);

          createNotification(
            existing.userId,
            `Vehicle Checked Out · Slot ${existing.slotLabel}`,
            `${existing.vehicleNumber} departed (${resId}). Slot ${existing.slotLabel} is now released.`,
            resId
          );

          logActivity(
            'check_out',
            'reservation',
            resId,
            req.authUser!.name,
            req.authUser!.role,
            `Checked out ${existing.vehicleNumber} from slot ${existing.slotLabel} (slot available)`
          );
        })();

        broadcastParkingEvent('vehicle_exited', resId);
        res.json({ reservation: getReservationById(resId) });
      } catch (err) {
        const code = err instanceof Error ? err.message : '';
        if (code === 'NOT_FOUND') {
          res.status(404).json({ error: 'Reservation not found.' });
          return;
        }
        if (code === 'NO_ACTIVE_VISIT') {
          res.status(409).json({
            error: `Duplicate or invalid check-out prevented: no active gate visit found for ${resId}.`,
          });
          return;
        }
        if (code.startsWith('INVALID_STATUS:')) {
          const status = code.split(':')[1];
          res.status(409).json({
            error: `Cannot check out reservation ${resId} because it is not currently checked in (status: ${status}).`,
          });
          return;
        }
        res
          .status(409)
          .json({ error: 'Check-out could not be completed because the reservation state changed.' });
      }
    }
  );

  app.get('/api/activity', requireAuth, requireRole('attendant', 'admin'), async (_req, res) => {
    if (isSupabaseConfigured()) {
      try {
        res.json({ activity: await sbGetActivityLogs() });
      } catch (err) {
        handleRouteError(res, err, 'Unable to load activity log.');
      }
      return;
    }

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

  // -------------------------------------------------------------------------
  // Admin User, Role & Visit Management Routes
  // -------------------------------------------------------------------------

  app.get('/api/admin/users', requireAuth, requireRole('admin'), async (_req, res) => {
    if (isSupabaseConfigured()) {
      try {
        res.json({ users: await sbListUsers() });
      } catch (err) {
        handleRouteError(res, err, 'Unable to load users.');
      }
      return;
    }
    res.json({ users: listAllUsers() });
  });

  app.patch(
    '/api/admin/users/:id/role',
    requireAuth,
    requireRole('admin'),
    async (req: AuthenticatedRequest, res) => {
      const targetUserId = req.params.id;
      const nextRole = req.body?.role as UserRole;

      if (!VALID_USER_ROLES.includes(nextRole)) {
        res.status(400).json({ error: 'Invalid user role. Allowed: driver, attendant, admin.' });
        return;
      }

      if (targetUserId === req.authUser!.sub && nextRole !== 'admin') {
        res.status(400).json({ error: 'Administrators cannot demote their own active account.' });
        return;
      }

      if (isSupabaseConfigured()) {
        try {
          const result = await sbUpdateUserRole(targetUserId, nextRole, {
            id: req.authUser!.sub,
            name: req.authUser!.name,
            role: req.authUser!.role,
          });
          res.json(result);
        } catch (err) {
          handleRouteError(res, err, 'Unable to update user role.');
        }
        return;
      }

      const target = db
        .prepare('SELECT id, name, email, role FROM users WHERE id = ?')
        .get(targetUserId) as { id: string; name: string; email: string; role: UserRole } | undefined;

      if (!target) {
        res.status(404).json({ error: 'User account not found.' });
        return;
      }

      updateUserRole(targetUserId, nextRole);
      logActivity(
        'role_update',
        'user',
        targetUserId,
        req.authUser!.name,
        req.authUser!.role,
        `Updated role for ${target.name} (${target.email}) from ${target.role} to ${nextRole}`
      );
      res.json({ updated: true, id: targetUserId, role: nextRole });
    }
  );

  app.get('/api/admin/visits', requireAuth, requireRole('admin'), async (_req, res) => {
    if (isSupabaseConfigured()) {
      try {
        res.json({ visits: await sbListVisits() });
      } catch (err) {
        handleRouteError(res, err, 'Unable to load visit records.');
      }
      return;
    }
    res.json({ visits: listAllVisits() });
  });

  // -------------------------------------------------------------------------
  // AI-Assisted Parking Recommendation & Chat Routes
  // -------------------------------------------------------------------------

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
      res
        .status(400)
        .json({ error: 'Please select a valid date and time range before requesting AI suggestions.' });
      return;
    }

    try {
      const startAt = new Date(startMs).toISOString();
      const endAt = new Date(endMs).toISOString();
      const useSupabase = isSupabaseConfigured();
      const zones = useSupabase ? await sbGetZones() : getAllZones();
      const allWindowAvailability = useSupabase
        ? await sbGetWindowAvailability(startAt, endAt, undefined, vehicleType)
        : getWindowAvailability(startAt, endAt, undefined, vehicleType);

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
      if (isSupabaseConfigured()) {
        if (req.authProfile) {
          authUser = {
            id: req.authProfile.id,
            name: req.authProfile.name,
            role: req.authProfile.role,
            vehicleType: req.authProfile.vehicleType,
            vehicleNumber: req.authProfile.vehicleNumber,
          };
        }
      } else {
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

  return app;
}

// ---------------------------------------------------------------------------
// Server Startup (Vite Dev Middleware or Production Static Bundle)
// -------------------------------------------------------------------------

async function startServer() {
  const app = createApp();
  const isProd =
    process.env.NODE_ENV === 'production' && fs.existsSync(path.resolve(process.cwd(), 'dist'));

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

if (process.env.CAMPUSPARK_NO_AUTOSTART !== '1') {
  startServer();
}
