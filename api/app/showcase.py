"""Single-worker, password-protected contest preview."""
import os
import secrets
from collections import Counter
from datetime import date
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.security import HTTPBasic
from fastapi.staticfiles import StaticFiles

from app.main import app as api

password = os.environ.get("SHOWCASE_PASSWORD", "")
if len(password) < 16:
    raise RuntimeError("Set SHOWCASE_PASSWORD to at least 16 characters")

security = HTTPBasic(auto_error=False)
limits = {"search": int(os.getenv("SEARCH_DAILY_LIMIT", "60")),
          "ai": int(os.getenv("AI_DAILY_LIMIT", "30")),
          "route": int(os.getenv("ROUTE_DAILY_LIMIT", "200"))}
counts = Counter()
day = date.today()


def bucket(path: str):
    if path.startswith("/_AMapService/v3/place/"):
        return "search"
    if path.startswith(("/_AMapService/v3/direction/", "/_AMapService/v4/direction/", "/_AMapService/v5/direction/")):
        return "route"
    if path in {"/api/v1/ai/interpret", "/api/v1/ai/explain"}:
        return "ai"
    return None


app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)


@app.get("/healthz")
def health():
    return {"status": "ok"}


@app.middleware("http")
async def protect(request: Request, call_next):
    from starlette.responses import Response
    global day
    path = request.url.path
    if path != "/healthz":
        credentials = await security(request)
        if not credentials or credentials.username != "judge" or not secrets.compare_digest(
            credentials.password.encode(), password.encode()
        ):
            return Response(status_code=401, headers={"WWW-Authenticate": 'Basic realm="Livemap"'})
        if day != date.today():
            counts.clear()
            day = date.today()
        kind = bucket(path.rstrip("/"))
        if kind:
            if counts[kind] >= limits[kind]:
                return Response("Daily preview limit reached", status_code=429)
            counts[kind] += 1
    response = await call_next(request)
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["X-Content-Type-Options"] = "nosniff"
    return response


api.mount("/", StaticFiles(directory=Path(__file__).resolve().parents[2] / "web/dist", html=True))
app.mount("/", api)
