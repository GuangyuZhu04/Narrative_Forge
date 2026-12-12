from __future__ import annotations

import json
import re
from copy import deepcopy
from typing import Any, AsyncIterator

import httpx

from app.core.security import decrypt_api_key
from app.llm.contracts import LLMResult, LLMStreamEvent
from app.llm.prompt_cache import cache_endpoint, prepare_openai_cache
from app.llm.responses import (
    convert_messages_to_responses,
    normalize_responses_tools,
    parse_responses_result,
    pop_output_format,
    usage_stream_event,
)

from .base import (
    LLMContentFilteredError,
    LLMOutputTruncatedError,
    LLMProvider,
    LLMStreamProtocolError,
    usage_on_error,
)


GPT6_SUPPORTS_NONE = {
    "gpt-6.3-astra": False,
    "gpt-6.2-astra": False,
    "gpt-6.2-sol": False,
    "gpt-6-astra": False,
    "gpt-6.1-sol": False,
    "gpt-6.1-terra": True,
    "gpt-6-sol": True,
    "gpt-6-luna": True,
}


def gpt6_model_family(model: str) -> str | None:
    """Resolve documented GPT-6 names (and dated snapshots), not custom aliases."""

    for name in GPT6_SUPPORTS_NONE:
        if model == name or re.fullmatch(rf"{re.escape(name)}-\d{{4}}-\d{{2}}-\d{{2}}", model):
            return name
    return None


