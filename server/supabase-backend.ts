import crypto from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  computeAnalyticsFromRows,
  isVehicleCompatibleWithSlotCore,
  type AnalyticsQueryOptions,
} from './analytics-core.ts';
import {
  signSessionToken,
  timingSafeEqualStrings,
  verifySessionToken,
} from './auth.ts';
import {
  getSupabaseAdmin,
  getSupabaseAnon,
  getSupabaseUserClient,
} from './supabase.ts';
import type {
  ActivityLog,
  AnalyticsResponse,
  DerivedSlotStatus,
  ManualSlotStatus,
  NotificationItem,
  OverviewResponse,
  QrVerificationResponse,
  RecentBookingSummary,
  ReservationRecord,
  ReservationStatus,
  SlotAvailabilityItem,
  SlotOverview,
  SlotType,
  UserProfile,
  UserRole,
  Zone,
} from '../src/types/parking.ts';

export class BackendHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

interface SbProfileRow {
  id: string;
  full_name: string;
  email: string;
  student_id: string;
  phone: string;
  vehicle_number: string;
  vehicle_type: string;
  role: UserRole;
  is_sample: boolean;
  created_at: string;
}

interface SbZoneRow {
  id: string;
  zone_name: string;
  description: string;
  location: string;
  total_slots: number;
  created_at?: string;
}

interface SbSlotRow {
  id: string;
  slot_number: string;
  zone_id: string;
  vehicle_type: SlotType;
  is_active: boolean;
  manual_status: ManualSlotStatus;
  created_at?: string;
}

interface SbReservationRow {
  id: string;
  reservation_code: string;
  user_id: string;
  slot_id: string;
  driver_name: string;
  vehicle_number: string;
  vehicle_type: string;
  start_time: string;
  end_time: string;
  status: string;
  notes: string;
  qr_token: string;
  is_sample?: boolean;
  created_at: string;
  cancelled_at?: string | null;
}

interface SbVisitRow {
  id: string;
  reservation_id: string;
  slot_id: string;
  attendant_id: string | null;
  entry_time: string;
  exit_time: string | null;
  status: string;
  created_at?: string;
}

interface SbActivityRow {
  id: number;
  action: string;
  entity_type: string;
  entity_id: string;
  actor_name: string;
  actor_role: string;
  summary: string;
  created_at: string;
}

