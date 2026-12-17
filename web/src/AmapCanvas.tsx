import { useEffect, useRef, useState } from "react";
import { fetchAMapJsApiConfig } from "./api";
import { loadAMap, type AMapCoordinate, type AMapMapInstance, type AMapSdk } from "./amap";
import type { MapScene, MapSceneMarker } from "./mapScene";
import { candidateLabel, CANDIDATE_COLORS } from "./mapScene";
import type { LocationRef } from "./types";

export type AMapStatus = "checking" | "not-configured" | "loading" | "ready" | "error";

interface Props {
  scene: MapScene;
  onPick: (id: string) => void;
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
  return marker.candidateIndex === null ? "起" : candidateLabel(marker.candidateIndex);
}

function markerClass(marker: MapSceneMarker): string {
  if (marker.kind === "destination") return "amap-location-pin amap-location-pin-destination";
  return `amap-location-pin amap-location-pin-candidate-${(marker.candidateIndex ?? 0) % CANDIDATE_COLORS.length}`;
}

function createMarker(sdk: AMapSdk, marker: MapSceneMarker, coordinate: AMapCoordinate, pick: Props["onPick"]) {
  const selectable = marker.active !== undefined && !!marker.homeId;
  const content = document.createElement(selectable ? "button" : "div");
  content.className = markerClass(marker);
  content.textContent = markerText(marker);
  content.setAttribute("aria-label", marker.location.label);
  if (selectable) {
    const time = marker.seconds == null ? "待查" : Math.ceil(marker.seconds / 60) + "分";
    content.className = "time-pin" + (marker.active ? " is-current" : "");
    content.style.opacity = marker.active ? "1" : "0.5";
    content.textContent += " · " + time;
    content.setAttribute("aria-pressed", String(marker.active));
    content.setAttribute("aria-label", marker.location.label + " " + time);
    content.onclick = event => {
      event.stopPropagation();
      pick(marker.homeId!);
    };
    if (marker.active) {
      const name = document.createElement("span");
      name.className = "pin-name";
      name.textContent = marker.location.label;
      content.append(name);
    }
  }
  return new sdk.Marker({
    position: coordinate,
    zIndex: marker.active ? 220 : marker.kind === "destination" ? 180 : 100,
    content,
    anchor: "bottom-center",
    title: marker.location.label,
  });
}

