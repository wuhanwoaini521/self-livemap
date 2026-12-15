import { places } from "./types";
import { useEffect, useMemo, useState } from "react";
import { AmapCanvas, type AMapStatus } from "./AmapCanvas";
import type { ReactNode } from "react";
import type { LocalTrip } from "./Neighborhood";
import { buildMapScene, localScene, type MapSelection } from "./mapScene";
import { candidateLabel } from "./mapScene";
import type { ComparisonResponse, LocationRef, Requirement } from "./types";

interface Props {
  trip: LocalTrip | null;
  comparison: ComparisonResponse | null;
  requirements: Requirement[];
  selection: MapSelection;
  onChange: (update: Partial<MapSelection>) => void;
  heading: string;
  walking: boolean;
  busy: boolean;
  selectedHomes: LocationRef[];
  workplace: LocationRef | null;
  children: ReactNode;
}

export function MapWorkspace({ trip, comparison, requirements, selection, onChange, heading, walking, busy, selectedHomes, workplace, children }: Props) {
  const scene = useMemo(
    () => {
      const base = buildMapScene(comparison, selection, requirements, selectedHomes, workplace);
      return trip ? localScene(base, trip.home, trip.destination, trip.walk?.routeGeometry ?? null, selection.routesVisible) : base;
    },
    [comparison, selection, requirements, selectedHomes, workplace, trip],
  );
  const [mapStatus, setMapStatus] = useState<AMapStatus>("checking");

  const [showMap, setShowMap] = useState(false);
  const welcome = !workplace && !selectedHomes.length && !showMap;
  useEffect(() => {
    const reveal = () => { setShowMap(window.location.hash === "#map-title"); };
    window.addEventListener("hashchange", reveal);
    reveal();
    return () => window.removeEventListener("hashchange", reveal);
  }, []);
  const mapStatusLabel = mapStatus === "ready"
    ? "高德地图已连接"
    : mapStatus === "loading" || mapStatus === "checking"
      ? "正在连接高德地图"
      : mapStatus === "error"
        ? "高德地图连接失败"
        : "高德地图待配置";
  return (
    <section className={welcome ? "map-workspace welcome" : "map-workspace"} id="map-title" aria-label={heading}>
      <div className="map-toolbar">
        <div className="map-toolbar-leading">
          <div className="map-title-group">
            <h2 id="map-heading">{trip ? trip.home.label + " → " + trip.destination.label : heading}</h2>
          </div>
          {comparison && <div className="map-tabs" role="group" aria-label="出行场景">
            {requirements.map(({ category }) => <button key={category} type="button" aria-pressed={!trip && selection.category === category} onClick={() => onChange({ category, selectedRouteId: null })}>{category === "commute" ? (walking ? "步行上班" : "上班通勤") : places[category] + "步行"}</button>)}
          </div>}
        </div>
        <details className="map-layer-menu">
          <summary>地图图层</summary>
          <div className="map-controls">
            {comparison && <label className="map-control-select"><span>查看小区</span><select value={selection.home} onChange={event => onChange({ home: event.target.value as MapSelection["home"], selectedRouteId: null })}>
              {comparison?.homes.map((home, index) => <option key={home.homeId} value={home.homeId}>定位 {candidateLabel(index)} · {home.label}</option>)}
            </select></label>}
            <label><input type="checkbox" checked={selection.routesVisible} onChange={event => onChange({ routesVisible: event.target.checked })} />显示路线</label>
            <label><input type="checkbox" checked={selection.rangeVisible} onChange={event => onChange({ rangeVisible: event.target.checked })} />显示直线距离圈</label>
            {selection.rangeVisible && <label className="map-control-select"><span>范围</span><select value={selection.radiusM} onChange={event => onChange({ radiusM: Number(event.target.value) })}>
              <option value={500}>500 米</option><option value={1000}>1 公里</option><option value={2000}>2 公里</option>
            </select></label>}
          </div>
        </details>
      </div>
      <div aria-busy={busy} className="map-stage" aria-label="路线地图">
        <AmapCanvas onPick={id => {
          onChange({ home: id, selectedRouteId: null });
          requestAnimationFrame(() => document.querySelector(".home-strip [aria-pressed=true]")?.scrollIntoView({ block: "nearest", inline: "center" }));
        }} scene={scene} onStatusChange={setMapStatus} />
        {welcome && mapStatus === "ready" && <div className="welcome-story">
          <h2>上班近一点，<br />生活也方便。</h2>
          <p>选好工作地，看看附近 5 公里内<br />哪些小区符合你的日常。</p>
        </div>}
        <div className="map-context">
          <span className="map-context-status" data-testid="map-provider-status" data-status={mapStatus}>{mapStatusLabel}</span>
        </div>
      </div>
      {children}
    </section>
  );
}
