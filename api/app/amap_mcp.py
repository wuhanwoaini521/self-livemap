"""Bounded, server-side access to the official AMap MCP service."""
from __future__ import annotations

import asyncio
import json
import math
import os
import re
import threading
import time
from collections import deque
from datetime import date
from itertools import permutations
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from dotenv import dotenv_values

from fastapi import APIRouter, HTTPException
from pydantic import Field

from app.schemas import ApiModel

router = APIRouter(prefix="/api/v1/amap")
MCP_URL = "https://mcp.amap.com/mcp"
_MAX_CALLS_PER_MINUTE = 20
_MAX_CALLS_PER_DAY = 150
_calls: deque[float] = deque()
_calls_today = 0
_calls_date = date.today()
_budget_lock = threading.Lock()
_ENV_FILE = Path(__file__).resolve().parents[1] / ".env"


def _webservice_key() -> str:
    local = dotenv_values(_ENV_FILE, interpolate=False).get("AMAP_WEBSERVICE_KEY")
    return (local or os.getenv("AMAP_WEBSERVICE_KEY", "") or "").strip()


class MCPError(Exception):
    pass


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def _consume_budget() -> None:
    global _calls_today, _calls_date
    now = time.monotonic()
    with _budget_lock:
        today = date.today()
        if today != _calls_date:
            _calls_today, _calls_date = 0, today
        while _calls and now - _calls[0] >= 60:
            _calls.popleft()
        if len(_calls) >= _MAX_CALLS_PER_MINUTE or _calls_today >= _MAX_CALLS_PER_DAY:
            raise HTTPException(429, "高德地图服务调用额度暂时达到保护上限，请稍后再试")
        _calls.append(now)
        _calls_today += 1


def _sse_payload(body: str) -> dict:
    for line in body.splitlines():
        if line.startswith("data:"):
            return json.loads(line[5:].strip())
    return json.loads(body)


class AMapMCP:
    def __init__(self, max_calls: int = 1) -> None:
        self.key = _webservice_key()
        if not self.key:
            raise HTTPException(503, "尚未配置高德 Web 服务 Key")
        self.session_id: str | None = None
        self.sequence = 0
        self.calls = 0
        self.max_calls = max_calls
        self.initialized = False

    def _post(self, payload: dict, notification: bool = False) -> dict | None:
        headers = {
            "Accept": "application/json, text/event-stream",
            "Content-Type": "application/json",
        }
        if self.session_id:
            headers["Mcp-Session-Id"] = self.session_id
        if self.initialized:
            headers["MCP-Protocol-Version"] = "2025-03-26"
        request = Request(
            MCP_URL + "?" + urlencode({"key": self.key}),
            data=json.dumps(payload, ensure_ascii=False).encode(),
            headers=headers,
            method="POST",
        )
        try:
            with build_opener(NoRedirect()).open(request, timeout=14) as response:
                session = response.headers.get("Mcp-Session-Id")
                if session:
                    self.session_id = session
                body = response.read(1_000_000).decode("utf-8", errors="replace")
        except (HTTPError, URLError, TimeoutError, OSError) as error:
            raise MCPError("高德地图服务暂时不可用") from error
        if notification or not body.strip():
            return None
        try:
            message = _sse_payload(body)
        except (ValueError, json.JSONDecodeError) as error:
            raise MCPError("高德地图服务返回了无法识别的数据") from error
        if not isinstance(message, dict) or not isinstance(message.get("result", {}), dict):
            raise MCPError("高德地图服务返回了无法识别的数据")
        if message.get("error"):
            raise MCPError("高德地图服务暂时无法处理该请求")
        return message.get("result", {})

    def start(self) -> None:
        self.sequence += 1
        result = self._post({
            "jsonrpc": "2.0",
            "id": self.sequence,
            "method": "initialize",
            "params": {
                "protocolVersion": "2025-03-26",
                "clientInfo": {"name": "self-livemap", "version": "0.4.0"},
                "capabilities": {},
            },
        })
        if not result:
            raise MCPError("无法连接高德地图服务")
        self.initialized = True
        self._post({"jsonrpc": "2.0", "method": "notifications/initialized", "params": {}}, True)

    def call(self, tool: str, arguments: dict) -> dict | str:
        if self.calls >= self.max_calls:
            raise HTTPException(429, "该次地图分析已达到调用保护上限")
        _consume_budget()
        self.calls += 1
        self.sequence += 1
        result = self._post({
            "jsonrpc": "2.0",
            "id": self.sequence,
            "method": "tools/call",
            "params": {"name": tool, "arguments": arguments},
        })
        if not result or result.get("isError"):
            raise MCPError("高德地图查询失败")
        content = result.get("content")
        for item in content if isinstance(content, list) else []:
            if not isinstance(item, dict) or not isinstance(item.get("text"), str):
                continue
            text = item["text"]
            try:
                value = json.loads(text)
                if isinstance(value, dict):
                    return value
            except (ValueError, TypeError):
                if re.search(r"(?:amapuri|https?)://\S+", text):
                    return text
        structured = result.get("structuredContent")
        if isinstance(structured, dict):
            return structured
        raise MCPError("高德地图服务没有返回可用结果")


