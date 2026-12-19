from unittest.mock import Mock

import pytest
from fastapi.testclient import TestClient

from app import amap_mcp
from app.main import app

client = TestClient(app)


@pytest.fixture
def plan(monkeypatch):
    monkeypatch.setattr(amap_mcp, "_webservice_key", lambda: "synthetic")
    monkeypatch.setattr(amap_mcp, "_consume_budget", lambda: None)
    monkeypatch.setattr(amap_mcp.AMapMCP, "start", lambda self: None)

    def request(*responses, count=1):
        post = Mock(side_effect=responses)
        monkeypatch.setattr(amap_mcp.AMapMCP, "_post", post)
        result = client.post("/api/v1/amap/viewing-plan", json={
            "origin": {"lng": 0, "lat": 0},
            "destinations": [
                {"lng": i / 1000, "lat": 0, "name": name, "poiId": name}
                for i, name in enumerate("ABC"[:count], 1)
            ],
        })
        assert post.call_count == len(responses)
        return result

    return request


def walking(duration, distance, **extra):
    path = {"duration": duration, "distance": distance, **extra}
    return {"structuredContent": {"route": {"paths": [path]}}}


def test_unknown_first_leg_cannot_win(plan):
    # Origin to A, origin to B, A to B, B to A.
    response = plan(walking(None, None), walking("60", "50"),
                    walking(20, 10), walking(20, 10), count=2)
    assert response.status_code == 200
    data = response.json()
    assert [stop["poiId"] for stop in data["stops"]] == ["B", "A"]
    assert data["totalDuration"] == 80
    assert data["totalDistance"] == 60


def test_missing_distance_preserves_known_time_and_individual_distances(plan):
    data = plan(walking(30, 42), walking(60, 50),
                walking(20, ""), walking(20, 10), count=2).json()
    assert data["totalDuration"] == 50
    assert data["totalDistance"] is None
    assert [leg["distance"] for leg in data["legs"]] == [42, None]


def test_zero_is_evidence_and_three_stops_need_only_nine_calls(plan):
    data = plan(*[walking("0", 0)] * 9, count=3).json()
    assert data["totalDuration"] == data["totalDistance"] == 0
    assert len(data["legs"]) == 3


@pytest.mark.parametrize("duration", [None, "", "unknown", -1, True, [], 1.5])
def test_no_complete_order_returns_readable_error(plan, duration):
    response = plan(walking(duration, 20))
    assert response.status_code == 502
    assert "步行时间" in response.json()["detail"]


@pytest.mark.parametrize("payload", [
    {"content": [None, {"text": []}]},
    {"structuredContent": {"route": None}},
    {"structuredContent": {"paths": []}},
    {"structuredContent": {"paths": [None]}},
    {"isError": True},
])
def test_malformed_or_failed_upstream_is_not_a_server_crash(plan, payload):
    assert plan(payload).status_code == 502


def test_bad_steps_do_not_invent_geometry(plan):
    data = plan(walking(30, 25, steps=[None])).json()
    assert data["legs"][0]["geometry"] is None
    assert data["totalDuration"] == 30
