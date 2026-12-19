import { useEffect, useRef, useState } from "react";
import { fetchAMapJsApiConfig } from "./api";
import { loadAMap, type AMapCoordinate, type AMapMapInstance, type AMapSdk } from "./amap";
import type { MapScene, MapSceneMarker } from "./mapScene";
import { candidateLabel, CANDIDATE_COLORS } from "./mapScene";
import type { LocationRef } from "./types";

export type AMapStatus = "checking" | "not-configured" | "loading" | "ready" | "error";

interface Props {
  inset: number;
  scene: MapScene;
  onPick: (id: string) => void;
  onDetails?: (id: string) => void;
  onStatusChange: (status: AMapStatus) => void;
  hideNotice?: boolean;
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
  if (marker.tag) return marker.tag;
  if (marker.kind === "destination") return "终";
  return marker.candidateIndex === null ? "起" : candidateLabel(marker.candidateIndex);
}

function markerClass(marker: MapSceneMarker): string {
  if (marker.kind === "destination") return "amap-location-pin amap-location-pin-destination";
  return `amap-location-pin amap-location-pin-candidate-${(marker.candidateIndex ?? 0) % CANDIDATE_COLORS.length}`;
}

function createMarkerInfo(marker: MapSceneMarker, pick: Props["onPick"], openDetails?: (id: string) => void) {
  const content = document.createElement("div");
  content.className = "map-marker-info";
  const badge = document.createElement("small");
  badge.textContent = marker.tag ?? (marker.kind === "home" && marker.candidateIndex !== null
    ? `候选 ${candidateLabel(marker.candidateIndex)}` : "地点");
  const title = document.createElement("strong");
  title.textContent = marker.location.label;
  content.append(badge, title);
  for (const detail of marker.details ?? []) {
    const line = document.createElement("p");
    line.textContent = detail;
    content.append(line);
  }
  if (marker.homeId && marker.active !== undefined) {
    const actions = document.createElement("div");
    actions.className = "map-info-actions";
    const action = document.createElement("button");
    action.type = "button";
    action.textContent = "查看该小区路线";
    action.onclick = event => {
      event.stopPropagation();
      pick(marker.homeId!);
    };
    actions.append(action);
    if (openDetails) {
      const nearby = document.createElement("button");
      nearby.type = "button";
      nearby.className = "map-info-nearby";
      nearby.textContent = "周边配套";
      nearby.onclick = event => {
        event.stopPropagation();
        openDetails(marker.homeId!);
      };
      actions.append(nearby);
    }
    content.append(actions);
  }
  return content;
}

function createMarker(
  sdk: AMapSdk,
  marker: MapSceneMarker,
  coordinate: AMapCoordinate,
  showInfo: (marker: MapSceneMarker, coordinate: AMapCoordinate) => void,
) {
  const selectable = marker.active !== undefined && !!marker.homeId;
  const content = document.createElement("button");
  content.type = "button";
  content.className = markerClass(marker);
  content.textContent = markerText(marker);
  content.setAttribute("aria-label", marker.location.label);
  if (selectable) {
    const time = marker.seconds == null ? "待查" : Math.ceil(marker.seconds / 60) + "分";
    content.className = "time-pin" + (marker.active ? " is-current" : "");
    content.style.opacity = marker.active ? "1" : "0.9";
    content.textContent += (marker.active ? " · " : " ") + time;
    if (marker.partner != null) content.textContent += " / " + Math.ceil(marker.partner / 60) + "分";
    if (marker.active && marker.score != null) content.textContent += " · ★ " + marker.score;
    content.setAttribute("aria-pressed", String(marker.active));
    content.setAttribute("aria-label", marker.location.label + " " + time);
    if (marker.active) {
      const name = document.createElement("span");
      name.className = "pin-name";
      name.textContent = marker.location.label;
      content.append(name);
    }
  }
  content.onclick = event => {
    event.stopPropagation();
    showInfo(marker, coordinate);
  };
  return new sdk.Marker({
    position: coordinate,
    zIndex: marker.active ? 220 : marker.kind === "destination" ? 180 : 100,
    content,
    anchor: "bottom-center",
    title: marker.location.label,
  });
}

