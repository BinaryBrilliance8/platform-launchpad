# Claim path comparison

Two separate CI runs used the same Go 1.25.14 binary toolchain, PostgreSQL 16.16, two reported logical CPUs, 8 clients, 8 surviving slots, 900 ms leases, 1,000 three-step workflows and a separate two-step victim.

| Measure | [Combined sort](https://github.com/BinaryBrilliance8/platform-launchpad/actions/runs/49233134921) | [Ordered probes](https://github.com/BinaryBrilliance8/platform-launchpad/actions/runs/49233686666) |
|---|---:|---:|
| Load workflows/s including drain | 113.86 | 291.58 |
| Ready to claim p99, ms | 2,606.174 | 1,071.942 |
| Kill to replacement claim, ms | 817.344 | 830.031 |
| Total elapsed, s | 8.783 | 3.430 |
| Unique terminal receipts | 1,001 | 1,001 |
| Lost attempts reclaimed | 1 | 1 |
| Missing / duplicate receipts | 0 / 0 | 0 / 0 |

[Baseline JSON](results/baseline.json) · [Current JSON](results/benchmark.json) · [Race tests](results/race-tests.txt) · [Source hashes](results/source.json)

The first query considered new and expired work together, using a computed priority and timestamp order. The second looks for a reclaimable lease first and queries available work only if that lookup is empty. Both probes order by the existing partial index keys. A regression test holds an independent row lock while another worker takes a different job.

The measurements are individual runs on separate GitHub-hosted machines. Runner variability and cache state are uncontrolled. Reclaim time increased slightly. The benchmark supplies one recovery observation per run, so there is no recovery percentile. Dispatch p99 covers 3,000 first-generation load steps, excludes the victim and includes backlog time. It is not the time spent executing one SQL statement. Eight producers admit work faster than eight workers drain it.

## Failure record

[The first attempt](https://github.com/BinaryBrilliance8/platform-launchpad/actions/runs/49161454708) passed seven tests but failed admission with HTTP 503 at the start of load. It produced no successful report. The startup code reran index DDL on an active queue. That can take locks conflicting with producers. A transactional schema marker now prevents joining workers from repeating DDL. The new startup test holds row-exclusive locks while opening another worker. The initial error response did not preserve the SQLSTATE, so the specific database error in that first attempt is unknown. The server now records sanitized error types or SQLSTATE.
