# Flowline design

## Scope

A workflow is a linear chain of bounded string transformations. Independent processes can run different workflows in parallel. Only one step per workflow is eligible at a time. Client requests carry data and an operation name from a fixed list. Workers never execute user-provided code.

```mermaid
flowchart LR
  client[HTTP client] --> api[Go API]
  api -->|Submit or read| db[(PostgreSQL)]
  workerA[Worker A] -->|Claim, renew, finish| db
  workerB[Worker B] -->|Claim or recover| db
  db --> wf[workflows]
  db --> steps[steps]
  db --> log[attempts]
  db --> receipts[receipts]
```

PostgreSQL holds every durable transition. This removes the dual-write problem of updating a separate broker and database, at the cost of database round trips for polling, claims, heartbeats and completion. HTTP handles submission and inspection. Workers use pgx directly, avoiding a separate RPC coordinator and requiring trusted database access.

## State and invariants

| Record | Identity | Responsibility |
| --- | --- | --- |
| `workflows` | ID, unique request key | Submission digest, aggregate state, start and finish times |
| `steps` | Workflow ID and sequence | Input, operation, availability, lease, generation, retry counter and error |
| `attempts` | Workflow ID, sequence and generation | Owner, eligibility and claim times, heartbeat count and outcome |
| `receipts` | Workflow ID | One terminal value for a successful workflow |

```text
blocked ── predecessor commits ──► ready ── claim ──► leased
                                      ▲               │
                                      │               ├─ success ──► done
                                      └─ retry delay ─┤
                                                      ├─ expiry with budget ──► leased, generation + 1
                                                      └─ budget exhausted ──► dead
dead ── operator redrive ──► ready, budget reset, generation preserved
```

1. **Admission.** [api.go](api.go) parses a bounded document with explicit field names and rejects duplicate keys. [Submit](store.go) hashes the re-encoded typed plan with SHA-256. JSON whitespace, object member order and omitted versus zero `work_ms` do not change the digest. The unique request key arbitrates concurrent inserts. On conflict the transaction reads the existing digest, returns the original ID for an equivalent plan and rejects a conflicting plan. The workflow row and all step rows commit together. Step zero starts ready. All later steps start blocked.
2. **Claim.** A single SQL statement selects one eligible row using `FOR UPDATE SKIP LOCKED`, increases generation and attempt count, stores an owner and deadline, and logs the attempt. An expired lease with budget left takes precedence over fresh work. The previous generation gets outcome `lost` during reclaim. The worker performs the transformation after releasing the database lock. This keeps long operations out of transactions and allows overlapping execution after a stall.
3. **Renewal.** During simulated work a worker renews every third of the lease duration. Both renewal and completion check the workflow, sequence, owner, generation, leased state and an unexpired deadline in the SQL mutation. A zero-row mutation returns `ErrFenced`. The monotonically increasing generation distinguishes attempts even when the same worker slot reclaims the same task. PostgreSQL timestamps avoid comparing clocks across hosts. A database time jump can still lengthen or shorten effective leases.
4. **Publication.** [Finish](store.go) verifies the fence, closes the attempt and advances the chain in one transaction. A successful intermediate step supplies its output to the next blocked step. The last step inserts a receipt and marks the workflow done. A transaction failure rolls back all these updates. If a commit acknowledgement is lost, the committed state determines the next action. An expired older attempt cannot release a second successor.
5. **Retry and exhaustion.** An operation error releases the step with a delay of 100, 200 or 400 ms after the first three failures. The fourth failure marks both step and workflow dead. Crashes consume the same attempt budget and become eligible at lease expiry. A worker's first slot periodically reaps up to 32 expired final attempts between jobs. This prevents a permanent lease when the last permitted attempt crashes. Without workers, recovery and reaping stop.
6. **Redrive.** Only a dead step can restart. Redrive clears its error and attempt count, preserves previous generations and returns the workflow to running in one transaction. Completed predecessors remain done. No payload changes are allowed. A repeated redrive after a new failure cycle can start another cycle, so inspect state after a timeout.

[Schema constraints](schema.sql) enforce primary keys, valid state names and required ready inputs. The code enforces chain ordering and valid transitions. Direct database writers could violate the protocol. The database role is part of the trust boundary.

## Failure boundary

