import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { after, before, test } from 'node:test';

interface MockAuthUser {
  id: string;
  email: string;
  password: string;
  user_metadata: Record<string, unknown>;
}

interface MockRow {
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// In-Memory HTTP Supabase Emulator (GoTrue Auth + PostgREST + PostgreSQL RPCs)
// ---------------------------------------------------------------------------

function createMockSupabaseServer() {
  const authUsers = new Map<string, MockAuthUser>();
  const tokensToUserId = new Map<string, string>();
  const otpTokens = new Map<string, string>();
  const passwordResetEmails: string[] = [];

  const tables: Record<string, MockRow[]> = {
    profiles: [],
    zones: [
      {
        id: 'zone-a',
        zone_name: 'Zone A — Science Hall',
        description: 'Main academic courtyard & accessible bays',
        location: '1 min walk to Science Hall',
        total_slots: 10,
        created_at: new Date().toISOString(),
      },
      {
        id: 'zone-b',
        zone_name: 'Zone B — Central Library',
        description: 'Library & compact bays',
        location: '2 min walk to Library',
        total_slots: 10,
        created_at: new Date().toISOString(),
      },
      {
        id: 'zone-c',
        zone_name: 'Zone C — North Gate EV',
        description: 'North Gate EV canopy & standard bays',
        location: '4 min walk to Main Quad',
        total_slots: 10,
        created_at: new Date().toISOString(),
      },
    ],
    parking_slots: [],
    reservations: [],
    visits: [],
    notifications: [],
    activity_logs: [],
  };

  for (let i = 1; i <= 10; i++) {
    const pad = String(i).padStart(2, '0');
    tables.parking_slots.push({
      id: `A-${pad}`,
      slot_number: `A-${pad}`,
      zone_id: 'zone-a',
      vehicle_type: i <= 2 ? 'accessible' : 'standard',
      is_active: true,
      manual_status: 'auto',
    });
    tables.parking_slots.push({
      id: `B-${pad}`,
      slot_number: `B-${pad}`,
      zone_id: 'zone-b',
      vehicle_type: i <= 4 ? 'compact' : 'standard',
      is_active: true,
      manual_status: 'auto',
    });
    tables.parking_slots.push({
      id: `C-${pad}`,
      slot_number: `C-${pad}`,
      zone_id: 'zone-c',
      vehicle_type: i <= 5 ? 'ev' : 'standard',
      is_active: true,
      manual_status: 'auto',
    });
  }

  function makeToken(userId: string) {
    const token = `sb-jwt-${crypto.randomUUID()}`;
    tokensToUserId.set(token, userId);
    return token;
  }

  function parseFilters(rows: MockRow[], searchParams: URLSearchParams): MockRow[] {
    let result = [...rows];
    for (const [key, rawVal] of searchParams.entries()) {
      if (['select', 'order', 'limit', 'offset', 'on_conflict'].includes(key)) continue;

      if (rawVal.startsWith('eq.')) {
        const target = rawVal.slice(3);
        result = result.filter((r) => String(r[key]) === target);
      } else if (rawVal.startsWith('lt.')) {
        const target = rawVal.slice(3);
        result = result.filter((r) => String(r[key]) < target);
      } else if (rawVal.startsWith('lte.')) {
        const target = rawVal.slice(4);
        result = result.filter((r) => String(r[key]) <= target);
      } else if (rawVal.startsWith('gt.')) {
        const target = rawVal.slice(3);
        result = result.filter((r) => String(r[key]) > target);
      } else if (rawVal.startsWith('in.(') && rawVal.endsWith(')')) {
        const vals = rawVal
          .slice(4, -1)
          .split(',')
          .map((s) => s.trim().replace(/^"|"$/g, ''));
        result = result.filter((r) => vals.includes(String(r[key])));
      } else if (rawVal === 'is.null') {
        result = result.filter((r) => r[key] === null || r[key] === undefined);
      }
    }

    const orderParam = searchParams.get('order');
    if (orderParam) {
      const [col, dir] = orderParam.split('.');
      const desc = dir === 'desc';
      result.sort((a, b) => {
        const av = String(a[col] ?? '');
        const bv = String(b[col] ?? '');
        return desc ? bv.localeCompare(av) : av.localeCompare(bv);
      });
    }

    const limitParam = searchParams.get('limit');
    if (limitParam) {
      result = result.slice(0, Number(limitParam));
    }
    return result;
  }

  let nextActivityId = 1;

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      const body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const pathname = url.pathname;
      const method = req.method ?? 'GET';

      const json = (status: number, payload: unknown, extraHeaders: Record<string, string> = {}) => {
        res.writeHead(status, {
          'Content-Type': 'application/json',
          ...extraHeaders,
        });
        res.end(JSON.stringify(payload));
      };

      // -------------------- Auth Emulator --------------------
      if (pathname === '/auth/v1/admin/users' && method === 'POST') {
        const email = String(body.email ?? '').toLowerCase();
        const existing = Array.from(authUsers.values()).find((u) => u.email === email);
        if (existing) {
          return json(422, { msg: 'User already registered', error_code: 'email_exists' });
        }
        const id = crypto.randomUUID();
        const user: MockAuthUser = {
          id,
          email,
          password: String(body.password ?? ''),
          user_metadata: (body.user_metadata as Record<string, unknown>) ?? {},
        };
        authUsers.set(id, user);
        return json(200, {
          id: user.id,
          email: user.email,
          aud: 'authenticated',
          role: 'authenticated',
          user_metadata: user.user_metadata,
        });
      }

      if (pathname.startsWith('/auth/v1/admin/users/') && method === 'PUT') {
        const id = pathname.split('/').pop() ?? '';
        const user = authUsers.get(id);
        if (!user) return json(404, { msg: 'User not found' });
        if (typeof body.password === 'string') {
          user.password = body.password;
        }
        return json(200, {
          id: user.id,
          email: user.email,
          user_metadata: user.user_metadata,
        });
      }

      if (pathname === '/auth/v1/admin/generate_link' && method === 'POST') {
        const email = String(body.email ?? '').toLowerCase();
        const user = Array.from(authUsers.values()).find((u) => u.email === email);
        if (!user) return json(404, { msg: 'User not found' });
        const hashed = `otp-${crypto.randomUUID()}`;
        otpTokens.set(hashed, user.id);
        return json(200, {
          hashed_token: hashed,
          action_link: `http://127.0.0.1/verify?token=${hashed}`,
          email_otp: '123456',
          verification_type: 'magiclink',
          id: user.id,
          email: user.email,
        });
      }

      if (pathname === '/auth/v1/verify' && method === 'POST') {
        const tokenHash = String(body.token_hash ?? '');
        const userId = otpTokens.get(tokenHash);
        const user = userId ? authUsers.get(userId) : null;
        if (!user) return json(401, { msg: 'Invalid OTP' });
        const accessToken = makeToken(user.id);
        return json(200, {
          access_token: accessToken,
          refresh_token: `ref-${crypto.randomUUID()}`,
          expires_in: 3600,
          token_type: 'bearer',
          user: { id: user.id, email: user.email, user_metadata: user.user_metadata },
        });
      }

      if (pathname === '/auth/v1/token' && method === 'POST') {
        const email = String(body.email ?? '').toLowerCase();
        const password = String(body.password ?? '');
        const user = Array.from(authUsers.values()).find(
          (u) => u.email === email && u.password === password
        );
        if (!user) {
          return json(400, { error_description: 'Invalid login credentials' });
        }
        const accessToken = makeToken(user.id);
        return json(200, {
          access_token: accessToken,
          refresh_token: `ref-${crypto.randomUUID()}`,
          expires_in: 3600,
          token_type: 'bearer',
          user: { id: user.id, email: user.email, user_metadata: user.user_metadata },
        });
      }

      if (pathname === '/auth/v1/user' && method === 'GET') {
        const authHeader = req.headers.authorization ?? '';
        const token = authHeader.replace(/^Bearer\s+/i, '').trim();
        const userId = tokensToUserId.get(token);
        const user = userId ? authUsers.get(userId) : null;
        if (!user) return json(401, { msg: 'Invalid JWT' });
        return json(200, {
          id: user.id,
          email: user.email,
          aud: 'authenticated',
          role: 'authenticated',
          user_metadata: user.user_metadata,
        });
      }

      if (pathname === '/auth/v1/recover' && method === 'POST') {
        passwordResetEmails.push(String(body.email ?? ''));
        return json(200, {});
      }

      // -------------------- PostgreSQL RPC Emulator --------------------
      if (pathname.startsWith('/rest/v1/rpc/') && method === 'POST') {
        const fn = pathname.slice('/rest/v1/rpc/'.length);
        const authHeader = req.headers.authorization ?? '';
        const bearer = authHeader.replace(/^Bearer\s+/i, '').trim();
        const callerId = tokensToUserId.get(bearer) ?? null;

        if (fn === 'expire_stale_reservations') {
          const nowIso = new Date().toISOString();
          for (const r of tables.reservations) {
            if (r.status === 'confirmed' && String(r.end_time) <= nowIso) {
              r.status = 'expired';
            }
          }
          return json(200, null);
        }

        if (fn === 'create_reservation_safe') {
          if (!callerId) return json(401, { code: '42501', message: 'Authentication required' });
          const slot = tables.parking_slots.find((s) => s.id === body.p_slot_id);
          if (!slot) return json(404, { code: 'P0002', message: 'Selected parking slot does not exist.' });
          if (!slot.is_active) {
            return json(409, { code: 'P0001', message: 'This parking slot has been deactivated.' });
          }
          if (slot.manual_status === 'maintenance') {
            return json(409, { code: 'P0001', message: 'This slot is currently closed for maintenance.' });
          }
          if (slot.manual_status === 'occupied_manual') {
            return json(409, { code: 'P0001', message: 'This slot is currently marked occupied at the gate.' });
          }

          const vt = String(body.p_vehicle_type ?? '').toLowerCase();
          if (slot.vehicle_type === 'ev' && vt !== 'ev') {
            return json(400, { code: '22023', message: 'EV charging bay is reserved for electric vehicles (EV)' });
          }
          if (slot.vehicle_type === 'compact' && vt === 'suv') {
            return json(400, { code: '22023', message: 'Compact bay does not accommodate full-size SUVs' });
          }

          const startIso = String(body.p_start_time);
          const endIso = String(body.p_end_time);
          if (startIso >= endIso) {
            return json(400, { code: '22023', message: 'Invalid reservation window' });
          }

          const overlap = tables.reservations.find(
            (r) =>
              r.slot_id === slot.id &&
              (r.status === 'confirmed' || r.status === 'active') &&
              String(r.start_time) < endIso &&
              String(r.end_time) > startIso
          );
          if (overlap) {
            return json(409, {
              code: '23P01',
              message:
                'Double-booking prevented: this slot already has an overlapping reservation in that time window.',
            });
          }

          const resUuid = crypto.randomUUID();
          const resCode = `RES-${new Date().getFullYear()}-${crypto
            .randomInt(1000, 999999)
            .toString()
            .padStart(4, '0')}`;
          const qrToken = `CPQR.${resCode}.${crypto.randomBytes(12).toString('base64url')}`;
          const newRow: MockRow = {
            id: resUuid,
            reservation_code: resCode,
            user_id: callerId,
            slot_id: slot.id,
            driver_name: body.p_driver_name,
            vehicle_number: body.p_vehicle_number,
            vehicle_type: body.p_vehicle_type,
            start_time: startIso,
            end_time: endIso,
            status: 'confirmed',
            notes: body.p_notes ?? '',
            qr_token: qrToken,
            is_sample: false,
            created_at: new Date().toISOString(),
            cancelled_at: null,
          };
          tables.reservations.push(newRow);
          tables.notifications.push({
            id: crypto.randomUUID(),
            user_id: callerId,
            title: `Reservation Confirmed · Slot ${slot.slot_number}`,
            message: `Booked ${slot.slot_number} for ${body.p_vehicle_number}. Present code ${resCode} at gate arrival.`,
            is_read: false,
            entity_id: resCode,
            created_at: new Date().toISOString(),
          });
          tables.activity_logs.push({
            id: nextActivityId++,
            action: 'reserve',
            entity_type: 'reservation',
            entity_id: resCode,
            actor_name: body.p_driver_name,
            actor_role: 'driver',
            summary: `Reserved slot ${slot.slot_number} for ${body.p_vehicle_number}`,
            created_at: new Date().toISOString(),
          });
          return json(200, newRow);
        }

        if (fn === 'cancel_reservation_safe') {
          const r = tables.reservations.find((row) => row.id === body.p_reservation_id);
          if (!r) return json(404, { code: 'P0002', message: 'Reservation not found.' });
          const callerProf = tables.profiles.find((p) => p.id === callerId);
          if (callerProf?.role !== 'admin' && r.user_id !== callerId) {
            return json(403, { code: '42501', message: 'Not authorized to cancel this reservation.' });
          }
          if (r.status !== 'confirmed') {
            return json(409, { code: 'P0001', message: 'Only confirmed reservations can be cancelled.' });
          }
          r.status = 'cancelled';
          r.cancelled_at = new Date().toISOString();
          return json(200, r);
        }

        if (fn === 'mark_vehicle_entered') {
          const r = tables.reservations.find((row) => row.id === body.p_reservation_id);
          if (!r) return json(404, { code: 'P0002', message: 'Reservation not found.' });
          if (r.status === 'active') {
            return json(409, { code: 'P0001', message: 'Duplicate check-in prevented.' });
          }
          if (r.status !== 'confirmed') {
            return json(409, { code: 'P0001', message: 'Reservation not eligible for check-in.' });
          }
          r.status = 'active';
          tables.visits.push({
            id: crypto.randomUUID(),
            reservation_id: r.id,
            slot_id: r.slot_id,
            attendant_id: callerId,
            entry_time: new Date().toISOString(),
            exit_time: null,
            status: 'active',
            created_at: new Date().toISOString(),
          });
          return json(200, null);
        }

        if (fn === 'mark_vehicle_exited') {
          const r = tables.reservations.find((row) => row.id === body.p_reservation_id);
          if (!r) return json(404, { code: 'P0002', message: 'Reservation not found.' });
          const v = tables.visits.find(
            (row) => row.reservation_id === r.id && row.status === 'active'
          );
          if (!v) return json(409, { code: 'P0001', message: 'No active gate visit found.' });
          const nowIso = new Date().toISOString();
          r.status = 'completed';
          if (String(r.end_time) > nowIso) r.end_time = nowIso;
          v.exit_time = nowIso;
          v.status = 'completed';
          return json(200, null);
        }

        if (fn === 'deactivate_slot_safe') {
          const s = tables.parking_slots.find((row) => row.id === body.p_slot_id);
          if (!s) return json(404, { code: 'P0002', message: 'Slot not found.' });
          const blocking = tables.reservations.find(
            (r) =>
              r.slot_id === s.id &&
              (r.status === 'active' ||
                (r.status === 'confirmed' && String(r.end_time) > new Date().toISOString()))
          );
          if (blocking) {
            return json(409, {
              code: 'P0001',
              message: `Slot ${s.slot_number} has an active or upcoming reservation (${blocking.reservation_code}).`,
            });
          }
          s.is_active = false;
          return json(200, null);
        }

        return json(404, { message: `Unknown RPC ${fn}` });
      }

      // -------------------- PostgREST Table Emulator --------------------
      if (pathname.startsWith('/rest/v1/')) {
        const tableName = pathname.slice('/rest/v1/'.length);
        const rows = tables[tableName];
        if (!rows) return json(404, { message: `Table ${tableName} not found` });

        const accept = req.headers.accept ?? '';
        const prefer = req.headers.prefer ?? '';
        const isSingle = accept.includes('application/vnd.pgrst.object+json');

        if (method === 'GET' || method === 'HEAD') {
          const matched = parseFilters(rows, url.searchParams);
          const total = matched.length;
          const headers: Record<string, string> = {};
          if (prefer.includes('count=exact')) {
            headers['Content-Range'] = total > 0 ? `0-${total - 1}/${total}` : '*/0';
          }
          if (method === 'HEAD') {
            res.writeHead(200, headers);
            return res.end();
          }
          if (isSingle) {
            if (matched.length === 0) {
              return json(406, { code: 'PGRST116', message: '0 rows' }, headers);
            }
            return json(200, matched[0], headers);
          }
          return json(200, matched, headers);
        }

        if (method === 'POST') {
          const items = Array.isArray(body) ? (body as MockRow[]) : [body as MockRow];
          const inserted: MockRow[] = [];
          for (const item of items) {
            const copy: MockRow = {
              id:
                item.id ??
                (tableName === 'activity_logs' ? nextActivityId++ : crypto.randomUUID()),
              created_at: item.created_at ?? new Date().toISOString(),
              ...item,
            };
            if (prefer.includes('resolution=merge-duplicates')) {
              const idx = rows.findIndex((r) => r.id === copy.id);
              if (idx >= 0) {
                rows[idx] = { ...rows[idx], ...copy };
                inserted.push(rows[idx]);
                continue;
              }
            }
            rows.push(copy);
            if (tableName === 'parking_slots') {
              const z = tables.zones.find((zn) => zn.id === copy.zone_id);
              if (z) z.total_slots = Number(z.total_slots ?? 0) + 1;
            }
            inserted.push(copy);
          }
          if (isSingle) return json(201, inserted[0]);
          return json(201, inserted);
        }

        if (method === 'PATCH') {
          const matched = parseFilters(rows, url.searchParams);
          for (const row of matched) {
            Object.assign(row, body);
          }
          if (isSingle) {
            if (matched.length === 0) return json(406, { code: 'PGRST116', message: '0 rows' });
            return json(200, matched[0]);
          }
          return json(200, matched);
        }

        if (method === 'DELETE') {
          const matched = parseFilters(rows, url.searchParams);
          const matchedSet = new Set(matched);
          tables[tableName] = rows.filter((r) => !matchedSet.has(r));
          return json(200, matched);
        }
      }

      return json(404, { error: 'Not found' });
    });
  });

  return { server, passwordResetEmails };
}

