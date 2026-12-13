"""Test real Redis, TCP and fixture streaming. Measure complete responses and first events."""
from __future__ import annotations

import argparse
import asyncio
from contextlib import contextmanager
import hashlib
import json
import math
import os
from pathlib import Path
import platform
import secrets
import socket
import subprocess
import sys
import time

import httpx
from edge.policy import Settings, digest
from edge.store import Store

ROOT = Path(__file__).resolve().parents[1]


def require(value, message):
    if not value:
        raise RuntimeError(message)


@contextmanager
def launch(module, variables, factory=False):
    sock = socket.socket()
    sock.bind(("127.0.0.1",0))
    url = f"http://127.0.0.1:{sock.getsockname()[1]}"
    cmd = [sys.executable, "-m", "uvicorn", module, "--fd", str(sock.fileno()),
           "--log-level","warning","--no-access-log","--no-proxy-headers"]
    if factory:
        cmd.append("--factory")
    process = subprocess.Popen(cmd, cwd=ROOT, env=variables, pass_fds=(sock.fileno(),))
    sock.close()
    try:
        with httpx.Client(timeout=.5, trust_env=False) as client:
            for _ in range(100):
                require(process.poll() is None, "server exited")
                try:
                    if client.get(url+"/healthz").status_code == 200:
                        break
                except httpx.HTTPError:
                    pass
                time.sleep(.05)
            else:
                raise TimeoutError("service startup")
        yield url
    finally:
        process.terminate()
        try:
            process.wait(timeout=8)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


def query(value, model="auto"):
    return {"model": model, "stream": True, "max_tokens":256, "temperature":0,
            "messages":[{"role":"user","content":value}]}


async def verify(redis_url, server, key):
    # Disposable random namespace, no flushes or wildcard deletes.
    tenant = secrets.token_hex(16)
    store = Store(Settings(keys=(key,),redis_url=redis_url, rate=.1, burst=4))
    try:
        limits = await asyncio.gather(*(store.allow(tenant) for _ in range(20)))
        require(limits.count(0)==4, "Redis limiter lost atomicity")
        for i in range(36):
            await store.put(tenant,str(i),{"i":i})
        require(len(await store.candidates(tenant))==32 and await store.get(tenant,"0") is None,
                "Redis retention bound")
    finally:
        await store.close()
    headers={"Authorization":"Bearer "+key}
    async with httpx.AsyncClient(base_url=server, trust_env=False) as client:
        url="/v1/chat/completions"
        require((await client.post(url,json={})).status_code==401,"auth missing")
        for text, expected in [("restart the service","miss"),("reboot the service","semantic"),
                               ("restart the service","exact")]:
            r=await client.post(url,headers={**headers,"X-Cache-Mode":"semantic"},json=query(text))
            require(r.status_code==200 and r.headers.get("x-cache")==expected and r.text.endswith("[DONE]\n\n"),
                    f"expected cache {expected}, got {r.status_code}, {r.headers.get('x-cache')}")
        r=await client.post(url,headers=headers,json=query("fixture failover"))
        require(r.headers.get("x-route")=="quality" and r.text.endswith("[DONE]\n\n"),"routing")
        r=await client.post(url,headers=headers,json=query("fixture cut","quality"))
        require("stream_interrupted" in r.text and "[DONE]" not in r.text,"partial failure")
    return ["redis_atomic_limiter","redis_eviction","authentication","exact","semantic","fallback","partial_failure"]


def stats(samples):
    items=sorted(samples)
    return {f"p{q}_ms":items[math.ceil(len(items)*q/100)-1]/1e6 for q in (50,95,99)}


