from __future__ import annotations

import os

from fastapi import FastAPI, HTTPException, Request

from app.demo import build_demo_evidence
from app.rules import evaluate_comparison
from app.schemas import (
    CompareRequest,
    ComparisonResponse,
    EvaluateRequest,
)

app = FastAPI(title="住这儿 · 演示 API", version="0.1.0")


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
    require_demo_mode()
    if any(item.home_id not in request.home_ids for item in request.evidence):
        raise HTTPException(status_code=422, detail="Evidence contains an unselected home")
    return evaluate_comparison(
        request.home_ids,
        request.evidence,
        request.requirements,
    )
