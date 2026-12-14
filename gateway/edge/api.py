"""Bounded, text-only OpenAI-compatible streaming proxy."""
from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager, suppress
import hmac
import json
import random
import time
import uuid

import httpx
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, Response
from prometheus_client import CollectorRegistry, Counter, Histogram, generate_latest, CONTENT_TYPE_LATEST
from redis.exceptions import RedisError

from .policy import Breaker, Chat, Settings, digest, nearest, routes, unit_vector
from .store import Store

MAX_BODY = 65536
MAX_OUTPUT = 256 * 1024
DONE = b"data: [DONE]\n\n"


def problem(status, reason, **headers):
    return JSONResponse({"error": {"code": reason}}, status_code=status, headers=headers)


def encode(data):
    return b"data: " + json.dumps(data, ensure_ascii=False, allow_nan=False,
                                  separators=(",", ":")).encode() + b"\n\n"


def strict(pairs):
    obj = {}
    for field, value in pairs:
        if field in obj:
            raise ValueError("duplicate field")
        obj[field] = value
    return obj


def reject(_):
    raise ValueError("nonfinite JSON")


class Telemetry:
    def __init__(self):
        self.registry = CollectorRegistry()

        def metric(kind, name, doc, *labels):
            return kind("gateway_" + name, doc, labels, registry=self.registry)

        self.requests = metric(Counter, "requests", "HTTP outcomes", "status")
        self.cache = metric(Counter, "cache", "Cache decisions", "result")
        self.upstream = metric(Counter, "attempts", "Provider outcomes", "route", "result")
        self.latency = metric(Histogram, "first_event_seconds", "Until first downstream event", "route")
        self.cost = metric(Counter, "modeled_usd", "Completed text usage at configured prices", "kind")
        self.errors = metric(Counter, "dependency_errors", "Dependency failures", "kind")


class ClientRejected(Exception):
    pass


async def lines(response):
    pending = bytearray()
    received = 0
    async for chunk in response.aiter_bytes():
        received += len(chunk)
        if received > MAX_OUTPUT:
            raise ValueError("provider stream too large")
        pending.extend(chunk)
        while (pos := pending.find(b"\n")) >= 0:
            line = bytes(pending[:pos]).rstrip(b"\r")
            del pending[:pos+1]
            if line.startswith(b"data:"):
                yield line[5:].strip()
            elif line and not line.startswith((b":", b"event:", b"id:")):
                raise ValueError("unexpected provider event")
    if pending.strip():
        raise ValueError("unterminated SSE line")


async def chunks(response, model):
    """One JSON data line per event. Stop the response if the provider protocol breaks."""
    if response.status_code in {400, 413, 422}:
        raise ClientRejected
    if response.status_code != 200 or "text/event-stream" not in response.headers.get("content-type", ""):
        raise ValueError("retryable provider failure")
    terminal = False
    events = lines(response)
    async for raw in events:
        if raw == b"[DONE]":
            if not terminal:
                raise ValueError("missing finish reason")
            # Reading the SSE marker alone leaves the HTTP chunk terminator
            # pending. Drain to EOF so httpx can safely reuse the connection.
            async with asyncio.timeout(.25):
                if await anext(events, None) is not None:
                    raise ValueError("data after stream terminator")
            return
        item = json.loads(raw, object_pairs_hook=strict, parse_constant=reject)
        if not isinstance(item, dict) or "error" in item:
            raise ValueError("upstream error")
        choices = item.get("choices")
        if not isinstance(choices, list) or len(choices) > 1:
            raise ValueError("unexpected choices")
        text, usage = "", item.get("usage")
        if usage is not None and (not isinstance(usage, dict) or any(
                type(usage.get(key)) is not int or not 0 <= usage[key] <= 10**8
                for key in ("prompt_tokens", "completion_tokens"))):
            raise ValueError("invalid usage")
        if choices:
            entry = choices[0]
            delta = entry["delta"]
            if terminal or not isinstance(delta, dict) or set(delta) - {"role","content","refusal"}:
                raise ValueError("unsupported provider delta")
            # False, 0 and empty containers are malformed, not empty text.
            text = delta.get("content")
            if text is None:
                text = ""
            if (not isinstance(text, str) or delta.get("role", "assistant") != "assistant"
                    or delta.get("refusal") not in (None, "")):
                raise ValueError("unsupported response")
            reason = entry.get("finish_reason")
            if reason is not None:
                if reason not in ("stop", "length", "content_filter"):
                    raise ValueError("unsupported finish reason")
                terminal = reason
        elif usage is None:
            raise ValueError("empty event")
        item["model"] = model
        yield (encode(item), text, usage, terminal)
    raise ValueError("incomplete stream")


