"""Deterministic, zero-cost text and embedding fixture, for local tests only."""
import hashlib
import asyncio
import json
from fastapi import FastAPI
from fastapi.responses import StreamingResponse, JSONResponse

app = FastAPI()


@app.get("/healthz")
async def health():
    return {"fixture": True}


@app.post("/v1/embeddings")
async def embeddings(data: dict):
    # Only two curated aliases have intentionally identical vectors.
    text = data["input"].lower().strip().replace("restart the service", "reboot the service")
    vector = [b-128 for b in hashlib.sha256(text.encode()).digest()]
    return {"data":[{"index":0,"embedding":vector}]}


@app.post("/v1/chat/completions")
async def complete(data: dict):
    model = data["model"]
    value = data["messages"][-1]["content"]
    if value == "fixture failover" and model.endswith("small"):
        return JSONResponse({"error":"fixture failure"}, status_code=503)

    async def emit():
        for text, reason in (("Fixture ",None),("response",None),("","stop")):
            await asyncio.sleep(.001)
            if value == "fixture cut" and text == "response":
                return
            event = {"id": "fixture", "object": "chat.completion.chunk", "model": model,
                     "choices":[{"index":0,"delta":{"content":text},"finish_reason":reason}]}
            yield "data: " + json.dumps(event) + "\n\n"
        yield 'data: {"choices":[],"usage":{"prompt_tokens":32,"completion_tokens":8,"total_tokens":40}}\n\n'
        yield "data: [DONE]\n\n"

    return StreamingResponse(emit(), media_type="text/event-stream")
