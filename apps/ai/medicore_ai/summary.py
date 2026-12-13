"""Grounded patient summary, streamed as Server-Sent Events."""
import json
from typing import Iterator

from . import prompts, telemetry
from .context import Caller
from .db import connect
from .logs import warn
from .providers.base import Message, ProviderError, rough_tokens
from .providers.resilient import Resilient
from .records import load_facts, patient_label
from .safety import check_citations, safe_output

PROMPT_VERSION = "summary.v1"


def sse(event: str, data: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(data)}\n\n"


class NotFound(Exception):
    pass


def prepare(caller: Caller, patient_id: int):
    with connect() as conn:
        label = patient_label(conn, patient_id)
        if label is None:
            raise NotFound()
        facts = load_facts(conn, patient_id)
    prompt = prompts.load(PROMPT_VERSION)
    numbered = "\n".join(f"[{i}] {f.text}" for i, f in enumerate(facts, 1))
    messages = [Message("system", prompt.system), Message("user", prompt.render(patient_label=label, facts=numbered or "(none)"))]
    return prompt, facts, messages


def stream_summary(caller: Caller, patient_id: int, llm: Resilient, correlation_id: str) -> Iterator[str]:
    prompt, facts, messages = prepare(caller, patient_id)
    sources = [{"n": i, **f.ref(), "text": f.text} for i, f in enumerate(facts, 1)]
    yield sse("meta", {"correlationId": correlation_id, "promptVersion": prompt.version, "sources": sources})

    if not facts:
        yield sse("token", {"text": "There is no recorded information to summarise yet."})
        yield sse("done", {"grounded": True, "degraded": False})
        return

    parts: list[str] = []
    state = {"provider": "none", "model": "none", "outcome": "cancelled", "error": None}
    timer = telemetry.Timer().__enter__()
    try:
        try:
            tokens, provider, degraded = llm.stream(messages, prompt.max_output_tokens)
            state["provider"], state["model"] = provider.name, provider.model
            for tok in tokens:
                parts.append(tok)
                yield sse("token", {"text": safe_output(tok)})
            check = check_citations("".join(parts), len(facts))
            state["outcome"] = "ok" if check["grounded"] else "ungrounded"
            yield sse("done", {**check, "degraded": degraded,
                               "notice": "Generated from the record. Check against the sources before acting."})
        except ProviderError as e:
            state["outcome"], state["error"] = "provider_error", str(e)[:40]
            warn("summary provider failed", correlation_id=correlation_id, error=state["error"])
            yield sse("error", {"code": "AI_UNAVAILABLE", "message": "The assistant is unavailable. The record itself is still available."})
    finally:
        timer.__exit__(None, None, None)
        telemetry.record(correlation_id, caller.actor_id, "summary", prompt_version=prompt.version,
                         provider=state["provider"], model=state["model"], latency_ms=timer.ms,
                         input_tokens=sum(rough_tokens(m.content) for m in messages),
                         output_tokens=rough_tokens("".join(parts)) if parts else 0,
                         outcome=state["outcome"], error_code=state["error"])
