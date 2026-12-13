import json
import logging
import re
import sys
import time

_PHONE = re.compile(r"\+?\d[\d -]{7,}\d")
_EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.]+")


def redact(text: str) -> str:
    """Removes phone numbers and email addresses before text is logged or sent to a model."""
    return _EMAIL.sub("[email]", _PHONE.sub("[phone]", text))


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        out = {"time": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "level": record.levelname.lower(), "msg": redact(record.getMessage())}
        extra = getattr(record, "fields", None)
        if isinstance(extra, dict):
            out.update(extra)
        return json.dumps(out, default=str)


def setup_logging(level: str = "INFO") -> None:
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonFormatter())
    root = logging.getLogger()
    root.handlers[:] = [handler]
    root.setLevel(level)


log = logging.getLogger("medicore_ai")


def info(msg: str, **fields) -> None:
    log.info(msg, extra={"fields": fields})


def warn(msg: str, **fields) -> None:
    log.warning(msg, extra={"fields": fields})