// Shift only the label. The marker anchor and route geometry stay at the POI.
function separateLabels(host: HTMLElement, inset: number) {
  const pins = [...host.querySelectorAll<HTMLElement>(".time-pin, .service-pin")];
  for (const pin of pins) pin.style.visibility = "";
  pins.forEach(pin => pin.style.removeProperty("translate"));
  const bounds = host.getBoundingClientRect();
  const placed = [...host.querySelectorAll(".amap-location-pin-destination")].map(node => node.getBoundingClientRect());
  const candidates = pins.map(pin => ({
    pin, box: pin.getBoundingClientRect(), name: pin.querySelector(".pin-name")?.getBoundingClientRect(),
  })).sort((a, b) => Number(!!b.name) - Number(!!a.name) ||
    Number(a.pin.classList.contains("service-pin")) - Number(b.pin.classList.contains("service-pin")));
  for (const { pin, box, name } of candidates) {
    const stepY = box.height + 6;
    const stepX = box.width + 6;
    const offsets = [[0, 0], [0, -stepY], [0, stepY], [-stepX, 0], [stepX, 0],
      [-stepX, -stepY], [stepX, -stepY], [-stepX, stepY], [stepX, stepY], [0, -2 * stepY], [0, 2 * stepY]];
    const areas = name ? [box, name] : [box];
    const offset = offsets.find(([dx, dy]) => areas.every(area => {
      const left = area.left + dx, right = area.right + dx, top = area.top + dy, bottom = area.bottom + dy;
      return left >= bounds.left && right <= bounds.right && top >= bounds.top + 100 && bottom <= bounds.bottom - inset &&
        !placed.some(other => left < other.right + 3 && right > other.left - 3 &&
          top < other.bottom + 3 && bottom > other.top - 3);
    }));
    if (!offset && pin.classList.contains("service-pin")) {
      pin.style.visibility = "hidden";
      continue;
    }
    const [x, y] = offset ?? [0, 0];
    pin.style.translate = x + "px " + y + "px";
    pin.style.setProperty("--pin-offset", Math.hypot(x, y) + "px");
    pin.style.setProperty("--pin-angle", Math.atan2(-y, -x) + "rad");
    for (const area of areas) placed.push(new DOMRect(area.left + x, area.top + y, area.width, area.height));
  }
}

