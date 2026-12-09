import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'campuspark-test-'));
const tempDbPath = path.join(tempDir, 'campuspark-test.db');

process.env.CAMPUSPARK_DB_PATH = tempDbPath;
process.env.CAMPUSPARK_NO_AUTOSTART = '1';
delete process.env.ATTENDANT_PASSCODE;
delete process.env.ADMIN_PASSCODE;

let server: http.Server;
let baseUrl = '';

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
  const { createApp } = await import('../server.ts');
  const app = createApp();
  server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        baseUrl = `http://127.0.0.1:${addr.port}`;
      }
      resolve();
    });
  });
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // ignore cleanup failure on Windows/locked WAL files
  }
});

test('1. Seeded overview has 3 zones and 30 slots across campus', async () => {
  const res = await api<{
    summary: { total: number };
    zones: Array<{ id: string; total: number }>;
  }>('/api/overview');
  assert.equal(res.status, 200);
  assert.equal(res.data.summary.total, 30);
  assert.equal(res.data.zones.length, 3);
  assert.deepEqual(
    res.data.zones.map((z) => z.total),
    [10, 10, 10]
  );
});

test('2. Driver registration blocks client-supplied role escalation & supports login/profile', async () => {
  const regA = await api<{ token: string; user: { id: string; role: string; studentId: string } }>(
    '/api/auth/register',
    {
      method: 'POST',
      body: {
        name: 'Driver Alpha',
        email: 'alpha@campus.edu',
        password: 'password123',
        role: 'admin', // Must be ignored by server
        vehicleNumber: 'KA-01-AA-1111',
        vehicleType: 'Sedan',
        studentId: 'CS-101',
        phone: '9990001111',
      },
    }
  );
  assert.equal(regA.status, 201);
  assert.equal(regA.data.user.role, 'driver');
  assert.equal(regA.data.user.studentId, 'CS-101');
  driverAToken = regA.data.token;
  driverAId = regA.data.user.id;

  const regB = await api<{ token: string; user: { role: string } }>('/api/auth/register', {
    method: 'POST',
    body: {
      name: 'Driver Beta',
      email: 'beta@campus.edu',
      password: 'password123',
      vehicleNumber: 'KA-02-BB-2222',
      vehicleType: 'EV',
    },
  });
  assert.equal(regB.status, 201);
  driverBToken = regB.data.token;

  // Duplicate email fails
  const dup = await api('/api/auth/register', {
    method: 'POST',
    body: { name: 'Dup', email: 'alpha@campus.edu', password: 'password123' },
  });
  assert.equal(dup.status, 409);

  // Login succeeds
  const login = await api<{ token: string; user: { role: string } }>('/api/auth/login', {
    method: 'POST',
    body: { email: 'alpha@campus.edu', password: 'password123' },
  });
  assert.equal(login.status, 200);
  assert.equal(login.data.user.role, 'driver');

  // Password change succeeds and new password works
  const pwChange = await api('/api/auth/change-password', {
    method: 'POST',
    token: driverAToken,
    body: { currentPassword: 'password123', newPassword: 'newpassword456' },
  });
  assert.equal(pwChange.status, 200);

  const loginNew = await api<{ token: string }>('/api/auth/login', {
    method: 'POST',
    body: { email: 'alpha@campus.edu', password: 'newpassword456' },
  });
  assert.equal(loginNew.status, 200);
});

test('3. Create reservation + persist to DB + notification created', async () => {
  const { startAt, endAt } = futureWindow(4, 2);
  const created = await api<{
    reservation: { id: string; slotId: string; status: string; qrToken: string };
  }>('/api/reservations', {
    method: 'POST',
    token: driverAToken,
    body: {
      slotId: 'A-07',
      driverName: 'Driver Alpha',
      vehicleNumber: 'KA-01-AA-1111',
      vehicleType: 'Sedan',
      startAt,
      endAt,
    },
  });

  assert.equal(created.status, 201);
  assert.match(created.data.reservation.id, /^RES-\d{4}-/);
  assert.match(created.data.reservation.qrToken, /^CPQR\./);
  assert.equal(created.data.reservation.status, 'reserved');

  const mine = await api<{ reservations: Array<{ id: string }> }>('/api/reservations/mine', {
    token: driverAToken,
  });
  assert.equal(mine.status, 200);
  assert.ok(mine.data.reservations.some((r) => r.id === created.data.reservation.id));

  const notifs = await api<{ notifications: Array<{ title: string; entityId: string }> }>(
    '/api/notifications',
    { token: driverAToken }
  );
  assert.equal(notifs.status, 200);
  assert.ok(notifs.data.notifications.some((n) => n.entityId === created.data.reservation.id));
});

