from __future__ import annotations

import asyncio
import os
import re
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode
from urllib.request import Request as UrlRequest, urlopen

from fastapi import HTTPException, Request, Response


_STYLE_PATH = re.compile(r"^[A-Za-z0-9._/-]*$")
_JSAPI_SERVICE_PATHS = {
    "v3/config/district",
    "v3/place/text",
    "v3/place/around",
    "v3/direction/transit/integrated",
    "v3/direction/walking",
    "v4/direction/bicycling",
    "v5/direction/bicycling",
}


def js_api_config() -> dict[str, bool | str | None]:
    key = os.getenv("AMAP_JS_API_KEY", "").strip()
    security_code = os.getenv("AMAP_SECURITY_JS_CODE", "").strip()
    if not key or not security_code:
        return {"enabled": False, "key": None, "servicePath": None}

    return {"enabled": True, "key": key, "servicePath": "/_AMapService"}


async def _forward_amap_request(
    request: Request,
    upstream_url: str,
    cache_control: str,
) -> Response:
    security_code = os.getenv("AMAP_SECURITY_JS_CODE", "").strip()
    if not os.getenv("AMAP_JS_API_KEY", "").strip() or not security_code:
        raise HTTPException(status_code=503, detail="AMap JS API is not configured")
    query = [(key, value) for key, value in request.query_params.multi_items() if key != "jscode"]
    query.append(("jscode", security_code))
    upstream_url = f"{upstream_url}?{urlencode(query)}"

    def fetch_resource() -> tuple[bytes, int, str]:
        upstream_request = UrlRequest(
            upstream_url,
            headers={"User-Agent": "self-livemap/0.1"},
        )
        try:
            with urlopen(upstream_request, timeout=15) as upstream_response:
                return (
                    upstream_response.read(),
                    upstream_response.status,
                    upstream_response.headers.get("Content-Type", "application/octet-stream"),
                )
        except HTTPError as error:
            return (
                error.read(),
                error.code,
                error.headers.get("Content-Type", "application/octet-stream"),
            )
        except URLError as error:
            raise HTTPException(status_code=502, detail="AMap service is unavailable") from error

    body, status_code, content_type = await asyncio.to_thread(fetch_resource)
    return Response(
        content=body,
        status_code=status_code,
        headers={"Content-Type": content_type, "Cache-Control": cache_control},
    )


async def proxy_map_style(request: Request, style_path: str = "") -> Response:
    if not _STYLE_PATH.fullmatch(style_path) or any(part == ".." for part in style_path.split("/")):
        raise HTTPException(status_code=404, detail="Map style resource not found")
    resource = quote(style_path, safe="/-._~")
    resource_suffix = f"/{resource}" if resource else ""
    upstream_url = f"https://webapi.amap.com/v4/map/styles{resource_suffix}"
    return await _forward_amap_request(request, upstream_url, "public, max-age=3600")


async def proxy_jsapi_log(request: Request) -> Response:
    upstream_url = "https://restapi.amap.com/v3/log/init"
    return await _forward_amap_request(request, upstream_url, "no-store")


async def proxy_jsapi_service(request: Request, service_path: str) -> Response:
    normalized_path = service_path.strip("/")
    if normalized_path not in _JSAPI_SERVICE_PATHS:
        raise HTTPException(status_code=404, detail="AMap service not found")
    upstream_url = f"https://restapi.amap.com/{normalized_path}"
    return await _forward_amap_request(request, upstream_url, "no-store")
