from __future__ import annotations

import os
from datetime import date
from pathlib import Path

from pydantic import Field, TypeAdapter, ValidationError

from fastapi import FastAPI, HTTPException, Request

from app.amap import js_api_config, proxy_jsapi_log, proxy_jsapi_service, proxy_map_style
from app.amap_mcp import router as amap_mcp_router
from app.assistant import router as assistant_router
from app.pair import router as pair_router
from app.demo import build_demo_evidence
from app.rules import evaluate_comparison
from app.schemas import (
    ApiModel,
    CompareRequest,
    ComparisonResponse,
    EvaluateRequest,
)

app = FastAPI(title="住这儿 · 演示 API", version="0.3.0")
app.include_router(assistant_router)
app.include_router(pair_router)
app.include_router(amap_mcp_router)


@app.middleware("http")
async def prevent_api_storage(request: Request, call_next):
    response = await call_next(request)
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    return response


def require_demo_mode() -> None:
    if os.getenv("DATA_MODE", "demo").strip().lower() != "demo":
        raise HTTPException(
            status_code=503,
            detail="This build only supports DATA_MODE=demo",
        )


@app.get("/api/v1/health")
def health() -> dict[str, str | bool]:
    data_mode = os.getenv("DATA_MODE", "demo").strip().lower()
    return {"status": "ok", "dataMode": data_mode, "demoOnly": data_mode == "demo"}


@app.get("/api/v1/map-config")
def map_config() -> dict[str, bool | str | None]:
    return js_api_config()


@app.get("/_AMapService/v4/map/styles")
@app.get("/_AMapService/v4/map/styles/{style_path:path}")
async def amap_style_proxy(request: Request, style_path: str = ""):
    return await proxy_map_style(request, style_path)


@app.get("/_AMapService/v3/log/init")
async def amap_jsapi_log_proxy(request: Request):
    return await proxy_jsapi_log(request)


@app.get("/_AMapService/{service_path:path}")
async def amap_jsapi_service_proxy(request: Request, service_path: str):
    return await proxy_jsapi_service(request, service_path)


@app.post("/api/v1/compare", response_model=ComparisonResponse)
def compare(request: CompareRequest) -> ComparisonResponse:
    require_demo_mode()
    try:
        evidence = build_demo_evidence(request.home_ids)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    return evaluate_comparison(request.home_ids, evidence, request.requirements)


@app.post("/api/v1/evaluate", response_model=ComparisonResponse)
def evaluate(request: EvaluateRequest) -> ComparisonResponse:
    if any(item.home_id not in request.home_ids for item in request.evidence):
        raise HTTPException(status_code=422, detail="Evidence contains an unselected home")
    return evaluate_comparison(
        request.home_ids,
        request.evidence,
        request.requirements,
    )


class ReviewQuery(ApiModel):
    home_id: str = Field(min_length=1, max_length=80)


class ReviewSummary(ApiModel):
    source: str = Field(min_length=1, max_length=150)
    updated_at: date
    count: int = Field(gt=0)
    summary: str = Field(min_length=1, max_length=1500)
    highlights: list[str] = Field(default_factory=list, max_length=8)
    concerns: list[str] = Field(default_factory=list, max_length=8)


@app.post("/api/v1/reviews")
def reviews(query: ReviewQuery) -> ReviewSummary | None:
    filename = os.getenv("AUTHORIZED_REVIEWS_FILE")
    if not filename:
        return None
    try:
        records = TypeAdapter(dict[str, ReviewSummary]).validate_json(
            Path(filename).read_bytes()
        )
    except (OSError, ValidationError):
        raise HTTPException(status_code=503, detail="评价来源暂不可用") from None
    return records.get(query.home_id)
