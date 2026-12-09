// server.ts
import "dotenv/config";
import express from "express";
import crypto3 from "crypto";
import fs from "fs";
import path2 from "path";
import { createServer as createViteServer } from "vite";

// server/db.ts
import crypto from "crypto";
import Database from "better-sqlite3";
import path from "path";
var DB_PATH = process.env.CAMPUSPARK_DB_PATH?.trim() ? path.resolve(process.env.CAMPUSPARK_DB_PATH.trim()) : path.resolve(process.cwd(), "campuspark.db");
var db = new Database(DB_PATH);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");
function initDatabase() {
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
  const zoneCols = db.prepare("PRAGMA table_info(zones)").all();
  if (!zoneCols.some((c) => c.name === "total_slots")) {
    db.exec(`ALTER TABLE zones ADD COLUMN total_slots INTEGER NOT NULL DEFAULT 0`);
  }
  const slotCols = db.prepare("PRAGMA table_info(slots)").all();
  if (!slotCols.some((c) => c.name === "is_active")) {
    db.exec(`ALTER TABLE slots ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1`);
  }
  const resCols = db.prepare("PRAGMA table_info(reservations)").all();
  if (!resCols.some((c) => c.name === "cancelled_at")) {
    db.exec(`ALTER TABLE reservations ADD COLUMN cancelled_at TEXT`);
  }
  const userTableRow = db.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'`).get();
  const needsUserRoleUpgrade = Boolean(userTableRow?.sql && !userTableRow.sql.includes("'admin'"));
  const userCols = db.prepare("PRAGMA table_info(users)").all();
  const missingStudentId = !userCols.some((c) => c.name === "student_id");
  const missingPhone = !userCols.some((c) => c.name === "phone");
  if (needsUserRoleUpgrade) {
    db.pragma("foreign_keys = OFF");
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
               ${missingStudentId ? "''" : "student_id"},
               ${missingPhone ? "''" : "phone"},
               is_sample, created_at
        FROM users;
        DROP TABLE users;
        ALTER TABLE users_new RENAME TO users;
      `);
    });
    migrateTx();
    db.pragma("foreign_keys = ON");
  } else {
    if (missingStudentId) {
      db.exec(`ALTER TABLE users ADD COLUMN student_id TEXT NOT NULL DEFAULT ''`);
    }
    if (missingPhone) {
      db.exec(`ALTER TABLE users ADD COLUMN phone TEXT NOT NULL DEFAULT ''`);
    }
  }
}
function syncZoneTotalSlots(zoneId) {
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
function isVehicleCompatibleWithSlot(slotType, vehicleType) {
  const vt = vehicleType.trim().toLowerCase();
  if (slotType === "ev" && vt !== "ev") {
    return {
      compatible: false,
      reason: "EV charging bay is reserved for electric vehicles (EV)"
    };
  }
  if (slotType === "compact" && vt === "suv") {
    return {
      compatible: false,
      reason: "Compact bay does not accommodate full-size SUVs"
    };
  }
  return { compatible: true, reason: null };
}
function createNotification(userId, title, message, entityId = "") {
  db.prepare(
    `INSERT INTO notifications (user_id, title, message, is_read, entity_id, created_at)
     VALUES (?, ?, ?, 0, ?, ?)`
  ).run(userId, title, message, entityId, (/* @__PURE__ */ new Date()).toISOString());
}
function makeQrToken(reservationId) {
  const secretPart = crypto.randomBytes(12).toString("base64url");
  return `CPQR.${reservationId}.${secretPart}`;
}
function ensureQrTokenColumnAndBackfill() {
  const cols = db.prepare("PRAGMA table_info(reservations)").all();
  const hasQrCol = cols.some((c) => c.name === "qr_token");
  if (!hasQrCol) {
    db.exec(`ALTER TABLE reservations ADD COLUMN qr_token TEXT NOT NULL DEFAULT ''`);
  }
  const missing = db.prepare(`SELECT id FROM reservations WHERE qr_token IS NULL OR qr_token = ''`).all();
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
function isoOffset(minutesOffset) {
  return new Date(Date.now() + minutesOffset * 6e4).toISOString();
}
function seedSampleDataIfEmpty() {
  const zoneCountRow = db.prepare("SELECT COUNT(*) AS count FROM zones").get();
  if (zoneCountRow.count > 0) return;
  const insertSeed = db.transaction(() => {
    const insertZone = db.prepare(
      "INSERT INTO zones (id, label, description, distance_label, total_slots) VALUES (?, ?, ?, ?, ?)"
    );
    insertZone.run(
      "zone-a",
      "Zone A \u2014 Science & Engineering",
      "Main paved lot next to Engineering Quad, Physics Wing, and Computer Labs.",
      "2 min walk to Science Hall",
      10
    );
    insertZone.run(
      "zone-b",
      "Zone B \u2014 Central Library",
      "Central shaded bays near the University Library and Administration Building.",
      "1 min walk to Central Library",
      10
    );
    insertZone.run(
      "zone-c",
      "Zone C \u2014 Visitor & EV Hub",
      "North Gate solar canopy bays with Level-2 EV charging and visitor access.",
      "4 min walk to Student Union",
      10
    );
    const insertSlot = db.prepare(
      "INSERT INTO slots (id, zone_id, label, type, is_active, manual_status) VALUES (?, ?, ?, ?, 1, ?)"
    );
    const zoneASlots = [
      ["A-01", "accessible"],
      ["A-02", "accessible"],
      ["A-03", "ev"],
      ["A-04", "ev"],
      ["A-05", "standard"],
      ["A-06", "standard"],
      ["A-07", "standard"],
      ["A-08", "standard"],
      ["A-09", "compact"],
      ["A-10", "compact"]
    ];
    for (const [label, type] of zoneASlots) {
      insertSlot.run(label, "zone-a", label, type, "auto");
    }
    const zoneBSlots = [
      ["B-01", "accessible"],
      ["B-02", "standard"],
      ["B-03", "standard"],
      ["B-04", "standard"],
      ["B-05", "standard"],
      ["B-06", "standard"],
      ["B-07", "compact"],
      ["B-08", "compact"],
      ["B-09", "ev"],
      ["B-10", "standard"]
    ];
    for (const [label, type] of zoneBSlots) {
      insertSlot.run(label, "zone-b", label, type, "auto");
    }
    const zoneCSlots = [
      ["C-01", "ev"],
      ["C-02", "ev"],
      ["C-03", "ev"],
      ["C-04", "standard"],
      ["C-05", "standard"],
      ["C-06", "compact"],
      ["C-07", "compact"],
      ["C-08", "accessible"],
      ["C-09", "standard"],
      ["C-10", "standard"]
    ];
    for (const [label, type] of zoneCSlots) {
      insertSlot.run(label, "zone-c", label, type, "auto");
    }
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const insertUser = db.prepare(
      `INSERT INTO users (id, name, email, password_hash, role, vehicle_number, vehicle_type, is_sample, created_at)
       VALUES (?, ?, ?, NULL, 'driver', ?, ?, ?, ?)`
    );
    insertUser.run("usr-demo-driver", "Aarav Mehta", "aarav.mehta@campus.edu", "KA-05-MJ-4821", "Sedan", 1, nowIso);
    insertUser.run("usr-sample-1", "Prof. Elena Rostova", "e.rostova@campus.edu", "KA-01-AB-9034", "SUV", 1, nowIso);
    insertUser.run("usr-sample-2", "Nadia Chen", "nadia.chen@campus.edu", "KA-03-EV-2219", "EV", 1, nowIso);
    insertUser.run("usr-sample-3", "Marcus Vance", "m.vance@campus.edu", "KA-04-CD-7740", "Compact", 1, nowIso);
    insertUser.run("usr-sample-4", "Priya Nair", "priya.nair@campus.edu", "KA-02-EF-1185", "Sedan", 1, nowIso);
    const insertResRaw = db.prepare(
      `INSERT INTO reservations (id, slot_id, user_id, driver_name, vehicle_number, vehicle_type, start_at, end_at, status, notes, qr_token, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insertRes = {
      run: (id, slotId, userId, driverName, vehicleNumber, vehicleType, startAt, endAt, status, notes, createdAt) => insertResRaw.run(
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
      )
    };
    const insertVisit = db.prepare(
      `INSERT INTO visits (reservation_id, entered_at, exited_at, checked_in_by, checked_out_by)
       VALUES (?, ?, ?, ?, ?)`
    );
    insertRes.run(
      "RES-2026-1001",
      "A-03",
      "usr-sample-2",
      "Nadia Chen",
      "KA-03-EV-2219",
      "EV",
      isoOffset(-90),
      isoOffset(150),
      "checked_in",
      "Robotics Lab morning session",
      isoOffset(-180)
    );
    insertVisit.run("RES-2026-1001", isoOffset(-84), null, "Gate Attendant Desk", null);
    insertRes.run(
      "RES-2026-1002",
      "A-05",
      "usr-sample-1",
      "Prof. Elena Rostova",
      "KA-01-AB-9034",
      "SUV",
      isoOffset(-60),
      isoOffset(180),
      "checked_in",
      "Department faculty seminar",
      isoOffset(-240)
    );
    insertVisit.run("RES-2026-1002", isoOffset(-55), null, "Gate Attendant Desk", null);
    insertRes.run(
      "RES-2026-1003",
      "B-02",
      "usr-sample-4",
      "Priya Nair",
      "KA-02-EF-1185",
      "Sedan",
      isoOffset(-45),
      isoOffset(120),
      "checked_in",
      "Library research desk",
      isoOffset(-120)
    );
    insertVisit.run("RES-2026-1003", isoOffset(-40), null, "Gate Attendant Desk", null);
    insertRes.run(
      "RES-2026-1004",
      "C-04",
      "usr-sample-3",
      "Marcus Vance",
      "KA-04-CD-7740",
      "Compact",
      isoOffset(-30),
      isoOffset(90),
      "checked_in",
      "Visitor hub appointment",
      isoOffset(-90)
    );
    insertVisit.run("RES-2026-1004", isoOffset(-26), null, "Gate Attendant Desk", null);
    insertRes.run(
      "RES-2026-1005",
      "A-06",
      "usr-demo-driver",
      "Aarav Mehta",
      "KA-05-MJ-4821",
      "Sedan",
      isoOffset(15),
      isoOffset(195),
      "reserved",
      "Afternoon Computer Networks lecture",
      isoOffset(-40)
    );
    insertRes.run(
      "RES-2026-1006",
      "B-03",
      "usr-sample-1",
      "Prof. Elena Rostova",
      "KA-01-AB-9034",
      "SUV",
      isoOffset(30),
      isoOffset(150),
      "reserved",
      "Academic council briefing",
      isoOffset(-75)
    );
    insertRes.run(
      "RES-2026-1007",
      "B-04",
      "usr-sample-2",
      "Nadia Chen",
      "KA-03-EV-2219",
      "EV",
      isoOffset(-10),
      isoOffset(110),
      "reserved",
      "Thesis review meeting",
      isoOffset(-100)
    );
    insertRes.run(
      "RES-2026-1008",
      "C-05",
      "usr-sample-4",
      "Priya Nair",
      "KA-02-EF-1185",
      "Sedan",
      isoOffset(45),
      isoOffset(225),
      "reserved",
      "Guest symposium shuttle pickup",
      isoOffset(-50)
    );
    insertRes.run(
      "RES-2026-0994",
      "A-07",
      "usr-demo-driver",
      "Aarav Mehta",
      "KA-05-MJ-4821",
      "Sedan",
      isoOffset(-360),
      isoOffset(-210),
      "completed",
      "Morning lab workshop",
      isoOffset(-600)
    );
    insertVisit.run(
      "RES-2026-0994",
      isoOffset(-352),
      isoOffset(-218),
      "Gate Attendant Desk",
      "Gate Attendant Desk"
    );
    insertRes.run(
      "RES-2026-0995",
      "B-05",
      "usr-sample-3",
      "Marcus Vance",
      "KA-04-CD-7740",
      "Compact",
      isoOffset(-300),
      isoOffset(-180),
      "completed",
      "Library archive return",
      isoOffset(-480)
    );
    insertVisit.run(
      "RES-2026-0995",
      isoOffset(-295),
      isoOffset(-188),
      "Gate Attendant Desk",
      "Gate Attendant Desk"
    );
    insertRes.run(
      "RES-2026-0996",
      "A-08",
      "usr-sample-4",
      "Priya Nair",
      "KA-02-EF-1185",
      "Sedan",
      isoOffset(-420),
      isoOffset(-300),
      "cancelled",
      "Schedule moved online",
      isoOffset(-720)
    );
    const insertActivity = db.prepare(
      `INSERT INTO activity_logs (action, entity_type, entity_id, actor_name, actor_role, summary, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    insertActivity.run(
      "check_in",
      "reservation",
      "RES-2026-1004",
      "Gate Attendant Desk",
      "attendant",
      "Checked in KA-04-CD-7740 at slot C-01 (Zone C)",
      isoOffset(-26)
    );
    insertActivity.run(
      "reserve",
      "reservation",
      "RES-2026-1005",
      "Aarav Mehta",
      "driver",
      "Reserved slot A-06 in Zone A for KA-05-MJ-4821",
      isoOffset(-40)
    );
    insertActivity.run(
      "check_in",
      "reservation",
      "RES-2026-1003",
      "Gate Attendant Desk",
      "attendant",
      "Checked in KA-02-EF-1185 at slot B-02 (Zone B)",
      isoOffset(-40)
    );
    insertActivity.run(
      "check_out",
      "reservation",
      "RES-2026-0995",
      "Gate Attendant Desk",
      "attendant",
      "Checked out KA-04-CD-7740 from slot B-05 (slot released)",
      isoOffset(-188)
    );
    insertActivity.run(
      "check_out",
      "reservation",
      "RES-2026-0994",
      "Aarav Mehta",
      "driver",
      "Completed visit and released slot A-07 in Zone A",
      isoOffset(-218)
    );
  });
  insertSeed();
}
function expireStaleReservations() {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const tx = db.transaction(() => {
    const stale = db.prepare(
      `SELECT id, slot_id, vehicle_number FROM reservations
         WHERE status = 'reserved' AND end_at <= ?`
    ).all(nowIso);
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
function logActivity(action, entityType, entityId, actorName, actorRole, summary) {
  db.prepare(
    `INSERT INTO activity_logs (action, entity_type, entity_id, actor_name, actor_role, summary, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(action, entityType, entityId, actorName, actorRole, summary, (/* @__PURE__ */ new Date()).toISOString());
}
function getParkingOverview(includeDriverDetails) {
  expireStaleReservations();
  const zones = db.prepare("SELECT id, label, description, distance_label FROM zones ORDER BY id ASC").all();
  const slots = db.prepare(
    `SELECT s.id, s.zone_id, z.label AS zone_label, s.label, s.type, s.is_active, s.manual_status
       FROM slots s
       JOIN zones z ON z.id = s.zone_id
       ORDER BY s.zone_id ASC, s.label ASC`
  ).all();
  const activeReservations = db.prepare(
    `SELECT id, slot_id, driver_name, vehicle_number, vehicle_type, start_at, end_at, status
       FROM reservations
       WHERE status IN ('reserved', 'checked_in')
       ORDER BY start_at ASC`
  ).all();
  const nowMs = Date.now();
  const upcomingHorizonMs = nowMs + 4 * 60 * 6e4;
  const slotOverviews = slots.map((slot) => {
    const slotBookings = activeReservations.filter((r) => r.slot_id === slot.id);
    const checkedInBooking = slotBookings.find((r) => r.status === "checked_in") ?? null;
    const currentOrNearReserved = slotBookings.find((r) => {
      if (r.status !== "reserved") return false;
      const startMs = Date.parse(r.start_at);
      const endMs = Date.parse(r.end_at);
      return startMs <= upcomingHorizonMs && endMs > nowMs;
    }) ?? null;
    let currentStatus = "available";
    if (slot.is_active === 0 || slot.manual_status === "maintenance") {
      currentStatus = "maintenance";
    } else if (slot.manual_status === "occupied_manual" || checkedInBooking) {
      currentStatus = "occupied";
    } else if (currentOrNearReserved) {
      currentStatus = "reserved";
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
      activeReservation: focusRes ? {
        id: focusRes.id,
        driverName: includeDriverDetails ? focusRes.driver_name : "Campus Permit Holder",
        vehicleNumber: includeDriverDetails ? focusRes.vehicle_number : "Registered Vehicle",
        vehicleType: focusRes.vehicle_type,
        startAt: focusRes.start_at,
        endAt: focusRes.end_at,
        status: focusRes.status
      } : null,
      upcomingCount: slotBookings.filter((r) => r.status === "reserved").length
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
      available: zSlots.filter((s) => s.currentStatus === "available").length,
      occupied: zSlots.filter((s) => s.currentStatus === "occupied").length,
      reserved: zSlots.filter((s) => s.currentStatus === "reserved").length,
      maintenance: zSlots.filter((s) => s.currentStatus === "maintenance").length
    };
  });
  const summary = {
    total: slotOverviews.length,
    available: slotOverviews.filter((s) => s.currentStatus === "available").length,
    occupied: slotOverviews.filter((s) => s.currentStatus === "occupied").length,
    reserved: slotOverviews.filter((s) => s.currentStatus === "reserved").length,
    maintenance: slotOverviews.filter((s) => s.currentStatus === "maintenance").length
  };
  const rawLogs = db.prepare(
    `SELECT id, action, entity_type, entity_id, actor_name, actor_role, summary, created_at
       FROM activity_logs
       ORDER BY id DESC
       LIMIT 12`
  ).all();
  const recentActivity = rawLogs.map((l) => ({
    id: l.id,
    action: l.action,
    entityType: l.entity_type,
    entityId: l.entity_id,
    actorName: includeDriverDetails ? l.actor_name : l.actor_role === "attendant" ? "Gate Attendant" : "Campus Driver",
    actorRole: l.actor_role,
    summary: l.summary,
    createdAt: l.created_at
  }));
  const recentBookingRows = db.prepare(
    `SELECT r.id, s.label AS slot_label, z.label AS zone_label, r.vehicle_type, r.vehicle_number,
              r.start_at, r.end_at, r.status
       FROM reservations r
       JOIN slots s ON s.id = r.slot_id
       JOIN zones z ON z.id = s.zone_id
       ORDER BY r.created_at DESC
       LIMIT 8`
  ).all();
  const recentBookings = recentBookingRows.map((b) => ({
    id: b.id,
    slotLabel: b.slot_label,
    zoneLabel: b.zone_label,
    vehicleType: b.vehicle_type,
    vehicleLabel: includeDriverDetails ? b.vehicle_number : `${b.vehicle_type} Permit`,
    startAt: b.start_at,
    endAt: b.end_at,
    status: b.status
  }));
  return {
    summary,
    zones: zoneSummaries,
    slots: slotOverviews,
    recentActivity,
    recentBookings,
    trackingNotice: "Statuses reflect verified reservations and attendant gate check-ins in the database (software-tracked, no physical IoT sensors)."
  };
}
function getWindowAvailability(startAt, endAt, zoneId, vehicleType) {
  expireStaleReservations();
  const slots = zoneId ? db.prepare(
    `SELECT s.id, s.zone_id, z.label AS zone_label, s.label, s.type, s.is_active, s.manual_status
             FROM slots s JOIN zones z ON z.id = s.zone_id
             WHERE s.zone_id = ?
             ORDER BY s.label ASC`
  ).all(zoneId) : db.prepare(
    `SELECT s.id, s.zone_id, z.label AS zone_label, s.label, s.type, s.is_active, s.manual_status
             FROM slots s JOIN zones z ON z.id = s.zone_id
             ORDER BY s.zone_id ASC, s.label ASC`
  ).all();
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
        conflictReason: "Slot deactivated by administrator"
      };
    }
    if (slot.manual_status === "maintenance") {
      return {
        id: slot.id,
        zoneId: slot.zone_id,
        zoneLabel: slot.zone_label,
        label: slot.label,
        type: slot.type,
        isActive: true,
        manualStatus: slot.manual_status,
        availableForWindow: false,
        conflictReason: "Marked under maintenance by parking operations"
      };
    }
    if (slot.manual_status === "occupied_manual") {
      return {
        id: slot.id,
        zoneId: slot.zone_id,
        zoneLabel: slot.zone_label,
        label: slot.label,
        type: slot.type,
        isActive: true,
        manualStatus: slot.manual_status,
        availableForWindow: false,
        conflictReason: "Marked occupied at gate by attendant"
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
          conflictReason: compat.reason
        };
      }
    }
    const conflict = conflictStmt.get(slot.id, endAt, startAt);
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
        conflictReason: `Booked (${conflict.id}) during overlapping window`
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
      conflictReason: null
    };
  });
}
function mapReservationRows(rows) {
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
    visit: r.entered_at ? {
      enteredAt: r.entered_at,
      exitedAt: r.exited_at,
      checkedInBy: r.checked_in_by,
      checkedOutBy: r.checked_out_by
    } : null
  }));
}
function getAllZones() {
  const rows = db.prepare("SELECT id, label, description, distance_label, total_slots FROM zones ORDER BY id ASC").all();
  return rows.map((r) => ({
    id: r.id,
    label: r.label,
    description: r.description,
    distanceLabel: r.distance_label,
    totalSlots: r.total_slots
  }));
}
var SEEDED_SAMPLE_RESERVATION_IDS = /* @__PURE__ */ new Set([
  "RES-2026-0994",
  "RES-2026-0995",
  "RES-2026-0996",
  "RES-2026-1001",
  "RES-2026-1002",
  "RES-2026-1003",
  "RES-2026-1004",
  "RES-2026-1005",
  "RES-2026-1006",
  "RES-2026-1007",
  "RES-2026-1008"
]);
function isValidYmd(val) {
  return Boolean(val && /^\d{4}-\d{2}-\d{2}$/.test(val));
}
function toLocalYmd(ms, tzOffsetMinutes) {
  return new Date(ms - tzOffsetMinutes * 6e4).toISOString().slice(0, 10);
}
function toLocalHour(ms, tzOffsetMinutes) {
  return new Date(ms - tzOffsetMinutes * 6e4).getUTCHours();
}
function localDayStartMs(ymd, tzOffsetMinutes) {
  const [y, m, d] = ymd.split("-").map(Number);
  return Date.UTC(y, m - 1, d, 0, 0, 0, 0) + tzOffsetMinutes * 6e4;
}
function shiftYmd(ymd, deltaDays) {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays, 0, 0, 0, 0));
  return dt.toISOString().slice(0, 10);
}
function formatShortDayLabel(ymd) {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}
function getLocalWeekMonday(ymd) {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const day = dt.getUTCDay();
  const diffToMon = day === 0 ? -6 : 1 - day;
  dt.setUTCDate(dt.getUTCDate() + diffToMon);
  return dt.toISOString().slice(0, 10);
}
function formatMonthLabel(ym) {
  const [y, m] = ym.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, 1));
  return dt.toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
}
function computeComparisonBlock(label, rangeStartYmd, rangeEndYmd, rows, tzOffsetMinutes) {
  const startMs = localDayStartMs(rangeStartYmd, tzOffsetMinutes);
  const endMs = localDayStartMs(rangeEndYmd, tzOffsetMinutes) + 864e5;
  const matching = rows.filter((r) => {
    const s = Date.parse(r.start_at);
    const e = Date.parse(r.end_at);
    return s < endMs && e > startMs;
  });
  const totalBookings = matching.length;
  const checkedInOrCompleted = matching.filter(
    (r) => r.status === "checked_in" || r.status === "completed"
  ).length;
  const cancelledCount = matching.filter((r) => r.status === "cancelled").length;
  const cancellationRate = totalBookings > 0 ? Math.round(cancelledCount / totalBookings * 1e3) / 10 : 0;
  const durations = [];
  for (const r of matching) {
    if (r.entered_at && r.exited_at) {
      const mins = (Date.parse(r.exited_at) - Date.parse(r.entered_at)) / 6e4;
      if (mins >= 0) durations.push(mins);
    }
  }
  const avgDurationMinutes = durations.length > 0 ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : 0;
  const hourCounts = /* @__PURE__ */ new Map();
  for (const r of matching) {
    if (r.status === "cancelled" || r.status === "expired") continue;
    const s = Math.max(Date.parse(r.start_at), startMs);
    const e = Math.min(Date.parse(r.end_at), endMs);
    for (let h = 6; h <= 22; h++) {
      let overlapsHour = false;
      for (let dYmd = rangeStartYmd; dYmd <= rangeEndYmd; dYmd = shiftYmd(dYmd, 1)) {
        const hStart = localDayStartMs(dYmd, tzOffsetMinutes) + h * 36e5;
        const hEnd = hStart + 36e5;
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
  let peakHourLabel = null;
  let peakVal = 0;
  for (const [h, count] of hourCounts.entries()) {
    if (count > peakVal) {
      peakVal = count;
      peakHourLabel = `${String(h).padStart(2, "0")}:00`;
    }
  }
  const rangeLabel = rangeStartYmd === rangeEndYmd ? formatShortDayLabel(rangeStartYmd) : `${formatShortDayLabel(rangeStartYmd)} \u2013 ${formatShortDayLabel(rangeEndYmd)}`;
  return {
    label,
    rangeLabel,
    totalBookings,
    checkedInOrCompleted,
    cancelledCount,
    cancellationRate,
    avgDurationMinutes,
    peakHourLabel
  };
}
function getAnalyticsData(options = {}) {
  expireStaleReservations();
  const overview = getParkingOverview(false);
  const tzOffsetMinutes = typeof options.tzOffsetMinutes === "number" && Number.isFinite(options.tzOffsetMinutes) && Math.abs(options.tzOffsetMinutes) <= 840 ? Math.trunc(options.tzOffsetMinutes) : 0;
  const todayYmd = toLocalYmd(Date.now(), tzOffsetMinutes);
  let endDate = isValidYmd(options.endDate) ? options.endDate : todayYmd;
  let startDate = isValidYmd(options.startDate) ? options.startDate : shiftYmd(endDate, -29);
  if (startDate > endDate) {
    const tmp = startDate;
    startDate = endDate;
    endDate = tmp;
  }
  const zoneIdFilter = options.zoneId && options.zoneId !== "all" ? options.zoneId.trim() : "all";
  const compareDayA = isValidYmd(options.compareDayA) ? options.compareDayA : endDate;
  const compareDayB = isValidYmd(options.compareDayB) ? options.compareDayB : shiftYmd(endDate, -1);
  const rangeStartMs = localDayStartMs(startDate, tzOffsetMinutes);
  const rangeEndMs = localDayStartMs(endDate, tzOffsetMinutes) + 864e5;
  const rangeStartIso = new Date(rangeStartMs).toISOString();
  const rangeEndIso = new Date(rangeEndMs).toISOString();
  const zoneWhereSql = zoneIdFilter !== "all" ? "WHERE s.zone_id = ?" : "";
  const zoneParams = zoneIdFilter !== "all" ? [zoneIdFilter] : [];
  const allZoneReservations = db.prepare(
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
  ).all(...zoneParams);
  const rangeReservations = db.prepare(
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
       ${zoneIdFilter !== "all" ? "AND s.zone_id = ?" : ""}
       ORDER BY r.start_at ASC`
  ).all(
    ...zoneIdFilter !== "all" ? [rangeEndIso, rangeStartIso, zoneIdFilter] : [rangeEndIso, rangeStartIso]
  );
  let userCreatedCount = 0;
  let sampleRecordCount = 0;
  for (const r of rangeReservations) {
    const isSeeded = r.user_is_sample === 1 && SEEDED_SAMPLE_RESERVATION_IDS.has(r.id);
    if (isSeeded) sampleRecordCount++;
    else userCreatedCount++;
  }
  let dataMode = "live";
  let dataNotice = `Showing metrics computed from ${rangeReservations.length} stored reservations (${userCreatedCount} live user booking${userCreatedCount === 1 ? "" : "s"}).`;
  if (rangeReservations.length === 0) {
    dataMode = "empty";
    dataNotice = "No stored reservations or gate visits match this date and zone selection. Reset filters or create a reservation to populate charts.";
  } else if (userCreatedCount === 0) {
    dataMode = "sample_only";
    dataNotice = `Sample Dataset Active \u2014 Showing ${sampleRecordCount} pre-seeded campus sample records because no user-created bookings match this window yet.`;
  }
  let totalVisits = 0;
  let activeGateVisits = 0;
  let completedVisits = 0;
  const completedDurations = [];
  for (const r of rangeReservations) {
    if (r.entered_at) {
      totalVisits++;
      if (!r.exited_at) {
        activeGateVisits++;
      } else {
        completedVisits++;
        const mins = (Date.parse(r.exited_at) - Date.parse(r.entered_at)) / 6e4;
        if (mins >= 0) completedDurations.push(mins);
      }
    }
  }
  const avgDurationMinutes = completedDurations.length > 0 ? Math.round(completedDurations.reduce((a, b) => a + b, 0) / completedDurations.length) : 0;
  const allStatuses = [
    "reserved",
    "checked_in",
    "completed",
    "cancelled",
    "expired"
  ];
  const statusMap = /* @__PURE__ */ new Map();
  for (const r of rangeReservations) {
    statusMap.set(r.status, (statusMap.get(r.status) ?? 0) + 1);
  }
  const statusBreakdown = allStatuses.map((status) => ({
    status,
    count: statusMap.get(status) ?? 0
  }));
  const totalReservations = rangeReservations.length;
  const cancelledCount = statusMap.get("cancelled") ?? 0;
  const expiredCount = statusMap.get("expired") ?? 0;
  const completedCount = statusMap.get("completed") ?? 0;
  const activeCount = (statusMap.get("reserved") ?? 0) + (statusMap.get("checked_in") ?? 0);
  const cancellationRate = totalReservations > 0 ? Math.round(cancelledCount / totalReservations * 1e3) / 10 : 0;
  const completionRate = totalReservations > 0 ? Math.round(completedCount / totalReservations * 1e3) / 10 : 0;
  const relevantZones = zoneIdFilter !== "all" ? overview.zones.filter((z) => z.id === zoneIdFilter) : overview.zones;
  const filteredTotalCapacity = Math.max(
    1,
    relevantZones.reduce((sum, z) => sum + z.total, 0)
  );
  const filteredCurrentUsed = relevantZones.reduce((sum, z) => sum + z.occupied + z.reserved, 0);
  const overallOccupancyRate = Math.round(filteredCurrentUsed / filteredTotalCapacity * 100);
  const slotRows = zoneIdFilter !== "all" ? db.prepare("SELECT id, zone_id, label, type FROM slots WHERE zone_id = ? ORDER BY label ASC").all(zoneIdFilter) : db.prepare("SELECT id, zone_id, label, type FROM slots ORDER BY zone_id ASC, label ASC").all();
  const slotTypeTotals = /* @__PURE__ */ new Map();
  for (const s of slotRows) {
    slotTypeTotals.set(s.type, (slotTypeTotals.get(s.type) ?? 0) + 1);
  }
  const slotTypeBookings = /* @__PURE__ */ new Map();
  for (const r of rangeReservations) {
    slotTypeBookings.set(r.slot_type, (slotTypeBookings.get(r.slot_type) ?? 0) + 1);
  }
  const slotTypesOrder = ["standard", "ev", "compact", "accessible"];
  const slotTypeBreakdown = slotTypesOrder.filter((t) => (slotTypeTotals.get(t) ?? 0) > 0 || (slotTypeBookings.get(t) ?? 0) > 0).map((type) => ({
    type,
    totalSlots: slotTypeTotals.get(type) ?? 0,
    reservationsCount: slotTypeBookings.get(type) ?? 0
  }));
  const hours = [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22];
  const dayList = [];
  for (let d = startDate; d <= endDate && dayList.length < 90; d = shiftYmd(d, 1)) {
    dayList.push(d);
  }
  const activeRangeRows = rangeReservations.filter(
    (r) => r.status === "reserved" || r.status === "checked_in" || r.status === "completed"
  );
  const hourlyDemand = hours.map((hour) => {
    let bookedCount = 0;
    let checkedInCount = 0;
    for (const r of activeRangeRows) {
      const s = Date.parse(r.start_at);
      const e = Date.parse(r.end_at);
      for (const ymd of dayList) {
        const winStart = localDayStartMs(ymd, tzOffsetMinutes) + hour * 36e5;
        const winEnd = winStart + 36e5;
        if (s < winEnd && e > winStart) {
          if (r.status === "checked_in") checkedInCount++;
          else bookedCount++;
          break;
        }
      }
    }
    return {
      hour,
      hourLabel: `${String(hour).padStart(2, "0")}:00`,
      bookedCount,
      checkedInCount
    };
  });
  let peakHourLabel = null;
  let peakHourCount = 0;
  for (const h of hourlyDemand) {
    const total = h.bookedCount + h.checkedInCount;
    if (total > peakHourCount) {
      peakHourCount = total;
      peakHourLabel = h.hourLabel;
    }
  }
  const displayDays = dayList.length > 31 ? dayList.slice(-31) : dayList;
  const dailyOccupancy = displayDays.map((ymd) => {
    const dStart = localDayStartMs(ymd, tzOffsetMinutes);
    const dEnd = dStart + 864e5;
    const dayRows = rangeReservations.filter((r) => {
      const s = Date.parse(r.start_at);
      const e = Date.parse(r.end_at);
      return s < dEnd && e > dStart;
    });
    const occupiedOrCompleted = dayRows.filter(
      (r) => r.status === "checked_in" || r.status === "completed"
    ).length;
    const reserved = dayRows.filter((r) => r.status === "reserved").length;
    const cancelled = dayRows.filter((r) => r.status === "cancelled").length;
    const uniqueUsedSlots = new Set(
      dayRows.filter((r) => r.status === "reserved" || r.status === "checked_in" || r.status === "completed").map((r) => r.slot_id)
    ).size;
    return {
      date: ymd,
      label: formatShortDayLabel(ymd),
      totalBookings: dayRows.length,
      occupiedOrCompleted,
      reserved,
      cancelled,
      occupancyRate: Math.min(100, Math.round(uniqueUsedSlots / filteredTotalCapacity * 100))
    };
  });
  const weekBuckets = /* @__PURE__ */ new Map();
  for (const r of rangeReservations) {
    const localStartYmd = toLocalYmd(Date.parse(r.start_at), tzOffsetMinutes);
    const weekMon = getLocalWeekMonday(localStartYmd);
    const arr = weekBuckets.get(weekMon) ?? [];
    arr.push(r);
    weekBuckets.set(weekMon, arr);
  }
  const endWeekMon = getLocalWeekMonday(endDate);
  const startWeekMon = getLocalWeekMonday(startDate);
  for (let w = startWeekMon; w <= endWeekMon && weekBuckets.size < 16; w = shiftYmd(w, 7)) {
    if (!weekBuckets.has(w)) weekBuckets.set(w, []);
  }
  const weeklyTrends = Array.from(weekBuckets.entries()).sort(([a], [b]) => a.localeCompare(b)).slice(-12).map(([weekMon, rows]) => {
    const completedOrActive = rows.filter(
      (r) => r.status === "checked_in" || r.status === "completed" || r.status === "reserved"
    ).length;
    const cancelled = rows.filter((r) => r.status === "cancelled").length;
    const durs = rows.filter((r) => r.entered_at && r.exited_at).map((r) => (Date.parse(r.exited_at) - Date.parse(r.entered_at)) / 6e4).filter((m) => m >= 0);
    return {
      periodKey: weekMon,
      label: `Wk ${formatShortDayLabel(weekMon)}`,
      totalBookings: rows.length,
      completedOrActive,
      cancelled,
      cancellationRate: rows.length > 0 ? Math.round(cancelled / rows.length * 1e3) / 10 : 0,
      avgDurationMinutes: durs.length > 0 ? Math.round(durs.reduce((a, b) => a + b, 0) / durs.length) : 0
    };
  });
  const monthBuckets = /* @__PURE__ */ new Map();
  for (const r of rangeReservations) {
    const ym = toLocalYmd(Date.parse(r.start_at), tzOffsetMinutes).slice(0, 7);
    const arr = monthBuckets.get(ym) ?? [];
    arr.push(r);
    monthBuckets.set(ym, arr);
  }
  const endYm = endDate.slice(0, 7);
  if (!monthBuckets.has(endYm)) monthBuckets.set(endYm, []);
  const monthlyTrends = Array.from(monthBuckets.entries()).sort(([a], [b]) => a.localeCompare(b)).slice(-12).map(([ym, rows]) => {
    const completedOrActive = rows.filter(
      (r) => r.status === "checked_in" || r.status === "completed" || r.status === "reserved"
    ).length;
    const cancelled = rows.filter((r) => r.status === "cancelled").length;
    const durs = rows.filter((r) => r.entered_at && r.exited_at).map((r) => (Date.parse(r.exited_at) - Date.parse(r.entered_at)) / 6e4).filter((m) => m >= 0);
    return {
      periodKey: ym,
      label: formatMonthLabel(ym),
      totalBookings: rows.length,
      completedOrActive,
      cancelled,
      cancellationRate: rows.length > 0 ? Math.round(cancelled / rows.length * 1e3) / 10 : 0,
      avgDurationMinutes: durs.length > 0 ? Math.round(durs.reduce((a, b) => a + b, 0) / durs.length) : 0
    };
  });
  const zoneUtilization = overview.zones.map((z) => {
    const used = z.occupied + z.reserved;
    const zRows = rangeReservations.filter((r) => r.zone_id === z.id);
    const zCancels = zRows.filter((r) => r.status === "cancelled").length;
    const zDurs = zRows.filter((r) => r.entered_at && r.exited_at).map((r) => (Date.parse(r.exited_at) - Date.parse(r.entered_at)) / 6e4).filter((m) => m >= 0);
    return {
      zoneId: z.id,
      zoneLabel: z.label,
      total: z.total,
      available: z.available,
      occupied: z.occupied,
      reserved: z.reserved,
      maintenance: z.maintenance,
      occupancyRate: z.total > 0 ? Math.round(used / z.total * 100) : 0,
      periodBookings: zRows.length,
      periodCancellations: zCancels,
      avgDurationMinutes: zDurs.length > 0 ? Math.round(zDurs.reduce((a, b) => a + b, 0) / zDurs.length) : 0
    };
  });
  const slotAgg = /* @__PURE__ */ new Map();
  for (const r of rangeReservations) {
    const existing = slotAgg.get(r.slot_id) ?? {
      slotId: r.slot_id,
      slotLabel: r.slot_label,
      zoneId: r.zone_id,
      zoneLabel: r.zone_label,
      slotType: r.slot_type,
      bookingsCount: 0,
      completedVisitsCount: 0,
      cancelledCount: 0
    };
    existing.bookingsCount++;
    if (r.status === "completed" || r.status === "checked_in") {
      existing.completedVisitsCount++;
    }
    if (r.status === "cancelled") {
      existing.cancelledCount++;
    }
    slotAgg.set(r.slot_id, existing);
  }
  const topBookedSlots = Array.from(slotAgg.values()).sort((a, b) => b.bookingsCount - a.bookingsCount || a.slotLabel.localeCompare(b.slotLabel)).slice(0, 8).map((s) => ({
    ...s,
    sharePercent: totalReservations > 0 ? Math.round(s.bookingsCount / totalReservations * 1e3) / 10 : 0
  }));
  const dayA = computeComparisonBlock("Day A", compareDayA, compareDayA, allZoneReservations, tzOffsetMinutes);
  const dayB = computeComparisonBlock("Day B", compareDayB, compareDayB, allZoneReservations, tzOffsetMinutes);
  const thisWeek = computeComparisonBlock(
    "Selected 7-Day Window",
    shiftYmd(endDate, -6),
    endDate,
    allZoneReservations,
    tzOffsetMinutes
  );
  const previousWeek = computeComparisonBlock(
    "Prior 7-Day Window",
    shiftYmd(endDate, -13),
    shiftYmd(endDate, -7),
    allZoneReservations,
    tzOffsetMinutes
  );
  void toLocalHour;
  return {
    filters: {
      startDate,
      endDate,
      zoneId: zoneIdFilter,
      compareDayA,
      compareDayB
    },
    dataSource: {
      mode: dataMode,
      totalRecordsInRange: rangeReservations.length,
      userCreatedCount,
      sampleRecordCount,
      notice: dataNotice
    },
    visitMetrics: {
      totalVisits,
      activeGateVisits,
      completedVisits,
      avgDurationMinutes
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
      peakHourCount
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
      previousWeek
    }
  };
}
function safeCsvCell(value) {
  const raw = value === null || value === void 0 ? "" : String(value);
  const isPureNumeric = /^-?\d+(\.\d+)?$/.test(raw);
  const needsFormulaGuard = !isPureNumeric && /^[=+\-@\t\r]/.test(raw);
  const guarded = needsFormulaGuard ? `'${raw}` : raw;
  if (/[",\n\r]/.test(guarded)) {
    return `"${guarded.replace(/"/g, '""')}"`;
  }
  return guarded;
}
function buildAnalyticsCsvReport(analytics) {
  const lines = [];
  const pushRow = (...cells) => {
    lines.push(cells.map(safeCsvCell).join(","));
  };
  pushRow("CampusPark Administrator Analytics Report");
  pushRow("Date Range", `${analytics.filters.startDate} to ${analytics.filters.endDate}`);
  pushRow("Zone Filter", analytics.filters.zoneId);
  pushRow("Data Source Status", analytics.dataSource.mode, analytics.dataSource.notice);
  pushRow("");
  pushRow("SUMMARY METRICS");
  pushRow("Metric", "Value");
  pushRow("Total Reservations (Filtered)", analytics.summaryRates.totalReservations);
  pushRow("Completed Visits", analytics.visitMetrics.completedVisits);
  pushRow("Active Gate Check-Ins", analytics.visitMetrics.activeGateVisits);
  pushRow("Average Parking Duration (min)", analytics.visitMetrics.avgDurationMinutes);
  pushRow("Cancelled Reservations", analytics.summaryRates.cancelledCount);
  pushRow("Cancellation Rate (%)", analytics.summaryRates.cancellationRate);
  pushRow("Peak Parking Hour", analytics.summaryRates.peakHourLabel ?? "N/A");
  pushRow("Peak Hour Overlapping Volume", analytics.summaryRates.peakHourCount);
  pushRow("");
  pushRow("DAILY PARKING OCCUPANCY");
  pushRow("Date", "Label", "Total Bookings", "Occupied/Completed", "Reserved", "Cancelled", "Occupancy Rate (%)");
  for (const d of analytics.dailyOccupancy) {
    pushRow(d.date, d.label, d.totalBookings, d.occupiedOrCompleted, d.reserved, d.cancelled, d.occupancyRate);
  }
  pushRow("");
  pushRow("WEEKLY PARKING TRENDS");
  pushRow("Week Start", "Label", "Total Bookings", "Completed/Active", "Cancelled", "Cancellation Rate (%)", "Avg Duration (min)");
  for (const w of analytics.weeklyTrends) {
    pushRow(w.periodKey, w.label, w.totalBookings, w.completedOrActive, w.cancelled, w.cancellationRate, w.avgDurationMinutes);
  }
  pushRow("");
  pushRow("MONTHLY PARKING TRENDS");
  pushRow("Month", "Label", "Total Bookings", "Completed/Active", "Cancelled", "Cancellation Rate (%)", "Avg Duration (min)");
  for (const m of analytics.monthlyTrends) {
    pushRow(m.periodKey, m.label, m.totalBookings, m.completedOrActive, m.cancelled, m.cancellationRate, m.avgDurationMinutes);
  }
  pushRow("");
  pushRow("PEAK HOURS (06:00 - 22:00)");
  pushRow("Hour", "Scheduled/Completed", "Checked In", "Total");
  for (const h of analytics.hourlyDemand) {
    pushRow(h.hourLabel, h.bookedCount, h.checkedInCount, h.bookedCount + h.checkedInCount);
  }
  pushRow("");
  pushRow("ZONE-WISE UTILIZATION");
  pushRow("Zone", "Total Bays", "Available Now", "Occupied Now", "Reserved Now", "Maintenance", "Live Occupancy (%)", "Period Bookings", "Period Cancellations", "Avg Duration (min)");
  for (const z of analytics.zoneUtilization) {
    pushRow(z.zoneLabel, z.total, z.available, z.occupied, z.reserved, z.maintenance, z.occupancyRate, z.periodBookings, z.periodCancellations, z.avgDurationMinutes);
  }
  pushRow("");
  pushRow("MOST FREQUENTLY BOOKED SLOTS");
  pushRow("Slot", "Zone", "Bay Type", "Bookings", "Completed/Active Visits", "Cancelled", "Share (%)");
  for (const s of analytics.topBookedSlots) {
    pushRow(s.slotLabel, s.zoneLabel, s.slotType, s.bookingsCount, s.completedVisitsCount, s.cancelledCount, s.sharePercent);
  }
  pushRow("");
  pushRow("DAY & WEEK COMPARISONS");
  pushRow("Comparison Group", "Window", "Bookings", "Checked-In/Completed", "Cancelled", "Cancellation Rate (%)", "Avg Duration (min)", "Peak Hour");
  for (const c of [
    analytics.comparisons.dayA,
    analytics.comparisons.dayB,
    analytics.comparisons.thisWeek,
    analytics.comparisons.previousWeek
  ]) {
    pushRow(
      c.label,
      c.rangeLabel,
      c.totalBookings,
      c.checkedInOrCompleted,
      c.cancelledCount,
      c.cancellationRate,
      c.avgDurationMinutes,
      c.peakHourLabel ?? "N/A"
    );
  }
  return lines.join("\n");
}
function getNotificationsForUser(userId, role) {
  expireStaleReservations();
  let readAtMs = 0;
  if (userId) {
    const readRow = db.prepare("SELECT read_at FROM notification_reads WHERE user_id = ?").get(userId);
    if (readRow) {
      readAtMs = Date.parse(readRow.read_at) || 0;
    }
  }
  const items = [];
  if (userId) {
    const persistedNotifs = db.prepare(
      `SELECT id, title, message, is_read, entity_id, created_at
         FROM notifications
         WHERE user_id = ?
         ORDER BY id DESC
         LIMIT 15`
    ).all(userId);
    for (const n of persistedNotifs) {
      items.push({
        id: `notif-${n.id}`,
        category: "reminder",
        title: n.title,
        message: n.message,
        createdAt: n.created_at,
        unread: n.is_read === 0 && Date.parse(n.created_at) > readAtMs,
        entityId: n.entity_id
      });
    }
    const myUpcoming = db.prepare(
      `SELECT r.id, r.slot_id, z.label AS zone_label, r.start_at, r.status, r.created_at
         FROM reservations r
         JOIN slots s ON s.id = r.slot_id
         JOIN zones z ON z.id = s.zone_id
         WHERE r.user_id = ? AND r.status IN ('reserved', 'checked_in')
         ORDER BY r.start_at ASC
         LIMIT 5`
    ).all(userId);
    for (const r of myUpcoming) {
      items.push({
        id: `rem-${r.id}`,
        category: "reminder",
        title: r.status === "checked_in" ? `Active Parking Session \xB7 Slot ${r.slot_id}` : `Upcoming Reservation \xB7 Slot ${r.slot_id}`,
        message: r.status === "checked_in" ? `Vehicle is currently checked in at ${r.zone_label} (${r.id}). Remember to release your slot when departing.` : `Reservation ${r.id} in ${r.zone_label} is scheduled for ${new Date(
          r.start_at
        ).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.`,
        createdAt: r.created_at,
        unread: Date.parse(r.created_at) > readAtMs,
        entityId: r.id
      });
    }
  }
  const activityRows = db.prepare(
    `SELECT id, action, entity_id, actor_name, actor_role, summary, created_at
       FROM activity_logs
       ORDER BY id DESC
       LIMIT 15`
  ).all();
  const isPrivileged = role === "attendant" || role === "admin";
  for (const log of activityRows) {
    const actionTitles = {
      reserve: "Slot Reserved",
      check_in: "Gate Check-In Recorded",
      check_out: "Gate Check-Out Completed",
      release: "Slot Released Early",
      cancel: "Reservation Cancelled",
      expire: "Unclaimed Reservation Expired",
      slot_create: "New Parking Slot Added",
      slot_update: "Slot Status Updated",
      slot_delete: "Parking Slot Removed",
      zone_create: "Parking Zone Created",
      zone_update: "Parking Zone Updated",
      role_update: "Account Role Updated",
      attendant_claim: "Attendant Credentials Initialized",
      admin_claim: "Admin Credentials Initialized"
    };
    items.push({
      id: `act-${log.id}`,
      category: "activity",
      title: actionTitles[log.action] || "Campus Lot Update",
      message: isPrivileged ? `${log.summary} (${log.actor_name})` : log.summary,
      createdAt: log.created_at,
      unread: userId ? Date.parse(log.created_at) > readAtMs : false,
      entityId: log.entity_id
    });
  }
  return items;
}
function markNotificationsRead(userId) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  db.prepare(`UPDATE notifications SET is_read = 1 WHERE user_id = ?`).run(userId);
  db.prepare(
    `INSERT INTO notification_reads (user_id, read_at) VALUES (?, ?)
     ON CONFLICT(user_id) DO UPDATE SET read_at = excluded.read_at`
  ).run(userId, nowIso);
  return nowIso;
}
var SHARED_RESERVATION_SELECT_SQL = `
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
function getReservationsForUser(userId) {
  expireStaleReservations();
  const rows = db.prepare(`${SHARED_RESERVATION_SELECT_SQL} WHERE r.user_id = ? ORDER BY r.start_at DESC`).all(userId);
  return mapReservationRows(rows);
}
var ZONE_ENTRANCE_NAMES = {
  "zone-a": "Science Hall Walkway Entrance",
  "zone-b": "Central Library Main Entrance",
  "zone-c": "North Gate EV Canopy Entrance"
};
function getEntranceProximityMap() {
  const rows = db.prepare(
    `SELECT s.id, s.zone_id, s.label
       FROM slots s
       ORDER BY s.zone_id ASC, s.label ASC`
  ).all();
  const zoneCounters = /* @__PURE__ */ new Map();
  const map = /* @__PURE__ */ new Map();
  for (const row of rows) {
    const idx = zoneCounters.get(row.zone_id) ?? 0;
    zoneCounters.set(row.zone_id, idx + 1);
    const entranceRank = idx + 1;
    const distanceMeters = 15 + idx * 11;
    const entranceName = ZONE_ENTRANCE_NAMES[row.zone_id] ?? "Zone Main Entrance";
    map.set(row.id, {
      entranceRank,
      distanceMeters,
      entranceName,
      entranceDistanceLabel: `${distanceMeters}m from ${entranceName}`
    });
  }
  return map;
}
function listAllUsers() {
  const rows = db.prepare(
    `SELECT id, name, email, role, vehicle_number, vehicle_type, student_id, phone, is_sample, created_at
       FROM users
       ORDER BY created_at DESC`
  ).all();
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
    createdAt: u.created_at
  }));
}
function updateUserRole(targetUserId, nextRole) {
  const result = db.prepare(`UPDATE users SET role = ? WHERE id = ?`).run(nextRole, targetUserId);
  return result.changes > 0;
}
function listAllVisits() {
  return db.prepare(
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
  ).all();
}
function createZone(id, label, description, distanceLabel) {
  db.prepare(
    `INSERT INTO zones (id, label, description, distance_label, total_slots) VALUES (?, ?, ?, ?, 0)`
  ).run(id, label, description, distanceLabel);
  return { id, label, description, distanceLabel, totalSlots: 0 };
}
function updateZone(id, label, description, distanceLabel) {
  const res = db.prepare(`UPDATE zones SET label = ?, description = ?, distance_label = ? WHERE id = ?`).run(label, description, distanceLabel, id);
  if (res.changes === 0) return null;
  const row = db.prepare(`SELECT id, label, description, distance_label, total_slots FROM zones WHERE id = ?`).get(id);
  return {
    id: row.id,
    label: row.label,
    description: row.description,
    distanceLabel: row.distance_label,
    totalSlots: row.total_slots
  };
}

// server/auth.ts
import crypto2 from "crypto";
var EPHEMERAL_SECRET = crypto2.randomBytes(32).toString("hex");
function getSigningKey() {
  const envSecret = process.env.SESSION_SECRET?.trim();
  return envSecret && envSecret.length >= 16 ? envSecret : EPHEMERAL_SECRET;
}
function hashPassword(password) {
  const salt = crypto2.randomBytes(16).toString("hex");
  const derived = crypto2.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}
function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(":")) return false;
  const [salt, keyHex] = storedHash.split(":");
  if (!salt || !keyHex) return false;
  const derived = crypto2.scryptSync(password, salt, 64);
  const storedBuf = Buffer.from(keyHex, "hex");
  if (derived.length !== storedBuf.length) return false;
  return crypto2.timingSafeEqual(derived, storedBuf);
}
function timingSafeEqualStrings(a, b) {
  const digestA = crypto2.createHash("sha256").update(a).digest();
  const digestB = crypto2.createHash("sha256").update(b).digest();
  return crypto2.timingSafeEqual(digestA, digestB);
}
function signSessionToken(user) {
  const payload = {
    sub: user.id,
    role: user.role,
    name: user.name,
    email: user.email,
    exp: Date.now() + 1e3 * 60 * 60 * 12
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto2.createHmac("sha256", getSigningKey()).update(encoded).digest("base64url");
  return `${encoded}.${sig}`;
}
function verifySessionToken(token) {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;
  const expectedSig = crypto2.createHmac("sha256", getSigningKey()).update(encoded).digest("base64url");
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto2.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (!parsed.sub || !parsed.role || parsed.exp < Date.now()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}
function optionalAuth(req, _res, next) {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    const verified = verifySessionToken(token);
    if (verified) {
      req.authUser = verified;
    }
  }
  next();
}
function requireAuth(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    res.status(401).json({ error: "Authentication required. Please sign in." });
    return;
  }
  const token = authHeader.slice(7).trim();
  const verified = verifySessionToken(token);
  if (!verified) {
    res.status(401).json({ error: "Session expired or invalid. Please sign in again." });
    return;
  }
  req.authUser = verified;
  next();
}
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.authUser) {
      res.status(401).json({ error: "Authentication required." });
      return;
    }
    if (!roles.includes(req.authUser.role)) {
      res.status(403).json({
        error: `Access restricted to ${roles.join(" or ")} accounts.`
      });
      return;
    }
    next();
  };
}

// server/ai.ts
import {
  GoogleGenAI,
  Type
} from "@google/genai";
function getGeminiClient() {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not configured on the server.");
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build"
      }
    }
  });
}
async function generateParkingRecommendation(params) {
  const { requestedZoneId, vehicleType, startAt, endAt, zones, allWindowAvailability } = params;
  const availableSlots = allWindowAvailability.filter((s) => s.availableForWindow);
  const requestedZone = zones.find((z) => z.id === requestedZoneId);
  const requestedZoneLabel = requestedZone?.label ?? "Any Campus Zone";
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
        type: s.type
      }))
    };
  });
  if (availableSlots.length === 0) {
    return {
      bestSlotId: null,
      bestSlotLabel: null,
      bestSlotZoneLabel: null,
      bestSlotReason: "No slots are free during this exact time window across all campus zones.",
      nearbySlots: [],
      availabilitySummary: "All campus slots are reserved, occupied, or under maintenance during the selected time window. Try shifting your start or end time.",
      sourceNotice: "Software-generated recommendation based on current reservation records (not physical sensor detection)."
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
4. Keep explanations clear, concise, and factual. Never claim to use cameras or physical sensors\u2014explicitly base advice on reservation records.

Requested window: ${startAt} to ${endAt}
Vehicle type: ${vehicleType}
Availability snapshot by zone:
${JSON.stringify(zoneCounts, null, 2)}
`;
  const response = await ai.models.generateContent({
    model: "gemini-4-hydrogen",
    contents: prompt,
    config: {
      systemInstruction: "You recommend campus parking slots strictly from the provided verified reservation database snapshot.",
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          bestSlotId: {
            type: Type.STRING,
            description: "The exact slotId from availableSlotList that best matches the request."
          },
          bestSlotReason: {
            type: Type.STRING,
            description: "1-2 concise sentences explaining why this slot is recommended."
          },
          nearbySlotIds: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: "Up to 3 alternative available slotIds in the same or nearby zones."
          },
          nearbyReasons: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: "Matching 1-sentence reason for each nearbySlotId."
          },
          availabilitySummary: {
            type: Type.STRING,
            description: "A 2-sentence overview of campus parking availability for this window."
          }
        },
        required: [
          "bestSlotId",
          "bestSlotReason",
          "nearbySlotIds",
          "nearbyReasons",
          "availabilitySummary"
        ]
      }
    }
  });
  const rawText = (response.text ?? "{}").trim();
  const parsed = JSON.parse(rawText);
  const availableMap = new Map(availableSlots.map((s) => [s.id, s]));
  const inZoneAvailable = availableSlots.filter((s) => s.zoneId === requestedZoneId);
  const fallbackBest = inZoneAvailable[0] ?? availableSlots[0];
  const validBest = parsed.bestSlotId && availableMap.has(parsed.bestSlotId) ? availableMap.get(parsed.bestSlotId) : fallbackBest;
  const nearbySlots = [];
  const candidateNearbyIds = Array.isArray(parsed.nearbySlotIds) ? parsed.nearbySlotIds : [];
  candidateNearbyIds.forEach((id, idx) => {
    const slot = availableMap.get(id);
    if (slot && slot.id !== validBest.id && nearbySlots.length < 3) {
      nearbySlots.push({
        slotId: slot.id,
        slotLabel: slot.label,
        zoneLabel: slot.zoneLabel,
        slotType: slot.type,
        reason: parsed.nearbyReasons?.[idx] || `Available ${slot.type} slot in ${slot.zoneLabel}.`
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
          reason: `Available ${s.type} bay in ${s.zoneLabel}.`
        });
      }
    }
  }
  return {
    bestSlotId: validBest.id,
    bestSlotLabel: validBest.label,
    bestSlotZoneLabel: validBest.zoneLabel,
    bestSlotReason: parsed.bestSlotReason || `Slot ${validBest.label} in ${validBest.zoneLabel} is available for your ${vehicleType} during this time window.`,
    nearbySlots,
    availabilitySummary: parsed.availabilitySummary || `${availableSlots.length} of ${allWindowAvailability.length} campus parking slots are open for your selected window.`,
    sourceNotice: "Software-generated recommendation based on current reservation records (not physical sensor detection)."
  };
}
function normalizeQueryWindow(startAtRaw, endAtRaw) {
  const nowMs = Date.now();
  let startMs = startAtRaw ? Date.parse(startAtRaw) : Number.NaN;
  let endMs = endAtRaw ? Date.parse(endAtRaw) : Number.NaN;
  if (Number.isNaN(startMs)) {
    const rounded = new Date(nowMs + 10 * 6e4);
    rounded.setMinutes(Math.ceil(rounded.getMinutes() / 15) * 15, 0, 0);
    startMs = rounded.getTime();
  }
  let durationMs = !Number.isNaN(endMs) && endMs > startMs ? endMs - startMs : 2 * 60 * 6e4;
  durationMs = Math.min(Math.max(durationMs, 30 * 6e4), 12 * 60 * 6e4);
  let adjustedToNextDay = false;
  if (startMs + durationMs <= nowMs + 5 * 6e4) {
    startMs += 24 * 60 * 6e4;
    adjustedToNextDay = true;
  }
  endMs = startMs + durationMs;
  return {
    startAt: new Date(startMs).toISOString(),
    endAt: new Date(endMs).toISOString(),
    adjustedToNextDay
  };
}
function vehicleSuitabilityScore(slotType, vehicleType) {
  const vt = vehicleType.trim().toLowerCase();
  if (vt === "ev") {
    if (slotType === "ev") return { score: 100, matchLabel: "Ideal EV Charger Bay" };
    if (slotType === "standard") return { score: 65, matchLabel: "Compatible Standard Bay" };
    if (slotType === "compact") return { score: 45, matchLabel: "Compact Bay" };
    return { score: 20, matchLabel: "Accessible Priority Bay" };
  }
  if (vt === "compact" || vt === "motorcycle") {
    if (slotType === "compact") return { score: 95, matchLabel: "Best Fit Compact Bay" };
    if (slotType === "standard") return { score: 80, matchLabel: "Standard Bay" };
    if (slotType === "ev") return { score: 50, matchLabel: "EV Bay" };
    return { score: 20, matchLabel: "Accessible Priority Bay" };
  }
  if (vt === "suv") {
    if (slotType === "standard") return { score: 95, matchLabel: "Full-Size Standard Bay" };
    if (slotType === "ev") return { score: 70, matchLabel: "EV / Standard Width Bay" };
    if (slotType === "compact") return { score: 25, matchLabel: "Tight Fit (Compact Bay)" };
    return { score: 20, matchLabel: "Accessible Priority Bay" };
  }
  if (slotType === "standard") return { score: 95, matchLabel: "Standard Sedan Bay" };
  if (slotType === "compact") return { score: 75, matchLabel: "Compact Compatible Bay" };
  if (slotType === "ev") return { score: 65, matchLabel: "EV Bay" };
  return { score: 20, matchLabel: "Accessible Priority Bay" };
}
function formatOffsetLocalClock(dateMs, tzOffsetMinutes) {
  const shifted = new Date(dateMs - tzOffsetMinutes * 6e4);
  return shifted.toISOString().replace("T", " ").slice(0, 16);
}
var findAvailableSlotsDecl = {
  name: "find_available_slots",
  description: "Query the real parking database for available slots in a given time window, considering zone preference, vehicle type, and entrance proximity.",
  parameters: {
    type: Type.OBJECT,
    properties: {
      startAtIso: {
        type: Type.STRING,
        description: "ISO 8601 start timestamp with timezone offset (e.g. 2026-12-08T14:00:00-08:00). Omit to default to the next available 2-hour window starting soon."
      },
      endAtIso: {
        type: Type.STRING,
        description: "ISO 8601 end timestamp with timezone offset. Defaults to 2 hours after startAtIso if omitted."
      },
      zoneId: {
        type: Type.STRING,
        description: "Optional zone filter: zone-a, zone-b, or zone-c. Omit to check all zones."
      },
      vehicleType: {
        type: Type.STRING,
        description: "Driver vehicle type: Sedan, SUV, EV, Compact, or Motorcycle."
      },
      preferNearestEntrance: {
        type: Type.BOOLEAN,
        description: "Set true when the driver asks for slots closest to an entrance."
      }
    }
  }
};
var getZoneOccupancyDecl = {
  name: "get_zone_occupancy",
  description: "Get real-time software-tracked occupancy counts and availability rates across all campus parking zones (Zone A, Zone B, Zone C) to identify the least or most occupied zone.",
  parameters: {
    type: Type.OBJECT,
    properties: {}
  }
};
var getEntranceProximitySlotsDecl = {
  name: "get_entrance_proximity_slots",
  description: "List parking slots ordered by walking distance to a zone entrance along with their live availability for the target time window.",
  parameters: {
    type: Type.OBJECT,
    properties: {
      zoneId: {
        type: Type.STRING,
        description: "Target zone ID (zone-a, zone-b, or zone-c). Uses selected preference if omitted."
      },
      startAtIso: {
        type: Type.STRING,
        description: "Optional ISO start timestamp to verify booking conflicts."
      },
      endAtIso: {
        type: Type.STRING,
        description: "Optional ISO end timestamp to verify booking conflicts."
      },
      vehicleType: {
        type: Type.STRING,
        description: "Optional vehicle type for fit scoring."
      }
    }
  }
};
var getBusiestParkingHoursDecl = {
  name: "get_busiest_parking_hours",
  description: "Retrieve hourly reservation and check-in demand metrics from the database to answer questions about peak or quiet parking hours.",
  parameters: {
    type: Type.OBJECT,
    properties: {}
  }
};
var getMyReservationsDecl = {
  name: "get_my_reservations",
  description: "Retrieve and summarize the currently signed-in user personal parking reservations from the database.",
  parameters: {
    type: Type.OBJECT,
    properties: {}
  }
};
var ASSISTANT_TOOLS = [
  {
    functionDeclarations: [
      findAvailableSlotsDecl,
      getZoneOccupancyDecl,
      getEntranceProximitySlotsDecl,
      getBusiestParkingHoursDecl,
      getMyReservationsDecl
    ]
  }
];
var SOURCE_NOTICE = "Grounded in live SQLite reservation records (software-tracked, no physical sensors). Bookings are confirmed only after backend validation.";
async function runParkingAssistantChat(params) {
  const { messages, authUser, preferences } = params;
  const ai = getGeminiClient();
  const zones = getAllZones();
  const proximityMap = getEntranceProximityMap();
  const tzOffset = typeof preferences.tzOffsetMinutes === "number" && Number.isFinite(preferences.tzOffsetMinutes) ? preferences.tzOffsetMinutes : 0;
  const preferredZone = zones.find((z) => z.id === preferences.zoneId) ?? null;
  const effectiveVehicleType = preferences.vehicleType?.trim() || authUser?.vehicleType || "Sedan";
  const nowMs = Date.now();
  const localNowStr = formatOffsetLocalClock(nowMs, tzOffset);
  const sign = tzOffset <= 0 ? "+" : "-";
  const absMins = Math.abs(tzOffset);
  const tzString = `${sign}${String(Math.floor(absMins / 60)).padStart(2, "0")}:${String(
    absMins % 60
  ).padStart(2, "0")}`;
  const systemInstruction = `
You are CampusPark AI Assistant, a helpful, factual campus parking advisor backed by real SQLite database functions.
Current user local time: ${localNowStr} (UTC${tzString}).
Preferred zone filter selected by user: ${preferredZone ? `${preferredZone.id} (${preferredZone.label})` : "Any zone (no restriction)"}.
User vehicle type: ${effectiveVehicleType}.
Signed-in account: ${authUser ? `${authUser.name} (${authUser.role}, vehicle ${authUser.vehicleNumber || "not set"})` : "Not signed in (anonymous guest)"}.

CRITICAL RULES \u2014 NEVER VIOLATE:
1. Always call the database tool functions before answering questions about availability, zones, entrance proximity, busy hours, or user reservations.
2. NEVER invent slot IDs, availability, reservation IDs, or occupancy numbers. Only cite slots and metrics explicitly returned by tool responses.
3. NEVER claim a reservation is confirmed or booked inside chat\u2014explain that users must click the "Reserve" button on a verified recommendation card so the backend reservation transaction validates and confirms it.
4. NEVER claim to read physical IoT sensors, cameras, or hardware detectors. Always be clear that data comes from verified software reservation and gate check-in records.
5. When the user asks for an available slot at a time (e.g. "2 PM"), convert it cleanly using their timezone UTC${tzString} (and if that time today has already passed, note clearly that you checked the next upcoming occurrence).
6. When recommending slots, consider slot availability, requested time window, vehicle type (${effectiveVehicleType}), and zone preference (${preferredZone ? preferredZone.label : "all zones"}). Keep responses concise, structured, and easy to scan.
`;
  const conversationHistory = messages.slice(-10).map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.text }]
  }));
  const toolsUsed = /* @__PURE__ */ new Set();
  const candidatePool = /* @__PURE__ */ new Map();
  const registerCandidate = (slot, startAt, endAt, vehicleType, reason) => {
    if (!slot.availableForWindow) return;
    const prox = proximityMap.get(slot.id);
    const fit = vehicleSuitabilityScore(slot.type, vehicleType);
    candidatePool.set(slot.id, {
      slotId: slot.id,
      slotLabel: slot.label,
      zoneId: slot.zoneId,
      zoneLabel: slot.zoneLabel,
      slotType: slot.type,
      entranceDistanceLabel: prox?.entranceDistanceLabel ?? "Standard walkway access",
      startAt,
      endAt,
      vehicleTypeMatch: fit.matchLabel,
      reason,
      availableForWindow: true
    });
  };
  const executeTool = (name, rawArgs) => {
    toolsUsed.add(name);
    const args = rawArgs ?? {};
    if (name === "find_available_slots") {
      const requestedZone = typeof args.zoneId === "string" && args.zoneId.trim() ? args.zoneId.trim() : preferences.zoneId && preferences.zoneId !== "all" ? preferences.zoneId : void 0;
      const vt = typeof args.vehicleType === "string" && args.vehicleType.trim() ? args.vehicleType.trim() : effectiveVehicleType;
      const preferNearest = Boolean(args.preferNearestEntrance);
      const win = normalizeQueryWindow(
        typeof args.startAtIso === "string" ? args.startAtIso : void 0,
        typeof args.endAtIso === "string" ? args.endAtIso : void 0
      );
      const allSlots = getWindowAvailability(win.startAt, win.endAt);
      const openSlots = allSlots.filter((s) => s.availableForWindow);
      const ranked = openSlots.map((s) => {
        const prox = proximityMap.get(s.id);
        const fit = vehicleSuitabilityScore(s.type, vt);
        const zoneMatchBonus = requestedZone && s.zoneId === requestedZone ? 200 : 0;
        const proximityBonus = prox ? Math.max(0, 20 - prox.entranceRank) * (preferNearest ? 8 : 2) : 0;
        return {
          slot: s,
          prox,
          fit,
          rankScore: zoneMatchBonus + fit.score + proximityBonus
        };
      }).sort((a, b) => b.rankScore - a.rankScore);
      const topMatches = ranked.slice(0, 6);
      for (const item of topMatches) {
        const reason = `${item.fit.matchLabel} \xB7 ${item.prox?.entranceDistanceLabel ?? "Zone access"}${requestedZone && item.slot.zoneId === requestedZone ? " in your preferred zone" : ""}`;
        registerCandidate(item.slot, win.startAt, win.endAt, vt, reason);
      }
      const requestedZoneOpenCount = requestedZone ? openSlots.filter((s) => s.zoneId === requestedZone).length : openSlots.length;
      return {
        windowStartIso: win.startAt,
        windowEndIso: win.endAt,
        windowStartLocal: formatOffsetLocalClock(Date.parse(win.startAt), tzOffset),
        windowEndLocal: formatOffsetLocalClock(Date.parse(win.endAt), tzOffset),
        adjustedToNextDay: win.adjustedToNextDay,
        requestedZoneId: requestedZone ?? "all",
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
          entranceDistance: m.prox?.entranceDistanceLabel ?? "Standard access",
          distanceMeters: m.prox?.distanceMeters ?? 50,
          availableForWindow: true
        })),
        dataSource: "SQLite reservations + slots tables (software-tracked, no physical sensors)"
      };
    }
    if (name === "get_zone_occupancy") {
      const overview = getParkingOverview(false);
      const rankedZones = overview.zones.map((z) => {
        const used = z.occupied + z.reserved;
        const occupancyPercent = z.total > 0 ? Math.round(used / z.total * 100) : 0;
        return {
          zoneId: z.id,
          zoneLabel: z.label,
          distanceLabel: z.distanceLabel,
          totalSlots: z.total,
          availableNow: z.available,
          occupiedNow: z.occupied,
          reservedUpcoming: z.reserved,
          maintenance: z.maintenance,
          occupancyPercent
        };
      }).sort((a, b) => a.occupancyPercent - b.occupancyPercent || b.availableNow - a.availableNow);
      return {
        campusSummary: overview.summary,
        zonesLeastToMostOccupied: rankedZones,
        leastOccupiedZone: rankedZones[0] ?? null,
        trackingNotice: overview.trackingNotice
      };
    }
    if (name === "get_entrance_proximity_slots") {
      const targetZone = typeof args.zoneId === "string" && args.zoneId.trim() ? args.zoneId.trim() : preferences.zoneId && preferences.zoneId !== "all" ? preferences.zoneId : void 0;
      const vt = typeof args.vehicleType === "string" && args.vehicleType.trim() ? args.vehicleType.trim() : effectiveVehicleType;
      const win = normalizeQueryWindow(
        typeof args.startAtIso === "string" ? args.startAtIso : void 0,
        typeof args.endAtIso === "string" ? args.endAtIso : void 0
      );
      const slots = getWindowAvailability(win.startAt, win.endAt, targetZone);
      const ordered = slots.map((s) => {
        const prox = proximityMap.get(s.id);
        const fit = vehicleSuitabilityScore(s.type, vt);
        return {
          slot: s,
          prox,
          fit
        };
      }).sort(
        (a, b) => (a.prox?.distanceMeters ?? 999) - (b.prox?.distanceMeters ?? 999)
      );
      const availableNearest = ordered.filter((o) => o.slot.availableForWindow).slice(0, 4);
      for (const item of availableNearest) {
        registerCandidate(
          item.slot,
          win.startAt,
          win.endAt,
          vt,
          `Closest available bay (${item.prox?.entranceDistanceLabel ?? "Near entrance"}) \xB7 ${item.fit.matchLabel}`
        );
      }
      return {
        zoneFilter: targetZone ?? "all zones",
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
          entranceDistanceLabel: o.prox?.entranceDistanceLabel ?? "Zone walkway",
          availableForWindow: o.slot.availableForWindow,
          conflictReason: o.slot.conflictReason,
          vehicleMatch: o.fit.matchLabel
        }))
      };
    }
    if (name === "get_busiest_parking_hours") {
      const analytics = getAnalyticsData();
      const rankedHours = analytics.hourlyDemand.map((h) => ({
        hourLabel: h.hourLabel,
        totalActiveBookings: h.bookedCount + h.checkedInCount,
        scheduledBookings: h.bookedCount,
        checkedInVisits: h.checkedInCount
      })).sort((a, b) => b.totalActiveBookings - a.totalActiveBookings);
      return {
        peakHours: rankedHours.slice(0, 4),
        quietestHours: rankedHours.slice(-4).reverse(),
        allHours: rankedHours,
        visitMetrics: analytics.visitMetrics,
        zoneUtilization: analytics.zoneUtilization
      };
    }
    if (name === "get_my_reservations") {
      if (!authUser) {
        return {
          authenticated: false,
          message: "The visitor is not signed in. Invite them to click Sign In or Demo Driver to load their personal reservation summary."
        };
      }
      const list = getReservationsForUser(authUser.id);
      const counts = {
        total: list.length,
        reserved: list.filter((r) => r.status === "reserved").length,
        checked_in: list.filter((r) => r.status === "checked_in").length,
        completed: list.filter((r) => r.status === "completed").length,
        cancelled: list.filter((r) => r.status === "cancelled").length,
        expired: list.filter((r) => r.status === "expired").length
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
          checkedInAt: r.visit?.enteredAt ? formatOffsetLocalClock(Date.parse(r.visit.enteredAt), tzOffset) : null,
          checkedOutAt: r.visit?.exitedAt ? formatOffsetLocalClock(Date.parse(r.visit.exitedAt), tzOffset) : null
        }))
      };
    }
    return { error: `Unknown tool: ${name}` };
  };
  let workingContents = [...conversationHistory];
  let finalReply = "";
  for (let step = 0; step < 4; step++) {
    const response = await ai.models.generateContent({
      model: "gemini-4-hydrogen",
      contents: workingContents,
      config: {
        systemInstruction,
        tools: ASSISTANT_TOOLS
      }
    });
    const modelContent = response.candidates?.[0]?.content;
    const functionCalls = response.functionCalls;
    if (functionCalls && functionCalls.length > 0 && modelContent) {
      workingContents.push(modelContent);
      const responseParts = functionCalls.map((fc) => {
        const result = executeTool(
          fc.name ?? "unknown",
          fc.args
        );
        return {
          functionResponse: {
            id: fc.id,
            name: fc.name ?? "unknown",
            response: { result }
          }
        };
      });
      workingContents.push({
        role: "user",
        parts: responseParts
      });
      continue;
    }
    finalReply = (response.text ?? "").trim();
    break;
  }
  if (!finalReply) {
    finalReply = "I checked the campus parking database, but could not generate a complete response. Please try rephrasing your question.";
  }
  const verifiedRecommendations = [];
  if (candidatePool.size > 0) {
    const candidates = Array.from(candidatePool.values());
    const mentionedFirst = [
      ...candidates.filter((c) => finalReply.includes(c.slotLabel)),
      ...candidates.filter((c) => !finalReply.includes(c.slotLabel))
    ];
    const windowCache = /* @__PURE__ */ new Map();
    for (const card of mentionedFirst) {
      if (verifiedRecommendations.length >= 3) break;
      const winKey = `${card.startAt}|${card.endAt}`;
      let availMap = windowCache.get(winKey);
      if (!availMap) {
        const fresh = getWindowAvailability(card.startAt, card.endAt);
        availMap = new Map(fresh.map((s) => [s.id, s]));
        windowCache.set(winKey, availMap);
      }
      const liveSlot = availMap.get(card.slotId);
      if (liveSlot && liveSlot.availableForWindow) {
        verifiedRecommendations.push({
          ...card,
          availableForWindow: true
        });
      }
    }
  }
  return {
    reply: finalReply,
    recommendations: verifiedRecommendations,
    toolsUsed: Array.from(toolsUsed),
    sourceNotice: SOURCE_NOTICE
  };
}