test('4. Simultaneous double-booking prevention & invalid window/vehicle validation', async () => {
  const { startAt, endAt } = futureWindow(8, 2);

  // Concurrent requests for the exact same slot & window
  const [res1, res2] = await Promise.all([
    api('/api/reservations', {
      method: 'POST',
      token: driverAToken,
      body: {
        slotId: 'B-06',
        driverName: 'Driver Alpha',
        vehicleNumber: 'KA-01-AA-1111',
        vehicleType: 'Sedan',
        startAt,
        endAt,
      },
    }),
    api('/api/reservations', {
      method: 'POST',
      token: driverBToken,
      body: {
        slotId: 'B-06',
        driverName: 'Driver Beta',
        vehicleNumber: 'KA-02-BB-2222',
        vehicleType: 'EV',
        startAt,
        endAt,
      },
    }),
  ]);

  const statuses = [res1.status, res2.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [201, 409]);

  // Verify availability reflects conflict for overlapping window
  const avail = await api<{ slots: Array<{ id: string; availableForWindow: boolean }> }>(
    `/api/slots/availability?startAt=${encodeURIComponent(startAt)}&endAt=${encodeURIComponent(
      endAt
    )}&zoneId=zone-b`
  );
  assert.equal(avail.status, 200);
  const b06 = avail.data.slots.find((s) => s.id === 'B-06');
  assert.equal(b06?.availableForWindow, false);

  // Invalid time range rejected
  const badTime = await api('/api/reservations', {
    method: 'POST',
    token: driverAToken,
    body: {
      slotId: 'B-10',
      driverName: 'Driver Alpha',
      vehicleNumber: 'KA-01-AA-1111',
      vehicleType: 'Sedan',
      startAt: endAt,
      endAt: startAt,
    },
  });
  assert.equal(badTime.status, 400);

  // Vehicle incompatibility rejected (Sedan cannot book EV-only slot C-01)
  const badVehicle = await api('/api/reservations', {
    method: 'POST',
    token: driverAToken,
    body: {
      slotId: 'C-01',
      driverName: 'Driver Alpha',
      vehicleNumber: 'KA-01-AA-1111',
      vehicleType: 'Sedan',
      startAt,
      endAt,
    },
  });
  assert.equal(badVehicle.status, 400);
});

test('5. Driver cancels eligible reservation & unauthorized cancel is blocked', async () => {
  const { startAt, endAt } = futureWindow(12, 2);
  const created = await api<{ reservation: { id: string } }>('/api/reservations', {
    method: 'POST',
    token: driverAToken,
    body: {
      slotId: 'A-08',
      driverName: 'Driver Alpha',
      vehicleNumber: 'KA-01-AA-1111',
      vehicleType: 'Sedan',
      startAt,
      endAt,
    },
  });
  assert.equal(created.status, 201);
  const resId = created.data.reservation.id;

  // Driver Beta cannot cancel Driver Alpha's reservation
  const forbidden = await api(`/api/reservations/${resId}/cancel`, {
    method: 'POST',
    token: driverBToken,
  });
  assert.equal(forbidden.status, 403);

  // Driver Alpha cancels own reservation
  const cancelled = await api<{ reservation: { status: string; cancelledAt: string | null } }>(
    `/api/reservations/${resId}/cancel`,
    { method: 'POST', token: driverAToken }
  );
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.data.reservation.status, 'cancelled');
  assert.ok(cancelled.data.reservation.cancelledAt);

  // Slot A-08 is available again
  const avail = await api<{ slots: Array<{ id: string; availableForWindow: boolean }> }>(
    `/api/slots/availability?startAt=${encodeURIComponent(startAt)}&endAt=${encodeURIComponent(
      endAt
    )}&zoneId=zone-a`
  );
  assert.equal(avail.data.slots.find((s) => s.id === 'A-08')?.availableForWindow, true);
});

