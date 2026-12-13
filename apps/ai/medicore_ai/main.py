from contextlib import asynccontextmanager
from datetime import date, timedelta
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, File, HTTPException, Query, Request, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field, PositiveInt

from . import agent, analytics, processing, retrieval, summary, telemetry
from .api_client import ApiClient
from .config import get_settings
from .context import Caller, caller
from .db import close_pool, connect
from .logs import setup_logging
from .providers.resilient import Resilient, default_llm
from .tools import ToolGateway, json_schemas


@asynccontextmanager
async def lifespan(_app: FastAPI):
    setup_logging()
    yield
    close_pool()


app = FastAPI(title="MediCore AI service", version="1.0.0", lifespan=lifespan)
limiter = telemetry.RateLimiter(get_settings().rate_limit_per_minute)


def err(status: int, code: str, message: str) -> HTTPException:
    return HTTPException(status_code=status, detail={"code": code, "message": message})


@app.exception_handler(HTTPException)
async def http_error(request: Request, exc: HTTPException):
    detail = exc.detail if isinstance(exc.detail, dict) else {"code": "ERROR", "message": str(exc.detail)}
    return JSONResponse(status_code=exc.status_code,
                        content={"error": {**detail, "requestId": request.headers.get("x-request-id")}})


@app.exception_handler(Exception)
async def unhandled(request: Request, exc: Exception):
    import logging
    logging.getLogger("medicore_ai").exception("unhandled error")
    return JSONResponse(status_code=500, content={"error": {"code": "INTERNAL_ERROR", "message": "Something went wrong",
                                                            "requestId": request.headers.get("x-request-id")}})


# Dependencies, replaced in tests
def get_llm() -> Resilient:
    return default_llm()


def get_gateway() -> ToolGateway:
    return ToolGateway(ApiClient())


def require_roles(*roles: str):
    def check(c: Annotated[Caller, Depends(caller)]) -> Caller:
        if c.role not in roles:
            raise err(403, "FORBIDDEN", "Your role cannot use this")
        return c
    return check


def require_ai(c: Annotated[Caller, Depends(caller)]) -> Caller:
    if not get_settings().ai_enabled:
        raise err(503, "AI_UNAVAILABLE", "AI features are turned off")
    if not limiter.allow(c.actor_id):
        raise err(429, "RATE_LIMITED", "Too many assistant requests, wait a minute")
    return c


# Health
@app.get("/health")
def health():
    s = get_settings()
    return {"status": "ok", "ai_enabled": s.ai_enabled, "provider": s.ai_provider}


@app.get("/ready")
def ready():
    try:
        with connect() as conn:
            conn.execute("SELECT 1")
    except Exception:
        return JSONResponse(status_code=503, content={"status": "not_ready", "database": "down"})
    return {"status": "ready", "database": "up"}


# Analytics
def _range(start: date | None, end: date | None) -> tuple[date, date]:
    end = end or date.today()
    start = start or end - timedelta(days=30)
    if start > end:
        raise err(400, "VALIDATION_ERROR", "start must be on or before end")
    if (end - start).days > 366:
        raise err(400, "VALIDATION_ERROR", "range can be at most one year")
    return start, end


Analyst = Annotated[Caller, Depends(require_roles("admin", "doctor"))]


@app.get("/analytics/utilization")
def utilization(_c: Analyst, start: date | None = None, end: date | None = None):
    s, e = _range(start, end)
    with connect() as conn:
        return {"data": analytics.utilization(conn, s, e), "meta": {"start": s, "end": e}}


@app.get("/analytics/wait-times")
def wait_times(_c: Analyst, start: date | None = None, end: date | None = None):
    s, e = _range(start, end)
    with connect() as conn:
        return {"data": analytics.wait_times(conn, s, e), "meta": {"start": s, "end": e}}


@app.get("/analytics/lab-turnaround")
def lab_turnaround(_c: Analyst, start: date | None = None, end: date | None = None):
    s, e = _range(start, end)
    with connect() as conn:
        return {"data": analytics.lab_turnaround(conn, s, e), "meta": {"start": s, "end": e}}


