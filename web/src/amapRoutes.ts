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
import type { Evidence, LocationRef } from "./types";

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

function searchParks(sdk: AMapSdk, home: LocationRef): Promise<LocationRef[]> {
  return new Promise((resolve, reject) => {
    const searcher = new sdk.PlaceSearch({
      city: home.cityCode || undefined,
      citylimit: Boolean(home.cityCode),
      pageSize: 10,
      extensions: "all",
    });
    searcher.searchNearBy("公园", asPoint(sdk, home), 5000, (status, result) => {
      if (status !== "complete") {
        reject(new Error("公园地点搜索失败"));
        return;
      }
      const parks = (result.poiList?.pois ?? result.pois ?? [])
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
      resolve(parks.slice(0, 3).flatMap(({ poi, point, hasEntrance }) => poi.name ? [{
        id: poi.id || `${home.id}-near-park-${point[0]}-${point[1]}`,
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

function transitSteps(plan: AMapTransitPlan): string[] {
  const steps: string[] = [];
  for (const segment of plan.segments ?? []) {
    const walkInstructions = (segment.walking?.steps ?? [])
      .map(step => step.instruction)
      .filter((item): item is string => Boolean(item));
    const lines = (segment.transit?.lines ?? [])
      .map(line => line.name)
      .filter((item): item is string => Boolean(item));
    steps.push(...walkInstructions, ...lines);
  }
  return steps;
}

function evidenceBase(home: LocationRef, destination: LocationRef, category: "commute" | "park"): Partial<Evidence> {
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
    const result = await new Promise<AMapTransitResult>((resolve, reject) => {
      transfer.search(asPoint(sdk, home), asPoint(sdk, workplace), (status, response) => {
        if (status === "complete" && typeof response !== "string" && "plans" in response) resolve(response);
        else reject(new Error("公交路线不可用"));
      });
    });
    const plan = result.plans?.[0];
    const duration = Number(plan?.time);
    if (!plan || !Number.isFinite(duration)) throw new Error("公交路线没有返回时长");
    return {
      ...base,
      durationSec: Math.round(duration),
      distanceM: Number.isFinite(Number(plan.distance)) ? Math.round(Number(plan.distance)) : null,
      walkingM: Number.isFinite(Number(plan.walking_distance)) ? Math.round(Number(plan.walking_distance)) : null,
      transfers: Math.max(0, (plan.segments ?? []).filter(segment => (segment.transit?.lines?.length ?? 0) > 0).length - 1),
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

async function walkingEvidence(sdk: AMapSdk, home: LocationRef, park: LocationRef): Promise<Evidence | null> {
  const base = evidenceBase(home, park, "park");
  try {
    const walking = new sdk.Walking({ hideMarkers: true, autoFitView: false });
    const result = await new Promise<AMapWalkingResult>((resolve, reject) => {
      walking.search(asPoint(sdk, home), asPoint(sdk, park), (status, response) => {
        if (status === "complete" && typeof response !== "string" && "routes" in response) resolve(response);
        else reject(new Error("步行路线不可用"));
      });
    });
    const route = result.routes?.[0];
    const duration = Number(route?.time);
    if (!route || !Number.isFinite(duration)) return null;
    const path = (route.steps ?? []).flatMap(step => step.path ?? []);
    return {
      ...base,
      durationSec: Math.round(duration),
      distanceM: Number.isFinite(Number(route.distance)) ? Math.round(Number(route.distance)) : null,
      walkingM: Number.isFinite(Number(route.distance)) ? Math.round(Number(route.distance)) : null,
      transfers: null,
      routeSteps: (route.steps ?? []).map(step => step.instruction).filter((item): item is string => Boolean(item)),
      routeGeometry: routePath(path),
      errorCode: null,
    } as Evidence;
  } catch {
    return null;
  }
}

async function parkEvidence(sdk: AMapSdk, home: LocationRef): Promise<Evidence> {
  let parks: LocationRef[];
  try {
    parks = await searchParks(sdk, home);
  } catch {
    const unknownPark: LocationRef = {
      id: `${home.id}-park-unknown`.slice(0, 80),
      label: "公园搜索暂不可用",
      cityCode: home.cityCode,
      lng: null,
      lat: null,
      entranceSource: "amap",
      entranceConfirmed: false,
    };
    return {
      ...evidenceBase(home, unknownPark, "park"),
      durationSec: null,
      distanceM: null,
      walkingM: null,
      transfers: null,
      routeSteps: [],
      routeGeometry: null,
      errorCode: "park_search_failed",
    } as Evidence;
  }

  if (parks.length === 0) {
    const unknownPark: LocationRef = {
      id: `${home.id}-park-unknown`.slice(0, 80),
      label: "5 公里范围内没有可用公园",
      cityCode: home.cityCode,
      lng: null,
      lat: null,
      entranceSource: "amap",
      entranceConfirmed: false,
    };
    return {
      ...evidenceBase(home, unknownPark, "park"),
      durationSec: null,
      distanceM: null,
      walkingM: null,
      transfers: null,
      routeSteps: [],
      routeGeometry: null,
      errorCode: "park_not_found",
    } as Evidence;
  }

  const availableRoutes = (await Promise.all(parks.map(park => walkingEvidence(sdk, home, park))))
    .filter((item): item is Evidence => item !== null)
    .sort((left, right) => (left.durationSec ?? Number.POSITIVE_INFINITY) - (right.durationSec ?? Number.POSITIVE_INFINITY));
  if (availableRoutes.length > 0) return availableRoutes[0];
  return {
    ...evidenceBase(home, parks[0], "park"),
    durationSec: null,
    distanceM: null,
    walkingM: null,
    transfers: null,
    routeSteps: [],
    routeGeometry: null,
    errorCode: "route_unavailable",
  } as Evidence;
}

export async function calculateAMapEvidence(
  homes: LocationRef[],
  workplace: LocationRef,
): Promise<Evidence[]> {
  const config = await fetchAMapJsApiConfig();
  if (!config.enabled) throw new Error("高德地图未配置，请先配置 JS API Key 和安全密钥。 ");
  const sdk = await loadAMap(config);
  return (await Promise.all(homes.map(async home => Promise.all([
    commuteEvidence(sdk, home, workplace),
    parkEvidence(sdk, home),
  ])))).flat();
}