// ---------------------------------------------------------------------------
// End-to-End API Tests Against Supabase-Configured Express Backend
// ---------------------------------------------------------------------------

let mockSupabase: ReturnType<typeof createMockSupabaseServer>;
let appServer: http.Server;
let appCleanup: (() => void) | undefined;
let baseUrl = '';
let supabaseBaseUrl = '';

async function api<T = Record<string, unknown>>(
  route: string,
  options: { method?: string; body?: unknown; token?: string } = {}
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }

  const res = await fetch(`${baseUrl}${route}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const text = await res.text();
  const data = (text ? JSON.parse(text) : {}) as T;
  return { status: res.status, data };
}

function futureWindow(offsetStartHours: number, durationHours = 2) {
  const start = new Date(Date.now() + offsetStartHours * 3_600_000);
  const end = new Date(start.getTime() + durationHours * 3_600_000);
  return { startAt: start.toISOString(), endAt: end.toISOString() };
}

let driverAToken = '';
let driverAId = '';
let driverBToken = '';
let attendantToken = '';
let adminToken = '';

before(async () => {
  mockSupabase = createMockSupabaseServer();
  await new Promise<void>((resolve) => {
    mockSupabase.server.listen(0, '127.0.0.1', () => {
      const addr = mockSupabase.server.address();
      if (addr && typeof addr === 'object') {
        supabaseBaseUrl = `http://127.0.0.1:${addr.port}`;
      }
      resolve();
    });
  });

  process.env.CAMPUSPARK_NO_AUTOSTART = '1';
  process.env.SUPABASE_URL = supabaseBaseUrl;
  process.env.SUPABASE_ANON_KEY = 'test-anon-key';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
  delete process.env.ATTENDANT_PASSCODE;
  delete process.env.ADMIN_PASSCODE;

  const { createApp } = await import('../server.ts');
  const app = createApp();
  appCleanup = (app as typeof app & { cleanup?: () => void }).cleanup;
  appServer = http.createServer(app);
  await new Promise<void>((resolve) => {
    appServer.listen(0, '127.0.0.1', () => {
      const addr = appServer.address();
      if (addr && typeof addr === 'object') {
        baseUrl = `http://127.0.0.1:${addr.port}`;
      }
      resolve();
    });
  });
});