function createOverlays(sdk: AMapSdk, scene: MapScene, pick: Props["onPick"]) {
  const overlays = [];
  const fitOverlays = [];
  const confirmedMarkers = scene.markers.filter(marker => mapCoordinate(marker.location));

  for (const marker of confirmedMarkers) {
    const coordinate = mapCoordinate(marker.location);
    if (!coordinate) continue;
    const overlay = createMarker(sdk, marker, coordinate, pick);
    overlays.push(overlay);
    fitOverlays.push(overlay);
  }

  const hasFocusedRoute = scene.routes.some(route => route.selected);
  for (const route of scene.routes) {
    if (route.evidence.source !== "amap" || !route.path || route.path.length < 2) continue;
    const path = route.path.filter(([lng, lat]) =>
      Number.isFinite(lng) && Number.isFinite(lat) && lng >= -180 && lng <= 180 && lat >= -90 && lat <= 90,
    );
    if (path.length < 2) continue;
    const overlay = new sdk.Polyline({
      path,
      strokeColor: route.color,
      strokeWeight: route.selected ? 6 : 3,
      strokeOpacity: route.selected ? 0.96 : hasFocusedRoute ? 0.18 : 0.62,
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
    const circle = new sdk.Circle({
      center: coordinate,
      radius: range.radiusM,
      strokeColor: color,
      strokeWeight: 1,
      strokeOpacity: 0.55,
      fillColor: color,
      fillOpacity: 0.08,
      zIndex: 20,
    });
    overlays.push(circle);
    if (scene.markers.some(marker => marker.kind === "destination" && marker.location.id === range.center.id)) {
      fitOverlays.push(circle);
    }
  }

  return { overlays, fitOverlays, hasMarkers: confirmedMarkers.length > 0 };
}

function MapNotice({ status, hasMarkers, hasRoutes, hasRouteEvidence }: { status: AMapStatus; hasMarkers: boolean; hasRoutes: boolean; hasRouteEvidence: boolean }) {
  if (status === "ready" && hasMarkers && (hasRoutes || !hasRouteEvidence)) return null;

  const content = (() => {
    switch (status) {
      case "checking":
        return { title: "正在读取高德地图配置", detail: "正在检查 API 服务中的地图凭据。" };
      case "not-configured":
        return {
          title: "高德地图尚未配置",
          detail: "请检查 api/.env 中的 AMAP_JS_API_KEY 和 AMAP_SECURITY_JS_CODE，并使用 --env-file .env 重启 API。",
        };
      case "loading":
        return { title: "正在加载地图底图", detail: "首次加载需要从高德地图服务读取在线资源。" };
      case "error":
        return {
          title: "暂时无法加载地图底图",
          detail: "请检查 /api/v1/map-config、/_AMapService 代理、高德域名白名单和网络，修复后刷新页面。",
        };
      case "ready":
        return hasMarkers
          ? { title: "暂无可绘制的路线", detail: "高德未返回当前场景的路线轨迹。" }
          : { title: "在地图上看看未来的家", detail: "选好工作地和小区，地图会标出它们的位置。" };
    }
  })();

  return (
    <div className={"map-empty" + (status === "ready" && hasMarkers ? " no-geometry" : "")} role="status">
      {!hasMarkers && <img src="/favicon.svg" width="42" height="42" alt="" />}
      {(!hasMarkers || status !== "ready") && <h3>{content.title}</h3>}
      <p>{content.detail}</p>
    </div>
  );
}

export function AmapCanvas({ scene, onStatusChange, onPick }: Props) {
  const pick = useRef(onPick);
  useEffect(() => { pick.current = onPick; }, [onPick]);
  const hostRef = useRef<HTMLDivElement>(null);
  const fittedScene = useRef("");
  const [mapState, setMapState] = useState<AMapInstanceState | null>(null);
  const [status, setStatus] = useState<AMapStatus>("checking");
  const hasRoutes = scene.routes.some(route => route.evidence.source === "amap" && (route.path?.length ?? 0) >= 2);

  useEffect(() => {
    let active = true;
    let map: AMapMapInstance | null = null;
    let timer: number | undefined;
    let observer: ResizeObserver | undefined;
    const updateStatus = (next: AMapStatus) => {
      if (!active) return;
      window.clearTimeout(timer);
      if (next === "loading") timer = window.setTimeout(() => updateStatus("error"), 20000);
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
        const host = hostRef.current;
        if (!host.clientWidth || !host.clientHeight) {
          await new Promise<void>(resolve => {
            observer = new ResizeObserver(() => {
              if (host.clientWidth && host.clientHeight) {
                observer?.disconnect();
                resolve();
              }
            });
            observer.observe(host);
          });
          if (!active) return;
        }

        map = new sdk.Map(host, {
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
        fittedScene.current = "";
        setMapState(instance);
        map.on("complete", () => updateStatus("ready"));
      } catch {
        updateStatus("error");
      }
    }

    void initialize();
    return () => {
      active = false;
      window.clearTimeout(timer);
      observer?.disconnect();
      map?.destroy();
    };
  }, [onStatusChange]);

  useEffect(() => {
    if (!mapState) return;
    const { overlays, fitOverlays } = createOverlays(mapState.sdk, scene, id => pick.current(id));
    mapState.map.clearMap();
    if (overlays.length > 0) mapState.map.add(overlays);
    // Keep the user's zoom and pan while switching between the same candidates.
    const fitKey = JSON.stringify([
      scene.markers.map(marker => mapCoordinate(marker.location)),
      scene.routes.map(route => [route.id, route.path?.length]),
      scene.ranges.map(range => range.radiusM),
    ]);
    if (fitOverlays.length > 0 && fittedScene.current !== fitKey) {
      mapState.map.setFitView(fitOverlays, false, [72, 52, 45, 52], 16);
    }
    fittedScene.current = fitKey;
  }, [mapState, scene]);

  const hasMarkers = scene.markers.some(marker => mapCoordinate(marker.location));

  return (
    <div className="amap-canvas">
      <div ref={hostRef} className="amap-map-host" aria-label="高德地图底图" />
      <MapNotice status={status} hasMarkers={hasMarkers} hasRoutes={hasRoutes} hasRouteEvidence={scene.routeOptions.length > 0} />
    </div>
  );
}
