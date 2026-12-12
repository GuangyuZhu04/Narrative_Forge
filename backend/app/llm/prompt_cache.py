"""Portable cache boundaries, translated only by providers that support them.

Callers mark reusable messages with ``_cache_stable=True``. This is a boundary
after the whole message, not a request to cache an isolated piece of text: all
preceding content must also remain unchanged for the provider to reuse it.
"""

from __future__ import annotations

import json
import re
from copy import deepcopy
from typing import Any

from app.llm.providers.base import NATIVE_HOSTS, native_endpoint


CACHE_MARKER = "_cache_stable"


def cache_endpoint(provider: str, base_url: str | None, params: dict) -> bool:
    """Proxies may implement a native model name but not its caching protocol."""
    if provider not in NATIVE_HOSTS:
        return False
    if native_endpoint(provider, base_url):
        return True
    return params.get("prompt_cache_enabled") is True or (
        provider == "openai" and bool(params.get("prompt_cache_options"))
        and params.get("prompt_cache_enabled") is not False
    )


def stable_json(value: Any) -> str:
    """Canonicalize object keys without changing the order of chapters or actions."""
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def template_messages(
    system: str,
    template: str,
    fields: dict[str, Any],
    *,
    split_before: str | tuple[str, ...] | None = None,
) -> list[dict[str, Any]]:
    """Expose a reusable section of a built-in template without parsing the author's prose.

    Split *before* substitution. Custom layouts and templates with no matching
    boundary remain a single user message, even if a value contains the heading.
    """
    messages = [{"role": "system", "content": system, CACHE_MARKER: True}]
    headings = (split_before,) if isinstance(split_before, str) else split_before or ()
    for heading in headings:
        prefix, boundary, tail = template.partition(heading)
        if boundary and prefix.strip():
            messages.append({
                "role": "user", "content": prefix.format(**fields), CACHE_MARKER: True,
            })
            template = boundary + tail
    messages.append({"role": "user", "content": template.format(**fields)})
    return messages


def clean_cache_markers(value: Any, *, native: bool = False) -> Any:
    """Copy a message tree without internal (or unsupported native) fields."""
    excluded = {CACHE_MARKER}
    if native:
        excluded.update({"prompt_cache_breakpoint", "cache_control"})
    if isinstance(value, dict):
        return {
            key: clean_cache_markers(item, native=native)
            for key, item in value.items() if key not in excluded
        }
    if isinstance(value, list):
        return [clean_cache_markers(item, native=native) for item in value]
    return deepcopy(value)


def supports_openai_breakpoints(model: str) -> bool:
    """Conservative model matching; custom aliases keep implicit caching."""
    return bool(re.fullmatch(
        r"(?:gpt-5\.6(?:-(?:pro|sol|terra|luna|cyber))?"
        r"|gpt-6-(?:astra|sol|luna|cyber)|gpt-6\.1-(?:sol|terra)"
        r"|gpt-6\.2-(?:astra|sol)|gpt-6\.3-astra)"
        r"(?:-\d{4}-\d{2}-\d{2})?", model
    ))


def prepare_openai_cache(
    messages: list[dict], params: dict[str, Any], model: str, *, allow_breakpoints: bool = True,
) -> list[dict]:
    enabled = params.pop("prompt_cache_enabled", True) is not False
    supported = allow_breakpoints and supports_openai_breakpoints(model)
    cleaned = clean_cache_markers(messages, native=not supported or not enabled)
    if not supported:
        params.pop("prompt_cache_options", None)
        return cleaned
    if params.pop("prompt_cache_retention", None) is not None:
        params["prompt_cache_options"] = {
            "ttl": "30m", **(params.get("prompt_cache_options") or {}),
        }
    if not enabled:
        # Explicit mode without a breakpoint disables cache writes and reads.
        params["prompt_cache_options"] = {"mode": "explicit"}
        return cleaned

    eligible = [
        index for index, message in enumerate(messages)
        if message.get(CACHE_MARKER) is True
        and message.get("role") in {"system", "developer", "user"}
        and isinstance(message.get("content"), str)
        and message["content"].strip()
    ]
    if not eligible:
        return cleaned
    # Preserve a shared global prefix and the latest scoped prefixes, while
    # staying within the four-write limit (three when implicit is enabled).
    options = {"mode": "explicit", "ttl": "30m", **(params.get("prompt_cache_options") or {})}
    limit = 3 if options.get("mode") == "implicit" else 4
    selected = set(eligible if len(eligible) <= limit else [eligible[0], *eligible[-(limit - 1):]])
    # Earlier turns must keep the same input_text representation even when
    # their breakpoint rolls out of the limited set of active writes.
    candidates = set(eligible)
    for index, message in enumerate(cleaned):
        role = message.get("role")
        if role in {"system", "developer"} or index in candidates:
            # Top-level instructions cannot carry explicit breakpoints. Keep
            # every developer message in input so later instructions do not
            # move ahead of the reusable prefix during conversion.
            message["type"] = "message"
            message["role"] = "developer" if role in {"system", "developer"} else role
            if isinstance(message.get("content"), str):
                message["content"] = [{"type": "input_text", "text": message["content"]}]
            if index in selected:
                message["content"][-1]["prompt_cache_breakpoint"] = {"mode": "explicit"}
    params["prompt_cache_options"] = options
    return cleaned


def anthropic_cache_messages(messages: list[dict]) -> tuple[list[dict], list[dict]]:
    """Build text blocks, preserving boundaries when adjacent roles merge."""
    system: list[dict] = []
    converted: list[dict] = []
    candidates: list[dict] = []
    for message in messages:
        role = message.get("role") or "user"
        content = message.get("content") or ""
        if isinstance(content, list):
            blocks = clean_cache_markers(content, native=True)
        else:
            if not str(content).strip():
                continue
            blocks = [{"type": "text", "text": str(content)}]
        if message.get(CACHE_MARKER) is True and blocks and blocks[-1].get("text"):
            candidates.append(blocks[-1])
        if role in {"system", "developer"}:
            system.extend(blocks)
        else:
            target_role = "assistant" if role == "assistant" else "user"
            if converted and converted[-1]["role"] == target_role:
                converted[-1]["content"].extend(blocks)
            else:
                converted.append({"role": target_role, "content": blocks})
    selected = candidates if len(candidates) <= 4 else [candidates[0], *candidates[-3:]]
    for block in selected:
        block["cache_control"] = {"type": "ephemeral"}
    return system, converted or [{"role": "user", "content": ""}]
