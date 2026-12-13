import { useEffect, useRef, useState } from "react";
import { fetchAMapJsApiConfig } from "./api";
import { loadAMap, type AMapCoordinate, type AMapMapInstance, type AMapSdk } from "./amap";
import type { MapScene, MapSceneMarker } from "./mapScene";
import { candidateLabel, CANDIDATE_COLORS } from "./mapScene";
import type { LocationRef } from "./types";

export type AMapStatus = "checking" | "not-configured" | "loading" | "ready" | "error";

interface Props {
  scene: MapScene;
  onStatusChange: (status: AMapStatus) => void;
}

interface AMapInstanceState {
  sdk: AMapSdk;
  map: AMapMapInstance;
}

function mapCoordinate(location: LocationRef): AMapCoordinate | null {
  const { lng, lat } = location;
  if (
    location.entranceSource === "synthetic" ||
    lng === null ||
    lat === null ||
    !Number.isFinite(lng) ||
    !Number.isFinite(lat) ||
    lng < -180 ||
    lng > 180 ||
    lat < -90 ||
    lat > 90
  ) {
    return null;
  }
  return [lng, lat];
}

function markerText(marker: MapSceneMarker): string {
  if (marker.kind === "destination") return "终";
  return candidateLabel(marker.candidateIndex ?? 0);
}

function markerClass(marker: MapSceneMarker): string {
  if (marker.kind === "destination") return "amap-location-pin amap-location-pin-destination";
  return `amap-location-pin amap-location-pin-candidate-${(marker.candidateIndex ?? 0) % CANDIDATE_COLORS.length}`;
}

function createMarker(sdk: AMapSdk, marker: MapSceneMarker, coordinate: AMapCoordinate) {
  const content = document.createElement("div");
  content.className = markerClass(marker);
  content.textContent = markerText(marker);
  content.setAttribute("aria-label", marker.location.label);
  return new sdk.Marker({
    position: coordinate,
    content,
    anchor: "bottom-center",
    title: marker.location.label,
  });
}

function createOverlays(sdk: AMapSdk, scene: MapScene) {
  const overlays = [];
  const fitOverlays = [];
  const confirmedMarkers = scene.markers.filter(marker => mapCoordinate(marker.location));

  for (const marker of confirmedMarkers) {
    const coordinate = mapCoordinate(marker.location);
    if (!coordinate) continue;
    const overlay = createMarker(sdk, marker, coordinate);
    overlays.push(overlay);
    fitOverlays.push(overlay);
  }

  for (const route of scene.routes) {
    if (route.evidence.source !== "amap" || !route.path || route.path.length < 2) continue;
    const path = route.path.filter(([lng, lat]) =>
      Number.isFinite(lng) && Number.isFinite(lat) && lng >= -180 && lng <= 180 && lat >= -90 && lat <= 90,
    );
    if (path.length < 2) continue;
    const overlay = new sdk.Polyline({
      path,
      strokeColor: route.color,
      strokeWeight: route.selected ? 6 : 4,
      strokeOpacity: 0.92,
      strokeStyle: route.lineStyle === "dashed" ? "dashed" : "solid",
      lineJoin: "round",
      lineCap: "round",
      zIndex: route.selected ? 90 : 70,
    });
    overlays.push(overlay);
    fitOverlays.push(overlay);
  }

  for (const range of scene.ranges) {
    const coordinate = mapCoordinate(range.center);
    if (!coordinate) continue;
    const candidateIndex = scene.markers.find(marker => marker.kind === "home" && marker.location.id === range.center.id)?.candidateIndex ?? 0;
    const color = CANDIDATE_COLORS[candidateIndex % CANDIDATE_COLORS.length];
    overlays.push(new sdk.Circle({
      center: coordinate,
      radius: range.radiusM,
      strokeColor: color,
      strokeWeight: 1,
      strokeOpacity: 0.55,
      fillColor: color,
      fillOpacity: 0.08,
      zIndex: 20,
    }));
  }

  return { overlays, fitOverlays, hasMarkers: confirmedMarkers.length > 0 };
}

