import type { AMapJsApiConfig } from "./api";

export type AMapCoordinate = [number, number];

export interface AMapPointLike {
  lng?: number;
  lat?: number;
  getLng?: () => number;
  getLat?: () => number;
}

export type AMapPoint = AMapCoordinate | AMapPointLike;

export interface AMapDistrict {
  adcode?: string;
  citycode?: string;
  name?: string;
  level?: string;
  districtList?: AMapDistrict[];
}

export interface AMapPoi {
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
  districtList?: AMapDistrict[];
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
  time?: number;
  distance?: number;
  steps?: Array<{ instruction?: string; path?: AMapPoint[] }>;
}

export interface AMapWalkingResult {
  routes?: AMapWalkingRoute[];
}

export type AMapSearchCallback = (status: string, result: AMapSearchResult) => void;
export type AMapRouteCallback = (status: string, result: AMapTransitResult | AMapWalkingResult | string) => void;

export interface AMapOverlay {
  [key: string]: unknown;
}

export interface AMapMapInstance {
  add(overlays: AMapOverlay | AMapOverlay[]): void;
  addControl(control: unknown): void;
  clearMap(): void;
  destroy(): void;
  on(event: "complete", handler: () => void): void;
  setFitView(
    overlays?: AMapOverlay[],
    immediately?: boolean,
    avoid?: [number, number, number, number],
    maxZoom?: number,
  ): void;
}

export interface AMapSdk {
  Map: new (container: HTMLElement, options: Record<string, unknown>) => AMapMapInstance;
  Scale: new () => unknown;
  ToolBar: new () => unknown;
  Marker: new (options: Record<string, unknown>) => AMapOverlay;
  Polyline: new (options: Record<string, unknown>) => AMapOverlay;
  Circle: new (options: Record<string, unknown>) => AMapOverlay;
  LngLat: new (lng: number, lat: number) => AMapPointLike;
  DistrictSearch: new (options: Record<string, unknown>) => {
    search(keyword: string, callback: AMapSearchCallback): void;
  };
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
        "AMap.DistrictSearch",
        "AMap.PlaceSearch",
        "AMap.Transfer",
        "AMap.Walking",
      ],
    })).catch(error => {
      sdkPromise = null;
      throw error;
    });
  }
  return sdkPromise;
}
