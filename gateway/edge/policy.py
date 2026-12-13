"""Pure routing, cache partitioning, and event-loop-local circuit state."""
from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json
import math
import os
import time
from typing import Literal
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field, field_validator


def digest(value) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False,
                                     separators=(",", ":"), allow_nan=False).encode()).hexdigest()


class Message(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    role: Literal["user", "system", "assistant"]
    content: str = Field(min_length=1, max_length=16000)

    @field_validator("content")
    @classmethod
    def valid(cls, value):
        if not value.strip():
            raise ValueError("empty message")
        value.encode("utf-8")
        return value


class Chat(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    messages: list[Message] = Field(min_length=1, max_length=32)
    model: Literal["auto", "economy", "quality"] = "auto"
    stream: bool = True
    max_tokens: int = Field(default=256, ge=1, le=2048)
    temperature: float = Field(default=0, ge=0, le=2)

    @field_validator("stream")
    @classmethod
    def only_sse(cls, value):
        if not value:
            raise ValueError("stream must be true")
        return value

    def cache_allowed(self):
        return (len(self.messages) == 1 and self.messages[0].role == "user"
                and self.temperature == 0)


@dataclass(frozen=True)
class Route:
    alias: str
    model: str
    context: int
    input_rate: float
    output_rate: float

    def cost(self, prompt_tokens, completion_tokens):
        return (prompt_tokens * self.input_rate + completion_tokens * self.output_rate) / 1e6


def routes(chat: Chat, models: tuple[Route, ...]) -> list[Route]:
    # Deliberately conservative UTF-8 proxy, not a tokenizer. Real providers
    # remain authoritative on context fit and token counts.
    estimated = sum(8 + len(m.content.encode()) for m in chat.messages) + 8
    eligible = [r for r in models if estimated + chat.max_tokens <= r.context]
    eligible.sort(key=lambda r: (r.cost(estimated, chat.max_tokens), r.alias))
    if chat.model == "auto":
        return eligible
    # Explicitly pinned models never silently switch.
    return [r for r in eligible if r.alias == chat.model]


@dataclass(frozen=True)
class Settings:
    keys: tuple[str, ...]
    url: str = "http://127.0.0.1:8111/v1"
    provider_key: str = ""
    redis_url: str = "redis://127.0.0.1:6379/0"
    models: tuple[Route, ...] = (Route("economy", "fixture-small", 8192, .5, 1.5),
                                Route("quality", "fixture-large", 32768, 2., 6.))
    embed_model: str = ""
    threshold: float = .98
    rate: float = 10
    burst: int = 24
    max_inflight: int = 64
    ttl: int = 120
    first_timeout: float = 5
    total_timeout: float = 60
    cooldown: float = 10
    failures: int = 3

    def __post_init__(self):
        if not self.keys or len(self.keys) > 128 or len(set(self.keys)) != len(self.keys):
            raise ValueError("set 1..128 distinct GATEWAY_KEYS")
        if any(len(k) < 24 or len(k) > 256 or not k.isascii() or not k.isprintable()
               or any(c.isspace() for c in k) for k in self.keys):
            raise ValueError("use API keys of 24..256 visible ASCII characters")
        p = urlsplit(self.url)
        if (p.scheme not in {"https", "http"} or not p.hostname or p.username
                or p.password or p.query or p.fragment):
            raise ValueError("invalid UPSTREAM_URL")
        if self.provider_key and p.scheme != "https" and p.hostname not in {"localhost", "127.0.0.1", "::1"}:
            raise ValueError("use HTTPS for provider credentials outside loopback")
        if not (0 < self.threshold <= 1 and 0 < self.rate <= 1e6 and 1 <= self.burst <= 100000
                and 1 <= self.max_inflight <= 512 and 1 <= self.ttl <= 3600
                and 0 < self.first_timeout <= self.total_timeout <= 600
                and 0 < self.cooldown <= 300 and self.failures >= 1):
            raise ValueError("invalid limits")
        if any(not r.model or not 1 <= r.context <= 1000000 or
               not all(0 <= rate <= 1e6 for rate in (r.input_rate, r.output_rate))
               for r in self.models):
            raise ValueError("invalid route")

    @classmethod
    def from_env(cls):
        e = os.getenv
        models = tuple(Route(r.alias, e(r.alias.upper() + "_MODEL", r.model),
                             int(e(r.alias.upper() + "_CONTEXT", r.context)),
                             float(e(r.alias.upper() + "_INPUT_USD_M", r.input_rate)),
                             float(e(r.alias.upper() + "_OUTPUT_USD_M", r.output_rate)))
                       for r in cls.models)
        return cls(keys=tuple(k.strip() for k in e("GATEWAY_KEYS", "").split(",") if k.strip()),
                   url=e("UPSTREAM_URL", cls.url).rstrip("/"), provider_key=e("UPSTREAM_KEY", ""),
                   redis_url=e("REDIS_URL", cls.redis_url), models=models,
                   embed_model=e("EMBEDDING_MODEL", ""), threshold=float(e("SIMILARITY", ".98")),
                   rate=float(e("RATE", "10")), burst=int(e("BURST", "24")),
                   max_inflight=int(e("MAX_INFLIGHT", "64")), ttl=int(e("CACHE_TTL", "120")))


class Breaker:
    """One process, one event loop. Ignore delayed results from older generations."""
    def __init__(self, threshold, cooldown, clock=time.monotonic):
        self.threshold, self.cooldown, self.clock = threshold, cooldown, clock
        self.generation, self.failures = 0, 0
        self.until = None
        self.probing = False

    def acquire(self):
        if self.until is not None:
            if self.clock() < self.until or self.probing:
                return None
            self.probing = True
        return self.generation

    def finish(self, generation, success: bool | None):
        if generation != self.generation:
            return
        probe = self.probing
        self.probing = False
        if success is None:
            return  # local cancellation does not count as provider failure
        if success:
            self.failures, self.until = 0, None
            if probe:
                self.generation += 1
        else:
            self.failures += 1
            if probe or self.failures >= self.threshold:
                self.until = self.clock() + self.cooldown
                self.generation += 1


def unit_vector(sequence):
    if (not isinstance(sequence, list) or not 1 <= len(sequence) <= 4096 or
            any(type(x) not in {int, float} or not math.isfinite(x) for x in sequence)):
        raise ValueError("invalid embedding")
    length = math.hypot(*sequence)
    if length == 0 or not math.isfinite(length):
        raise ValueError("invalid embedding magnitude")
    return [x / length for x in sequence]


def nearest(records, partition, vector, threshold):
    best, match = threshold, None
    for item in records:
        if item.get("scope") != partition or not item.get("vector"):
            continue
        other = item["vector"]
        if len(other) == len(vector):
            score = sum(a * b for a, b in zip(vector, other))
            if score >= best:
                best, match = score, item
    return match
