import { memoJob, record } from "./usage";
import { fetchAMapJsApiConfig } from "./api";
import {
  loadAMap,
  shareSearch,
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

// Limit request starts separately from in-flight work, including across rapid home switches.
function pace(interval: number) {
  let last = -Infinity;
  let queue = Promise.resolve();
  return () => {
    queue = queue.then(async () => {
      const delay = interval - (performance.now() - last);
      if (delay > 0) await new Promise(resolve => window.setTimeout(resolve, delay));
      last = performance.now();
    });
    return queue;
  };
}
const waitForPlace = pace(420);
const waitForWalk = pace(550);

function searchNearby(sdk: AMapSdk, home: LocationRef, category: Facility): Promise<LocationRef[]> {
  return new Promise((resolve, reject) => {
    const searcher = new sdk.PlaceSearch({
      city: home.cityCode || undefined,
      citylimit: Boolean(home.cityCode),
      pageSize: 10,
      extensions: "all",
    });
    shareSearch(JSON.stringify(["filter", home.cityCode, home.lng, home.lat, category, 5000]),
      done => searcher.searchNearBy(places[category], asPoint(sdk, home), 5000, done), (status, result) => {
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

const transitJob = memoJob<Evidence>(r => !r.errorCode, 5 * 60_000, "savedRoute");
const walkJob = memoJob<Awaited<ReturnType<typeof fetchWalk>>>(r => r !== null, 30 * 60_000, "savedRoute");

async function commuteEvidence(sdk: AMapSdk, home: LocationRef, workplace: LocationRef) {
  const key = JSON.stringify([home.cityCode || workplace.cityCode, home.lng, home.lat, workplace.lng, workplace.lat]);
  const result = await transitJob(key, () => fetchTransit(sdk, home, workplace));
  return { ...result, ...evidenceBase(home, workplace, "commute"), checkedAt: result.checkedAt };
}

async function fetchTransit(sdk: AMapSdk, home: LocationRef, workplace: LocationRef): Promise<Evidence> {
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
      record("route");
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
  const path = await walkBetween(sdk, home, target);
  return path ? { ...base, ...path } as Evidence : null;
}

export type Walk = Pick<Evidence, "durationSec" | "distanceM" | "routeSteps" | "routeGeometry">;

function walkBetween(sdk: AMapSdk, home: LocationRef, target: LocationRef, riding = false) {
  const key = JSON.stringify([home.lng, home.lat, target.lng, target.lat, riding]);
  return walkJob(key, () => fetchWalk(sdk, home, target, riding));
}

async function fetchWalk(sdk: AMapSdk, home: LocationRef, target: LocationRef, riding = false) {
  try {
    await waitForWalk();
    const Router = riding ? sdk.Riding : sdk.Walking;
    const walking = new Router({ hideMarkers: true, autoFitView: false });
    const result = await withDeadline(new Promise<AMapWalkingResult>((resolve, reject) => {
      record("route");
      walking.search(asPoint(sdk, home), asPoint(sdk, target), (status, response) => {
        if (status === "complete" && typeof response !== "string" && "routes" in response) resolve(response);
        else reject(new Error("步行路线不可用"));
      });
    }));
    const route = result.routes?.[0];
    const duration = nonnegative(route?.time);
    if (!route || duration === null) return null;
    const steps = (riding ? route.rides : route.steps) ?? [];
    const path = steps.flatMap(step => step.path ?? []);
    return {
      checkedAt: new Date().toISOString(),
      durationSec: Math.round(duration),
      distanceM: nonnegative(route.distance),
      walkingM: riding ? null : nonnegative(route.distance),
      transfers: null,
      routeSteps: steps.map(step => step.instruction).filter((item): item is string => Boolean(item)),
      routeGeometry: routePath(path),
      errorCode: null,
    };
  } catch {
    return null;
  }
}

async function nearbyEvidence(sdk: AMapSdk, home: LocationRef, category: Facility): Promise<Evidence> {
  let candidates: LocationRef[] = [];
  let code = "search_failed";
  try {
    await waitForPlace();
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
  progress: (message: string) => void, mode: Evidence["mode"] = "walking",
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
      else if (mode === "transit") results.push(await commuteEvidence(sdk, home, workplace));
      else results.push({
        ...evidenceBase(home, workplace, "commute"), mode, durationSec: null,
        distanceM: null, walkingM: null, transfers: null, routeSteps: [], routeGeometry: null,
        errorCode: "route_unavailable", ...await walkBetween(sdk, home, workplace, mode === "riding"),
      } as Evidence);
      done++;
    }
  };
  await Promise.all([worker(), worker()]);
  return results;
}

export async function planLocalWalk(home: LocationRef, target: LocationRef): Promise<Walk | null> {
  return walkBetween(await loadAMap(await fetchAMapJsApiConfig()), home, target);
}

export const serviceTypes = [
  { name: "超市", group: "吃饭买菜", code: "060400" },
  { name: "菜市场", group: "吃饭买菜", code: "060700" },
  { name: "餐饮", group: "吃饭买菜", code: "050100|050200|050300|050400|050500" },
  { name: "地铁站", group: "公共交通", code: "150500" },
  { name: "公交站", group: "公共交通", code: "150700" },
  { name: "药房", group: "就医购药", code: "090600" },
  { name: "医院", group: "就医购药", code: "090100|090200|090300" },
  { name: "公园", group: "运动休闲", code: "110101" },
  { name: "健身房", group: "运动休闲", code: "080111" },
] as const;

export type ServiceType = typeof serviceTypes[number];
export interface ServicePlace {
  supermarket?: boolean;
  location: LocationRef;
  distance: number | null;
  address: string;
}
export interface ServiceResult {
  type: ServiceType;
  results: ServicePlace[];
  failed: boolean;
}

async function searchService(sdk: AMapSdk, home: LocationRef, type: ServiceType): Promise<ServicePlace[]> {
  const pois = await withDeadline(new Promise<AMapPoi[]>((resolve, reject) => {
    const search = new sdk.PlaceSearch({ city: home.cityCode || undefined, pageSize: 15,
      type: type.code, extensions: "all" });
    shareSearch(JSON.stringify(["service", home.cityCode, home.lng, home.lat, type.code, 1000]),
      done => search.searchNearBy(type.name === "餐饮" ? "餐厅" : type.name, asPoint(sdk, home), 1000, done), (status, result) => {
      if (status === "no_data") resolve([]);
      else if (status === "complete") resolve(result.poiList?.pois ?? result.pois ?? []);
      else reject(new Error("周边搜索失败"));
    });
  }));
  const unique = new Map<string, ServicePlace>();
  for (const poi of pois) {
    const entrance = coordinate(poi.entr_location);
    const point = entrance ?? coordinate(poi.location);
    const distance = nonnegative(poi.distance);
    if (!point || !poi.name || poi.id === home.id || (distance !== null && distance > 1000)) continue;
    if (type.name === "餐饮" && /咖啡厅|茶艺馆|冷饮店|甜品店|糕饼店|酒吧|饮品店/.test(poi.type ?? "")) continue;
    if (type.name === "超市" && /个护|个人用品|美妆|化妆品|美容美发|屈臣氏|万宁药房|母婴|烟酒专卖/.test(
      [poi.name, poi.type].join(" "),
    )) continue;
    const id = poi.id || [poi.name, ...point].join("-");
    // Opposite platforms often have separate POI IDs. Keep the closest one for each stop.
    const key = type.name === "公交站" ? poi.name : id;
    const existing = unique.get(key);
    if (existing && (existing.distance ?? Infinity) <= (distance ?? Infinity)) continue;
    unique.set(key, {
      supermarket: type.group === "吃饭买菜" && (type.name === "超市" ||
        /(?:^|;)超级市场(?:;|$)/.test(poi.type ?? "") || /超市(?:[（(][^()（）]+[）)])?$/.test(poi.name)),
      location: { id, label: poi.name, cityCode: poi.citycode || home.cityCode,
        lng: point[0], lat: point[1], entranceSource: "amap", entranceConfirmed: !!entrance },
      distance, address: Array.isArray(poi.address) ? poi.address.join(" ") : poi.address ?? "",
    });
  }
  return [...unique.values()].sort((a, b) => (a.distance ?? Infinity) - (b.distance ?? Infinity)).slice(0, 3);
}

export class NeighborhoodSession {
  loadingDetails = false;
  readonly results = new Map<ServiceType, ServiceResult>();
  // Keep raw query completion separate from the shared, deduplicated display categories.
  get services() {
    const normalized = new Map(this.results);
    const supermarket = serviceTypes[0];
    const shops = new Map<string, ServicePlace>();
    for (const [type, result] of this.results) {
      if (type.group !== supermarket.group) continue;
      for (const place of result.results) {
        if (type !== supermarket && !place.supermarket) continue;
        const prior = shops.get(place.location.id);
        if (!prior || (place.distance ?? Infinity) < (prior.distance ?? Infinity)) shops.set(place.location.id, place);
      }
    }
    if (!shops.size) return normalized;
    const nearest = [...shops.values()].sort((a, b) => (a.distance ?? Infinity) - (b.distance ?? Infinity));
    normalized.set(supermarket, { type: supermarket, results: nearest.slice(0, 3), failed: false });
    for (const [type, result] of this.results) {
      if (type === supermarket || type.group !== supermarket.group) continue;
      normalized.set(type, { ...result, results: result.results.filter(place => !shops.has(place.location.id)) });
    }
    return normalized;
  }

  readonly pending = new Map<ServiceType, Promise<ServiceResult>>();
  readonly walks = new Map<string, Walk>();
  readonly walking = new Map<string, Promise<Walk | null>>();
}

export async function nearbyServices(home: LocationRef, session: NeighborhoodSession, signal: AbortSignal,
  receive: (result: ServiceResult) => void, types: readonly ServiceType[] = serviceTypes) {
  // Finish already-issued requests in their original home's session, even after a tab switch.
  const queue = types.filter(type => !session.results.has(type) && !session.pending.has(type));
  for (const task of session.pending.values()) void task.then(receive);
  if (!queue.length) return;
  let sdk: AMapSdk;
  try {
    sdk = await loadAMap(await fetchAMapJsApiConfig(signal));
  } catch {
    if (!signal.aborted) for (const type of queue) {
      const result = { type, results: [], failed: true };
      session.results.set(type, result);
      receive(result);
    }
    return;
  }
  async function worker() {
    while (!signal.aborted) {
      const type = queue.shift();
      if (!type) return;
      await waitForPlace();
      if (signal.aborted) return;
      // A detail view and a list card can queue the same search before the rate limiter releases it.
      const existing = session.results.get(type) ?? session.pending.get(type);
      if (existing) {
        receive(await existing);
        continue;
      }
      const task = searchService(sdk, home, type)
        .then(results => ({ type, results, failed: false }))
        .catch(() => ({ type, results: [], failed: true }));
      session.pending.set(type, task);
      const result = await task;
      session.results.set(type, result);
      session.pending.delete(type);
      receive(result);
    }
  }
  await Promise.all([worker(), worker()]);
}