after(async () => {
  appCleanup?.();
  if (appServer) {
    appServer.closeAllConnections?.();
    await new Promise<void>((resolve) => appServer.close(() => resolve()));
  }
  if (mockSupabase?.server) {
    mockSupabase.server.closeAllConnections?.();
    await new Promise<void>((resolve) => mockSupabase.server.close(() => resolve()));
  }
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_ANON_KEY;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
});

test('1. Backend status reports Supabase engine & seeded overview loads 30 slots', async () => {
  const statusRes = await api<{ engine: string; supabaseConfigured: boolean }>('/api/backend/status');
  assert.equal(statusRes.status, 200);
  assert.equal(statusRes.data.engine, 'supabase');
  assert.equal(statusRes.data.supabaseConfigured, true);

  const overview = await api<{
    summary: { total: number };
    zones: Array<{ id: string; total: number }>;
    trackingNotice: string;
  }>('/api/overview');
  assert.equal(overview.status, 200);
  assert.equal(overview.data.summary.total, 30);
  assert.equal(overview.data.zones.length, 3);
  assert.match(overview.data.trackingNotice, /Supabase PostgreSQL/);
});

test('2. Supabase Auth driver registration blocks role escalation + supports login/password change/reset', async () => {
  const regA = await api<{ token: string; user: { id: string; role: string; studentId: string } }>(
    '/api/auth/register',
    {
      method: 'POST',
      body: {
        name: 'Supabase Driver Alpha',
        email: 'sb-alpha@campus.edu',
        password: 'password123',
        role: 'admin', // Must be forced to 'driver'
        vehicleNumber: 'KA-01-SB-1111',
        vehicleType: 'Sedan',
        studentId: 'SB-101',
        phone: '9990002222',
      },
    }
  );
  assert.equal(regA.status, 201);
  assert.equal(regA.data.user.role, 'driver');
  assert.equal(regA.data.user.studentId, 'SB-101');
  driverAToken = regA.data.token;
  driverAId = regA.data.user.id;

  const regB = await api<{ token: string }>('/api/auth/register', {
    method: 'POST',
    body: {
      name: 'Supabase Driver Beta',
      email: 'sb-beta@campus.edu',
      password: 'password123',
      vehicleNumber: 'KA-02-SB-2222',
      vehicleType: 'EV',
    },
  });
  assert.equal(regB.status, 201);
  driverBToken = regB.data.token;

  const meRes = await api<{ user: { id: string; email: string } }>('/api/auth/me', {
    token: driverAToken,
  });
  assert.equal(meRes.status, 200);
  assert.equal(meRes.data.user.id, driverAId);

  // Change password via Supabase admin updateUserById
  const pwChange = await api('/api/auth/change-password', {
    method: 'POST',
    token: driverAToken,
    body: { currentPassword: 'password123', newPassword: 'newpassword456' },
  });
  assert.equal(pwChange.status, 200);

  const loginNew = await api<{ token: string }>('/api/auth/login', {
    method: 'POST',
    body: { email: 'sb-alpha@campus.edu', password: 'newpassword456' },
  });
  assert.equal(loginNew.status, 200);
  driverAToken = loginNew.data.token;

  // Password reset dispatches via Supabase Auth
  const resetRes = await api<{ sent: boolean }>('/api/auth/reset-password', {
    method: 'POST',
    body: { email: 'sb-alpha@campus.edu' },
  });
  assert.equal(resetRes.status, 200);
  assert.equal(resetRes.data.sent, true);
  assert.ok(mockSupabase.passwordResetEmails.includes('sb-alpha@campus.edu'));
});

