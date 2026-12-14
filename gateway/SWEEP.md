# Steady load and the concurrency limit

The local fixture, gateway, Redis 7.4.2 and k6 shared an Apple M5 Pro Mac with 24 GB of memory. Each case ran for 20 seconds with a fixed number of virtual users and no intentional think time. The seven cases ran in ascending order. Caching was disabled. The admission limits were raised to isolate the stream path. Each k6 check parses the response text and verifies the final SSE marker.

| Virtual users | Requests | Requests/s | HTTP p50 ms | p95 ms | p99 ms |
|---:|---:|---:|---:|---:|---:|
| 1 | 3,668 | 183.34 | 5.19 | 6.09 | 6.95 |
| 4 | 15,308 | 765.24 | 4.67 | 7.63 | 12.09 |
| 8 | 20,946 | 1047.02 | 7.40 | 8.82 | 10.66 |
| 16 | 13,231 | 661.00 | 21.47 | 43.01 | 58.35 |
| 32 | 11,009 | 549.42 | 46.10 | 136.85 | 196.18 |
| 48 | 9,865 | 491.77 | 74.88 | 244.34 | 363.90 |
| 64 | 9,568 | 476.10 | 103.35 | 337.90 | 510.66 |

All 83,595 requests passed. Eight users gave the highest rate observed in this grid. At 64 users p99 exceeded 500 ms and throughput declined. Pending requests occupy a virtual user in a closed-loop test. This suppresses new arrivals as latency increases. No claim of a universal maximum, external model capacity or open-loop SLO follows from this sweep. Investigate connection pool scheduling and event loop contention with profiling before raising concurrency.

[Raw k6 summaries and source digests](results/sweep) · [Earlier failed sweep](results/connection-churn/README.md)

With the Python dependencies, k6 and an isolated Redis running locally, run these commands from the gateway directory.

```sh
python bench_reuse.py
python sweep.py --redis-url redis://127.0.0.1:6379/0 --k6 k6
python sweep.py --audit --output results/local/sweep
```

The sweep launches a new loopback provider and gateway. Its models are deterministic fixtures. The proxy/direct comparison uses another client, a shorter sample window and a different concurrency of 16. For those trials use the [separate report](BENCHMARK.md).