async def trial(client, server, mode, key, n, lanes):
    direct=mode=="direct"
    url=server+"/v1/chat/completions"
    hits=0
    samples=[]
    headers={} if direct else {"Authorization":"Bearer "+key}
    hot={**headers,"X-Cache-Mode":"exact"}
    if mode=="mixed":
        r=await client.post(url,headers=hot,json=query("hot"))
        require(r.status_code==200 and r.headers["x-cache"]=="miss","cache priming")
    else:
        r=await client.post(url,headers=headers,json=query("warmup","fixture-small" if direct else "auto"))
        require(r.status_code==200,"warmup")

    async def lane(i):
        nonlocal hits
        for idx in range(i,n,lanes):
            repeat=idx%10<7
            data=query("hot" if repeat else f"unique {idx}", "fixture-small" if direct else "auto")
            if direct:
                data["stream_options"]={"include_usage":True}
            start=time.perf_counter_ns()
            async with client.stream("POST",url,headers=hot if repeat and mode=="mixed" else headers,
                                     json=data) as response:
                require(response.status_code==200,f"trial status {response.status_code}")
                hit=response.headers.get("x-cache")=="exact"
                require(hit==(mode=="mixed" and repeat),"unexpected hit or miss")
                first, done, parts, usage=None,False,[],None
                async for line in response.aiter_lines():
                    if not line.startswith("data: "):
                        continue
                    if line=="data: [DONE]":
                        done=True
                        break
                    event=json.loads(line[6:])
                    if event.get("choices"):
                        delta=event["choices"][0]["delta"].get("content","")
                        if delta and first is None:
                            first=time.perf_counter_ns()
                        parts.append(delta)
                    if event.get("usage"):
                        usage=event["usage"]["total_tokens"]
                finish=time.perf_counter_ns()
                require(done and first and "".join(parts)=="Fixture response" and
                        (usage is None if hit else usage==40),"wrong response")
            hits+=int(hit)
            samples.append([first-start,finish-start,int(hit)])
    start=time.perf_counter()
    await asyncio.gather(*(lane(i) for i in range(lanes)))
    elapsed=time.perf_counter()-start
    require(len(samples)==n,"sample count")
    return {"mode":mode,"requests":n,"elapsed_s":elapsed,"requests_s":n/elapsed,
            "first_text":stats([row[0] for row in samples]),"complete":stats([row[1] for row in samples]),
            "hits":hits,"cache_hit_rate":hits/n,"modeled_usd":(n-hits)*.000028,
            "modeled_token_savings_pct":100*hits/n,"samples_ns_first_complete_hit":samples}


async def experiment(args, fixture, proxy, key):
    checks=await verify(args.redis_url,proxy,key)
    results=[]
    async with httpx.AsyncClient(timeout=15, trust_env=False) as client:
        for mode in ("direct","proxy","mixed"):
            report=await trial(client,fixture if mode=="direct" else proxy,mode,key,args.requests,args.concurrency)
            results.append(report)
            print(mode,report["requests_s"],report["complete"],flush=True)
        metrics=await client.get(proxy+"/metrics",headers={"Authorization":"Bearer "+key})
        require(metrics.status_code==200 and "gateway_cache_total" in metrics.text,"metrics missing")
        (args.output/"metrics.prom").write_text(metrics.text)
    return {"status":"passed","checks":checks+["prometheus"],"trials":results,
            "delta_p99_ms":{k:results[1][k]["p99_ms"]-results[0][k]["p99_ms"] for k in ["first_text","complete"]},
            "environment":{"os":platform.platform(),"python":platform.python_version()},
            "concurrency":args.concurrency, "workload":"local synthetic SSE fixture, closed loop, no external provider",
            "pricing":"fixture 32+8 tokens, $0.50/$1.50 per million. Excludes priming and failed calls. No provider charges.",
            "source_sha256":{str(p.relative_to(ROOT)):hashlib.sha256(p.read_bytes()).hexdigest()
                             for d in ("edge","proof") for p in sorted((ROOT/d).glob("*.*"))
                             if p.suffix in (".py",".js")}}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--redis-url",default="redis://127.0.0.1:6379/0")
    parser.add_argument("--requests",type=int,default=1000)
    parser.add_argument("--concurrency",type=int,default=16)
    parser.add_argument("--k6")
    parser.add_argument("--output",type=Path,default=Path("results/local"))
    args=parser.parse_args()
    if not (1<=args.concurrency<=64 and args.concurrency<=args.requests<=50000):
        parser.error("concurrency 1..64 and requests concurrency..50000")
    args.output=args.output.resolve()
    args.output.mkdir(parents=True,exist_ok=True)
    path=args.output/"benchmark.json"
    path.write_text('{"status":"running"}\n')
    key=secrets.token_urlsafe(32)
    env=dict(PATH=os.environ["PATH"],PYTHONDONTWRITEBYTECODE="1",GATEWAY_KEYS=key,
             EMBEDDING_MODEL="fixture-embed",REDIS_URL=args.redis_url, RATE="100000",BURST="100000")
    try:
        with launch("proof.fixture:app",env) as fixture:
            env["UPSTREAM_URL"]=fixture+"/v1"
            with launch("edge.api:create",env,True) as proxy:
                report=asyncio.run(experiment(args,fixture,proxy,key))
                if args.k6:
                    summary=args.output/"k6.json"
                    subprocess.run([args.k6,"run","--quiet","--no-usage-report","--summary-export",str(summary),
                                    str(ROOT/"proof/load.js")],env=dict(env,GATEWAY_URL=proxy,GATEWAY_KEY=key),
                                    timeout=100,check=True)
                    report["k6"]="k6.json"
        path.write_text(json.dumps(report,separators=(",",":"))+"\n")
    except BaseException as exc:
        path.write_text(json.dumps({"status":"failed","error":type(exc).__name__})+"\n")
        raise


if __name__=="__main__":
    main()
