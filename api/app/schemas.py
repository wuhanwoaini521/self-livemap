from __future__ import annotations

from enum import StrEnum
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


def to_camel(value: str) -> str:
    first, *rest = value.split("_")
    return first + "".join(part.capitalize() for part in rest)


class ApiModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)


class Category(StrEnum):
    COMMUTE = "commute"
    PARK = "park"
    MARKET = "market"
    SUPERMARKET = "supermarket"
    SUBWAY = "subway"


class VerdictStatus(StrEnum):
    PASS = "pass"
    FAIL = "fail"
    UNKNOWN = "unknown"
    NOT_REQUIRED = "not_required"


class HomeStatus(StrEnum):
    MEETS_REQUIREMENTS = "meets_requirements"
    NOT_MET = "not_met"
    NEEDS_REVIEW = "needs_review"
    COMPARISON_ONLY = "comparison_only"


class OverallStatus(StrEnum):
    ONLY_A_MEETS = "only_a_meets"
    ONLY_B_MEETS = "only_b_meets"
    BOTH_MEET = "both_meet"
    BOTH_NOT_MET = "both_not_met"
    SOME_MEET = "some_meet"
    ALL_MEET = "all_meet"
    NONE_MEET = "none_meet"
    NEEDS_REVIEW = "needs_review"
    COMPARISON_ONLY = "comparison_only"


class LocationRef(ApiModel):
    id: str = Field(min_length=1, max_length=80)
    label: str = Field(min_length=1, max_length=120)
    city_code: str | None = None
    lng: float | None = None
    lat: float | None = None
    entrance_source: Literal["synthetic", "user", "amap"]
    entrance_confirmed: bool


class Evidence(ApiModel):
    id: str = Field(min_length=1, max_length=100)
    home_id: str = Field(min_length=1, max_length=80)
    category: Category
    origin: LocationRef
    destination: LocationRef
    mode: Literal["transit", "walking", "riding"]
    duration_sec: int | None = Field(default=None, ge=0)
    distance_m: int | None = Field(default=None, ge=0)
    walking_m: int | None = Field(default=None, ge=0)
    transfers: int | None = Field(default=None, ge=0)
    route_steps: list[str] = Field(default_factory=list)
    # AMap longitude/latitude pairs, populated only with provider-returned geometry.
    route_geometry: list[tuple[float, float]] | None = None
    checked_at: str | None = None
    source: Literal["demo", "amap"] = "demo"
    error_code: str | None = None

    @model_validator(mode="after")
    def validate_route_geometry_source(self) -> Evidence:
        if self.source == "demo" and self.route_geometry:
            raise ValueError("Demo evidence cannot include route geometry")
        return self


class Requirement(ApiModel):
    id: str = Field(min_length=1, max_length=80)
    category: Category
    metric: Literal["durationSec"] = "durationSec"
    max_value: int = Field(ge=0)
    required: bool


class CompareRequest(ApiModel):
    home_ids: list[str] = Field(min_length=2, max_length=5)
    requirements: list[Requirement] = Field(min_length=2, max_length=2)

    def required_categories(self) -> set[Category]:
        return {Category.COMMUTE, Category.PARK}

    @model_validator(mode="after")
    def validate_comparison(self) -> CompareRequest:
        if len(set(self.home_ids)) != len(self.home_ids):
            raise ValueError("homeIds must contain different homes")
        categories = [item.category for item in self.requirements]
        if not self.required_categories().issubset(categories) or len(set(categories)) != len(categories):
            raise ValueError("missing required category or duplicate category")
        return self


class EvaluateRequest(CompareRequest):
    home_ids: list[str] = Field(min_length=2, max_length=20)
    requirements: list[Requirement] = Field(min_length=1, max_length=5)
    evidence: list[Evidence] = Field(min_length=1, max_length=100)

    def required_categories(self) -> set[Category]:
        return {Category.COMMUTE}


class Verdict(ApiModel):
    home_id: str
    requirement_id: str
    status: VerdictStatus
    reason_code: str
    evidence_ids: list[str] = Field(default_factory=list)


class HomeResult(ApiModel):
    home_id: str
    label: str
    status: HomeStatus


class ComparisonResponse(ApiModel):
    evidence: list[Evidence]
    verdicts: list[Verdict]
    homes: list[HomeResult]
    overall_status: OverallStatus