interface SbNotificationRow {
  id: string;
  user_id: string;
  title: string;
  message: string;
  is_read: boolean;
  entity_id: string;
  created_at: string;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function toUiStatus(dbStatus: string): ReservationStatus {
  if (dbStatus === 'confirmed' || dbStatus === 'reserved') return 'reserved';
  if (dbStatus === 'active' || dbStatus === 'checked_in') return 'checked_in';
  if (dbStatus === 'completed') return 'completed';
  if (dbStatus === 'cancelled') return 'cancelled';
  return 'expired';
}

function toDbStatus(uiStatus: string): string {
  if (uiStatus === 'reserved') return 'confirmed';
  if (uiStatus === 'checked_in') return 'active';
  return uiStatus;
}

function toUserProfile(row: SbProfileRow): UserProfile {
  return {
    id: row.id,
    name: row.full_name,
    email: row.email,
    role: row.role,
    vehicleNumber: row.vehicle_number ?? '',
    vehicleType: row.vehicle_type || 'Sedan',
    studentId: row.student_id ?? '',
    phone: row.phone ?? '',
  };
}

function requireAdminClient(): SupabaseClient {
  const client = getSupabaseAdmin();
  if (!client) {
    throw new BackendHttpError(503, 'Supabase service client is not configured.');
  }
  return client;
}

function requireAnonClient(): SupabaseClient {
  const client = getSupabaseAnon();
  if (!client) {
    throw new BackendHttpError(503, 'Supabase anon client is not configured.');
  }
  return client;
}

function mapRpcError(error: { code?: string; message?: string }): never {
  const code = error.code ?? '';
  const msg = error.message ?? 'Database operation failed.';
  if (code === '42501') throw new BackendHttpError(403, msg);
  if (code === 'P0002') throw new BackendHttpError(404, msg);
  if (code === '23P01' || code === '23505' || code === 'P0001') {
    throw new BackendHttpError(409, msg);
  }
  if (code === '22023') throw new BackendHttpError(400, msg);
  throw new BackendHttpError(400, msg);
}

async function expireStaleReservationsSafe(admin: SupabaseClient) {
  try {
    await admin.rpc('expire_stale_reservations');
  } catch {
    // Fallback if RPC not yet applied
    await admin
      .from('reservations')
      .update({ status: 'expired' })
      .eq('status', 'confirmed')
      .lte('end_time', new Date().toISOString());
  }
}

async function logActivitySb(
  admin: SupabaseClient,
  action: string,
  entityType: string,
  entityId: string,
  actorName: string,
  actorRole: string,
  summary: string
) {
  await admin.from('activity_logs').insert({
    action,
    entity_type: entityType,
    entity_id: entityId,
    actor_name: actorName,
    actor_role: actorRole,
    summary,
  });
}

async function createNotificationSb(
  admin: SupabaseClient,
  userId: string,
  title: string,
  message: string,
  entityId = ''
) {
  await admin.from('notifications').insert({
    user_id: userId,
    title,
    message,
    is_read: false,
    entity_id: entityId,
  });
}

async function fetchLookupMaps(admin: SupabaseClient) {
  const [zonesRes, slotsRes, profilesRes] = await Promise.all([
    admin.from('zones').select('*').order('id', { ascending: true }),
    admin.from('parking_slots').select('*').order('zone_id', { ascending: true }),
    admin.from('profiles').select('id, full_name, role, is_sample'),
  ]);

  const zones = ((zonesRes.data ?? []) as SbZoneRow[]).sort((a, b) =>
    a.id.localeCompare(b.id)
  );
  const slots = ((slotsRes.data ?? []) as SbSlotRow[]).sort((a, b) =>
    a.zone_id.localeCompare(b.zone_id) || a.slot_number.localeCompare(b.slot_number)
  );
  const profiles = (profilesRes.data ?? []) as Array<{
    id: string;
    full_name: string;
    role: UserRole;
    is_sample: boolean;
  }>;

  const zoneMap = new Map(zones.map((z) => [z.id, z]));
  const slotMap = new Map(slots.map((s) => [s.id, s]));
  const profileMap = new Map(profiles.map((p) => [p.id, p]));

  return { zones, slots, profiles, zoneMap, slotMap, profileMap };
}

async function mapSbReservations(
  admin: SupabaseClient,
  rows: SbReservationRow[]
): Promise<ReservationRecord[]> {
  if (rows.length === 0) return [];
  const resIds = rows.map((r) => r.id);
  const [{ slotMap, zoneMap, profileMap }, visitsRes] = await Promise.all([
    fetchLookupMaps(admin),
    admin.from('visits').select('*').in('reservation_id', resIds),
  ]);

  const visitByResId = new Map<string, SbVisitRow>();
  for (const v of (visitsRes.data ?? []) as SbVisitRow[]) {
    visitByResId.set(v.reservation_id, v);
  }

  return rows.map((r) => {
    const slot = slotMap.get(r.slot_id);
    const zone = slot ? zoneMap.get(slot.zone_id) : undefined;
    const visit = visitByResId.get(r.id);
    const attendantName = visit?.attendant_id
      ? profileMap.get(visit.attendant_id)?.full_name ?? 'Gate Attendant'
      : null;
    return {
      id: r.reservation_code,
      slotId: r.slot_id,
      slotLabel: slot?.slot_number ?? r.slot_id,
      slotType: slot?.vehicle_type ?? 'standard',
      zoneId: slot?.zone_id ?? '',
      zoneLabel: zone?.zone_name ?? 'Campus Zone',
      userId: r.user_id,
      driverName: r.driver_name,
      vehicleNumber: r.vehicle_number,
      vehicleType: r.vehicle_type,
      startAt: r.start_time,
      endAt: r.end_time,
      status: toUiStatus(r.status),
      notes: r.notes ?? '',
      qrToken: r.qr_token,
      createdAt: r.created_at,
      cancelledAt: r.cancelled_at ?? null,
      visit: visit
        ? {
            enteredAt: visit.entry_time,
            exitedAt: visit.exit_time,
            checkedInBy: attendantName,
            checkedOutBy: visit.exit_time ? attendantName : null,
          }
        : null,
    };
  });
}

async function resolveReservationRow(
  admin: SupabaseClient,
  idOrCode: string
): Promise<SbReservationRow | null> {
  const column = UUID_REGEX.test(idOrCode) ? 'id' : 'reservation_code';
  const { data } = await admin
    .from('reservations')
    .select('*')
    .eq(column, idOrCode)
    .maybeSingle();
  return (data as SbReservationRow | null) ?? null;
}

// ---------------------------------------------------------------------------
// Auth Operations
// ---------------------------------------------------------------------------

export async function sbVerifyBearerToken(token: string): Promise<{
  sub: string;
  role: UserRole;
  name: string;
  email: string;
  profile: UserProfile;
  isSupabaseJwt: boolean;
} | null> {
  const admin = requireAdminClient();

  // First try native Supabase Auth JWT verification
  const { data: userData, error } = await admin.auth.getUser(token);
  if (!error && userData?.user) {
    const { data: profileRow } = await admin
      .from('profiles')
      .select('*')
      .eq('id', userData.user.id)
      .maybeSingle();
    if (!profileRow) return null;
    const p = profileRow as SbProfileRow;
    const profile = toUserProfile(p);
    return {
      sub: p.id,
      role: p.role,
      name: p.full_name,
      email: p.email,
      profile,
      isSupabaseJwt: true,
    };
  }

  // Support env-passcode operator HMAC session tokens cleanly when passcode env vars are configured
  const hmacPayload = verifySessionToken(token);
  if (
    hmacPayload &&
    ((hmacPayload.role === 'attendant' && process.env.ATTENDANT_PASSCODE?.trim()) ||
      (hmacPayload.role === 'admin' && process.env.ADMIN_PASSCODE?.trim()))
  ) {
    const { data: profileRow } = await admin
      .from('profiles')
      .select('*')
      .eq('id', hmacPayload.sub)
      .maybeSingle();
    if (!profileRow) return null;
    const p = profileRow as SbProfileRow;
    if (p.role !== hmacPayload.role) return null;
    return {
      sub: p.id,
      role: p.role,
      name: p.full_name,
      email: p.email,
      profile: toUserProfile(p),
      isSupabaseJwt: false,
    };
  }

  return null;
}

export async function sbRegisterDriver(params: {
  name: string;
  email: string;
  password: string;
  vehicleNumber: string;
  vehicleType: string;
  studentId: string;
  phone: string;
}): Promise<{ token: string; user: UserProfile }> {
  const admin = requireAdminClient();
  const anon = requireAnonClient();

  const { data: existingProfile } = await admin
    .from('profiles')
    .select('id')
    .eq('email', params.email)
    .maybeSingle();
  if (existingProfile) {
    throw new BackendHttpError(409, 'An account with this email already exists.');
  }

  const { data: created, error: createErr } = await admin.auth.admin.createUser({
    email: params.email,
    password: params.password,
    email_confirm: true,
    user_metadata: {
      full_name: params.name,
      student_id: params.studentId,
      phone: params.phone,
    },
  });

  if (createErr || !created.user) {
    const msg = createErr?.message ?? 'Unable to create driver account.';
    if (/already|exists|registered/i.test(msg)) {
      throw new BackendHttpError(409, 'An account with this email already exists.');
    }
    throw new BackendHttpError(400, msg);
  }

  // Ensure profile row has vehicle & contact details, always forcing role = 'driver'
  const { data: profileRow, error: profErr } = await admin
    .from('profiles')
    .upsert(
      {
        id: created.user.id,
        full_name: params.name,
        email: params.email,
        student_id: params.studentId,
        phone: params.phone,
        vehicle_number: params.vehicleNumber,
        vehicle_type: params.vehicleType,
        role: 'driver',
        is_sample: false,
      },
      { onConflict: 'id' }
    )
    .select('*')
    .single();

  if (profErr || !profileRow) {
    throw new BackendHttpError(500, 'Profile initialization failed.');
  }

  const { data: signInData, error: signInErr } = await anon.auth.signInWithPassword({
    email: params.email,
    password: params.password,
  });
  if (signInErr || !signInData.session?.access_token) {
    throw new BackendHttpError(500, 'Account created, but session initialization failed.');
  }

  return {
    token: signInData.session.access_token,
    user: toUserProfile(profileRow as SbProfileRow),
  };
}

export async function sbLoginWithPassword(
  email: string,
  password: string
): Promise<{ token: string; user: UserProfile }> {
  const admin = requireAdminClient();
  const anon = requireAnonClient();

  const { data, error } = await anon.auth.signInWithPassword({ email, password });
  if (error || !data.user || !data.session?.access_token) {
    throw new BackendHttpError(401, 'Invalid email or password.');
  }

  const { data: profileRow } = await admin
    .from('profiles')
    .select('*')
    .eq('id', data.user.id)
    .maybeSingle();
  if (!profileRow) {
    throw new BackendHttpError(401, 'User profile not found.');
  }

  return {
    token: data.session.access_token,
    user: toUserProfile(profileRow as SbProfileRow),
  };
}

export async function sbResetPassword(email: string) {
  const anon = requireAnonClient();
  const { error } = await anon.auth.resetPasswordForEmail(email);
  if (error) {
    throw new BackendHttpError(400, error.message);
  }
  return { sent: true };
}

export async function sbUpdateProfile(
  userId: string,
  updates: {
    name: string;
    vehicleNumber: string;
    vehicleType: string;
    studentId: string;
    phone: string;
  }
): Promise<UserProfile> {
  const admin = requireAdminClient();
  const { data, error } = await admin
    .from('profiles')
    .update({
      full_name: updates.name,
      vehicle_number: updates.vehicleNumber,
      vehicle_type: updates.vehicleType,
      student_id: updates.studentId,
      phone: updates.phone,
    })
    .eq('id', userId)
    .select('*')
    .single();

  if (error || !data) {
    throw new BackendHttpError(404, 'Account not found.');
  }
  return toUserProfile(data as SbProfileRow);
}

export async function sbChangePassword(
  userId: string,
  email: string,
  currentPassword: string,
  newPassword: string
) {
  const admin = requireAdminClient();
  const anon = requireAnonClient();

  if (currentPassword) {
    const { error: verifyErr } = await anon.auth.signInWithPassword({
      email,
      password: currentPassword,
    });
    if (verifyErr) {
      throw new BackendHttpError(401, 'Current password is incorrect.');
    }
  }

  const { error } = await admin.auth.admin.updateUserById(userId, {
    password: newPassword,
  });
  if (error) {
    throw new BackendHttpError(400, error.message);
  }
  return { updated: true };
}

async function issueMagicLinkSessionOrFallback(
  admin: SupabaseClient,
  anon: SupabaseClient,
  profile: SbProfileRow
): Promise<string> {
  try {
    const { data: linkData, error: linkErr } = await admin.auth.admin.generateLink({
      type: 'magiclink',
      email: profile.email,
    });
    const tokenHash = linkData?.properties?.hashed_token;
    if (!linkErr && tokenHash) {
      const { data: otpData } = await anon.auth.verifyOtp({
        token_hash: tokenHash,
        type: 'magiclink',
      });
      if (otpData?.session?.access_token) {
        return otpData.session.access_token;
      }
    }
  } catch {
    // Fall through to signed server session token if OTP verification isn't enabled
  }
  return signSessionToken(toUserProfile(profile));
}

async function ensureAuthUserAndProfile(
  admin: SupabaseClient,
  params: {
    email: string;
    fullName: string;
    role: UserRole;
    vehicleNumber: string;
    vehicleType: string;
    isSample: boolean;
  }
): Promise<SbProfileRow> {
  const { data: existingProfile } = await admin
    .from('profiles')
    .select('*')
    .eq('email', params.email)
    .maybeSingle();

  if (existingProfile) {
    return existingProfile as SbProfileRow;
  }

  const { data: created, error: createErr } = await admin.auth.admin.createUser({
    email: params.email,
    email_confirm: true,
    user_metadata: { full_name: params.fullName },
  });

  if (createErr || !created.user) {
    throw new BackendHttpError(500, createErr?.message ?? 'Could not provision Supabase account.');
  }

  const { data: inserted, error: profErr } = await admin
    .from('profiles')
    .upsert(
      {
        id: created.user.id,
        full_name: params.fullName,
        email: params.email,
        vehicle_number: params.vehicleNumber,
        vehicle_type: params.vehicleType,
        role: params.role,
        is_sample: params.isSample,
      },
      { onConflict: 'id' }
    )
    .select('*')
    .single();

  if (profErr || !inserted) {
    throw new BackendHttpError(500, 'Could not initialize Supabase user profile.');
  }

  return inserted as SbProfileRow;
}

export async function sbDemoDriverLogin(): Promise<{ token: string; user: UserProfile }> {
  const admin = requireAdminClient();
  const anon = requireAnonClient();
  const profile = await ensureAuthUserAndProfile(admin, {
    email: 'aarav.mehta@campus.edu',
    fullName: 'Aarav Mehta',
    role: 'driver',
    vehicleNumber: 'KA-05-MJ-4821',
    vehicleType: 'Sedan',
    isSample: true,
  });

  const token = await issueMagicLinkSessionOrFallback(admin, anon, profile);
  return { token, user: toUserProfile(profile) };
}

export async function sbGetPrivilegedStatus(role: 'attendant' | 'admin') {
  const admin = requireAdminClient();
  const hasPasscodeEnv =
    role === 'attendant'
      ? Boolean(process.env.ATTENDANT_PASSCODE?.trim())
      : Boolean(process.env.ADMIN_PASSCODE?.trim());

  const { count } = await admin
    .from('profiles')
    .select('id', { count: 'exact', head: true })
    .eq('role', role);

  return {
    hasPasscodeEnv,
    hasClaimed: (count ?? 0) > 0,
  };
}

export async function sbClaimPrivilegedAccount(
  role: 'attendant' | 'admin',
  name: string,
  email: string,
  password: string
): Promise<{ token: string; user: UserProfile }> {
  const admin = requireAdminClient();
  const anon = requireAnonClient();

  const { count } = await admin
    .from('profiles')
    .select('id', { count: 'exact', head: true })
    .eq('role', role);
  if ((count ?? 0) > 0) {
    throw new BackendHttpError(
      409,
      `A${role === 'admin' ? 'n administrator' : 'n attendant'} account has already been claimed.`
    );
  }

  const { data: emailTaken } = await admin
    .from('profiles')
    .select('id')
    .eq('email', email)
    .maybeSingle();
  if (emailTaken) {
    throw new BackendHttpError(409, 'That email is already registered to another user.');
  }

  const { data: created, error: createErr } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: name },
  });
  if (createErr || !created.user) {
    throw new BackendHttpError(400, createErr?.message ?? `Failed to create ${role} account.`);
  }

  const { data: profileRow, error: profErr } = await admin
    .from('profiles')
    .upsert(
      {
        id: created.user.id,
        full_name: name,
        email,
        role,
        vehicle_number: '',
        vehicle_type: 'Sedan',
        is_sample: false,
      },
      { onConflict: 'id' }
    )
    .select('*')
    .single();
  if (profErr || !profileRow) {
    throw new BackendHttpError(500, `Failed to initialize ${role} profile.`);
  }

  await logActivitySb(
    admin,
    `${role}_claim`,
    'user',
    created.user.id,
    name,
    role,
    `Initialized primary ${role} credentials (${email})`
  );

  const { data: signInData, error: signInErr } = await anon.auth.signInWithPassword({
    email,
    password,
  });
  if (signInErr || !signInData.session?.access_token) {
    throw new BackendHttpError(500, 'Account created, but session initialization failed.');
  }

  return {
    token: signInData.session.access_token,
    user: toUserProfile(profileRow as SbProfileRow),
  };
}

