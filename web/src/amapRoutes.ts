import { fetchAMapJsApiConfig } from "./api";
import {
  loadAMap,
  type AMapPoint,
  type AMapPoi,
  type AMapSdk,
  type AMapTransitPlan,
  type AMapTransitResult,
  type AMapWalkingResult,
} from "./amap";
import { places, type Category, type Facility, type Evidence, type LocationRef } from "./types";

function coordinate(point: AMapPoint | string | undefined): [number, number] | null {
  if (typeof point === "string") {
    const [rawLng, rawLat] = point.split(",");
    const lng = Number(rawLng);
    const lat = Number(rawLat);
    return Number.isFinite(lng) && Number.isFinite(lat) ? [lng, lat] : null;
  }
  if (Array.isArray(point) && point.length >= 2) {
    const lng = Number(point[0]);
    const lat = Number(point[1]);
    return Number.isFinite(lng) && Number.isFinite(lat) ? [lng, lat] : null;
  }
  if (!point || typeof point !== "object") return null;
  const value = point as { lng?: number; lat?: number; getLng?: () => number; getLat?: () => number };
  const lng = typeof value.getLng === "function" ? value.getLng() : Number(value.lng);
  const lat = typeof value.getLat === "function" ? value.getLat() : Number(value.lat);
  return Number.isFinite(lng) && Number.isFinite(lat) ? [lng, lat] : null;
}

function routePath(points: AMapPoint[] | undefined): [number, number][] | null {
  const result = (points ?? []).map(coordinate).filter((item): item is [number, number] => item !== null);
  return result.length >= 2 ? result : null;
}

function asPoint(sdk: AMapSdk, location: LocationRef) {
  if (location.lng === null || location.lat === null) throw new Error("地点坐标缺失");
  return new sdk.LngLat(location.lng, location.lat);
}

function withDeadline<T>(request: Promise<T>): Promise<T> {
  let timeout: number;
  const deadline = new Promise<never>((_, reject) => {
    timeout = window.setTimeout(() => reject(new Error("高德查询超时")), 15000);
  });
  return Promise.race([request, deadline]).finally(() => window.clearTimeout(timeout));
}

function searchNearby(sdk: AMapSdk, home: LocationRef, category: Facility): Promise<LocationRef[]> {
  return new Promise((resolve, reject) => {
    const searcher = new sdk.PlaceSearch({
      city: home.cityCode || undefined,
      citylimit: Boolean(home.cityCode),
      pageSize: 10,
      extensions: "all",
    });
    searcher.searchNearBy(places[category], asPoint(sdk, home), 5000, (status, result) => {
      if (status === "no_data") return resolve([]);
      if (status !== "complete") {
        reject(new Error("周边地点搜索失败"));
        return;
      }
      const candidates = (result.poiList?.pois ?? result.pois ?? [])
        .map((poi: AMapPoi) => {
          const entrance = coordinate(poi.entr_location);
          return { poi, point: entrance ?? coordinate(poi.location), hasEntrance: entrance !== null };
        })
        .filter((item): item is { poi: AMapPoi; point: [number, number]; hasEntrance: boolean } => item.point !== null)
        .sort((left, right) => {
          const distance = (point: [number, number]) =>
            Math.hypot((point[0] - home.lng!) * Math.cos((home.lat! * Math.PI) / 180), point[1] - home.lat!);
          return distance(left.point) - distance(right.point);
        });
      resolve(candidates.slice(0, 3).flatMap(({ poi, point, hasEntrance }) => poi.name ? [{
        id: poi.id || `${home.id}-near-${category}-${point[0]}-${point[1]}`,
        label: poi.name,
        cityCode: poi.citycode || home.cityCode,
        lng: point[0],
        lat: point[1],
        entranceSource: "amap" as const,
        entranceConfirmed: hasEntrance,
      }] : []));
    });
  });
}