class OpenAIProvider(LLMProvider):
    API_BASE = "https://api.openai.com/v1"
    DEFAULT_MODEL = "gpt-6-astra"
    CHAT_TIMEOUT = httpx.Timeout(600.0, connect=30.0)
    STREAM_TIMEOUT = httpx.Timeout(
        connect=30.0,
        read=None,
        write=30.0,
        pool=30.0,
    )
    RESPONSE_PARAMS = {
        "temperature",
        "top_p",
        "top_logprobs",
        "reasoning",
        "text",
        "tools",
        "tool_choice",
        "parallel_tool_calls",
        "store",
        "service_tier",
        "metadata",
        "include",
        "background",
        "truncation",
        "max_tool_calls",
        "prompt_cache_key",
        "prompt_cache_options",
        "prompt_cache_retention",
        "previous_response_id",
        "conversation",
        "safety_identifier",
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
                f"{self.base_url}/responses",
                json=payload,
                headers=self._headers(),
            )
            resp.raise_for_status()
            data = resp.json()
        result = parse_responses_result(data)
        with usage_on_error(result.usage):
            self._raise_for_response_status(data)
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
        terminal_seen = False
        current_event_type: str | None = None
        function_items: dict[str, dict] = {}
        async with httpx.AsyncClient(timeout=self.STREAM_TIMEOUT) as client:
            async with client.stream(
                "POST",
                f"{self.base_url}/responses",
                json=payload,
                headers=self._headers(),
            ) as resp:
                resp.raise_for_status()
                async for line in resp.aiter_lines():
                    if not line:
                        current_event_type = None
                        continue
                    if line.startswith("event:"):
                        current_event_type = line[6:].strip()
                        continue
                    if not line.startswith("data:"):
                        continue
                    raw_data = line[5:].lstrip()
                    if raw_data == "[DONE]":
                        continue
                    event = json.loads(raw_data)
                    event_type = (
                        event.get("type")
                        or event.get("event")
                        or current_event_type
                    )
                    if event_type == "response.output_text.delta":
                        if delta := event.get("delta"):
                            yield {"type": "content", "content": str(delta)}
                    elif event_type in {
                        "response.reasoning_text.delta",
                        "response.reasoning_summary_text.delta",
                    }:
                        if delta := event.get("delta"):
                            yield {"type": "thinking", "content": str(delta)}
                    elif event_type == "response.output_item.added":
                        item = event.get("item") or {}
                        if item.get("type") == "function_call" and item.get("id"):
                            function_items[item["id"]] = item
                    elif event_type == "response.function_call_arguments.delta":
                        item = function_items.get(event.get("item_id"), {})
                        yield {
                            "type": "tool_call_delta",
                            "content": str(event.get("delta") or ""),
                            "call_id": str(event.get("call_id") or item.get("call_id") or ""),
                            "name": str(event.get("name") or item.get("name") or ""),
                        }
                    elif event_type in {"response.refusal.delta", "response.refusal.done"}:
                        raise LLMContentFilteredError("OpenAI response was refused")
                    elif event_type == "response.output_item.done":
                        if item := event.get("item"):
                            yield {
                                "type": "output_item",
                                "content": "",
                                "item": deepcopy(item),
                            }
                    elif event_type == "response.completed":
                        terminal_seen = True
                        response_data = event.get("response") or event
                        yield usage_stream_event(
                            parse_responses_result(response_data)
                        )
                        self._raise_for_response_status(response_data)
                        break
                    elif event_type == "response.incomplete":
                        terminal_seen = True
                        response_data = event.get("response") or {"status": "incomplete"}
                        yield usage_stream_event(parse_responses_result(response_data))
                        self._raise_for_response_status(response_data)
                    elif event_type in {
                        "response.failed",
                        "response.cancelled",
                        "error",
                    }:
                        terminal_seen = True
                        response_data = event.get("response") or {
                            "status": (
                                "failed"
                                if event_type == "error"
                                else event_type.removeprefix("response.")
                            ),
                            "error": event.get("error") or {"message": event.get("message")},
                        }
                        yield usage_stream_event(parse_responses_result(response_data))
                        self._raise_for_response_status(response_data)
        if not terminal_seen:
            raise LLMStreamProtocolError(
                "OpenAI Responses stream ended without a terminal event"
            )

    def _build_payload(
        self, messages: list[dict], stream: bool, **kwargs
    ) -> dict:
        params = self._merge_params(kwargs)
        allow_breakpoints = cache_endpoint("openai", self.base_url, params)
        self._normalize_model_params(params)
        messages = prepare_openai_cache(
            messages, params, self.model, allow_breakpoints=allow_breakpoints
        )
        instructions, input_items = convert_messages_to_responses(messages)
        payload: dict[str, Any] = {
            "model": self.model,
            "input": input_items or "",
            "stream": stream,
        }
        if instructions:
            payload["instructions"] = instructions

        max_tokens = self._pop_first(
            params,
            "max_output_tokens",
            "max_completion_tokens",
            "max_tokens",
        )
        if max_tokens is not None:
            payload["max_output_tokens"] = max_tokens

        output_format = pop_output_format(params)
        if output_format:
            text_config = params.get("text") or {}
            params["text"] = {**text_config, "format": output_format}
        if verbosity := params.pop("verbosity", None):
            text_config = params.get("text") or {}
            params["text"] = {**text_config, "verbosity": verbosity}
        if tools := params.get("tools"):
            params["tools"] = normalize_responses_tools(tools)
        tool_choice = params.get("tool_choice")
        if isinstance(tool_choice, dict) and tool_choice.get("type") == "function":
            if function := tool_choice.get("function"):
                params["tool_choice"] = {"type": "function", "name": function["name"]}

        payload.update(
            {
                key: value
                for key, value in params.items()
                if key in self.RESPONSE_PARAMS and value is not None
            }
        )
        return payload

    def _merge_params(self, kwargs: dict[str, Any]) -> dict[str, Any]:
        """Normalize aliases before merging so call overrides beat saved defaults."""

        params: dict[str, Any] = {}
        token_keys = ("max_output_tokens", "max_completion_tokens", "max_tokens")
        for source in (self.default_params, kwargs):
            current = deepcopy(source)
            if any(key in current for key in token_keys):
                for key in token_keys:
                    params.pop(key, None)
            if "reasoning_effort" in current:
                current["reasoning"] = {
                    "effort": current.pop("reasoning_effort"),
                    **(current.get("reasoning") or {}),
                }
            if isinstance(params.get("reasoning"), dict) and isinstance(
                current.get("reasoning"), dict
            ):
                current["reasoning"] = {**params["reasoning"], **current["reasoning"]}
            params.update(current)
        if isinstance(params.get("reasoning"), dict):
            params["reasoning"] = {
                key: value for key, value in params["reasoning"].items() if value is not None
            }
        return params

    def _normalize_model_params(self, params: dict[str, Any]) -> None:
        family = gpt6_model_family(self.model)
        depth = params.pop("_thinking_depth", None)
        if family is None and not depth:
            return

        reasoning = params.get("reasoning") or {}
        effort = reasoning.get("effort")
        if depth:
            # The selected endpoint's validated levels take precedence over
            # legacy aliases, including for gateways with custom model names.
            effort = depth
            params["reasoning"] = {**reasoning, "effort": effort}
        elif family and (
            effort == "minimal" or (effort == "none" and not GPT6_SUPPORTS_NONE[family])
        ):
            effort = "low"
            params["reasoning"] = {**reasoning, "effort": effort}

        # Omitted effort uses the model's reasoning default. Sampling controls
        # are accepted only when reasoning is explicitly disabled.
        if effort != "none":
            for key in ("temperature", "top_p", "top_logprobs"):
                params.pop(key, None)
            if params.get("include"):
                params["include"] = [
                    value for value in params["include"]
                    if value != "message.output_text.logprobs"
                ]

        if family and params.pop("prompt_cache_retention", None) is not None:
            params["prompt_cache_options"] = {
                "ttl": "30m",
                **(params.get("prompt_cache_options") or {}),
            }

    def _convert_messages(self, messages: list[dict]) -> tuple[str | None, list[dict]]:
        return convert_messages_to_responses(messages)

    def _extract_text(self, data: dict) -> str:
        return parse_responses_result(data).text

    def _raise_for_response_status(self, data: dict) -> None:
        for item in data.get("output") or []:
            if item.get("type") == "message" and any(
                part.get("type") == "refusal" for part in item.get("content") or []
            ):
                raise LLMContentFilteredError("OpenAI response was refused")
        status = data.get("status")
        if status == "incomplete":
            reason = (data.get("incomplete_details") or {}).get("reason")
            if reason in {"max_output_tokens", "max_tokens"}:
                raise LLMOutputTruncatedError(
                    f"LLM output stopped early: {reason}"
                )
            if reason in {"content_filter", "safety"}:
                raise LLMContentFilteredError(
                    f"LLM output was filtered: {reason}"
                )
            raise RuntimeError(f"OpenAI response incomplete: {reason or 'unknown'}")
        if status == "failed":
            error = data.get("error") or {}
            raise RuntimeError(error.get("message") or "OpenAI response failed")
        if status == "cancelled":
            raise LLMContentFilteredError("OpenAI response was cancelled")

    @staticmethod
    def _pop_first(params: dict[str, Any], *keys: str) -> Any:
        result = None
        found = False
        for key in keys:
            value = params.pop(key, None)
            if not found and value is not None:
                result = value
                found = True
        return result

    def _headers(self) -> dict:
        return {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
        }

    def validate_config(self) -> bool:
        return bool(self.api_key and self.model)
