"""Run the included provider and gateway as two independent ASGI apps."""
from unittest import TestCase

import httpx
from fastapi.testclient import TestClient

from edge.api import create
from edge.policy import Settings
from proof.fixture import app
from proof.live import query
from test_edge import Memory, KEY, HEADERS, PATH


class ProviderTests(TestCase):
    def test_alias_cache_and_accounting(self):
        settings = Settings(keys=(KEY,), embed_model="fixture-embed")
        gateway = create(settings, Memory(), httpx.ASGITransport(app=app))
        headers = {**HEADERS, "X-Cache-Mode": "semantic"}
        with TestClient(gateway, headers=headers) as client:
            for value, mode in [("restart the service", "miss"), ("reboot the service", "semantic"),
                                ("restart the service", "exact"), ("distinct question", "miss")]:
                r = client.post(PATH, json=query(value))
                self.assertEqual(r.headers["x-cache"], mode)
                self.assertTrue(r.text.endswith("[DONE]\n\n"))
            text = client.get("/metrics").text
            for label in ("avoided", "generated"):
                metric = 'gateway_modeled_usd_total{kind="' + label + '"}'
                value = next(float(row.split()[-1]) for row in text.splitlines() if row.startswith(metric))
                self.assertAlmostEqual(value, .000056)

    def test_fallback_cut_and_usage(self):
        gateway = create(Settings(keys=(KEY,)), Memory(), httpx.ASGITransport(app=app))
        with TestClient(gateway, headers=HEADERS) as client:
            reply = client.post(PATH, json=query("fixture failover"))
            self.assertEqual(reply.headers["x-route"], "quality")
            self.assertIn('"total_tokens":40', reply.text)
            self.assertTrue(reply.text.endswith("[DONE]\n\n"))
            failed = client.post(PATH, json=query("fixture cut"))
            self.assertIn('"code":"stream_interrupted"', failed.text)
            self.assertNotIn("[DONE]", failed.text)
