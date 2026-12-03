-- UniCore v3 schema for Supabase (Postgres): asset tracking + anonymous reports CRM.
-- Paste into Supabase > SQL Editor > Run (on an empty database; run reset.sql first if upgrading).

CREATE TABLE users (
    id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id_number VARCHAR(30) NOT NULL UNIQUE,
    email VARCHAR(160) NOT NULL UNIQUE,
    email_verified BOOLEAN NOT NULL DEFAULT false,
    email_notify BOOLEAN NOT NULL DEFAULT true,
    full_name VARCHAR(100) NOT NULL,
    anon_name VARCHAR(40) UNIQUE,                     -- generated when an admin approves the account
    password_hash VARCHAR(255) NOT NULL,
    role TEXT NOT NULL DEFAULT 'student' CHECK (role IN ('student','faculty','staff','custodian','moderator','admin')),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','banned')),
    department VARCHAR(100) DEFAULT '',
    bio VARCHAR(255) DEFAULT '',
    avatar VARCHAR(16) DEFAULT 'c0',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE departments (
    id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name VARCHAR(100) NOT NULL UNIQUE,
    description VARCHAR(255) DEFAULT '',
    head_id INT REFERENCES users(id) ON DELETE SET NULL   -- receives reports for assets that have no manager
);

CREATE TABLE assets (
    id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    code VARCHAR(30) NOT NULL UNIQUE,                 -- printed on the QR label
    name VARCHAR(120) NOT NULL,
    type TEXT NOT NULL DEFAULT 'equipment' CHECK (type IN ('equipment','lab','room','facility','service')),
    location VARCHAR(120) DEFAULT '',
    status TEXT NOT NULL DEFAULT 'Available' CHECK (status IN ('Available','Reserved','Checked-Out','Pending','Under Maintenance','Decommissioned')),
    department_id INT REFERENCES departments(id) ON DELETE SET NULL,
    manager_id INT REFERENCES users(id) ON DELETE SET NULL,
    maintenance_interval_days INT,
    next_maintenance DATE,
    image_url VARCHAR(400),                           -- optional photo shown on the asset card
    quantity INT NOT NULL DEFAULT 1 CHECK (quantity >= 1),  -- identical units (equipment only): 10 microscopes = 1 asset, quantity 10
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Anonymous reports (CRM tickets). user_id is stored for abuse control but never returned by the API.
CREATE TABLE reports (
    id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    ref TEXT GENERATED ALWAYS AS ('R-' || lpad(id::text, 5, '0')) STORED,
    user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title VARCHAR(200) NOT NULL,
    description TEXT DEFAULT '',
    category TEXT NOT NULL DEFAULT 'other' CHECK (category IN ('damage','safety','cleanliness','equipment_fault','service','other')),
    priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low','medium','high','urgent')),
    status TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','in_review','in_progress','resolved','dismissed')),
    asset_id INT REFERENCES assets(id) ON DELETE SET NULL,
    department_id INT REFERENCES departments(id) ON DELETE SET NULL,
    assigned_to INT REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resolved_at TIMESTAMPTZ
);
CREATE INDEX reports_status_idx ON reports(status);
CREATE INDEX reports_user_idx ON reports(user_id);

CREATE INDEX reports_assigned_idx ON reports(assigned_to);
CREATE INDEX reports_asset_idx ON reports(asset_id);

CREATE TABLE report_media (
    id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    report_id INT NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
    type TEXT NOT NULL CHECK (type IN ('photo','video')),
    url VARCHAR(400) NOT NULL
);

-- Timeline: reporter replies, staff replies, internal staff notes and system status changes
CREATE TABLE report_updates (
    id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    report_id INT NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
    user_id INT REFERENCES users(id) ON DELETE SET NULL,
    kind TEXT NOT NULL CHECK (kind IN ('reporter','staff','system')),
    message TEXT NOT NULL,
    internal BOOLEAN NOT NULL DEFAULT false,
    status_to TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX report_updates_idx ON report_updates(report_id);

CREATE TABLE announcements (
    id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id INT REFERENCES users(id) ON DELETE SET NULL,
    author VARCHAR(120) NOT NULL,
    title VARCHAR(200) NOT NULL,
    body TEXT DEFAULT '',
    pinned BOOLEAN NOT NULL DEFAULT false,
    expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- One feedback entry (1-5 stars + comment) per user per asset/service; staff can reply
CREATE TABLE feedback (
    id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    asset_id INT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    stars SMALLINT NOT NULL CHECK (stars BETWEEN 1 AND 5),
    comment VARCHAR(500) DEFAULT '',
    reply VARCHAR(500),
    replied_by INT REFERENCES users(id) ON DELETE SET NULL,
    replied_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (asset_id, user_id)
);

-- Loans and bookings carry a QR code (code) used as proof of borrowing / returning / availing
CREATE TABLE loans (
    id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    code VARCHAR(20) NOT NULL UNIQUE,
    asset_id INT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    handler_id INT REFERENCES users(id) ON DELETE SET NULL,
    returned_by INT REFERENCES users(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','checked_out','returned','rejected','cancelled')),
    due_date DATE,
    reject_reason VARCHAR(255),                       -- why a request was rejected (shown to the requester)
    issued_at TIMESTAMPTZ,
    returned_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX loans_asset_idx ON loans(asset_id, status);
CREATE INDEX loans_user_idx ON loans(user_id);

CREATE TABLE bookings (
    id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    code VARCHAR(20) NOT NULL UNIQUE,
    asset_id INT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    start_time TIMESTAMPTZ NOT NULL,
    end_time TIMESTAMPTZ NOT NULL,
    purpose VARCHAR(255),
    reject_reason VARCHAR(255),                       -- why a booking was rejected (shown to the requester)
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled','checked_in')),
    approved_by INT REFERENCES users(id) ON DELETE SET NULL,
    approved_at TIMESTAMPTZ,
    checked_in_by INT REFERENCES users(id) ON DELETE SET NULL,
    checked_in_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX bookings_slot_idx ON bookings(asset_id, start_time, end_time);

CREATE TABLE supplies (
    id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name VARCHAR(120) NOT NULL, unit VARCHAR(20) DEFAULT 'pcs',
    qty INT NOT NULL DEFAULT 0, min_qty INT NOT NULL DEFAULT 5, location VARCHAR(120) DEFAULT '',
    manager_id INT REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE maintenance_logs (
    id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    asset_id INT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    note VARCHAR(255),
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','done')),
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), done_at TIMESTAMPTZ
);

CREATE TABLE clearances (
    id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','cleared','rejected')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Words caught by the censor; admins see the real identity here only
CREATE TABLE violations (
    id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    source VARCHAR(30) NOT NULL, word VARCHAR(40) NOT NULL, excerpt VARCHAR(255),
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','penalized','dismissed')),
    note VARCHAR(255),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE notifications (
    id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    message VARCHAR(255) NOT NULL, link VARCHAR(160),
    is_read SMALLINT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX notifications_user_idx ON notifications(user_id);

CREATE TABLE messages (
    id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    sender_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    recipient_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    is_read SMALLINT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Email verification and password reset links (only a hash of the token is stored)
CREATE TABLE email_tokens (
    id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type TEXT NOT NULL CHECK (type IN ('verify','reset')),
    token_hash VARCHAR(64) NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE audit_logs (
    id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id INT,
    actor VARCHAR(160) NOT NULL,
    action VARCHAR(60) NOT NULL,
    entity VARCHAR(40),
    entity_id INT,
    detail VARCHAR(250),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO departments (name, description) VALUES
('Science Department','Laboratories and science equipment'),
('IT Department','Computer labs and network equipment'),
('Library','Library services and study rooms'),
('Facilities and Maintenance Office','Buildings, rooms, lighting, plumbing'),
('Registrar','Records, clearance and student services');

INSERT INTO assets (code, name, type, location, department_id, maintenance_interval_days, next_maintenance, quantity) VALUES
('LB-0001','Chemistry Laboratory 1','lab','Science Bldg, 2F',(SELECT id FROM departments WHERE name='Science Department'),90,CURRENT_DATE + 5,1),
('RM-0001','Room 204','room','Main Bldg, 2F',(SELECT id FROM departments WHERE name='Facilities and Maintenance Office'),NULL,NULL,1),
('EQ-0001','LCD Projector','equipment','AV Room',(SELECT id FROM departments WHERE name='IT Department'),180,NULL,4),
('EQ-0002','Compound Microscope','equipment','Biology Lab',(SELECT id FROM departments WHERE name='Science Department'),120,NULL,10),
('SV-0001','Library Services','service','Library',(SELECT id FROM departments WHERE name='Library'),NULL,NULL,1),
('SV-0002','Cafeteria','service','Canteen',(SELECT id FROM departments WHERE name='Facilities and Maintenance Office'),NULL,NULL,1);
INSERT INTO supplies (name, unit, qty, min_qty, location) VALUES
('Nitrile Gloves','boxes',3,5,'Chem Lab Stock'),('Ethanol 70%','liters',20,8,'Chem Lab Stock'),('Printer Paper','reams',12,5,'Supply Room');

-- SECURITY: Supabase exposes public tables through its REST API. Row Level Security with no policies blocks
-- that route completely; the Node server connects directly and is unaffected.
DO $$ DECLARE t text; BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;

-- Storage bucket for report photos/videos (public read, 50 MB max, specific image/video types only; no SVG)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('evidence', 'evidence', true, 52428800, ARRAY['image/jpeg','image/png','image/webp','image/gif','image/avif','video/mp4','video/webm','video/quicktime'])
ON CONFLICT (id) DO NOTHING;
-- The first admin is auto-created by server.js on first start (ADMIN_USER / ADMIN_EMAIL / ADMIN_PASSWORD).
