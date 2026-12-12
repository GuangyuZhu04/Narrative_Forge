"""Process-local, credential-free counters for every completed LLM attempt."""

from __future__ import annotations

from copy import deepcopy
from datetime import datetime, timezone
from threading import Lock
from typing import Any


COUNTERS = (
    "request_count", "usage_reported_calls", "input_tokens", "output_tokens",
    "total_tokens", "cached_input_tokens", "cache_write_tokens",
    "cache_reported_input_tokens", "cache_reported_cached_tokens",
)


def _count(value: Any) -> int:
    try:
        return max(0, int(value or 0))
    except (TypeError, ValueError, OverflowError):
        return 0


def _with_ratio(counts: dict[str, Any]) -> dict[str, Any]:
    denominator = counts["cache_reported_input_tokens"]
    return {
        **counts,
        "cache_hit_ratio": (
            counts["cache_reported_cached_tokens"] / denominator if denominator else None
        ),
    }


class LLMUsageMetrics:
    def __init__(self) -> None:
        self.since = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
        self._groups: dict[tuple[str, str, str], dict[str, Any]] = {}
        self._lock = Lock()

    def record(
        self, config_id: str, provider: str, model: str,
        usage: dict[str, int | bool] | None,
    ) -> None:
        values = usage or {}
        cache_available = values.get("cache_usage_available") is True
        increments = {name: _count(values.get(name)) for name in COUNTERS}
        increments.update({
            "request_count": 1,
            "usage_reported_calls": int(values.get("usage_available") is True),
            "cache_reported_input_tokens": _count(values.get("input_tokens")) if cache_available else 0,
            "cache_reported_cached_tokens": _count(values.get("cached_input_tokens")) if cache_available else 0,
        })
        key = (config_id, provider, model)
        with self._lock:
            group = self._groups.setdefault(key, {
                "config_id": config_id, "provider": provider, "model": model,
                **dict.fromkeys(COUNTERS, 0), "cache_usage_available": False,
            })
            for name, amount in increments.items():
                group[name] += amount
            group["cache_usage_available"] |= cache_available

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            groups = deepcopy([self._groups[key] for key in sorted(self._groups)])
        totals = {name: sum(group[name] for group in groups) for name in COUNTERS}
        totals["cache_usage_available"] = any(group["cache_usage_available"] for group in groups)
        return {
            "scope": "process", "since": self.since,
            "groups": [_with_ratio(group) for group in groups],
            "totals": _with_ratio(totals),
        }
