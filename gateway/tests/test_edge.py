import asyncio
import json
from unittest import TestCase

import httpx
from fastapi.testclient import TestClient
from redis.exceptions import RedisError

from edge.api import create
from edge.policy import Breaker, Chat, Route, Settings, nearest, routes, unit_vector
from proof.live import query, stats

KEY="x"*36
SECOND="b"*36
HEADERS={"Authorization":"Bearer "+KEY}
PATH="/v1/chat/completions"


class Memory:
    def __init__(self):
        self.data={}
        self.wait=0

    async def allow(self, tenant):
        if self.wait==-1:
            raise RedisError
        return self.wait

    async def candidates(self, tenant):
        return [v for (t,_),v in self.data.items() if t==tenant]

    async def get(self, tenant, key):
        return self.data.get((tenant,key))

    async def put(self, tenant, key, record):
        self.data[tenant,key]=record

    async def close(self):
        pass


class ProtocolTests(TestCase):
    def setUp(self):
        self.memory=Memory()
        self.upstream=[]
        self.fail=None
        self.bad_delta=None
        self.cfg=Settings(keys=(KEY,SECOND),embed_model="local",failures=2)
        self.client=self.enterContext(TestClient(create(self.cfg,self.memory,httpx.MockTransport(self.send))))

    def send(self, request):
        self.assertNotIn("authorization",request.headers)
        if request.url.path.endswith("embeddings"):
            if self.fail=="deep_embedding":
                return httpx.Response(200,content=b"["*4000 + b"0" + b"]"*4000)
            return httpx.Response(200,json={"data":[{"embedding":[.8,.6]}]})
        data=json.loads(request.content)
        self.upstream.append(data["model"])
        if self.fail=="small" and data["model"].endswith("small"):
            return httpx.Response(429)
        if self.fail=="reject":
            return httpx.Response(400)
        content=b'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":null}]}\n\n'
        if self.bad_delta is not None:
            content+=b'data: {"choices":[{"delta":'+self.bad_delta+b'}]}\n\n'
        if self.fail!="cut":
            content+=b'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
        return httpx.Response(200,content=content,headers={"content-type":"text/event-stream"})

    def post(self, text="a", mode="exact", token=KEY, **fields):
        return self.client.post(PATH,headers={"Authorization":"Bearer "+token,"X-Cache-Mode":mode},
                                json={**query(text),**fields})

    def test_auth_and_rate_failure(self):
        self.assertEqual(self.client.post(PATH).status_code,401)
        self.assertEqual(self.client.get("/metrics").status_code,401)
        self.assertEqual(self.client.get("/healthz").status_code,200)
        self.memory.wait=3
        r=self.post()
        self.assertEqual((r.status_code,r.headers["Retry-After"]),(429,"3"))
        self.memory.wait=-1
        self.assertEqual(self.post().status_code,503)
        self.assertFalse(self.upstream)

    def test_exact_isolation(self):
        self.assertEqual(self.post().headers["x-cache"],"miss")
        self.assertEqual(self.post().headers["x-cache"],"exact")
        self.assertEqual(self.post(token=SECOND).headers["x-cache"],"miss")
        self.assertEqual(self.post(max_tokens=128).headers["x-cache"],"miss")
        self.assertEqual(self.post(model="quality").headers["x-cache"],"miss")
        self.assertEqual(self.post(temperature=.1).headers["x-cache"],"bypass")
        self.assertEqual(self.post(mode="off").headers["x-cache"],"bypass")
        self.assertEqual(len(self.upstream),6)

    def test_semantic_mode_separate_from_exact_and_private_history(self):
        self.assertEqual(self.post().headers["x-cache"],"miss")
        self.assertEqual(self.post(mode="semantic").headers["x-cache"],"miss")
        self.assertEqual(self.post("b",mode="semantic").headers["x-cache"],"semantic")
        self.assertEqual(self.post("b",mode="exact").headers["x-cache"],"miss")
        self.assertEqual(self.post(messages=[{"role":"system","content":"secret"},
                                             {"role":"user","content":"a"}]).headers["x-cache"],"bypass")

    def test_fallback_never_cached_and_breaker_skips_open_route(self):
        self.fail="small"
        self.assertEqual(self.post().headers["x-route"],"quality")
        self.assertEqual(self.post().headers["x-route"],"quality")
        self.assertEqual(self.upstream,["fixture-small","fixture-small","fixture-large","fixture-large"])
        self.assertEqual(self.post(model="economy").status_code,503)
        self.assertFalse(self.memory.data)

    def test_no_retry_or_cache_after_first_event(self):
        self.fail="cut"
        r=self.post()
        self.assertIn("stream_interrupted",r.text)
        self.assertNotIn("[DONE]",r.text)
        self.assertEqual(len(self.upstream),1)
        self.assertFalse(self.memory.data)

    def test_malformed_delta_after_prefix_never_looks_complete_or_caches(self):
        cases = (b'{"content":false}', b'{"content":0}', b'{"content":[]}',
                 b'{"content":{}}', b'{"role":"user"}', b'{"refusal":false}',
                 b'{"content":"a","content":"b"}')
        for count, delta in enumerate(cases, 1):
            with self.subTest(delta=delta):
                self.bad_delta=delta
                # Each case needs a fresh breaker after the protocol error.
                with TestClient(create(self.cfg,self.memory,httpx.MockTransport(self.send))) as client:
                    response=client.post(PATH,headers={**HEADERS,"X-Cache-Mode":"exact"},json=query("a"))
                self.assertEqual(response.status_code,200)
                self.assertIn('"content":"ok"',response.text)
                self.assertIn("stream_interrupted",response.text)
                self.assertNotIn("[DONE]",response.text)
                self.assertEqual(len(self.upstream),count)
                self.assertFalse(self.memory.data)

    def test_bad_embedding_falls_through_to_chat(self):
        self.fail="deep_embedding"
        response=self.post(mode="semantic")
        self.assertEqual(response.status_code,200)
        self.assertIn("[DONE]",response.text)
        self.assertEqual(len(self.upstream),1)
        self.assertEqual(response.headers["x-cache"],"miss")
        self.assertEqual(self.post(mode="semantic").headers["x-cache"],"exact")

    def test_invalid_input_does_not_retry(self):
        self.fail="reject"
        self.assertEqual(self.post().status_code,400)
        self.assertEqual(len(self.upstream),1)

    def test_json_rejections(self):
        for data in (b'{"x":1,"x":2}', b'{"x":NaN}',b'{"x":null}',b"\xff"):
            r=self.client.post(PATH,headers={**HEADERS,"Content-Type":"application/json"},content=data)
            self.assertEqual(r.status_code,400)
        self.assertEqual(self.post("a"*65536).status_code,413)
        self.assertEqual(self.post(stream=False).status_code,400)
        self.assertEqual(self.post(unknown=1).status_code,400)
        self.assertEqual(self.post("a"*10000,model="economy").status_code,400)
        self.assertFalse(self.upstream)

    def test_telemetry_has_no_prompt_or_credential(self):
        for _ in range(2):
            self.post("unique private prompt")
        text=self.client.get("/metrics",headers=HEADERS).text
        self.assertIn('gateway_cache_total{result="exact"} 1.0',text)
        self.assertNotIn(KEY,text)
        self.assertNotIn("unique private prompt",text)


