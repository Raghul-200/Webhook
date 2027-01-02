CREATE TABLE projects (project TEXT PRIMARY KEY);
CREATE TABLE users (userId TEXT PRIMARY KEY);
CREATE TABLE memberships (
 project TEXT REFERENCES projects, userId TEXT REFERENCES users, PRIMARY KEY(project,userId)
);
CREATE TABLE services (
 project TEXT REFERENCES projects, serviceId TEXT, PRIMARY KEY(project,serviceId)
);
CREATE TABLE credentials (
 keyId TEXT PRIMARY KEY, digest TEXT UNIQUE NOT NULL, project TEXT NOT NULL, userId TEXT NOT NULL,
 serviceId TEXT, scopes TEXT NOT NULL, revokedAt INTEGER,
 FOREIGN KEY(project,userId) REFERENCES memberships,
 FOREIGN KEY(project,serviceId) REFERENCES services
);
CREATE TABLE types (
 project TEXT NOT NULL, eventTypeId TEXT NOT NULL, name TEXT NOT NULL, producerServiceId TEXT NOT NULL,
 schema TEXT NOT NULL, PRIMARY KEY(project,eventTypeId), UNIQUE(project,name),
 FOREIGN KEY(project,producerServiceId) REFERENCES services
);
CREATE TABLE destinations (
 project TEXT NOT NULL, destinationId TEXT NOT NULL, serviceId TEXT NOT NULL, url TEXT NOT NULL,
 timeoutMs INTEGER NOT NULL, status TEXT DEFAULT 'pending', currentKey TEXT, stagedKey TEXT,
 challengeId TEXT, expires INTEGER, lease TEXT, leaseUntil INTEGER,
 PRIMARY KEY(project,destinationId), UNIQUE(project,url),
 FOREIGN KEY(project,serviceId) REFERENCES services
);
CREATE TABLE subscriptions (
 project TEXT NOT NULL, subscriptionId TEXT NOT NULL, eventTypeId TEXT NOT NULL, destinationId TEXT NOT NULL,
 filter TEXT NOT NULL, policy TEXT NOT NULL, PRIMARY KEY(project,subscriptionId),
 UNIQUE(project,eventTypeId,destinationId), FOREIGN KEY(project,eventTypeId) REFERENCES types,
 FOREIGN KEY(project,destinationId) REFERENCES destinations
);
CREATE TABLE receipts (
 project TEXT REFERENCES projects, operation TEXT, namespace TEXT, idem TEXT, fingerprint TEXT NOT NULL,
 receipt TEXT NOT NULL, PRIMARY KEY(project,operation,namespace,idem)
);
CREATE TABLE events (
 project TEXT NOT NULL, eventId TEXT NOT NULL, eventTypeId TEXT NOT NULL, correlationId TEXT,
 causationId TEXT, rawBody BLOB NOT NULL, createdAt INTEGER NOT NULL, PRIMARY KEY(project,eventId),
 FOREIGN KEY(project,eventTypeId) REFERENCES types
);
CREATE TABLE deliveries (
 project TEXT NOT NULL, deliveryId TEXT NOT NULL, eventId TEXT NOT NULL, destinationId TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'queued', attemptCount INTEGER NOT NULL DEFAULT 0, due INTEGER,
 lease TEXT, leaseUntil INTEGER, policy TEXT NOT NULL, replayOf TEXT, reason TEXT, actor TEXT,
 PRIMARY KEY(project,deliveryId), FOREIGN KEY(project,eventId) REFERENCES events,
 FOREIGN KEY(project,destinationId) REFERENCES destinations, FOREIGN KEY(project,replayOf) REFERENCES deliveries
);
CREATE UNIQUE INDEX first_delivery ON deliveries(project,eventId,destinationId) WHERE replayOf IS NULL;
CREATE INDEX event_deliveries ON deliveries(project,eventId);
CREATE INDEX ready ON deliveries(status,due);
CREATE INDEX expired ON deliveries(status,leaseUntil);
CREATE TABLE attempts (
 project TEXT NOT NULL, deliveryId TEXT NOT NULL, attemptId TEXT NOT NULL, attemptNumber INTEGER NOT NULL,
 startedAt INTEGER NOT NULL, endedAt INTEGER, httpStatus INTEGER, outcome TEXT DEFAULT 'in_flight',
 errorCategory TEXT, nextRetryAt INTEGER, PRIMARY KEY(project,attemptId), UNIQUE(project,deliveryId,attemptNumber),
 FOREIGN KEY(project,deliveryId) REFERENCES deliveries
);
CREATE TRIGGER attempts_final BEFORE UPDATE ON attempts WHEN OLD.endedAt IS NOT NULL
 BEGIN SELECT RAISE(ABORT,'Final attempt'); END;
CREATE TRIGGER attempts_keep BEFORE DELETE ON attempts BEGIN SELECT RAISE(ABORT,'Immutable history'); END;
CREATE TABLE workflows (
 project TEXT REFERENCES projects, workflowId TEXT NOT NULL, name TEXT NOT NULL, definition TEXT NOT NULL,
 versionId TEXT, publishedAt INTEGER, PRIMARY KEY(project,workflowId), UNIQUE(project,name), UNIQUE(project,versionId)
);
CREATE TRIGGER frozen BEFORE UPDATE ON workflows WHEN OLD.versionId IS NOT NULL
 BEGIN SELECT RAISE(ABORT,'Frozen workflow'); END;
CREATE TABLE observations (
 project TEXT NOT NULL, versionId TEXT NOT NULL, correlationId TEXT NOT NULL, step TEXT NOT NULL,
 eventId TEXT NOT NULL, observedAt INTEGER NOT NULL, causationId TEXT,
 PRIMARY KEY(project,versionId,correlationId,step),
 FOREIGN KEY(project,versionId) REFERENCES workflows(project,versionId), FOREIGN KEY(project,eventId) REFERENCES events
);
CREATE TABLE instances (
 project TEXT NOT NULL, instanceId TEXT NOT NULL, versionId TEXT NOT NULL, correlationId TEXT NOT NULL,
 startedAt INTEGER NOT NULL, status TEXT NOT NULL, steps TEXT NOT NULL, nextDeadline INTEGER,
 PRIMARY KEY(project,instanceId), UNIQUE(project,versionId,correlationId),
 FOREIGN KEY(project,versionId) REFERENCES workflows(project,versionId)
);
CREATE INDEX deadlines ON instances(nextDeadline) WHERE nextDeadline IS NOT NULL;
CREATE INDEX lookup_instances ON instances(project,correlationId,status);
