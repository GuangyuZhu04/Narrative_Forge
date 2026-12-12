from abc import ABC, abstractmethod
from contextlib import contextmanager
from typing import AsyncIterator
from urllib.parse import urlsplit

from app.llm.contracts import LLMFinishStatus, LLMResult, LLMStreamEvent, LLMUsage


NATIVE_HOSTS = {
    "openai": "api.openai.com",
    "anthropic": "api.anthropic.com",
    "google": "generativelanguage.googleapis.com",
    "deepseek": "api.deepseek.com",
}


def native_endpoint(provider: str, base_url: str | None) -> bool:
    """A custom endpoint may expose the same model IDs with different capabilities."""
    try:
        return provider in NATIVE_HOSTS and (
            not base_url or urlsplit(base_url).hostname == NATIVE_HOSTS[provider]
        )
    except ValueError:
        return False


@contextmanager
def usage_on_error(usage: LLMUsage):
    """Keep upstream token counts when a response is truncated or rejected."""
    try:
        yield
    except Exception as error:
        error.llm_usage = usage
        raise


class LLMOutputTruncatedError(RuntimeError):
    """Raised when a provider stops because the output token limit was reached."""


class LLMContentFilteredError(RuntimeError):
    """Raised when a provider stops because output was filtered."""


class LLMStreamProtocolError(RuntimeError):
    """Raised when a provider stream ends before a terminal event."""


class LLMProviderConfigurationError(ValueError):
    """Raised when a model/API-surface combination is unsupported."""


class LLMProvider(ABC):
    def __init__(self, config: dict):
        self.config = config

    @abstractmethod
    async def chat_completion(self, messages: list[dict], **kwargs) -> str: ...

    async def response(self, messages: list[dict], **kwargs) -> LLMResult:
        """Rich response API with a compatibility fallback for custom providers."""

        text = await self.chat_completion(messages, **kwargs)
        return LLMResult(text=text, finish_status=LLMFinishStatus.COMPLETED)

    @abstractmethod
    async def stream_completion(
        self, messages: list[dict], **kwargs
    ) -> AsyncIterator[str]: ...

    async def stream_completion_events(
        self, messages: list[dict], **kwargs
    ) -> AsyncIterator[LLMStreamEvent]:
        async for chunk in self.stream_completion(messages, **kwargs):
            yield {
                "type": "content" if chunk else "ping",
                "content": chunk,
            }

    @abstractmethod
    def validate_config(self) -> bool: ...