A worker can finish local computation and die before committing. Another process will compute the same result again. This is safe for the included pure transformations. For a remote side effect, write an outbox entry in the completion transaction, use a stable key derived from workflow ID and step sequence, and require the remote system to deduplicate that key. Generation numbers change on retry and cannot serve as stable effect identities. A unique receipt alone cannot prevent duplicate remote requests.

On SIGTERM the worker stops polling and lets already claimed attempts run with individual 15-second timeouts. Compose allows 25 seconds for shutdown. SIGKILL bypasses cleanup, leaving the lease to expire. [worker.go](worker.go) polls after 20 ms on an empty queue or waits 300 ms after a claim error. The idle delay trades latency for PostgreSQL load. Reaper timing also depends on the first slot's current work.

## Measurement contract

[bench.go](bench.go) uses a disposable schema, a TCP loopback HTTP server, and a PostgreSQL connection pool per process. It submits a two-step victim with 1,800 ms of simulated work on the first step and a 900 ms lease. A duplicate submission must return the original ID. After observing a heartbeat, it launches two four-slot workers in addition to the single-slot victim. Eight closed-loop clients submit N three-step plans (`trim → lower → sha256`). Each lane pauses after its first accepted workflow. The harness checks that generation one is still leased, samples database time, sends SIGKILL to its child and releases the lanes.

| Report field | Definition |
| --- | --- |
| `submit_seconds` | Go elapsed time from the start of concurrent load through the last admission, including the kill barrier |
| `elapsed_seconds` | Same start through observing zero running workflows, including the victim's recovery. Excludes initial setup and final result validation |
| `load_workflows_per_second` | N divided by `elapsed_seconds`. Excludes the victim from the numerator but waits for it to finish |
| `p99_ready_to_claim_ms` | PostgreSQL discrete 99th percentile of `claimed_at − available_at` for first-generation attempts across all 3N load steps. Availability can precede transaction commit |
| `kill_to_reclaim_ms` | Database time at the generation-two claim minus the database sample just before the kill. Includes time to deliver the signal and residual lease. A single observation |
| `lost_then_retried_attempts` | Number of attempts marked lost. Exactly one must be reclaimed and the replacement must renew at least once |
| `verified_unique_receipts` | N + 1 expected outputs, compared by request key and exact result. Missing, duplicate and dead counts must all be zero |

These timings describe one bounded workload. They do not estimate maximum sustainable throughput, HTTP response p99, cross-host latency or a recovery percentile. At small N the 1,800 ms replay can dominate the denominator. Keep the raw JSON, revision, database version and runner resources together when comparing trials. Reproduce with the [README command](README.md#kill-a-worker-and-verify-recovery).

## Scaling and operational limits

- **Hot queue.** Partial indexes cover ready and leased rows. An ordered expired-lease lookup runs first. Only if it finds no unlocked match does the statement consider ready work, ordered by availability. This lets PostgreSQL use each partial index independently. Locked rows and dead index tuples can still increase scan costs. Inspect `EXPLAIN (ANALYZE, BUFFERS)` on a disposable database with real backlog before increasing worker count. Frequent recoveries can starve new work. SKIP LOCKED cannot guarantee FIFO.
- **Connections.** A process can open 16 PostgreSQL connections. Budget API, worker, maintenance and verification pools against the server limit. The API caps concurrent handlers at 128 and returns 503 under overload. Shorter leases speed recovery and increase heartbeat traffic and false takeovers during database stalls.
- **Storage.** Step inputs and attempt history persist. There is no automatic retention policy. Deleting old workflow keys also removes their replay protection. Plan an explicit deduplication horizon and isolate stored payloads before accepting sensitive data.
- **Resilience.** This deployment has one PostgreSQL instance, static bearer authentication, and a single shared queue. It does not implement database failover, per-tenant fairness, durable external effects or arbitrary workflow graphs. Schema bootstrapping uses a transaction advisory lock and a version marker installed in the same transaction as the tables. Joining workers skip bootstrap DDL to avoid taking conflicting index locks during writes. Upgrade existing installations with versioned migrations when changing schema.

[Tests](main_test.go) race concurrent admissions and claims, fence stale owners across expiry and redrive, force final-attempt expiry, verify delayed retries and check that a poisoned parent leaves its successor blocked. The independent process-kill proof complements those controlled database tests.
