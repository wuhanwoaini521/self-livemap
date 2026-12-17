import { places, travelLabels, type TravelMode } from "./types";
import { useMemo, useState } from "react";
import { AmapCanvas, type AMapStatus } from "./AmapCanvas";
import type { ReactNode } from "react";
import type { LocalTrip } from "./Neighborhood";
import { buildMapScene, localScene, type MapSelection } from "./mapScene";
import { candidateLabel } from "./mapScene";
import type { ComparisonResponse, Evidence, LocationRef, Requirement } from "./types";

const walkingMetersPerMinute = 75;
const walkingMinutes = [5, 10, 15];

interface Props {
  trip: LocalTrip | null;
  comparison: ComparisonResponse | null;
  pairRoutes: Evidence[];
  pairDestination: LocationRef | null;
  requirements: Requirement[];
  selection: MapSelection;
  onChange: (update: Partial<MapSelection>) => void;
  heading: string;
  mode: TravelMode;
  scores: Map<string, {total: number | null}>;
  inset: number;
  busy: boolean;
  selectedHomes: LocationRef[];
  workplace: LocationRef | null;
  children: ReactNode;
}

export function MapWorkspace({ trip, comparison, pairRoutes, pairDestination, requirements, selection, onChange, heading, mode, scores, inset, busy, selectedHomes, workplace, children }: Props) {
  const scene = useMemo(
    () => {
      const mapComparison = comparison && pairRoutes.length
        ? { ...comparison, evidence: [...comparison.evidence, ...pairRoutes] }
        : comparison;
      const base = buildMapScene(mapComparison, selection, requirements, selectedHomes, workplace, pairDestination?.id ?? null);
      if (pairDestination && !base.markers.some(marker => marker.location.id === pairDestination.id)) {
        base.markers.push({ location: pairDestination, kind: "destination", homeId: null, candidateIndex: null });
      }
      for (const marker of base.markers) {
        if (marker.homeId) {
          marker.score = scores.get(marker.homeId)?.total;
          marker.partner = pairRoutes.find(r => r.homeId === marker.homeId)?.durationSec;
        } else if (pairDestination) {
          if (marker.location.id === pairDestination.id) marker.tag = "乙";
          if (marker.location.id === workplace?.id) marker.tag = marker.tag ? "甲乙" : "甲";
        }
      }
      return trip ? localScene(base, trip.home, trip.destination, trip.walk?.routeGeometry ?? null, selection.routesVisible) : base;
    },
    [comparison, pairRoutes, pairDestination, selection, requirements, selectedHomes, workplace, trip, scores],
  );
  const [mapStatus, setMapStatus] = useState<AMapStatus>("checking");

  const mapStatusLabel = mapStatus === "ready"
    ? "高德地图已连接"
    : mapStatus === "loading" || mapStatus === "checking"
      ? "正在连接高德地图"
      : mapStatus === "error"
        ? "高德地图连接失败"
        : "高德地图待配置";
  return (
    <section className="map-workspace" id="map-title" aria-label={heading}>
      <div className="map-toolbar">
        <div className="map-toolbar-leading">
          <div className="map-title-group">
            <h2 id="map-heading">{trip ? trip.home.label + " → " + trip.destination.label : heading}</h2>
            {pairRoutes.length > 0 && <small className="pair-route-key">虚线表示第二人路线</small>}
          </div>
          {comparison && <div className="map-tabs" role="group" aria-label="出行场景">
            {requirements.map(({ category }) => <button key={category} type="button" aria-pressed={!trip && selection.category === category} onClick={() => onChange({ category, selectedRouteId: null })}>{category === "commute" ? travelLabels[mode] + "上班" : places[category] + "步行"}</button>)}
          </div>}
        </div>
        <details className="map-layer-menu">
          <summary>地图图层</summary>
          <div className="map-controls">
            {comparison && <label className="map-control-select"><span>查看小区</span><select value={selection.home} onChange={event => onChange({ home: event.target.value as MapSelection["home"], selectedRouteId: null })}>
              {comparison?.homes.map((home, index) => <option key={home.homeId} value={home.homeId}>定位 {candidateLabel(index)} · {home.label}</option>)}
            </select></label>}
            <label><input type="checkbox" checked={selection.routesVisible} onChange={event => onChange({ routesVisible: event.target.checked })} />显示路线</label>
            <label><input type="checkbox" checked={selection.rangeVisible} onChange={event => onChange({ rangeVisible: event.target.checked })} />显示工作地范围圈</label>
            {selection.rangeVisible && <label className="map-control-select"><span>范围</span><select value={selection.radiusM} onChange={event => onChange({ radiusM: Number(event.target.value) })}>
              {walkingMinutes.map(minutes => <option key={minutes} value={minutes * walkingMetersPerMinute}>步行约 {minutes} 分钟 · {minutes * walkingMetersPerMinute} 米</option>)}
              <option value={500}>500 米</option><option value={1000}>1 公里</option><option value={2000}>2 公里</option>
            </select></label>}
          </div>
        </details>
      </div>
      <div aria-busy={busy} className="map-stage" aria-label="路线地图">
        <AmapCanvas inset={inset} onPick={id => {
          onChange({ home: id, selectedRouteId: null });
          requestAnimationFrame(() => document.querySelector(".home-strip [aria-pressed=true]")?.scrollIntoView({ block: "nearest", inline: "center" }));
        }} scene={scene} onStatusChange={setMapStatus} />
        <div className="map-context">
          {workplace && !trip && mapStatus === "ready" && <div className="map-range-label" role="group" aria-label="工作地步行估算圈">
            <span title="按每分钟步行 75 米估算直线半径">步行估算</span>
            {walkingMinutes.map(minutes => {
              const radiusM = minutes * walkingMetersPerMinute;
              const active = selection.rangeVisible && selection.radiusM === radiusM;
              return <button key={minutes} aria-pressed={active}
                onClick={() => onChange({ rangeVisible: !active, radiusM })}>{minutes} 分</button>;
            })}
            {selection.rangeVisible && <small>工作地直线半径 {selection.radiusM} 米 · 未计绕行</small>}
          </div>}
          <span className="map-context-status" data-testid="map-provider-status" data-status={mapStatus}>{mapStatusLabel}</span>
        </div>
      </div>
      {children}
    </section>
  );
}
