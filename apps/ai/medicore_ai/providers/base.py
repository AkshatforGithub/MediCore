from dataclasses import dataclass, field
from typing import Iterator, Protocol


class ProviderError(Exception):
    """The model provider failed or timed out; safe to retry or fall back."""


@dataclass
class Message:
    role: str  # system | user | assistant
    content: str


@dataclass
class Completion:
    text: str
    input_tokens: int = 0
    output_tokens: int = 0
    meta: dict = field(default_factory=dict)


class Provider(Protocol):
    name: str
    model: str

    def complete(self, messages: list[Message], max_tokens: int, timeout: float) -> Completion: ...

    def stream(self, messages: list[Message], max_tokens: int, timeout: float) -> Iterator[str]: ...


def rough_tokens(text: str) -> int:
    return max(1, len(text) // 4)
