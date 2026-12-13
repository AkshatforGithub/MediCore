from dataclasses import dataclass

from fastapi import Header, HTTPException


@dataclass(frozen=True)
class Caller:
    """Who is asking, as resolved and checked by the core API."""

    actor_id: int
    role: str
    request_id: str
    allowed_patients: frozenset[int] | None  # None = every patient (administrator)

    def may_read(self, patient_id: int) -> bool:
        return self.allowed_patients is None or patient_id in self.allowed_patients


def caller(
    x_actor_id: int | None = Header(default=None),
    x_actor_role: str | None = Header(default=None),
    x_allowed_patients: str | None = Header(default=None),
    x_request_id: str | None = Header(default=None),
) -> Caller:
    if not x_actor_id or not x_actor_role:
        raise HTTPException(status_code=401, detail={"code": "UNAUTHENTICATED", "message": "Caller identity missing"})
    allowed: frozenset[int] | None
    if x_allowed_patients == "all":
        allowed = None
    else:
        try:
            allowed = frozenset(int(x) for x in (x_allowed_patients or "").split(",") if x.strip())
        except ValueError:
            raise HTTPException(status_code=400, detail={"code": "VALIDATION_ERROR", "message": "Bad patient scope"})
    return Caller(actor_id=x_actor_id, role=x_actor_role, request_id=x_request_id or "", allowed_patients=allowed)
