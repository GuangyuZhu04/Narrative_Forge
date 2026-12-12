"""Stored defaults follow prompt upgrades; explicit custom values remain intact."""

from pathlib import Path
import sys

import pytest
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

# The same regression runs against the desktop backend and the Android runtime.
PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT / "runtime" if (PROJECT_ROOT / "runtime").is_dir() else PROJECT_ROOT))

# Import the application to register every related ORM model, as at normal startup.
from app.main import app  # noqa: E402, F401
from app.models.system_prompt_setting import SystemPromptSetting  # noqa: E402
from app.services.system_prompt_service import (  # noqa: E402
    NOVEL_WRITE_SYSTEM_KEY,
    NOVEL_WRITE_USER_TEMPLATE_KEY,
    NOVEL_WRITE_CONTINUATION_USER_KEY,
    NOVEL_WRITE_PREVIOUS_SUMMARY_SYSTEM_KEY,
    CONSISTENCY_ANALYSIS_SYSTEM_KEYS,
    PROMPT_DEFINITION_BY_KEY,
    system_prompt_service,
)


@pytest.mark.asyncio
@pytest.mark.parametrize("is_custom", [False, True])
@pytest.mark.parametrize("setting_key", [
    NOVEL_WRITE_SYSTEM_KEY, NOVEL_WRITE_USER_TEMPLATE_KEY,
    NOVEL_WRITE_CONTINUATION_USER_KEY, NOVEL_WRITE_PREVIOUS_SUMMARY_SYSTEM_KEY,
    *CONSISTENCY_ANALYSIS_SYSTEM_KEYS.values(),
])
async def test_saved_prompt_defaults_follow_upgrade_without_overwriting_custom(is_custom, setting_key):
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    try:
        async with engine.begin() as conn:
            await conn.run_sync(SystemPromptSetting.__table__.create)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        async with sessions() as db:
            stored = "Previously saved prompt, before the default was upgraded."
            db.add(SystemPromptSetting(
                setting_key=setting_key, value=stored, is_custom=is_custom
            ))
            await db.commit()
            default = PROMPT_DEFINITION_BY_KEY[setting_key].default_value
            expected = stored if is_custom else default
            setting = await system_prompt_service.get_setting(db, setting_key)
            assert setting.value == setting.effective_value == expected
            assert setting.default_value == default
            assert setting.is_custom is is_custom
            listed = {item.key: item for item in await system_prompt_service.list_settings(db)}
            assert listed[setting_key].value == expected
            assert await system_prompt_service.get_effective_value(db, setting_key) == expected
            assert (await system_prompt_service.get_effective_values(db, [setting_key]))[setting_key] == expected
            reset = await system_prompt_service.reset_setting(db, setting_key)
            assert reset.value == reset.effective_value == default
            assert reset.is_custom is False
    finally:
        await engine.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize('batch', [False, True])
async def test_live_settings_refresh_in_existing_session(batch):
    from sqlalchemy import select
    engine = create_async_engine('sqlite+aiosqlite:///:memory:')
    try:
        async with engine.begin() as conn:
            await conn.run_sync(SystemPromptSetting.__table__.create)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        key = CONSISTENCY_ANALYSIS_SYSTEM_KEYS['plot_continuity']
        async with sessions() as reader:
            reader.add(SystemPromptSetting(setting_key=key, value='初始规则', is_custom=True))
            await reader.commit()
            retained = (await reader.execute(select(SystemPromptSetting))).scalar_one()
            async with sessions() as writer:
                await system_prompt_service.update_setting(writer, key, '更新后的跨章节审校规则')
            if batch:
                value = (await system_prompt_service.get_effective_values(reader, [key]))[key]
            else:
                value = await system_prompt_service.get_effective_value(reader, key)
            assert value == '更新后的跨章节审校规则'
            assert retained.value == value
    finally:
        await engine.dispose()
