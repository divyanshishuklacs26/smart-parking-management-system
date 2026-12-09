-- SmartPark Complete Supabase PostgreSQL Schema, RLS Policies, Triggers, RPCs & Realtime
-- Run this migration in your Supabase SQL Editor or via `supabase db push`.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- ---------------------------------------------------------------------------
-- 1. TABLES
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL CHECK (char_length(trim(full_name)) BETWEEN 2 AND 80),
  email TEXT NOT NULL UNIQUE,
  student_id TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  vehicle_number TEXT NOT NULL DEFAULT '',
  vehicle_type TEXT NOT NULL DEFAULT 'Sedan',
  role TEXT NOT NULL DEFAULT 'driver' CHECK (role IN ('driver', 'attendant', 'admin')),
  is_sample BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.zones (
  id TEXT PRIMARY KEY,
  zone_name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  total_slots INTEGER NOT NULL DEFAULT 0 CHECK (total_slots >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.parking_slots (
  id TEXT PRIMARY KEY,
  slot_number TEXT NOT NULL UNIQUE,
  zone_id TEXT NOT NULL REFERENCES public.zones(id) ON DELETE CASCADE,
  vehicle_type TEXT NOT NULL DEFAULT 'standard' CHECK (vehicle_type IN ('standard', 'ev', 'accessible', 'compact')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  manual_status TEXT NOT NULL DEFAULT 'auto' CHECK (manual_status IN ('auto', 'occupied_manual', 'maintenance')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.reservations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reservation_code TEXT NOT NULL UNIQUE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  slot_id TEXT NOT NULL REFERENCES public.parking_slots(id) ON DELETE CASCADE,
  driver_name TEXT NOT NULL,
  vehicle_number TEXT NOT NULL CHECK (vehicle_number ~ '^[A-Z0-9- ]{4,20}$'),
  vehicle_type TEXT NOT NULL CHECK (vehicle_type IN ('Sedan', 'SUV', 'EV', 'Compact', 'Motorcycle')),
  start_time TIMESTAMPTZ NOT NULL,
  end_time TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed', 'active', 'completed', 'cancelled', 'expired')),
  notes TEXT NOT NULL DEFAULT '',
  qr_token TEXT NOT NULL UNIQUE,
  is_sample BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  cancelled_at TIMESTAMPTZ,
  CONSTRAINT reservations_valid_window CHECK (end_time > start_time)
);

-- Engine-level exclusion constraint prevents concurrent overlapping bookings on the same slot
ALTER TABLE public.reservations
  DROP CONSTRAINT IF EXISTS no_overlapping_active_reservations;

ALTER TABLE public.reservations
  ADD CONSTRAINT no_overlapping_active_reservations
  EXCLUDE USING gist (
    slot_id WITH =,
    tstzrange(start_time, end_time, '[)') WITH &&
  )
  WHERE (status IN ('confirmed', 'active'));

CREATE TABLE IF NOT EXISTS public.visits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reservation_id UUID NOT NULL UNIQUE REFERENCES public.reservations(id) ON DELETE CASCADE,
  slot_id TEXT NOT NULL REFERENCES public.parking_slots(id) ON DELETE CASCADE,
  attendant_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  entry_time TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  exit_time TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  entity_id TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.activity_logs (
  id BIGSERIAL PRIMARY KEY,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  summary TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_parking_slots_zone ON public.parking_slots(zone_id, is_active);
CREATE INDEX IF NOT EXISTS idx_reservations_user ON public.reservations(user_id, start_time DESC);
CREATE INDEX IF NOT EXISTS idx_reservations_slot_status ON public.reservations(slot_id, status, start_time, end_time);
CREATE INDEX IF NOT EXISTS idx_visits_slot_status ON public.visits(slot_id, status);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON public.notifications(user_id, is_read, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_logs_created ON public.activity_logs(created_at DESC);

-- ---------------------------------------------------------------------------
-- 2. ROLE HELPERS & SECURITY TRIGGERS
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_my_role()
RETURNS TEXT
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT role FROM public.profiles WHERE id = auth.uid();
$$;

CREATE OR REPLACE FUNCTION public.is_attendant_or_admin()
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE((SELECT role IN ('attendant', 'admin') FROM public.profiles WHERE id = auth.uid()), FALSE);
$$;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE((SELECT role = 'admin' FROM public.profiles WHERE id = auth.uid()), FALSE);
$$;

-- Automatically create a driver profile on Auth signup (never trust client-supplied role)
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.profiles (id, full_name, email, student_id, phone, role)
  VALUES (
    NEW.id,
    COALESCE(NULLIF(trim(NEW.raw_user_meta_data->>'full_name'), ''), split_part(NEW.email, '@', 1)),
    LOWER(NEW.email),
    COALESCE(NEW.raw_user_meta_data->>'student_id', ''),
    COALESCE(NEW.raw_user_meta_data->>'phone', ''),
    'driver'
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- Prevent users from modifying their own role directly
CREATE OR REPLACE FUNCTION public.prevent_role_self_escalation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.role IS DISTINCT FROM OLD.role THEN
    IF NOT public.is_admin() AND current_setting('role', TRUE) <> 'service_role' THEN
      RAISE EXCEPTION 'Only administrators may modify account roles.' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_role_self_escalation ON public.profiles;
CREATE TRIGGER trg_prevent_role_self_escalation
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.prevent_role_self_escalation();

-- Keep zones.total_slots automatically synchronized
CREATE OR REPLACE FUNCTION public.sync_zone_total_slots()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' OR TG_OP = 'UPDATE' THEN
    UPDATE public.zones
    SET total_slots = (SELECT COUNT(*) FROM public.parking_slots WHERE zone_id = NEW.zone_id AND is_active = TRUE)
    WHERE id = NEW.zone_id;
  END IF;
  IF TG_OP = 'DELETE' OR (TG_OP = 'UPDATE' AND OLD.zone_id IS DISTINCT FROM NEW.zone_id) THEN
    UPDATE public.zones
    SET total_slots = (SELECT COUNT(*) FROM public.parking_slots WHERE zone_id = OLD.zone_id AND is_active = TRUE)
    WHERE id = OLD.zone_id;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_zone_total_slots ON public.parking_slots;
CREATE TRIGGER trg_sync_zone_total_slots
  AFTER INSERT OR UPDATE OR DELETE ON public.parking_slots
  FOR EACH ROW EXECUTE FUNCTION public.sync_zone_total_slots();

-- ---------------------------------------------------------------------------
-- 3. TRANSACTIONAL SERVER-SIDE RPC FUNCTIONS
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.slot_supports_vehicle(p_slot_type TEXT, p_vehicle_type TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
AS $$
BEGIN
  IF p_slot_type = 'standard' OR p_slot_type = 'accessible' THEN
    RETURN TRUE;
  ELSIF p_slot_type = 'ev' THEN
    RETURN UPPER(p_vehicle_type) = 'EV';
  ELSIF p_slot_type = 'compact' THEN
    RETURN UPPER(p_vehicle_type) IN ('COMPACT', 'MOTORCYCLE', 'SEDAN');
  END IF;
  RETURN FALSE;
END;
$$;

CREATE OR REPLACE FUNCTION public.expire_stale_reservations()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count INTEGER := 0;
BEGIN
  WITH expired AS (
    UPDATE public.reservations
    SET status = 'expired'
    WHERE status = 'confirmed' AND end_time <= NOW()
    RETURNING reservation_code, slot_id, vehicle_number
  ),
  logged AS (
    INSERT INTO public.activity_logs (action, entity_type, entity_id, actor_name, actor_role, summary)
    SELECT
      'expire',
      'reservation',
      reservation_code,
      'System Scheduler',
      'system',
      'Expired unclaimed reservation ' || reservation_code || ' (' || vehicle_number || ') for slot ' || slot_id
    FROM expired
  )
  SELECT COUNT(*) INTO v_count FROM expired;

  RETURN v_count;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_reservation_safe(
  p_slot_id TEXT,
  p_driver_name TEXT,
  p_vehicle_number TEXT,
  p_vehicle_type TEXT,
  p_start_time TIMESTAMPTZ,
  p_end_time TIMESTAMPTZ,
  p_notes TEXT DEFAULT ''
)
RETURNS public.reservations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_slot public.parking_slots;
  v_code TEXT;
  v_qr TEXT;
  v_row public.reservations;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_start_time >= p_end_time OR p_end_time <= NOW() THEN
    RAISE EXCEPTION 'Invalid reservation start or end time.' USING ERRCODE = '22023';
  END IF;

  IF p_end_time - p_start_time < INTERVAL '15 minutes' OR p_end_time - p_start_time > INTERVAL '24 hours' THEN
    RAISE EXCEPTION 'Reservation duration must be between 15 minutes and 24 hours.' USING ERRCODE = '22023';
  END IF;

  PERFORM public.expire_stale_reservations();

  -- Lock target slot row to serialize concurrent reservations on the same bay
  SELECT * INTO v_slot FROM public.parking_slots WHERE id = p_slot_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Parking slot does not exist.' USING ERRCODE = 'P0002';
  END IF;
  IF NOT v_slot.is_active OR v_slot.manual_status IN ('maintenance', 'occupied_manual') THEN
    RAISE EXCEPTION 'Slot is inactive, occupied at gate, or closed for maintenance.' USING ERRCODE = 'P0001';
  END IF;
  IF NOT public.slot_supports_vehicle(v_slot.vehicle_type, p_vehicle_type) THEN
    RAISE EXCEPTION 'Selected slot (%) does not support vehicle type (%).', v_slot.vehicle_type, p_vehicle_type USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.reservations
    WHERE slot_id = p_slot_id
      AND status IN ('confirmed', 'active')
      AND start_time < p_end_time
      AND end_time > p_start_time
  ) THEN
    RAISE EXCEPTION 'Double-booking prevented: overlapping reservation exists.' USING ERRCODE = '23P01';
  END IF;

  v_code := 'RES-' || TO_CHAR(NOW(), 'YYYY') || '-' || LPAD((FLOOR(RANDOM() * 900000 + 100000))::TEXT, 6, '0');
  v_qr := 'CPQR.' || v_code || '.' || REPLACE(TRANSLATE(ENCODE(gen_random_bytes(12), 'base64'), '+/', '-_'), '=', '');

  INSERT INTO public.reservations (
    reservation_code, user_id, slot_id, driver_name, vehicle_number, vehicle_type,
    start_time, end_time, status, notes, qr_token
  )
  VALUES (
    v_code, v_uid, p_slot_id, trim(p_driver_name), UPPER(trim(p_vehicle_number)), p_vehicle_type,
    p_start_time, p_end_time, 'confirmed', COALESCE(p_notes, ''), v_qr
  )
  RETURNING * INTO v_row;

  UPDATE public.profiles
  SET vehicle_number = UPPER(trim(p_vehicle_number)),
      vehicle_type = p_vehicle_type
  WHERE id = v_uid AND vehicle_number = '';

  INSERT INTO public.notifications (user_id, title, message, entity_id)
  VALUES (
    v_uid,
    'Reservation Confirmed · ' || v_slot.slot_number,
    'Booking ' || v_code || ' confirmed for ' || UPPER(trim(p_vehicle_number)) || '.',
    v_code
  );

  INSERT INTO public.activity_logs (action, entity_type, entity_id, actor_name, actor_role, summary)
  VALUES (
    'reserve',
    'reservation',
    v_code,
    trim(p_driver_name),
    COALESCE(public.get_my_role(), 'driver'),
    'Reserved slot ' || v_slot.slot_number || ' for ' || UPPER(trim(p_vehicle_number))
  );

  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_reservation_safe(p_reservation_id UUID)
RETURNS public.reservations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_row public.reservations;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row FROM public.reservations WHERE id = p_reservation_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reservation not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_row.user_id <> v_uid AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'You can only cancel your own reservations.' USING ERRCODE = '42501';
  END IF;

  IF v_row.status <> 'confirmed' THEN
    RAISE EXCEPTION 'Only confirmed upcoming reservations can be cancelled (current: %).', v_row.status USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.reservations
  SET status = 'cancelled', cancelled_at = NOW()
  WHERE id = p_reservation_id
  RETURNING * INTO v_row;

  INSERT INTO public.notifications (user_id, title, message, entity_id)
  VALUES (
    v_row.user_id,
    'Reservation Cancelled · ' || v_row.reservation_code,
    'Your reservation on slot ' || v_row.slot_id || ' was cancelled and released.',
    v_row.reservation_code
  );

  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.mark_vehicle_entered(p_reservation_id UUID)
RETURNS public.visits
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_res public.reservations;
  v_visit public.visits;
BEGIN
  IF NOT public.is_attendant_or_admin() THEN
    RAISE EXCEPTION 'Attendant or Admin role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_res FROM public.reservations WHERE id = p_reservation_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reservation not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_res.status = 'active' THEN
    RAISE EXCEPTION 'Duplicate check-in prevented: vehicle is already entered.' USING ERRCODE = '23505';
  END IF;

  IF v_res.status <> 'confirmed' THEN
    RAISE EXCEPTION 'Cannot mark entry for reservation with status %.', v_res.status USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.reservations SET status = 'active' WHERE id = p_reservation_id;

  INSERT INTO public.visits (reservation_id, slot_id, attendant_id, entry_time, status)
  VALUES (p_reservation_id, v_res.slot_id, v_uid, NOW(), 'active')
  RETURNING * INTO v_visit;

  INSERT INTO public.notifications (user_id, title, message, entity_id)
  VALUES (
    v_res.user_id,
    'Gate Entry Recorded · ' || v_res.slot_id,
    'Vehicle ' || v_res.vehicle_number || ' checked in for ' || v_res.reservation_code || '.',
    v_res.reservation_code
  );

  RETURN v_visit;
END;
$$;

CREATE OR REPLACE FUNCTION public.mark_vehicle_exited(p_reservation_id UUID)
RETURNS public.visits
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_res public.reservations;
  v_visit public.visits;
BEGIN
  IF NOT public.is_attendant_or_admin() THEN
    RAISE EXCEPTION 'Attendant or Admin role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_res FROM public.reservations WHERE id = p_reservation_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reservation not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_res.status <> 'active' THEN
    RAISE EXCEPTION 'Reservation % is not currently active.', v_res.reservation_code USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_visit FROM public.visits WHERE reservation_id = p_reservation_id AND status = 'active' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No active visit found for this reservation.' USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.visits SET exit_time = NOW(), status = 'completed' WHERE id = v_visit.id RETURNING * INTO v_visit;
  UPDATE public.reservations
  SET status = 'completed', end_time = LEAST(end_time, NOW())
  WHERE id = p_reservation_id;

  INSERT INTO public.notifications (user_id, title, message, entity_id)
  VALUES (
    v_res.user_id,
    'Gate Exit Completed · ' || v_res.slot_id,
    'Vehicle ' || v_res.vehicle_number || ' checked out and slot ' || v_res.slot_id || ' is released.',
    v_res.reservation_code
  );

  RETURN v_visit;
END;
$$;

CREATE OR REPLACE FUNCTION public.deactivate_slot_safe(p_slot_id TEXT)
RETURNS public.parking_slots
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_slot public.parking_slots;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_slot FROM public.parking_slots WHERE id = p_slot_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Slot not found.' USING ERRCODE = 'P0002';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.visits WHERE slot_id = p_slot_id AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'Cannot deactivate slot while a vehicle visit is active.' USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.reservations
    WHERE slot_id = p_slot_id AND status IN ('confirmed', 'active') AND end_time > NOW()
  ) THEN
    RAISE EXCEPTION 'Cannot deactivate slot with active or upcoming reservations.' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.parking_slots
  SET is_active = FALSE, manual_status = 'maintenance'
  WHERE id = p_slot_id
  RETURNING * INTO v_slot;

  RETURN v_slot;
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. ROW LEVEL SECURITY (RLS) POLICIES
-- ---------------------------------------------------------------------------

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.zones ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.parking_slots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.visits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

-- PROFILES
DROP POLICY IF EXISTS profiles_select_own_or_admin ON public.profiles;
CREATE POLICY profiles_select_own_or_admin ON public.profiles
  FOR SELECT USING (id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS profiles_update_own_safe ON public.profiles;
CREATE POLICY profiles_update_own_safe ON public.profiles
  FOR UPDATE USING (id = auth.uid() OR public.is_admin())
  WITH CHECK (
    public.is_admin()
    OR (id = auth.uid() AND role = (SELECT p.role FROM public.profiles p WHERE p.id = auth.uid()))
  );

-- ZONES (Public/authenticated read, Admin write)
DROP POLICY IF EXISTS zones_read_all ON public.zones;
CREATE POLICY zones_read_all ON public.zones
  FOR SELECT USING (TRUE);

DROP POLICY IF EXISTS zones_admin_write ON public.zones;
CREATE POLICY zones_admin_write ON public.zones
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- PARKING_SLOTS (Public/authenticated read, Admin write)
DROP POLICY IF EXISTS slots_read_all ON public.parking_slots;
CREATE POLICY slots_read_all ON public.parking_slots
  FOR SELECT USING (TRUE);

DROP POLICY IF EXISTS slots_admin_write ON public.parking_slots;
CREATE POLICY slots_admin_write ON public.parking_slots
  FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- RESERVATIONS (Driver sees/manages own; Attendant & Admin see all)
DROP POLICY IF EXISTS reservations_select_policy ON public.reservations;
CREATE POLICY reservations_select_policy ON public.reservations
  FOR SELECT USING (user_id = auth.uid() OR public.is_attendant_or_admin());

DROP POLICY IF EXISTS reservations_insert_own ON public.reservations;
CREATE POLICY reservations_insert_own ON public.reservations
  FOR INSERT WITH CHECK (user_id = auth.uid() AND status = 'confirmed');

DROP POLICY IF EXISTS reservations_update_policy ON public.reservations;
CREATE POLICY reservations_update_policy ON public.reservations
  FOR UPDATE USING (user_id = auth.uid() OR public.is_attendant_or_admin());

-- VISITS (Owner driver can view own visit; Attendant & Admin can read/insert/update)
DROP POLICY IF EXISTS visits_select_policy ON public.visits;
CREATE POLICY visits_select_policy ON public.visits
  FOR SELECT USING (
    public.is_attendant_or_admin()
    OR EXISTS (
      SELECT 1 FROM public.reservations r
      WHERE r.id = visits.reservation_id AND r.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS visits_attendant_write ON public.visits;
CREATE POLICY visits_attendant_write ON public.visits
  FOR ALL USING (public.is_attendant_or_admin()) WITH CHECK (public.is_attendant_or_admin());

-- NOTIFICATIONS (Strictly per-user)
DROP POLICY IF EXISTS notifications_select_own ON public.notifications;
CREATE POLICY notifications_select_own ON public.notifications
  FOR SELECT USING (user_id = auth.uid());

DROP POLICY IF EXISTS notifications_update_own ON public.notifications;
CREATE POLICY notifications_update_own ON public.notifications
  FOR UPDATE USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

-- ACTIVITY_LOGS (Attendant & Admin read)
ALTER TABLE public.activity_logs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS activity_logs_attendant_read ON public.activity_logs;
CREATE POLICY activity_logs_attendant_read ON public.activity_logs
  FOR SELECT USING (public.is_attendant_or_admin());

-- ---------------------------------------------------------------------------
-- 5. SUPABASE REALTIME PUBLICATION
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.zones;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.parking_slots;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.reservations;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.visits;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.notifications;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
  END IF;
END $$;
