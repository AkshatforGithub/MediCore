"""Deterministic local embedding: hashed word and bigram features, L2-normalised.
Works offline and gives stable results for tests and evaluation."""
import hashlib
import math
import re

DIM = 256
_WORD = re.compile(r"[a-z0-9]+")
_STOP = frozenset("a an and the of for to in on at by with was were is are be been it this that as or from after before no not".split())


def _bucket(token: str) -> tuple[int, float]:
    h = hashlib.sha256(token.encode()).digest()
    return int.from_bytes(h[:4], "big") % DIM, (1.0 if h[4] & 1 else -1.0)


def embed(text: str) -> list[float]:
    words = [w for w in _WORD.findall(text.lower()) if w not in _STOP]
    vec = [0.0] * DIM
    for tok in words + [f"{a} {b}" for a, b in zip(words, words[1:])]:
        i, sign = _bucket(tok)
        vec[i] += sign
    norm = math.sqrt(sum(v * v for v in vec)) or 1.0
    return [v / norm for v in vec]


def to_pg(vec: list[float]) -> str:
    return "[" + ",".join(f"{v:.6f}" for v in vec) + "]"
