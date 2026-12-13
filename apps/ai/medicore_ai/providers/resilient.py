"""Timeouts, bounded retries with backoff, and fallback around a provider."""
import time
from typing import Callable, Iterator

from ..config import Settings, get_settings
from .base import Completion, Message, Provider, ProviderError
from .mock import MockProvider
from .openai_compat import OpenAICompatibleProvider


def build_provider(settings: Settings | None = None) -> Provider:
    s = settings or get_settings()
    if s.ai_provider == "openai":
        return OpenAICompatibleProvider(s.ai_base_url, s.ai_model, s.ai_api_key)
    return MockProvider()


class Resilient:
    def __init__(self, primary: Provider, fallback: Provider | None = None, retries: int = 2,
                 timeout: float = 20.0, sleep: Callable[[float], None] = time.sleep):
        self.primary = primary
        self.fallback = fallback
        self.retries = retries
        self.timeout = timeout
        self.sleep = sleep

    def complete(self, messages: list[Message], max_tokens: int) -> tuple[Completion, Provider, bool]:
        """Returns (completion, provider used, degraded)."""
        last: Exception | None = None
        for attempt in range(self.retries + 1):
            try:
                return self.primary.complete(messages, max_tokens, self.timeout), self.primary, False
            except ProviderError as e:
                last = e
                if attempt < self.retries:
                    self.sleep(min(0.25 * 2 ** attempt, 2.0))
        if self.fallback is not None:
            return self.fallback.complete(messages, max_tokens, self.timeout), self.fallback, True
        raise ProviderError(str(last))

    def stream(self, messages: list[Message], max_tokens: int) -> tuple[Iterator[str], Provider, bool]:
        """Retries only until the first token arrives; a stream is never restarted halfway."""
        last: Exception | None = None
        for attempt in range(self.retries + 1):
            try:
                it = self.primary.stream(messages, max_tokens, self.timeout)
                first = next(it, None)
                if first is None:
                    return iter(()), self.primary, False

                def chain(first=first, it=it):
                    yield first
                    yield from it
                return chain(), self.primary, False
            except ProviderError as e:
                last = e
                if attempt < self.retries:
                    self.sleep(min(0.25 * 2 ** attempt, 2.0))
        if self.fallback is not None:
            return self.fallback.stream(messages, max_tokens, self.timeout), self.fallback, True
        raise ProviderError(str(last))


def default_llm() -> Resilient:
    s = get_settings()
    primary = build_provider(s)
    fallback = None if isinstance(primary, MockProvider) else MockProvider()
    return Resilient(primary, fallback, retries=s.ai_max_retries, timeout=s.ai_timeout_s)
