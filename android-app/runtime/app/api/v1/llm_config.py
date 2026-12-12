import time
import re

import httpx

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_db
from app.models.llm_config import LLMConfig
from app.core.security import encrypt_api_key
from app.llm.providers.openai import OpenAIProvider, gpt6_model_family
from app.llm.providers.openai_compatible import OpenAICompatibleProvider
from app.llm.thinking import (
    discover_levels, model_levels, supported_levels, validate_depth, validate_levels,
)
from app.services.llm_orchestrator import PROVIDER_MAP, llm_orchestrator
from app.schemas.llm_config import (
    LLMConfigCreate,
    LLMConfigUpdate,
    LLMConfigResponse,
    LLMConfigTestResponse,
    ThinkingPreview,
)
from app.core.exceptions import LLMConfigNotFoundException, LLMConfigInactiveException

router = APIRouter()

MASKED_KEY = "****masked****"
TEST_CONNECTION_MAX_TOKENS = 64
REASONING_TEST_MAX_TOKENS = 4096


def _test_connection_kwargs(
    provider: str, model_name: str = "", depth: str | None = None,
    levels: list[str] | None = None,
) -> dict:
    if depth is not None:
        # Test the same setting the writer will use. Leave room for hidden
        # tokens, including explicit budget-based models.
        budget = int(depth) if depth.isdecimal() and provider in {"google", "anthropic"} else 0
        return {
            "max_tokens": min(32768, max(REASONING_TEST_MAX_TOKENS, budget + TEST_CONNECTION_MAX_TOKENS)),
            "_thinking_depth": depth,
        }
    kwargs = {"max_tokens": TEST_CONNECTION_MAX_TOKENS, "_thinking_depth": None}
    if provider == "deepseek":
        kwargs.update(
            {
                "_force_max_thinking": False,
                "thinking": None,
                "reasoning_effort": None,
            }
        )
    elif provider == "openai" and gpt6_model_family(model_name or OpenAIProvider.DEFAULT_MODEL):
        # The output limit includes hidden reasoning tokens, even for "OK".
        kwargs["max_tokens"] = REASONING_TEST_MAX_TOKENS
        if levels is None or "low" in levels:
            kwargs["reasoning"] = {"effort": "low"}
    return kwargs


def _safe_connection_error(error: Exception, provider: object) -> str:
    """Return a useful probe error without exposing credentials or query keys."""

    if isinstance(error, httpx.HTTPStatusError):
        return f"上游 API 返回 HTTP {error.response.status_code}"
    if isinstance(error, httpx.RequestError):
        return "无法连接上游 API"
    message = str(error) or error.__class__.__name__
    secret = getattr(provider, "api_key", None)
    if secret:
        message = message.replace(str(secret), "****")
    message = re.sub(r"(?i)([?&]key=)[^&\s]+", r"\1****", message)
    message = re.sub(
        r"(?i)(x-goog-api-key|authorization)\s*[:=]\s*[^,;\s]+",
        r"\1: ****",
        message,
    )
    return message[:500]


def _config_response(config: LLMConfig) -> dict:
    payload = LLMConfigResponse.model_validate(config).model_dump()
    params = config.default_params or {}
    payload["api_key_encrypted"] = MASKED_KEY
    payload["thinking_levels"] = supported_levels(
        config.provider, config.model_name, config.base_url, params
    )
    payload["thinking_depth"] = params.get("_thinking_depth")
    return payload


def _apply_thinking_settings(config: LLMConfig, changes: dict, *, switched=False):
    params = dict(config.default_params or {})
    # A different endpoint or model cannot inherit the previous model's enum.
    for key in ("thinking_levels", "thinking_depth"):
        if switched or key in changes:
            params.pop("_" + key, None)
        if changes.get(key) is not None:
            params["_" + key] = changes[key]
    if "_thinking_levels" in params:
        params["_thinking_levels"] = validate_levels(params["_thinking_levels"])
    levels = supported_levels(config.provider, config.model_name, config.base_url, params)
    if "thinking_levels" in changes and "thinking_depth" not in changes:
        if params.get("_thinking_depth") not in levels:
            params.pop("_thinking_depth", None)
    validate_depth(params.get("_thinking_depth"), levels)
    config.default_params = params


@router.post("/thinking-levels")
async def preview_thinking_levels(data: ThinkingPreview):
    return {"levels": model_levels(data.provider, data.model_name, data.base_url)}


@router.get("/{config_id}/thinking-levels")
async def discover_thinking_levels(config_id: str, db: AsyncSession = Depends(get_db)):
    config = await db.get(LLMConfig, config_id)
    if not config:
        raise LLMConfigNotFoundException()
    if not config.is_active:
        raise LLMConfigInactiveException()
    return {"levels": await discover_levels(config)}


