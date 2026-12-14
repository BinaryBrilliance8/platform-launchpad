"""Audit checked-in evidence offline. --live runs isolated Compose projects as well."""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
import tempfile

ROOT=Path(__file__).resolve().parent

def check(ok, reason):
    if not ok:
        raise ValueError(reason)

def data(path):
    return json.loads(path.read_bytes())

def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def workflow(path):
    r=data(path)
    n=r["load_workflows"]
    check(r["status"]=="passed" and r["killed_signal"]=="SIGKILL" and
          r["lost_then_retried_attempts"]==r["victim_workflows"]==1 and
          r["recovered_attempt_heartbeats"]>0, "worker failure injection")
    check(r["dead"]==r["dropped"]==r["duplicate_terminal_receipts"]==0 and
          r["verified_unique_receipts"]==n+1 and r["steps_completed"]==n*3+2,
          "terminal receipts")
    check(0<r["submit_seconds"]<=r["elapsed_seconds"] and
          0<=r["kill_to_reclaim_ms"]<=1000*r["elapsed_seconds"] and
          0<=r["p99_ready_to_claim_ms"]<=1000*r["elapsed_seconds"] and
          math.isclose(n/r["elapsed_seconds"],r["load_workflows_per_second"]), "workflow timing")
    print(f"Flowline {path.name}: {n+1} receipts, {n/r['elapsed_seconds']:.2f} workflows/s")

def audit():
    gate=ROOT/"gateway"
    report=subprocess.check_output([sys.executable,"audit.py","results/experiments/benchmark.json"],cwd=gate)
    check(report.decode().splitlines()==(gate/"BENCHMARK.md").read_text().splitlines(),"gateway report changed")
    sweep=gate/"results/sweep"
    meta=data(sweep/"run.json")
    check(meta["status"]=="passed" and meta["window_s"]==20, "sweep status")
    for name,expected in meta["source_sha256"].items():
        check(digest(gate/name)==expected,name)
    total=0
    for n in (1,4,8,16,32,48,64):
        m=data(sweep/f"vu-{n}.json")["metrics"]
        count=m["http_reqs"]["count"]
        check(m["checks"]["fails"]==m["http_req_failed"]["value"]==0 and
              m["checks"]["passes"]==count==m["iterations"]["count"]>0, f"k6 failure at {n}")
        check(m["vus_max"]["max"]==n and m["http_req_duration"]["p(99)"]>0,"invalid load")
        total+=count
    print(f"Gateway: report matches raw samples, {total:,} steady-load requests checked")
    for report,tests in [("baseline.json","baseline-tests.txt"),("benchmark.json","race-tests.txt")]:
        folder=ROOT/"workflow/results"
        workflow(folder/report)
        log=(folder/tests).read_text()
        check("SKIP" not in log and "FAIL" not in log and "\nPASS\n" in log,"race tests incomplete")
    for name,expected in data(ROOT/"workflow/results/source.json").items():
        check(digest(ROOT/"workflow"/name)==expected,name)
    subprocess.run(["node","tests/check.mjs"],cwd=ROOT/"product",check=True)
    print("Archived evidence checks passed. No containers started.")

def live():
    # Copy sources into a disposable directory so runs cannot overwrite the archive.
    # Assign private project names and remove only their disposable volumes.
    env={k:v for k,v in os.environ.items() if not k.startswith(("COMPOSE_","UPSTREAM_","GATEWAY_","ECONOMY_","QUALITY_","EMBEDDING_"))}
    # Never inherit a developer's service URL or API token. The queue and
    # scheduler use different loopback endpoints for the same variable.
    env.pop("BASE_URL", None)
    env.pop("API_TOKEN", None)
    settings={
        "gateway":dict(RATE="100000",BURST="100000"),
        "workflow":dict(BASE_URL="http://127.0.0.1:8091",JOBS="1000"),
        "product":dict(BASE_URL="http://127.0.0.1:3099",BENCH_ENV="Local Compose"),
    }
    with tempfile.TemporaryDirectory(prefix="launchpad-") as tmp:
        for name in ["gateway","workflow","product"]:
            target=Path(tmp)/name
            shutil.copytree(ROOT/name,target,ignore=shutil.ignore_patterns(".env*",".next","node_modules","dist",".git","results","__pycache__","flowline","*.log",".venv"))
            (target/"results").mkdir()
            def run(*args):
                subprocess.run(args,cwd=target,env={**env,**settings[name]},check=True)
            project=["docker","compose","-p","launchproof"+secrets.token_hex(6)]
            try:
                scale=["--scale","worker=2"] if name=="workflow" else []
                run(*project,"up","--build","--wait",*scale)
                if name=="gateway":
                    run(*project,"--profile","load","run","--rm","--no-deps","load")
                    run(sys.executable,"monitor_check.py")
                elif name=="workflow":
                    run("sh","proof/example.sh")
                    run(*project,"--profile","proof","run","--build","--rm","verify")
                    workflow(target/"results/benchmark.json")
                else:
                    for script in ("live","load","check"):
                        run("node","tests/"+script+".mjs")
                    run(*project,"stop","cache")
                    run("node","tests/outage.mjs")
            finally:
                run(*project,"down","--volumes","--remove-orphans")
    print("All isolated Compose tests passed.")

if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live",action="store_true",help="requires Docker Compose v2 and free service ports")
    args=parser.parse_args()
    audit()
    if args.live:
        live()