export async function sbLoginPrivilegedAccount(
  role: 'attendant' | 'admin',
  creds: { passcode?: string; email?: string; password?: string }
): Promise<{ token: string; user: UserProfile }> {
  const admin = requireAdminClient();
  const anon = requireAnonClient();
  const envPasscode =
    role === 'attendant'
      ? process.env.ATTENDANT_PASSCODE?.trim()
      : process.env.ADMIN_PASSCODE?.trim();

  if (envPasscode) {
    if (!creds.passcode || !timingSafeEqualStrings(creds.passcode, envPasscode)) {
      throw new BackendHttpError(
        401,
        `Invalid ${role === 'admin' ? 'administrator' : 'attendant'} passcode.`
      );
    }

    const profile = await ensureAuthUserAndProfile(admin, {
      email: role === 'admin' ? 'admin@campus.edu' : 'attendant@campus.edu',
      fullName: role === 'admin' ? 'Campus Parking Admin' : 'Gate Attendant Desk',
      role,
      vehicleNumber: '',
      vehicleType: 'Sedan',
      isSample: false,
    });

    const token = await issueMagicLinkSessionOrFallback(admin, anon, profile);
    return { token, user: toUserProfile(profile) };
  }

  if (!creds.email || !creds.password) {
    throw new BackendHttpError(400, 'Email and password are required.');
  }

  const { data: signInData, error } = await anon.auth.signInWithPassword({
    email: creds.email,
    password: creds.password,
  });
  if (error || !signInData.user || !signInData.session?.access_token) {
    throw new BackendHttpError(401, `Invalid ${role} credentials.`);
  }

  const { data: profileRow } = await admin
    .from('profiles')
    .select('*')
    .eq('id', signInData.user.id)
    .maybeSingle();

  const p = profileRow as SbProfileRow | null;
  if (!p || p.role !== role) {
    throw new BackendHttpError(403, `Access restricted to ${role} accounts.`);
  }

  return {
    token: signInData.session.access_token,
    user: toUserProfile(p),
  };
}

// ---------------------------------------------------------------------------
// Overview, Zones & Availability
// ---------------------------------------------------------------------------

export async function sbGetZones(): Promise<Zone[]> {
  const admin = requireAdminClient();
  const { data } = await admin.from('zones').select('*').order('id', { ascending: true });
  return ((data ?? []) as SbZoneRow[]).map((z) => ({
    id: z.id,
    label: z.zone_name,
    description: z.description ?? '',
    distanceLabel: z.location ?? '',
    totalSlots: z.total_slots ?? 0,
  }));
}

export async function sbCreateZone(
  params: { id: string; label: string; description: string; distanceLabel: string },
  actor: { name: string; role: string }
): Promise<Zone> {
  const admin = requireAdminClient();
  const { data: existing } = await admin
    .from('zones')
    .select('id')
    .eq('id', params.id)
    .maybeSingle();
  if (existing) {
    throw new BackendHttpError(409, `Zone "${params.id}" already exists.`);
  }

  const { data, error } = await admin
    .from('zones')
    .insert({
      id: params.id,
      zone_name: params.label,
      description: params.description,
      location: params.distanceLabel,
      total_slots: 0,
    })
    .select('*')
    .single();
  if (error || !data) {
    throw new BackendHttpError(400, error?.message ?? 'Failed to create zone.');
  }

  await logActivitySb(
    admin,
    'zone_create',
    'zone',
    params.id,
    actor.name,
    actor.role,
    `Created parking zone ${params.label}`
  );

  const row = data as SbZoneRow;
  return {
    id: row.id,
    label: row.zone_name,
    description: row.description,
    distanceLabel: row.location,
    totalSlots: row.total_slots,
  };
}