class PolicyTests(TestCase):
    def test_breaker_single_probe_and_stale_result(self):
        now=[0]
        br=Breaker(1,5,lambda:now[0])
        old=br.acquire()
        br.finish(old,False)
        self.assertIsNone(br.acquire())
        br.finish(old,True)
        self.assertIsNone(br.acquire())
        now[0]=5
        probe=br.acquire()
        self.assertIsNone(br.acquire())
        br.finish(probe,None)
        probe=br.acquire()
        br.finish(probe,True)
        self.assertIsNotNone(br.acquire())

    def test_route_budget_and_cost(self):
        pool=(Route("economy","a",1000,2,4),Route("quality","b",4000,1,1))
        self.assertEqual(routes(Chat(**query("ok")),pool)[0].model,"b")
        self.assertEqual(len(routes(Chat(**query("y"*1001)),pool)),1)
        self.assertEqual(pool[0].cost(1,1),.000006)

    def test_unsafe_upstream_configuration(self):
        with self.assertRaises(ValueError):
            Settings(keys=(KEY,),url="http://provider.invalid",provider_key="private")
        with self.assertRaises(ValueError):
            Settings(keys=(KEY,KEY))

    def test_similarity_threshold_and_vectors(self):
        data=[{"scope":"x","vector":[1,0]}]
        self.assertEqual(nearest(data,"x",[1,0],.98),data[0])
        self.assertIsNone(nearest(data,"x",[0,1],.98))
        self.assertIsNone(nearest(data,"y",[1,0],.98))
        for bad in ([], [0],[float("inf")],[True],[1]*4097):
            with self.assertRaises(ValueError):
                unit_vector(bad)

    def test_percentile_nearest_rank(self):
        self.assertEqual(stats([n*1000000 for n in range(1,101)]),
                         {"p50_ms":50,"p95_ms":95,"p99_ms":99})
