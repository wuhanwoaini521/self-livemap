import { record } from "./usage";
import type { AMapJsApiConfig } from "./api";

export type AMapCoordinate = [number, number];

export interface AMapPointLike {
  lng?: number;
  lat?: number;
  getLng?: () => number;
  getLat?: () => number;
}

export type AMapPoint = AMapCoordinate | AMapPointLike;

export interface AMapPoi {
  cityname?: string;
  pname?: string;
  adname?: string;
  id?: string;
  name?: string;
  address?: string | string[];
  location?: AMapPoint;
  adcode?: string;
  citycode?: string;
  type?: string;
  distance?: string | number;
  entr_location?: AMapPoint | string;
}

export interface AMapSearchResult {
  poiList?: { pois?: AMapPoi[] };
  pois?: AMapPoi[];
}

export interface AMapTransitPlan {
  time?: number;
  distance?: number;
  walking_distance?: number;
  segments?: Array<{
    instruction?: string;
    walking?: { steps?: Array<{ instruction?: string; path?: AMapPoint[] }> };
    transit?: { lines?: Array<{ name?: string; path?: AMapPoint[]; geton?: { name?: string }; getoff?: { name?: string }; via_num?: number }> };
  }>;
  path?: AMapPoint[];
}

export interface AMapTransitResult {
  plans?: AMapTransitPlan[];
}

export interface AMapWalkingRoute {
  rides?: Array<{ instruction?: string; path?: AMapPoint[] }>;
  time?: number;
  distance?: number;
  steps?: Array<{ instruction?: string; path?: AMapPoint[] }>;
}

export interface AMapWalkingResult {
  routes?: AMapWalkingRoute[];
}

export type AMapSearchCallback = (status: string, result: AMapSearchResult) => void;

// Keep SDK objects in this tab only. Identical requests share one callback fan-out.
const pending = new Map<string, AMapSearchCallback[]>();
const placesCache = new Map<string, { until: number; status: string; result: AMapSearchResult }>();

export function shareSearch(key: string, run: (done: AMapSearchCallback) => void, receive: AMapSearchCallback) {
  const hit = placesCache.get(key);
  if (hit && hit.until > Date.now()) { record("savedSearch"); return receive(hit.status, hit.result); }
  placesCache.delete(key);
  const existing = pending.get(key);
  if (existing) { record("savedSearch"); existing.push(receive); return; }
  const listeners = [receive];
  pending.set(key, listeners);
  const timer = window.setTimeout(() => done("error", {}), 15000);
  const done: AMapSearchCallback = (status, result) => {
    if (pending.get(key) !== listeners) return;
    window.clearTimeout(timer);
    pending.delete(key);
    if (status === "complete" || status === "no_data") {
      if (placesCache.size >= 256) placesCache.delete(placesCache.keys().next().value!);
      placesCache.set(key, { until: Date.now() + 30 * 60_000, status, result });
    }
    listeners.forEach(callback => callback(status, result));
  };
  try { record("search"); run(done); } catch { done("error", {}); }
}
export type AMapRouteCallback = (status: string, result: AMapTransitResult | AMapWalkingResult | string) => void;

export interface AMapOverlay {
  [key: string]: unknown;
}

export interface AMapInfoWindow {
  setContent(content: HTMLElement | string): void;
  open(map: AMapMapInstance, position: AMapPoint): void;
  close(): void;
}

export interface AMapMapInstance {
  panTo?(position: AMapCoordinate, duration?: number): void;
  add(overlays: AMapOverlay | AMapOverlay[]): void;
  addControl(control: unknown): void;
  clearMap(): void;
  destroy(): void;
  on(event: "click", handler: (event: { lnglat: AMapPointLike }) => void): void;
  on(event: "complete" | "moveend" | "zoomend", handler: () => void): void;
  off?(event: "moveend" | "zoomend", handler: () => void): void;
  setFitView(
    overlays?: AMapOverlay[],
    immediately?: boolean,
    avoid?: [number, number, number, number],
    maxZoom?: number,
  ): void;
}

export interface AMapSdk {
  Riding: AMapSdk["Walking"];
  Map: new (container: HTMLElement, options: Record<string, unknown>) => AMapMapInstance;
  Scale: new () => unknown;
  ToolBar: new () => unknown;
  Marker: new (options: Record<string, unknown>) => AMapOverlay;
  Polyline: new (options: Record<string, unknown>) => AMapOverlay;
  Circle: new (options: Record<string, unknown>) => AMapOverlay;
  InfoWindow: new (options?: Record<string, unknown>) => AMapInfoWindow;
  LngLat: new (lng: number, lat: number) => AMapPointLike;
  PlaceSearch: new (options: Record<string, unknown>) => {
    search(keyword: string, callback: AMapSearchCallback): void;
    searchNearBy(keyword: string, center: AMapPointLike, radius: number, callback: AMapSearchCallback): void;
  };
  Transfer: new (options: Record<string, unknown>) => {
    search(origin: AMapPointLike, destination: AMapPointLike, callback: AMapRouteCallback): void;
  };
  Walking: new (options?: Record<string, unknown>) => {
    search(origin: AMapPointLike, destination: AMapPointLike, callback: AMapRouteCallback): void;
  };
}

interface AMapLoader {
  load(options: {
    key: string;
    version: "2.0";
    plugins: string[];
  }): Promise<AMapSdk>;
}

declare global {
  interface Window {
    AMapLoader?: AMapLoader;
    _AMapSecurityConfig?: { serviceHost: string };
  }
}

let loaderPromise: Promise<AMapLoader> | null = null;
let sdkPromise: Promise<AMapSdk> | null = null;

function loadLoaderScript(): Promise<AMapLoader> {
  if (window.AMapLoader) return Promise.resolve(window.AMapLoader);
  if (loaderPromise) return loaderPromise;

  loaderPromise = new Promise<AMapLoader>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://webapi.amap.com/loader.js";
    script.async = true;
    script.dataset.amapLoader = "true";
    script.onload = () => {
      if (window.AMapLoader) resolve(window.AMapLoader);
      else reject(new Error("高德 JS API Loader 未正确初始化"));
    };
    script.onerror = () => reject(new Error("无法加载高德 JS API Loader"));
    document.head.append(script);
  }).catch(error => {
    loaderPromise = null;
    throw error;
  });

  return loaderPromise!;
}

export async function loadAMap(config: AMapJsApiConfig): Promise<AMapSdk> {
  if (!config.enabled || !config.key || !config.servicePath) {
    throw new Error("高德地图配置不完整");
  }

  window._AMapSecurityConfig = {
    serviceHost: `${window.location.origin}${config.servicePath}`,
  };
  if (!sdkPromise) {
    sdkPromise = loadLoaderScript().then(loader => loader.load({
      key: config.key!,
      version: "2.0",
      plugins: [
        "AMap.Scale",
        "AMap.ToolBar",
        "AMap.PlaceSearch",
        "AMap.Transfer",
        "AMap.Walking",
        "AMap.Riding",
      ],
    })).catch(error => {
      sdkPromise = null;
      throw error;
    });
  }
  return sdkPromise;
}