// server.ts
var PORT = 3e3;
var RESERVATION_SELECT_SQL = `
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
function toUserProfile(row) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    vehicleNumber: row.vehicle_number,
    vehicleType: row.vehicle_type,
    studentId: row.student_id ?? "",
    phone: row.phone ?? ""
  };
}
function generateUniqueReservationId() {
  const year = (/* @__PURE__ */ new Date()).getFullYear();
  for (let i = 0; i < 8; i++) {
    const suffix = crypto3.randomInt(1e3, 999999).toString().padStart(4, "0");
    const candidate = `RES-${year}-${suffix}`;
    const exists = db.prepare("SELECT 1 FROM reservations WHERE id = ?").get(candidate);
    if (!exists) return candidate;
  }
  return `RES-${year}-${crypto3.randomBytes(3).toString("hex").toUpperCase()}`;
}
function getReservationById(id) {
  const row = db.prepare(`${RESERVATION_SELECT_SQL} WHERE r.id = ?`).get(id);
  return row ? mapReservationRows([row])[0] : null;
}
function parseAnalyticsQuery(query) {
  const startDate = typeof query.startDate === "string" ? query.startDate.trim() : void 0;
  const endDate = typeof query.endDate === "string" ? query.endDate.trim() : void 0;
  const zoneId = typeof query.zoneId === "string" ? query.zoneId.trim() : void 0;
  const compareDayA = typeof query.compareDayA === "string" ? query.compareDayA.trim() : void 0;
  const compareDayB = typeof query.compareDayB === "string" ? query.compareDayB.trim() : void 0;
  const tzRaw = Number(query.tzOffsetMinutes);
  const tzOffsetMinutes = Number.isFinite(tzRaw) && Math.abs(tzRaw) <= 840 ? Math.trunc(tzRaw) : 0;
  return {
    startDate,
    endDate,
    zoneId,
    compareDayA,
    compareDayB,
    tzOffsetMinutes
  };
}
var VALID_SLOT_TYPES = ["standard", "ev", "accessible", "compact"];
var VALID_MANUAL_STATUSES = ["auto", "occupied_manual", "maintenance"];
var VALID_USER_ROLES = ["driver", "attendant", "admin"];
function createApp() {
  initDatabase();
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  const sseClients = /* @__PURE__ */ new Set();
  function broadcastParkingEvent(type, entityId = "") {
    const payload = JSON.stringify({
      type,
      entityId,
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
    const frame = `event: parking_updated
