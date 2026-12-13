import os
import subprocess
from pathlib import Path

import pytest

TEST_DB = os.environ.get("TEST_DATABASE_URL", "postgresql://medicore:medicore-dev@localhost:5433/medicore_test")
os.environ["DATABASE_URL"] = TEST_DB
os.environ["AI_PROVIDER"] = "mock"
os.environ["AI_ENABLED"] = "true"
os.environ["RATE_LIMIT_PER_MINUTE"] = "10000"

API_DIR = Path(__file__).resolve().parents[2] / "api"


def reseed() -> None:
    """Loads the shared synthetic data set into the test database."""
    subprocess.run(["npx", "tsx", "src/db/seed.ts"], cwd=API_DIR, check=True, capture_output=True,
                   env={**os.environ, "NODE_ENV": "test"})


@pytest.fixture(scope="session", autouse=True)
def seeded():
    reseed()
    yield


@pytest.fixture
def fresh():
    reseed()
    yield


@pytest.fixture
def conn():
    from medicore_ai.db import connect
    with connect() as c:
        yield c


def headers(actor_id: int, role: str, allowed: str = "all") -> dict:
    return {"x-actor-id": str(actor_id), "x-actor-role": role, "x-allowed-patients": allowed}
