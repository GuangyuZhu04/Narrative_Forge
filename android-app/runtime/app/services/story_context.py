"""Read project settings consistently before selecting material for a prompt."""

import json
from typing import Any


STORY_RULE_KEYS = (
    "narrative_rules", "continuity_rules", "writing_rules", "forbidden_moves",
)


def project_settings(raw: Any) -> dict[str, Any]:
    """Older archives can store plain text or a double-encoded JSON object."""
    for _ in range(2):
        if not isinstance(raw, str):
            break
        if not raw.strip():
            return {}
        try:
            raw = json.loads(raw)
        except ValueError:
            return {"legacy_settings": raw.strip()}
    return dict(raw) if isinstance(raw, dict) else {}
