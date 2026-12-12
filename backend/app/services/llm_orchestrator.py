from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
import hashlib
import json
import logging
import time
from typing import Any, AsyncIterator
from weakref import WeakValueDictionary

from app.core.exceptions import LLMConfigInactiveException
from app.llm.contracts import LLMResult, LLMStreamEvent, LLMUsage
from app.llm.providers.anthropic import AnthropicProvider
from app.llm.providers.base import LLMProvider
from app.llm.providers.deepseek import DeepSeekProvider
from app.llm.providers.google import GoogleProvider
from app.llm.providers.openai import OpenAIProvider
from app.llm.providers.openai_compatible import OpenAICompatibleProvider
from app.llm.rate_limiter import TokenBucketRateLimiter
from app.llm.thinking import request_depth, supported_levels, validate_depth
from app.llm.usage_metrics import LLMUsageMetrics

PROVIDER_MAP = {
    "deepseek": DeepSeekProvider,
    "openai": OpenAIProvider,
    "anthropic": AnthropicProvider,
    "google": GoogleProvider,
    "openai_compatible": OpenAICompatibleProvider,
}

logger = logging.getLogger(__name__)


@dataclass
class _ProviderLoad:
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    generation: int = 0


class LLMOrchestrator:
    def __init__(self):
        self._providers: dict[str, LLMProvider] = {}
        self._fingerprints: dict[str, str] = {}
        self._rate_limiters: dict[str, TokenBucketRateLimiter] = {}
        self._loads: WeakValueDictionary[str, _ProviderLoad] = WeakValueDictionary()
        self.usage_metrics = LLMUsageMetrics()

    async def initialize(self, config_id: str, db_config_dict: dict) -> None:
        """Preload a provider; normal calls still verify the persisted config."""

        if db_config_dict.get("is_active") is False:
            raise LLMConfigInactiveException()
        self._install_provider(config_id, db_config_dict)

    def invalidate(self, config_id: str) -> None:
        """Forget decrypted credentials and rate state for one configuration."""

        self._providers.pop(config_id, None)
        self._fingerprints.pop(config_id, None)
        self._rate_limiters.pop(config_id, None)
        if (load := self._loads.get(config_id)) is not None:
            load.generation += 1

    @staticmethod
    def _apply_depth(provider: LLMProvider, kwargs: dict[str, Any]) -> None:
        depth = kwargs.pop("thinking_depth", request_depth.get())
        config = getattr(provider, "config", {})
        defaults = config.get("default_params") or {}
        if depth is None:
            depth = defaults.get("_thinking_depth")
        if depth is None and config.get("provider") != "deepseek":
            return
        levels = supported_levels(
            config["provider"], config.get("model_name") or "", config.get("base_url") or "",
            defaults,
        )
        if depth is None:
            if not levels:
                # Do not inject the old automatic max/low hints on unknown routes.
                kwargs["_force_max_thinking"] = False
                kwargs.pop("reasoning_effort", None)
            return
        validate_depth(depth, levels)
        kwargs["_thinking_depth"] = depth

    async def response(
        self, config_id: str, messages: list[dict], **kwargs
    ) -> LLMResult:
        provider, limiter = await self._provider_and_limiter(config_id)
        self._apply_depth(provider, kwargs)
        await limiter.acquire()
        return await self.response_with_provider(config_id, provider, messages, **kwargs)

    async def response_with_provider(
        self, config_id: str, provider: LLMProvider, messages: list[dict], **kwargs,
    ) -> LLMResult:
        """Also account for connection probes without reloading their config."""
        started = time.perf_counter()
        usage = None
        try:
            if hasattr(provider, "response"):
                result = await provider.response(messages, **kwargs)
            else:
                result = LLMResult(text=await provider.chat_completion(messages, **kwargs))
            usage = result.usage.to_dict()
            return result
        except BaseException as error:
            if reported := getattr(error, "llm_usage", None):
                usage = reported.to_dict()
            raise
        finally:
            self._log_usage(config_id, provider, usage, started, stream=False)

    async def chat(
        self, config_id: str, messages: list[dict], **kwargs
    ) -> str:
        """Backward-compatible text-only facade."""

        return (await self.response(config_id, messages, **kwargs)).text

    async def stream_chat(
        self, config_id: str, messages: list[dict], **kwargs
    ) -> AsyncIterator[str]:
        async for event in self.stream_chat_events(config_id, messages, **kwargs):
            if event.get("type") == "content":
                yield event.get("content", "")

    async def stream_chat_events(
        self, config_id: str, messages: list[dict], **kwargs
    ) -> AsyncIterator[LLMStreamEvent]:
        provider, limiter = await self._provider_and_limiter(config_id)
        self._apply_depth(provider, kwargs)
        await limiter.acquire()
        started = time.perf_counter()
        last_usage: dict[str, int | bool] | None = None
        try:
            async for event in provider.stream_completion_events(messages, **kwargs):
                if event.get("type") == "usage":
                    last_usage = dict(event.get("usage") or {})
                yield event
        except BaseException as error:
            if reported := getattr(error, "llm_usage", None):
                last_usage = reported.to_dict()
            raise
        finally:
            # Providers report cumulative usage; record once, even if they
            # emit several snapshots. No estimate is invented on cancellation.
            self._log_usage(config_id, provider, last_usage, started, stream=True)

    def _log_usage(
        self, config_id: str, provider: LLMProvider, usage: dict[str, int | bool] | None,
        started: float, *, stream: bool,
    ) -> None:
        # Telemetry must never replace the generated result or its exception.
        try:
            config = getattr(provider, "config", {})
            provider_name = str(config.get("provider") or type(provider).__name__)
            model_name = str(getattr(provider, "model", None) or config.get("model_name") or "unknown")
            self.usage_metrics.record(config_id, provider_name, model_name, usage)
        except Exception:
            pass
        try:
            counts = {
                key: (usage or {}).get(key, default)
                for key, default in LLMUsage().to_dict().items()
            }
            logger.info(
                "llm_usage %s", json.dumps({
                    "config_id": config_id,
                    "provider": provider_name,
                    "model": model_name,
                    "stream": stream,
                    "elapsed_ms": round((time.perf_counter() - started) * 1000),
                    "cache_reported_input_tokens": (
                        counts["input_tokens"] if counts["cache_usage_available"] else 0
                    ),
                    **counts,
                }, ensure_ascii=False, sort_keys=True),
            )
        except Exception:
            pass

    async def _provider_and_limiter(
        self, config_id: str
    ) -> tuple[LLMProvider, TokenBucketRateLimiter]:
        provider = await self._load_provider(config_id)
        return provider, self._rate_limiters[config_id]

    async def _load_provider(self, config_id: str) -> LLMProvider:
        # Hold a strong reference while loading or waiting on the same config.
        # Once the last caller leaves, the coordination state can be collected.
        load = self._loads.setdefault(config_id, _ProviderLoad())
        async with load.lock:
            while True:
                generation = load.generation
                config_dict = await self._fetch_config(config_id)
                # update/delete may invalidate while the DB read is awaiting;
                # discard that snapshot and read once more under the same lock.
                if generation != load.generation:
                    continue
                fingerprint = self._config_fingerprint(config_dict)
                cached = self._providers.get(config_id)
                if (
                    cached is not None
                    and self._fingerprints.get(config_id) == fingerprint
                ):
                    return cached
                return self._install_provider(config_id, config_dict, fingerprint)

    async def _fetch_config(self, config_id: str) -> dict[str, Any]:
        from app.db.session import AsyncSessionLocal
        from app.models.llm_config import LLMConfig

        async with AsyncSessionLocal() as db:
            config = await db.get(LLMConfig, config_id)
            if not config:
                self.invalidate(config_id)
                raise ValueError(f"LLM config {config_id} not found")
            if not config.is_active:
                self.invalidate(config_id)
                raise LLMConfigInactiveException()
            return {
                "provider": config.provider,
                "api_key_encrypted": config.api_key_encrypted,
                "base_url": config.base_url,
                "model_name": config.model_name,
                "default_params": config.default_params or {},
                "rate_limit": config.rate_limit,
                "is_active": config.is_active,
                "updated_at": config.updated_at,
            }

    def _install_provider(
        self,
        config_id: str,
        config_dict: dict[str, Any],
        fingerprint: str | None = None,
    ) -> LLMProvider:
        provider_cls = PROVIDER_MAP.get(
            config_dict["provider"], OpenAICompatibleProvider
        )
        provider = provider_cls(config_dict)
        limiter = TokenBucketRateLimiter()
        if rate_limit := config_dict.get("rate_limit"):
            limiter.configure(rate_limit)
        self._providers[config_id] = provider
        self._rate_limiters[config_id] = limiter
        self._fingerprints[config_id] = fingerprint or self._config_fingerprint(
            config_dict
        )
        return provider

    @staticmethod
    def _config_fingerprint(config_dict: dict[str, Any]) -> str:
        serialized = json.dumps(
            config_dict,
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
            default=str,
        )
        return hashlib.sha256(serialized.encode("utf-8")).hexdigest()


llm_orchestrator = LLMOrchestrator()
