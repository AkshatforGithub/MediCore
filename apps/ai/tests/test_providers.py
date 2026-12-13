import pytest

from medicore_ai.providers.base import Completion, Message, ProviderError
from medicore_ai.providers.mock import MockProvider
from medicore_ai.providers.resilient import Resilient
from medicore_ai.safety import check_citations, safe_output

MSGS = [Message("system", "TASK: summary"), Message("user", "FACTS:\n[1] LDL was 162 mg/dL\n[2] Atorvastatin active")]


class Flaky:
    name, model = "flaky", "f-1"

    def __init__(self, fail_times: int):
        self.fail_times, self.calls = fail_times, 0

    def complete(self, messages, max_tokens, timeout):
        self.calls += 1
        if self.calls <= self.fail_times:
            raise ProviderError("timeout")
        return Completion(text="ok [1].")

    def stream(self, messages, max_tokens, timeout):
        self.calls += 1
        if self.calls <= self.fail_times:
            raise ProviderError("timeout")
        yield "ok "
        yield "[1]."


def test_mock_is_deterministic_and_cites_facts():
    a = MockProvider().complete(MSGS, 100, 1).text
    assert a == MockProvider().complete(MSGS, 100, 1).text
    assert check_citations(a, 2)["grounded"]


def test_retries_then_succeeds():
    flaky = Flaky(fail_times=2)
    out, used, degraded = Resilient(flaky, retries=2, sleep=lambda s: None).complete(MSGS, 10)
    assert out.text == "ok [1]." and used is flaky and not degraded and flaky.calls == 3


def test_falls_back_when_retries_run_out():
    out, used, degraded = Resilient(Flaky(fail_times=9), MockProvider(), retries=1, sleep=lambda s: None).complete(MSGS, 10)
    assert degraded and used.name == "mock"


def test_raises_without_fallback():
    with pytest.raises(ProviderError):
        Resilient(Flaky(fail_times=9), None, retries=1, sleep=lambda s: None).complete(MSGS, 10)


def test_stream_retries_before_first_token():
    it, _, degraded = Resilient(Flaky(fail_times=1), retries=1, sleep=lambda s: None).stream(MSGS, 10)
    assert "".join(it) == "ok [1]." and not degraded


def test_citation_check_catches_invented_sources():
    assert not check_citations("LDL high [7].", 2)["grounded"]
    assert not check_citations("LDL high. Statin started [2].", 2)["grounded"]


def test_output_cannot_carry_markup():
    assert "<script" not in safe_output('<script>alert(1)</script>')
