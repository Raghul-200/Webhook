CREATE TABLE IF NOT EXISTS relay_projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES relay_users(id) ON DELETE CASCADE,
  organization_name text NOT NULL,
  domain text NOT NULL,
  secret_hash text UNIQUE NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS relay_projects_owner_created
  ON relay_projects (owner_id, created_at DESC);

CREATE TABLE IF NOT EXISTS relay_endpoints (
  project_id uuid NOT NULL REFERENCES relay_projects(id) ON DELETE CASCADE,
  position integer NOT NULL,
  url text NOT NULL,
  PRIMARY KEY (project_id, position),
  UNIQUE (project_id, url)
);
