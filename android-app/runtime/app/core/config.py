from pydantic import BaseSettings


class Settings(BaseSettings):
    DATABASE_URL: str = "sqlite+aiosqlite:///./data/novel_agent.db"
    SECRET_KEY: str = "change-me-in-production"
    DEBUG: bool = True
    CORS_ORIGINS: list[str] = ["http://localhost:5173"]

    class Config:
        # Android boot supplies the private database path and persistent secret
        # through process environment variables before importing this module.
        env_file = None


settings = Settings()