test('3. Reservation creation via create_reservation_safe RPC + concurrent double-booking prevention', async () => {
  const { startAt, endAt } = futureWindow(4, 2);
  const created = await api<{
    reservation: { id: string; slotId: string; status: string; qrToken: string };
  }>('/api/reservations', {
    method: 'POST',
    token: driverAToken,
    body: {
      slotId: 'A-07',
      driverName: 'Supabase Driver Alpha',
      vehicleNumber: 'KA-01-SB-1111',
      vehicleType: 'Sedan',
      startAt,
      endAt,
    },
  });
  assert.equal(created.status, 201);
  assert.match(created.data.reservation.id, /^RES-\d{4}-/);
  assert.match(created.data.reservation.qrToken, /^CPQR\./);

  const concurrentWindow = futureWindow(8, 2);
  const [r1, r2] = await Promise.all([
    api('/api/reservations', {
      method: 'POST',
      token: driverAToken,
      body: {
        slotId: 'B-06',
        driverName: 'Supabase Driver Alpha',
        vehicleNumber: 'KA-01-SB-1111',
        vehicleType: 'Sedan',
        startAt: concurrentWindow.startAt,
        endAt: concurrentWindow.endAt,
      },
    }),
    api('/api/reservations', {
      method: 'POST',
      token: driverBToken,
      body: {
        slotId: 'B-06',
        driverName: 'Supabase Driver Beta',
        vehicleNumber: 'KA-02-SB-2222',
        vehicleType: 'EV',
        startAt: concurrentWindow.startAt,
        endAt: concurrentWindow.endAt,
      },
    }),
  ]);
  assert.deepEqual([r1.status, r2.status].sort((a, b) => a - b), [201, 409]);

  // Vehicle incompatibility rejected by RPC / validator
  const badVehicle = await api('/api/reservations', {
    method: 'POST',
    token: driverAToken,
    body: {
      slotId: 'C-01',
      driverName: 'Supabase Driver Alpha',
      vehicleNumber: 'KA-01-SB-1111',
      vehicleType: 'Sedan',
      startAt,
      endAt,
    },
  });
  assert.equal(badVehicle.status, 400);
});

