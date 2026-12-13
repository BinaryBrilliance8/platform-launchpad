"""Redis owns capacity accounting and a tenant-local LRU-sized insertion window."""
import json
import math
from redis.asyncio import Redis


# All replicas consume the same per-key capacity. Redis TIME avoids host skew.
BUCKET = """
local t = redis.call('TIME')
local now = tonumber(t[1]) + tonumber(t[2]) / 1000000
local rate, burst = tonumber(ARGV[1]), tonumber(ARGV[2])
local current = redis.call('HMGET', KEYS[1], 'credit', 'last')
local before = tonumber(current[1]) or burst
local last = tonumber(current[2]) or now
local credit = math.min(burst, before + math.max(0, now-last)*rate)
local wait = 0
if credit >= 1 then credit = credit - 1 else wait = math.ceil((1-credit)/rate) end
redis.call('HSET', KEYS[1], 'credit', credit, 'last', math.max(now,last))
redis.call('EXPIRE', KEYS[1], math.max(1,math.ceil(burst/rate)+1))
return wait
"""

# Hash and expiration index share a Redis Cluster slot via the tenant hash tag.
# Bound cache cardinality across all request settings for one principal.
CACHE = """
local t=redis.call('TIME')
local now=tonumber(t[1])*1000000+tonumber(t[2])
local function purge(ids)
  for _,id in ipairs(ids) do
    redis.call('HDEL',KEYS[1],id)
    redis.call('ZREM',KEYS[2],id)
  end
end
purge(redis.call('ZRANGEBYSCORE',KEYS[2],'-inf',now))
if ARGV[1] == 'put' then
  local ttl=tonumber(ARGV[4])
  redis.call('HSET',KEYS[1],ARGV[2],ARGV[3])
  redis.call('ZADD',KEYS[2],now+ttl*1000000,ARGV[2])
  local count=redis.call('ZCARD',KEYS[2])
  if count>32 then purge(redis.call('ZRANGE',KEYS[2],0,count-33)) end
  redis.call('EXPIRE',KEYS[1],ttl+1)
  redis.call('EXPIRE',KEYS[2],ttl+1)
  return 1
end
if ARGV[1] == 'get' then return redis.call('HGET',KEYS[1],ARGV[2]) end
return redis.call('HVALS',KEYS[1])
"""


class Store:
    def __init__(self, settings):
        self.cfg = settings
        self.redis = Redis.from_url(settings.redis_url, socket_timeout=1, socket_connect_timeout=1,
                                    max_connections=2*settings.max_inflight+2)

    async def allow(self, tenant):
        return await self.redis.eval(BUCKET, 1, "gw:bucket:" + tenant, self.cfg.rate, self.cfg.burst)

    async def cache(self, tenant, op, *args):
        prefix = "gw:{" + tenant + "}:"
        return await self.redis.eval(CACHE, 2, prefix+"data", prefix+"expiry", op, *args)

    async def get(self, tenant, key):
        value = await self.cache(tenant, "get", key)
        return json.loads(value) if value else None

    async def candidates(self, tenant):
        return [json.loads(v) for v in await self.cache(tenant, "list")]

    async def put(self, tenant, key, record):
        encoded = json.dumps(record, separators=(",", ":"), allow_nan=False).encode()
        if len(encoded) <= 128*1024:
            await self.cache(tenant, "put", key, encoded, self.cfg.ttl)

    async def close(self):
        await self.redis.aclose()
