-- Run ONCE in the Supabase SQL Editor if you already ran schema.sql before the photo update.
ALTER TABLE assets ADD COLUMN IF NOT EXISTS image_url VARCHAR(400);
