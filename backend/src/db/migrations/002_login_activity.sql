ALTER TABLE relay_users
  ADD COLUMN IF NOT EXISTS last_login_at timestamptz,
  ADD COLUMN IF NOT EXISTS login_count bigint NOT NULL DEFAULT 0;
