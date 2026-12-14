# Inference Gateway

A text-streaming HTTP gateway with per-key admission control, cost-aware routing,
bounded Redis caching and failover before the first SSE event. The included
provider returns deterministic text and synthetic token counts. It provides
repeatable tests without a paid API key or GPU.

## Measurements

[Seven steady loads](SWEEP.md) reached 1,047.02 requests/s at 8 virtual users. HTTP p99 was 10.66 ms there and 510.66 ms at 64 users. The table below covers separate shorter trials.

| Test | Requests/s | Full response p99 |
|---|---:|---:|
| Direct fixture, 16 clients | 1,575.46 | 11.786 ms |
| Uncached gateway, 16 clients | 504.34 | 74.947 ms |
| Gateway, 70% repeated requests | 1,453.22 | 18.702 ms |
| Separate k6 ramp, up to 24 users | 578.38 | 126.937 ms |

The direct and proxy trials each used 1,000 local requests. The k6 run
checked 8,098 responses. The repeated workload specified the hit ratio.
[Measured results](BENCHMARK.md) · [Raw timings](results/experiments/benchmark.json)
· [k6 summary](results/experiments/k6.json) · [Metrics sample](results/experiments/metrics.prom)

## Run locally

From this directory, with Docker Compose v2 installed, run

```sh
docker compose up --build -d --wait
curl -N --fail-with-body http://127.0.0.1:8086/v1/chat/completions \
  -H "Authorization: Bearer ${GATEWAY_KEY:-local-fixture-only-rotate-me-before-use}" \
  -H 'Content-Type: application/json' -H 'X-Cache-Mode: semantic' \
  -d '{"model":"auto","stream":true,"messages":[{"role":"user","content":"restart the service"}]}'
```

The default key is deliberately public for the loopback fixture. Repeat within
120 seconds using `reboot the service` to exercise the fixture synonym. Use
`curl -iN` to inspect `X-Cache` and `X-Route`. The demo embedding fixture maps
only that curated phrase pair to the same vector. The production adapter calls
an OpenAI-compatible embedding endpoint for semantic requests.

- [Gateway liveness](http://127.0.0.1:8086/healthz) checks the process.
- [Grafana](http://127.0.0.1:3006/d/inference/inference-gateway) shows requests,
  route outcomes, first-event p99, cache decisions, dependency errors and modeled
  token value. Wait two scrape intervals before reading rate panels.
- [Prometheus](http://127.0.0.1:9096/targets) shows scrape health.
- Stop with `docker compose down`.

## Request contract

Submit authenticated JSON to `POST /v1/chat/completions`. Accepted fields are
`model` (auto, economy or quality), `stream` (true), `messages` (1–32 text
objects with role system, user or assistant), `max_tokens` (1–2,048) and
`temperature` (0–2). The body cap is 64 KiB. Tool calls, multiple choices,
multimodal inputs and non-streaming output are outside the text contract.

Caching defaults to off. Set `X-Cache-Mode: exact` for deterministic single-user
prompts or `X-Cache-Mode: semantic` for a curated, low-risk prompt domain.
Multi-message requests, nonzero temperature and fallback results never populate
the cache. One key corresponds to a single trust boundary. Do not reuse it
across users who should not share answers.

HTTP 401 signals invalid authentication. A depleted bucket yields 429 with
`Retry-After`. Redis admission failures and exhausted routes return 503.
An interrupted response after the first event contains an SSE error and no
`[DONE]`. Discard incomplete output. Never concatenate a retry onto that prefix.

## Verification

Use Python 3.11+ and a running Redis instance for the TCP test. The unit suite
uses an in-memory store and HTTPX transport, without sockets. The live harness
launches and stops both HTTP servers itself. It uses random ephemeral tenants
and leaves only TTL-limited keys. On a machine with only Docker, start Redis
with `docker run --rm -d --name gateway-test-redis -p 127.0.0.1:6379:6379 redis:7.4-alpine`.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python -m unittest discover -s tests -v
.venv/bin/python -m proof.live --redis-url redis://127.0.0.1:6379/0 \
  --requests 1000 --concurrency 16 --output results/local --k6 k6
```

Omit `--k6 k6` if the executable is unavailable. For the equivalent k6-only
test against the Compose fixture, raise the demo limit during load testing.

```sh
RATE=100000 BURST=100000 docker compose up --build -d --wait
RATE=100000 BURST=100000 docker compose --profile load run --rm --no-deps load
docker compose down
```

Never run the load profile with a paid provider. The native harness hardwires
a local fixture and injects a separate random key. It writes `benchmark.json`,
`metrics.prom` and optionally `k6.json`. Raw per-request nanoseconds are in
`samples_ns_first_complete_hit`. See [DESIGN.md](DESIGN.md) for measurement scope.
A k6 ramp reports sustained observed throughput at that load. A saturation
throughput limit needs a separate arrival-rate sweep.

## Using a real provider

Set a unique, high-entropy `GATEWAY_KEY`, a trusted HTTPS `UPSTREAM_URL`
ending in `/v1`, an `UPSTREAM_KEY` and the provider's `ECONOMY_MODEL` and
`QUALITY_MODEL` in the environment before starting Compose. Set
`EMBEDDING_MODEL` to the provider's embedding model or explicitly set it to
an empty string to disable semantic reuse. Set each route's
`ECONOMY_INPUT_USD_M`, `ECONOMY_OUTPUT_USD_M`, `QUALITY_INPUT_USD_M` and
`QUALITY_OUTPUT_USD_M` in USD per million tokens. Use trusted secret injection,
TLS termination and private Redis before widening access. Rotate demo keys
and disable anonymous monitoring access outside the local demo.

The provider must accept `stream_options.include_usage`, the configured model
IDs and the supported text-only request shape. Real model quality, cost,
embedding precision and internet latency require separate evaluation. No
external inference spend is necessary for the test workloads.

## Recompute from raw timings

After a successful local run, execute `python3 audit.py results/local/benchmark.json`.
The standard-library checker validates source hashes, sample ordering constraints,
nearest-rank percentiles, throughput, hit counts and modeled token arithmetic.
It also checks the companion k6 summary when present.
