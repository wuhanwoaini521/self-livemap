export const places = { park: "公园", supermarket: "超市", market: "菜市场", subway: "地铁站" };
export type Facility = keyof typeof places;
export type Category = "commute" | Facility;
export type VerdictStatus = "pass" | "fail" | "unknown" | "not_required";
export type HomeStatus =
  | "meets_requirements"
  | "not_met"
  | "needs_review"
  | "comparison_only";
export type OverallStatus =
  | "only_a_meets"
  | "only_b_meets"
  | "both_meet"
  | "both_not_met"
  | "some_meet"
  | "all_meet"
  | "none_meet"
  | "needs_review"
  | "comparison_only";

export interface LocationRef {
  id: string;
  label: string;
  cityCode: string | null;
  lng: number | null;
  lat: number | null;
  entranceSource: "synthetic" | "user" | "amap";
  entranceConfirmed: boolean;
}

export const travelLabels = { walking: "步行", riding: "骑行", transit: "公交" } as const;
export type TravelMode = keyof typeof travelLabels;

export interface Evidence {
  id: string;
  homeId: string;
  category: Category;
  origin: LocationRef;
  destination: LocationRef;
  mode: TravelMode;
  durationSec: number | null;
  distanceM: number | null;
  walkingM: number | null;
  transfers: number | null;
  routeSteps: string[];
  routeGeometry: [number, number][] | null;
  checkedAt: string | null;
  source: "demo" | "amap";
  errorCode: string | null;
}

export interface Requirement {
  id: string;
  category: Category;
  metric: "durationSec" | "distanceM";
  maxValue: number;
  required: boolean;
}

export interface Verdict {
  homeId: string;
  requirementId: string;
  status: VerdictStatus;
  reasonCode: string;
  evidenceIds: string[];
}

export interface HomeResult {
  homeId: string;
  label: string;
  status: HomeStatus;
}

export interface ComparisonResponse {
  evidence: Evidence[];
  verdicts: Verdict[];
  homes: HomeResult[];
  overallStatus: OverallStatus;
}
