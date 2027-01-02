CREATE TABLE installation (id TEXT PRIMARY KEY, workerAt INTEGER, sending INTEGER);
CREATE TABLE dashboard_projects (project TEXT PRIMARY KEY REFERENCES projects, owner TEXT NOT NULL, retired INTEGER);
CREATE INDEX recent_events ON events(project, createdAt DESC);
CREATE INDEX replay_lookup ON deliveries(project, replayOf);
CREATE INDEX recent_deliveries ON deliveries(project, status);