export async function sbUpdateZone(
  zoneId: string,
  updates: { label?: string; description?: string; distanceLabel?: string },
  actor: { name: string; role: string }
): Promise<Zone> {
  const admin = requireAdminClient();
  const { data: existing } = await admin
    .from('zones')
    .select('*')
    .eq('id', zoneId)
    .maybeSingle();
  if (!existing) {
    throw new BackendHttpError(404, 'Parking zone not found.');
  }

  const cur = existing as SbZoneRow;
  const nextLabel = updates.label?.trim() || cur.zone_name;
  const { data, error } = await admin
    .from('zones')
    .update({
      zone_name: nextLabel,
      description: updates.description !== undefined ? updates.description.trim() : cur.description,
      location: updates.distanceLabel !== undefined ? updates.distanceLabel.trim() : cur.location,
    })
    .eq('id', zoneId)
    .select('*')
    .single();

  if (error || !data) {
    throw new BackendHttpError(400, error?.message ?? 'Failed to update zone.');
  }

  await logActivitySb(
    admin,
    'zone_update',
    'zone',
    zoneId,
    actor.name,
    actor.role,
    `Updated parking zone ${nextLabel}`
  );

  const row = data as SbZoneRow;
  return {
    id: row.id,
    label: row.zone_name,
    description: row.description,
    distanceLabel: row.location,
    totalSlots: row.total_slots,
  };
}

