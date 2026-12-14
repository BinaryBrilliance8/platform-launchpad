# Scheduling decisions

```mermaid
flowchart LR
  A[React calendar] -->|JSON, session cookie| B[Next route]
  B --> D[Poll rules]
  D -->|version guard| P[(PostgreSQL JSONB)]
  D -->|after commit| R[Redis Pub/Sub]
  R -->|invalidation| S[SSE clients]
  S -->|read latest poll| B
  H[Hosted React calendar] -->|signed-in account| W[Worker]
  W --> D
  D -->|hosted adapter| Q[(D1)]
```

The two runtimes use separate databases. A poll created locally does not exist on the hosted site. Local Next routes use the PostgreSQL and Redis branches. The Worker uses only D1 and periodic reads.

## One authoritative poll revision

The [domain handler](server/domain.ts) stores a small group poll as one versioned document. Each vote replaces only the authenticated participant's entry. The write predicate is `WHERE id = ? AND version = ?`. A lost race triggers a fresh read, reapplication and bounded randomized delay, up to 12 attempts. A duplicate vote with different JSON key ordering is a no-op. Simultaneous edits from two tabs of the same voter use last successful write wins.

Only the owner can confirm or reopen, and confirmation requires the revision the owner actually saw. The client must review newer responses after a 409. Voting against a closed poll is rejected. The UI ranks slots by free votes, then maybe votes, fewer busy votes and earliest instant. The owner makes the final choice.

One row gives an atomic snapshot, a simple invitation lookup and portable compare-and-swap. Rewriting the entire document amplifies writes on a hot poll. Limits of 48 slots and 100 participants bound this cost. At larger scale, partition responses by participant, serialize closing on the parent row and maintain a normalized membership index. The PostgreSQL implementation indexes participants with GIN. D1 scans JSON membership when listing recent polls, a trade-off for low-volume pilot use.

## Time, sync and outages

Each slot is a canonical UTC instant on a 15-minute boundary. The calendar presents 30-minute meetings and preserves instants while switching time zones. Tests cover DST gaps, repeated times, quarter-hour offsets and leap days. New polls accept future times up to 365 days away.

[Redis messages](server/node.ts) contain only a poll ID and version. Redis carries no durable votes. A committed update can outlive the publish attempt. Clients re-read when they open a stream or receive an invalidation and periodically refresh to recover missed notifications. On Redis loss, polling preserves progress. The API bounds active streams per process at 1,000, cleans up disconnected clients and closes backed-up readers. Storage failure yields a 503 with a correlation ID. Server logs omit poll bodies and cookies.

## Identity and exposure

Local access is capability-based. Only the identity digest is stored. The random browser cookie is HttpOnly and SameSite=Lax. Set `SECURE_COOKIE=1` behind a trusted HTTPS terminator. The Worker requires the identity supplied by the Sites ingress. Deploying that adapter on an arbitrary host that accepts spoofed headers is unsafe. Owner-only operations are checked server-side. The API caps request bodies at 16 KiB, rejects cross-site changes and never accepts a voter ID from the payload.

Invitees can see participant names, votes and pseudonymous IDs. The same participant ID can be correlated across polls. Link possession allows reading on the local stack, and the Site additionally enforces its access policy. Before wider use add invitation revocation, retention and deletion controls, per-account abuse limits, backups and a monitored error sink. Current monitoring uses structured errors and a readiness probe. No external analytics or Sentry project is configured.

## Tests by layer

- [Domain](tests/domain.test.ts) covers bounds, authorization, malformed input and idempotence.
- [SQLite](tests/store.test.ts) applies the real hosted migration against Node SQLite and forces optimistic-write conflicts. It cannot model all managed D1 behavior.
- [HTTP](tests/live.mjs) exercises separate sessions, voting, SSE, stale finalization, removal and reopening against Next.
- [Load](tests/load.mjs) records every acknowledgment and verifies final values. [Audit](tests/check.mjs) independently checks order, source digests and latency math.
- [Worker](tests/worker.mjs) checks the compiled Worker with an in-memory binding. Run `npm run worker && node tests/worker.mjs` in the complete bundle so both benchmark reports are available.
