import io
import json
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from app import assistant
from app.main import app

client = TestClient(app)
query = {
    "text": "多走十分钟，优先配套",
    "session": str(uuid4()),
    "focus": "score",
    "mode": "walking",
    "current": [{"category": "commute", "unit": "minute", "value": 30, "required": True}],
}
answer = {"mode": None, "focus": "amenities", "changes": [], "extraMinutes": 10, "unsupported": False}


@pytest.fixture(autouse=True)
def config(tmp_path, monkeypatch):
    for name in ["AI_CHAT_URL", "AI_MODEL", "AI_API_KEY"]:
        monkeypatch.delenv(name, raising=False)
    path = tmp_path / ".env"
    monkeypatch.setattr(assistant, "ENV", path)
    path.write_text("AI_CHAT_URL=https://opencode.ai/test\nAI_MODEL=test\nAI_API_KEY=synthetic\n")
    return path


def test_missing_key_never_sends(config):
    config.write_text("")
    assert client.get("/api/v1/ai/status").json() == {"enabled": False}
    assert client.post("/api/v1/ai/interpret", json=query).status_code == 503


def test_unsupported_model_has_safe_configuration_hint(monkeypatch):
    def rejected(*args):
        raise assistant.HTTPError("https://example.org", 400, "synthetic", {}, None)

    monkeypatch.setattr(assistant, "complete", rejected)
    response = client.post("/api/v1/ai/interpret", json=query)
    assert response.status_code == 400
    assert "AI_MODEL" in response.text
    assert "synthetic" not in response.text


def test_provider_switch_and_relative_change(config, monkeypatch):
    sent = []

    class Provider:
        def open(self, request, timeout):
            sent.append(request)
            message = {"content": "```json\n" + json.dumps(answer) + "\n```"}
            return io.BytesIO(json.dumps({"choices": [{"message": message}]}).encode())

    monkeypatch.setattr(assistant, "build_opener", lambda *_: Provider())
    assert client.get("/api/v1/ai/status").json() == {"enabled": True}
    result = client.post("/api/v1/ai/interpret", json=query)
    assert result.json()["changes"][0]["value"] == 40
    assert sent[0].get_header("X-opencode-session") == query["session"]
    assert sent[0].get_header("Authorization") == "Bearer synthetic"
    assert query["session"] not in sent[0].data.decode()
    config.write_text("AI_CHAT_URL=https://example.org/chat/completions\nAI_MODEL=other\nAI_API_KEY=new")
    assert client.post("/api/v1/ai/interpret", json=query).status_code == 200
    assert sent[1].full_url == "https://example.org/chat/completions"
    assert sent[1].get_header("X-opencode-session") is None
    assert json.loads(sent[1].data)["model"] == "other"
    assert sent[1].get_header("Authorization") == "Bearer new"


@pytest.mark.parametrize("invalid", [
    {"extraMinutes": 91}, {"extraMinutes": -30}, {"focus": "rent"},
    {"address": "synthetic"}, {"mode": "transit", "extraMinutes": 0, "changes": [
        {"category": "commute", "unit": "meter", "value": 300, "required": True}]},
])
def test_invalid_model_output_is_not_applied(monkeypatch, invalid):
    monkeypatch.setattr(assistant, "complete", lambda *_: assistant.Proposal(**(answer | invalid)))
    response = client.post("/api/v1/ai/interpret", json=query)
    assert response.status_code == 502
    assert "synthetic" not in response.text

\n