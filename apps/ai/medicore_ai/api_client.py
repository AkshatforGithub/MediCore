"""Calls the core API on behalf of a user. The API applies its own access checks to every call."""
import httpx

from .config import get_settings


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


class ApiClient:
    def __init__(self, base_url: str | None = None, timeout: float = 10.0, transport: httpx.BaseTransport | None = None):
        self.base_url = (base_url or get_settings().api_url).rstrip("/")
        self.timeout = timeout
        self.transport = transport

    def _request(self, method: str, path: str, user_id: int, *, json: dict | None = None, headers: dict | None = None):
        try:
            with httpx.Client(base_url=self.base_url, timeout=self.timeout, transport=self.transport) as c:
                r = c.request(method, path, json=json, headers={"x-user-id": str(user_id), **(headers or {})})
        except httpx.HTTPError as e:
            raise ApiError(503, "API_UNAVAILABLE", type(e).__name__) from e
        body = r.json() if r.headers.get("content-type", "").startswith("application/json") else {}
        if r.status_code >= 400:
            err = body.get("error", {})
            raise ApiError(r.status_code, err.get("code", "ERROR"), err.get("message", "request failed"))
        return body

    def free_slots(self, user_id: int, doctor_id: int, date: str) -> list[dict]:
        return self._request("GET", f"/v1/doctors/{doctor_id}/slots?date={date}", user_id)["data"]

    def book(self, user_id: int, body: dict, idempotency_key: str) -> dict:
        return self._request("POST", "/v1/appointments", user_id, json=body, headers={"idempotency-key": idempotency_key})
