"""Chunks approved record text into pgvector and searches it within the caller's access scope."""
import hashlib

from psycopg import Connection

from .config import get_settings
from .context import Caller
from .embeddings import embed, to_pg
from .records import ai_consent, load_facts

CHUNK_CHARS = 400
OVERLAP = 60


def chunk(text: str, size: int = CHUNK_CHARS, overlap: int = OVERLAP) -> list[str]:
    text = " ".join(text.split())
    if not text:
        return []
    out, start = [], 0
    while start < len(text):
        end = min(len(text), start + size)
        if end < len(text):
            space = text.rfind(" ", start + size // 2, end)
            end = space if space > start else end
        out.append(text[start:end].strip())
        if end >= len(text):
            break
        start = max(end - overlap, start + 1)
    return [c for c in out if c]


def ingest_patient(conn: Connection, patient_id: int) -> dict:
    """Idempotent: unchanged sources are skipped, changed ones replaced, removed ones soft-deleted."""
    version = get_settings().embed_version
    if not ai_consent(conn, patient_id):
        conn.execute("UPDATE document_chunks SET deleted_at = now() WHERE patient_id = %s AND deleted_at IS NULL", (patient_id,))
        return {"patient_id": patient_id, "indexed": 0, "skipped": 0, "removed": "all", "reason": "no_ai_consent"}

    by_source: dict[tuple[str, int], list[str]] = {}
    for f in load_facts(conn, patient_id):
        by_source.setdefault((f.source_type, f.source_id), []).append(f.text)

    indexed = skipped = 0
    for (stype, sid), texts in by_source.items():
        body = " ".join(texts)
        digest = hashlib.sha256(body.encode()).hexdigest()
        live = conn.execute(
            """SELECT content_hash FROM document_chunks WHERE source_type = %s AND source_id = %s
               AND embed_version = %s AND deleted_at IS NULL LIMIT 1""", (stype, sid, version)).fetchone()
        if live and live["content_hash"] == digest:
            skipped += 1
            continue
        conn.execute("DELETE FROM document_chunks WHERE source_type = %s AND source_id = %s AND embed_version = %s",
                     (stype, sid, version))
        for i, piece in enumerate(chunk(body)):
            conn.execute(
                """INSERT INTO document_chunks (patient_id, source_type, source_id, chunk_index, content, content_hash,
                   embedding, embed_version, access_scope) VALUES (%s,%s,%s,%s,%s,%s,%s::vector,%s,'clinical')""",
                (patient_id, stype, sid, i, piece, digest, to_pg(embed(piece)), version))
        indexed += 1

    keep = [f"{t}:{i}" for t, i in by_source]
    removed = conn.execute(
        """UPDATE document_chunks SET deleted_at = now() WHERE patient_id = %s AND deleted_at IS NULL
           AND NOT (source_type || ':' || source_id = ANY(%s)) RETURNING id""", (patient_id, keep)).fetchall()
    return {"patient_id": patient_id, "indexed": indexed, "skipped": skipped, "removed": len(removed)}


def search(conn: Connection, caller: Caller, query: str, patient_id: int | None = None, k: int = 5) -> list[dict]:
    """Nearest chunks the caller may see: their patients only, live rows only, AI consent required."""
    if caller.allowed_patients is not None and not caller.allowed_patients:
        return []
    if patient_id is not None and not caller.may_read(patient_id):
        return []
    filters = ["c.deleted_at IS NULL", "c.access_scope = 'clinical'", "c.embed_version = %(ver)s",
               """EXISTS (SELECT 1 FROM consents s WHERE s.patient_id = c.patient_id
                  AND s.scope = 'ai_processing' AND s.status = 'granted')"""]
    params: dict = {"q": to_pg(embed(query)), "ver": get_settings().embed_version, "k": max(1, min(k, 20))}
    if caller.allowed_patients is not None:
        filters.append("c.patient_id = ANY(%(allowed)s)")
        params["allowed"] = list(caller.allowed_patients)
    if patient_id is not None:
        filters.append("c.patient_id = %(pid)s")
        params["pid"] = patient_id
    rows = conn.execute(
        f"""SELECT c.id, c.patient_id, c.source_type, c.source_id, c.chunk_index, c.content,
                   1 - (c.embedding <=> %(q)s::vector) AS score
            FROM document_chunks c WHERE {' AND '.join(filters)}
            ORDER BY c.embedding <=> %(q)s::vector LIMIT %(k)s""", params).fetchall()
    return [{**r, "score": round(float(r["score"]), 4)} for r in rows]
