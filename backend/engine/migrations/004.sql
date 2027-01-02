CREATE TABLE receiver_requests (
 requestId TEXT PRIMARY KEY, project TEXT NOT NULL, destinationId TEXT NOT NULL,
 requestedAt INTEGER NOT NULL, decidedAt INTEGER, actor TEXT,
 status TEXT NOT NULL CHECK(status IN ('pending','approved','rejected','revoked')),
 UNIQUE(project,destinationId),
 FOREIGN KEY(project,destinationId) REFERENCES destinations
);
CREATE INDEX receiver_request_status ON receiver_requests(status,requestedAt);