function nonnegative(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  const number = Number(value);
  return String(value).trim() && Number.isFinite(number) && number >= 0 ? Math.round(number) : null;
}

function transitSteps(plan: AMapTransitPlan): string[] {
  const steps: string[] = [];
  for (const segment of plan.segments ?? []) {
    const walkInstructions = (segment.walking?.steps ?? [])
      .map(step => step.instruction)
      .filter((item): item is string => Boolean(item));
    const lines = (segment.transit?.lines ?? [])
      .map(line => [line.name, line.geton?.name && line.geton.name + "上车",
        line.via_num != null && `途经 ${line.via_num} 站`, line.getoff?.name && line.getoff.name + "下车"].filter(Boolean).join(" · "))
      .filter((item): item is string => Boolean(item));
    if (segment.instruction) steps.push(segment.instruction);
    else steps.push(...walkInstructions, ...lines);
  }
  return steps;
}

function evidenceBase(home: LocationRef, destination: LocationRef, category: Category): Partial<Evidence> {
  return {
    id: `${home.id}-${category}`.slice(0, 100),
    homeId: home.id,
    category,
    origin: home,
    destination,
    mode: category === "commute" ? "transit" : "walking",
    source: "amap",
    checkedAt: new Date().toISOString(),
  };
}

async function commuteEvidence(sdk: AMapSdk, home: LocationRef, workplace: LocationRef): Promise<Evidence> {
  const base = evidenceBase(home, workplace, "commute");
  try {
    const transfer = new sdk.Transfer({
      city: home.cityCode || workplace.cityCode || undefined,
      policy: 0,
      extensions: "all",
      hideMarkers: true,
      autoFitView: false,
    });
    const result = await withDeadline(new Promise<AMapTransitResult>((resolve, reject) => {
      transfer.search(asPoint(sdk, home), asPoint(sdk, workplace), (status, response) => {
        if (status === "complete" && typeof response !== "string" && "plans" in response) resolve(response);
        else reject(new Error("公交路线不可用"));
      });
    }));
    const plan = result.plans?.[0];
    const duration = nonnegative(plan?.time);
    if (!plan || duration === null) throw new Error("公交路线没有返回时长");
    return {
      ...base,
      durationSec: Math.round(duration),
      distanceM: nonnegative(plan.distance),
      walkingM: nonnegative(plan.walking_distance),
      transfers: plan.segments?.length ? Math.max(0, plan.segments.filter(segment => (segment.transit?.lines?.length ?? 0) > 0).length - 1) : null,
      routeSteps: transitSteps(plan),
      routeGeometry: routePath(plan.path),
      errorCode: null,
    } as Evidence;
  } catch {
    return {
      ...base,
      durationSec: null,
      distanceM: null,
      walkingM: null,
      transfers: null,
      routeSteps: [],
      routeGeometry: null,
      errorCode: "route_unavailable",
    } as Evidence;
  }
}

async function walkingEvidence(sdk: AMapSdk, home: LocationRef, target: LocationRef, category: Category): Promise<Evidence | null> {
  const base = { ...evidenceBase(home, target, category), mode: "walking" };
  try {
    const walking = new sdk.Walking({ hideMarkers: true, autoFitView: false });
    const result = await withDeadline(new Promise<AMapWalkingResult>((resolve, reject) => {
      walking.search(asPoint(sdk, home), asPoint(sdk, target), (status, response) => {
        if (status === "complete" && typeof response !== "string" && "routes" in response) resolve(response);
        else reject(new Error("步行路线不可用"));
      });
    }));
    const route = result.routes?.[0];
    const duration = nonnegative(route?.time);
    if (!route || duration === null) return null;
    const path = (route.steps ?? []).flatMap(step => step.path ?? []);
    return {
      ...base,
      durationSec: Math.round(duration),
      distanceM: nonnegative(route.distance),
      walkingM: nonnegative(route.distance),
      transfers: null,
      routeSteps: (route.steps ?? []).map(step => step.instruction).filter((item): item is string => Boolean(item)),
      routeGeometry: routePath(path),
      errorCode: null,
    } as Evidence;
  } catch {
    return null;
  }
}

