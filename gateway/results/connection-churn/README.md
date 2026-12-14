# Connection reuse regression

The first steady sweep used the implementation from commit `acdff3b`. After clean runs at 1 and 4 virtual users the 8-user case failed the zero-error threshold. The raw k6 summaries in this directory are retained for diagnosis. At 8 virtual users, 9,101 responses passed and 62,648 checks failed. The resulting request rate includes fast rejections and is unusable as successful throughput.

The parser stopped at the SSE application terminator. That left HTTP bytes unread. A serial transport probe observed 20 different HTTP connections for 20 streamed requests. After consuming the bounded response through EOF, the same probe observed one connection for 20 streams. The probe establishes churn. The failure sample lacks per-status tracing, so the precise cause of every rejection remains unknown.

Run `python bench_reuse.py` from the gateway directory to exercise the TCP regression. The parser rejects data after the terminator and limits the final drain to 250 ms. A nonconforming provider that holds the body open will therefore produce an interrupted stream. The separate steady sweep uses the same fixture and load shape after this fix.
