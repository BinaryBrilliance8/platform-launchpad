# Local fixture benchmark

Each trial ran 1,000 requests with 16 concurrent lanes.
Times are measured at the client, including HTTP transfer. The deterministic
provider emits two content chunks. All complete-response checks passed.

| Trial | Requests/s | First text p99 ms | Complete p99 ms | Cache hits | Modeled USD |
|---|---:|---:|---:|---:|---:|
| direct | 1575.46 | 9.214 | 11.786 | 0 | 0.028000 |
| proxy | 504.34 | 72.080 | 74.947 | 0 | 0.028000 |
| mixed | 1453.22 | 15.814 | 18.702 | 700 | 0.008400 |

Proxy minus direct p99 is +62.865 ms for first text and
+63.161 ms for complete responses. This compares separate
trial percentiles. One run cannot isolate proxy overhead from scheduling noise.

The mixed workload deliberately repeats 70.0% of requests. This is a constructed hit rate.
The avoided amount assumes identical token usage for every request and excludes
priming, embeddings, infrastructure and failed attempts. No provider charges occurred.

The k6 ramp recorded 8,098 requests at 578.38 requests/s
with p99 HTTP duration of 126.937 ms.
The ramp measures observed traffic at up to 24 virtual users. It does not find saturation.
