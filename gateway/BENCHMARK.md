# Local fixture benchmark

Each trial ran 1,000 requests with 16 concurrent lanes.
Times are measured at the client, including HTTP transfer. The deterministic
provider emits two content chunks. All complete-response checks passed.

| Trial | Requests/s | First text p99 ms | Complete p99 ms | Cache hits | Modeled USD |
|---|---:|---:|---:|---:|---:|
| direct | 1613.84 | 9.024 | 11.979 | 0 | 0.028000 |
| proxy | 925.22 | 16.882 | 19.896 | 0 | 0.028000 |
| mixed | 1525.12 | 14.141 | 17.230 | 700 | 0.008400 |

Proxy minus direct p99 is +7.858 ms for first text and
+7.917 ms for complete responses. This compares separate
trial percentiles. One run cannot isolate proxy overhead from scheduling noise.

The mixed workload deliberately repeats 70.0% of requests. This is a constructed hit rate.
The avoided amount assumes identical token usage for every request and excludes
priming, embeddings, infrastructure and failed attempts. No provider charges occurred.

The k6 ramp recorded 11,599 requests at 827.88 requests/s
with p99 HTTP duration of 24.075 ms.
The ramp measures observed traffic at up to 24 virtual users. It does not find saturation.
