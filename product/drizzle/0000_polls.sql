CREATE TABLE polls (
 id TEXT PRIMARY KEY,
 owner TEXT NOT NULL,
 version INTEGER NOT NULL CHECK(version>=1),
 updated TEXT NOT NULL,
 body TEXT NOT NULL CHECK(json_valid(body))
);
--> statement-breakpoint
CREATE INDEX poll_owner_time ON polls(owner,updated DESC);