@app.get("/analytics/population")
def population(_c: Analyst):
    with connect() as conn:
        return {"data": analytics.population(conn)}


# CSV processing
MAX_UPLOAD = 5 * 1024 * 1024


async def _read_upload(file: UploadFile) -> bytes:
    raw = await file.read(MAX_UPLOAD + 1)
    if len(raw) > MAX_UPLOAD:
        raise err(413, "FILE_TOO_LARGE", "File is larger than 5 MB")
    return raw


@app.post("/process/labs")
async def process_labs(_c: Annotated[Caller, Depends(require_roles("admin", "lab_tech"))], file: UploadFile = File(...)):
    try:
        return {"data": processing.process_labs(await _read_upload(file))}
    except ValueError as e:
        raise err(400, "INVALID_FILE", str(e))


@app.post("/process/appointments")
async def process_appointments(_c: Annotated[Caller, Depends(require_roles("admin"))], file: UploadFile = File(...)):
    try:
        return {"data": processing.process_appointments(await _read_upload(file))}
    except ValueError as e:
        raise err(400, "INVALID_FILE", str(e))


# Retrieval
class IngestIn(BaseModel):
    patient_id: PositiveInt


class SearchIn(BaseModel):
    query: str = Field(min_length=2, max_length=500)
    patient_id: PositiveInt | None = None
    k: int = Field(default=5, ge=1, le=20)


@app.post("/retrieval/ingest")
def ingest(body: IngestIn, c: Annotated[Caller, Depends(require_ai)]):
    if not c.may_read(body.patient_id):
        raise err(403, "FORBIDDEN", "You do not have access to this patient")
    with connect() as conn:
        return {"data": retrieval.ingest_patient(conn, body.patient_id)}


@app.post("/retrieval/search")
def search(body: SearchIn, c: Annotated[Caller, Depends(require_ai)]):
    with connect() as conn:
        hits = retrieval.search(conn, c, body.query, body.patient_id, body.k)
    return {"data": hits, "meta": {"embedVersion": get_settings().embed_version}}


# Assistant
class SummaryIn(BaseModel):
    patient_id: PositiveInt


@app.post("/assist/summary")
def assist_summary(body: SummaryIn, c: Annotated[Caller, Depends(require_ai)], llm: Annotated[Resilient, Depends(get_llm)]):
    if not c.may_read(body.patient_id):
        raise err(403, "FORBIDDEN", "You do not have access to this patient")
    cid = telemetry.new_correlation_id()
    try:
        summary.prepare(c, body.patient_id)
    except summary.NotFound:
        raise err(404, "NOT_FOUND", "Patient not found")
    return StreamingResponse(summary.stream_summary(c, body.patient_id, llm, cid), media_type="text/event-stream",
                             headers={"x-correlation-id": cid, "cache-control": "no-cache"})


# Agent
class RunIn(BaseModel):
    patient_id: PositiveInt
    reason: str = Field(default="Follow-up", max_length=200)


class DecisionIn(BaseModel):
    decision: Literal["approve", "reject"]


def _agent_call(fn, *args):
    try:
        return {"data": fn(*args)}
    except agent.AgentError as e:
        raise err(e.status, e.code, e.message)


@app.get("/tools")
def tools():
    return {"data": json_schemas()}


@app.post("/agent/runs", status_code=201)
async def start_run(body: RunIn, c: Annotated[Caller, Depends(require_ai)], gw: Annotated[ToolGateway, Depends(get_gateway)]):
    return await run_in_threadpool(_agent_call, agent.start, c, body.patient_id, body.reason, gw)


@app.get("/agent/runs/{run_id}")
def get_run(run_id: int, c: Annotated[Caller, Depends(caller)]):
    return _agent_call(agent.get, c, run_id)


@app.post("/agent/runs/{run_id}/decision")
async def decide(run_id: int, body: DecisionIn, c: Annotated[Caller, Depends(require_ai)],
                 gw: Annotated[ToolGateway, Depends(get_gateway)]):
    return await run_in_threadpool(_agent_call, agent.decide, c, run_id, body.decision, gw)
