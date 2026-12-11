import type { Category, ComparisonResponse, Evidence, LocationRef, Requirement } from "./types";

export type HomeFilter = "all" | "home-a" | "home-b";
export interface MapSelection {
  category: Category;
  home: HomeFilter;
  routesVisible: boolean;
  rangeVisible: boolean;
  radiusM: number;
  selectedRouteId: string | null;
}

export interface MapRoute {
  id: string;
  homeId: string;
  label: string;
  color: string;
  lineStyle: "solid" | "dashed";
  selected: boolean;
  origin: LocationRef;
  destination: LocationRef;
  path: [number, number][] | null;
  evidence: Evidence;
}

// Map renderers consume this scene; absent coordinates/geometry remain null.
// A route must use provider geometry, never a straight line between endpoints.
export function buildMapScene(comparison: ComparisonResponse | null, selection: MapSelection, requirements: Requirement[]) {
  const evidence = (comparison?.evidence ?? []).filter(item =>
    item.category === selection.category && (selection.home === "all" || item.homeId === selection.home));
  const markers = new Map<string, { location: LocationRef; kind: "home" | "destination" }>();
  const routes: MapRoute[] = evidence.map(item => {
    markers.set(item.origin.id, { location: item.origin, kind: "home" });
    markers.set(item.destination.id, { location: item.destination, kind: "destination" });
    const isA = item.homeId === "home-a";
    return {
      id: item.id, homeId: item.homeId, label: `房源 ${isA ? "A" : "B"}`,
      color: isA ? "#347b6b" : "#735ab3", lineStyle: isA ? "solid" : "dashed",
      selected: item.id === selection.selectedRouteId,
      origin: item.origin, destination: item.destination, path: null, evidence: item,
    };
  });
  return {
    markers: [...markers.values()],
    routes: selection.routesVisible ? routes : [],
    routeOptions: routes,
    ranges: selection.rangeVisible ? [...markers.values()].filter(item => item.kind === "home").map(item => ({
      center: item.location, radiusM: selection.radiusM, kind: "distance-circle" as const,
    })) : [],
    requirement: requirements.find(item => item.category === selection.category)!,
    selectedRoute: routes.find(item => item.selected) ?? null,
  };
}