test('4. Attendant QR verify, mark_vehicle_entered, mark_vehicle_exited & duplicate guards', async () => {
  const attClaim = await api<{ token: string; user: { role: string } }>(
    '/api/auth/attendant/claim',
    {
      method: 'POST',
      body: {
        name: 'Supabase Gate Attendant',
        email: 'sb-attendant@campus.edu',
        password: 'attendantPassword1!',
      },
    }
  );
  assert.equal(attClaim.status, 201);
  assert.equal(attClaim.data.user.role, 'attendant');
  attendantToken = attClaim.data.token;

  const { startAt, endAt } = futureWindow(0.1, 2);
  const created = await api<{ reservation: { id: string; qrToken: string } }>('/api/reservations', {
    method: 'POST',
    token: driverAToken,
    body: {
      slotId: 'C-09',
      driverName: 'Supabase Driver Alpha',
      vehicleNumber: 'KA-01-SB-1111',
      vehicleType: 'Sedan',
      startAt,
      endAt,
    },
  });
  assert.equal(created.status, 201);
  const resId = created.data.reservation.id;

  const qrCheck = await api<{ verified: boolean; canCheckIn: boolean }>(
    '/api/reservations/verify-qr',
    {
      method: 'POST',
      token: attendantToken,
      body: { qrPayload: created.data.reservation.qrToken },
    }
  );
  assert.equal(qrCheck.status, 200);
  assert.equal(qrCheck.data.verified, true);
  assert.equal(qrCheck.data.canCheckIn, true);

  const checkIn = await api<{ reservation: { status: string; visit: { enteredAt: string } } }>(
    `/api/reservations/${resId}/check-in`,
    {
      method: 'POST',
      token: attendantToken,
      body: { qrToken: created.data.reservation.qrToken },
    }
  );
  assert.equal(checkIn.status, 200);
  assert.equal(checkIn.data.reservation.status, 'checked_in');
  assert.ok(checkIn.data.reservation.visit.enteredAt);

  // Duplicate check-in prevented
  const dupIn = await api(`/api/reservations/${resId}/check-in`, {
    method: 'POST',
    token: attendantToken,
  });
  assert.equal(dupIn.status, 409);

  // Check out
  const checkOut = await api<{ reservation: { status: string; visit: { exitedAt: string } } }>(
    `/api/reservations/${resId}/check-out`,
    {
      method: 'POST',
      token: attendantToken,
    }
  );
  assert.equal(checkOut.status, 200);
  assert.equal(checkOut.data.reservation.status, 'completed');
  assert.ok(checkOut.data.reservation.visit.exitedAt);

  // Unauthorized cancel by another driver & completed cancel blocked
  const forbiddenCancel = await api(`/api/reservations/${resId}/cancel`, {
    method: 'POST',
    token: driverBToken,
  });
  assert.equal(forbiddenCancel.status, 403);

  const completedCancel = await api(`/api/reservations/${resId}/cancel`, {
    method: 'POST',
    token: driverAToken,
  });
  assert.equal(completedCancel.status, 409);
});

