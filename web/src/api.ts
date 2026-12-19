import type {
  ComparisonResponse,
  Evidence,
  Requirement,
} from "./types";

export interface AMapJsApiConfig {
  enabled: boolean;
  key: string | null;
  servicePath: string | null;
}

export async function fetchAMapJsApiConfig(signal?: AbortSignal): Promise<AMapJsApiConfig> {
  const response = await fetch("/api/v1/map-config", { signal: signal ?? AbortSignal.timeout(10000), cache: "no-store" });
  if (!response.ok) {
    throw new Error(`读取地图配置失败（${response.status}）`);
  }
  return (await response.json()) as AMapJsApiConfig;
}

async function postJson<T>(
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });

  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const message = typeof body?.detail === "string" ? body.detail
      : typeof body?.message === "string" ? body.message : `请求失败（${response.status}）`;
    throw new Error(message || `请求失败（${response.status}）`);
  }

  return (await response.json()) as T;
}

export async function reevaluateComparison(
  homeIds: string[],
  evidence: Evidence[],
  requirements: Requirement[],
  signal?: AbortSignal,
): Promise<ComparisonResponse> {
  // Keep the API's seconds-only contract. Distance filters use the returned walking evidence.
  const timeRules = requirements.filter(rule => rule.metric === "durationSec");
  // The API requires a commute entry. Exclude its time from filtering when the user chose meters.
  const walkingLimit = requirements.find(rule => rule.category === "commute" && rule.metric === "distanceM");
  if (walkingLimit) {
    timeRules.unshift({ ...walkingLimit, metric: "durationSec", required: false, maxValue: 0 });
  }
  const result = await postJson<ComparisonResponse>(
    "/api/v1/evaluate", { homeIds, requirements: timeRules, evidence }, signal,
  );
  const distances = requirements.filter(rule => rule.metric === "distanceM");
  if (!distances.length) return result;
  if (walkingLimit) result.verdicts = result.verdicts.filter(v => v.requirementId !== walkingLimit.id);
  const required = requirements.some(rule => rule.required);
  for (const home of result.homes) {
    for (const rule of distances) {
      const route = result.evidence.find(item => item.homeId === home.homeId && item.category === rule.category);
      const known = route && !route.errorCode && route.mode === "walking" &&
        route.origin.entranceConfirmed && route.destination.entranceConfirmed;
      const meters = known ? route.distanceM : null;
      const status = !rule.required ? "not_required" : meters == null ? "unknown"
        : meters <= rule.maxValue ? "pass" : "fail";
      result.verdicts.push({ homeId: home.homeId, requirementId: rule.id, status,
        evidenceIds: route ? [route.id] : [], reasonCode: "walking_distance_" + status });
    }
    const statuses = result.verdicts.filter(item => item.homeId === home.homeId).map(item => item.status);
    home.status = statuses.includes("fail") ? "not_met" : statuses.includes("unknown") ? "needs_review"
      : required ? "meets_requirements" : "comparison_only";
  }
  const met = result.homes.filter(home => home.status === "meets_requirements").length;
  const two = result.homes.length === 2;
  result.overallStatus = !required ? "comparison_only"
    : result.homes.some(home => home.status === "needs_review") ? "needs_review"
    : met === 0 ? (two ? "both_not_met" : "none_meet")
    : met === result.homes.length ? (two ? "both_meet" : "all_meet") : "some_meet";
  return result;
}

export interface NearbyMCPPlace {
  id: string;
  name: string;
  address: string;
  type: string;
  photo: string[];
  rating?: string;
  openingHours?: string;
  cost?: string;
  businessArea?: string;
  location: { lng: number; lat: number };
  distance: number;
  source?: string;
}

export interface ViewingPlan {
  stops: { name: string; poiId: string }[];
  legs: { from: string; to: string; duration: number | null; distance: number | null; geometry: [number, number][] | null }[];
  totalDuration: number;
  totalDistance: number | null;
}

export async function searchAMapAround(
  keywords: string, location: { lng: number; lat: number }, radius = 1000,
): Promise<{ results: NearbyMCPPlace[] }> {
  return postJson("/api/v1/amap/around", { keywords, ...location, radius }, AbortSignal.timeout(45000));
}

export async function fetchAMapDetail(poiId: string): Promise<Partial<NearbyMCPPlace>> {
  return postJson("/api/v1/amap/detail", { poiId }, AbortSignal.timeout(20000));
}

export async function createAMapPersonalMap(
  points: { poiId: string; name: string; lng: number; lat: number }[],
): Promise<{ url: string }> {
  return postJson("/api/v1/amap/personal-map", { points }, AbortSignal.timeout(20000));
}

export async function createAMapNavigation(
  location: { lng: number; lat: number },
): Promise<{ url: string }> {
  return postJson("/api/v1/amap/navigate", location, AbortSignal.timeout(20000));
}

export async function planAMapViewing(
  origin: { lng: number; lat: number },
  destinations: { poiId: string; name: string; lng: number; lat: number }[],
): Promise<ViewingPlan> {
  return postJson("/api/v1/amap/viewing-plan", { origin, destinations }, AbortSignal.timeout(90000));
}
