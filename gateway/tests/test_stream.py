"""Behavior at the response commitment boundary and client cancellation."""
import asyncio
import json
import unittest

import httpx

from edge.api import create
from edge.policy import Settings
from proof.live import query
from test_edge import Memory, KEY, PATH


class PausedBody(httpx.AsyncByteStream):
    def __init__(self):
        self.waiting = asyncio.Event()
        self.release = asyncio.Event()
        self.closed = False

    async def __aiter__(self):
        yield b'data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'
        self.waiting.set()
        await self.release.wait()

    async def aclose(self):
        self.closed = True


class LifetimeTests(unittest.IsolatedAsyncioTestCase):
    async def test_blocked_downstream_cannot_pin_slot_after_deadline(self):
        upstream = PausedBody()

        async def transport(req):
            return httpx.Response(200, headers={"content-type":"text/event-stream"}, stream=upstream)

        cfg = Settings(keys=(KEY,), first_timeout=.05, total_timeout=.1, max_inflight=1)
        store = Memory()
        app = create(cfg, store, httpx.MockTransport(transport))
        events = asyncio.Queue()
        scope = {"type":"http","method":"POST","path":PATH,"root_path":"","scheme":"http",
                 "query_string":b"","http_version":"1.1","headers":[
                 (b"authorization",b"Bearer "+KEY.encode()),(b"content-type",b"application/json"),
                 (b"x-cache-mode",b"exact")]}
        stalled = asyncio.Event()
        frames = []

        async def blocked(message):
            if message["type"] == "http.response.body":
                frames.append(message["body"])
                await stalled.wait()

        async with app.router.lifespan_context(app):
            events.put_nowait({"type":"http.request","body":json.dumps(query("hello")).encode()})
            await asyncio.wait_for(app(dict(scope),events.get,blocked),2)
            self.assertTrue(upstream.closed)
            self.assertEqual(len(frames),2)
            self.assertIn(b"partial",frames[0])
            self.assertIn(b"stream_interrupted",frames[1])
            self.assertFalse(store.data)
            # A second request reaches validation instead of being rejected
            # at the one-slot capacity gate.
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                         base_url="http://local.invalid") as client:
                response = await client.post(PATH,json={},headers={"Authorization":"Bearer "+KEY})
                self.assertEqual(response.status_code,400)

    async def test_disconnect_closes_provider_and_releases_slot(self):
        upstream = PausedBody()
        calls = []

        async def transport(req):
            calls.append(req)
            return httpx.Response(200, headers={"content-type":"text/event-stream"}, stream=upstream)

        store = Memory()
        cfg = Settings(keys=(KEY,), max_inflight=1)
        app = create(cfg, store, httpx.MockTransport(transport))
        events = asyncio.Queue()
        events.put_nowait({"type":"http.request","body":json.dumps(query("hello")).encode()})
        received = []

        async def send(message):
            received.append(message)

        def scope():
            return {"type":"http","method":"POST","path":PATH,"root_path":"","scheme":"http",
                    "query_string":b"","http_version":"1.1","headers":[
                    (b"authorization",b"Bearer "+KEY.encode()),(b"content-type",b"application/json"),
                    (b"x-cache-mode",b"exact")]}

        async with app.router.lifespan_context(app):
            task = asyncio.create_task(app(scope(),events.get,send))
            await asyncio.wait_for(upstream.waiting.wait(),2)
            self.assertEqual(received[0]["status"],200)
            self.assertIn(b"partial",received[1]["body"])
            await asyncio.wait_for(app(scope(),events.get,send),1)
            self.assertEqual(received[2]["status"],503)
            events.put_nowait({"type":"http.disconnect"})
            await asyncio.wait_for(task,2)
            self.assertTrue(upstream.closed)
            self.assertFalse(store.data)
            self.assertEqual(len(calls),1)
            events.put_nowait({"type":"http.request","body":b"{}"})
            await asyncio.wait_for(app(scope(),events.get,send),1)
            self.assertEqual(received[-2]["status"],400)

    async def test_precommit_deadline_retries_only_pinned_model(self):
        calls = []

        async def delayed(req):
            calls.append(json.loads(req.content)["model"])
            await asyncio.sleep(10)
            raise RuntimeError("should have timed out")

        cfg = Settings(keys=(KEY,), first_timeout=.01)
        app = create(cfg, Memory(), httpx.MockTransport(delayed))
        async with app.router.lifespan_context(app):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                         base_url="http://local.invalid") as client:
                reply = await asyncio.wait_for(client.post(PATH,json=query("pin","economy"),
                                            headers={"Authorization":"Bearer "+KEY}),2)
        self.assertEqual(reply.status_code,503)
        self.assertEqual(calls,["fixture-small","fixture-small"])


class EndOfStreamTests(unittest.IsolatedAsyncioTestCase):
    async def test_termination_requires_http_eof_and_no_following_data(self):
        from edge.api import chunks
        prefix = b'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n'
        for suffix in [b'', b'data: [DONE]\n\ndata: {}\n\n', b'data: [DONE]\n\ngarbage']:
            response = httpx.Response(200, headers={"content-type":"text/event-stream"},
                                      content=prefix + suffix)
            with self.assertRaises(ValueError):
                _ = [part async for part in chunks(response, "fixture-small")]
