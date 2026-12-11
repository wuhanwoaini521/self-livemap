import type {
  ComparisonResponse,
  Evidence,
  Requirement,
} from "./types";

const HOME_IDS = ["home-a", "home-b"];
let initialComparisonRequest: Promise<ComparisonResponse> | null = null;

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

export function fetchInitialComparison(
  requirements: Requirement[],
): Promise<ComparisonResponse> {
  if (!initialComparisonRequest) {
    initialComparisonRequest = postJson<ComparisonResponse>(
      "/api/v1/compare",
      { homeIds: HOME_IDS, requirements },
    ).catch((error: unknown) => {
      initialComparisonRequest = null;
      throw error;
    });
  }
  return initialComparisonRequest;
}

export function reevaluateComparison(
  evidence: Evidence[],
  requirements: Requirement[],
  signal?: AbortSignal,
): Promise<ComparisonResponse> {
  return postJson(
    "/api/v1/evaluate",
    { homeIds: HOME_IDS, requirements, evidence },
    signal,
  );
}
