# Flowline

Submit a chain of text transformations over HTTP. Independent Go workers use PostgreSQL to lease one step at a time. If a worker disappears, another process can take its expired lease. A stale worker cannot commit a result for the replacement's generation.

**Guarantee** — execution can repeat. A successful workflow commits one terminal receipt in PostgreSQL. The included handlers have no external effects. See [DESIGN.md](DESIGN.md) for transaction boundaries, recovery and trade-offs.

[Compare both measured claim paths and the initial failure](BENCHMARK.md).

## Start two workers

Use Docker Compose v2, a POSIX shell and curl. Run from this directory. The Compose defaults are for loopback development.

```sh
docker compose up --build --wait --scale worker=2
curl -fsS http://127.0.0.1:8091/healthz
sh proof/example.sh
```

The sample submits the same plan twice, polls its ID and checks for a SHA-256 result. On a fresh database the first response includes `"inserted":true`. Repeating the script uses the same key and returns the existing workflow. A green health check means the API can reach Postgres. Run the sample to check worker progress.

## Kill a worker and verify recovery

```sh
JOBS=1000 docker compose --profile proof run --build --rm verify
```

The command starts the database dependency if needed. It runs Go vet, uncached tests with the race detector, then a real TCP benchmark with separate Go worker processes. It creates disposable schemas in the same PostgreSQL instance, launches its own loopback API and kills **one of its own child workers**. Existing Compose workers use a different schema. On success, [verify.sh](verify.sh) writes `results/tests.log` and `results/benchmark.json`. A failed command may leave an earlier report in place. Use the exit status as the gate.

The benchmark rejects an incorrect or missing result, duplicate receipt, failed idempotent replay, unexpected retry count, missing recovery heartbeat or dead workflow. The required counts are **N + 1 distinct receipts** and **3N + 2 completed steps** for N load workflows plus a two-step crash victim. `JOBS` accepts 32–50,000 and the benchmark deadline is ten minutes. A large run can time out on slower hardware. [Measurement definitions](DESIGN.md#measurement-contract) explain why this throughput includes recovery time.

For an existing test database, set `DATABASE_URL` to a PostgreSQL connection string with schema creation privileges and run `JOBS=1000 sh verify.sh` using Go 1.23 or later, a C toolchain and a Unix environment. Running `go test` without that variable skips database tests. The verification script rejects skips.

## Try the HTTP API

Use the same terminal for the following commands. If you set a custom `API_TOKEN`, export it before starting Compose.

```sh
base=http://127.0.0.1:8091
token="${API_TOKEN:-flowline-local-development-only-000001}"
flow_request() {
  curl --silent --show-error --max-time 15 -H "Authorization: Bearer $token" "$@"
}
flow_request -i -H 'Content-Type: application/json' -H 'Idempotency-Key: count-01' \
  --data '{"input":"  Data   Systems  ","steps":[{"op":"compact"},{"op":"lower"},{"op":"word_count"}]}' \
  "$base/v1/workflows"
flow_request "$base/v1/stats"
```

Read the returned ID using `GET /v1/workflows/{id}`. The example finishes with the string `"2"`. Reusing the key for a different plan returns HTTP 409. When a timeout or HTTP 503 leaves the outcome unknown, retry the original payload with its original key.

| Route | Behavior |
| --- | --- |
| `GET /healthz` | Unauthenticated database ping |
| `POST /v1/workflows` | 202 for a new workflow, 200 for a matching replay. Requires JSON and one `Idempotency-Key` |
| `GET /v1/workflows/{id}` | State, ordered steps with attempts and generation, final result or null. Missing workflow returns 404 |
| `GET /v1/stats` | Counts workflows by state and steps with expired leases |
| `GET /v1/dlq?after=0` | Up to 100 dead workflow IDs in ascending order. Advance using the last ID. Restart from zero to catch older workflows that failed during the scan |
| `POST /v1/workflows/{id}/redrive` | 202 resets the failed step's retry budget. 409 if there is no dead step. Inspect state after an uncertain outcome |

All routes except health require a bearer token. The key accepts 1–128 ASCII letters, digits or `_.:-`. A submission contains a string `input` of up to 16 KiB with no NUL and an array of 1–32 `steps`. The full JSON body must fit in 64 KiB. Each step specifies `op` and optional `work_ms` from 0 to 10,000 for simulated work. Output is a string capped at 16 KiB.

| Operation | Transformation |
| --- | --- |
| `trim` | Strip leading and trailing whitespace |
| `compact` | Join whitespace-separated fields with single spaces |
| `lower` | Unicode lowercase |
| `word_count` | Count whitespace-separated fields |
| `sha256` | Hex digest of input bytes |
| `json` | Validate and compact a JSON string, preserving member order |

### Exercise a poison job

```sh
flow_request -H 'Content-Type: application/json' -H 'Idempotency-Key: bad-json-01' \
  --data '{"input":"{","steps":[{"op":"json"},{"op":"trim"}]}' "$base/v1/workflows"
sleep 2
flow_request "$base/v1/dlq?after=0"
docker compose exec -T db psql -U flow -d flow -c \
 "SELECT workflow_id,seq,generation,heartbeats,outcome FROM flowline.attempts
  WHERE workflow_id=(SELECT id FROM flowline.workflows WHERE request_key='bad-json-01')
  ORDER BY seq,generation"
```

Expect three retries and then a dead attempt. The downstream step stays blocked. Query again if the workers are busy. Redriving the same malformed payload will fail again. Submit corrected input under a new key. Reserve redrive for a cause that has been resolved, such as lost workers.

## Operations

- Inspect `docker compose logs --tail=100 worker api` and `GET /v1/stats` if workflows stop advancing. A growing expired count can indicate worker outages or database contention.
- Scale workers with `docker compose up -d --scale worker=3`. Each process defaults to four execution slots and a pool ceiling of 16 database connections. Allow headroom for the API and proof run.
- `docker compose down` preserves the database volume. Only add `--volumes` to discard all local workflow data.
- The API listens on [127.0.0.1:8091](http://127.0.0.1:8091/healthz) on the host. Replace the sample credentials, add TLS, authorization by tenant and data lifecycle controls before any external exposure.

For process-level configuration, see [main.go](main.go). The API needs a 32–256 byte `API_TOKEN`. Workers accept `SLOTS=1..16`. Both require `DATABASE_URL` and must share `FLOW_SCHEMA` (default `flowline`). Set `LEASE_MS` consistently across workers (300–300,000 ms, default 5,000). These are process settings. Compose explicitly fixes the database URL and lease duration in [compose.yaml](compose.yaml).
