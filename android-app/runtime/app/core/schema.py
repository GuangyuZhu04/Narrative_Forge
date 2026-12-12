"""Pydantic 1 models with the small v2 API surface used by the shared services.

Pydantic 1 ships a pure Python distribution, so the embedded Android runtime does
not need a pydantic-core Rust wheel. Keep response names and JSON dates identical
to the desktop API while validating with Pydantic 1's supported decorators.
"""

import json
from collections.abc import Mapping
from typing import Any

from pydantic import BaseModel as PydanticBaseModel, Field, root_validator, validator
from pydantic.utils import GetterDict


class ORMGetter(GetterDict):
    def get(self, key: str, default: Any = None) -> Any:
        # SQLAlchemy reserves `metadata`; its stored JSON field is `metadata_`.
        if key == "metadata" and hasattr(self._obj, "metadata_"):
            return getattr(self._obj, "metadata_")
        return super().get(key, default)


class BaseModel(PydanticBaseModel):
    class Config:
        orm_mode = True
        allow_population_by_field_name = True
        getter_dict = ORMGetter

    @classmethod
    def model_validate(cls, value: Any):
        if isinstance(value, cls):
            return value
        if isinstance(value, Mapping):
            return cls.parse_obj(value)
        return cls.from_orm(value)

    def model_dump(self, *, mode: str = "python", **kwargs: Any) -> dict[str, Any]:
        if mode == "json":
            return json.loads(self.json(**kwargs))
        return self.dict(**kwargs)


__all__ = ["BaseModel", "Field", "root_validator", "validator"]
