import os
from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: str = "postgresql://medicore:medicore-dev@localhost:5433/medicore"
    # On Vercel the API is reached through the project's production domain.
    api_url: str = (f"https://{os.environ['VERCEL_PROJECT_PRODUCTION_URL']}"
                    if os.environ.get("VERCEL_PROJECT_PRODUCTION_URL") else "http://localhost:4000")

    ai_enabled: bool = True
    ai_provider: str = "mock"  # mock | openai
    ai_base_url: str = ""
    ai_model: str = ""
    ai_api_key: str = ""
    ai_timeout_s: float = 20.0
    ai_max_retries: int = 2
    ai_max_output_tokens: int = 400

    embed_version: str = "hash-v2"
    rate_limit_per_minute: int = 20
    agent_max_search_days: int = 7
    agent_max_booking_attempts: int = 2


@lru_cache
def get_settings() -> Settings:
    return Settings()
