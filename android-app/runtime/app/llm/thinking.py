"""Thinking options belong to a provider, endpoint and model, never to a project."""

import re
from contextvars import ContextVar
from urllib.parse import quote

import httpx

from app.core.exceptions import ValidationException
from app.core.security import decrypt_api_key
from app.llm.providers.base import native_endpoint
from app.llm.providers.deepseek import DeepSeekProvider
from app.llm.providers.openai import GPT6_SUPPORTS_NONE


# Context is copied into child tasks, including SSE producers. A cached provider
# must never be mutated to apply one writer's choice to a request.
request_depth: ContextVar[str | None] = ContextVar("request_depth", default=None)
LEVEL = re.compile(r"[a-zA-Z0-9_-]{1,32}")
_STANDARD = ("low", "medium", "high")
_EXTENDED = (*_STANDARD, "xhigh", "max")


def validate_levels(values: object) -> list[str]:
    if (
        not isinstance(values, list)
        or len(values) > 32
        or any(not isinstance(value, str) or not LEVEL.fullmatch(value) for value in values)
    ):
        raise ValidationException("思考档位最多 32 个，每项限 1–32 位字母、数字、下划线或连字符")
    return list(dict.fromkeys(values))


def model_levels(provider: str, model: str, base_url: str) -> list[str]:
    """Conservative fallbacks only for documented models on native endpoints."""
    if not native_endpoint(provider, base_url):
        return []
    name = re.sub(r"-(?:\d{4}-\d{2}-\d{2}|\d{8})$", "", model.strip().lower())
    if provider == "deepseek" and DeepSeekProvider.supports_responses_model(name):
        return ["none", "low", "high", "max"]
    if provider == "openai":
        if name in GPT6_SUPPORTS_NONE:
            return ["none", *_EXTENDED] if GPT6_SUPPORTS_NONE[name] else list(_EXTENDED)
        if name in {"gpt-5.2", "gpt-5.4", "gpt-5.4-mini", "gpt-5.4-nano", "gpt-5.5"}:
            return ["none", *_STANDARD, "xhigh"]
        if name == "gpt-5.1":
            return ["none", *_STANDARD]
        if name in {"gpt-5", "gpt-5-mini", "gpt-5-nano"}:
            return ["minimal", *_STANDARD]
        if name in {"o1", "o3", "o3-mini", "o4-mini"}:
            return list(_STANDARD)
    if provider == "anthropic":
        if name in {"claude-sonnet-4-6", "claude-opus-4-6"}:
            return ["none", *_STANDARD, "max"]
        if name in {
            "claude-opus-4-7",
            "claude-opus-4-8",
            "claude-opus-5",
            "claude-sonnet-5",
            "claude-haiku-5-5",
        }:
            return ["none", *_EXTENDED]
        if name in {"claude-opus-5-5", "claude-sonnet-5-5"}:
            return list(_EXTENDED)
        if name in {"claude-haiku-4-5", "claude-sonnet-4-5"}:
            return ["none", "1024", "2048"]
    if provider == "google":
        name = name.removeprefix("models/").removesuffix("-preview")
        if name in {"gemini-4-neon", "gemini-4-hydrogen"}:
            return [*_STANDARD, "xhigh"]
        if name in {"gemini-3.1-pro", "gemini-3.8-flash", "gemini-4-argon", "gemini-4-carbon"}:
            return list(_STANDARD)
        if name in {"gemini-3-pro", "gemini-3.0-pro"}:
            return ["low", "high"]
        if name in {
            "gemini-3-flash",
            "gemini-3.0-flash",
            "gemini-3.1-flash-lite",
            "gemini-3.5-flash",
            "gemini-3.5-flash-lite",
            "gemini-3.6-flash",
        }:
            return ["minimal", *_STANDARD]
        if name in {"gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-2.5-pro"}:
            budgets = ["1024", "4096", "8192", "16384"]
            return budgets if name == "gemini-2.5-pro" else ["0", *budgets]
    return []


def supported_levels(provider: str, model: str, base_url: str, params: dict) -> list[str]:
    # An explicit empty list means the endpoint does not support thinking.
    if "_thinking_levels" in params:
        return validate_levels(params["_thinking_levels"])
    return model_levels(provider, model, base_url)


