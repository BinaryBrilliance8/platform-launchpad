"""Check the benchmark's source hashes and arithmetic, then print a Markdown report."""
import argparse
import hashlib
import json
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def require(condition, detail):
    if not condition:
        raise ValueError(detail)


def audit(path):
    data = json.loads(path.read_bytes())
    require(data["status"] == "passed", "no complete run")
    expected = {str(p.relative_to(ROOT)): hashlib.sha256(p.read_bytes()).hexdigest()
                for d in ("edge", "proof") for p in (ROOT / d).glob("*.*")
                if p.suffix in (".py", ".js")}
    require(expected == data["source_sha256"], "measurement sources have changed")
    rows = data["trials"]
    require([r["mode"] for r in rows] == ["direct", "proxy", "mixed"], "trial order")
    require(len({r["requests"] for r in rows}) == 1, "different workloads")
    lines = [
        "# Local fixture benchmark", "",
        f"Each trial ran {rows[0]['requests']:,} requests with {data['concurrency']} concurrent lanes.",
        "Times are measured at the client, including HTTP transfer. The deterministic",
        "provider emits two content chunks. All complete-response checks passed.", "",
        "| Trial | Requests/s | First text p99 ms | Complete p99 ms | Cache hits | Modeled USD |",
        "|---|---:|---:|---:|---:|---:|"
    ]
    for row in rows:
        samples = row["samples_ns_first_complete_hit"]
        count = len(samples)
        require(count == row["requests"] and count > 0, "request count mismatch")
        require(all(0 < f <= end and hit in (0, 1) for f, end, hit in samples), "sample format")
        hits = sum(s[2] for s in samples)
        require(hits == row["hits"] == (sum(i % 10 < 7 for i in range(count))
                                        if row["mode"] == "mixed" else 0), "hit count")
        require(math.isclose(count / row["elapsed_s"], row["requests_s"]), "throughput")
        require(math.isclose(hits / count, row["cache_hit_rate"]), "hit fraction")
        require(math.isclose(100 * hits / count, row["modeled_token_savings_pct"]), "savings")
        require(math.isclose((count - hits) * (32 * .5 + 8 * 1.5) / 1e6, row["modeled_usd"]), "token value")
        for index, field in enumerate(("first_text", "complete")):
            times = sorted(s[index] for s in samples)
            for q in (50, 95, 99):
                require(times[(q * count - 1) // 100] / 1e6 == row[field][f"p{q}_ms"], "timing")
        lines.append(f"| {row['mode']} | {row['requests_s']:.2f} | {row['first_text']['p99_ms']:.3f} | "
                     f"{row['complete']['p99_ms']:.3f} | {hits} | {row['modeled_usd']:.6f} |")
    for kind in ("first_text", "complete"):
        require(math.isclose(rows[1][kind]["p99_ms"] - rows[0][kind]["p99_ms"],
                             data["delta_p99_ms"][kind]), "delta")
    lines += ["", f"Proxy minus direct p99 is {data['delta_p99_ms']['first_text']:+.3f} ms for first text and",
              f"{data['delta_p99_ms']['complete']:+.3f} ms for complete responses. This compares separate",
              "trial percentiles. One run cannot isolate proxy overhead from scheduling noise.", "",
              f"The mixed workload deliberately repeats {rows[-1]['cache_hit_rate']:.1%} of requests. "
              "This is a constructed hit rate.",
              "The avoided amount assumes identical token usage for every request and excludes",
              "priming, embeddings, infrastructure and failed attempts. No provider charges occurred."]
    if data.get("k6"):
        metrics = json.loads((path.parent / "k6.json").read_bytes())["metrics"]
        require(metrics["checks"]["fails"] == 0 and metrics["checks"]["passes"] > 0, "k6 checks")
        lines += ["", f"The k6 ramp recorded {metrics['http_reqs']['count']:,} requests "
                  f"at {metrics['http_reqs']['rate']:.2f} requests/s",
                  f"with p99 HTTP duration of {metrics['http_req_duration']['p(99)']:.3f} ms.",
                  "The ramp measures observed traffic at up to 24 virtual users. It does not find saturation."]
    return "\n".join(lines)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path", type=Path, nargs="?", default=Path("results/local/benchmark.json"))
    print(audit(parser.parse_args().path))
