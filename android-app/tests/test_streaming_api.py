"""The DB dependency must stay open until a streamed Agent turn completes."""

import json
import os
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "runtime"))
os.environ.setdefault("DATABASE_URL", "sqlite+aiosqlite://")
os.environ.setdefault("DEBUG", "false")

from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool

from app.db.session import get_db
from app.main import app
from app.models.base import Base


class StreamingAPITests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.engine = create_async_engine("sqlite+aiosqlite://", poolclass=StaticPool)
        self.factory = async_sessionmaker(self.engine, class_=AsyncSession, expire_on_commit=False)
        async with self.engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)

        async def database():
            async with self.factory() as session:
                yield session

        self.previous = app.dependency_overrides.get(get_db)
        app.dependency_overrides[get_db] = database
        self.client = AsyncClient(transport=ASGITransport(app=app), base_url="http://test")

    async def asyncTearDown(self):
        await self.client.aclose()
        if self.previous is None:
            app.dependency_overrides.pop(get_db, None)
        else:
            app.dependency_overrides[get_db] = self.previous
        await self.engine.dispose()

    async def test_first_agent_turn_streams_and_persists_without_model_network(self):
        project = await self.client.post("/api/v1/projects", json={"name": "离线创作"})
        self.assertEqual(project.status_code, 201)
        project_id = project.json()["id"]
        response = await self.client.post(
            f"/api/v1/projects/{project_id}/novel-agent/chat-turn-stream",
            json={"llm_config_id": "configure-later", "answers": []},
        )
        self.assertEqual(response.status_code, 200)
        events = [json.loads(line.removeprefix("data: ")) for line in response.text.splitlines() if line.startswith("data: ")]
        self.assertFalse(any(event.get("type") == "error" for event in events), events)
        sessions = [event["session"] for event in events if event.get("type") == "session"]
        self.assertEqual(sessions[-1]["status"], "awaiting_input")
        session_id = sessions[-1]["id"]
        persisted = await self.client.get(f"/api/v1/projects/{project_id}/novel-agent/sessions/{session_id}")
        self.assertEqual(persisted.status_code, 200)
        self.assertEqual(persisted.json()["status"], "awaiting_input")
        self.assertEqual(persisted.json()["request_payload"]["chat_state"]["stage"], "intake")


if __name__ == "__main__":
    unittest.main()