def _mcp_error(error: MCPError) -> HTTPException:
    return HTTPException(502, str(error))


class Coordinate(ApiModel):
    lng: float = Field(ge=-180, le=180)
    lat: float = Field(ge=-90, le=90)

    def pair(self) -> str:
        return f"{self.lng},{self.lat}"


class Point(Coordinate):
    poi_id: str = Field(min_length=1, max_length=80)
    name: str = Field(min_length=1, max_length=100)


class AroundRequest(Coordinate):
    keywords: str = Field(min_length=1, max_length=80)
    radius: int = Field(default=1000, ge=100, le=3000)


class DetailRequest(ApiModel):
    poi_id: str = Field(min_length=1, max_length=80)


class PersonalMapRequest(ApiModel):
    name: str = Field(default="住这儿看房计划", min_length=1, max_length=40)
    points: list[Point] = Field(min_length=1, max_length=3)


class NavigationRequest(Coordinate):
    pass


class ViewingPlanRequest(ApiModel):
    origin: Coordinate
    destinations: list[Point] = Field(min_length=1, max_length=3)


def _tool_json(value: dict | str) -> dict:
    if isinstance(value, dict):
        return value
    try:
        return json.loads(value)
    except (ValueError, TypeError):
        return {"text": value}


def _url(value: dict | str) -> str | None:
    if isinstance(value, dict):
        for key in ("uri", "url", "link", "navi", "mapUrl", "map_url"):
            candidate = value.get(key)
            if isinstance(candidate, str) and candidate.startswith(("amapuri:", "https://", "http://")):
                return candidate
        value = json.dumps(value, ensure_ascii=False)
    match = re.search(r"(?:amapuri|https?)://[^\s\"<>]+", value)
    return match.group(0).rstrip(".,)") if match else None


def _mcp_sync(tool: str, arguments: dict, limit: int = 1):
    client = AMapMCP(max_calls=limit)
    client.start()
    return client.call(tool, arguments)


def _safe_photo(value):
    if isinstance(value, str):
        candidates = [value]
    elif isinstance(value, list):
        candidates = [item if isinstance(item, str) else item.get("url", "") for item in value]
    else:
        candidates = []
    safe = []
    for url in candidates:
        try:
            host = urlsplit(url).hostname or ""
        except ValueError:
            continue
        if url.startswith(("https://", "http://")) and (host == "amap.com" or host.endswith(".amap.com")
                                                         or host == "autonavi.com" or host.endswith(".autonavi.com")):
            safe.append("https://" + url.split("://", 1)[1] if url.startswith("http://") else url)
    return safe[:3]


def _around_sync(query: AroundRequest) -> list[dict]:
    client = AMapMCP(max_calls=4)
    try:
        client.start()
        raw = client.call("maps_around_search", {
            "keywords": query.keywords,
            "location": query.pair(),
            "radius": str(query.radius),
            "strategy": 0,
        })
        pois = _tool_json(raw).get("pois", [])
    except MCPError:
        pois = []
    if not pois:
        return _webservice_around(query)
    results = []
    for poi in pois[:3]:
        if not isinstance(poi, dict) or not poi.get("id"):
            continue
        try:
            detail = _tool_json(client.call("maps_search_detail", {"id": poi["id"]}))
        except MCPError:
            return _webservice_around(query)
        detail = (detail.get("pois") or [detail.get("poi") or detail])[0]
        raw_location = detail.get("location")
        try:
            lng, lat = (float(part) for part in raw_location.split(","))
        except (AttributeError, ValueError):
            continue
        point = Coordinate(lng=lng, lat=lat)
        results.append({
            "id": poi["id"],
            "name": detail.get("name") or poi.get("name", ""),
            "address": detail.get("address") or poi.get("address", ""),
            "type": detail.get("type") or poi.get("typecode", ""),
            "photo": _safe_photo(detail.get("photo") or poi.get("photo")),
            "rating": detail.get("rating"),
            "openingHours": detail.get("opentime2") or detail.get("open_time"),
            "cost": detail.get("cost"),
            "businessArea": detail.get("business_area"),
            "location": {"lng": point.lng, "lat": point.lat},
            "distance": round(_haversine(query, point)),
            "source": "高德 MCP",
        })
    return sorted(results, key=lambda place: place["distance"]) if results else _webservice_around(query)


