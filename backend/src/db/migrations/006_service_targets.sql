-- A null verification domain denotes a configuration made up of IPs only.
ALTER TABLE relay_projects
  ALTER COLUMN domain DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS target_version integer NOT NULL DEFAULT 0;