async def embedding(http, cfg, text):
    async with asyncio.timeout(2):
        async with http.stream("POST", cfg.url + "/embeddings",
                               json={"model": cfg.embed_model, "input": text}) as result:
            result.raise_for_status()
            data = bytearray()
            async for chunk in result.aiter_bytes():
                if len(data) + len(chunk) > MAX_OUTPUT:
                    raise ValueError("embedding too large")
                data.extend(chunk)
            result = json.loads(data, object_pairs_hook=strict, parse_constant=reject)
            return unit_vector(result["data"][0]["embedding"])


def cached(record):
    metadata = {"id": "cache-" + uuid.uuid4().hex, "object": "chat.completion.chunk",
                "model": record["model"], "created": int(time.time())}
    for delta, reason in (({"role": "assistant", "content": record["text"]}, None), ({}, "stop")):
        yield encode({**metadata, "choices": [{"index": 0, "delta": delta, "finish_reason": reason}]})
    yield DONE


class Exchange(Response):
    """One task owns the provider response from connect through cancellation."""
    def __init__(self, app, tenant, chat, mode, eligible, started):
        super().__init__()
        self.app, self.tenant, self.chat = app, tenant, chat
        self.mode, self.eligible, self.started = mode, eligible, started
        self.committed = False

    async def __call__(self, scope, receive, send):
        async def watch():
            while (await receive())["type"] != "http.disconnect":
                pass

        job = asyncio.create_task(self.run(scope, receive, send))
        close = asyncio.create_task(watch())
        try:
            done, _ = await asyncio.wait({job, close}, return_when=asyncio.FIRST_COMPLETED)
            if job in done:
                await job
        finally:
            for task in (job, close):
                task.cancel()
            await asyncio.gather(job, close, return_exceptions=True)

    async def run(self, scope, receive, send):
        cfg, http, store, metrics, breakers = self.app.state.services
        chat = self.chat

        async def body(data, more=True):
            await send({"type": "http.response.body", "body": data, "more_body": more})

        async def start(route, decision):
            self.committed = True
            await send({"type": "http.response.start", "status": 200, "headers": [
                (b"content-type", b"text/event-stream"), (b"cache-control", b"no-store"),
                (b"x-accel-buffering", b"no"), (b"x-cache", decision.encode()),
                (b"x-route", route.alias.encode())]})
            metrics.latency.labels(route.alias).observe(time.monotonic()-self.started)

        async def error(status, code):
            if self.committed:
                await body(encode({"error": {"code": "stream_interrupted"}}), False)
            else:
                await problem(status, code)(scope, receive, send)

        try:
            async with asyncio.timeout(cfg.total_timeout):
                primary = self.eligible[0]
                decision, vector = "bypass", None
                if self.mode != "off" and chat.cache_allowed():
                    decision = "miss"
                    partition = digest([cfg.url, primary.alias, primary.model, cfg.embed_model,
                                        self.mode, chat.model, chat.max_tokens])
                    key = digest([partition, chat.messages[0].content])
                    try:
                        hit = await store.get(self.tenant, key)
                        if hit:
                            decision = "exact"
                        elif self.mode == "semantic":
                            try:
                                vector = await embedding(http, cfg, chat.messages[0].content)
                                hit = nearest(await store.candidates(self.tenant), partition, vector,
                                              cfg.threshold)
                                if hit:
                                    decision = "semantic"
                            except (TimeoutError, httpx.HTTPError, ValueError, TypeError, KeyError,
                                    IndexError, OverflowError, RecursionError):
                                metrics.errors.labels("embedding").inc()
                        if hit:
                            await start(primary, decision)
                            for packet in cached(hit):
                                await body(packet, packet != DONE)
                            metrics.cache.labels(decision).inc()
                            metrics.cost.labels("avoided").inc(hit["cost"])
                            return
                    except RedisError:
                        metrics.errors.labels("cache_read").inc()
                        decision = "bypass"
                metrics.cache.labels(decision).inc()

                for route in self.eligible:
                    breaker = breakers[route.alias]
                    for attempt in range(2):
                        ticket = breaker.acquire()
                        if ticket is None:
                            metrics.upstream.labels(route.alias, "open").inc()
                            break
                        verdict = None
                        try:
                            request = http.build_request("POST", cfg.url + "/chat/completions",
                                json={**chat.model_dump(), "model": route.model,
                                      "stream_options": {"include_usage": True}})
                            response = None
                            pieces, token_counts, final = [], None, None
                            try:
                                async with asyncio.timeout(cfg.first_timeout):
                                    response = await http.send(request, stream=True)
                                    iterator = chunks(response, route.model)
                                    item = await anext(iterator)
                                await start(route, decision)
                                while item is not None:
                                    packet, text, usage, final = item
                                    if usage:
                                        token_counts = usage
                                    pieces.append(text)
                                    await body(packet)
                                    item = await anext(iterator, None)
                            finally:
                                if response is not None:
                                    await response.aclose()
                            verdict = True
                            metrics.upstream.labels(route.alias, "success").inc()
                            cost = 0
                            if token_counts:
                                cost = route.cost(token_counts["prompt_tokens"], token_counts["completion_tokens"])
                                metrics.cost.labels("generated").inc(cost)
                            if decision == "miss" and route is primary and final == "stop" and any(pieces):
                                try:
                                    await store.put(self.tenant, key, {"model": route.model, "scope": partition,
                                                    "text": "".join(pieces), "vector": vector, "cost": cost})
                                except RedisError:
                                    metrics.errors.labels("cache_write").inc()
                            await body(DONE, False)
                            return
                        except ClientRejected:
                            await error(400, "provider_rejected_input")
                            return
                        except (httpx.HTTPError, TimeoutError, ValueError, IndexError, KeyError,
                                TypeError, RecursionError, OverflowError, StopAsyncIteration):
                            verdict = False
                            metrics.upstream.labels(route.alias, "failed").inc()
                            if self.committed:
                                await error(502, "stream_interrupted")
                                return
                        finally:
                            breaker.finish(ticket, verdict)
                        if attempt == 0:
                            await asyncio.sleep(random.uniform(.015, .045))
                await error(503, "no_healthy_route")
        except TimeoutError:
            metrics.errors.labels("deadline").inc()
            # A slow downstream may have caused the deadline in the first
            # place. A final error frame must not pin an admission slot.
            with suppress(TimeoutError, OSError):
                async with asyncio.timeout(.25):
                    await error(504, "deadline")


