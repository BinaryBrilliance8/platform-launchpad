# Inference Gateway design

```text
HTTP client ── auth + process capacity ── Redis token bucket
                                              │
                               validate JSON and route cost
                                              │
                   Redis exact key ── optional embedding + cosine search
                           │ hit                       │ miss
                           │               candidate model circuit
                           │                ├─ retry before first data
                           │                └─ next eligible model
                           │                           │
                           │            first valid text-protocol event
                           │                           │
                           └──────── SSE client ◀──── stream with backpressure
                                                       │
                                          completed response only → Redis
```

## Invariants and trade-offs

1. **Capacity has two dimensions.** A process admits at most 64 active
   exchanges including streaming duration. A Redis Lua script atomically
   refills and spends a per-key request token using server time, default 10/s
   with burst 24. This limits cross-replica request volume at the cost of a
   Redis round trip. Redis failure rejects new chat requests. A cache failure
   after admission falls through to a model. The limiter never promises token
   billing or a global cap on active connections.
2. **Auto routing minimizes a bounded estimate.** Routes must accommodate
   input bytes plus per-message overhead and requested maximum output tokens.
   Sort by `(estimated_input * input_price + max_tokens * output_price) / 1e6`.
   The conservative byte proxy can reject a request that a tokenizer would
   accept. Explicitly pinned models never downgrade. Both configured model
   aliases share one trusted provider base URL, so a provider-wide outage
   remains a common failure domain.
3. **Commit only once.** The app validates the first SSE JSON event before
   sending HTTP 200. A role-only initial event already commits the response.
   Retryable failures get at most two attempts per eligible route with 15–45 ms
   jitter before the second attempt. Three consecutive failures open a local
   circuit for 10 seconds. One half-open probe can resume the route. Older
   asynchronous results cannot close a newer circuit generation. Provider input
   rejections (400/413/422) stop immediately. The five-second first-event timer
   and 60-second overall exchange timer bound waiting. Only one data line per
   SSE event is supported, with a 256 KiB decoded upstream cap. Client disconnect
   cancels the provider read. Backpressure flows through awaited ASGI sends.
   Once committed, errors terminate the prefix with an error event. No second
   model is spliced in. An upstream retry can still incur provider charges.
4. **Cache identity includes the trust boundary.** The outer Redis namespace
   hashes the gateway key. An inner digest binds provider URL, route, actual
   model, embedding model, mode, requested alias and token cap. Eligibility
   fixes the role, temperature and message count. Only terminal `stop` with
   valid `[DONE]` on the primary route is cached. Redis hash and expiry index
   share a cluster slot. An atomic script bounds each tenant to the 32 latest
   inserts, expires entries by Redis clock and evicts the oldest on overflow.
   Each serialized entry is at most 128 KiB. Exact read uses a hash lookup.
   Semantic misses scan at most 32 normalized vectors of up to 4,096 dimensions.
   Redis must be trusted because cached responses and vectors can be sensitive.
   No raw prompts or bearer keys are cache keys or metric labels.
5. **Semantic equivalence is a product decision.** The default cosine threshold
   of 0.98 is an illustrative starting point. Embeddings can conflate negation,
   quantities and identifiers. Restrict use to curated low-risk prompts, keep
   caching off for personal data, and evaluate false matches on held-out pairs
   before enabling real model reuse. The deterministic fixture tests routing
   and mathematical comparisons only. Long-tail quality has not been measured.

## Verification and interpretation

`proof.live` checks 20 simultaneous Redis admissions at burst four, bounded
eviction, unauthorized requests, an alias cache hit, exact reuse, pre-stream
fallback and a broken stream after a valid prefix. It then measures three
sequential closed-loop trials with an identical fixture. Direct goes to the
provider, proxy disables caching and mixed primes a single hot key before
70% repeated exact requests and 30% cache-bypassing unique requests.
Every request must produce the expected text and terminal marker. Cache
decisions are checked individually. Warm-up and priming are outside timings.

First-text latency starts before encoding on the client and ends at the first
nonempty delta. Completion ends at the terminal SSE marker. Percentiles use
nearest rank. The reported proxy delta subtracts two independently estimated
p99 values. It is not a percentile of paired per-request overhead. OS cache,
event-loop scheduling and closed-loop backpressure affect the measurements.
The separate k6 ramp reaches 24 concurrent VUs and checks completion for every
request. It measures full response HTTP duration, not first-token latency.

Per fixture call, 32 input tokens at $0.50/M and eight generated tokens at
$1.50/M give $0.000028 of modeled value. Modeled savings compare an uncached
request mix to successful exact hits under that assumed price. They exclude
prime calls, retries, embeddings and infrastructure. They are neither invoices
nor evidence of user demand. The live cost counter omits calls without final
provider usage. A semantic hit estimates avoided spend using the original
cached response's token counts. The data plane retains no billing ledger.
Postgres would add an unnecessary write dependency until durable accounting
or another transactional workflow is required.
