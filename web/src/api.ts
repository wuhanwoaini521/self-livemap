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
  const response = await fetch("/api/v1/map-config", { signal });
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
    const message = await response.text();
    throw new Error(message || `请求失败（${response.status}）`);
  }

  return (await response.json()) as T;
}

export function reevaluateComparison(
  homeIds: string[],
  evidence: Evidence[],
  requirements: Requirement[],
  signal?: AbortSignal,
): Promise<ComparisonResponse> {
  return postJson(
    "/api/v1/evaluate",
    { homeIds, requirements, evidence },
    signal,
  );
}
