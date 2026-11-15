"""Argument schemas shared by several tools. Unknown fields are rejected, not ignored."""

from pydantic import BaseModel, ConfigDict, Field

INT4_MAX = 2_147_483_647


class StrictArgs(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class OrderIdArgs(StrictArgs):
    order_id: int = Field(gt=0, le=INT4_MAX, description="The order number, digits only. Example: 1004")