test('6. Attendant check-in & check-out lifecycle with duplicate & completed-cancel guards', async () => {
  // Claim primary attendant
  const attClaim = await api<{ token: string; user: { role: string } }>(
    '/api/auth/attendant/claim',
    {
      method: 'POST',
      body: {
        name: 'Gate Attendant',
        email: 'gate@campus.edu',
        password: 'attendantPassword1!',
      },
    }
  );
  assert.equal(attClaim.status, 201);
  assert.equal(attClaim.data.user.role, 'attendant');
  attendantToken = attClaim.data.token;

  // Driver creates reservation for slot C-09
  const { startAt, endAt } = futureWindow(0.1, 2);
  const created = await api<{ reservation: { id: string; qrToken: string } }>('/api/reservations', {
    method: 'POST',
    token: driverAToken,
    body: {
      slotId: 'C-09',
      driverName: 'Driver Alpha',
      vehicleNumber: 'KA-01-AA-1111',
      vehicleType: 'Sedan',
      startAt,
      endAt,
    },
  });
  assert.equal(created.status, 201);
  const resId = created.data.reservation.id;

  // Verify QR works for attendant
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

  // Check in
  const checkIn = await api<{
    reservation: { status: string; visit: { enteredAt: string; exitedAt: string | null } };
  }>(`/api/reservations/${resId}/check-in`, {
    method: 'POST',
    token: attendantToken,
    body: { qrToken: created.data.reservation.qrToken },
  });
  assert.equal(checkIn.status, 200);
  assert.equal(checkIn.data.reservation.status, 'checked_in');
  assert.ok(checkIn.data.reservation.visit.enteredAt);

  // Duplicate check-in blocked
  const dupIn = await api(`/api/reservations/${resId}/check-in`, {
    method: 'POST',
    token: attendantToken,
  });
  assert.equal(dupIn.status, 409);

  // Check out
  const checkOut = await api<{
    reservation: { status: string; visit: { enteredAt: string; exitedAt: string } };
  }>(`/api/reservations/${resId}/check-out`, {
    method: 'POST',
    token: attendantToken,
  });
  assert.equal(checkOut.status, 200);
  assert.equal(checkOut.data.reservation.status, 'completed');
  assert.ok(checkOut.data.reservation.visit.exitedAt);

  // Duplicate check-out blocked
  const dupOut = await api(`/api/reservations/${resId}/check-out`, {
    method: 'POST',
    token: attendantToken,
  });
  assert.equal(dupOut.status, 409);

  // Cancelling a completed reservation blocked
  const cancelCompleted = await api(`/api/reservations/${resId}/cancel`, {
    method: 'POST',
    token: driverAToken,
  });
  assert.equal(cancelCompleted.status, 409);
});