test('5. Admin RBAC, zone/slot CRUD, deactivate_slot_safe guard, analytics & SSE broadcast', async () => {
  const admClaim = await api<{ token: string; user: { role: string } }>('/api/auth/admin/claim', {
    method: 'POST',
    body: {
      name: 'Supabase Admin',
      email: 'sb-admin@campus.edu',
      password: 'adminPassword1!',
    },
  });
  assert.equal(admClaim.status, 201);
  assert.equal(admClaim.data.user.role, 'admin');
  adminToken = admClaim.data.token;

  // Attendant blocked from admin endpoint
  assert.equal(
    (
      await api('/api/zones', {
        method: 'POST',
        token: attendantToken,
        body: { label: 'Zone Z', description: 'Blocked' },
      })
    ).status,
    403
  );

  // Admin creates Zone D and Slot D-01
  assert.equal(
    (
      await api('/api/zones', {
        method: 'POST',
        token: adminToken,
        body: { id: 'zone-d', label: 'Zone D — Sports', distanceLabel: '3 min walk' },
      })
    ).status,
    201
  );
  assert.equal(
    (
      await api('/api/slots', {
        method: 'POST',
        token: adminToken,
        body: { zoneId: 'zone-d', label: 'D-01', type: 'standard' },
      })
    ).status,
    201
  );

  const { startAt, endAt } = futureWindow(12, 2);
  const resD = await api<{ reservation: { id: string } }>('/api/reservations', {
    method: 'POST',
    token: driverAToken,
    body: {
      slotId: 'D-01',
      driverName: 'Supabase Driver Alpha',
      vehicleNumber: 'KA-01-SB-1111',
      vehicleType: 'Sedan',
      startAt,
      endAt,
    },
  });
  assert.equal(resD.status, 201);

  // Deactivating D-01 blocked by active/upcoming reservation
  const deactivateBlocked = await api('/api/slots/D-01', {
    method: 'PATCH',
    token: adminToken,
    body: { isActive: false },
  });
  assert.equal(deactivateBlocked.status, 409);

  // Cancel reservation via cancel_reservation_safe RPC, then deactivate D-01
  const cancelRes = await api<{ reservation: { status: string } }>(
    `/api/reservations/${resD.data.reservation.id}/cancel`,
    { method: 'POST', token: adminToken }
  );
  assert.equal(cancelRes.status, 200);
  assert.equal(cancelRes.data.reservation.status, 'cancelled');

  const deactivateOk = await api('/api/slots/D-01', {
    method: 'PATCH',
    token: adminToken,
    body: { isActive: false },
  });
  assert.equal(deactivateOk.status, 200);

  // Analytics & Admin visits/users read from Supabase tables
  const analyticsEndDate = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
  const analytics = await api<{
    analytics: { dataSource: { mode: string; userCreatedCount: number } };
  }>(`/api/analytics?endDate=${analyticsEndDate}`);
  assert.equal(analytics.status, 200);
  assert.equal(analytics.data.analytics.dataSource.mode, 'live');
  assert.ok(analytics.data.analytics.dataSource.userCreatedCount >= 3);

  const visitsRes = await api<{ visits: Array<{ reservation_id: string }> }>('/api/admin/visits', {
    token: adminToken,
  });
  assert.equal(visitsRes.status, 200);
  assert.equal(visitsRes.data.visits.length, 1);

  // SSE broadcast check
  const controller = new AbortController();
  const sseRes = await fetch(`${baseUrl}/api/events`, { signal: controller.signal });
  assert.equal(sseRes.status, 200);
  const reader = sseRes.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const readChunk = async () => {
    const { value, done } = await reader.read();
    if (!done && value) buffer += decoder.decode(value, { stream: true });
  };
  await readChunk();
  assert.match(buffer, /event: connected/);

  const w2 = futureWindow(16, 2);
  const resA10 = await api('/api/reservations', {
    method: 'POST',
    token: driverAToken,
    body: {
      slotId: 'A-10',
      driverName: 'Supabase Driver Alpha',
      vehicleNumber: 'KA-01-SB-1111',
      vehicleType: 'Sedan',
      startAt: w2.startAt,
      endAt: w2.endAt,
    },
  });
  assert.equal(resA10.status, 201);

  for (let i = 0; i < 5 && !buffer.includes('parking_updated'); i++) {
    await readChunk();
  }
  controller.abort();
  assert.match(buffer, /event: parking_updated/);
  assert.match(buffer, /reservation_created/);
});
