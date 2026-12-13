"""Any OpenAI-compatible chat completions endpoint (hosted or local, e.g. Ollama, vLLM)."""
import json
from typing import Iterator

import httpx

from .base import Completion, Message, ProviderError


class OpenAICompatibleProvider:
    name = "openai"

    def __init__(self, base_url: str, model: str, api_key: str = ""):
        if not base_url or not model:
            raise ValueError("AI_BASE_URL and AI_MODEL are required for the openai provider")
        self.base_url = base_url.rstrip("/")
        self.model = model
        self._headers = {"content-type": "application/json"}
        if api_key:
            self._headers["authorization"] = f"Bearer {api_key}"

    def _body(self, messages: list[Message], max_tokens: int, stream: bool) -> dict:
        return {
            "model": self.model,
            "messages": [{"role": m.role, "content": m.content} for m in messages],
            "max_tokens": max_tokens,
            "temperature": 0,
            "stream": stream,
        }

    def complete(self, messages: list[Message], max_tokens: int, timeout: float) -> Completion:
        try:
            r = httpx.post(f"{self.base_url}/chat/completions", headers=self._headers,
                           json=self._body(messages, max_tokens, False), timeout=timeout)
        except httpx.HTTPError as e:
            raise ProviderError(type(e).__name__) from e
        if r.status_code == 429 or r.status_code >= 500:
            raise ProviderError(f"status {r.status_code}")
        if r.status_code >= 400:
            raise ProviderError(f"rejected {r.status_code}")
        data = r.json()
        usage = data.get("usage") or {}
        return Completion(text=data["choices"][0]["message"]["content"] or "",
                          input_tokens=usage.get("prompt_tokens", 0), output_tokens=usage.get("completion_tokens", 0))

    def stream(self, messages: list[Message], max_tokens: int, timeout: float) -> Iterator[str]:
        try:
            with httpx.stream("POST", f"{self.base_url}/chat/completions", headers=self._headers,
                              json=self._body(messages, max_tokens, True), timeout=timeout) as r:
                if r.status_code >= 400:
                    raise ProviderError(f"status {r.status_code}")
                for line in r.iter_lines():
                    if not line.startswith("data:"):
                        continue
                    payload = line[5:].strip()
                    if payload == "[DONE]":
                        return
                    delta = json.loads(payload)["choices"][0].get("delta", {}).get("content")
                    if delta:
                        yield delta
        except httpx.HTTPError as e:
            raise ProviderError(type(e).__name__) from e