export async function sbGetParkingOverview(includeDriverDetails: boolean): Promise<OverviewResponse> {
  const admin = requireAdminClient();
  await expireStaleReservationsSafe(admin);

  const [{ zones, slots, zoneMap, slotMap }, activeResResp, actResp, recentResResp] =
    await Promise.all([
      fetchLookupMaps(admin),
      admin
        .from('reservations')
        .select('*')
        .in('status', ['confirmed', 'active'])
        .order('start_time', { ascending: true }),
      admin.from('activity_logs').select('*').order('id', { ascending: false }).limit(12),
      admin
        .from('reservations')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(8),
    ]);

  const activeReservations = (activeResResp.data ?? []) as SbReservationRow[];
  const nowMs = Date.now();
  const upcomingHorizonMs = nowMs + 4 * 60 * 60_000;

  const slotOverviews: SlotOverview[] = slots.map((slot) => {
    const zoneLabel = zoneMap.get(slot.zone_id)?.zone_name ?? slot.zone_id;
    const slotBookings = activeReservations.filter((r) => r.slot_id === slot.id);
    const checkedInBooking = slotBookings.find((r) => r.status === 'active') ?? null;
    const currentOrNearReserved =
      slotBookings.find((r) => {
        if (r.status !== 'confirmed') return false;
        const startMs = Date.parse(r.start_time);
        const endMs = Date.parse(r.end_time);
        return startMs <= upcomingHorizonMs && endMs > nowMs;
      }) ?? null;

    let currentStatus: DerivedSlotStatus = 'available';
    if (!slot.is_active || slot.manual_status === 'maintenance') {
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
      zoneLabel,
      label: slot.slot_number,
      type: slot.vehicle_type,
      isActive: Boolean(slot.is_active),
      manualStatus: slot.manual_status,
      currentStatus,
      activeReservation: focusRes
        ? {
            id: focusRes.reservation_code,
            driverName: includeDriverDetails ? focusRes.driver_name : 'Campus Permit Holder',
            vehicleNumber: includeDriverDetails ? focusRes.vehicle_number : 'Registered Vehicle',
            vehicleType: focusRes.vehicle_type,
            startAt: focusRes.start_time,
            endAt: focusRes.end_time,
            status: toUiStatus(focusRes.status),
          }
        : null,
      upcomingCount: slotBookings.filter((r) => r.status === 'confirmed').length,
    };
  });

  const zoneSummaries = zones.map((z) => {
    const zSlots = slotOverviews.filter((s) => s.zoneId === z.id);
    return {
      id: z.id,
      label: z.zone_name,
      description: z.description,
      distanceLabel: z.location,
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

  const recentActivity: ActivityLog[] = ((actResp.data ?? []) as SbActivityRow[]).map((l) => ({
    id: l.id,
    action: l.action,
    entityType: l.entity_type,
    entityId: l.entity_id,
    actorName: includeDriverDetails
      ? l.actor_name
      : l.actor_role === 'attendant'
      ? 'Gate Attendant'
      : 'Campus Driver',
    actorRole: l.actor_role,
    summary: l.summary,
    createdAt: l.created_at,
  }));

  const recentBookings: RecentBookingSummary[] = (
    (recentResResp.data ?? []) as SbReservationRow[]
  ).map((b) => {
    const s = slotMap.get(b.slot_id);
    const z = s ? zoneMap.get(s.zone_id) : undefined;
    return {
      id: b.reservation_code,
      slotLabel: s?.slot_number ?? b.slot_id,
      zoneLabel: z?.zone_name ?? 'Campus Zone',
      vehicleType: b.vehicle_type,
      vehicleLabel: includeDriverDetails ? b.vehicle_number : `${b.vehicle_type} Permit`,
      startAt: b.start_time,
      endAt: b.end_time,
      status: toUiStatus(b.status),
    };
  });

  return {
    summary,
    zones: zoneSummaries,
    slots: slotOverviews,
    recentActivity,
    recentBookings,
    trackingNotice:
      'Statuses reflect verified Supabase PostgreSQL reservations and attendant gate check-ins (software-tracked, no physical IoT sensors).',
  };
}

export async function sbGetWindowAvailability(
  startAt: string,
  endAt: string,
  zoneId?: string,
  vehicleType?: string
): Promise<SlotAvailabilityItem[]> {
  const admin = requireAdminClient();
  await expireStaleReservationsSafe(admin);

  const [{ slots, zoneMap }, overlapResp] = await Promise.all([
    fetchLookupMaps(admin),
    admin
      .from('reservations')
      .select('slot_id, reservation_code, start_time, end_time, status')
      .in('status', ['confirmed', 'active'])
      .lt('start_time', endAt)
      .gt('end_time', startAt),
  ]);

  const filteredSlots = zoneId ? slots.filter((s) => s.zone_id === zoneId) : slots;
  const conflictsBySlot = new Map<string, string>();
  for (const r of (overlapResp.data ?? []) as Array<{
    slot_id: string;
    reservation_code: string;
  }>) {
    if (!conflictsBySlot.has(r.slot_id)) {
      conflictsBySlot.set(r.slot_id, r.reservation_code);
    }
  }

  return filteredSlots.map((slot) => {
    const zoneLabel = zoneMap.get(slot.zone_id)?.zone_name ?? slot.zone_id;
    if (!slot.is_active) {
      return {
        id: slot.id,
        zoneId: slot.zone_id,
        zoneLabel,
        label: slot.slot_number,
        type: slot.vehicle_type,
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
        zoneLabel,
        label: slot.slot_number,
        type: slot.vehicle_type,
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
        zoneLabel,
        label: slot.slot_number,
        type: slot.vehicle_type,
        isActive: true,
        manualStatus: slot.manual_status,
        availableForWindow: false,
        conflictReason: 'Marked occupied at gate by attendant',
      };
    }

    if (vehicleType) {
      const compat = isVehicleCompatibleWithSlotCore(slot.vehicle_type, vehicleType);
      if (!compat.compatible) {
        return {
          id: slot.id,
          zoneId: slot.zone_id,
          zoneLabel,
          label: slot.slot_number,
          type: slot.vehicle_type,
          isActive: true,
          manualStatus: slot.manual_status,
          availableForWindow: false,
          conflictReason: compat.reason,
        };
      }
    }

    const conflictCode = conflictsBySlot.get(slot.id);
    if (conflictCode) {
      return {
        id: slot.id,
        zoneId: slot.zone_id,
        zoneLabel,
        label: slot.slot_number,
        type: slot.vehicle_type,
        isActive: true,
        manualStatus: slot.manual_status,
        availableForWindow: false,
        conflictReason: `Booked (${conflictCode}) during overlapping window`,
      };
    }

    return {
      id: slot.id,
      zoneId: slot.zone_id,
      zoneLabel,
      label: slot.slot_number,
      type: slot.vehicle_type,
      isActive: true,
      manualStatus: slot.manual_status,
      availableForWindow: true,
      conflictReason: null,
    };
  });
}

// ---------------------------------------------------------------------------
// Slot Management (Admin)
// ---------------------------------------------------------------------------

export async function sbCreateSlot(
  params: { zoneId: string; label: string; type: SlotType },
  actor: { name: string; role: string }
) {
  const admin = requireAdminClient();
  const { data: zone } = await admin
    .from('zones')
    .select('id, zone_name')
    .eq('id', params.zoneId)
    .maybeSingle();
  if (!zone) {
    throw new BackendHttpError(404, 'Selected parking zone does not exist.');
  }

  const [{ data: existingById }, { data: existingByNumber }] = await Promise.all([
    admin.from('parking_slots').select('id').eq('id', params.label).maybeSingle(),
    admin.from('parking_slots').select('id').eq('slot_number', params.label).maybeSingle(),
  ]);
  if (existingById || existingByNumber) {
    throw new BackendHttpError(409, `Slot "${params.label}" already exists.`);
  }

  const { error } = await admin.from('parking_slots').insert({
    id: params.label,
    slot_number: params.label,
    zone_id: params.zoneId,
    vehicle_type: params.type,
    is_active: true,
    manual_status: 'auto',
  });
  if (error) {
    throw new BackendHttpError(400, error.message);
  }

  await logActivitySb(
    admin,
    'slot_create',
    'slot',
    params.label,
    actor.name,
    actor.role,
    `Added new ${params.type} slot ${params.label} in ${(zone as { zone_name: string }).zone_name}`
  );

  return {
    id: params.label,
    zoneId: params.zoneId,
    label: params.label,
    type: params.type,
    isActive: true,
    manualStatus: 'auto' as ManualSlotStatus,
  };
}

export async function sbUpdateSlot(
  slotId: string,
  updates: { type?: SlotType; manualStatus?: ManualSlotStatus; zoneId?: string; isActive?: boolean },
  actor: { name: string; role: string },
  accessToken?: string
) {
  const admin = requireAdminClient();
  await expireStaleReservationsSafe(admin);

  const { data: existing } = await admin
    .from('parking_slots')
    .select('*')
    .eq('id', slotId)
    .maybeSingle();
  if (!existing) {
    throw new BackendHttpError(404, 'Parking slot not found.');
  }

  const cur = existing as SbSlotRow;
  const nextType = updates.type ?? cur.vehicle_type;
  const nextManualStatus = updates.manualStatus ?? cur.manual_status;
  const nextZoneId = updates.zoneId?.trim() || cur.zone_id;
  const nextIsActive = updates.isActive !== undefined ? updates.isActive : cur.is_active;

  if (!nextIsActive && updates.isActive === false && accessToken) {
    const userClient = getSupabaseUserClient(accessToken);
    if (userClient) {
      const { error: rpcErr } = await userClient.rpc('deactivate_slot_safe', {
        p_slot_id: slotId,
      });
      if (rpcErr) mapRpcError(rpcErr);
    }
  }

  if (nextManualStatus !== 'auto' || !nextIsActive) {
    const { data: activeVisit } = await admin
      .from('reservations')
      .select('reservation_code')
      .eq('slot_id', slotId)
      .eq('status', 'active')
      .maybeSingle();
    if (activeVisit) {
      throw new BackendHttpError(
        409,
        `Slot ${cur.slot_number} currently has a checked-in vehicle (${
          (activeVisit as { reservation_code: string }).reservation_code
        }). Check out the vehicle before deactivating or changing slot status.`
      );
    }

    if (nextManualStatus === 'maintenance' || !nextIsActive) {
      const { data: upcoming } = await admin
        .from('reservations')
        .select('reservation_code')
        .eq('slot_id', slotId)
        .eq('status', 'confirmed')
        .gt('end_time', new Date().toISOString())
        .maybeSingle();
      if (upcoming) {
        throw new BackendHttpError(
          409,
          `Slot ${cur.slot_number} has an active or upcoming reservation (${
            (upcoming as { reservation_code: string }).reservation_code
          }). Cancel or reassign it before deactivating or marking maintenance.`
        );
      }
    }
  }

  const { error } = await admin
    .from('parking_slots')
    .update({
      zone_id: nextZoneId,
      vehicle_type: nextType,
      is_active: nextIsActive,
      manual_status: nextManualStatus,
    })
    .eq('id', slotId);

  if (error) throw new BackendHttpError(400, error.message);

  await logActivitySb(
    admin,
    'slot_update',
    'slot',
    slotId,
    actor.name,
    actor.role,
    `Updated slot ${cur.slot_number}: active=${nextIsActive}, type=${nextType}, status=${nextManualStatus}`
  );

  return {
    id: slotId,
    zoneId: nextZoneId,
    label: cur.slot_number,
    type: nextType,
    isActive: nextIsActive,
    manualStatus: nextManualStatus,
  };
}

export async function sbDeleteSlot(slotId: string, actor: { name: string; role: string }) {
  const admin = requireAdminClient();
  await expireStaleReservationsSafe(admin);

  const { data: existing } = await admin
    .from('parking_slots')
    .select('id, slot_number')
    .eq('id', slotId)
    .maybeSingle();
  if (!existing) {
    throw new BackendHttpError(404, 'Parking slot not found.');
  }

  const { data: active } = await admin
    .from('reservations')
    .select('reservation_code')
    .eq('slot_id', slotId)
    .in('status', ['confirmed', 'active'])
    .maybeSingle();
  if (active) {
    throw new BackendHttpError(
      409,
      `Cannot delete slot ${(existing as { slot_number: string }).slot_number} while reservation ${
        (active as { reservation_code: string }).reservation_code
      } is active.`
    );
  }

  const { error } = await admin.from('parking_slots').delete().eq('id', slotId);
  if (error) throw new BackendHttpError(400, error.message);

  await logActivitySb(
    admin,
    'slot_delete',
    'slot',
    slotId,
    actor.name,
    actor.role,
    `Removed parking slot ${(existing as { slot_number: string }).slot_number}`
  );
  return { deleted: true, id: slotId };
}

// ---------------------------------------------------------------------------
// Reservations & Visits
// ---------------------------------------------------------------------------

export async function sbGetReservationsForUser(userId: string): Promise<ReservationRecord[]> {
  const admin = requireAdminClient();
  await expireStaleReservationsSafe(admin);
  const { data } = await admin
    .from('reservations')
    .select('*')
    .eq('user_id', userId)
    .order('start_time', { ascending: false });
  return mapSbReservations(admin, (data ?? []) as SbReservationRow[]);
}

export async function sbSearchReservations(
  q: string,
  status: string
): Promise<ReservationRecord[]> {
  const admin = requireAdminClient();
  await expireStaleReservationsSafe(admin);

  let query = admin
    .from('reservations')
    .select('*')
    .order('start_time', { ascending: false })
    .limit(100);

  if (status && status !== 'all') {
    query = query.eq('status', toDbStatus(status));
  }

  const { data } = await query;
  const mapped = await mapSbReservations(admin, (data ?? []) as SbReservationRow[]);
  if (!q) return mapped;

  const needle = q.toLowerCase();
  return mapped.filter(
    (r) =>
      r.id.toLowerCase().includes(needle) ||
      r.vehicleNumber.toLowerCase().includes(needle) ||
      r.driverName.toLowerCase().includes(needle) ||
      r.slotLabel.toLowerCase().includes(needle)
  );
}

export async function sbCreateReservation(
  params: {
    userId: string;
    role: UserRole;
    slotId: string;
    driverName: string;
    vehicleNumber: string;
    vehicleType: string;
    startAt: string;
    endAt: string;
    notes: string;
  },
  accessToken: string,
  isSupabaseJwt: boolean
): Promise<ReservationRecord> {
  const admin = requireAdminClient();
  const userClient = isSupabaseJwt ? getSupabaseUserClient(accessToken) : null;

  if (userClient) {
    const { data, error } = await userClient.rpc('create_reservation_safe', {
      p_slot_id: params.slotId,
      p_driver_name: params.driverName,
      p_vehicle_number: params.vehicleNumber,
      p_vehicle_type: params.vehicleType,
      p_start_time: params.startAt,
      p_end_time: params.endAt,
      p_notes: params.notes,
    });
    if (error) mapRpcError(error);
    const createdRow = Array.isArray(data) ? data[0] : data;
    const mapped = await mapSbReservations(admin, [createdRow as SbReservationRow]);
    return mapped[0];
  }

  // Fallback service-role execution when using passcode operator session
  await expireStaleReservationsSafe(admin);
  const { data: slotData } = await admin
    .from('parking_slots')
    .select('*')
    .eq('id', params.slotId)
    .maybeSingle();
  if (!slotData) throw new BackendHttpError(404, 'Selected parking slot does not exist.');
  const slot = slotData as SbSlotRow;
  if (!slot.is_active) throw new BackendHttpError(409, 'This parking slot has been deactivated.');
  if (slot.manual_status === 'maintenance')
    throw new BackendHttpError(409, 'This slot is currently closed for maintenance.');
  if (slot.manual_status === 'occupied_manual')
    throw new BackendHttpError(409, 'This slot is currently marked occupied at the gate.');

  const compat = isVehicleCompatibleWithSlotCore(slot.vehicle_type, params.vehicleType);
  if (!compat.compatible) throw new BackendHttpError(400, compat.reason!);

  const { data: overlap } = await admin
    .from('reservations')
    .select('id')
    .eq('slot_id', params.slotId)
    .in('status', ['confirmed', 'active'])
    .lt('start_time', params.endAt)
    .gt('end_time', params.startAt)
    .limit(1);
  if ((overlap ?? []).length > 0) {
    throw new BackendHttpError(
      409,
      'Double-booking prevented: this slot already has an overlapping reservation in that time window.'
    );
  }

  const resCode = `RES-${new Date().getFullYear()}-${crypto
    .randomInt(1000, 999999)
    .toString()
    .padStart(4, '0')}`;
  const qrToken = `CPQR.${resCode}.${crypto.randomBytes(12).toString('base64url')}`;

  const { data: inserted, error: insErr } = await admin
    .from('reservations')
    .insert({
      reservation_code: resCode,
      user_id: params.userId,
      slot_id: params.slotId,
      driver_name: params.driverName,
      vehicle_number: params.vehicleNumber,
      vehicle_type: params.vehicleType,
      start_time: params.startAt,
      end_time: params.endAt,
      status: 'confirmed',
      notes: params.notes,
      qr_token: qrToken,
    })
    .select('*')
    .single();
  if (insErr || !inserted) {
    if (insErr?.code === '23P01') {
      throw new BackendHttpError(
        409,
        'Double-booking prevented: overlapping reservation detected by PostgreSQL exclusion constraint.'
      );
    }
    throw new BackendHttpError(400, insErr?.message ?? 'Could not create reservation.');
  }

  await createNotificationSb(
    admin,
    params.userId,
    `Reservation Confirmed · Slot ${slot.slot_number}`,
    `Booked ${slot.slot_number} for ${params.vehicleNumber}. Present code ${resCode} at gate arrival.`,
    resCode
  );
  await logActivitySb(
    admin,
    'reserve',
    'reservation',
    resCode,
    params.driverName,
    params.role,
    `Reserved slot ${slot.slot_number} for ${params.vehicleNumber}`
  );

  const mapped = await mapSbReservations(admin, [inserted as SbReservationRow]);
  return mapped[0];
}

export async function sbCancelReservation(
  idOrCode: string,
  actor: { id: string; name: string; role: UserRole },
  accessToken: string,
  isSupabaseJwt: boolean
): Promise<ReservationRecord> {
  const admin = requireAdminClient();
  await expireStaleReservationsSafe(admin);

  const existing = await resolveReservationRow(admin, idOrCode);
  if (!existing) throw new BackendHttpError(404, 'Reservation not found.');

  if (actor.role !== 'admin' && existing.user_id !== actor.id) {
    throw new BackendHttpError(403, 'Only the reservation owner or an admin can cancel this booking.');
  }
  if (existing.status !== 'confirmed') {
    throw new BackendHttpError(
      409,
      `Only upcoming reserved bookings can be cancelled (current status: ${toUiStatus(
        existing.status
      )}).`
    );
  }

  const userClient = isSupabaseJwt ? getSupabaseUserClient(accessToken) : null;
  let updatedRow: SbReservationRow | null = null;
  if (userClient) {
    const { data, error } = await userClient.rpc('cancel_reservation_safe', {
      p_reservation_id: existing.id,
    });
    if (error) mapRpcError(error);
    updatedRow = (Array.isArray(data) ? data[0] : data) as SbReservationRow;
  } else {
    const { data, error } = await admin
      .from('reservations')
      .update({ status: 'cancelled', cancelled_at: new Date().toISOString() })
      .eq('id', existing.id)
      .select('*')
      .single();
    if (error) throw new BackendHttpError(400, error.message);
    updatedRow = data as SbReservationRow;
    await createNotificationSb(
      admin,
      existing.user_id,
      `Reservation Cancelled · ${existing.reservation_code}`,
      `Reservation ${existing.reservation_code} for slot ${existing.slot_id} was cancelled.`,
      existing.reservation_code
    );
  }

  await logActivitySb(
    admin,
    'cancel',
    'reservation',
    existing.reservation_code,
    actor.name,
    actor.role,
    `Cancelled reservation ${existing.reservation_code} and released slot ${existing.slot_id}`
  );

  const mapped = await mapSbReservations(admin, [updatedRow]);
  return mapped[0];
}

export async function sbReleaseReservation(
  idOrCode: string,
  actor: { id: string; name: string; role: UserRole }
): Promise<ReservationRecord> {
  const admin = requireAdminClient();
  await expireStaleReservationsSafe(admin);

  const existing = await resolveReservationRow(admin, idOrCode);
  if (!existing) throw new BackendHttpError(404, 'Reservation not found.');

  const isPrivileged = actor.role === 'attendant' || actor.role === 'admin';
  if (!isPrivileged && existing.user_id !== actor.id) {
    throw new BackendHttpError(403, 'You can only release your own reservations.');
  }
  if (existing.status !== 'confirmed' && existing.status !== 'active') {
    throw new BackendHttpError(
      409,
      `Reservation ${existing.reservation_code} is already ${toUiStatus(
        existing.status
      )} and cannot be released.`
    );
  }

  const nowIso = new Date().toISOString();
  if (existing.status === 'active') {
    const clampedEnd =
      Date.parse(existing.end_time) > Date.now() ? nowIso : existing.end_time;
    await admin
      .from('reservations')
      .update({ status: 'completed', end_time: clampedEnd })
      .eq('id', existing.id);
    await admin
      .from('visits')
      .update({ exit_time: nowIso, status: 'completed' })
      .eq('reservation_id', existing.id)
      .is('exit_time', null);
  } else {
    await admin
      .from('reservations')
      .update({ status: 'cancelled', cancelled_at: nowIso })
      .eq('id', existing.id);
  }

  await createNotificationSb(
    admin,
    existing.user_id,
    `Slot Released · ${existing.slot_id}`,
    `Slot ${existing.slot_id} (${existing.reservation_code}) has been released.`,
    existing.reservation_code
  );
  await logActivitySb(
    admin,
    'release',
    'reservation',
    existing.reservation_code,
    actor.name,
    actor.role,
    `Released slot ${existing.slot_id} (${existing.vehicle_number}) — slot is now available`
  );

  const refreshed = await resolveReservationRow(admin, existing.id);
  const mapped = await mapSbReservations(admin, [refreshed!]);
  return mapped[0];
}

export async function sbVerifyQr(
  qrPayloadRaw: string,
  manualIdRaw: string
): Promise<QrVerificationResponse> {
  const admin = requireAdminClient();
  await expireStaleReservationsSafe(admin);

  let row: SbReservationRow | null = null;
  let method: 'qr_token' | 'manual_id' = 'manual_id';

  if (qrPayloadRaw) {
    method = 'qr_token';
    let tokenCandidate = qrPayloadRaw;
    if (qrPayloadRaw.startsWith('{')) {
      try {
        const parsed = JSON.parse(qrPayloadRaw) as { qrToken?: string; token?: string };
        tokenCandidate = (parsed.qrToken || parsed.token || '').trim();
      } catch {
        throw new BackendHttpError(400, 'Malformed QR payload.');
      }
    }

    const parts = tokenCandidate.split('.');
    if (parts.length !== 3 || parts[0] !== 'CPQR' || !parts[1] || !parts[2]) {
      throw new BackendHttpError(
        400,
        'Unrecognized QR format. Expected a CampusPark reservation pass.'
      );
    }

    const candidateRow = await resolveReservationRow(admin, parts[1]);
    if (!candidateRow || !timingSafeEqualStrings(tokenCandidate, candidateRow.qr_token)) {
      throw new BackendHttpError(
        404,
        'Invalid or forged QR reservation pass. Verification failed.'
      );
    }
    row = candidateRow;
  } else {
    row = await resolveReservationRow(admin, manualIdRaw);
    if (!row) {
      throw new BackendHttpError(404, `No reservation found with ID "${manualIdRaw}".`);
    }
  }

  const reservation = (await mapSbReservations(admin, [row]))[0];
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

  return {
    verified: true,
    method,
    reservation,
    canCheckIn,
    canCheckOut,
    statusMessage,
  };
}

export async function sbCheckIn(
  idOrCode: string,
  suppliedQrToken: string,
  actor: { id: string; name: string; role: UserRole },
  accessToken: string,
  isSupabaseJwt: boolean
): Promise<ReservationRecord> {
  const admin = requireAdminClient();
  await expireStaleReservationsSafe(admin);

  const existing = await resolveReservationRow(admin, idOrCode);
  if (!existing) throw new BackendHttpError(404, 'Reservation not found.');
  if (suppliedQrToken && !timingSafeEqualStrings(suppliedQrToken, existing.qr_token)) {
    throw new BackendHttpError(403, 'QR verification token mismatch. Check-in rejected.');
  }
  if (existing.status === 'active') {
    throw new BackendHttpError(
      409,
      `Duplicate check-in prevented: reservation ${existing.reservation_code} is already checked in.`
    );
  }
  if (existing.status !== 'confirmed') {
    throw new BackendHttpError(
      409,
      `Cannot check in reservation ${existing.reservation_code} because its status is "${toUiStatus(
        existing.status
      )}".`
    );
  }

  const userClient = isSupabaseJwt ? getSupabaseUserClient(accessToken) : null;
  if (userClient) {
    const { error } = await userClient.rpc('mark_vehicle_entered', {
      p_reservation_id: existing.id,
    });
    if (error) mapRpcError(error);
  } else {
    const { data: updated } = await admin
      .from('reservations')
      .update({ status: 'active' })
      .eq('id', existing.id)
      .eq('status', 'confirmed')
      .select('id');
    if (!updated || updated.length === 0) {
      throw new BackendHttpError(409, 'Reservation state changed concurrently.');
    }
    await admin.from('visits').upsert(
      {
        reservation_id: existing.id,
        slot_id: existing.slot_id,
        attendant_id: actor.id,
        entry_time: new Date().toISOString(),
        exit_time: null,
        status: 'active',
      },
      { onConflict: 'reservation_id' }
    );
    await createNotificationSb(
      admin,
      existing.user_id,
      `Vehicle Checked In · Slot ${existing.slot_id}`,
      `${existing.vehicle_number} entered at gate (${existing.reservation_code}). Checked in by ${actor.name}.`,
      existing.reservation_code
    );
  }

  await logActivitySb(
    admin,
    'check_in',
    'reservation',
    existing.reservation_code,
    actor.name,
    actor.role,
    `Checked in ${existing.vehicle_number} at slot ${existing.slot_id}`
  );

  const refreshed = await resolveReservationRow(admin, existing.id);
  return (await mapSbReservations(admin, [refreshed!]))[0];
}

export async function sbCheckOut(
  idOrCode: string,
  actor: { id: string; name: string; role: UserRole },
  accessToken: string,
  isSupabaseJwt: boolean
): Promise<ReservationRecord> {
  const admin = requireAdminClient();
  await expireStaleReservationsSafe(admin);

  const existing = await resolveReservationRow(admin, idOrCode);
  if (!existing) throw new BackendHttpError(404, 'Reservation not found.');
  if (existing.status !== 'active') {
    throw new BackendHttpError(
      409,
      `Cannot check out reservation ${
        existing.reservation_code
      } because it is not currently checked in (status: ${toUiStatus(existing.status)}).`
    );
  }

  const userClient = isSupabaseJwt ? getSupabaseUserClient(accessToken) : null;
  if (userClient) {
    const { error } = await userClient.rpc('mark_vehicle_exited', {
      p_reservation_id: existing.id,
    });
    if (error) mapRpcError(error);
  } else {
    const { data: activeVisit } = await admin
      .from('visits')
      .select('id, exit_time')
      .eq('reservation_id', existing.id)
      .eq('status', 'active')
      .maybeSingle();
    if (!activeVisit || (activeVisit as { exit_time: string | null }).exit_time) {
      throw new BackendHttpError(
        409,
        `Duplicate or invalid check-out prevented: no active gate visit found for ${existing.reservation_code}.`
      );
    }
    const nowIso = new Date().toISOString();
    const clampedEnd =
      Date.parse(existing.end_time) > Date.now() ? nowIso : existing.end_time;
    await admin
      .from('reservations')
      .update({ status: 'completed', end_time: clampedEnd })
      .eq('id', existing.id)
      .eq('status', 'active');
    await admin
      .from('visits')
      .update({ exit_time: nowIso, status: 'completed' })
      .eq('id', (activeVisit as { id: string }).id);
    await createNotificationSb(
      admin,
      existing.user_id,
      `Vehicle Checked Out · Slot ${existing.slot_id}`,
      `${existing.vehicle_number} departed (${existing.reservation_code}). Slot ${existing.slot_id} is now released.`,
      existing.reservation_code
    );
  }

  await logActivitySb(
    admin,
    'check_out',
    'reservation',
    existing.reservation_code,
    actor.name,
    actor.role,
    `Checked out ${existing.vehicle_number} from slot ${existing.slot_id} (slot available)`
  );

  const refreshed = await resolveReservationRow(admin, existing.id);
  return (await mapSbReservations(admin, [refreshed!]))[0];
}

// ---------------------------------------------------------------------------
// Activity Logs, Notifications, Admin Users/Visits, Analytics, AI Helpers
// ---------------------------------------------------------------------------

export async function sbGetActivityLogs(): Promise<ActivityLog[]> {
  const admin = requireAdminClient();
  await expireStaleReservationsSafe(admin);
  const { data } = await admin
    .from('activity_logs')
    .select('*')
    .order('id', { ascending: false })
    .limit(40);
  return ((data ?? []) as SbActivityRow[]).map((r) => ({
    id: r.id,
    action: r.action,
    entityType: r.entity_type,
    entityId: r.entity_id,
    actorName: r.actor_name,
    actorRole: r.actor_role,
    summary: r.summary,
    createdAt: r.created_at,
  }));
}

export async function sbGetNotifications(
  userId: string | null,
  role: UserRole | null
): Promise<NotificationItem[]> {
  const admin = requireAdminClient();
  await expireStaleReservationsSafe(admin);
  const items: NotificationItem[] = [];

  if (userId) {
    const [{ data: notifs }, { data: upcoming }] = await Promise.all([
      admin
        .from('notifications')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(15),
      admin
        .from('reservations')
        .select('*')
        .eq('user_id', userId)
        .in('status', ['confirmed', 'active'])
        .order('start_time', { ascending: true })
        .limit(5),
    ]);

    for (const n of (notifs ?? []) as SbNotificationRow[]) {
      items.push({
        id: `notif-${n.id}`,
        category: 'reminder',
        title: n.title,
        message: n.message,
        createdAt: n.created_at,
        unread: !n.is_read,
        entityId: n.entity_id,
      });
    }

    for (const r of (upcoming ?? []) as SbReservationRow[]) {
      const uiStatus = toUiStatus(r.status);
      items.push({
        id: `rem-${r.reservation_code}`,
        category: 'reminder',
        title:
          uiStatus === 'checked_in'
            ? `Active Parking Session · Slot ${r.slot_id}`
            : `Upcoming Reservation · Slot ${r.slot_id}`,
        message:
          uiStatus === 'checked_in'
            ? `Vehicle is currently checked in at ${r.slot_id} (${r.reservation_code}). Remember to release your slot when departing.`
            : `Reservation ${r.reservation_code} on slot ${r.slot_id} starts at ${new Date(
                r.start_time
              ).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`,
        createdAt: r.created_at,
        unread: false,
        entityId: r.reservation_code,
      });
    }
  }

  const { data: logs } = await admin
    .from('activity_logs')
    .select('*')
    .order('id', { ascending: false })
    .limit(15);
  const isPrivileged = role === 'attendant' || role === 'admin';
  for (const log of (logs ?? []) as SbActivityRow[]) {
    items.push({
      id: `act-${log.id}`,
      category: 'activity',
      title: 'Campus Lot Update',
      message: isPrivileged ? `${log.summary} (${log.actor_name})` : log.summary,
      createdAt: log.created_at,
      unread: false,
      entityId: log.entity_id,
    });
  }

  return items;
}

export async function sbMarkNotificationsRead(userId: string): Promise<string> {
  const admin = requireAdminClient();
  const nowIso = new Date().toISOString();
  await admin.from('notifications').update({ is_read: true }).eq('user_id', userId);
  return nowIso;
}

export async function sbListUsers() {
  const admin = requireAdminClient();
  const { data } = await admin
    .from('profiles')
    .select('*')
    .order('created_at', { ascending: false });
  return ((data ?? []) as SbProfileRow[]).map((u) => ({
    id: u.id,
    name: u.full_name,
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

export async function sbUpdateUserRole(
  targetUserId: string,
  nextRole: UserRole,
  actor: { id: string; name: string; role: string }
) {
  const admin = requireAdminClient();
  if (targetUserId === actor.id && nextRole !== 'admin') {
    throw new BackendHttpError(400, 'Administrators cannot demote their own active account.');
  }

  const { data: target } = await admin
    .from('profiles')
    .select('id, full_name, email, role')
    .eq('id', targetUserId)
    .maybeSingle();
  if (!target) {
    throw new BackendHttpError(404, 'User account not found.');
  }

  const { error } = await admin
    .from('profiles')
    .update({ role: nextRole })
    .eq('id', targetUserId);
  if (error) throw new BackendHttpError(400, error.message);

  const t = target as { full_name: string; email: string; role: string };
  await logActivitySb(
    admin,
    'role_update',
    'user',
    targetUserId,
    actor.name,
    actor.role,
    `Updated role for ${t.full_name} (${t.email}) from ${t.role} to ${nextRole}`
  );
  return { updated: true, id: targetUserId, role: nextRole };
}

export async function sbListVisits() {
  const admin = requireAdminClient();
  const [{ data: visits }, { data: reservations }, { slots, zoneMap }] = await Promise.all([
    admin.from('visits').select('*').order('entry_time', { ascending: false }).limit(100),
    admin.from('reservations').select('*'),
    fetchLookupMaps(admin),
  ]);

  const resMap = new Map(
    ((reservations ?? []) as SbReservationRow[]).map((r) => [r.id, r])
  );
  const slotMap = new Map(slots.map((s) => [s.id, s]));

  return ((visits ?? []) as SbVisitRow[]).map((v) => {
    const r = resMap.get(v.reservation_id);
    const s = slotMap.get(v.slot_id);
    const z = s ? zoneMap.get(s.zone_id) : undefined;
    return {
      visit_id: v.id,
      reservation_id: r?.reservation_code ?? v.reservation_id,
      entered_at: v.entry_time,
      exited_at: v.exit_time,
      checked_in_by: v.attendant_id,
      checked_out_by: v.exit_time ? v.attendant_id : null,
      slot_id: v.slot_id,
      slot_label: s?.slot_number ?? v.slot_id,
      zone_label: z?.zone_name ?? 'Campus Zone',
      driver_name: r?.driver_name ?? '',
      vehicle_number: r?.vehicle_number ?? '',
      vehicle_type: r?.vehicle_type ?? '',
      reservation_status: toUiStatus(r?.status ?? v.status),
    };
  });
}

export async function sbGetAnalyticsData(
  options: AnalyticsQueryOptions = {}
): Promise<AnalyticsResponse> {
  const admin = requireAdminClient();
  await expireStaleReservationsSafe(admin);

  const [overview, { slots, zoneMap, slotMap, profileMap }, resResp, visitsResp] =
    await Promise.all([
      sbGetParkingOverview(false),
      fetchLookupMaps(admin),
      admin.from('reservations').select('*').order('start_time', { ascending: true }),
      admin.from('visits').select('*'),
    ]);

  const visitByResId = new Map<string, SbVisitRow>();
  for (const v of (visitsResp.data ?? []) as SbVisitRow[]) {
    visitByResId.set(v.reservation_id, v);
  }

  const allReservations = ((resResp.data ?? []) as SbReservationRow[]).map((r) => {
    const slot = slotMap.get(r.slot_id);
    const zone = slot ? zoneMap.get(slot.zone_id) : undefined;
    const visit = visitByResId.get(r.id);
    const profile = profileMap.get(r.user_id);
    return {
      id: r.reservation_code,
      slot_id: r.slot_id,
      slot_label: slot?.slot_number ?? r.slot_id,
      slot_type: (slot?.vehicle_type ?? 'standard') as SlotType,
      zone_id: slot?.zone_id ?? '',
      zone_label: zone?.zone_name ?? 'Campus Zone',
      start_at: r.start_time,
      end_at: r.end_time,
      status: toUiStatus(r.status),
      user_is_sample: r.is_sample || profile?.is_sample ? 1 : 0,
      entered_at: visit?.entry_time ?? null,
      exited_at: visit?.exit_time ?? null,
    };
  });

  return computeAnalyticsFromRows({
    options,
    overview,
    allReservations,
    slots: slots.map((s) => ({
      id: s.id,
      zone_id: s.zone_id,
      label: s.slot_number,
      type: s.vehicle_type,
    })),
  });
}

const ZONE_ENTRANCE_NAMES: Record<string, string> = {
  'zone-a': 'Science Hall Walkway Entrance',
  'zone-b': 'Central Library Main Entrance',
  'zone-c': 'North Gate EV Canopy Entrance',
};

export async function sbGetEntranceProximityMap() {
  const admin = requireAdminClient();
  const { slots } = await fetchLookupMaps(admin);
  const zoneCounters = new Map<string, number>();
  const map = new Map<
    string,
    { entranceRank: number; distanceMeters: number; entranceName: string; entranceDistanceLabel: string }
  >();

  for (const row of slots) {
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

export function sbSubscribeRealtime(
  onEvent: (type: string, entityId: string) => void
): () => void {
  const admin = getSupabaseAdmin();
  if (!admin || typeof admin.channel !== 'function') {
    return () => {};
  }

  try {
    const channel = admin
      .channel('campuspark-realtime-bridge')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'reservations' }, (payload) => {
        const rec = (payload.new || payload.old) as { reservation_code?: string } | undefined;
        onEvent(`supabase_reservation_${payload.eventType.toLowerCase()}`, rec?.reservation_code ?? '');
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'visits' }, (payload) => {
        const rec = (payload.new || payload.old) as { reservation_id?: string } | undefined;
        onEvent(`supabase_visit_${payload.eventType.toLowerCase()}`, rec?.reservation_id ?? '');
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'parking_slots' }, (payload) => {
        const rec = (payload.new || payload.old) as { id?: string } | undefined;
        onEvent(`supabase_slot_${payload.eventType.toLowerCase()}`, rec?.id ?? '');
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'zones' }, (payload) => {
        const rec = (payload.new || payload.old) as { id?: string } | undefined;
        onEvent(`supabase_zone_${payload.eventType.toLowerCase()}`, rec?.id ?? '');
      })
      .subscribe();

    return () => {
      admin.removeChannel?.(channel);
    };
  } catch {
    return () => {};
  }
}