async function nearbyEvidence(sdk: AMapSdk, home: LocationRef, category: Facility): Promise<Evidence> {
  let candidates: LocationRef[] = [];
  let code = "search_failed";
  try {
    candidates = await withDeadline(searchNearby(sdk, home, category));
    code = candidates.length ? "route_unavailable" : "not_found";
    const routes = await Promise.all(candidates.map(point => walkingEvidence(sdk, home, point, category)));
    const fastest = routes.filter((route): route is Evidence => route !== null)
      .sort((a, b) => a.durationSec! - b.durationSec!)[0];
    if (fastest) return fastest;
  } catch {
    code = "search_failed";
  }
  const destination: LocationRef = candidates[0] ?? {
    id: `${category}-unknown`, label: places[category] + (code === "not_found" ? "未找到" : "查询失败"),
    cityCode: home.cityCode, lng: null, lat: null, entranceSource: "amap", entranceConfirmed: false,
  };
  return {
    ...evidenceBase(home, destination, category), durationSec: null, distanceM: null,
    walkingM: null, transfers: null, routeSteps: [], routeGeometry: null, errorCode: code,
  } as Evidence;
}

export async function calculateAMapEvidence(
  homes: LocationRef[], workplace: LocationRef, categories: Category[], previous: Evidence[],
  progress: (message: string) => void, walkToWork = false,
): Promise<Evidence[]> {
  const config = await fetchAMapJsApiConfig();
  if (!config.enabled) throw new Error("高德地图未配置，请先配置 JS API Key 和安全密钥。");
  const sdk = await loadAMap(config);
  const results = [...previous];
  const jobs = homes.flatMap(home => categories
    .filter(category => !previous.some(item => item.homeId === home.id && item.category === category))
    .map(category => ({ home, category })));
  const total = jobs.length;
  let done = 0;
  const worker = async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      const { home, category } = job;
      const label = category === "commute" ? "通勤" : places[category];
      progress(`已完成 ${done} / ${total} 项 · ${home.label} · ${label}`);
      if (category !== "commute") results.push(await nearbyEvidence(sdk, home, category));
      else if (!walkToWork) results.push(await commuteEvidence(sdk, home, workplace));
      else results.push(await walkingEvidence(sdk, home, workplace, "commute") ?? {
        ...evidenceBase(home, workplace, "commute"), mode: "walking", durationSec: null,
        distanceM: null, walkingM: null, transfers: null, routeSteps: [], routeGeometry: null,
        errorCode: "route_unavailable",
      } as Evidence);
      done++;
    }
  };
  await Promise.all([worker(), worker()]);
  return results;
}

export async function nearbyServices(home: LocationRef) {
  const sdk = await loadAMap(await fetchAMapJsApiConfig());
  return Promise.all(["超市", "菜市场", "地铁站", "药房", "餐饮"].map(async name => {
    try {
      const items = await withDeadline(new Promise<AMapPoi[]>((resolve, reject) => {
        const search = new sdk.PlaceSearch({ city: home.cityCode, pageSize: 5 });
        search.searchNearBy(name, asPoint(sdk, home), 1000, (status, result) => {
          if (status === "no_data") resolve([]);
          else if (status === "complete") resolve(result.poiList?.pois ?? result.pois ?? []);
          else reject(new Error());
        });
      }));
      const results = items.filter(item => item.name).map(item => ({
        name: item.name!, distance: nonnegative(item.distance),
      })).sort((a, b) => (a.distance ?? Infinity) - (b.distance ?? Infinity)).slice(0, 2);
      return { name, results, failed: false };
    } catch {
      return { name, results: [], failed: true };
    }
  }));
}
