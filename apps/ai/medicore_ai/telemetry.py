"""Records every model call: correlation id, prompt version, latency, tokens and outcome. Never the prompt text."""
import time
import uuid
from collections import defaultdict, deque
from threading import Lock

from .db import connect
from .logs import info


def new_correlation_id() -> str:
    return f"ai-{uuid.uuid4().hex[:20]}"


def record(correlation_id: str, actor_id: int | None, feature: str, *, prompt_version: str | None, provider: str,
           model: str, latency_ms: int, input_tokens: int, output_tokens: int, outcome: str, error_code: str | None = None) -> None:
    with connect() as conn:
        conn.execute(
            """INSERT INTO ai_requests (correlation_id, actor_id, feature, prompt_version, provider, model, latency_ms,
               input_tokens, output_tokens, outcome, error_code) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
               ON CONFLICT (correlation_id) DO NOTHING""",
            (correlation_id, actor_id, feature, prompt_version, provider, model, latency_ms, input_tokens, output_tokens, outcome, error_code))
    info("ai_request", correlation_id=correlation_id, feature=feature, provider=provider, model=model,
         latency_ms=latency_ms, input_tokens=input_tokens, output_tokens=output_tokens, outcome=outcome, error_code=error_code)


class Timer:
    def __enter__(self):
        self.start = time.perf_counter()
        return self

    def __exit__(self, *exc):
        self.ms = int((time.perf_counter() - self.start) * 1000)


class RateLimiter:
    """Sliding one-minute window per caller."""

    def __init__(self, per_minute: int):
        self.per_minute = per_minute
        self._hits: dict[int, deque] = defaultdict(deque)
        self._lock = Lock()

    def allow(self, key: int, now: float | None = None) -> bool:
        now = now if now is not None else time.monotonic()
        with self._lock:
            q = self._hits[key]
            while q and now - q[0] > 60:
                q.popleft()
            if len(q) >= self.per_minute:
                return False
            q.append(now)
            return True