function createOverlays(
  sdk: AMapSdk,
  scene: MapScene,
  showInfo: (marker: MapSceneMarker, coordinate: AMapCoordinate) => void,
) {
  const overlays = [];
  const fitOverlays = [];
  const confirmedMarkers = scene.markers.filter(marker => mapCoordinate(marker.location));

  for (const marker of confirmedMarkers) {
    const coordinate = mapCoordinate(marker.location);
    if (!coordinate) continue;
    const overlay = createMarker(sdk, marker, coordinate, showInfo);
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

  for (const link of scene.links) {
    const origin = mapCoordinate(link.origin);
    const destination = mapCoordinate(link.destination);
    if (!origin || !destination) continue;
    overlays.push(new sdk.Polyline({
      path: [origin, destination], strokeStyle: "dashed", strokeDasharray: [2, 5],
      strokeWeight: 2, strokeOpacity: .8, strokeColor: "#98712e", zIndex: 55,
    }));
    const content = document.createElement("span");
    content.className = "service-pin";
    content.textContent = link.label;
    content.title = link.destination.label;
    overlays.push(new sdk.Marker({position: destination, content, anchor: "center", zIndex: 65}));
  }
  for (const range of scene.ranges) {
    const coordinate = mapCoordinate(range.center);
    if (!coordinate) continue;
    const candidateIndex = scene.markers.find(marker => marker.kind === "home" && marker.location.id === range.center.id)?.candidateIndex ?? 0;
    const paired = scene.ranges.length === 2;
    const color = paired ? (range === scene.ranges[0] ? "#17654f" : "#46798a")
      : CANDIDATE_COLORS[candidateIndex % CANDIDATE_COLORS.length];
    const circle = new sdk.Circle({
      center: coordinate,
      radius: range.radiusM,
      strokeColor: color,
      strokeWeight: 1,
      strokeOpacity: 0.55,
      fillColor: color,
      fillOpacity: paired ? .19 : .08,
      zIndex: 20,
    });
    overlays.push(circle);
    if (scene.markers.some(marker => marker.kind === "destination" && marker.location.id === range.center.id)) {
      fitOverlays.push(circle);
    }
  }

  return { overlays, fitOverlays, hasMarkers: confirmedMarkers.length > 0 };
}

const MAP_UNAVAILABLE_TITLE = "地图暂时加载不出来";
const MAP_UNAVAILABLE_DETAIL = "请检查网络后刷新页面。你可以先描述选房需求，或稍后再试。";

function MapNotice({ status, hasMarkers, hasRoutes, hasRouteEvidence, compact }: { status: AMapStatus; hasMarkers: boolean; hasRoutes: boolean; hasRouteEvidence: boolean; compact?: boolean }) {
  if (status === "ready" && (hasRoutes || !hasRouteEvidence)) return null;

  const content = (() => {
    switch (status) {
      case "checking":
        return { title: "正在加载地图", detail: "正在读取地图配置，请稍候。" };
      case "not-configured":
      case "error":
        return { title: MAP_UNAVAILABLE_TITLE, detail: MAP_UNAVAILABLE_DETAIL };
      case "loading":
        return { title: "正在加载地图底图", detail: "首次加载可能需要一点时间。" };
      case "ready":
        return hasMarkers
          ? { title: "暂无可绘制的路线", detail: "高德未返回当前场景的路线轨迹。" }
          : { title: "在地图上看看未来的家", detail: "选好工作地和小区，地图会标出它们的位置。" };
    }
  })();
  const devHint = status === "not-configured"
    ? "开发者：地图配置未启用"
    : status === "error" ? "开发者：地图脚本加载或初始化失败" : undefined;

  if (compact) return (
    <div className={"map-empty map-empty-pill" + (status === "ready" && hasMarkers ? " no-geometry" : "")} role="status" title={devHint}>
      <h3>{content.title}</h3>
      <p>{content.detail}</p>
    </div>
  );

  return (
    <div className={"map-empty" + (status === "ready" && hasMarkers ? " no-geometry" : "")} role="status" title={devHint}>
      {!hasMarkers && <img src="/favicon.svg" width="42" height="42" alt="" />}
      {(!hasMarkers || status !== "ready") && <h3>{content.title}</h3>}
      <p>{content.detail}</p>
    </div>
  );
}

export function AmapCanvas({ scene, inset, onStatusChange, onPick, onDetails, hideNotice = false }: Props) {
  const pick = useRef(onPick);
  const details = useRef(onDetails);
  useEffect(() => { pick.current = onPick; }, [onPick]);
  useEffect(() => { details.current = onDetails; }, [onDetails]);
  const hostRef = useRef<HTMLDivElement>(null);
  const fittedScene = useRef("");
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setSize({ width, height });
    });
    observer.observe(hostRef.current!);
    return () => observer.disconnect();
  }, []);
  const lastHome = useRef<string | null>(null);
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
          console.warn("[map] AMap JS API is not enabled in the backend map configuration.");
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
          center: [116.405, 39.904],
          zoom: 11.55,
          mapStyle: "amap://styles/normal",
          showLabel: true,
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
      } catch (cause) {
        console.warn("[map] Failed to load or initialize AMap JS API.", cause);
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
    if (!mapState || status !== "ready" || !size.width || !size.height) return;
    const infoWindow = new mapState.sdk.InfoWindow({ isCustom: false, autoMove: true, offset: [0, -24] });
    const { overlays, fitOverlays } = createOverlays(mapState.sdk, scene, (marker, coordinate) => {
      infoWindow.setContent(createMarkerInfo(marker, id => pick.current(id), id => details.current?.(id)));
      infoWindow.open(mapState.map, coordinate);
    });
    mapState.map.clearMap();
    if (overlays.length > 0) mapState.map.add(overlays);
    // Keep the user's zoom and pan while switching between the same candidates.
    // AMap avoid is [top, bottom, left, right], unlike CSS shorthand.
    const top = inset ? Math.min(scene.ranges.length ? 230 : 180, Math.floor(size.height * .34)) : 90;
    const bottom = inset ? Math.min(inset + 26, Math.max(0, size.height - top - 72)) : 54;
    const side = inset ? Math.min(72, Math.floor(size.width * .18)) : 45;
    const fitKey = JSON.stringify([
      size, top, bottom, side,
      scene.markers.map(marker => [marker.location.id, mapCoordinate(marker.location)]).sort(),
      scene.routes.map(route => [route.id, route.path?.length]).sort(),
      scene.ranges.map(range => range.radiusM),
    ]);
    if (fitOverlays.length > 0 && fittedScene.current !== fitKey) {
      mapState.map.setFitView(fitOverlays, false, [top, bottom, side, side], 16);
    } else {
      const active = scene.markers.find(marker => marker.active);
      const point = active && mapCoordinate(active.location);
      if (point && active.homeId !== lastHome.current && !inset) mapState.map.panTo?.(point, 280);
    }
    lastHome.current = scene.markers.find(marker => marker.active)?.homeId ?? null;
    fittedScene.current = fitKey;
    let frame = 0;
    const arrange = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (hostRef.current) separateLabels(hostRef.current, inset);
      });
    };
    arrange();
    mapState.map.on("moveend", arrange);
    mapState.map.on("zoomend", arrange);
    return () => {
      cancelAnimationFrame(frame);
      mapState.map.off?.("moveend", arrange);
      mapState.map.off?.("zoomend", arrange);
    };
  }, [mapState, scene, inset, size, status]);

  const hasMarkers = scene.markers.some(marker => mapCoordinate(marker.location));

  return (
    <div className="amap-canvas">
      <div ref={hostRef} className="amap-map-host" aria-label="高德地图底图" />
      {!hideNotice && <MapNotice status={status} compact={!!inset} hasMarkers={hasMarkers} hasRoutes={hasRoutes} hasRouteEvidence={scene.routeOptions.length > 0} />}
    </div>
  );
}
