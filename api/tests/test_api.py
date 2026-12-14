import pytest
from fastapi.testclient import TestClient

import app.main as main

client = TestClient(main.app)


def request_body(*, park_required: bool = False) -> dict:
    return {
        "homeIds": ["home-a", "home-b"],
        "requirements": [
            {
                "id": "commute-limit",
                "category": "commute",
                "metric": "durationSec",
                "maxValue": 2400,
                "required": True,
            },
            {
                "id": "park-limit",
                "category": "park",
                "metric": "durationSec",
                "maxValue": 900,
                "required": park_required,
            },
        ],
    }


def test_compare_returns_synthetic_evidence_and_no_store_header() -> None:
    response = client.post("/api/v1/compare", json=request_body())

    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    payload = response.json()
    assert payload["overallStatus"] == "only_a_meets"
    assert all(item["source"] == "demo" for item in payload["evidence"])
    assert [item["durationSec"] for item in payload["evidence"] if item["category"] == "commute"] == [
        2040,
        2520,
    ]


def test_evaluate_reuses_evidence_without_calling_demo_provider(monkeypatch) -> None:
    initial = client.post("/api/v1/compare", json=request_body()).json()

    def provider_must_not_run(*_args, **_kwargs):
        pytest.fail("evaluate must reuse submitted evidence")

    monkeypatch.setattr(main, "build_demo_evidence", provider_must_not_run)
    body = request_body(park_required=True)
    body["evidence"] = initial["evidence"]
    response = client.post("/api/v1/evaluate", json=body)

    assert response.status_code == 200
    assert response.json()["overallStatus"] == "both_not_met"


def test_compare_rejects_unknown_demo_homes() -> None:
    body = request_body()
    body["homeIds"][1] = "not-a-demo-home"

    response = client.post("/api/v1/compare", json=body)

    assert response.status_code == 422


def test_health_reports_default_demo_mode(monkeypatch) -> None:
    monkeypatch.delenv("DATA_MODE", raising=False)

    response = client.get("/api/v1/health")

    assert response.status_code == 200
    assert response.json() == {"status": "ok", "dataMode": "demo", "demoOnly": True}
    assert response.headers["cache-control"] == "no-store"


def test_unsupported_data_mode_does_not_fall_back_to_demo(monkeypatch) -> None:
    monkeypatch.setenv("DATA_MODE", "live")

    response = client.post("/api/v1/compare", json=request_body())

    assert response.status_code == 503
    assert client.get("/api/v1/health").json()["demoOnly"] is False


def test_evaluate_rejects_evidence_for_unselected_home() -> None:
    initial = client.post("/api/v1/compare", json=request_body()).json()
    body = request_body()
    body["evidence"] = initial["evidence"] + [
        {
            **initial["evidence"][0],
            "id": "other-home-evidence",
            "homeId": "other-home",
        }
    ]

    response = client.post("/api/v1/evaluate", json=body)

    assert response.status_code == 422


def test_evaluate_accepts_three_selected_candidates() -> None:
    initial = client.post("/api/v1/compare", json=request_body()).json()
    extra_evidence = []
    for item in initial["evidence"]:
        extra_evidence.append({
            **item,
            "id": item["id"].replace("home-a", "home-c"),
            "homeId": "home-c",
            "origin": {**item["origin"], "id": "home-c-entrance", "label": "新增候选小区"},
        })
    body = request_body()
    body["homeIds"].append("home-c")
    body["evidence"] = initial["evidence"] + extra_evidence

    response = client.post("/api/v1/evaluate", json=body)

    assert response.status_code == 200
    payload = response.json()
    assert [home["label"] for home in payload["homes"]] == ["云岚里（虚构）", "松石巷（虚构）", "新增候选小区"]
    assert payload["overallStatus"] == "some_meet"


def test_real_ids_with_one_match_and_additional_facilities():
    body = request_body()
    initial = client.post("/api/v1/compare", json=body).json()
    body["homeIds"] = ["synthetic-1", "synthetic-2"]
    body["evidence"] = [
        {**item, "homeId": body["homeIds"][int(item["homeId"] == "home-b")]}
        for item in initial["evidence"]
    ]
    assert client.post("/api/v1/evaluate", json=body).json()["overallStatus"] == "some_meet"
    for category in ["supermarket", "market", "subway"]:
        body["requirements"].append({
            "id": category, "category": category, "maxValue": 600, "required": True,
        })
    result = client.post("/api/v1/evaluate", json=body).json()
    assert {home["status"] for home in result["homes"]} == {"needs_review", "not_met"}


def test_authorized_reviews_are_scoped_to_home(monkeypatch, tmp_path):
    filename = tmp_path / "reviews.json"
    filename.write_text('{"demo":{"source":"fixture","updatedAt":"2026-01-01","count":3,"summary":"synthetic"}}')
    monkeypatch.setenv("AUTHORIZED_REVIEWS_FILE", str(filename))
    assert client.post("/api/v1/reviews", json={"homeId": "demo"}).json()["count"] == 3
    assert client.post("/api/v1/reviews", json={"homeId": "other"}).json() is None
    filename.write_text("invalid")
    assert client.post("/api/v1/reviews", json={"homeId": "demo"}).status_code == 503
