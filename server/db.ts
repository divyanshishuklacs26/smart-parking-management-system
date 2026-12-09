import crypto from 'crypto';
import Database from 'better-sqlite3';
import path from 'path';
import type {
  ActivityLog,
  AnalyticsComparisonMetrics,
  AnalyticsResponse,
  DerivedSlotStatus,
  ManualSlotStatus,
  NotificationItem,
  OverviewResponse,
  RecentBookingSummary,
  ReservationRecord,
  ReservationStatus,
  SlotAvailabilityItem,
  SlotOverview,
  SlotType,
  UserRole,
  Zone,
} from '../src/types/parking.ts';

const DB_PATH = process.env.CAMPUSPARK_DB_PATH?.trim()
  ? path.resolve(process.env.CAMPUSPARK_DB_PATH.trim())
  : path.resolve(process.cwd(), 'campuspark.db');
export const db = new Database(DB_PATH);

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

export function initDatabase() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS zones (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      distance_label TEXT NOT NULL DEFAULT '',
      total_slots INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS slots (
      id TEXT PRIMARY KEY,
      zone_id TEXT NOT NULL,
      label TEXT NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('standard', 'ev', 'accessible', 'compact')),
      is_active INTEGER NOT NULL DEFAULT 1,
      manual_status TEXT NOT NULL DEFAULT 'auto' CHECK(manual_status IN ('auto', 'occupied_manual', 'maintenance')),
      FOREIGN KEY (zone_id) REFERENCES zones(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT,
      role TEXT NOT NULL CHECK(role IN ('driver', 'attendant', 'admin')),
      vehicle_number TEXT NOT NULL DEFAULT '',
      vehicle_type TEXT NOT NULL DEFAULT 'Sedan',
      student_id TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      is_sample INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS reservations (
      id TEXT PRIMARY KEY,
      slot_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      driver_name TEXT NOT NULL,
      vehicle_number TEXT NOT NULL,
      vehicle_type TEXT NOT NULL,
      start_at TEXT NOT NULL,
      end_at TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('reserved', 'checked_in', 'completed', 'cancelled', 'expired')),
      notes TEXT NOT NULL DEFAULT '',
      qr_token TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      cancelled_at TEXT,
      FOREIGN KEY (slot_id) REFERENCES slots(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS visits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      reservation_id TEXT NOT NULL UNIQUE,
      entered_at TEXT NOT NULL,
      exited_at TEXT,
      checked_in_by TEXT,
      checked_out_by TEXT,
      FOREIGN KEY (reservation_id) REFERENCES reservations(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS activity_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      actor_name TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      summary TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notification_reads (
      user_id TEXT PRIMARY KEY,
      read_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      is_read INTEGER NOT NULL DEFAULT 0,
      entity_id TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_reservations_slot_time
      ON reservations(slot_id, status, start_at, end_at);
    CREATE INDEX IF NOT EXISTS idx_reservations_user
      ON reservations(user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_notifications_user
      ON notifications(user_id, is_read, created_at);
  `);

  migrateExistingSchemaIfNeeded();
  ensureQrTokenColumnAndBackfill();
  seedSampleDataIfEmpty();
  syncZoneTotalSlots();
}

function migrateExistingSchemaIfNeeded() {
  const zoneCols = db.prepare('PRAGMA table_info(zones)').all() as Array<{ name: string }>;
  if (!zoneCols.some((c) => c.name === 'total_slots')) {
    db.exec(`ALTER TABLE zones ADD COLUMN total_slots INTEGER NOT NULL DEFAULT 0`);
  }

  const slotCols = db.prepare('PRAGMA table_info(slots)').all() as Array<{ name: string }>;
  if (!slotCols.some((c) => c.name === 'is_active')) {
    db.exec(`ALTER TABLE slots ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1`);
  }

  const resCols = db.prepare('PRAGMA table_info(reservations)').all() as Array<{ name: string }>;
  if (!resCols.some((c) => c.name === 'cancelled_at')) {
    db.exec(`ALTER TABLE reservations ADD COLUMN cancelled_at TEXT`);
  }

  const userTableRow = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'`)
    .get() as { sql?: string } | undefined;
  const needsUserRoleUpgrade = Boolean(userTableRow?.sql && !userTableRow.sql.includes("'admin'"));
  const userCols = db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
  const missingStudentId = !userCols.some((c) => c.name === 'student_id');
  const missingPhone = !userCols.some((c) => c.name === 'phone');

  if (needsUserRoleUpgrade) {
    db.pragma('foreign_keys = OFF');
    const migrateTx = db.transaction(() => {
      db.exec(`
        CREATE TABLE users_new (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          email TEXT NOT NULL UNIQUE,
          password_hash TEXT,
          role TEXT NOT NULL CHECK(role IN ('driver', 'attendant', 'admin')),
          vehicle_number TEXT NOT NULL DEFAULT '',
          vehicle_type TEXT NOT NULL DEFAULT 'Sedan',
          student_id TEXT NOT NULL DEFAULT '',
          phone TEXT NOT NULL DEFAULT '',
          is_sample INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
        INSERT INTO users_new (id, name, email, password_hash, role, vehicle_number, vehicle_type, student_id, phone, is_sample, created_at)
        SELECT id, name, email, password_hash, role, vehicle_number, vehicle_type,
               ${missingStudentId ? "''" : 'student_id'},
               ${missingPhone ? "''" : 'phone'},
               is_sample, created_at
        FROM users;
        DROP TABLE users;
        ALTER TABLE users_new RENAME TO users;
      `);
    });
    migrateTx();
    db.pragma('foreign_keys = ON');
  } else {
    if (missingStudentId) {
      db.exec(`ALTER TABLE users ADD COLUMN student_id TEXT NOT NULL DEFAULT ''`);
    }
    if (missingPhone) {
      db.exec(`ALTER TABLE users ADD COLUMN phone TEXT NOT NULL DEFAULT ''`);
    }
  }
}

export function syncZoneTotalSlots(zoneId?: string) {
  if (zoneId) {
    db.prepare(
      `UPDATE zones SET total_slots = (SELECT COUNT(*) FROM slots WHERE zone_id = ? AND is_active = 1) WHERE id = ?`
    ).run(zoneId, zoneId);
    return;
  }
  db.exec(
    `UPDATE zones SET total_slots = (SELECT COUNT(*) FROM slots s WHERE s.zone_id = zones.id AND s.is_active = 1)`
  );
}

export function isVehicleCompatibleWithSlot(slotType: SlotType, vehicleType: string): {
  compatible: boolean;
  reason: string | null;
} {
  const vt = vehicleType.trim().toLowerCase();
  if (slotType === 'ev' && vt !== 'ev') {
    return {
      compatible: false,
      reason: 'EV charging bay is reserved for electric vehicles (EV)',
    };
  }
  if (slotType === 'compact' && vt === 'suv') {
    return {
      compatible: false,
      reason: 'Compact bay does not accommodate full-size SUVs',
    };
  }
  return { compatible: true, reason: null };
}

export function createNotification(
  userId: string,
  title: string,
  message: string,
  entityId = ''
) {
  db.prepare(
    `INSERT INTO notifications (user_id, title, message, is_read, entity_id, created_at)
     VALUES (?, ?, ?, 0, ?, ?)`
  ).run(userId, title, message, entityId, new Date().toISOString());
}

export function makeQrToken(reservationId: string): string {
  const secretPart = crypto.randomBytes(12).toString('base64url');
  return `CPQR.${reservationId}.${secretPart}`;
}

function ensureQrTokenColumnAndBackfill() {
  const cols = db.prepare('PRAGMA table_info(reservations)').all() as Array<{ name: string }>;
  const hasQrCol = cols.some((c) => c.name === 'qr_token');
  if (!hasQrCol) {
    db.exec(`ALTER TABLE reservations ADD COLUMN qr_token TEXT NOT NULL DEFAULT ''`);
  }

  const missing = db
    .prepare(`SELECT id FROM reservations WHERE qr_token IS NULL OR qr_token = ''`)
    .all() as Array<{ id: string }>;

  if (missing.length > 0) {
    const updateStmt = db.prepare(`UPDATE reservations SET qr_token = ? WHERE id = ?`);
    const tx = db.transaction(() => {
      for (const row of missing) {
        updateStmt.run(makeQrToken(row.id), row.id);
      }
    });
    tx();
  }

  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_reservations_qr_token ON reservations(qr_token)`);
}

function isoOffset(minutesOffset: number): string {
  return new Date(Date.now() + minutesOffset * 60_000).toISOString();
}

function seedSampleDataIfEmpty() {
  const zoneCountRow = db.prepare('SELECT COUNT(*) AS count FROM zones').get() as { count: number };
  if (zoneCountRow.count > 0) return;

  const insertSeed = db.transaction(() => {
    const insertZone = db.prepare(
      'INSERT INTO zones (id, label, description, distance_label, total_slots) VALUES (?, ?, ?, ?, ?)'
    );
    insertZone.run(
      'zone-a',
      'Zone A — Science & Engineering',
      'Main paved lot next to Engineering Quad, Physics Wing, and Computer Labs.',
      '2 min walk to Science Hall',
      10
    );
    insertZone.run(
      'zone-b',
      'Zone B — Central Library',
      'Central shaded bays near the University Library and Administration Building.',
      '1 min walk to Central Library',
      10
    );
    insertZone.run(
      'zone-c',
      'Zone C — Visitor & EV Hub',
      'North Gate solar canopy bays with Level-2 EV charging and visitor access.',
      '4 min walk to Student Union',
      10
    );

    const insertSlot = db.prepare(
      'INSERT INTO slots (id, zone_id, label, type, is_active, manual_status) VALUES (?, ?, ?, ?, 1, ?)'
    );
    const zoneASlots: Array<[string, SlotType]> = [
      ['A-01', 'accessible'],
      ['A-02', 'accessible'],
      ['A-03', 'ev'],
      ['A-04', 'ev'],
      ['A-05', 'standard'],
      ['A-06', 'standard'],
      ['A-07', 'standard'],
      ['A-08', 'standard'],
      ['A-09', 'compact'],
      ['A-10', 'compact'],
    ];
    for (const [label, type] of zoneASlots) {
      insertSlot.run(label, 'zone-a', label, type, 'auto');
    }

    const zoneBSlots: Array<[string, SlotType]> = [
      ['B-01', 'accessible'],
      ['B-02', 'standard'],
      ['B-03', 'standard'],
      ['B-04', 'standard'],
      ['B-05', 'standard'],
      ['B-06', 'standard'],
      ['B-07', 'compact'],
      ['B-08', 'compact'],
      ['B-09', 'ev'],
      ['B-10', 'standard'],
    ];
    for (const [label, type] of zoneBSlots) {
      insertSlot.run(label, 'zone-b', label, type, 'auto');
    }

    const zoneCSlots: Array<[string, SlotType]> = [
      ['C-01', 'ev'],
      ['C-02', 'ev'],
      ['C-03', 'ev'],
      ['C-04', 'standard'],
      ['C-05', 'standard'],
      ['C-06', 'compact'],
      ['C-07', 'compact'],
      ['C-08', 'accessible'],
      ['C-09', 'standard'],
      ['C-10', 'standard'],
    ];
    for (const [label, type] of zoneCSlots) {
      insertSlot.run(label, 'zone-c', label, type, 'auto');
    }

    const nowIso = new Date().toISOString();
    const insertUser = db.prepare(
      `INSERT INTO users (id, name, email, password_hash, role, vehicle_number, vehicle_type, is_sample, created_at)
       VALUES (?, ?, ?, NULL, 'driver', ?, ?, ?, ?)`
    );

    // Demo driver profile (can be accessed via "Continue as Demo Driver" button for viva)
    insertUser.run('usr-demo-driver', 'Aarav Mehta', 'aarav.mehta@campus.edu', 'KA-05-MJ-4821', 'Sedan', 1, nowIso);
    // Sample campus roster drivers for realistic multi-vehicle activity
    insertUser.run('usr-sample-1', 'Prof. Elena Rostova', 'e.rostova@campus.edu', 'KA-01-AB-9034', 'SUV', 1, nowIso);
    insertUser.run('usr-sample-2', 'Nadia Chen', 'nadia.chen@campus.edu', 'KA-03-EV-2219', 'EV', 1, nowIso);
    insertUser.run('usr-sample-3', 'Marcus Vance', 'm.vance@campus.edu', 'KA-04-CD-7740', 'Compact', 1, nowIso);
    insertUser.run('usr-sample-4', 'Priya Nair', 'priya.nair@campus.edu', 'KA-02-EF-1185', 'Sedan', 1, nowIso);

    const insertResRaw = db.prepare(
      `INSERT INTO reservations (id, slot_id, user_id, driver_name, vehicle_number, vehicle_type, start_at, end_at, status, notes, qr_token, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insertRes = {
      run: (
        id: string,
        slotId: string,
        userId: string,
        driverName: string,
        vehicleNumber: string,
        vehicleType: string,
        startAt: string,
        endAt: string,
        status: string,
        notes: string,
        createdAt: string
      ) =>
        insertResRaw.run(
          id,
          slotId,
          userId,
          driverName,
          vehicleNumber,
          vehicleType,
          startAt,
          endAt,
          status,
          notes,
          makeQrToken(id),
          createdAt
        ),
    };
    const insertVisit = db.prepare(
      `INSERT INTO visits (reservation_id, entered_at, exited_at, checked_in_by, checked_out_by)
       VALUES (?, ?, ?, ?, ?)`
    );

    // Currently occupied (checked_in)
    insertRes.run(
      'RES-2026-1001',
      'A-03',
      'usr-sample-2',
      'Nadia Chen',
      'KA-03-EV-2219',
      'EV',
      isoOffset(-90),
      isoOffset(150),
      'checked_in',
      'Robotics Lab morning session',
      isoOffset(-180)
    );
    insertVisit.run('RES-2026-1001', isoOffset(-84), null, 'Gate Attendant Desk', null);

    insertRes.run(
      'RES-2026-1002',
      'A-05',
      'usr-sample-1',
      'Prof. Elena Rostova',
      'KA-01-AB-9034',
      'SUV',
      isoOffset(-60),
      isoOffset(180),
      'checked_in',
      'Department faculty seminar',
      isoOffset(-240)
    );
    insertVisit.run('RES-2026-1002', isoOffset(-55), null, 'Gate Attendant Desk', null);

    insertRes.run(
      'RES-2026-1003',
      'B-02',
      'usr-sample-4',
      'Priya Nair',
      'KA-02-EF-1185',
      'Sedan',
      isoOffset(-45),
      isoOffset(120),
      'checked_in',
      'Library research desk',
      isoOffset(-120)
    );
    insertVisit.run('RES-2026-1003', isoOffset(-40), null, 'Gate Attendant Desk', null);

    insertRes.run(
      'RES-2026-1004',
      'C-04',
      'usr-sample-3',
      'Marcus Vance',
      'KA-04-CD-7740',
      'Compact',
      isoOffset(-30),
      isoOffset(90),
      'checked_in',
      'Visitor hub appointment',
      isoOffset(-90)
    );
    insertVisit.run('RES-2026-1004', isoOffset(-26), null, 'Gate Attendant Desk', null);

    // Currently reserved (active/upcoming today -> Yellow on dashboard)
    insertRes.run(
      'RES-2026-1005',
      'A-06',
      'usr-demo-driver',
      'Aarav Mehta',
      'KA-05-MJ-4821',
      'Sedan',
      isoOffset(15),
      isoOffset(195),
      'reserved',
      'Afternoon Computer Networks lecture',
      isoOffset(-40)
    );

    insertRes.run(
      'RES-2026-1006',
      'B-03',
      'usr-sample-1',
      'Prof. Elena Rostova',
      'KA-01-AB-9034',
      'SUV',
      isoOffset(30),
      isoOffset(150),
      'reserved',
      'Academic council briefing',
      isoOffset(-75)
    );

    insertRes.run(
      'RES-2026-1007',
      'B-04',
      'usr-sample-2',
      'Nadia Chen',
      'KA-03-EV-2219',
      'EV',
      isoOffset(-10),
      isoOffset(110),
      'reserved',
      'Thesis review meeting',
      isoOffset(-100)
    );

    insertRes.run(
      'RES-2026-1008',
      'C-05',
      'usr-sample-4',
      'Priya Nair',
      'KA-02-EF-1185',
      'Sedan',
      isoOffset(45),
      isoOffset(225),
      'reserved',
      'Guest symposium shuttle pickup',
      isoOffset(-50)
    );

    // Completed visits from earlier today
    insertRes.run(
      'RES-2026-0994',
      'A-07',
      'usr-demo-driver',
      'Aarav Mehta',
      'KA-05-MJ-4821',
      'Sedan',
      isoOffset(-360),
      isoOffset(-210),
      'completed',
      'Morning lab workshop',
      isoOffset(-600)
    );
    insertVisit.run(
      'RES-2026-0994',
      isoOffset(-352),
      isoOffset(-218),
      'Gate Attendant Desk',
      'Gate Attendant Desk'
    );

    insertRes.run(
      'RES-2026-0995',
      'B-05',
      'usr-sample-3',
      'Marcus Vance',
      'KA-04-CD-7740',
      'Compact',
      isoOffset(-300),
      isoOffset(-180),
      'completed',
      'Library archive return',
      isoOffset(-480)
    );
    insertVisit.run(
      'RES-2026-0995',
      isoOffset(-295),
      isoOffset(-188),
      'Gate Attendant Desk',
      'Gate Attendant Desk'
    );

    insertRes.run(
      'RES-2026-0996',
      'A-08',
      'usr-sample-4',
      'Priya Nair',
      'KA-02-EF-1185',
      'Sedan',
      isoOffset(-420),
      isoOffset(-300),
      'cancelled',
      'Schedule moved online',
      isoOffset(-720)
    );

    const insertActivity = db.prepare(
      `INSERT INTO activity_logs (action, entity_type, entity_id, actor_name, actor_role, summary, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    insertActivity.run(
      'check_in',
      'reservation',
      'RES-2026-1004',
      'Gate Attendant Desk',
      'attendant',
      'Checked in KA-04-CD-7740 at slot C-01 (Zone C)',
      isoOffset(-26)
    );
    insertActivity.run(
      'reserve',
      'reservation',
      'RES-2026-1005',
      'Aarav Mehta',
      'driver',
      'Reserved slot A-06 in Zone A for KA-05-MJ-4821',
      isoOffset(-40)
    );
    insertActivity.run(
      'check_in',
      'reservation',
      'RES-2026-1003',
      'Gate Attendant Desk',
      'attendant',
      'Checked in KA-02-EF-1185 at slot B-02 (Zone B)',
      isoOffset(-40)
    );
    insertActivity.run(
      'check_out',
      'reservation',
      'RES-2026-0995',
      'Gate Attendant Desk',
      'attendant',
      'Checked out KA-04-CD-7740 from slot B-05 (slot released)',
      isoOffset(-188)
    );
    insertActivity.run(
      'check_out',
      'reservation',
      'RES-2026-0994',
      'Aarav Mehta',
      'driver',
      'Completed visit and released slot A-07 in Zone A',
      isoOffset(-218)
    );
  });

  insertSeed();
}

export function expireStaleReservations(): number {
  const nowIso = new Date().toISOString();
  const tx = db.transaction(() => {
    const stale = db
      .prepare(
        `SELECT id, slot_id, vehicle_number FROM reservations
         WHERE status = 'reserved' AND end_at <= ?`
      )
      .all(nowIso) as Array<{ id: string; slot_id: string; vehicle_number: string }>;

    if (stale.length === 0) return 0;

    const updateStmt = db.prepare(`UPDATE reservations SET status = 'expired' WHERE id = ?`);
    const logStmt = db.prepare(
      `INSERT INTO activity_logs (action, entity_type, entity_id, actor_name, actor_role, summary, created_at)
       VALUES ('expire', 'reservation', ?, 'System Scheduler', 'system', ?, ?)`
    );

    for (const row of stale) {
      updateStmt.run(row.id);
      logStmt.run(
        row.id,
        `Expired unclaimed reservation ${row.id} (${row.vehicle_number}) for slot ${row.slot_id}`,
        nowIso
      );
    }

    return stale.length;
  });

  return tx();
}

export function logActivity(
  action: string,
  entityType: string,
  entityId: string,
  actorName: string,
  actorRole: string,
  summary: string
) {
  db.prepare(
    `INSERT INTO activity_logs (action, entity_type, entity_id, actor_name, actor_role, summary, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(action, entityType, entityId, actorName, actorRole, summary, new Date().toISOString());
}

export function getParkingOverview(includeDriverDetails: boolean): OverviewResponse {
  expireStaleReservations();

  const zones = db
    .prepare('SELECT id, label, description, distance_label FROM zones ORDER BY id ASC')
    .all() as Array<{ id: string; label: string; description: string; distance_label: string }>;

  const slots = db
    .prepare(
      `SELECT s.id, s.zone_id, z.label AS zone_label, s.label, s.type, s.is_active, s.manual_status
       FROM slots s
       JOIN zones z ON z.id = s.zone_id
       ORDER BY s.zone_id ASC, s.label ASC`
    )
    .all() as Array<{
      id: string;
      zone_id: string;
      zone_label: string;
      label: string;
      type: SlotType;
      is_active: number;
      manual_status: ManualSlotStatus;
    }>;

  const activeReservations = db
    .prepare(
      `SELECT id, slot_id, driver_name, vehicle_number, vehicle_type, start_at, end_at, status
       FROM reservations
       WHERE status IN ('reserved', 'checked_in')
       ORDER BY start_at ASC`
    )
    .all() as Array<{
      id: string;
      slot_id: string;
      driver_name: string;
      vehicle_number: string;
      vehicle_type: string;
      start_at: string;
      end_at: string;
      status: ReservationStatus;
    }>;

  const nowMs = Date.now();
  const upcomingHorizonMs = nowMs + 4 * 60 * 60_000;

  const slotOverviews: SlotOverview[] = slots.map((slot) => {
    const slotBookings = activeReservations.filter((r) => r.slot_id === slot.id);
    const checkedInBooking = slotBookings.find((r) => r.status === 'checked_in') ?? null;
    const currentOrNearReserved =
      slotBookings.find((r) => {
        if (r.status !== 'reserved') return false;
        const startMs = Date.parse(r.start_at);
        const endMs = Date.parse(r.end_at);
        return startMs <= upcomingHorizonMs && endMs > nowMs;
      }) ?? null;

    let currentStatus: DerivedSlotStatus = 'available';
    if (slot.is_active === 0 || slot.manual_status === 'maintenance') {
      currentStatus = 'maintenance';
    } else if (slot.manual_status === 'occupied_manual' || checkedInBooking) {
      currentStatus = 'occupied';
    } else if (currentOrNearReserved) {
      currentStatus = 'reserved';
    }

    const focusRes = checkedInBooking ?? currentOrNearReserved;

    return {
      id: slot.id,
      zoneId: slot.zone_id,
      zoneLabel: slot.zone_label,
      label: slot.label,
      type: slot.type,
      isActive: Boolean(slot.is_active),
      manualStatus: slot.manual_status,
      currentStatus,
      activeReservation: focusRes
        ? {
            id: focusRes.id,
            driverName: includeDriverDetails ? focusRes.driver_name : 'Campus Permit Holder',
            vehicleNumber: includeDriverDetails ? focusRes.vehicle_number : 'Registered Vehicle',
            vehicleType: focusRes.vehicle_type,
            startAt: focusRes.start_at,
            endAt: focusRes.end_at,
            status: focusRes.status,
          }
        : null,
      upcomingCount: slotBookings.filter((r) => r.status === 'reserved').length,
    };
  });

  const zoneSummaries = zones.map((z) => {
    const zSlots = slotOverviews.filter((s) => s.zoneId === z.id);
    return {
      id: z.id,
      label: z.label,
      description: z.description,
      distanceLabel: z.distance_label,
      total: zSlots.length,
      available: zSlots.filter((s) => s.currentStatus === 'available').length,
      occupied: zSlots.filter((s) => s.currentStatus === 'occupied').length,
      reserved: zSlots.filter((s) => s.currentStatus === 'reserved').length,
      maintenance: zSlots.filter((s) => s.currentStatus === 'maintenance').length,
    };
  });

  const summary = {
    total: slotOverviews.length,
    available: slotOverviews.filter((s) => s.currentStatus === 'available').length,
    occupied: slotOverviews.filter((s) => s.currentStatus === 'occupied').length,
    reserved: slotOverviews.filter((s) => s.currentStatus === 'reserved').length,
    maintenance: slotOverviews.filter((s) => s.currentStatus === 'maintenance').length,
  };

  const rawLogs = db
    .prepare(
      `SELECT id, action, entity_type, entity_id, actor_name, actor_role, summary, created_at
       FROM activity_logs
       ORDER BY id DESC
       LIMIT 12`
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

  const recentActivity: ActivityLog[] = rawLogs.map((l) => ({
    id: l.id,
    action: l.action,
    entityType: l.entity_type,
    entityId: l.entity_id,
    actorName: includeDriverDetails ? l.actor_name : l.actor_role === 'attendant' ? 'Gate Attendant' : 'Campus Driver',
    actorRole: l.actor_role,
    summary: l.summary,
    createdAt: l.created_at,
  }));

  const recentBookingRows = db
    .prepare(
      `SELECT r.id, s.label AS slot_label, z.label AS zone_label, r.vehicle_type, r.vehicle_number,
              r.start_at, r.end_at, r.status
       FROM reservations r
       JOIN slots s ON s.id = r.slot_id
       JOIN zones z ON z.id = s.zone_id
       ORDER BY r.created_at DESC
       LIMIT 8`
    )
    .all() as Array<{
      id: string;
      slot_label: string;
      zone_label: string;
      vehicle_type: string;
      vehicle_number: string;
      start_at: string;
      end_at: string;
      status: ReservationStatus;
    }>;

  const recentBookings: RecentBookingSummary[] = recentBookingRows.map((b) => ({
    id: b.id,
    slotLabel: b.slot_label,
    zoneLabel: b.zone_label,
    vehicleType: b.vehicle_type,
    vehicleLabel: includeDriverDetails ? b.vehicle_number : `${b.vehicle_type} Permit`,
    startAt: b.start_at,
    endAt: b.end_at,
    status: b.status,
  }));

  return {
    summary,
    zones: zoneSummaries,
    slots: slotOverviews,
    recentActivity,
    recentBookings,
    trackingNotice:
      'Statuses reflect verified reservations and attendant gate check-ins in the database (software-tracked, no physical IoT sensors).',
  };
}

export function getWindowAvailability(
  startAt: string,
  endAt: string,
  zoneId?: string,
  vehicleType?: string
): SlotAvailabilityItem[] {
  expireStaleReservations();

  const slots = (
    zoneId
      ? db
          .prepare(
            `SELECT s.id, s.zone_id, z.label AS zone_label, s.label, s.type, s.is_active, s.manual_status
             FROM slots s JOIN zones z ON z.id = s.zone_id
             WHERE s.zone_id = ?
             ORDER BY s.label ASC`
          )
          .all(zoneId)
      : db
          .prepare(
            `SELECT s.id, s.zone_id, z.label AS zone_label, s.label, s.type, s.is_active, s.manual_status
             FROM slots s JOIN zones z ON z.id = s.zone_id
             ORDER BY s.zone_id ASC, s.label ASC`
          )
          .all()
  ) as Array<{
    id: string;
    zone_id: string;
    zone_label: string;
    label: string;
    type: SlotType;
    is_active: number;
    manual_status: ManualSlotStatus;
  }>;

  const conflictStmt = db.prepare(
    `SELECT id, start_at, end_at, status FROM reservations
     WHERE slot_id = ?
       AND status IN ('reserved', 'checked_in')
       AND start_at < ?
       AND end_at > ?
     LIMIT 1`
  );

  return slots.map((slot) => {
    if (slot.is_active === 0) {
      return {
        id: slot.id,
        zoneId: slot.zone_id,
        zoneLabel: slot.zone_label,
        label: slot.label,
        type: slot.type,
        isActive: false,
        manualStatus: slot.manual_status,
        availableForWindow: false,
        conflictReason: 'Slot deactivated by administrator',
      };
    }
    if (slot.manual_status === 'maintenance') {
      return {
        id: slot.id,
        zoneId: slot.zone_id,
        zoneLabel: slot.zone_label,
        label: slot.label,
        type: slot.type,
        isActive: true,
        manualStatus: slot.manual_status,
        availableForWindow: false,
        conflictReason: 'Marked under maintenance by parking operations',
      };
    }
    if (slot.manual_status === 'occupied_manual') {
      return {
        id: slot.id,
        zoneId: slot.zone_id,
        zoneLabel: slot.zone_label,
        label: slot.label,
        type: slot.type,
        isActive: true,
        manualStatus: slot.manual_status,
        availableForWindow: false,
        conflictReason: 'Marked occupied at gate by attendant',
      };
    }

    if (vehicleType) {
      const compat = isVehicleCompatibleWithSlot(slot.type, vehicleType);
      if (!compat.compatible) {
        return {
          id: slot.id,
          zoneId: slot.zone_id,
          zoneLabel: slot.zone_label,
          label: slot.label,
          type: slot.type,
          isActive: true,
          manualStatus: slot.manual_status,
          availableForWindow: false,
          conflictReason: compat.reason,
        };
      }
    }

    const conflict = conflictStmt.get(slot.id, endAt, startAt) as
      | { id: string; start_at: string; end_at: string; status: string }
      | undefined;

    if (conflict) {
      return {
        id: slot.id,
        zoneId: slot.zone_id,
        zoneLabel: slot.zone_label,
        label: slot.label,
        type: slot.type,
        isActive: true,
        manualStatus: slot.manual_status,
        availableForWindow: false,
        conflictReason: `Booked (${conflict.id}) during overlapping window`,
      };
    }

    return {
      id: slot.id,
      zoneId: slot.zone_id,
      zoneLabel: slot.zone_label,
      label: slot.label,
      type: slot.type,
      isActive: true,
      manualStatus: slot.manual_status,
      availableForWindow: true,
      conflictReason: null,
    };
  });
}

export function mapReservationRows(
  rows: Array<{
    id: string;
    slot_id: string;
    slot_label: string;
    slot_type: SlotType;
    zone_id: string;
    zone_label: string;
    user_id: string;
    driver_name: string;
    vehicle_number: string;
    vehicle_type: string;
    start_at: string;
    end_at: string;
    status: ReservationStatus;
    notes: string;
    qr_token: string;
    created_at: string;
    cancelled_at?: string | null;
    entered_at: string | null;
    exited_at: string | null;
    checked_in_by: string | null;
    checked_out_by: string | null;
  }>
): ReservationRecord[] {
  return rows.map((r) => ({
    id: r.id,
    slotId: r.slot_id,
    slotLabel: r.slot_label,
    slotType: r.slot_type,
    zoneId: r.zone_id,
    zoneLabel: r.zone_label,
    userId: r.user_id,
    driverName: r.driver_name,
    vehicleNumber: r.vehicle_number,
    vehicleType: r.vehicle_type,
    startAt: r.start_at,
    endAt: r.end_at,
    status: r.status,
    notes: r.notes,
    qrToken: r.qr_token,
    createdAt: r.created_at,
    cancelledAt: r.cancelled_at ?? null,
    visit: r.entered_at
      ? {
          enteredAt: r.entered_at,
          exitedAt: r.exited_at,
          checkedInBy: r.checked_in_by,
          checkedOutBy: r.checked_out_by,
        }
      : null,
  }));
}

export function getAllZones(): Zone[] {
  const rows = db
    .prepare('SELECT id, label, description, distance_label, total_slots FROM zones ORDER BY id ASC')
    .all() as Array<{
      id: string;
      label: string;
      description: string;
      distance_label: string;
      total_slots: number;
    }>;
  return rows.map((r) => ({
    id: r.id,
    label: r.label,
    description: r.description,
    distanceLabel: r.distance_label,
    totalSlots: r.total_slots,
  }));
}

export interface AnalyticsQueryOptions {
  startDate?: string;
  endDate?: string;
  zoneId?: string;
  compareDayA?: string;
  compareDayB?: string;
  tzOffsetMinutes?: number;
}

const SEEDED_SAMPLE_RESERVATION_IDS = new Set([
  'RES-2026-0994',
  'RES-2026-0995',
  'RES-2026-0996',
  'RES-2026-1001',
  'RES-2026-1002',
  'RES-2026-1003',
  'RES-2026-1004',
  'RES-2026-1005',
  'RES-2026-1006',
  'RES-2026-1007',
  'RES-2026-1008',
]);

function isValidYmd(val?: string): val is string {
  return Boolean(val && /^\d{4}-\d{2}-\d{2}$/.test(val));
}

function toLocalYmd(ms: number, tzOffsetMinutes: number): string {
  return new Date(ms - tzOffsetMinutes * 60_000).toISOString().slice(0, 10);
}

function toLocalHour(ms: number, tzOffsetMinutes: number): number {
  return new Date(ms - tzOffsetMinutes * 60_000).getUTCHours();
}

function localDayStartMs(ymd: string, tzOffsetMinutes: number): number {
  const [y, m, d] = ymd.split('-').map(Number);
  return Date.UTC(y, m - 1, d, 0, 0, 0, 0) + tzOffsetMinutes * 60_000;
}

function shiftYmd(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays, 0, 0, 0, 0));
  return dt.toISOString().slice(0, 10);
}

function formatShortDayLabel(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

function getLocalWeekMonday(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const day = dt.getUTCDay(); // 0=Sun..6=Sat
  const diffToMon = day === 0 ? -6 : 1 - day;
  dt.setUTCDate(dt.getUTCDate() + diffToMon);
  return dt.toISOString().slice(0, 10);
}

function formatMonthLabel(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, 1));
  return dt.toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
}

interface AnalyticsReservationRow {
  id: string;
  slot_id: string;
  slot_label: string;
  slot_type: SlotType;
  zone_id: string;
  zone_label: string;
  start_at: string;
  end_at: string;
  status: ReservationStatus;
  user_is_sample: number;
  entered_at: string | null;
  exited_at: string | null;
}

function computeComparisonBlock(
  label: string,
  rangeStartYmd: string,
  rangeEndYmd: string,
  rows: AnalyticsReservationRow[],
  tzOffsetMinutes: number
): AnalyticsComparisonMetrics {
  const startMs = localDayStartMs(rangeStartYmd, tzOffsetMinutes);
  const endMs = localDayStartMs(rangeEndYmd, tzOffsetMinutes) + 86_400_000;

  const matching = rows.filter((r) => {
    const s = Date.parse(r.start_at);
    const e = Date.parse(r.end_at);
    return s < endMs && e > startMs;
  });

  const totalBookings = matching.length;
  const checkedInOrCompleted = matching.filter(
    (r) => r.status === 'checked_in' || r.status === 'completed'
  ).length;
  const cancelledCount = matching.filter((r) => r.status === 'cancelled').length;
  const cancellationRate =
    totalBookings > 0 ? Math.round((cancelledCount / totalBookings) * 1000) / 10 : 0;

  const durations: number[] = [];
  for (const r of matching) {
    if (r.entered_at && r.exited_at) {
      const mins = (Date.parse(r.exited_at) - Date.parse(r.entered_at)) / 60_000;
      if (mins >= 0) durations.push(mins);
    }
  }
  const avgDurationMinutes =
    durations.length > 0
      ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length)
      : 0;

  // Compute peak hour across rows in this window
  const hourCounts = new Map<number, number>();
  for (const r of matching) {
    if (r.status === 'cancelled' || r.status === 'expired') continue;
    const s = Math.max(Date.parse(r.start_at), startMs);
    const e = Math.min(Date.parse(r.end_at), endMs);
    for (let h = 6; h <= 22; h++) {
      // Sample each day in range? Simply match local hour if booking overlaps hour h
      let overlapsHour = false;
      for (let dYmd = rangeStartYmd; dYmd <= rangeEndYmd; dYmd = shiftYmd(dYmd, 1)) {
        const hStart = localDayStartMs(dYmd, tzOffsetMinutes) + h * 3_600_000;
        const hEnd = hStart + 3_600_000;
        if (s < hEnd && e > hStart) {
          overlapsHour = true;
          break;
        }
      }
      if (overlapsHour) {
        hourCounts.set(h, (hourCounts.get(h) ?? 0) + 1);
      }
    }
  }

  let peakHourLabel: string | null = null;
  let peakVal = 0;
  for (const [h, count] of hourCounts.entries()) {
    if (count > peakVal) {
      peakVal = count;
      peakHourLabel = `${String(h).padStart(2, '0')}:00`;
    }
  }

  const rangeLabel =
    rangeStartYmd === rangeEndYmd
      ? formatShortDayLabel(rangeStartYmd)
      : `${formatShortDayLabel(rangeStartYmd)} – ${formatShortDayLabel(rangeEndYmd)}`;

  return {
    label,
    rangeLabel,
    totalBookings,
    checkedInOrCompleted,
    cancelledCount,
    cancellationRate,
    avgDurationMinutes,
    peakHourLabel,
  };
}

export function getAnalyticsData(options: AnalyticsQueryOptions = {}): AnalyticsResponse {
  expireStaleReservations();
  const overview = getParkingOverview(false);

  const tzOffsetMinutes =
    typeof options.tzOffsetMinutes === 'number' &&
    Number.isFinite(options.tzOffsetMinutes) &&
    Math.abs(options.tzOffsetMinutes) <= 840
      ? Math.trunc(options.tzOffsetMinutes)
      : 0;

  const todayYmd = toLocalYmd(Date.now(), tzOffsetMinutes);
  let endDate = isValidYmd(options.endDate) ? options.endDate : todayYmd;
  let startDate = isValidYmd(options.startDate) ? options.startDate : shiftYmd(endDate, -29);
  if (startDate > endDate) {
    const tmp = startDate;
    startDate = endDate;
    endDate = tmp;
  }

  const zoneIdFilter =
    options.zoneId && options.zoneId !== 'all' ? options.zoneId.trim() : 'all';

  const compareDayA = isValidYmd(options.compareDayA) ? options.compareDayA : endDate;
  const compareDayB = isValidYmd(options.compareDayB)
    ? options.compareDayB
    : shiftYmd(endDate, -1);

  const rangeStartMs = localDayStartMs(startDate, tzOffsetMinutes);
  const rangeEndMs = localDayStartMs(endDate, tzOffsetMinutes) + 86_400_000;
  const rangeStartIso = new Date(rangeStartMs).toISOString();
  const rangeEndIso = new Date(rangeEndMs).toISOString();

  // Pull all reservations matching the zone filter (and check date range in JS + SQL cleanly)
  const zoneWhereSql = zoneIdFilter !== 'all' ? 'WHERE s.zone_id = ?' : '';
  const zoneParams = zoneIdFilter !== 'all' ? [zoneIdFilter] : [];

  const allZoneReservations = db
    .prepare(
      `SELECT
         r.id,
         r.slot_id,
         s.label AS slot_label,
         s.type AS slot_type,
         s.zone_id,
         z.label AS zone_label,
         r.start_at,
         r.end_at,
         r.status,
         COALESCE(u.is_sample, 0) AS user_is_sample,
         v.entered_at,
         v.exited_at
       FROM reservations r
       JOIN slots s ON s.id = r.slot_id
       JOIN zones z ON z.id = s.zone_id
       LEFT JOIN users u ON u.id = r.user_id
       LEFT JOIN visits v ON v.reservation_id = r.id
       ${zoneWhereSql}
       ORDER BY r.start_at ASC`
    )
    .all(...zoneParams) as AnalyticsReservationRow[];

  const rangeReservations = db
    .prepare(
      `SELECT
         r.id,
         r.slot_id,
         s.label AS slot_label,
         s.type AS slot_type,
         s.zone_id,
         z.label AS zone_label,
         r.start_at,
         r.end_at,
         r.status,
         COALESCE(u.is_sample, 0) AS user_is_sample,
         v.entered_at,
         v.exited_at
       FROM reservations r
       JOIN slots s ON s.id = r.slot_id
       JOIN zones z ON z.id = s.zone_id
       LEFT JOIN users u ON u.id = r.user_id
       LEFT JOIN visits v ON v.reservation_id = r.id
       WHERE r.start_at < ? AND r.end_at > ?
       ${zoneIdFilter !== 'all' ? 'AND s.zone_id = ?' : ''}
       ORDER BY r.start_at ASC`
    )
    .all(
      ...(zoneIdFilter !== 'all'
        ? [rangeEndIso, rangeStartIso, zoneIdFilter]
        : [rangeEndIso, rangeStartIso])
    ) as AnalyticsReservationRow[];

  // Data provenance check: never disguise sample-only data or invent records
  let userCreatedCount = 0;
  let sampleRecordCount = 0;
  for (const r of rangeReservations) {
    const isSeeded = r.user_is_sample === 1 && SEEDED_SAMPLE_RESERVATION_IDS.has(r.id);
    if (isSeeded) sampleRecordCount++;
    else userCreatedCount++;
  }

  let dataMode: 'live' | 'sample_only' | 'empty' = 'live';
  let dataNotice = `Showing metrics computed from ${rangeReservations.length} stored reservations (${userCreatedCount} live user booking${userCreatedCount === 1 ? '' : 's'}).`;
  if (rangeReservations.length === 0) {
    dataMode = 'empty';
    dataNotice =
      'No stored reservations or gate visits match this date and zone selection. Reset filters or create a reservation to populate charts.';
  } else if (userCreatedCount === 0) {
    dataMode = 'sample_only';
    dataNotice = `Sample Dataset Active — Showing ${sampleRecordCount} pre-seeded campus sample records because no user-created bookings match this window yet.`;
  }

  // Visit Metrics inside filtered range
  let totalVisits = 0;
  let activeGateVisits = 0;
  let completedVisits = 0;
  const completedDurations: number[] = [];

  for (const r of rangeReservations) {
    if (r.entered_at) {
      totalVisits++;
      if (!r.exited_at) {
        activeGateVisits++;
      } else {
        completedVisits++;
        const mins = (Date.parse(r.exited_at) - Date.parse(r.entered_at)) / 60_000;
        if (mins >= 0) completedDurations.push(mins);
      }
    }
  }
  const avgDurationMinutes =
    completedDurations.length > 0
      ? Math.round(completedDurations.reduce((a, b) => a + b, 0) / completedDurations.length)
      : 0;

  // Status Breakdown inside filtered range
  const allStatuses: ReservationStatus[] = [
    'reserved',
    'checked_in',
    'completed',
    'cancelled',
    'expired',
  ];
  const statusMap = new Map<ReservationStatus, number>();
  for (const r of rangeReservations) {
    statusMap.set(r.status, (statusMap.get(r.status) ?? 0) + 1);
  }
  const statusBreakdown = allStatuses.map((status) => ({
    status,
    count: statusMap.get(status) ?? 0,
  }));

  const totalReservations = rangeReservations.length;
  const cancelledCount = statusMap.get('cancelled') ?? 0;
  const expiredCount = statusMap.get('expired') ?? 0;
  const completedCount = statusMap.get('completed') ?? 0;
  const activeCount = (statusMap.get('reserved') ?? 0) + (statusMap.get('checked_in') ?? 0);
  const cancellationRate =
    totalReservations > 0 ? Math.round((cancelledCount / totalReservations) * 1000) / 10 : 0;
  const completionRate =
    totalReservations > 0 ? Math.round((completedCount / totalReservations) * 1000) / 10 : 0;

  // Capacity for filtered zone(s)
  const relevantZones =
    zoneIdFilter !== 'all'
      ? overview.zones.filter((z) => z.id === zoneIdFilter)
      : overview.zones;
  const filteredTotalCapacity = Math.max(
    1,
    relevantZones.reduce((sum, z) => sum + z.total, 0)
  );
  const filteredCurrentUsed = relevantZones.reduce((sum, z) => sum + z.occupied + z.reserved, 0);
  const overallOccupancyRate = Math.round((filteredCurrentUsed / filteredTotalCapacity) * 100);

  // Slot Type Breakdown inside filtered range
  const slotRows = (
    zoneIdFilter !== 'all'
      ? db
          .prepare('SELECT id, zone_id, label, type FROM slots WHERE zone_id = ? ORDER BY label ASC')
          .all(zoneIdFilter)
      : db
          .prepare('SELECT id, zone_id, label, type FROM slots ORDER BY zone_id ASC, label ASC')
          .all()
  ) as Array<{ id: string; zone_id: string; label: string; type: SlotType }>;

  const slotTypeTotals = new Map<SlotType, number>();
  for (const s of slotRows) {
    slotTypeTotals.set(s.type, (slotTypeTotals.get(s.type) ?? 0) + 1);
  }
  const slotTypeBookings = new Map<SlotType, number>();
  for (const r of rangeReservations) {
    slotTypeBookings.set(r.slot_type, (slotTypeBookings.get(r.slot_type) ?? 0) + 1);
  }
  const slotTypesOrder: SlotType[] = ['standard', 'ev', 'compact', 'accessible'];
  const slotTypeBreakdown = slotTypesOrder
    .filter((t) => (slotTypeTotals.get(t) ?? 0) > 0 || (slotTypeBookings.get(t) ?? 0) > 0)
    .map((type) => ({
      type,
      totalSlots: slotTypeTotals.get(type) ?? 0,
      reservationsCount: slotTypeBookings.get(type) ?? 0,
    }));

  // Hourly Demand (06:00 – 22:00) across the filtered date range & zone
  const hours = [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22];
  const dayList: string[] = [];
  for (let d = startDate; d <= endDate && dayList.length < 90; d = shiftYmd(d, 1)) {
    dayList.push(d);
  }

  const activeRangeRows = rangeReservations.filter(
    (r) => r.status === 'reserved' || r.status === 'checked_in' || r.status === 'completed'
  );

  const hourlyDemand = hours.map((hour) => {
    let bookedCount = 0;
    let checkedInCount = 0;

    for (const r of activeRangeRows) {
      const s = Date.parse(r.start_at);
      const e = Date.parse(r.end_at);

      // Check if booking overlaps this hour on any day in the selected window
      for (const ymd of dayList) {
        const winStart = localDayStartMs(ymd, tzOffsetMinutes) + hour * 3_600_000;
        const winEnd = winStart + 3_600_000;
        if (s < winEnd && e > winStart) {
          if (r.status === 'checked_in') checkedInCount++;
          else bookedCount++;
          break;
        }
      }
    }

    return {
      hour,
      hourLabel: `${String(hour).padStart(2, '0')}:00`,
      bookedCount,
      checkedInCount,
    };
  });

  let peakHourLabel: string | null = null;
  let peakHourCount = 0;
  for (const h of hourlyDemand) {
    const total = h.bookedCount + h.checkedInCount;
    if (total > peakHourCount) {
      peakHourCount = total;
      peakHourLabel = h.hourLabel;
    }
  }

  // Daily Parking Occupancy across selected window (cap display to latest 31 days for visual clarity)
  const displayDays = dayList.length > 31 ? dayList.slice(-31) : dayList;
  const dailyOccupancy = displayDays.map((ymd) => {
    const dStart = localDayStartMs(ymd, tzOffsetMinutes);
    const dEnd = dStart + 86_400_000;
    const dayRows = rangeReservations.filter((r) => {
      const s = Date.parse(r.start_at);
      const e = Date.parse(r.end_at);
      return s < dEnd && e > dStart;
    });

    const occupiedOrCompleted = dayRows.filter(
      (r) => r.status === 'checked_in' || r.status === 'completed'
    ).length;
    const reserved = dayRows.filter((r) => r.status === 'reserved').length;
    const cancelled = dayRows.filter((r) => r.status === 'cancelled').length;
    const uniqueUsedSlots = new Set(
      dayRows
        .filter((r) => r.status === 'reserved' || r.status === 'checked_in' || r.status === 'completed')
        .map((r) => r.slot_id)
    ).size;

    return {
      date: ymd,
      label: formatShortDayLabel(ymd),
      totalBookings: dayRows.length,
      occupiedOrCompleted,
      reserved,
      cancelled,
      occupancyRate: Math.min(100, Math.round((uniqueUsedSlots / filteredTotalCapacity) * 100)),
    };
  });

  // Weekly Trends grouped by Monday week start (across stored records matching zone up to endDate)
  const weekBuckets = new Map<string, AnalyticsReservationRow[]>();
  for (const r of rangeReservations) {
    const localStartYmd = toLocalYmd(Date.parse(r.start_at), tzOffsetMinutes);
    const weekMon = getLocalWeekMonday(localStartYmd);
    const arr = weekBuckets.get(weekMon) ?? [];
    arr.push(r);
    weekBuckets.set(weekMon, arr);
  }
  // Ensure any week covered in the selected date window appears cleanly (up to 12 weeks)
  const endWeekMon = getLocalWeekMonday(endDate);
  const startWeekMon = getLocalWeekMonday(startDate);
  for (let w = startWeekMon; w <= endWeekMon && weekBuckets.size < 16; w = shiftYmd(w, 7)) {
    if (!weekBuckets.has(w)) weekBuckets.set(w, []);
  }
  const weeklyTrends = Array.from(weekBuckets.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-12)
    .map(([weekMon, rows]) => {
      const completedOrActive = rows.filter(
        (r) => r.status === 'checked_in' || r.status === 'completed' || r.status === 'reserved'
      ).length;
      const cancelled = rows.filter((r) => r.status === 'cancelled').length;
      const durs = rows
        .filter((r) => r.entered_at && r.exited_at)
        .map((r) => (Date.parse(r.exited_at!) - Date.parse(r.entered_at!)) / 60_000)
        .filter((m) => m >= 0);
      return {
        periodKey: weekMon,
        label: `Wk ${formatShortDayLabel(weekMon)}`,
        totalBookings: rows.length,
        completedOrActive,
        cancelled,
        cancellationRate:
          rows.length > 0 ? Math.round((cancelled / rows.length) * 1000) / 10 : 0,
        avgDurationMinutes:
          durs.length > 0 ? Math.round(durs.reduce((a, b) => a + b, 0) / durs.length) : 0,
      };
    });

  // Monthly Trends grouped by YYYY-MM
  const monthBuckets = new Map<string, AnalyticsReservationRow[]>();
  for (const r of rangeReservations) {
    const ym = toLocalYmd(Date.parse(r.start_at), tzOffsetMinutes).slice(0, 7);
    const arr = monthBuckets.get(ym) ?? [];
    arr.push(r);
    monthBuckets.set(ym, arr);
  }
  const endYm = endDate.slice(0, 7);
  if (!monthBuckets.has(endYm)) monthBuckets.set(endYm, []);

  const monthlyTrends = Array.from(monthBuckets.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-12)
    .map(([ym, rows]) => {
      const completedOrActive = rows.filter(
        (r) => r.status === 'checked_in' || r.status === 'completed' || r.status === 'reserved'
      ).length;
      const cancelled = rows.filter((r) => r.status === 'cancelled').length;
      const durs = rows
        .filter((r) => r.entered_at && r.exited_at)
        .map((r) => (Date.parse(r.exited_at!) - Date.parse(r.entered_at!)) / 60_000)
        .filter((m) => m >= 0);
      return {
        periodKey: ym,
        label: formatMonthLabel(ym),
        totalBookings: rows.length,
        completedOrActive,
        cancelled,
        cancellationRate:
          rows.length > 0 ? Math.round((cancelled / rows.length) * 1000) / 10 : 0,
        avgDurationMinutes:
          durs.length > 0 ? Math.round(durs.reduce((a, b) => a + b, 0) / durs.length) : 0,
      };
    });

  // Zone-wise utilization enriched with period bookings, cancellations & avg duration
  const zoneUtilization = overview.zones.map((z) => {
    const used = z.occupied + z.reserved;
    const zRows = rangeReservations.filter((r) => r.zone_id === z.id);
    const zCancels = zRows.filter((r) => r.status === 'cancelled').length;
    const zDurs = zRows
      .filter((r) => r.entered_at && r.exited_at)
      .map((r) => (Date.parse(r.exited_at!) - Date.parse(r.entered_at!)) / 60_000)
      .filter((m) => m >= 0);
    return {
      zoneId: z.id,
      zoneLabel: z.label,
      total: z.total,
      available: z.available,
      occupied: z.occupied,
      reserved: z.reserved,
      maintenance: z.maintenance,
      occupancyRate: z.total > 0 ? Math.round((used / z.total) * 100) : 0,
      periodBookings: zRows.length,
      periodCancellations: zCancels,
      avgDurationMinutes:
        zDurs.length > 0 ? Math.round(zDurs.reduce((a, b) => a + b, 0) / zDurs.length) : 0,
    };
  });

  // Most Frequently Booked Slots inside filtered range
  const slotAgg = new Map<
    string,
    {
      slotId: string;
      slotLabel: string;
      zoneId: string;
      zoneLabel: string;
      slotType: SlotType;
      bookingsCount: number;
      completedVisitsCount: number;
      cancelledCount: number;
    }
  >();
  for (const r of rangeReservations) {
    const existing = slotAgg.get(r.slot_id) ?? {
      slotId: r.slot_id,
      slotLabel: r.slot_label,
      zoneId: r.zone_id,
      zoneLabel: r.zone_label,
      slotType: r.slot_type,
      bookingsCount: 0,
      completedVisitsCount: 0,
      cancelledCount: 0,
    };
    existing.bookingsCount++;
    if (r.status === 'completed' || r.status === 'checked_in') {
      existing.completedVisitsCount++;
    }
    if (r.status === 'cancelled') {
      existing.cancelledCount++;
    }
    slotAgg.set(r.slot_id, existing);
  }
  const topBookedSlots = Array.from(slotAgg.values())
    .sort((a, b) => b.bookingsCount - a.bookingsCount || a.slotLabel.localeCompare(b.slotLabel))
    .slice(0, 8)
    .map((s) => ({
      ...s,
      sharePercent:
        totalReservations > 0 ? Math.round((s.bookingsCount / totalReservations) * 1000) / 10 : 0,
    }));

  // Day-over-Day & Week-over-Week Comparisons (computed against allZoneReservations so any chosen day works even outside current chart slice)
  const dayA = computeComparisonBlock('Day A', compareDayA, compareDayA, allZoneReservations, tzOffsetMinutes);
  const dayB = computeComparisonBlock('Day B', compareDayB, compareDayB, allZoneReservations, tzOffsetMinutes);
  const thisWeek = computeComparisonBlock(
    'Selected 7-Day Window',
    shiftYmd(endDate, -6),
    endDate,
    allZoneReservations,
    tzOffsetMinutes
  );
  const previousWeek = computeComparisonBlock(
    'Prior 7-Day Window',
    shiftYmd(endDate, -13),
    shiftYmd(endDate, -7),
    allZoneReservations,
    tzOffsetMinutes
  );

  // Preserve unused import check note: toLocalHour available if needed
  void toLocalHour;

  return {
    filters: {
      startDate,
      endDate,
      zoneId: zoneIdFilter,
      compareDayA,
      compareDayB,
    },
    dataSource: {
      mode: dataMode,
      totalRecordsInRange: rangeReservations.length,
      userCreatedCount,
      sampleRecordCount,
      notice: dataNotice,
    },
    visitMetrics: {
      totalVisits,
      activeGateVisits,
      completedVisits,
      avgDurationMinutes,
    },
    summaryRates: {
      totalReservations,
      cancelledCount,
      expiredCount,
      completedCount,
      activeCount,
      cancellationRate,
      completionRate,
      overallOccupancyRate,
      peakHourLabel,
      peakHourCount,
    },
    hourlyDemand,
    dailyOccupancy,
    weeklyTrends,
    monthlyTrends,
    statusBreakdown,
    slotTypeBreakdown,
    zoneUtilization,
    topBookedSlots,
    comparisons: {
      dayA,
      dayB,
      thisWeek,
      previousWeek,
    },
  };
}

function safeCsvCell(value: string | number | null | undefined): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const isPureNumeric = /^-?\d+(\.\d+)?$/.test(raw);
  const needsFormulaGuard = !isPureNumeric && /^[=+\-@\t\r]/.test(raw);
  const guarded = needsFormulaGuard ? `'${raw}` : raw;
  if (/[",\n\r]/.test(guarded)) {
    return `"${guarded.replace(/"/g, '""')}"`;
  }
  return guarded;
}

export function buildAnalyticsCsvReport(analytics: AnalyticsResponse): string {
  const lines: string[] = [];
  const pushRow = (...cells: Array<string | number | null | undefined>) => {
    lines.push(cells.map(safeCsvCell).join(','));
  };

  pushRow('CampusPark Administrator Analytics Report');
  pushRow('Date Range', `${analytics.filters.startDate} to ${analytics.filters.endDate}`);
  pushRow('Zone Filter', analytics.filters.zoneId);
  pushRow('Data Source Status', analytics.dataSource.mode, analytics.dataSource.notice);
  pushRow('');

  pushRow('SUMMARY METRICS');
  pushRow('Metric', 'Value');
  pushRow('Total Reservations (Filtered)', analytics.summaryRates.totalReservations);
  pushRow('Completed Visits', analytics.visitMetrics.completedVisits);
  pushRow('Active Gate Check-Ins', analytics.visitMetrics.activeGateVisits);
  pushRow('Average Parking Duration (min)', analytics.visitMetrics.avgDurationMinutes);
  pushRow('Cancelled Reservations', analytics.summaryRates.cancelledCount);
  pushRow('Cancellation Rate (%)', analytics.summaryRates.cancellationRate);
  pushRow('Peak Parking Hour', analytics.summaryRates.peakHourLabel ?? 'N/A');
  pushRow('Peak Hour Overlapping Volume', analytics.summaryRates.peakHourCount);
  pushRow('');

  pushRow('DAILY PARKING OCCUPANCY');
  pushRow('Date', 'Label', 'Total Bookings', 'Occupied/Completed', 'Reserved', 'Cancelled', 'Occupancy Rate (%)');
  for (const d of analytics.dailyOccupancy) {
    pushRow(d.date, d.label, d.totalBookings, d.occupiedOrCompleted, d.reserved, d.cancelled, d.occupancyRate);
  }
  pushRow('');

  pushRow('WEEKLY PARKING TRENDS');
  pushRow('Week Start', 'Label', 'Total Bookings', 'Completed/Active', 'Cancelled', 'Cancellation Rate (%)', 'Avg Duration (min)');
  for (const w of analytics.weeklyTrends) {
    pushRow(w.periodKey, w.label, w.totalBookings, w.completedOrActive, w.cancelled, w.cancellationRate, w.avgDurationMinutes);
  }
  pushRow('');

  pushRow('MONTHLY PARKING TRENDS');
  pushRow('Month', 'Label', 'Total Bookings', 'Completed/Active', 'Cancelled', 'Cancellation Rate (%)', 'Avg Duration (min)');
  for (const m of analytics.monthlyTrends) {
    pushRow(m.periodKey, m.label, m.totalBookings, m.completedOrActive, m.cancelled, m.cancellationRate, m.avgDurationMinutes);
  }
  pushRow('');

  pushRow('PEAK HOURS (06:00 - 22:00)');
  pushRow('Hour', 'Scheduled/Completed', 'Checked In', 'Total');
  for (const h of analytics.hourlyDemand) {
    pushRow(h.hourLabel, h.bookedCount, h.checkedInCount, h.bookedCount + h.checkedInCount);
  }
  pushRow('');

  pushRow('ZONE-WISE UTILIZATION');
  pushRow('Zone', 'Total Bays', 'Available Now', 'Occupied Now', 'Reserved Now', 'Maintenance', 'Live Occupancy (%)', 'Period Bookings', 'Period Cancellations', 'Avg Duration (min)');
  for (const z of analytics.zoneUtilization) {
    pushRow(z.zoneLabel, z.total, z.available, z.occupied, z.reserved, z.maintenance, z.occupancyRate, z.periodBookings, z.periodCancellations, z.avgDurationMinutes);
  }
  pushRow('');

  pushRow('MOST FREQUENTLY BOOKED SLOTS');
  pushRow('Slot', 'Zone', 'Bay Type', 'Bookings', 'Completed/Active Visits', 'Cancelled', 'Share (%)');
  for (const s of analytics.topBookedSlots) {
    pushRow(s.slotLabel, s.zoneLabel, s.slotType, s.bookingsCount, s.completedVisitsCount, s.cancelledCount, s.sharePercent);
  }
  pushRow('');

  pushRow('DAY & WEEK COMPARISONS');
  pushRow('Comparison Group', 'Window', 'Bookings', 'Checked-In/Completed', 'Cancelled', 'Cancellation Rate (%)', 'Avg Duration (min)', 'Peak Hour');
  for (const c of [
    analytics.comparisons.dayA,
    analytics.comparisons.dayB,
    analytics.comparisons.thisWeek,
    analytics.comparisons.previousWeek,
  ]) {
    pushRow(
      c.label,
      c.rangeLabel,
      c.totalBookings,
      c.checkedInOrCompleted,
      c.cancelledCount,
      c.cancellationRate,
      c.avgDurationMinutes,
      c.peakHourLabel ?? 'N/A'
    );
  }

  return lines.join('\n');
}

export function getNotificationsForUser(
  userId: string | null,
  role: UserRole | null
): NotificationItem[] {
  expireStaleReservations();

  let readAtMs = 0;
  if (userId) {
    const readRow = db
      .prepare('SELECT read_at FROM notification_reads WHERE user_id = ?')
      .get(userId) as { read_at: string } | undefined;
    if (readRow) {
      readAtMs = Date.parse(readRow.read_at) || 0;
    }
  }

  const items: NotificationItem[] = [];

  if (userId) {
    const persistedNotifs = db
      .prepare(
        `SELECT id, title, message, is_read, entity_id, created_at
         FROM notifications
         WHERE user_id = ?
         ORDER BY id DESC
         LIMIT 15`
      )
      .all(userId) as Array<{
        id: number;
        title: string;
        message: string;
        is_read: number;
        entity_id: string;
        created_at: string;
      }>;

    for (const n of persistedNotifs) {
      items.push({
        id: `notif-${n.id}`,
        category: 'reminder',
        title: n.title,
        message: n.message,
        createdAt: n.created_at,
        unread: n.is_read === 0 && Date.parse(n.created_at) > readAtMs,
        entityId: n.entity_id,
      });
    }

    const myUpcoming = db
      .prepare(
        `SELECT r.id, r.slot_id, z.label AS zone_label, r.start_at, r.status, r.created_at
         FROM reservations r
         JOIN slots s ON s.id = r.slot_id
         JOIN zones z ON z.id = s.zone_id
         WHERE r.user_id = ? AND r.status IN ('reserved', 'checked_in')
         ORDER BY r.start_at ASC
         LIMIT 5`
      )
      .all(userId) as Array<{
        id: string;
        slot_id: string;
        zone_label: string;
        start_at: string;
        status: ReservationStatus;
        created_at: string;
      }>;

    for (const r of myUpcoming) {
      items.push({
        id: `rem-${r.id}`,
        category: 'reminder',
        title:
          r.status === 'checked_in'
            ? `Active Parking Session · Slot ${r.slot_id}`
            : `Upcoming Reservation · Slot ${r.slot_id}`,
        message:
          r.status === 'checked_in'
            ? `Vehicle is currently checked in at ${r.zone_label} (${r.id}). Remember to release your slot when departing.`
            : `Reservation ${r.id} in ${r.zone_label} is scheduled for ${new Date(
                r.start_at
              ).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`,
        createdAt: r.created_at,
        unread: Date.parse(r.created_at) > readAtMs,
        entityId: r.id,
      });
    }
  }

  const activityRows = db
    .prepare(
      `SELECT id, action, entity_id, actor_name, actor_role, summary, created_at
       FROM activity_logs
       ORDER BY id DESC
       LIMIT 15`
    )
    .all() as Array<{
      id: number;
      action: string;
      entity_id: string;
      actor_name: string;
      actor_role: string;
      summary: string;
      created_at: string;
    }>;

  const isPrivileged = role === 'attendant' || role === 'admin';
  for (const log of activityRows) {
    const actionTitles: Record<string, string> = {
      reserve: 'Slot Reserved',
      check_in: 'Gate Check-In Recorded',
      check_out: 'Gate Check-Out Completed',
      release: 'Slot Released Early',
      cancel: 'Reservation Cancelled',
      expire: 'Unclaimed Reservation Expired',
      slot_create: 'New Parking Slot Added',
      slot_update: 'Slot Status Updated',
      slot_delete: 'Parking Slot Removed',
      zone_create: 'Parking Zone Created',
      zone_update: 'Parking Zone Updated',
      role_update: 'Account Role Updated',
      attendant_claim: 'Attendant Credentials Initialized',
      admin_claim: 'Admin Credentials Initialized',
    };
    items.push({
      id: `act-${log.id}`,
      category: 'activity',
      title: actionTitles[log.action] || 'Campus Lot Update',
      message: isPrivileged
        ? `${log.summary} (${log.actor_name})`
        : log.summary,
      createdAt: log.created_at,
      unread: userId ? Date.parse(log.created_at) > readAtMs : false,
      entityId: log.entity_id,
    });
  }

  return items;
}

export function markNotificationsRead(userId: string): string {
  const nowIso = new Date().toISOString();
  db.prepare(`UPDATE notifications SET is_read = 1 WHERE user_id = ?`).run(userId);
  db.prepare(
    `INSERT INTO notification_reads (user_id, read_at) VALUES (?, ?)
     ON CONFLICT(user_id) DO UPDATE SET read_at = excluded.read_at`
  ).run(userId, nowIso);
  return nowIso;
}

const SHARED_RESERVATION_SELECT_SQL = `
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

export function getReservationsForUser(userId: string): ReservationRecord[] {
  expireStaleReservations();
  const rows = db
    .prepare(`${SHARED_RESERVATION_SELECT_SQL} WHERE r.user_id = ? ORDER BY r.start_at DESC`)
    .all(userId) as Parameters<typeof mapReservationRows>[0];
  return mapReservationRows(rows);
}

const ZONE_ENTRANCE_NAMES: Record<string, string> = {
  'zone-a': 'Science Hall Walkway Entrance',
  'zone-b': 'Central Library Main Entrance',
  'zone-c': 'North Gate EV Canopy Entrance',
};

export function getEntranceProximityMap(): Map<
  string,
  { entranceRank: number; distanceMeters: number; entranceName: string; entranceDistanceLabel: string }
> {
  const rows = db
    .prepare(
      `SELECT s.id, s.zone_id, s.label
       FROM slots s
       ORDER BY s.zone_id ASC, s.label ASC`
    )
    .all() as Array<{ id: string; zone_id: string; label: string }>;

  const zoneCounters = new Map<string, number>();
  const map = new Map<
    string,
    { entranceRank: number; distanceMeters: number; entranceName: string; entranceDistanceLabel: string }
  >();

  for (const row of rows) {
    const idx = zoneCounters.get(row.zone_id) ?? 0;
    zoneCounters.set(row.zone_id, idx + 1);

    const entranceRank = idx + 1;
    const distanceMeters = 15 + idx * 11;
    const entranceName = ZONE_ENTRANCE_NAMES[row.zone_id] ?? 'Zone Main Entrance';
    map.set(row.id, {
      entranceRank,
      distanceMeters,
      entranceName,
      entranceDistanceLabel: `${distanceMeters}m from ${entranceName}`,
    });
  }

  return map;
}

export function listAllUsers() {
  const rows = db
    .prepare(
      `SELECT id, name, email, role, vehicle_number, vehicle_type, student_id, phone, is_sample, created_at
       FROM users
       ORDER BY created_at DESC`
    )
    .all() as Array<{
      id: string;
      name: string;
      email: string;
      role: UserRole;
      vehicle_number: string;
      vehicle_type: string;
      student_id: string;
      phone: string;
      is_sample: number;
      created_at: string;
    }>;

  return rows.map((u) => ({
    id: u.id,
    name: u.name,
    email: u.email,
    role: u.role,
    vehicleNumber: u.vehicle_number,
    vehicleType: u.vehicle_type,
    studentId: u.student_id,
    phone: u.phone,
    isSample: Boolean(u.is_sample),
    createdAt: u.created_at,
  }));
}

export function updateUserRole(targetUserId: string, nextRole: UserRole) {
  const result = db.prepare(`UPDATE users SET role = ? WHERE id = ?`).run(nextRole, targetUserId);
  return result.changes > 0;
}

export function listAllVisits() {
  return db
    .prepare(
      `SELECT
         v.id AS visit_id,
         v.reservation_id,
         v.entered_at,
         v.exited_at,
         v.checked_in_by,
         v.checked_out_by,
         r.slot_id,
         s.label AS slot_label,
         z.label AS zone_label,
         r.driver_name,
         r.vehicle_number,
         r.vehicle_type,
         r.status AS reservation_status
       FROM visits v
       JOIN reservations r ON r.id = v.reservation_id
       JOIN slots s ON s.id = r.slot_id
       JOIN zones z ON z.id = s.zone_id
       ORDER BY v.id DESC
       LIMIT 100`
    )
    .all() as Array<{
      visit_id: number;
      reservation_id: string;
      entered_at: string;
      exited_at: string | null;
      checked_in_by: string | null;
      checked_out_by: string | null;
      slot_id: string;
      slot_label: string;
      zone_label: string;
      driver_name: string;
      vehicle_number: string;
      vehicle_type: string;
      reservation_status: ReservationStatus;
    }>;
}

export function createZone(id: string, label: string, description: string, distanceLabel: string): Zone {
  db.prepare(
    `INSERT INTO zones (id, label, description, distance_label, total_slots) VALUES (?, ?, ?, ?, 0)`
  ).run(id, label, description, distanceLabel);
  return { id, label, description, distanceLabel, totalSlots: 0 };
}

export function updateZone(id: string, label: string, description: string, distanceLabel: string): Zone | null {
  const res = db
    .prepare(`UPDATE zones SET label = ?, description = ?, distance_label = ? WHERE id = ?`)
    .run(label, description, distanceLabel, id);
  if (res.changes === 0) return null;
  const row = db
    .prepare(`SELECT id, label, description, distance_label, total_slots FROM zones WHERE id = ?`)
    .get(id) as {
      id: string;
      label: string;
      description: string;
      distance_label: string;
      total_slots: number;
    };
  return {
    id: row.id,
    label: row.label,
    description: row.description,
    distanceLabel: row.distance_label,
    totalSlots: row.total_slots,
  };
}