def _webservice_around(query: AroundRequest) -> list[dict]:
    key = _webservice_key()
    if not key:
        raise MCPError("尚未配置高德 Web 服务 Key")
    _consume_budget()
    params = urlencode({
        "key": key, "location": query.pair(), "keywords": query.keywords,
        "radius": query.radius, "offset": 3, "page": 1, "extensions": "all", "output": "JSON",
    })
    request = Request("https://restapi.amap.com/v3/place/around?" + params)
    try:
        with build_opener(NoRedirect()).open(request, timeout=14) as response:
            data = json.loads(response.read(1_000_000))
    except (HTTPError, URLError, TimeoutError, OSError, ValueError) as error:
        raise MCPError("高德周边搜索暂时不可用") from error
    if data.get("status") != "1":
        raise MCPError("高德周边搜索暂时不可用")
    results = []
    for poi in data.get("pois", [])[:3]:
        try:
            lng, lat = (float(part) for part in poi["location"].split(","))
            point = Coordinate(lng=lng, lat=lat)
        except (KeyError, AttributeError, ValueError):
            continue
        business = poi.get("biz_ext") or {}
        results.append({
            "id": poi.get("id", ""),
            "name": poi.get("name", ""),
            "address": poi.get("address", ""),
            "type": poi.get("type", ""),
            "photo": _safe_photo(poi.get("photos")),
            "rating": business.get("rating"),
            "openingHours": business.get("open_time"),
            "cost": business.get("cost"),
            "businessArea": poi.get("business_area"),
            "location": {"lng": point.lng, "lat": point.lat},
            "distance": int(poi.get("distance") or round(_haversine(query, point))),
            "source": "高德 Web 服务 API",
        })
    return sorted(results, key=lambda place: place["distance"])


@router.get("/status")
def status() -> dict[str, bool]:
    return {"enabled": bool(_webservice_key())}


@router.post("/around")
async def around(query: AroundRequest) -> dict:
    try:
        results = await asyncio.to_thread(_around_sync, query)
    except MCPError as error:
        raise _mcp_error(error) from None
    return {"results": results}


@router.post("/detail")
async def detail(query: DetailRequest) -> dict:
    try:
        raw = await asyncio.to_thread(_mcp_sync, "maps_search_detail", {"id": query.poi_id}, 1)
    except MCPError as error:
        raise _mcp_error(error) from None
    data = _tool_json(raw)
    poi = (data.get("pois") or [data.get("poi") or data])[0]
    fields = ("id", "name", "location", "address", "business_area", "city", "type",
              "photo", "rating", "cost", "opentime2", "open_time")
    result = {key: poi.get(key) for key in fields if poi.get(key) is not None}
    result["photo"] = _safe_photo(result.get("photo"))
    try:
        lng, lat = (float(part) for part in result["location"].split(","))
        result["location"] = {"lng": lng, "lat": lat}
    except (KeyError, AttributeError, ValueError):
        result.pop("location", None)
    return result


@router.post("/personal-map")
async def personal_map(query: PersonalMapRequest) -> dict:
    try:
        raw = await asyncio.to_thread(
            _mcp_sync, "maps_schema_personal_map",
            {"orgName": query.name, "lineList": [{
                "title": "候选小区", "pointInfoList": [
                    {"name": point.name, "poiId": point.poi_id, "lon": point.lng, "lat": point.lat}
                    for point in query.points
                ],
            }]},
            1,
        )
    except MCPError as error:
        raise _mcp_error(error) from None
    link = _url(raw)
    if not link:
        raise HTTPException(502, "高德没有返回看房地图链接")
    return {"url": link}


@router.post("/navigate")
async def navigate(query: NavigationRequest) -> dict:
    try:
        raw = await asyncio.to_thread(
            _mcp_sync, "maps_schema_navi",
            {"lon": str(query.lng), "lat": str(query.lat)}, 1,
        )
    except MCPError as error:
        raise _mcp_error(error) from None
    link = _url(raw)
    if not link:
        raise HTTPException(502, "高德没有返回导航链接")
    return {"url": link}