class Admission:
    def __init__(self, app, cfg, metrics):
        self.app, self.cfg, self.metrics = app, cfg, metrics
        self.active = 0

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope["path"] == "/healthz":
            return await self.app(scope, receive, send)

        async def count(message):
            if message["type"] == "http.response.start":
                self.metrics.requests.labels(str(message["status"])).inc()
            await send(message)

        auth = [v for k,v in scope["headers"] if k.lower() == b"authorization"]
        accepted = [digest(key) for key in self.cfg.keys
                    if len(auth) == 1 and hmac.compare_digest(auth[0], b"Bearer "+key.encode())]
        if not accepted:
            return await problem(401, "unauthorized")(scope, receive, count)
        if self.active >= self.cfg.max_inflight:
            return await problem(503, "overloaded", **{"Retry-After":"1"})(scope, receive, count)
        scope["tenant"] = accepted[0]
        self.active += 1
        try:
            await self.app(scope, receive, count)
        finally:
            self.active -= 1


def create(cfg=None, store=None, transport=None):
    cfg = cfg or Settings.from_env()
    metrics = Telemetry()
    storage = store or Store(cfg)
    breakers = {r.alias: Breaker(cfg.failures, cfg.cooldown) for r in cfg.models}

    @asynccontextmanager
    async def lifespan(app):
        headers = {"Authorization": "Bearer " + cfg.provider_key} if cfg.provider_key else {}
        async with httpx.AsyncClient(headers=headers, transport=transport, trust_env=False,
                                     limits=httpx.Limits(max_connections=cfg.max_inflight,
                                                         max_keepalive_connections=cfg.max_inflight),
                                     timeout=httpx.Timeout(12, connect=3), follow_redirects=False) as http:
            app.state.services = cfg, http, storage, metrics, breakers
            try:
                yield
            finally:
                await storage.close()

    app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    app.add_middleware(Admission, cfg=cfg, metrics=metrics)

    @app.get("/healthz")
    async def health():
        return {"status": "up"}

    @app.get("/metrics")
    async def stats():
        return Response(generate_latest(metrics.registry), headers={"Content-Type": CONTENT_TYPE_LATEST})

    @app.post("/v1/chat/completions")
    async def chat(request: Request):
        started = time.monotonic()
        tenant = request.scope["tenant"]
        try:
            delay = await storage.allow(tenant)
        except RedisError:
            return problem(503, "limiter_unavailable")
        if delay:
            return problem(429, "rate_limited", **{"Retry-After":str(delay)})
        mode = request.headers.get("x-cache-mode", "off")
        if mode not in {"exact","semantic","off"} or mode == "semantic" and not cfg.embed_model:
            return problem(400, "unsupported_cache_mode")
        if request.headers.get("content-type","").split(";")[0].strip().lower() != "application/json":
            return problem(415, "expected_json")
        data = bytearray()
        try:
            async with asyncio.timeout(5):
                async for chunk in request.stream():
                    if len(data)+len(chunk) > MAX_BODY:
                        return problem(413, "too_large")
                    data.extend(chunk)
            parsed = json.loads(data.decode(), object_pairs_hook=strict, parse_constant=reject)
            query = Chat.model_validate(parsed)
        except (ValueError, TypeError, RecursionError, OverflowError):
            return problem(400, "invalid_chat")
        except TimeoutError:
            return problem(408, "body_timeout")
        choices = routes(query, cfg.models)
        if not choices:
            return problem(400, "context_too_large")
        return Exchange(app, tenant, query, mode, choices, started)

    return app
