# Overlap

Find a 30-minute meeting time across time zones. An organizer selects candidate times and shares an invitation. Participants mark **Free**, **Maybe** or **Busy**. The organizer can confirm a suggested time or reopen voting. No mock users are preloaded.

## Start

```sh
docker compose up --build --wait
```

Open [localhost:3099](http://127.0.0.1:3099). Save a poll and paste the invitation into a separate browser profile. A new tab in the same profile shares an identity. Watch votes change in the original browser. The Compose ports are loopback only. Opening a localhost link on another machine won't connect to the organizer's machine.

- The full stack runs Next.js, PostgreSQL 16, Redis 7.4 and SSE. The app uses an HttpOnly session cookie. Losing the cookie loses control of polls created with it.
- The private hosted version runs the same React client and decision logic on a Worker with D1, account identity and polling. Each visitor needs site access. Opening a link does not grant that access.
- Participants can see names and responses. Treat invitations as private. Use non-sensitive data for the pilot.

## Verify

With Node 24 and the Compose services running, execute the following from this directory. The live and load scripts use Node's built-in HTTP client. The load script creates a test poll and replaces the local benchmark record. Copy the original first if you want to retain it.

```sh
node tests/live.mjs
node tests/load.mjs
node tests/check.mjs
```

The container build runs unit tests, TypeScript and the Next production build. To repeat those checks without Docker use `npm ci && npm test && npm run check && npm run build`. The CI outage test stops the disposable Redis container and verifies that reads and writes still work. Run `docker compose down` to stop the stack and keep the poll database.

## Evidence

[Raw measurements](results/benchmark.json) · [Measurement run](https://github.com/BinaryBrilliance8/platform-launchpad/actions/runs/49233134921) · [Design and limitations](DESIGN.md)

| Single hot poll, 8 independent sessions | Result |
|---|---:|
| Successful vote updates | 400 / 400 |
| Requests requiring a client retry | 0 |
| Final version and retained participants | 401 and 8 |
| Acknowledged updates/s | 248.60 |
| p50 / p95 / p99 including retries | 18.79 / 88.54 / 213.66 ms |

One 1.61-second closed-loop run on a hosted Linux runner. Each client alternated responses 50 times. The checker recomputes latency ranks, hashes, actor order and all 400 consecutive revisions. Contention can cause internal retries even when no HTTP 409 reaches a client. This short correctness test excludes browser rendering and SSE observers. It establishes neither capacity nor adoption.

## Pilot

Choose one recurring meeting with a willing group. Ask each invitee to vote independently. Record the number of distinct participants, time to confirmation, any missed updates and whether the group chooses to use it again. Ask permission before collecting feedback. Treat scripted sessions separately from human participants.
