-- Run ONCE in the Supabase SQL Editor on an existing UniCore database (safe to run again).
-- 1) Units: one asset can now have many identical units (10 microscopes = quantity 10).
ALTER TABLE assets ADD COLUMN IF NOT EXISTS quantity INT NOT NULL DEFAULT 1 CHECK (quantity >= 1);
-- 2) Photos column (same as migrate_asset_photos.sql; harmless if you already ran it).
ALTER TABLE assets ADD COLUMN IF NOT EXISTS image_url VARCHAR(400);
-- 3) Helpful indexes.
CREATE INDEX IF NOT EXISTS reports_assigned_idx ON reports(assigned_to);
CREATE INDEX IF NOT EXISTS reports_asset_idx ON reports(asset_id);
CREATE INDEX IF NOT EXISTS loans_asset_idx ON loans(asset_id, status);
CREATE INDEX IF NOT EXISTS loans_user_idx ON loans(user_id);
CREATE INDEX IF NOT EXISTS notifications_user_idx ON notifications(user_id);
-- 4) Evidence bucket: allow only real photo/video types (no SVG).
UPDATE storage.buckets SET allowed_mime_types = ARRAY['image/jpeg','image/png','image/webp','image/gif','image/avif','video/mp4','video/webm','video/quicktime'] WHERE id = 'evidence';
-- Example: make an existing asset a group of 10 units:
--   UPDATE assets SET quantity = 10 WHERE code = 'EQ-0002';
