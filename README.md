# Platform Launchpad

[![Integration](https://github.com/BinaryBrilliance8/platform-launchpad/actions/workflows/ci.yml/badge.svg)](https://github.com/BinaryBrilliance8/platform-launchpad/actions/workflows/ci.yml)

Three independent services with runnable failure tests. Each directory contains a Compose project, design notes, source, tests and its own CI workflow for standalone use.

| Project | Run locally | Private hosted view | Evidence |
|---|---|---|---|
| [Inference Gateway](gateway/README.md) · Python, FastAPI, Redis | [Health](http://127.0.0.1:8086/healthz) · [Grafana](http://127.0.0.1:3006/d/inference/inference-gateway) | [Latency explorer](https://overlap-team-sessions-bb8.oakenreed1024.chatgpt.site/gateway) | [k6 sweep](gateway/SWEEP.md) · [Direct versus proxy](gateway/BENCHMARK.md) |
| [Flowline](workflow/README.md) · Go, PostgreSQL | [Health](http://127.0.0.1:8091/healthz) | [Worker failure walkthrough](https://overlap-team-sessions-bb8.oakenreed1024.chatgpt.site/workflow) | [SIGKILL and claim measurements](workflow/BENCHMARK.md) |
| [Overlap](product/README.md) · TypeScript, Next.js, PostgreSQL, Redis | [Scheduler](http://127.0.0.1:3099) | [Working scheduler](https://overlap-team-sessions-bb8.oakenreed1024.chatgpt.site) | [Concurrent vote samples](product/results/benchmark.json) |

## Start a project

Run `docker compose up --build --wait` inside `gateway`, `workflow` or `product`. Ports are loopback-only. All three stacks can coexist. For two queue workers add `--scale worker=2`. Use `docker compose down` in that directory to stop it. Each README has a first request and a separate verification path.

The inference fixture uses synthetic text and prices. No API key or GPU is needed. Production upstream settings are opt-in. Never direct synthetic load at a paid endpoint. Local demo keys, database passwords and anonymous Grafana access are unsuitable for public deployment.

## Reproduce

Use Python 3.11+ and Node 24. From the repository root run

```sh
python3 verify_all.py
```

The offline command checks measured gateway samples and hashes, seven steady loads, queue counts and throughput, race logs and 400 vote acknowledgments. It cannot reconstruct PostgreSQL's dispatch percentile from the summary alone.

```sh
python3 verify_all.py --live
```

The live command additionally needs Docker Compose v2, a POSIX shell, curl and free ports 8086, 9096, 3006, 8091 and 3099. It uses disposable project names, temporary copies and isolated volumes, runs k6 and dashboard checks, kills a worker, checks concurrent votes, stops Redis and verifies fallback. It removes its test stacks on exit. The complete seven-load sweep is separate so a smoke run stays practical. [Run the same release check on GitHub](https://github.com/BinaryBrilliance8/platform-launchpad/actions/workflows/reproduce.yml).

## Scope

The hosted URLs require site access. Overlap uses the same React components and scheduling rules with D1 and polling. The gateway and workflow pages present measurements and interactive explanations. Their backend services run in Docker and CI. No external inference provider, paid hosting, public user rollout or human adoption is represented by the test results.

AI-assisted implementation. All recorded performance numbers come from the linked harnesses. See the project design notes for consistency boundaries, overload behavior and open limitations.
