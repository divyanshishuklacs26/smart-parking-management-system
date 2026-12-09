-- SmartPark Sample Seed Script (3 Zones, 30 Parking Slots across multiple vehicle types)
-- Run after 001_smartpark_schema.sql in your Supabase SQL Editor.

INSERT INTO public.zones (id, zone_name, description, location, total_slots)
VALUES
  ('zone-a', 'Zone A — Science & Engineering', 'Main paved lot next to Engineering Quad, Physics Wing, and Computer Labs.', '2 min walk to Science Hall', 10),
  ('zone-b', 'Zone B — Central Library', 'Central shaded bays near the University Library and Administration Building.', '1 min walk to Central Library', 10),
  ('zone-c', 'Zone C — Visitor & EV Hub', 'North Gate solar canopy bays with Level-2 EV charging and visitor access.', '4 min walk to Student Union', 10)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.parking_slots (id, slot_number, zone_id, vehicle_type, is_active)
VALUES
  -- Zone A (10 slots)
  ('A-01', 'A-01', 'zone-a', 'accessible', TRUE),
  ('A-02', 'A-02', 'zone-a', 'accessible', TRUE),
  ('A-03', 'A-03', 'zone-a', 'ev', TRUE),
  ('A-04', 'A-04', 'zone-a', 'ev', TRUE),
  ('A-05', 'A-05', 'zone-a', 'standard', TRUE),
  ('A-06', 'A-06', 'zone-a', 'standard', TRUE),
  ('A-07', 'A-07', 'zone-a', 'standard', TRUE),
  ('A-08', 'A-08', 'zone-a', 'standard', TRUE),
  ('A-09', 'A-09', 'zone-a', 'compact', TRUE),
  ('A-10', 'A-10', 'zone-a', 'compact', TRUE),

  -- Zone B (10 slots)
  ('B-01', 'B-01', 'zone-b', 'accessible', TRUE),
  ('B-02', 'B-02', 'zone-b', 'standard', TRUE),
  ('B-03', 'B-03', 'zone-b', 'standard', TRUE),
  ('B-04', 'B-04', 'zone-b', 'standard', TRUE),
  ('B-05', 'B-05', 'zone-b', 'standard', TRUE),
  ('B-06', 'B-06', 'zone-b', 'standard', TRUE),
  ('B-07', 'B-07', 'zone-b', 'compact', TRUE),
  ('B-08', 'B-08', 'zone-b', 'compact', TRUE),
  ('B-09', 'B-09', 'zone-b', 'ev', TRUE),
  ('B-10', 'B-10', 'zone-b', 'standard', TRUE),

  -- Zone C (10 slots)
  ('C-01', 'C-01', 'zone-c', 'ev', TRUE),
  ('C-02', 'C-02', 'zone-c', 'ev', TRUE),
  ('C-03', 'C-03', 'zone-c', 'ev', TRUE),
  ('C-04', 'C-04', 'zone-c', 'standard', TRUE),
  ('C-05', 'C-05', 'zone-c', 'standard', TRUE),
  ('C-06', 'C-06', 'zone-c', 'compact', TRUE),
  ('C-07', 'C-07', 'zone-c', 'compact', TRUE),
  ('C-08', 'C-08', 'zone-c', 'accessible', TRUE),
  ('C-09', 'C-09', 'zone-c', 'standard', TRUE),
  ('C-10', 'C-10', 'zone-c', 'standard', TRUE)
ON CONFLICT (id) DO NOTHING;

-- Note: Sample reservations reference auth.users UUIDs, so they are inserted after registering
-- or creating demo users in Supabase Auth (or automatically seeded in the local SQLite database).