def _polyline_points(value: object) -> list[list[float]]:
    if isinstance(value, str):
        values: list[object] = value.split(";")
    elif isinstance(value, list):
        values = value
    else:
        return []

    points: list[list[float]] = []
    for item in values:
        if isinstance(item, str):
            pair: list[object] = item.split(",", 1)
        elif isinstance(item, (list, tuple)) and len(item) >= 2:
            pair = [item[0], item[1]]
        elif isinstance(item, dict):
            pair = [item.get("lng", item.get("lon", item.get("x"))),
                    item.get("lat", item.get("y"))]
        else:
            continue
        try:
            lng, lat = float(pair[0]), float(pair[1])
        except (TypeError, ValueError, IndexError, OverflowError):
            continue
        if math.isfinite(lng) and math.isfinite(lat) and -180 <= lng <= 180 and -90 <= lat <= 90:
            if not points or points[-1] != [lng, lat]:
                points.append([lng, lat])
    return points


def _route_metric(value: object) -> int | None:
    if isinstance(value, str):
        value = value.strip()
        if not re.fullmatch(r"[0-9]{1,15}", value):
            return None
        value = int(value)
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    return value if type(value) is int and 0 <= value < 10**15 else None


def _route(data: dict) -> dict | None:
    route = data.get("route", data)
    if not isinstance(route, dict):
        return None
    paths = route.get("paths")
    if not isinstance(paths, list) or not paths or not isinstance(paths[0], dict):
        return None
    path = paths[0]
    geometry: list[list[float]] = []
    steps = path.get("steps")
    for step in steps if isinstance(steps, list) else []:
        if not isinstance(step, dict):
            geometry = []
            break
        segment = _polyline_points(step.get("polyline") or step.get("path"))
        if not segment:
            geometry = []
            break
        if geometry and segment and geometry[-1] == segment[0]:
            segment = segment[1:]
        geometry.extend(segment)
    if len(geometry) < 2:
        geometry = _polyline_points(path.get("polyline") or path.get("path"))
    return {
        "duration": _route_metric(path.get("duration")),
        "distance": _route_metric(path.get("distance")),
        "geometry": geometry if len(geometry) >= 2 else None,
    }


def _haversine(a: Coordinate, b: Coordinate) -> float:
    rad = math.pi / 180
    lat1, lat2 = a.lat * rad, b.lat * rad
    dlat, dlon = (b.lat - a.lat) * rad, (b.lng - a.lng) * rad
    value = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlon / 2) ** 2
    return 6371000 * 2 * math.asin(math.sqrt(value))


@router.post("/viewing-plan")
async def viewing_plan(query: ViewingPlanRequest) -> dict:
    locations: list[Coordinate] = [query.origin, *query.destinations]
    edges: dict[tuple[int, int], dict] = {}
    client = AMapMCP(max_calls=9)
    try:
        await asyncio.to_thread(client.start)
        for start in range(len(locations)):
            for end in range(1, len(locations)):
                if start == end:
                    continue
                a, b = locations[start], locations[end]
                if _haversine(a, b) > 100_000:
                    raise HTTPException(422, "看房地点之间超过步行规划范围")
                raw = await asyncio.to_thread(client.call, "maps_direction_walking",
                    {"origin": a.pair(), "destination": b.pair()})
                leg = _route(_tool_json(raw))
                if leg is not None and leg["duration"] is not None:
                    edges[(start, end)] = leg
    except MCPError as error:
        raise _mcp_error(error) from None
    best: tuple[int, tuple[int, ...]] | None = None
    for order in permutations(range(1, len(locations))):
        route = (0, *order)
        if any((a, b) not in edges for a, b in zip(route, route[1:])):
            continue
        duration = sum(edges[(a, b)]["duration"] for a, b in zip(route, route[1:]))
        if best is None or duration < best[0]:
            best = (duration, order)
    if best is None:
        raise HTTPException(502, "缺少完整的步行时间，暂时无法推荐看房顺序")
    order = best[1]
    stops = [{"name": query.destinations[index - 1].name, "poiId": query.destinations[index - 1].poi_id}
             for index in order]
    legs = [{"from": "出发地" if a == 0 else query.destinations[a - 1].name,
             "to": query.destinations[b - 1].name,
             **edges[(a, b)]} for a, b in zip((0, *order), order)]
    distances = [leg["distance"] for leg in legs]
    return {"stops": stops, "legs": legs, "totalDuration": best[0],
            "totalDistance": None if None in distances else sum(distances)}