@router.get("")
async def list_configs(db: AsyncSession = Depends(get_db)):
    from sqlalchemy import select

    result = await db.execute(select(LLMConfig))
    configs = result.scalars().all()
    return {"data": [_config_response(c) for c in configs]}


@router.get("/usage")
async def get_usage():
    """Read-only counters for this backend process; no credentials or prose."""
    return llm_orchestrator.usage_metrics.snapshot()


@router.get("/{config_id}")
async def get_config(
    config_id: str, db: AsyncSession = Depends(get_db)
):
    config = await db.get(LLMConfig, config_id)
    if not config:
        raise LLMConfigNotFoundException()
    return _config_response(config)


@router.post("", response_model=LLMConfigResponse, status_code=201)
async def create_config(
    data: LLMConfigCreate, db: AsyncSession = Depends(get_db)
):
    encrypted_key = encrypt_api_key(data.api_key)
    config = LLMConfig(
        provider=data.provider,
        api_key_encrypted=encrypted_key,
        base_url=data.base_url,
        model_name=data.model_name,
        default_params=data.default_params,
        rate_limit=data.rate_limit,
    )
    _apply_thinking_settings(config, data.model_dump(exclude_unset=True))
    db.add(config)
    await db.commit()
    await db.refresh(config)
    return _config_response(config)


@router.put("/{config_id}")
async def update_config(
    config_id: str,
    data: LLMConfigUpdate,
    db: AsyncSession = Depends(get_db),
):
    config = await db.get(LLMConfig, config_id)
    if not config:
        raise LLMConfigNotFoundException()
    update_data = data.model_dump(exclude_unset=True)
    if "api_key" in update_data and update_data["api_key"]:
        update_data["api_key_encrypted"] = encrypt_api_key(
            update_data.pop("api_key")
        )
    elif "api_key" in update_data:
        del update_data["api_key"]
    switched = any(
        key in update_data and update_data[key] != getattr(config, key)
        for key in ("provider", "model_name", "base_url")
    )
    thinking = {
        key: update_data.pop(key)
        for key in ("thinking_levels", "thinking_depth") if key in update_data
    }
    if "default_params" in update_data and not switched:
        # Keep independent top-level settings on updates from older clients.
        persisted = {
            key: value for key, value in (config.default_params or {}).items()
            if key in {"_thinking_depth", "_thinking_levels"}
        }
        update_data["default_params"] = {**persisted, **(update_data["default_params"] or {})}
    for key, value in update_data.items():
        setattr(config, key, value)
    _apply_thinking_settings(config, thinking, switched=switched)
    await db.commit()
    await db.refresh(config)
    llm_orchestrator.invalidate(config_id)
    return _config_response(config)


@router.delete("/{config_id}", status_code=204)
async def delete_config(
    config_id: str, db: AsyncSession = Depends(get_db)
):
    config = await db.get(LLMConfig, config_id)
    if not config:
        raise LLMConfigNotFoundException()
    await db.delete(config)
    await db.commit()
    llm_orchestrator.invalidate(config_id)


@router.post("/{config_id}/test", response_model=LLMConfigTestResponse)
async def test_config(
    config_id: str, db: AsyncSession = Depends(get_db)
):
    config = await db.get(LLMConfig, config_id)
    if not config:
        raise LLMConfigNotFoundException()
    if not config.is_active:
        raise LLMConfigInactiveException()

    provider = None
    try:
        provider_cls = PROVIDER_MAP.get(config.provider, OpenAICompatibleProvider)
        provider = provider_cls(
            {
                "provider": config.provider,
                "api_key_encrypted": config.api_key_encrypted,
                "base_url": config.base_url,
                "model_name": config.model_name,
                "default_params": config.default_params or {},
                "rate_limit": config.rate_limit,
            }
        )
        started = time.perf_counter()
        await llm_orchestrator.response_with_provider(
            config_id,
            provider,
            [
                {
                    "role": "system",
                    "content": "Connection check. Reply with the two uppercase letters OK and nothing else.",
                },
                {"role": "user", "content": "OK"},
            ],
            **_test_connection_kwargs(
                config.provider, config.model_name,
                (config.default_params or {}).get("_thinking_depth"),
                supported_levels(
                    config.provider, config.model_name, config.base_url, config.default_params or {}
                ),
            ),
        )
        latency_ms = int((time.perf_counter() - started) * 1000)
        return LLMConfigTestResponse(
            success=True,
            message="连接成功",
            model_info={
                "provider": config.provider,
                "model_name": config.model_name,
                "latency_ms": latency_ms,
            },
        )
    except Exception as e:
        return LLMConfigTestResponse(
            success=False,
            message=_safe_connection_error(e, provider),
            model_info=None,
        )
