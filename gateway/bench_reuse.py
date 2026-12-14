"""Check consumption through HTTP EOF, including the chunk terminator."""
import asyncio
import os
import httpx
from proof.live import launch, query
from edge.api import chunks

async def probe(url):
    connections=[]
    async with httpx.AsyncClient(trust_env=False) as client:
        for _ in range(20):
            async with client.stream("POST",url+"/v1/chat/completions",json=query("reuse","fixture-small")) as r:
                connections.append(r.extensions["network_stream"])
                frames=[chunk async for chunk in chunks(r,"fixture-small")]
                if "".join(f[1] for f in frames)!="Fixture response":
                    raise RuntimeError("incorrect stream contents")
    used=len({id(c) for c in connections})
    print(f"Parsed 20 complete streams on {used} transport connection(s)")
    if used!=1:
        raise RuntimeError("fixture HTTP connection was not reused")

if __name__=="__main__":
    with launch("proof.fixture:app",dict(PATH=os.environ["PATH"])) as url:
        asyncio.run(probe(url))
