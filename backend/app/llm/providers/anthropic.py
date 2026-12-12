import json
from copy import deepcopy
from typing import Any, AsyncIterator

import httpx

from app.core.security import decrypt_api_key
from app.llm.contracts import (
    LLMFinishStatus,
    LLMResult,
    LLMStreamEvent,
    LLMToolCall,
    LLMUsage,
)
from app.llm.responses import pop_output_format
from app.llm.prompt_cache import CACHE_MARKER, anthropic_cache_messages, cache_endpoint

from .base import (
    LLMContentFilteredError,
    LLMOutputTruncatedError,
    LLMProvider,
    LLMProviderConfigurationError,
    usage_on_error,
)


class AnthropicProvider(LLMProvider):
    API_BASE = "https://api.anthropic.com/v1"
    API_VERSION = "2023-06-01"
    DEFAULT_MODEL = "claude-sonnet-4-6"
    DEFAULT_MAX_TOKENS = 4096
    CHAT_TIMEOUT = httpx.Timeout(600.0, connect=30.0)
    STREAM_TIMEOUT = httpx.Timeout(
        connect=30.0,
        read=None,
        write=30.0,
        pool=30.0,
    )
    MESSAGE_PARAMS = {
        "temperature",
        "top_p",
        "top_k",
        "stop_sequences",
        "metadata",
        "thinking",
        "service_tier",
        "tools",
        "tool_choice",
        "output_config",
    }

    def __init__(self, config: dict):
        super().__init__(config)
        self.api_key = decrypt_api_key(config["api_key_encrypted"])
        self.model = config.get("model_name") or self.DEFAULT_MODEL
        self.base_url = (config.get("base_url") or self.API_BASE).rstrip("/")
        self.default_params = config.get("default_params") or {}

    async def response(self, messages: list[dict], **kwargs) -> LLMResult:
        payload = self._build_payload(messages, stream=False, **kwargs)
        async with httpx.AsyncClient(timeout=self.CHAT_TIMEOUT) as client:
            resp = await client.post(
                f"{self.base_url}/messages",
                json=payload,
                headers=self._headers(),
            )
            resp.raise_for_status()
            data = resp.json()
            result = self._parse_result(data)
            with usage_on_error(result.usage):
                self._raise_for_stop_reason(data.get("stop_reason"))
            return result

    async def chat_completion(self, messages: list[dict], **kwargs) -> str:
        return (await self.response(messages, **kwargs)).text

    async def stream_completion(
        self, messages: list[dict], **kwargs
    ) -> AsyncIterator[str]:
        async for event in self.stream_completion_events(messages, **kwargs):
            if event.get("type") == "content":
                yield event.get("content", "")

    async def stream_completion_events(
        self, messages: list[dict], **kwargs
    ) -> AsyncIterator[LLMStreamEvent]:
        payload = self._build_payload(messages, stream=True, **kwargs)
        async with httpx.AsyncClient(timeout=self.STREAM_TIMEOUT) as client:
            async with client.stream(
                "POST",
                f"{self.base_url}/messages",
                json=payload,
                headers=self._headers(),
            ) as resp:
                resp.raise_for_status()
                last_stop_reason = None
                usage_data: dict[str, Any] = {}
                async for line in resp.aiter_lines():
                    if not line.startswith("data:"):
                        continue
                    event = json.loads(line[5:].lstrip())
                    event_type = event.get("type")
                    if event_type == "message_start":
                        usage_data.update((event.get("message") or {}).get("usage") or {})
                    elif event_type == "content_block_delta":
                        delta = event.get("delta") or {}
                        if delta.get("type") == "text_delta" and delta.get("text"):
                            yield {"type": "content", "content": delta["text"]}
                        elif delta.get("type") in {
                            "thinking_delta",
                            "signature_delta",
                        } and delta.get("thinking"):
                            yield {
                                "type": "thinking",
                                "content": delta["thinking"],
                            }
                    elif event_type == "message_delta":
                        delta = event.get("delta") or {}
                        last_stop_reason = delta.get("stop_reason") or last_stop_reason
                        # Message delta counts are cumulative, not increments.
                        usage_data.update(event.get("usage") or {})
                    elif event_type == "message_stop":
                        usage = self._parse_usage(usage_data)
                        yield {
                            "type": "usage",
                            "content": "",
                            "usage": usage.to_dict(),
                            "finish_status": self._finish_status(
                                last_stop_reason
                            ).value,
                        }
                    elif event_type == "error":
                        error = event.get("error") or {}
                        raise RuntimeError(error.get("message") or "Anthropic stream failed")
                self._raise_for_stop_reason(last_stop_reason)

    def _build_payload(
        self, messages: list[dict], stream: bool, **kwargs
    ) -> dict:
        params = {**(self.default_params or {}), **kwargs}
        cache_enabled = cache_endpoint("anthropic", self.base_url, params)
        cache_enabled = params.pop("prompt_cache_enabled", True) is not False and cache_enabled
        if cache_enabled and any(message.get(CACHE_MARKER) is True for message in messages):
            system, converted_messages = anthropic_cache_messages(messages)
        else:
            system, converted_messages = self._convert_messages(messages)
        max_tokens = params.pop("max_tokens", None) or params.pop(
            "max_output_tokens", None
        )
        payload = {
            "model": self.model,
            "max_tokens": max_tokens or self.DEFAULT_MAX_TOKENS,
            "messages": converted_messages,
            "stream": stream,
        }
        if system:
            payload["system"] = system
        output_format = pop_output_format(params)
        if output_format:
            # Anthropic accepts only json_schema here.  A portable json_object
            # request must fall back to the prompt instead of sending an
            # invalid output_config.format type and receiving HTTP 400.
            params.pop("output_config", None)
            if output_format.get("type") == "json_schema":
                output_config: dict[str, Any] = {
                    "format": self._anthropic_output_format(output_format)
                }
                params["output_config"] = output_config
        payload.update(
            {
                key: value
                for key, value in params.items()
                if key in self.MESSAGE_PARAMS and value is not None
            }
        )
        if depth := params.get("_thinking_depth"):
            self._apply_thinking_depth(payload, depth)
        return payload

    @staticmethod
    def _apply_thinking_depth(payload: dict, depth: str) -> None:
        # Newer Claude models reject sampling controls even with thinking off.
        for key in ("temperature", "top_p", "top_k"):
            payload.pop(key, None)
        output = dict(payload.get("output_config") or {})
        output.pop("effort", None)
        if depth == "none":
            thinking = {"type": "disabled"}
        elif depth.isdecimal():
            budget = int(depth)
            if not 1024 <= budget < payload["max_tokens"]:
                raise LLMProviderConfigurationError(
                    f"Claude 思考预算须至少为 1024 且小于输出上限 {payload['max_tokens']}。"
                )
            thinking = {"type": "enabled", "budget_tokens": budget}
        else:
            thinking = {"type": "adaptive"}
            output["effort"] = depth
        if depth != "none" and (display := (payload.get("thinking") or {}).get("display")):
            thinking["display"] = display
        payload["thinking"] = thinking
        if output:
            payload["output_config"] = output
        else:
            payload.pop("output_config", None)

    def _convert_messages(self, messages: list[dict]) -> tuple[str | None, list[dict]]:
        system_parts: list[str] = []
        converted: list[dict] = []
        for message in messages:
            role = message.get("role") or "user"
            content = str(message.get("content") or "")
            if role in {"system", "developer"}:
                system_parts.append(content)
                continue
            anthropic_role = "assistant" if role == "assistant" else "user"
            if converted and converted[-1]["role"] == anthropic_role:
                converted[-1]["content"] += f"\n\n{content}"
            else:
                converted.append({"role": anthropic_role, "content": content})
        if not converted:
            converted.append({"role": "user", "content": ""})
        return "\n\n".join(part for part in system_parts if part).strip() or None, converted

    def _extract_text(self, data: dict) -> str:
        chunks: list[str] = []
        for block in data.get("content") or []:
            if block.get("type") == "text" and block.get("text"):
                chunks.append(block["text"])
        return "".join(chunks)

    def _parse_result(self, data: dict[str, Any]) -> LLMResult:
        output_items: list[dict[str, Any]] = []
        tool_calls: list[LLMToolCall] = []
        for block in data.get("content") or []:
            block_type = block.get("type")
            if block_type == "text":
                output_items.append(
                    {
                        "type": "message",
                        "role": "assistant",
                        "content": [
                            {"type": "output_text", "text": block.get("text") or ""}
                        ],
                    }
                )
            elif block_type == "thinking":
                output_items.append(
                    {
                        "type": "reasoning",
                        "content": deepcopy(block),
                    }
                )
            elif block_type == "tool_use":
                arguments = json.dumps(
                    block.get("input") or {}, ensure_ascii=False, separators=(",", ":")
                )
                tool_call = LLMToolCall(
                    id=str(block.get("id") or ""),
                    name=str(block.get("name") or ""),
                    arguments=arguments,
                )
                tool_calls.append(tool_call)
                output_items.append(tool_call.to_response_item())
        usage = self._parse_usage(data.get("usage") or {})
        return LLMResult(
            text=self._extract_text(data),
            output_items=output_items,
            tool_calls=tool_calls,
            usage=usage,
            finish_status=self._finish_status(data.get("stop_reason")),
            response_id=data.get("id"),
            model=data.get("model") or self.model,
        )

    @staticmethod
    def _parse_usage(usage: dict[str, Any]) -> LLMUsage:
        cached = int(usage.get("cache_read_input_tokens") or 0)
        written = int(usage.get("cache_creation_input_tokens") or 0)
        writes = usage.get("cache_creation") or {}
        # Anthropic's input_tokens counts only ordinary input; normalize to
        # the total-input denominator used by the other providers.
        return LLMUsage(
            input_tokens=int(usage.get("input_tokens") or 0) + cached + written,
            output_tokens=int(usage.get("output_tokens") or 0),
            usage_available="input_tokens" in usage and "output_tokens" in usage,
            cached_input_tokens=cached,
            cache_usage_available=any(
                key in usage for key in ("cache_read_input_tokens", "cache_creation_input_tokens")
            ),
            cache_write_tokens=written,
            cache_write_5m_tokens=int(writes.get("ephemeral_5m_input_tokens") or 0),
            cache_write_1h_tokens=int(writes.get("ephemeral_1h_input_tokens") or 0),
        )

    @staticmethod
    def _anthropic_output_format(output_format: dict[str, Any]) -> dict[str, Any]:
        if output_format.get("type") != "json_schema":
            return output_format
        return {
            "type": "json_schema",
            "schema": output_format.get("schema") or {},
        }

    @staticmethod
    def _finish_status(stop_reason: str | None) -> LLMFinishStatus:
        if stop_reason == "tool_use":
            return LLMFinishStatus.TOOL_CALLS
        if stop_reason == "max_tokens":
            return LLMFinishStatus.INCOMPLETE
        if stop_reason in {"refusal", "content_filter"}:
            return LLMFinishStatus.CANCELLED
        return LLMFinishStatus.COMPLETED if stop_reason else LLMFinishStatus.UNKNOWN

    def _raise_for_stop_reason(self, stop_reason: str | None) -> None:
        if stop_reason == "max_tokens":
            raise LLMOutputTruncatedError("LLM output stopped early: max_tokens")
        if stop_reason in {"refusal", "content_filter"}:
            raise LLMContentFilteredError(f"LLM output was filtered: {stop_reason}")

    def _headers(self) -> dict:
        return {
            "x-api-key": self.api_key,
            "anthropic-version": self.API_VERSION,
            "Content-Type": "application/json",
        }

    def validate_config(self) -> bool:
        return bool(self.api_key and self.model)
