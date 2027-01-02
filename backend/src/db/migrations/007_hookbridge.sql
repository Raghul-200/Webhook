CREATE TABLE IF NOT EXISTS projects (
  project text PRIMARY KEY
);
CREATE TABLE IF NOT EXISTS users (
  "userId" text PRIMARY KEY
);
CREATE TABLE IF NOT EXISTS memberships (
  project text REFERENCES projects,
  "userId" text REFERENCES users,
  PRIMARY KEY (project, "userId")
);
CREATE TABLE IF NOT EXISTS services (
  project text REFERENCES projects,
  "serviceId" text,
  PRIMARY KEY (project, "serviceId")
);
CREATE TABLE IF NOT EXISTS credentials (
  "keyId" text PRIMARY KEY,
  digest text UNIQUE NOT NULL,
  project text NOT NULL,
  "userId" text NOT NULL,
  "serviceId" text,
  scopes text NOT NULL,
  "revokedAt" bigint,
  FOREIGN KEY (project, "userId") REFERENCES memberships,
  FOREIGN KEY (project, "serviceId") REFERENCES services
);
CREATE TABLE IF NOT EXISTS types (
  project text NOT NULL,
  "eventTypeId" text NOT NULL,
  name text NOT NULL,
  "producerServiceId" text NOT NULL,
  schema text NOT NULL,
  PRIMARY KEY (project, "eventTypeId"),
  UNIQUE (project, name),
  FOREIGN KEY (project, "producerServiceId") REFERENCES services
);
CREATE TABLE IF NOT EXISTS destinations (
  project text NOT NULL,
  "destinationId" text NOT NULL,
  "serviceId" text NOT NULL,
  url text NOT NULL,
  "timeoutMs" integer NOT NULL,
  status text DEFAULT 'pending',
  "currentKey" text,
  "stagedKey" text,
  "challengeId" text,
  expires bigint,
  lease text,
  "leaseUntil" bigint,
  PRIMARY KEY (project, "destinationId"),
  UNIQUE (project, url),
  FOREIGN KEY (project, "serviceId") REFERENCES services
);
CREATE TABLE IF NOT EXISTS subscriptions (
  project text NOT NULL,
  "subscriptionId" text NOT NULL,
  "eventTypeId" text NOT NULL,
  "destinationId" text NOT NULL,
  filter text NOT NULL,
  policy text NOT NULL,
  PRIMARY KEY (project, "subscriptionId"),
  UNIQUE (project, "eventTypeId", "destinationId"),
  FOREIGN KEY (project, "eventTypeId") REFERENCES types,
  FOREIGN KEY (project, "destinationId") REFERENCES destinations
);
CREATE TABLE IF NOT EXISTS receipts (
  project text REFERENCES projects,
  operation text,
  namespace text,
  idem text,
  fingerprint text NOT NULL,
  receipt text NOT NULL,
  PRIMARY KEY (project, operation, namespace, idem)
);
CREATE TABLE IF NOT EXISTS events (
  project text NOT NULL,
  "eventId" text NOT NULL,
  "eventTypeId" text NOT NULL,
  "correlationId" text,
  "causationId" text,
  "rawBody" bytea NOT NULL,
  "createdAt" bigint NOT NULL,
  PRIMARY KEY (project, "eventId"),
  FOREIGN KEY (project, "eventTypeId") REFERENCES types
);
CREATE TABLE IF NOT EXISTS deliveries (
  seq bigserial UNIQUE NOT NULL,
  project text NOT NULL,
  "deliveryId" text NOT NULL,
  "eventId" text NOT NULL,
  "destinationId" text NOT NULL,
  status text NOT NULL DEFAULT 'queued',
  "attemptCount" integer NOT NULL DEFAULT 0,
  due bigint,
  lease text,
  "leaseUntil" bigint,
  policy text NOT NULL,
  "replayOf" text,
  reason text,
  actor text,
  PRIMARY KEY (project, "deliveryId"),
  FOREIGN KEY (project, "eventId") REFERENCES events,
  FOREIGN KEY (project, "destinationId") REFERENCES destinations,
  FOREIGN KEY (project, "replayOf") REFERENCES deliveries
);
CREATE UNIQUE INDEX IF NOT EXISTS first_delivery
  ON deliveries(project, "eventId", "destinationId") WHERE "replayOf" IS NULL;