function MapNotice({ status, hasMarkers, hasRoutes, hasRouteEvidence }: { status: AMapStatus; hasMarkers: boolean; hasRoutes: boolean; hasRouteEvidence: boolean }) {
  if (status === "ready" && hasMarkers && hasRoutes) return null;

  const content = (() => {
    switch (status) {
      case "checking":
        return { kicker: "地图配置", title: "正在读取高德地图配置", detail: "正在检查 API 服务中的地图凭据。" };
      case "not-configured":
        return {
          kicker: "高德地图待配置",
          title: "配置 JS API Key 后加载真实底图",
          detail: "在 api/.env 设置 AMAP_JS_API_KEY 与 AMAP_SECURITY_JS_CODE，重启 API，并在高德控制台限制允许的域名。",
        };
      case "loading":
        return { kicker: "高德地图", title: "正在加载地图底图", detail: "首次加载需要从高德地图服务读取在线资源。" };
      case "error":
        return {
          kicker: "高德地图连接失败",
          title: "暂时无法加载地图底图",
          detail: "请检查 Key、安全密钥、域名白名单和网络连接。演示路线不会代替真实地图数据。",
        };
      case "ready":
        return hasMarkers && hasRoutes
          ? { kicker: "路线数据", title: "当前场景暂无可绘制路线", detail: "地点标记已确认；只有路线服务返回真实几何时才会绘制路线。" }
          : hasMarkers
          ? !hasRouteEvidence ? {
              kicker: "地点已确认",
              title: "开始对比后规划路线",
              detail: "地图已标出所选地点；点击“开始对比”后，高德将计算通勤和步行路线。",
            } : {
              kicker: "高德底图已连接",
              title: "当前场景没有可绘制的路线",
              detail: "地点标记已确认；路线服务没有返回该场景的路线几何。",
            }
          : {
              kicker: "高德底图已连接",
              title: "选择地点后开始路线对比",
              detail: "先选择省、市、区，再确认工作地和多个小区；只有高德返回的路线几何会显示在地图上。",
            };
    }
  })();

  return (
    <div className={"map-empty" + (status === "ready" ? " is-map-connected" : "")} role="status">
      <p className="section-kicker">{content.kicker}</p>
      <h3>{content.title}</h3>
      <p>{content.detail}</p>
    </div>
  );
}

export function AmapCanvas({ scene, onStatusChange }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [mapState, setMapState] = useState<AMapInstanceState | null>(null);
  const [status, setStatus] = useState<AMapStatus>("checking");
  const hasRoutes = scene.routes.some(route => route.evidence.source === "amap" && (route.path?.length ?? 0) >= 2);

  useEffect(() => {
    let active = true;
    let map: AMapMapInstance | null = null;
    const updateStatus = (next: AMapStatus) => {
      if (!active) return;
      setStatus(next);
      onStatusChange(next);
    };

    async function initialize() {
      try {
        const config = await fetchAMapJsApiConfig();
        if (!active) return;
        if (!config.enabled) {
          updateStatus("not-configured");
          return;
        }

        updateStatus("loading");
        const sdk = await loadAMap(config);
        if (!active || !hostRef.current) return;

        map = new sdk.Map(hostRef.current, {
          viewMode: "2D",
          zoom: 5,
          mapStyle: "amap://styles/whitesmoke",
          resizeEnable: true,
          dragEnable: true,
          zoomEnable: true,
        });
        map.addControl(new sdk.Scale());
        map.addControl(new sdk.ToolBar());
        const instance = { sdk, map };
        setMapState(instance);
        map.on("complete", () => updateStatus("ready"));
      } catch {
        updateStatus("error");
      }
    }

    void initialize();
    return () => {
      active = false;
      map?.destroy();
    };
  }, [onStatusChange]);

  useEffect(() => {
    if (!mapState) return;
    const { overlays, fitOverlays } = createOverlays(mapState.sdk, scene);
    mapState.map.clearMap();
    if (overlays.length > 0) mapState.map.add(overlays);
    if (fitOverlays.length > 0) {
      mapState.map.setFitView(fitOverlays, false, [72, 56, 112, 56], 16);
    }
  }, [mapState, scene]);

  const hasMarkers = scene.markers.some(marker => mapCoordinate(marker.location));

  return (
    <div className="amap-canvas">
      <div ref={hostRef} className="amap-map-host" aria-label="高德地图底图" />
      <MapNotice status={status} hasMarkers={hasMarkers} hasRoutes={hasRoutes} hasRouteEvidence={scene.routeOptions.length > 0} />
    </div>
  );
}