test('7. RBAC enforcement across Driver, Attendant, and Admin + Slot deactivation guard', async () => {
  // Unauthenticated check fails
  const unauth = await api('/api/reservations/mine');
  assert.equal(unauth.status, 401);

  // Driver cannot access attendant or admin routes
  assert.equal(
    (await api('/api/reservations/search', { token: driverAToken })).status,
    403
  );
  assert.equal(
    (await api('/api/admin/users', { token: driverAToken })).status,
    403
  );

  // Attendant cannot access admin routes (zone creation, slot creation, user listing)
  assert.equal(
    (
      await api('/api/zones', {
        method: 'POST',
        token: attendantToken,
        body: { label: 'Zone Z', description: 'Test', distanceLabel: '1 min' },
      })
    ).status,
    403
  );
  assert.equal(
    (await api('/api/admin/users', { token: attendantToken })).status,
    403
  );

  // Claim Admin account
  const admClaim = await api<{ token: string; user: { role: string } }>('/api/auth/admin/claim', {
    method: 'POST',
    body: {
      name: 'Campus Admin',
      email: 'admin@campus.edu',
      password: 'adminPassword1!',
    },
  });
  assert.equal(admClaim.status, 201);
  assert.equal(admClaim.data.user.role, 'admin');
  adminToken = admClaim.data.token;

  // Admin creates Zone D and Slot D-01
  const newZone = await api<{ zone: { id: string } }>('/api/zones', {
    method: 'POST',
    token: adminToken,
    body: { id: 'zone-d', label: 'Zone D — Sports Complex', distanceLabel: '3 min walk' },
  });
  assert.equal(newZone.status, 201);

  const newSlot = await api<{ slot: { id: string } }>('/api/slots', {
    method: 'POST',
    token: adminToken,
    body: { zoneId: 'zone-d', label: 'D-01', type: 'standard' },
  });
  assert.equal(newSlot.status, 201);

  // Driver reserves D-01
  const { startAt, endAt } = futureWindow(20, 2);
  const resD = await api<{ reservation: { id: string } }>('/api/reservations', {
    method: 'POST',
    token: driverAToken,
    body: {
      slotId: 'D-01',
      driverName: 'Driver Alpha',
      vehicleNumber: 'KA-01-AA-1111',
      vehicleType: 'Sedan',
      startAt,
      endAt,
    },
  });
  assert.equal(resD.status, 201);

  // Admin cannot deactivate D-01 while reservation is upcoming
  const deactivateBlocked = await api('/api/slots/D-01', {
    method: 'PATCH',
    token: adminToken,
    body: { isActive: false },
  });
  assert.equal(deactivateBlocked.status, 409);

  // Admin cancels reservation, then successfully deactivates D-01
  const adminCancel = await api(`/api/reservations/${resD.data.reservation.id}/cancel`, {
    method: 'POST',
    token: adminToken,
  });
  assert.equal(adminCancel.status, 200);

  const deactivateOk = await api('/api/slots/D-01', {
    method: 'PATCH',
    token: adminToken,
    body: { isActive: false },
  });
  assert.equal(deactivateOk.status, 200);

  // Attempting to book deactivated slot D-01 is rejected
  const bookInactive = await api('/api/reservations', {
    method: 'POST',
    token: driverAToken,
    body: {
      slotId: 'D-01',
      driverName: 'Driver Alpha',
      vehicleNumber: 'KA-01-AA-1111',
      vehicleType: 'Sedan',
      startAt,
      endAt,
    },
  });
  assert.equal(bookInactive.status, 409);

  // Admin can list users & visits
  const usersRes = await api<{ users: Array<{ id: string }> }>('/api/admin/users', {
    token: adminToken,
  });
  assert.equal(usersRes.status, 200);
  assert.ok(usersRes.data.users.some((u) => u.id === driverAId));

  const visitsRes = await api<{ visits: Array<{ reservation_id: string }> }>('/api/admin/visits', {
    token: adminToken,
  });
  assert.equal(visitsRes.status, 200);
  assert.ok(visitsRes.data.visits.length >= 1);
});

test('8. Analytics reflects real stored records & SSE broadcasts parking_updated', async () => {
  const analyticsEndDate = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
  const analyticsRes = await api<{
    analytics: { dataSource: { mode: string; userCreatedCount: number } };
  }>(`/api/analytics?endDate=${analyticsEndDate}`);
  assert.equal(analyticsRes.status, 200);
  assert.equal(analyticsRes.data.analytics.dataSource.mode, 'live');
  assert.ok(analyticsRes.data.analytics.dataSource.userCreatedCount >= 3);

  // Connect to SSE /api/events and trigger a reservation to verify real-time event push
  const controller = new AbortController();
  const sseRes = await fetch(`${baseUrl}/api/events`, { signal: controller.signal });
  assert.equal(sseRes.status, 200);
  const reader = sseRes.body!.getReader();
  const decoder = new TextDecoder();

  let buffer = '';
  const readChunk = async () => {
    const { value, done } = await reader.read();
    if (!done && value) {
      buffer += decoder.decode(value, { stream: true });
    }
  };

  // Read initial 'connected' frame
  await readChunk();
  assert.match(buffer, /event: connected/);

  const { startAt, endAt } = futureWindow(26, 2);
  const createRes = await api<{ reservation: { id: string } }>('/api/reservations', {
    method: 'POST',
    token: driverAToken,
    body: {
      slotId: 'A-10',
      driverName: 'Driver Alpha',
      vehicleNumber: 'KA-01-AA-1111',
      vehicleType: 'Sedan',
      startAt,
      endAt,
    },
  });
  assert.equal(createRes.status, 201);

  for (let i = 0; i < 5 && !buffer.includes('parking_updated'); i++) {
    await readChunk();
  }
  controller.abort();
  assert.match(buffer, /event: parking_updated/);
  assert.match(buffer, /reservation_created/);
});
