"""Opt-in live check. Use only public places and never print upstream payloads."""
from urllib.parse import urlsplit

from fastapi.testclient import TestClient

from app.amap_mcp import AMapMCP, MCPError
from app.main import app


def verify():
    client = TestClient(app, raise_server_exceptions=False)
    base = "/api/v1/amap"
    if not client.get(base + "/status").json()["enabled"]:
        raise SystemExit("未配置 AMAP_WEBSERVICE_KEY，未发起外部请求")

    def post(endpoint, body):
        response = client.post(base + "/" + endpoint, json=body)
        print(endpoint, response.status_code)
        if not response.is_success:
            if response.status_code == 502:
                print(response.json().get("detail", "上游请求失败"))
            raise SystemExit("接口验收失败，已停止")
        return response.json()

    geo = AMapMCP()
    geo.start()
    data = geo.call("maps_geo", {"address": "上海市人民广场", "city": "上海市"})
    lng, lat = map(float, data["results"][0]["location"].split(","))
    origin = {"lng": lng, "lat": lat}
    places = post("around", {**origin, "keywords": "咖啡", "radius": 1500})["results"]
    if len(places) < 2 or len({p["id"] for p in places[:2]}) != 2:
        raise SystemExit("未取得两个不同的公共地点")
    direct = all(p["source"] == "高德 MCP" for p in places)
    print("周边来源", "MCP" if direct else "Web 服务降级", "地点数", len(places))
    points = [{"poiId": p["id"], "name": p["name"], **p["location"]} for p in places[:2]]
    detail = post("detail", {"poiId": points[0]["poiId"]})
    if not detail.get("name") or not detail.get("location") or detail.get("id") != points[0]["poiId"]:
        raise SystemExit("详情缺失或地点不匹配")
    for endpoint, body in [
        ("navigate", places[0]["location"]),
        ("personal-map", {"name": "公共地点验收", "points": points}),
    ]:
        url = urlsplit(post(endpoint, body)["url"])
        host = url.hostname or ""
        if url.scheme != "amapuri" and not (
            url.scheme == "https" and (host == "amap.com" or host.endswith(".amap.com"))
        ):
            raise SystemExit("链接格式或域名异常")
    plan = post("viewing-plan", {"origin": origin, "destinations": points})
    legs = plan["legs"]
    if (len(legs) != 2 or {s["poiId"] for s in plan["stops"]} != {p["poiId"] for p in points}
            or any(leg["duration"] is None or leg["distance"] is None for leg in legs)
            or [leg["to"] for leg in legs] != [stop["name"] for stop in plan["stops"]]
            or legs[1]["from"] != legs[0]["to"]
            or sum(leg["duration"] for leg in legs) != plan["totalDuration"]
            or sum(leg["distance"] for leg in legs) != plan["totalDistance"]):
        raise SystemExit("路线证据不完整或合计不一致")
    print("分段（秒、米）", [(leg["duration"], leg["distance"]) for leg in legs])
    print("步行秒数", plan["totalDuration"], "总米数", plan["totalDistance"])
    drawable = sum(bool(leg["geometry"]) for leg in legs)
    print("可绘制轨迹段数", drawable, "/", len(legs))
    if not direct:
        raise SystemExit("周边使用了降级接口，MCP 全流程未通过")
    print("MCP 地点、链接生成和顺序计算通过，未唤起客户端")
    if drawable != len(legs):
        print("路线轨迹不完整，地图折线未通过完整验收")
        raise SystemExit(2)


if __name__ == "__main__":
    try:
        verify()
    except MCPError as error:
        raise SystemExit(str(error)) from None
    except Exception as error:
        raise SystemExit(f"验收中止，异常类型 {type(error).__name__}") from None
