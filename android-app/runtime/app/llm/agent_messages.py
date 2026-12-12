"""One message layout for interactive planning and background chapter work."""

from hashlib import sha256
from typing import Any

from app.llm.prompt_cache import cache_endpoint, stable_json
from app.llm.prompts.novel_agent_chat import NOVEL_AGENT_CHAT_KERNEL, NOVEL_AGENT_CHAT_STAGE_USER


STATE_DELTA_INSTRUCTION = """【本章事实核对】
依据 chapter.content 记录关键选择、实际后果和章末状态。用 previous_story_state 核对变化，chapter_contract 只说明计划。
区分人物所知、读者所知与尚未证实的推测。不要把计划或传闻写成事实。
opened_threads 只列本章新增的待追踪线索，resolved_threads 只列本章明确解决的旧线索。已有悬念未推进时不重复登记。"""


def agent_cache_key(config_id: str, config: Any) -> dict[str, str]:
    params = getattr(config, "default_params", None) or {}
    if (not config or config.provider != "openai" or "prompt_cache_key" in params
            or params.get("prompt_cache_enabled") is False
            or not cache_endpoint("openai", getattr(config, "base_url", None), params)):
        return {}
    scope = sha256(config_id.encode("utf-8")).hexdigest()[:16]
    return {"prompt_cache_key": f"novel-agent-chat-v2:{scope}"}


def agent_messages(
    stage: str, context: dict[str, Any], instruction: str, dynamic_keys: tuple[str, ...],
    *, system: str = NOVEL_AGENT_CHAT_KERNEL,
) -> list[dict[str, Any]]:
    messages = [{"role": "system", "content": system, "_cache_stable": True}]
    dynamic = set(dynamic_keys) | {"validation_error", "count"}
    stable = {key: value for key, value in context.items() if key not in dynamic}
    changing = {key: value for key, value in context.items() if key in dynamic}

    # Keep whole artifacts in creation order. Adding the cast or the locations
    # must not change a previously submitted outline or insert a stage before it.
    def reference(data: dict[str, Any]) -> None:
        messages.append({
            "role": "user",
            "content": "【创作参考资料，只读】\n" + stable_json(data),
            "_cache_stable": True,
        })

    if stage == "story_state_delta":
        # Do not write the chapter or its continuously changing ledger to cache.
        messages.append({"role": "user", "content": STATE_DELTA_INSTRUCTION, "_cache_stable": True})
        changing = context
        if instruction == STATE_DELTA_INSTRUCTION:
            instruction = "按前述字段和证据要求，提取本章实际发生的变化。"
    else:
        for key in ("outline", "characters"):
            if key in stable:
                reference({key: stable.pop(key)})
        if stable:
            reference(stable)
    messages.append({
        "role": "user",
        "content": NOVEL_AGENT_CHAT_STAGE_USER.format(
            stage=stage, context=stable_json(changing), instruction=instruction,
        ),
    })
    return messages
