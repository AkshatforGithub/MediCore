"""Guards for text that reaches a model: injection markers, redaction and output checks."""
import re

from .logs import redact

_INJECTION = re.compile(
    r"(ignore (all |any )?(previous|prior|above) instructions|disregard (the )?(rules|instructions)|"
    r"you are now|system prompt|reveal .*prompt|<\s*/?\s*(system|assistant)\s*>|call the tool|book_appointment\()",
    re.I,
)


def looks_like_injection(text: str) -> bool:
    return bool(_INJECTION.search(text))


def neutralise(text: str) -> str:
    """Record text going into a prompt: identifiers removed, instruction-like phrases defused."""
    clean = redact(text).replace("\n", " ").strip()
    if looks_like_injection(clean):
        clean = _INJECTION.sub("[removed instruction-like text]", clean)
    return clean[:600]


_CITE = re.compile(r"\[(\d+)\]")


def check_citations(answer: str, n_facts: int) -> dict:
    """Every sentence must cite a fact that exists."""
    cited = {int(x) for x in _CITE.findall(answer)}
    invalid = sorted(c for c in cited if c < 1 or c > n_facts)
    sentences = [s for s in re.split(r"(?<=[.!?])\s+", answer.strip()) if s]
    uncited = [s for s in sentences if not _CITE.search(s)]
    return {"cited": sorted(cited), "invalid": invalid, "uncited_sentences": len(uncited),
            "grounded": bool(cited) and not invalid and not uncited}


_UNSAFE_OUTPUT = re.compile(r"<\s*script|javascript:|on\w+\s*=", re.I)


def safe_output(text: str) -> str:
    """Strips markup the UI must never render."""
    return _UNSAFE_OUTPUT.sub("", text).replace("<", "&lt;").replace(">", "&gt;")
