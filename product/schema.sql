CREATE TABLE IF NOT EXISTS polls (
 id uuid PRIMARY KEY,
 owner text NOT NULL,
 version integer NOT NULL CHECK(version >= 1),
 updated timestamptz NOT NULL,
 body jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS poll_owner_time ON polls(owner,updated DESC);
CREATE INDEX IF NOT EXISTS poll_voter ON polls USING gin ((body->'participants') jsonb_path_ops);
