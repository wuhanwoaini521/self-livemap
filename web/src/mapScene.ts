import type { Category, ComparisonResponse, Evidence, LocationRef, Requirement } from "./types";

export type HomeFilter = "all" | string;

export const CANDIDATE_COLORS = ["#285B68", "#C16C49", "#657D82", "#89775D", "#6B789A"];

export function candidateLabel(index: number): string {
  return String.fromCharCode(65 + index);
}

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
  evidence: Pick<Evidence, "source">;
}

export interface MapSceneMarker {
  location: LocationRef;
  kind: "home" | "destination";
  homeId: string | null;
  candidateIndex: number | null;
  active?: boolean;
  score?: number | null;
  partner?: number | null;
  tag?: string;
  details?: string[];
  seconds?: number | null;
}

export interface MapScene {
  markers: MapSceneMarker[];
  routes: MapRoute[];
  routeOptions: MapRoute[];
  links: { origin: LocationRef; destination: LocationRef; label: string }[];
  ranges: { center: LocationRef; radiusM: number; kind: "distance-circle" }[];
  requirement: Requirement;
  selectedRoute: MapRoute | null;
}

// Map renderers consume this scene; absent coordinates/geometry remain null.
// A route must use provider geometry, never a straight line between endpoints.
export function buildMapScene(
  comparison: ComparisonResponse | null,
  selection: MapSelection,
  requirements: Requirement[],
  selectedHomes: LocationRef[] = [],
  workplace: LocationRef | null = null,
  secondaryDestinationId: string | null = null,
): MapScene {
  const evidence = (comparison?.evidence ?? []).filter(item => item.category === selection.category);
  const markers = new Map<string, MapSceneMarker>();
  if (!comparison) {
    selectedHomes.forEach((location, index) => {
      markers.set(location.id, { location, kind: "home", homeId: location.id, candidateIndex: index });
    });
    if (workplace) markers.set(workplace.id, { location: workplace, kind: "destination", homeId: null, candidateIndex: null });
  }
  if (comparison) {
    comparison.homes.forEach((home, candidateIndex) => {
      const item = comparison.evidence.find(entry => entry.homeId === home.homeId && entry.category === selection.category);
      if (item) markers.set(item.origin.id, {
        location: item.origin, kind: "home", homeId: item.homeId, candidateIndex,
        active: selection.home === "all" || item.homeId === selection.home, seconds: item.durationSec,
      });
    });
  }
  const routes: MapRoute[] = evidence.map(item => {
    const candidateIndex = Math.max(0, comparison?.homes.findIndex(home => home.homeId === item.homeId) ?? 0);
    const secondary = secondaryDestinationId !== null && item.destination.id === secondaryDestinationId;
    if (!markers.has(item.origin.id)) markers.set(item.origin.id, { location: item.origin, kind: "home", homeId: item.homeId, candidateIndex });
    markers.set(item.destination.id, { location: item.destination, kind: "destination", homeId: null, candidateIndex: null });
    return {
      id: secondary ? `${item.id}-${secondaryDestinationId}` : item.id,
      homeId: item.homeId, label: `${secondary ? "第二人 · " : ""}房源 ${candidateLabel(candidateIndex)}`,
      color: CANDIDATE_COLORS[candidateIndex % CANDIDATE_COLORS.length],
      lineStyle: secondary ? "dashed" : secondaryDestinationId ? "solid" : candidateIndex % 2 === 0 ? "solid" : "dashed",
      selected: selection.home === "all" || item.homeId === selection.home,
      origin: item.origin,
      destination: item.destination,
      path: item.source === "amap" ? item.routeGeometry : null,
      evidence: item,
    };
  });
  const centers = workplace ? [workplace] : [...markers.values()]
    .filter(marker => marker.kind === "home").map(marker => marker.location);
  return {
    links: [], markers: [...markers.values()],
    routes: selection.routesVisible ? routes : [],
    routeOptions: routes.filter(route => route.selected),
    ranges: selection.rangeVisible ? centers.map(center => ({
      center, radiusM: selection.radiusM, kind: "distance-circle" as const,
    })) : [],
    requirement: requirements.find(item => item.category === selection.category)!,
    selectedRoute: routes.find(item => item.selected && (!selection.selectedRouteId || item.id === selection.selectedRouteId)) ?? null,
  };
}

export function localScene(
  scene: MapScene, home: LocationRef, destination: LocationRef,
  path: MapRoute["path"], visible: boolean,
): MapScene {
  const route: MapRoute = {
    id: "nearby-" + destination.id, homeId: home.id, origin: home, destination, path,
    label: destination.label, color: "#17654f", lineStyle: "solid", selected: true, evidence: { source: "amap" },
  };
  return {
    ...scene, links: [], ranges: [],
    markers: [
      { location: home, kind: "home", homeId: home.id, candidateIndex: null },
      { location: destination, kind: "destination", homeId: null, candidateIndex: null },
    ],
    routes: visible && path ? [route] : [], routeOptions: [route], selectedRoute: route,
  };
}
