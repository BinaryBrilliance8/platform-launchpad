CREATE TABLE IF NOT EXISTS workflows (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    request_key text UNIQUE NOT NULL,
    digest bytea NOT NULL,
    state text NOT NULL CHECK(state IN ('running','done','dead')),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    finished_at timestamptz
);
CREATE TABLE IF NOT EXISTS steps (
    workflow_id bigint NOT NULL REFERENCES workflows(id),
    seq integer NOT NULL CHECK(seq >= 0),
    operation text NOT NULL,
    work_ms integer NOT NULL CHECK(work_ms BETWEEN 0 AND 10000),
    input text,
    state text NOT NULL CHECK (state IN ('blocked','ready','leased','done','dead')),
    available_at timestamptz,
    owner text,
    expires_at timestamptz,
    generation bigint NOT NULL DEFAULT 0,
    attempts integer NOT NULL DEFAULT 0,
    error text,
    PRIMARY KEY(workflow_id,seq),
    CHECK ((state='leased') = (owner IS NOT NULL AND expires_at IS NOT NULL)),
    CHECK (state <> 'ready' OR (input IS NOT NULL AND available_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS ready_steps ON steps(available_at,workflow_id,seq) WHERE state='ready';
CREATE INDEX IF NOT EXISTS expired_steps ON steps(expires_at,workflow_id,seq) WHERE state='leased';
CREATE INDEX IF NOT EXISTS dlq ON workflows(id) WHERE state='dead';
CREATE TABLE IF NOT EXISTS attempts (
    workflow_id bigint NOT NULL,
    seq integer NOT NULL,
    generation bigint NOT NULL,
    owner text NOT NULL,
    available_at timestamptz NOT NULL,
    claimed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    heartbeats integer NOT NULL DEFAULT 0,
    outcome text NOT NULL DEFAULT 'active' CHECK(outcome IN ('active','done','lost','retry','dead')),
    PRIMARY KEY(workflow_id,seq,generation),
    FOREIGN KEY(workflow_id,seq) REFERENCES steps(workflow_id,seq)
);
CREATE TABLE IF NOT EXISTS receipts (
    workflow_id bigint PRIMARY KEY REFERENCES workflows(id),
    value text NOT NULL
);

-- Created atomically with the rest of v1. Readers never see a partial migration.
CREATE TABLE flow_schema_v1 (installed_at timestamptz NOT NULL DEFAULT clock_timestamp());
INSERT INTO flow_schema_v1 DEFAULT VALUES;
