"""Application configuration loaded from environment / .env.

Single source of truth for runtime settings. Business code must read
DATABASE_URL from here, never hardcode a second copy.
"""
from functools import lru_cache
import os
from typing import Literal

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    byok_connection_version: str = ""
    personal_requirement_skill_proof: bool = False
    personal_ai: bool = False
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_env: str = "local"
    database_url: str = "sqlite:///./data/joblens.db"
    career_agent_checkpoint_path: str = "./data/career-agent-runtime.db"
    profile_extractor_provider: str = "disabled"
    profile_extractor_model: str = ""
    profile_extractor_api_style: Literal["responses", "chat_completions"] = "responses"
    profile_extractor_enable_thinking: bool | None = None
    profile_extractor_max_completion_tokens: int | None = None
    profile_extractor_timeout_seconds: float = 60.0
    requirement_extractor_provider: str = "disabled"
    requirement_extractor_model: str = ""
    requirement_extractor_api_style: Literal["responses", "chat_completions"] = "responses"
    requirement_extractor_enable_thinking: bool | None = None
    requirement_extractor_max_completion_tokens: int | None = None
    requirement_extractor_timeout_seconds: float = 60.0
    requirement_extractor_circuit_failure_threshold: int = 0
    requirement_extractor_circuit_cooldown_seconds: float = 30.0
    requirement_extractor_fallback_provider: str = "disabled"
    requirement_extractor_fallback_model: str = ""
    semantic_match_provider: str = "disabled"
    semantic_match_model: str = ""
    semantic_match_api_style: Literal["responses", "chat_completions"] = "responses"
    semantic_match_enable_thinking: bool | None = None
    semantic_match_max_completion_tokens: int | None = None
    semantic_match_timeout_seconds: float = 60.0
    career_intent_provider: str = "disabled"
    career_intent_model: str = ""
    career_intent_api_style: Literal["responses", "chat_completions"] = "chat_completions"
    career_intent_enable_thinking: bool | None = None
    career_intent_max_completion_tokens: int | None = None
    career_intent_timeout_seconds: float = 60.0
    career_intent_max_rate_limit_retries: int = 4
    career_intent_min_request_interval_seconds: float = 0.0
    requirement_acceptance_private_root: str | None = None
    openai_api_key: str | None = None
    openai_base_url: str = "https://api.openai.com/v1"
    web_base_url: str = "http://localhost:3000"


@lru_cache
def get_settings() -> Settings:
    if os.environ.get("JOBLENS_LOCAL_PRODUCT") == "1":
        # The personal launcher opts into exactly one configuration file.
        configured = Settings(_env_file=os.environ.get("JOBLENS_LOCAL_CONFIG") or None)
        stages = ("profile_extractor", "requirement_extractor", "semantic_match")
        return configured.model_copy(update={
            f"{stage}_provider": "openai" if getattr(configured, f"{stage}_provider").strip().casefold() == "openai" else "disabled"
            for stage in stages
        } | {"personal_requirement_skill_proof": True})
    return Settings()


settings = get_settings()