CREATE INDEX IF NOT EXISTS event_deliveries ON deliveries(project, "eventId");
CREATE INDEX IF NOT EXISTS ready ON deliveries(status, due);
CREATE INDEX IF NOT EXISTS expired ON deliveries(status, "leaseUntil");
CREATE TABLE IF NOT EXISTS attempts (
  seq bigserial UNIQUE NOT NULL,
  project text NOT NULL,
  "deliveryId" text NOT NULL,
  "attemptId" text NOT NULL,
  "attemptNumber" integer NOT NULL,
  "startedAt" bigint NOT NULL,
  "endedAt" bigint,
  "httpStatus" integer,
  outcome text DEFAULT 'in_flight',
  "errorCategory" text,
  "nextRetryAt" bigint,
  PRIMARY KEY (project, "attemptId"),
  UNIQUE (project, "deliveryId", "attemptNumber"),
  FOREIGN KEY (project, "deliveryId") REFERENCES deliveries
);
CREATE OR REPLACE FUNCTION hookbridge_guard_attempt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Immutable history';
  END IF;
  IF OLD."endedAt" IS NOT NULL THEN
    RAISE EXCEPTION 'Final attempt';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS attempts_guard ON attempts;
CREATE TRIGGER attempts_guard BEFORE UPDATE OR DELETE ON attempts
  FOR EACH ROW EXECUTE FUNCTION hookbridge_guard_attempt();
CREATE TABLE IF NOT EXISTS workflows (
  seq bigserial UNIQUE NOT NULL,
  project text REFERENCES projects,
  "workflowId" text NOT NULL,
  name text NOT NULL,
  definition text NOT NULL,
  "versionId" text,
  "publishedAt" bigint,
  PRIMARY KEY (project, "workflowId"),
  UNIQUE (project, name),
  UNIQUE (project, "versionId")
);
CREATE OR REPLACE FUNCTION hookbridge_guard_workflow() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."versionId" IS NOT NULL THEN
    RAISE EXCEPTION 'Frozen workflow';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS frozen ON workflows;
CREATE TRIGGER frozen BEFORE UPDATE ON workflows
  FOR EACH ROW EXECUTE FUNCTION hookbridge_guard_workflow();
CREATE TABLE IF NOT EXISTS observations (
  project text NOT NULL,
  "versionId" text NOT NULL,
  "correlationId" text NOT NULL,
  step text NOT NULL,
  "eventId" text NOT NULL,
  "observedAt" bigint NOT NULL,
  "causationId" text,
  PRIMARY KEY (project, "versionId", "correlationId", step),
  FOREIGN KEY (project, "versionId") REFERENCES workflows(project, "versionId"),
  FOREIGN KEY (project, "eventId") REFERENCES events
);
CREATE TABLE IF NOT EXISTS instances (
  seq bigserial UNIQUE NOT NULL,
  project text NOT NULL,
  "instanceId" text NOT NULL,
  "versionId" text NOT NULL,
  "correlationId" text NOT NULL,
  "startedAt" bigint NOT NULL,
  status text NOT NULL,
  steps text NOT NULL,
  "nextDeadline" bigint,
  PRIMARY KEY (project, "instanceId"),
  UNIQUE (project, "versionId", "correlationId"),
  FOREIGN KEY (project, "versionId") REFERENCES workflows(project, "versionId")
);
CREATE INDEX IF NOT EXISTS deadlines ON instances("nextDeadline") WHERE "nextDeadline" IS NOT NULL;
CREATE INDEX IF NOT EXISTS lookup_instances ON instances(project, "correlationId", status);
CREATE TABLE IF NOT EXISTS installation (
  id text PRIMARY KEY,
  "workerAt" bigint,
  sending integer
);
CREATE TABLE IF NOT EXISTS dashboard_projects (
  project text PRIMARY KEY REFERENCES projects,
  owner text NOT NULL,
  retired bigint,
  "targetVersion" integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS recent_events ON events(project, "createdAt" DESC);
CREATE INDEX IF NOT EXISTS replay_lookup ON deliveries(project, "replayOf");
CREATE INDEX IF NOT EXISTS recent_deliveries ON deliveries(project, status);
CREATE TABLE IF NOT EXISTS receiver_requests (
  "requestId" text PRIMARY KEY,
  project text NOT NULL,
  "destinationId" text NOT NULL,
  "requestedAt" bigint NOT NULL,
  "decidedAt" bigint,
  actor text,
  status text NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'revoked')),
  UNIQUE (project, "destinationId"),
  FOREIGN KEY (project, "destinationId") REFERENCES destinations
);
CREATE INDEX IF NOT EXISTS receiver_request_status ON receiver_requests(status, "requestedAt");