def validate_depth(depth: str | None, levels: list[str]) -> None:
    if depth is not None and depth not in levels:
        raise ValidationException("当前 API 和模型不支持该思考深度，请重新选择")


def metadata_levels(model: dict) -> list[str] | None:
    """Read explicit enums only. A boolean 'reasoning supported' isn't an enum."""
    capabilities = model.get("capabilities")
    if not isinstance(capabilities, dict):
        capabilities = {}
    for source in (model, capabilities):
        for key in (
            "thinking_levels",
            "thinkingLevels",
            "supported_thinking_levels",
            "reasoning_efforts",
            "supported_reasoning_efforts",
            "reasoning_effort",
            "supported_reasoning_levels",
            "reasoning_effort_levels",
        ):
            value = source.get(key)
            if isinstance(value, dict):
                value = value.get("enum", value.get("levels"))
            if isinstance(value, list):
                return validate_levels(value)
        for key in ("reasoning", "thinking"):
            section = source.get(key)
            if isinstance(section, dict):
                for field in (
                    "efforts",
                    "levels",
                    "supported_efforts",
                    "supported_levels",
                    "effort",
                ):
                    if isinstance(section.get(field), dict) and "enum" in section[field]:
                        return validate_levels(section[field]["enum"])
                    if isinstance(section.get(field), list):
                        return validate_levels(section[field])
    if model.get("thinking") is False or capabilities.get("reasoning") is False:
        return []
    # Anthropic models expose a per-effort supported flag.
    effort = capabilities.get("effort")
    if isinstance(effort, dict):
        thinking = capabilities.get("thinking") or {}
        types = thinking.get("types") if isinstance(thinking, dict) else None
        disabled = types.get("disabled") if isinstance(types, dict) else None
        can_disable = isinstance(disabled, dict) and disabled.get("supported") is True
        enabled = types.get("enabled") if isinstance(types, dict) else None
        adaptive = types.get("adaptive") if isinstance(types, dict) else None
        if (
            isinstance(enabled, dict)
            and enabled.get("supported") is True
            and isinstance(adaptive, dict)
            and adaptive.get("supported") is False
        ):
            return (["none"] if can_disable else []) + ["1024", "2048"]
        if effort.get("supported") is False:
            return []
        levels = [
            key
            for key in _EXTENDED
            if isinstance(effort.get(key), dict) and effort[key].get("supported") is True
        ]
        if levels:
            if can_disable:
                levels.insert(0, "none")
            return levels
    return None


async def discover_levels(config) -> list[str]:
    """Opt-in model lookup. Never run completion probes or follow key-bearing redirects."""
    key = decrypt_api_key(config.api_key_encrypted)
    name = config.model_name.strip()
    if config.provider == "google":
        name = name.removeprefix("models/")
        headers = {"x-goog-api-key": key}
    elif config.provider == "anthropic":
        headers = {"x-api-key": key, "anthropic-version": "2023-06-01"}
    else:
        headers = {"Authorization": f"Bearer {key}"}
    if not name or name in {".", ".."}:
        raise ValidationException("请先填写模型名")
    base = config.base_url.rstrip("/") + "/models"
    async with httpx.AsyncClient(timeout=10, follow_redirects=False) as client:
        for url in (f"{base}/{quote(name, safe='')}", base):
            try:
                response = await client.get(url, headers=headers)
                if response.status_code in {401, 403}:
                    raise ValidationException("读取模型信息失败，请检查 API 密钥和权限")
                if not response.is_success:
                    continue
                payload = response.json()
            except (httpx.HTTPError, httpx.InvalidURL, ValueError):
                continue
            if not isinstance(payload, dict):
                continue
            items = payload.get("data", payload.get("models", payload))
            if isinstance(items, dict):
                items = [items] if url != base else []
            if not isinstance(items, list):
                continue
            for item in items:
                if not isinstance(item, dict):
                    continue
                identity = item.get("id") or item.get("name")
                if identity not in (name, f"models/{name}") and (identity or url == base):
                    continue
                levels = metadata_levels(item)
                if levels is not None:
                    return levels
    raise ValidationException("未能从模型接口读取档位，请核对连接或按 API 文档填写")
