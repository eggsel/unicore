-- DANGER: deletes every UniCore table (old and new versions). Run ONLY when upgrading from the old
-- Reddit-style version, BEFORE running schema.sql. Do not run this on a database with data you want to keep.
DROP TABLE IF EXISTS audit_logs, email_tokens, report_updates, report_media, reports, announcements, feedback, ratings,
  clearances, maintenance_logs, supplies, bookings, loans, messages, notifications, violations,
  flags, post_votes, post_media, comments, posts, communities, assets, departments, users CASCADE;