data: ${payload}

`;
    for (const client of sseClients) {
      try {
        client.write(frame);
      } catch {
        sseClients.delete(client);
      }
    }
  }
  app.get("/api/events", (req, res) => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();
    res.write(
      `event: connected
data: ${JSON.stringify({ timestamp: (/* @__PURE__ */ new Date()).toISOString() })}

`
    );
    sseClients.add(res);
    const heartbeat = setInterval(() => {
      try {
        res.write(": ping\n\n");
      } catch {
        clearInterval(heartbeat);
        sseClients.delete(res);
      }
    }, 25e3);
    heartbeat.unref?.();
    req.on("close", () => {
      clearInterval(heartbeat);
      sseClients.delete(res);
    });
  });
  app.get("/api/auth/me", requireAuth, (req, res) => {
    const userRow = db.prepare(
      "SELECT id, name, email, role, vehicle_number, vehicle_type, student_id, phone FROM users WHERE id = ?"
    ).get(req.authUser.sub);
    if (!userRow) {
      res.status(401).json({ error: "Account not found." });
      return;
    }
    res.json({ user: toUserProfile(userRow) });
  });
  app.patch("/api/auth/profile", requireAuth, (req, res) => {
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    const vehicleNumber = typeof req.body?.vehicleNumber === "string" ? req.body.vehicleNumber.trim().toUpperCase() : "";
    const vehicleType = typeof req.body?.vehicleType === "string" && req.body.vehicleType.trim() ? req.body.vehicleType.trim() : "Sedan";
    const studentId = typeof req.body?.studentId === "string" ? req.body.studentId.trim().slice(0, 40) : "";
    const phone = typeof req.body?.phone === "string" ? req.body.phone.trim().slice(0, 30) : "";
    if (name.length < 2 || name.length > 80) {
      res.status(400).json({ error: "Display name must be between 2 and 80 characters." });
      return;
    }
    if (vehicleNumber && !/^[A-Z0-9- ]{4,20}$/.test(vehicleNumber)) {
      res.status(400).json({
        error: "Vehicle plate must be 4-20 alphanumeric characters or hyphens."
      });
      return;
    }
    db.prepare(
      `UPDATE users SET name = ?, vehicle_number = ?, vehicle_type = ?, student_id = ?, phone = ? WHERE id = ?`
    ).run(name, vehicleNumber, vehicleType, studentId, phone, req.authUser.sub);
    const updated = db.prepare(
      "SELECT id, name, email, role, vehicle_number, vehicle_type, student_id, phone FROM users WHERE id = ?"
    ).get(req.authUser.sub);
    res.json({ user: toUserProfile(updated) });
  });
  app.post("/api/auth/change-password", requireAuth, (req, res) => {
    const currentPassword = typeof req.body?.currentPassword === "string" ? req.body.currentPassword : "";
    const newPassword = typeof req.body?.newPassword === "string" ? req.body.newPassword : "";
    if (newPassword.length < 8) {
      res.status(400).json({ error: "New password must be at least 8 characters long." });
      return;
    }
    const row = db.prepare("SELECT id, password_hash FROM users WHERE id = ?").get(req.authUser.sub);
    if (!row) {
      res.status(404).json({ error: "Account not found." });
      return;
    }
    if (row.password_hash && !verifyPassword(currentPassword, row.password_hash)) {
      res.status(401).json({ error: "Current password is incorrect." });
      return;
    }
    db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(
      hashPassword(newPassword),
      row.id
    );
    res.json({ updated: true });
  });
  app.post("/api/auth/register", (req, res) => {
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    const vehicleNumber = typeof req.body?.vehicleNumber === "string" ? req.body.vehicleNumber.trim().toUpperCase() : "";
    const vehicleType = typeof req.body?.vehicleType === "string" && req.body.vehicleType.trim() ? req.body.vehicleType.trim() : "Sedan";
    const studentId = typeof req.body?.studentId === "string" ? req.body.studentId.trim().slice(0, 40) : "";
    const phone = typeof req.body?.phone === "string" ? req.body.phone.trim().slice(0, 30) : "";
    if (name.length < 2 || name.length > 80) {
      res.status(400).json({ error: "Please enter your full name (2-80 characters)." });
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      res.status(400).json({ error: "Please enter a valid campus or personal email address." });
      return;
    }
    if (password.length < 6) {
      res.status(400).json({ error: "Password must be at least 6 characters long." });
      return;
    }
    if (vehicleNumber && !/^[A-Z0-9- ]{4,20}$/.test(vehicleNumber)) {
      res.status(400).json({
        error: "Vehicle plate must be 4-20 alphanumeric characters or hyphens."
      });
      return;
    }
    const existing = db.prepare("SELECT id FROM users WHERE email = ?").get(email);
    if (existing) {
      res.status(409).json({ error: "An account with this email already exists." });
      return;
    }
    const id = `usr-${crypto3.randomUUID().slice(0, 8)}`;
    const passwordHash = hashPassword(password);
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    db.prepare(
      `INSERT INTO users (id, name, email, password_hash, role, vehicle_number, vehicle_type, student_id, phone, is_sample, created_at)
       VALUES (?, ?, ?, ?, 'driver', ?, ?, ?, ?, 0, ?)`
    ).run(id, name, email, passwordHash, vehicleNumber, vehicleType, studentId, phone, nowIso);
    const user = {
      id,
      name,
      email,
      role: "driver",
      vehicleNumber,
      vehicleType,
      studentId,
      phone
    };
    const token = signSessionToken(user);
    res.status(201).json({ token, user });
  });
  app.post("/api/auth/login", (req, res) => {
    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!email || !password) {
      res.status(400).json({ error: "Email and password are required." });
      return;
    }
    const row = db.prepare(
      "SELECT id, name, email, password_hash, role, vehicle_number, vehicle_type, student_id, phone FROM users WHERE email = ?"
    ).get(email);
    if (!row || !verifyPassword(password, row.password_hash ?? null)) {
      res.status(401).json({ error: "Invalid email or password." });
      return;
    }
    const user = toUserProfile(row);
    const token = signSessionToken(user);
    res.json({ token, user });
  });
  app.post("/api/auth/demo-driver", (_req, res) => {
    const row = db.prepare(
      `SELECT id, name, email, role, vehicle_number, vehicle_type, student_id, phone
         FROM users WHERE id = 'usr-demo-driver' AND role = 'driver'`
    ).get();
    if (!row) {
      res.status(404).json({ error: "Demo driver profile is unavailable." });
      return;
    }
    const user = toUserProfile(row);
    const token = signSessionToken(user);
    res.json({ token, user });
  });
  app.get("/api/auth/attendant/status", (_req, res) => {
    const hasPasscodeEnv = Boolean(process.env.ATTENDANT_PASSCODE?.trim());
    const row = db.prepare(`SELECT COUNT(*) AS count FROM users WHERE role = 'attendant' AND password_hash IS NOT NULL`).get();
    res.json({
      hasPasscodeEnv,
      hasClaimedAttendant: row.count > 0
    });
  });
  app.post("/api/auth/attendant/claim", (req, res) => {
    const envPasscode = process.env.ATTENDANT_PASSCODE?.trim();
    if (envPasscode) {
      res.status(403).json({
        error: "Attendant access is governed by the configured ATTENDANT_PASSCODE secret."
      });
      return;
    }
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (name.length < 2 || name.length > 80) {
      res.status(400).json({ error: "Please provide an attendant name (2-80 characters)." });
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      res.status(400).json({ error: "Please provide a valid attendant email." });
      return;
    }
    if (password.length < 8) {
      res.status(400).json({ error: "Attendant password must be at least 8 characters." });
      return;
    }
    try {
      const claimedUser = db.transaction(() => {
        const existingAttendant = db.prepare(`SELECT id FROM users WHERE role = 'attendant' AND password_hash IS NOT NULL LIMIT 1`).get();
        if (existingAttendant) {
          throw new Error("ALREADY_CLAIMED");
        }
        const emailTaken = db.prepare("SELECT id FROM users WHERE email = ?").get(email);
        if (emailTaken) {
          throw new Error("EMAIL_TAKEN");
        }
        const id = `att-${crypto3.randomUUID().slice(0, 8)}`;
        const nowIso = (/* @__PURE__ */ new Date()).toISOString();
        db.prepare(
          `INSERT INTO users (id, name, email, password_hash, role, vehicle_number, vehicle_type, is_sample, created_at)
           VALUES (?, ?, ?, ?, 'attendant', '', 'Sedan', 0, ?)`
        ).run(id, name, email, hashPassword(password), nowIso);
        return {
          id,
          name,
          email,
          role: "attendant",
          vehicleNumber: "",
          vehicleType: "Sedan",
          studentId: "",
          phone: ""
        };
      })();
      logActivity(
        "attendant_claim",
        "user",
        claimedUser.id,
        claimedUser.name,
        "attendant",
        `Initialized primary attendant operator credentials (${claimedUser.email})`
      );
      const token = signSessionToken(claimedUser);
      res.status(201).json({ token, user: claimedUser });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "ALREADY_CLAIMED") {
        res.status(409).json({
          error: "An attendant account has already been claimed. Please sign in with your attendant credentials."
        });
        return;
      }
      if (msg === "EMAIL_TAKEN") {
        res.status(409).json({ error: "That email is already registered to another user." });
        return;
      }
      res.status(500).json({ error: "Failed to initialize attendant account." });
    }
  });
  app.post("/api/auth/attendant/login", (req, res) => {
    const envPasscode = process.env.ATTENDANT_PASSCODE?.trim();
    const passcode = typeof req.body?.passcode === "string" ? req.body.passcode : "";
    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (envPasscode) {
      if (!passcode || !timingSafeEqualStrings(passcode, envPasscode)) {
        res.status(401).json({ error: "Invalid attendant passcode." });
        return;
      }
      let attendantRow = db.prepare(
        `SELECT id, name, email, role, vehicle_number, vehicle_type, student_id, phone FROM users WHERE id = 'att-env-operator'`
      ).get();
      if (!attendantRow) {
        const nowIso = (/* @__PURE__ */ new Date()).toISOString();
        db.prepare(
          `INSERT INTO users (id, name, email, password_hash, role, vehicle_number, vehicle_type, is_sample, created_at)
           VALUES ('att-env-operator', 'Gate Attendant Desk', 'attendant@campus.edu', NULL, 'attendant', '', 'Sedan', 0, ?)`
        ).run(nowIso);
        attendantRow = {
          id: "att-env-operator",
          name: "Gate Attendant Desk",
          email: "attendant@campus.edu",
          role: "attendant",
          vehicle_number: "",
          vehicle_type: "Sedan"
        };
      }
      const user2 = toUserProfile(attendantRow);
      const token2 = signSessionToken(user2);
      res.json({ token: token2, user: user2 });
      return;
    }
    if (!email || !password) {
      res.status(400).json({ error: "Attendant email and password are required." });
      return;
    }
    const row = db.prepare(
      `SELECT id, name, email, password_hash, role, vehicle_number, vehicle_type, student_id, phone
         FROM users WHERE email = ? AND role = 'attendant'`
    ).get(email);
    if (!row || !verifyPassword(password, row.password_hash ?? null)) {
      res.status(401).json({ error: "Invalid attendant credentials." });
      return;
    }
    const user = toUserProfile(row);
    const token = signSessionToken(user);
    res.json({ token, user });
  });
  app.get("/api/auth/admin/status", (_req, res) => {
    const hasPasscodeEnv = Boolean(process.env.ADMIN_PASSCODE?.trim());
    const row = db.prepare(`SELECT COUNT(*) AS count FROM users WHERE role = 'admin' AND password_hash IS NOT NULL`).get();
    res.json({
      hasPasscodeEnv,
      hasClaimedAdmin: row.count > 0
    });
  });
  app.post("/api/auth/admin/claim", (req, res) => {
    const envPasscode = process.env.ADMIN_PASSCODE?.trim();
    if (envPasscode) {
      res.status(403).json({
        error: "Admin access is governed by the configured ADMIN_PASSCODE secret."
      });
      return;
    }
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (name.length < 2 || name.length > 80) {
      res.status(400).json({ error: "Please provide an administrator name (2-80 characters)." });
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      res.status(400).json({ error: "Please provide a valid administrator email." });
      return;
    }
    if (password.length < 8) {
      res.status(400).json({ error: "Administrator password must be at least 8 characters." });
      return;
    }
    try {
      const claimedUser = db.transaction(() => {
        const existingAdmin = db.prepare(`SELECT id FROM users WHERE role = 'admin' AND password_hash IS NOT NULL LIMIT 1`).get();
        if (existingAdmin) {
          throw new Error("ALREADY_CLAIMED");
        }
        const emailTaken = db.prepare("SELECT id FROM users WHERE email = ?").get(email);
        if (emailTaken) {
          throw new Error("EMAIL_TAKEN");
        }
        const id = `adm-${crypto3.randomUUID().slice(0, 8)}`;
        const nowIso = (/* @__PURE__ */ new Date()).toISOString();
        db.prepare(
          `INSERT INTO users (id, name, email, password_hash, role, vehicle_number, vehicle_type, is_sample, created_at)
           VALUES (?, ?, ?, ?, 'admin', '', 'Sedan', 0, ?)`
        ).run(id, name, email, hashPassword(password), nowIso);
        return {
          id,
          name,
          email,
          role: "admin",
          vehicleNumber: "",
          vehicleType: "Sedan",
          studentId: "",
          phone: ""
        };
      })();
      logActivity(
        "admin_claim",
        "user",
        claimedUser.id,
        claimedUser.name,
        "admin",
        `Initialized primary campus administrator credentials (${claimedUser.email})`
      );
      const token = signSessionToken(claimedUser);
      res.status(201).json({ token, user: claimedUser });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "ALREADY_CLAIMED") {
        res.status(409).json({
          error: "An administrator account has already been claimed. Please sign in with admin credentials."
        });
        return;
      }
      if (msg === "EMAIL_TAKEN") {
        res.status(409).json({ error: "That email is already registered to another user." });
        return;
      }
      res.status(500).json({ error: "Failed to initialize administrator account." });
    }
  });
  app.post("/api/auth/admin/login", (req, res) => {
    const envPasscode = process.env.ADMIN_PASSCODE?.trim();
    const passcode = typeof req.body?.passcode === "string" ? req.body.passcode : "";
    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (envPasscode) {
      if (!passcode || !timingSafeEqualStrings(passcode, envPasscode)) {
        res.status(401).json({ error: "Invalid administrator passcode." });
        return;
      }
      let adminRow = db.prepare(
        `SELECT id, name, email, role, vehicle_number, vehicle_type, student_id, phone FROM users WHERE id = 'adm-env-operator'`
      ).get();
      if (!adminRow) {
        const nowIso = (/* @__PURE__ */ new Date()).toISOString();
        db.prepare(
          `INSERT INTO users (id, name, email, password_hash, role, vehicle_number, vehicle_type, is_sample, created_at)
           VALUES ('adm-env-operator', 'Campus Parking Admin', 'admin@campus.edu', NULL, 'admin', '', 'Sedan', 0, ?)`
        ).run(nowIso);
        adminRow = {
          id: "adm-env-operator",
          name: "Campus Parking Admin",
          email: "admin@campus.edu",
          role: "admin",
          vehicle_number: "",
          vehicle_type: "Sedan"
        };
      }
      const user2 = toUserProfile(adminRow);
      const token2 = signSessionToken(user2);
      res.json({ token: token2, user: user2 });
      return;
    }
    if (!email || !password) {
      res.status(400).json({ error: "Administrator email and password are required." });
      return;
    }
    const row = db.prepare(
      `SELECT id, name, email, password_hash, role, vehicle_number, vehicle_type, student_id, phone
         FROM users WHERE email = ? AND role = 'admin'`
    ).get(email);
    if (!row || !verifyPassword(password, row.password_hash ?? null)) {
      res.status(401).json({ error: "Invalid administrator credentials." });
      return;
    }
    const user = toUserProfile(row);
    const token = signSessionToken(user);
    res.json({ token, user });
  });
  app.get("/api/overview", optionalAuth, (req, res) => {
    const isPrivileged = req.authUser?.role === "attendant" || req.authUser?.role === "admin";
    const overview = getParkingOverview(isPrivileged);
    res.json(overview);
  });
  app.get("/api/zones", (_req, res) => {
    res.json({ zones: getAllZones() });
  });
  app.post("/api/zones", requireAuth, requireRole("admin"), (req, res) => {
    const label = typeof req.body?.label === "string" ? req.body.label.trim() : "";
    const description = typeof req.body?.description === "string" ? req.body.description.trim() : "";
    const distanceLabel = typeof req.body?.distanceLabel === "string" ? req.body.distanceLabel.trim() : "";
    const rawId = typeof req.body?.id === "string" ? req.body.id.trim().toLowerCase() : "";
    const id = rawId || label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32);
    if (!id || !label) {
      res.status(400).json({ error: "Zone name and valid identifier are required." });
      return;
    }
    const existing = db.prepare("SELECT id FROM zones WHERE id = ?").get(id);
    if (existing) {
      res.status(409).json({ error: `Zone "${id}" already exists.` });
      return;
    }
    const zone = createZone(id, label, description, distanceLabel);
    logActivity(
      "zone_create",
      "zone",
      id,
      req.authUser.name,
      req.authUser.role,
      `Created parking zone ${label}`
    );
    broadcastParkingEvent("zone_created", id);
    res.status(201).json({ zone });
  });
  app.patch("/api/zones/:id", requireAuth, requireRole("admin"), (req, res) => {
    const zoneId = req.params.id;
    const existing = db.prepare("SELECT id, label, description, distance_label FROM zones WHERE id = ?").get(zoneId);
    if (!existing) {
      res.status(404).json({ error: "Parking zone not found." });
      return;
    }
    const label = typeof req.body?.label === "string" && req.body.label.trim() ? req.body.label.trim() : existing.label;
    const description = typeof req.body?.description === "string" ? req.body.description.trim() : existing.description;
    const distanceLabel = typeof req.body?.distanceLabel === "string" ? req.body.distanceLabel.trim() : existing.distance_label;
    const updated = updateZone(zoneId, label, description, distanceLabel);
    logActivity(
      "zone_update",
      "zone",
      zoneId,
      req.authUser.name,
      req.authUser.role,
      `Updated parking zone ${label}`
    );
    broadcastParkingEvent("zone_updated", zoneId);
    res.json({ zone: updated });
  });
  app.get("/api/analytics", (req, res) => {
    const opts = parseAnalyticsQuery(req.query);
    res.json({ analytics: getAnalyticsData(opts) });
  });
  app.get("/api/analytics/export", (req, res) => {
    const opts = parseAnalyticsQuery(req.query);
    const analytics = getAnalyticsData(opts);
    const csv = buildAnalyticsCsvReport(analytics);
    const safeStart = analytics.filters.startDate.replace(/[^0-9-]/g, "");
    const safeEnd = analytics.filters.endDate.replace(/[^0-9-]/g, "");
    const safeZone = analytics.filters.zoneId.replace(/[^a-zA-Z0-9-]/g, "");
    const filename = `campuspark-analytics-${safeStart}-to-${safeEnd}-${safeZone}.csv`;
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.send(csv);
  });
  app.get("/api/notifications", optionalAuth, (req, res) => {
    const notifications = getNotificationsForUser(
      req.authUser?.sub ?? null,
      req.authUser?.role ?? null
    );
    res.json({
      notifications,
      unreadCount: notifications.filter((n) => n.unread).length
    });
  });
  app.post("/api/notifications/read", requireAuth, (req, res) => {
    const readAt = markNotificationsRead(req.authUser.sub);
    res.json({ readAt });
  });
  app.get("/api/slots/availability", (req, res) => {
    const startAt = typeof req.query.startAt === "string" ? req.query.startAt : "";
    const endAt = typeof req.query.endAt === "string" ? req.query.endAt : "";
    const zoneId = typeof req.query.zoneId === "string" && req.query.zoneId.trim() ? req.query.zoneId.trim() : void 0;
    const vehicleType = typeof req.query.vehicleType === "string" && req.query.vehicleType.trim() ? req.query.vehicleType.trim() : void 0;
    const startMs = Date.parse(startAt);
    const endMs = Date.parse(endAt);
    if (Number.isNaN(startMs) || Number.isNaN(endMs) || startMs >= endMs) {
      res.status(400).json({ error: "Valid startAt and endAt ISO timestamps (startAt < endAt) are required." });
      return;
    }
    const slots = getWindowAvailability(
      new Date(startMs).toISOString(),
      new Date(endMs).toISOString(),
      zoneId,
      vehicleType
    );
    res.json({ slots });
  });
  app.post("/api/slots", requireAuth, requireRole("admin"), (req, res) => {
    const zoneId = typeof req.body?.zoneId === "string" ? req.body.zoneId.trim() : "";
    const label = typeof req.body?.label === "string" ? req.body.label.trim().toUpperCase() : "";
    const type = req.body?.type;
    if (!zoneId || !label || label.length > 16) {
      res.status(400).json({ error: "Zone and slot label (1-16 characters) are required." });
      return;
    }
    if (!VALID_SLOT_TYPES.includes(type)) {
      res.status(400).json({ error: "Invalid slot type." });
      return;
    }
    const zone = db.prepare("SELECT id, label FROM zones WHERE id = ?").get(zoneId);
    if (!zone) {
      res.status(404).json({ error: "Selected parking zone does not exist." });
      return;
    }
    const existing = db.prepare("SELECT id FROM slots WHERE id = ? OR label = ?").get(label, label);
    if (existing) {
      res.status(409).json({ error: `Slot "${label}" already exists.` });
      return;
    }
    db.prepare(
      `INSERT INTO slots (id, zone_id, label, type, is_active, manual_status) VALUES (?, ?, ?, ?, 1, 'auto')`
    ).run(label, zoneId, label, type);
    syncZoneTotalSlots(zoneId);
    logActivity(
      "slot_create",
      "slot",
      label,
      req.authUser.name,
      req.authUser.role,
      `Added new ${type} slot ${label} in ${zone.label}`
    );
    broadcastParkingEvent("slot_created", label);
    res.status(201).json({
      slot: { id: label, zoneId, label, type, isActive: true, manualStatus: "auto" }
    });
  });
  app.patch("/api/slots/:id", requireAuth, requireRole("admin"), (req, res) => {
    const slotId = req.params.id;
    const existing = db.prepare("SELECT id, zone_id, label, type, is_active, manual_status FROM slots WHERE id = ?").get(slotId);
    if (!existing) {
      res.status(404).json({ error: "Parking slot not found." });
      return;
    }
    const nextType = req.body?.type ?? existing.type;
    const nextManualStatus = req.body?.manualStatus ?? existing.manual_status;
    const nextZoneId = typeof req.body?.zoneId === "string" && req.body.zoneId.trim() ? req.body.zoneId.trim() : existing.zone_id;
    const nextIsActive = typeof req.body?.isActive === "boolean" ? req.body.isActive ? 1 : 0 : existing.is_active;
    if (!VALID_SLOT_TYPES.includes(nextType)) {
      res.status(400).json({ error: "Invalid slot type." });
      return;
    }
    if (!VALID_MANUAL_STATUSES.includes(nextManualStatus)) {
      res.status(400).json({ error: "Invalid manual slot status." });
      return;
    }
    expireStaleReservations();
    if (nextManualStatus !== "auto" || nextIsActive === 0) {
      const activeVisit = db.prepare(`SELECT id FROM reservations WHERE slot_id = ? AND status = 'checked_in' LIMIT 1`).get(slotId);
      if (activeVisit) {
        res.status(409).json({
          error: `Slot ${existing.label} currently has a checked-in vehicle (${activeVisit.id}). Check out the vehicle before deactivating or changing slot status.`
        });
        return;
      }
      if (nextManualStatus === "maintenance" || nextIsActive === 0) {
        const upcomingRes = db.prepare(
          `SELECT id FROM reservations WHERE slot_id = ? AND status = 'reserved' AND end_at > ? LIMIT 1`
        ).get(slotId, (/* @__PURE__ */ new Date()).toISOString());
        if (upcomingRes) {
          res.status(409).json({
            error: `Slot ${existing.label} has an active or upcoming reservation (${upcomingRes.id}). Cancel or reassign it before deactivating or marking maintenance.`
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
      "slot_update",
      "slot",
      slotId,
      req.authUser.name,
      req.authUser.role,
      `Updated slot ${existing.label}: active=${Boolean(nextIsActive)}, type=${nextType}, status=${nextManualStatus}`
    );
    broadcastParkingEvent(nextIsActive === 0 ? "slot_deactivated" : "slot_updated", slotId);
    res.json({
      slot: {
        id: slotId,
        zoneId: nextZoneId,
        label: existing.label,
        type: nextType,
        isActive: Boolean(nextIsActive),
        manualStatus: nextManualStatus
      }
    });
  });
  app.delete("/api/slots/:id", requireAuth, requireRole("admin"), (req, res) => {
    const slotId = req.params.id;
    const existing = db.prepare("SELECT id, zone_id, label FROM slots WHERE id = ?").get(slotId);
    if (!existing) {
      res.status(404).json({ error: "Parking slot not found." });
      return;
    }
    expireStaleReservations();
    const active = db.prepare(
      `SELECT id FROM reservations WHERE slot_id = ? AND status IN ('reserved', 'checked_in') LIMIT 1`
    ).get(slotId);
    if (active) {
      res.status(409).json({
        error: `Cannot delete slot ${existing.label} while reservation ${active.id} is active.`
      });
      return;
    }
    db.prepare("DELETE FROM slots WHERE id = ?").run(slotId);
    syncZoneTotalSlots(existing.zone_id);
    logActivity(
      "slot_delete",
      "slot",
      slotId,
      req.authUser.name,
      req.authUser.role,
      `Removed parking slot ${existing.label}`
    );
    broadcastParkingEvent("slot_deleted", slotId);
    res.json({ deleted: true, id: slotId });
  });
  app.get("/api/reservations/mine", requireAuth, (req, res) => {
    expireStaleReservations();
    const rows = db.prepare(`${RESERVATION_SELECT_SQL} WHERE r.user_id = ? ORDER BY r.start_at DESC`).all(req.authUser.sub);
    res.json({ reservations: mapReservationRows(rows) });
  });
  app.get(
    "/api/reservations/search",
    requireAuth,
    requireRole("attendant", "admin"),
    (req, res) => {
      expireStaleReservations();
      const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
      const status = typeof req.query.status === "string" ? req.query.status.trim() : "";
      const whereClauses = [];
      const params = [];
      if (q) {
        const pattern = `%${q}%`;
        whereClauses.push(
          `(r.id LIKE ? OR r.vehicle_number LIKE ? OR r.driver_name LIKE ? OR s.label LIKE ?)`
        );
        params.push(pattern, pattern, pattern, pattern);
      }
      if (status && status !== "all") {
        whereClauses.push("r.status = ?");
        params.push(status);
      }
      const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(" AND ")}` : "";
      const rows = db.prepare(`${RESERVATION_SELECT_SQL} ${whereSql} ORDER BY r.start_at DESC LIMIT 100`).all(...params);
      res.json({ reservations: mapReservationRows(rows) });
    }
  );
  app.post("/api/reservations", requireAuth, (req, res) => {
    const slotId = typeof req.body?.slotId === "string" ? req.body.slotId.trim() : "";
    const driverName = typeof req.body?.driverName === "string" ? req.body.driverName.trim() : "";
    const vehicleNumber = typeof req.body?.vehicleNumber === "string" ? req.body.vehicleNumber.trim().toUpperCase() : "";
    const vehicleType = typeof req.body?.vehicleType === "string" && req.body.vehicleType.trim() ? req.body.vehicleType.trim() : "Sedan";
    const startAtRaw = typeof req.body?.startAt === "string" ? req.body.startAt : "";
    const endAtRaw = typeof req.body?.endAt === "string" ? req.body.endAt : "";
    const notes = typeof req.body?.notes === "string" ? req.body.notes.trim().slice(0, 200) : "";
    if (!slotId || !driverName || !vehicleNumber) {
      res.status(400).json({ error: "Slot, driver name, and vehicle registration number are required." });
      return;
    }
    if (!/^[A-Z0-9- ]{4,20}$/.test(vehicleNumber)) {
      res.status(400).json({
        error: "Please enter a valid vehicle plate number (4-20 alphanumeric characters or hyphens)."
      });
      return;
    }
    const startMs = Date.parse(startAtRaw);
    const endMs = Date.parse(endAtRaw);
    const nowMs = Date.now();
    if (Number.isNaN(startMs) || Number.isNaN(endMs)) {
      res.status(400).json({ error: "Invalid reservation start or end time." });
      return;
    }
    if (startMs >= endMs) {
      res.status(400).json({ error: "End time must be after start time." });
      return;
    }
    if (endMs <= nowMs) {
      res.status(400).json({ error: "Reservation end time must be in the future." });
      return;
    }
    const durationMinutes = (endMs - startMs) / 6e4;
    if (durationMinutes < 15 || durationMinutes > 24 * 60) {
      res.status(400).json({ error: "Reservation duration must be between 15 minutes and 24 hours." });
      return;
    }
    const startAt = new Date(startMs).toISOString();
    const endAt = new Date(endMs).toISOString();
    try {
      const createdId = db.transaction(() => {
        expireStaleReservations();
        const slot = db.prepare(
          `SELECT s.id, s.label, s.type, s.is_active, s.zone_id, z.label AS zone_label, s.manual_status
             FROM slots s JOIN zones z ON z.id = s.zone_id
             WHERE s.id = ?`
        ).get(slotId);
        if (!slot) {
          throw new Error("SLOT_NOT_FOUND");
        }
        if (slot.is_active === 0) {
          throw new Error("SLOT_INACTIVE");
        }
        if (slot.manual_status === "maintenance") {
          throw new Error("SLOT_MAINTENANCE");
        }
        if (slot.manual_status === "occupied_manual") {
          throw new Error("SLOT_OCCUPIED_MANUAL");
        }
        const compat = isVehicleCompatibleWithSlot(slot.type, vehicleType);
        if (!compat.compatible) {
          throw new Error(`INCOMPATIBLE_VEHICLE:${compat.reason}`);
        }
        const overlap = db.prepare(
          `SELECT id, start_at, end_at FROM reservations
             WHERE slot_id = ?
               AND status IN ('reserved', 'checked_in')
               AND start_at < ?
               AND end_at > ?
             LIMIT 1`
        ).get(slotId, endAt, startAt);
        if (overlap) {
          const err = new Error("SLOT_OVERLAP");
          err.overlapId = overlap.id;
          throw err;
        }
        const resId = generateUniqueReservationId();
        const qrToken = makeQrToken(resId);
        const nowIso = (/* @__PURE__ */ new Date()).toISOString();
        db.prepare(
          `INSERT INTO reservations (id, slot_id, user_id, driver_name, vehicle_number, vehicle_type, start_at, end_at, status, notes, qr_token, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'reserved', ?, ?, ?)`
        ).run(
          resId,
          slotId,
          req.authUser.sub,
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
        ).run(vehicleNumber, vehicleType, req.authUser.sub);
        createNotification(
          req.authUser.sub,
          `Reservation Confirmed \xB7 Slot ${slot.label}`,
          `Booked ${slot.label} (${slot.zone_label}) for ${vehicleNumber}. Present code ${resId} at gate arrival.`,
          resId
        );
        logActivity(
          "reserve",
          "reservation",
          resId,
          driverName,
          req.authUser.role,
          `Reserved slot ${slot.label} (${slot.zone_label}) for ${vehicleNumber}`
        );
        return resId;
      })();
      const reservation = getReservationById(createdId);
      broadcastParkingEvent("reservation_created", createdId);
      res.status(201).json({ reservation });
    } catch (err) {
      const code = err instanceof Error ? err.message : "";
      if (code === "SLOT_NOT_FOUND") {
        res.status(404).json({ error: "Selected parking slot does not exist." });
        return;
      }
      if (code === "SLOT_INACTIVE") {
        res.status(409).json({ error: "This parking slot has been deactivated by administration." });
        return;
      }
      if (code === "SLOT_MAINTENANCE") {
        res.status(409).json({ error: "This slot is currently closed for maintenance." });
        return;
      }
      if (code === "SLOT_OCCUPIED_MANUAL") {
        res.status(409).json({ error: "This slot is currently marked occupied at the gate." });
        return;
      }
      if (code.startsWith("INCOMPATIBLE_VEHICLE:")) {
        res.status(400).json({ error: code.slice("INCOMPATIBLE_VEHICLE:".length) });
        return;
      }
      if (code === "SLOT_OVERLAP") {
        res.status(409).json({
          error: "Double-booking prevented: this slot already has an overlapping reservation in that time window."
        });
        return;
      }
      res.status(500).json({ error: "Could not complete reservation. Please try again." });
    }
  });
  app.post("/api/reservations/:id/cancel", requireAuth, (req, res) => {
    const resId = req.params.id;
    expireStaleReservations();
    const existing = getReservationById(resId);
    if (!existing) {
      res.status(404).json({ error: "Reservation not found." });
      return;
    }
    const isAdmin = req.authUser.role === "admin";
    if (!isAdmin && existing.userId !== req.authUser.sub) {
      res.status(403).json({ error: "Only the reservation owner or an admin can cancel this booking." });
      return;
    }
    if (existing.status !== "reserved") {
      res.status(409).json({
        error: `Only upcoming reserved bookings can be cancelled (current status: ${existing.status}).`
      });
      return;
    }
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    db.prepare(`UPDATE reservations SET status = 'cancelled', cancelled_at = ? WHERE id = ?`).run(
      nowIso,
      resId
    );
    createNotification(
      existing.userId,
      `Reservation Cancelled \xB7 ${resId}`,
      `Reservation ${resId} for slot ${existing.slotLabel} was cancelled and the bay was released.`,
      resId
    );
    logActivity(
      "cancel",
      "reservation",
      resId,
      req.authUser.name,
      req.authUser.role,
      `Cancelled reservation ${resId} and released slot ${existing.slotLabel}`
    );
    broadcastParkingEvent("reservation_cancelled", resId);
    res.json({ reservation: getReservationById(resId) });
  });
  app.post("/api/reservations/:id/release", requireAuth, (req, res) => {
    const resId = req.params.id;
    expireStaleReservations();
    const existing = getReservationById(resId);
    if (!existing) {
      res.status(404).json({ error: "Reservation not found." });
      return;
    }
    const isPrivileged = req.authUser.role === "attendant" || req.authUser.role === "admin";
    if (!isPrivileged && existing.userId !== req.authUser.sub) {
      res.status(403).json({ error: "You can only release your own reservations." });
      return;
    }
    if (existing.status !== "reserved" && existing.status !== "checked_in") {
      res.status(409).json({
        error: `Reservation ${resId} is already ${existing.status} and cannot be released.`
      });
      return;
    }
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    db.transaction(() => {
      if (existing.status === "checked_in") {
        const clampedEnd = Date.parse(existing.endAt) > Date.now() ? nowIso : existing.endAt;
        db.prepare(`UPDATE reservations SET status = 'completed', end_at = ? WHERE id = ?`).run(
          clampedEnd,
          resId
        );
        db.prepare(
          `UPDATE visits SET exited_at = COALESCE(exited_at, ?), checked_out_by = COALESCE(checked_out_by, ?) WHERE reservation_id = ?`
        ).run(nowIso, req.authUser.name, resId);
      } else {
        db.prepare(`UPDATE reservations SET status = 'cancelled', cancelled_at = ? WHERE id = ?`).run(
          nowIso,
          resId
        );
      }
      createNotification(
        existing.userId,
        `Slot Released \xB7 ${existing.slotLabel}`,
        `Slot ${existing.slotLabel} (${resId}) has been released.`,
        resId
      );
      logActivity(
        "release",
        "reservation",
        resId,
        req.authUser.name,
        req.authUser.role,
        `Released slot ${existing.slotLabel} (${existing.vehicleNumber}) \u2014 slot is now available`
      );
    })();
    broadcastParkingEvent("reservation_released", resId);
    res.json({ reservation: getReservationById(resId) });
  });
  app.post(
    "/api/reservations/verify-qr",
    requireAuth,
    requireRole("attendant", "admin"),
    (req, res) => {
      const qrPayloadRaw = typeof req.body?.qrPayload === "string" ? req.body.qrPayload.trim() : "";
      const manualIdRaw = typeof req.body?.reservationId === "string" ? req.body.reservationId.trim().toUpperCase() : "";
      if (!qrPayloadRaw && !manualIdRaw) {
        res.status(400).json({ error: "Provide either a scanned QR code payload or a reservation ID." });
        return;
      }
      expireStaleReservations();
      let reservation = null;
      let method = "manual_id";
      if (qrPayloadRaw) {
        method = "qr_token";
        let tokenCandidate = qrPayloadRaw;
        if (qrPayloadRaw.startsWith("{")) {
          try {
            const parsed = JSON.parse(qrPayloadRaw);
            tokenCandidate = (parsed.qrToken || parsed.token || "").trim();
          } catch {
            res.status(400).json({ error: "Malformed QR payload." });
            return;
          }
        }
        const parts = tokenCandidate.split(".");
        if (parts.length !== 3 || parts[0] !== "CPQR" || !parts[1] || !parts[2]) {
          res.status(400).json({ error: "Unrecognized QR format. Expected a CampusPark reservation pass." });
          return;
        }
        const candidateRes = getReservationById(parts[1]);
        if (!candidateRes || !timingSafeEqualStrings(tokenCandidate, candidateRes.qrToken)) {
          res.status(404).json({ error: "Invalid or forged QR reservation pass. Verification failed." });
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
      const canCheckIn = reservation.status === "reserved";
      const canCheckOut = reservation.status === "checked_in";
      let statusMessage = "";
      switch (reservation.status) {
        case "reserved":
          statusMessage = "Verified valid reservation pass. Confirm vehicle plate and click Check In to record gate entry.";
          break;
        case "checked_in":
          statusMessage = "Vehicle is already checked in. Duplicate check-in is blocked; use Check Out when departing.";
          break;
        case "completed":
          statusMessage = "This parking visit has already been completed and checked out.";
          break;
        case "cancelled":
          statusMessage = "This reservation was cancelled and cannot be used for check-in.";
          break;
        case "expired":
          statusMessage = "This reservation has expired and cannot be checked in.";
          break;
      }
      res.json({
        verified: true,
        method,
        reservation,
        canCheckIn,
        canCheckOut,
        statusMessage
      });
    }
  );
  app.post(
    "/api/reservations/:id/check-in",
    requireAuth,
    requireRole("attendant", "admin"),
    (req, res) => {
      const resId = req.params.id;
      const suppliedQrToken = typeof req.body?.qrToken === "string" ? req.body.qrToken.trim() : "";
      try {
        db.transaction(() => {
          expireStaleReservations();
          const existing = getReservationById(resId);
          if (!existing) {
            throw new Error("NOT_FOUND");
          }
          if (suppliedQrToken && !timingSafeEqualStrings(suppliedQrToken, existing.qrToken)) {
            throw new Error("INVALID_QR_TOKEN");
          }
          if (existing.status === "checked_in") {
            throw new Error("ALREADY_CHECKED_IN");
          }
          if (existing.status !== "reserved") {
            throw new Error(`INVALID_STATUS:${existing.status}`);
          }
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const updateResult = db.prepare(`UPDATE reservations SET status = 'checked_in' WHERE id = ? AND status = 'reserved'`).run(resId);
          if (updateResult.changes !== 1) {
            throw new Error("CONCURRENT_MODIFICATION");
          }
          db.prepare(
            `INSERT INTO visits (reservation_id, entered_at, exited_at, checked_in_by, checked_out_by)
             VALUES (?, ?, NULL, ?, NULL)
             ON CONFLICT(reservation_id) DO UPDATE SET entered_at = excluded.entered_at, exited_at = NULL, checked_in_by = excluded.checked_in_by`
          ).run(resId, nowIso, req.authUser.name);
          createNotification(
            existing.userId,
            `Vehicle Checked In \xB7 Slot ${existing.slotLabel}`,
            `${existing.vehicleNumber} entered at gate (${resId}). Checked in by ${req.authUser.name}.`,
            resId
          );
          logActivity(
            "check_in",
            "reservation",
            resId,
            req.authUser.name,
            req.authUser.role,
            `Checked in ${existing.vehicleNumber} at slot ${existing.slotLabel}`
          );
        })();
        broadcastParkingEvent("vehicle_entered", resId);
        res.json({ reservation: getReservationById(resId) });
      } catch (err) {
        const code = err instanceof Error ? err.message : "";
        if (code === "NOT_FOUND") {
          res.status(404).json({ error: "Reservation not found." });
          return;
        }
        if (code === "INVALID_QR_TOKEN") {
          res.status(403).json({ error: "QR verification token mismatch. Check-in rejected." });
          return;
        }
        if (code === "ALREADY_CHECKED_IN") {
          res.status(409).json({
            error: `Duplicate check-in prevented: reservation ${resId} is already checked in.`
          });
          return;
        }
        if (code.startsWith("INVALID_STATUS:")) {
          const status = code.split(":")[1];
          res.status(409).json({
            error: `Cannot check in reservation ${resId} because its status is "${status}".`
          });
          return;
        }
        res.status(409).json({ error: "Check-in could not be completed because the reservation state changed." });
      }
    }
  );
  app.post(
    "/api/reservations/:id/check-out",
    requireAuth,
    requireRole("attendant", "admin"),
    (req, res) => {
      const resId = req.params.id;
      try {
        db.transaction(() => {
          expireStaleReservations();
          const existing = getReservationById(resId);
          if (!existing) {
            throw new Error("NOT_FOUND");
          }
          if (existing.status !== "checked_in") {
            throw new Error(`INVALID_STATUS:${existing.status}`);
          }
          const visitRow = db.prepare(`SELECT id, exited_at FROM visits WHERE reservation_id = ?`).get(resId);
          if (!visitRow || visitRow.exited_at) {
            throw new Error("NO_ACTIVE_VISIT");
          }
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const clampedEnd = Date.parse(existing.endAt) > Date.now() ? nowIso : existing.endAt;
          const updateResult = db.prepare(
            `UPDATE reservations SET status = 'completed', end_at = ? WHERE id = ? AND status = 'checked_in'`
          ).run(clampedEnd, resId);
          if (updateResult.changes !== 1) {
            throw new Error("CONCURRENT_MODIFICATION");
          }
          db.prepare(
            `UPDATE visits SET exited_at = ?, checked_out_by = ? WHERE reservation_id = ? AND exited_at IS NULL`
          ).run(nowIso, req.authUser.name, resId);
          createNotification(
            existing.userId,
            `Vehicle Checked Out \xB7 Slot ${existing.slotLabel}`,
            `${existing.vehicleNumber} departed (${resId}). Slot ${existing.slotLabel} is now released.`,
            resId
          );
          logActivity(
            "check_out",
            "reservation",
            resId,
            req.authUser.name,
            req.authUser.role,
            `Checked out ${existing.vehicleNumber} from slot ${existing.slotLabel} (slot available)`
          );
        })();
        broadcastParkingEvent("vehicle_exited", resId);
        res.json({ reservation: getReservationById(resId) });
      } catch (err) {
        const code = err instanceof Error ? err.message : "";
        if (code === "NOT_FOUND") {
          res.status(404).json({ error: "Reservation not found." });
          return;
        }
        if (code === "NO_ACTIVE_VISIT") {
          res.status(409).json({
            error: `Duplicate or invalid check-out prevented: no active gate visit found for ${resId}.`
          });
          return;
        }
        if (code.startsWith("INVALID_STATUS:")) {
          const status = code.split(":")[1];
          res.status(409).json({
            error: `Cannot check out reservation ${resId} because it is not currently checked in (status: ${status}).`
          });
          return;
        }
        res.status(409).json({ error: "Check-out could not be completed because the reservation state changed." });
      }
    }
  );
  app.get("/api/activity", requireAuth, requireRole("attendant", "admin"), (_req, res) => {
    expireStaleReservations();
    const rows = db.prepare(
      `SELECT id, action, entity_type, entity_id, actor_name, actor_role, summary, created_at
         FROM activity_logs ORDER BY id DESC LIMIT 40`
    ).all();
    res.json({
      activity: rows.map((r) => ({
        id: r.id,
        action: r.action,
        entityType: r.entity_type,
        entityId: r.entity_id,
        actorName: r.actor_name,
        actorRole: r.actor_role,
        summary: r.summary,
        createdAt: r.created_at
      }))
    });
  });
  app.get("/api/admin/users", requireAuth, requireRole("admin"), (_req, res) => {
    res.json({ users: listAllUsers() });
  });
  app.patch(
    "/api/admin/users/:id/role",
    requireAuth,
    requireRole("admin"),
    (req, res) => {
      const targetUserId = req.params.id;
      const nextRole = req.body?.role;
      if (!VALID_USER_ROLES.includes(nextRole)) {
        res.status(400).json({ error: "Invalid user role. Allowed: driver, attendant, admin." });
        return;
      }
      if (targetUserId === req.authUser.sub && nextRole !== "admin") {
        res.status(400).json({ error: "Administrators cannot demote their own active account." });
        return;
      }
      const target = db.prepare("SELECT id, name, email, role FROM users WHERE id = ?").get(targetUserId);
      if (!target) {
        res.status(404).json({ error: "User account not found." });
        return;
      }
      updateUserRole(targetUserId, nextRole);
      logActivity(
        "role_update",
        "user",
        targetUserId,
        req.authUser.name,
        req.authUser.role,
        `Updated role for ${target.name} (${target.email}) from ${target.role} to ${nextRole}`
      );
      res.json({ updated: true, id: targetUserId, role: nextRole });
    }
  );
  app.get("/api/admin/visits", requireAuth, requireRole("admin"), (_req, res) => {
    res.json({ visits: listAllVisits() });
  });
  app.post("/api/ai/recommend", async (req, res) => {
    const zoneId = typeof req.body?.zoneId === "string" ? req.body.zoneId.trim() : "zone-a";
    const vehicleType = typeof req.body?.vehicleType === "string" && req.body.vehicleType.trim() ? req.body.vehicleType.trim() : "Sedan";
    const startAtRaw = typeof req.body?.startAt === "string" ? req.body.startAt : "";
    const endAtRaw = typeof req.body?.endAt === "string" ? req.body.endAt : "";
    const startMs = Date.parse(startAtRaw);
    const endMs = Date.parse(endAtRaw);
    if (Number.isNaN(startMs) || Number.isNaN(endMs) || startMs >= endMs) {
      res.status(400).json({ error: "Please select a valid date and time range before requesting AI suggestions." });
      return;
    }
    try {
      const startAt = new Date(startMs).toISOString();
      const endAt = new Date(endMs).toISOString();
      const zones = getAllZones();
      const allWindowAvailability = getWindowAvailability(startAt, endAt, void 0, vehicleType);
      const recommendation = await generateParkingRecommendation({
        requestedZoneId: zoneId,
        vehicleType,
        startAt,
        endAt,
        zones,
        allWindowAvailability
      });
      res.json({ recommendation });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "AI recommendation service unavailable.";
      console.error("Gemini recommendation error:", msg);
      res.status(502).json({
        error: `AI slot assistant could not generate a recommendation: ${msg}`
      });
    }
  });
  app.post("/api/ai/chat", optionalAuth, async (req, res) => {
    const rawMessages = Array.isArray(req.body?.messages) ? req.body.messages : [];
    const sanitizedMessages = [];
    for (const item of rawMessages.slice(-12)) {
      if (!item || typeof item !== "object") continue;
      const role = item.role === "assistant" ? "assistant" : item.role === "user" ? "user" : null;
      const text = typeof item.text === "string" ? item.text.trim().slice(0, 1200) : "";
      if (role && text) {
        sanitizedMessages.push({ role, text });
      }
    }
    if (sanitizedMessages.length === 0 || sanitizedMessages[sanitizedMessages.length - 1].role !== "user") {
      res.status(400).json({ error: "Please enter a valid question for the Parking Assistant." });
      return;
    }
    const rawZone = typeof req.body?.preferences?.zoneId === "string" ? req.body.preferences.zoneId.trim() : void 0;
    const rawVehicleType = typeof req.body?.preferences?.vehicleType === "string" ? req.body.preferences.vehicleType.trim().slice(0, 30) : void 0;
    const rawTzOffset = req.body?.preferences?.tzOffsetMinutes;
    const tzOffsetMinutes = typeof rawTzOffset === "number" && Number.isFinite(rawTzOffset) && Math.abs(rawTzOffset) <= 840 ? Math.trunc(rawTzOffset) : 0;
    let authUser = null;
    if (req.authUser?.sub) {
      const userRow = db.prepare("SELECT id, name, role, vehicle_type, vehicle_number FROM users WHERE id = ?").get(req.authUser.sub);
      if (userRow) {
        authUser = {
          id: userRow.id,
          name: userRow.name,
          role: userRow.role,
          vehicleType: userRow.vehicle_type,
          vehicleNumber: userRow.vehicle_number
        };
      }
    }
    try {
      const result = await runParkingAssistantChat({
        messages: sanitizedMessages,
        authUser,
        preferences: {
          zoneId: rawZone && rawZone !== "all" ? rawZone : void 0,
          vehicleType: rawVehicleType || void 0,
          tzOffsetMinutes
        }
      });
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "AI assistant service unavailable.";
      console.error("Gemini assistant chat error:", msg);
      res.status(502).json({
        error: `Parking Assistant could not complete your request: ${msg}`
      });
    }
  });
  return app;
}
async function startServer() {
  const app = createApp();
  const isProd = process.env.NODE_ENV === "production" && fs.existsSync(path2.resolve(process.cwd(), "dist"));
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path2.resolve(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path2.join(distPath, "index.html"));
    });
  }
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`CampusPark server listening on http://0.0.0.0:${PORT}`);
  });
}
if (process.env.CAMPUSPARK_NO_AUTOSTART !== "1") {
  startServer();
}
export {
  createApp
};
