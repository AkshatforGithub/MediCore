"""Deterministic provider for tests, demos and evaluation: same input, same output."""
import json
import re
from typing import Iterator

from .base import Completion, Message, rough_tokens

_FACT = re.compile(r"^\[(\d+)\] (.+)$", re.M)


class MockProvider:
    name = "mock"
    model = "mock-1"

    def _answer(self, messages: list[Message]) -> str:
        user = messages[-1].content
        system = messages[0].content if messages and messages[0].role == "system" else ""
        if "TASK: summary" in system:
            facts = _FACT.findall(user)
            if not facts:
                return "There is not enough information in the record to write a summary."
            lines = []
            for idx, text in facts[:8]:
                first = re.split(r"(?<=[.!?])\s+", text.strip())[0].rstrip(".!?")
                lines.append(f"{first} [{idx}].")
            return " ".join(lines)
        if "TASK: plan" in system:
            return json.dumps({"steps": ["search_slots", "propose", "await_approval", "book_appointment"]})
        return "OK"

    def complete(self, messages: list[Message], max_tokens: int, timeout: float) -> Completion:
        text = self._answer(messages)
        return Completion(text=text, input_tokens=sum(rough_tokens(m.content) for m in messages), output_tokens=rough_tokens(text))

    def stream(self, messages: list[Message], max_tokens: int, timeout: float) -> Iterator[str]:
        text = self._answer(messages)
        for word in re.findall(r"\S+\s*", text):
            yield word
