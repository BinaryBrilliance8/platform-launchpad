"""Closed-loop k6 sweep. Only sends to a freshly launched loopback gateway."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import secrets
import subprocess
from proof.live import ROOT, launch, require

LANES = [1, 4, 8, 16, 32, 48, 64]
def sources():
    paths = [Path(__file__), ROOT / "bench/steady.js", ROOT / "requirements.txt"]
    for sub in ("edge", "proof"):
        paths.extend(sorted((ROOT / sub).glob("*.py")))
    return {str(f.resolve().relative_to(ROOT)): hashlib.sha256(f.read_bytes()).hexdigest() for f in paths}

def audit(out):
    meta = json.loads((out/"run.json").read_text())
    require(meta['source_sha256']==sources() and meta["status"]=="passed", "sweep is stale")
    print("| Virtual users | Requests | Requests/s | HTTP p50 ms | p95 ms | p99 ms |")
    print("|---:|---:|---:|---:|---:|---:|")
    for n in LANES:
        metrics=json.loads((out/f"vu-{n}.json").read_text())["metrics"]
        req=metrics["http_reqs"]
        check=metrics["checks"]
        require(check["fails"]==metrics["http_req_failed"]["value"]==0 and
                check["passes"]==req["count"]==metrics["iterations"]["count"]>0,
                f"bad stream at {n}")
        times=metrics["http_req_duration"]
        print(f"| {n} | {req['count']:,} | {req['rate']:.2f} | {times['med']:.2f} | "
              f"{times['p(95)']:.2f} | {times['p(99)']:.2f} |")

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--output",type=Path,default=Path("results/local/sweep"))
    p.add_argument("--redis-url",default="redis://127.0.0.1:6379/0")
    p.add_argument("--k6",default="k6")
    p.add_argument("--audit",action="store_true")
    args=p.parse_args()
    out=args.output
    if args.audit:
        audit(out)
        return
    out.mkdir(parents=True,exist_ok=True)
    record=out/"run.json"
    record.write_text('{"status":"running"}')
    key=secrets.token_urlsafe(32)
    info=dict(os=platform.system(),arch=platform.machine(),python=platform.python_version(),
              k6=subprocess.check_output([args.k6,"version"],text=True).strip(),
              window_s=20,cache="off",source_sha256=sources())
    env=dict(PATH=os.environ["PATH"],GATEWAY_KEYS=key,REDIS_URL=args.redis_url,
             RATE="100000",BURST="100000",PYTHONDONTWRITEBYTECODE="1")
    with launch("proof.fixture:app",env) as provider:
        env['UPSTREAM_URL']=provider+"/v1"
        with launch("edge.api:create",env,True) as proxy:
            for count in LANES:
                print("Testing",count,"virtual users",flush=True)
                subprocess.run([args.k6,"run","--quiet","--no-usage-report","--summary-export",
                                str(out/f"vu-{count}.json"),str(ROOT/"bench/steady.js")],
                                env=dict(env,GATEWAY_URL=proxy,GATEWAY_KEY=key,LANES=str(count),
                                         WINDOW=str(info["window_s"])+"s"),
                                check=True, timeout=65, stdout=subprocess.DEVNULL)
    record.write_text(json.dumps(dict(info,status="passed"),indent=2)+"\n")
    audit(out)

if __name__=="__main__":
    main()
