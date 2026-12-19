import { UiIcon } from "./UiIcon";
import { places, travelLabels, type TravelMode } from "./types";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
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
  onDetails?: (id: string) => void;
  mode: TravelMode;
  scores: Map<string, {total: number | null; amenities: {label: string; point?: LocationRef; meters: number | null}[]}>;
  inset: number;
  busy: boolean;
  selectedHomes: LocationRef[];
  workplace: LocationRef | null;
  children: ReactNode;
}

export function MapWorkspace({ trip, comparison, pairRoutes, pairDestination, requirements, selection, onChange, heading, onDetails, mode, scores, inset, busy, selectedHomes, workplace, children }: Props) {
  const scene = useMemo(
    () => {
      const mapComparison = comparison && pairRoutes.length
        ? { ...comparison, evidence: [...comparison.evidence, ...pairRoutes] }
        : comparison;
      const base = buildMapScene(mapComparison, selection, requirements, selectedHomes, workplace, pairDestination?.id ?? null);
      if (pairDestination && !base.markers.some(marker => marker.location.id === pairDestination.id)) {
        base.markers.push({ location: pairDestination, kind: "destination", homeId: null, candidateIndex: null });
      }
      if (pairDestination && selection.rangeVisible && workplace && pairDestination.id !== workplace.id) {
        base.ranges.push({ center: pairDestination, radiusM: selection.radiusM, kind: "distance-circle" });
      }
      for (const marker of base.markers) {
        if (marker.homeId) {
          const score = scores.get(marker.homeId);
          marker.score = score?.total;
          marker.partner = pairRoutes.find(r => r.homeId === marker.homeId)?.durationSec;
          const routeLabel = selection.category === "commute"
            ? `${travelLabels[mode]}通勤`
            : `${places[selection.category]}步行`;
          marker.details = [
            marker.seconds == null ? `${routeLabel}时间待核实` : `${routeLabel}约 ${Math.ceil(marker.seconds / 60)} 分钟`,
            ...(score?.total == null ? [] : [`综合评分 ${score.total} 分`]),
            ...(score?.amenities ?? []).map(item => `${item.label}：${item.meters == null ? "待核实" : `直线 ${item.meters} 米`}`),
            ...(marker.partner == null ? [] : [`另一工作地通勤约 ${Math.ceil(marker.partner / 60)} 分钟`]),
          ];
          if (selection.routesVisible && selection.category === "commute" && marker.homeId === selection.home) {
            for (const item of score?.amenities ?? []) {
              if (item.point && item.meters != null && item.meters <= 1000 && ["地铁站","超市","公园"].includes(item.label)) {
                base.links.push({ origin: marker.location, destination: item.point, label: item.label });
              }
            }
          }
        } else {
          marker.tag ??= marker.location.id === workplace?.id ? "工作地" : "终点";
          marker.details ??= [marker.location.id === workplace?.id ? "通勤目的地" : "路线目的地"];
          if (pairDestination) {
            if (marker.location.id === pairDestination.id) marker.tag = "乙";
            if (marker.location.id === workplace?.id) marker.tag = marker.tag === "乙" ? "甲乙" : "甲";
          }
        }
      }
      return trip ? localScene(base, trip.home, trip.destination, trip.walk?.routeGeometry ?? null, selection.routesVisible) : base;
    },
    [comparison, pairRoutes, pairDestination, selection, requirements, selectedHomes, workplace, trip, scores],
  );
  const [mapStatus, setMapStatus] = useState<AMapStatus>("checking");
  const [legendOpen, setLegendOpen] = useState(false);
  const workspaceRef = useRef<HTMLElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const workspace = workspaceRef.current;
    if (!workspace) return;
    const sidebar = workspace.closest(".comparison-workspace")?.querySelector<HTMLElement>(".filter-sidebar");
    const toolbar = toolbarRef.current;
    const update = () => {
      if (window.innerWidth >= 900) {
        workspace.style.removeProperty("--topbar-offset");
        workspace.style.removeProperty("--map-toolbar-height");
        return;
      }
      if (sidebar) {
        const offset = Math.max(0, Math.ceil(sidebar.getBoundingClientRect().bottom - workspace.getBoundingClientRect().top));
        workspace.style.setProperty("--topbar-offset", `${offset}px`);
      }
      if (toolbar) workspace.style.setProperty("--map-toolbar-height", `${toolbar.offsetHeight}px`);
    };
    update();
    const observer = new ResizeObserver(update);
    if (sidebar) observer.observe(sidebar);
    if (toolbar) observer.observe(toolbar);
    window.addEventListener("resize", update);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", update);
    };
  }, []);

  const mapStatusLabel = mapStatus === "ready"
    ? "高德地图已连接"
    : mapStatus === "loading" || mapStatus === "checking"
      ? "正在连接高德地图"
      : "地图暂不可用";
  return (
    <section className="map-workspace" id="map-title" aria-label={heading} ref={workspaceRef}>
      <div className="map-toolbar" ref={toolbarRef}>
        <div className="map-toolbar-leading">
          {!!inset && !workplace && <div className="map-invitation">
            <UiIcon name="pin" />请输入或选择工作地开始日常通勤对比
          </div>}
          <div className="map-title-group">
            <h2 id="map-heading">{trip ? trip.home.label + " → " + trip.destination.label : heading}</h2>
            {pairRoutes.length > 0 && <small className="pair-route-key">长虚线表示第二人路线</small>}
          </div>
          {comparison && <div className="map-tabs" role="group" aria-label="出行场景">
            {requirements.map(({ category }) => <button key={category} type="button" aria-pressed={!trip && selection.category === category} onClick={() => onChange({ category, selectedRouteId: null })}>{category === "commute" ? travelLabels[mode] + "上班" : places[category] + "步行"}</button>)}
          </div>}
        </div>
        <details className="map-layer-menu">
          <summary>地图图层<UiIcon name="plus" /></summary>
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
      <div aria-busy={busy} className="map-stage" style={{ "--sheet-offset": `${inset}px` } as React.CSSProperties} aria-label="路线地图">
        <AmapCanvas inset={inset} hideNotice={!!inset && !workplace} onDetails={onDetails} onPick={id => {
          onChange({ home: id, selectedRouteId: null });
          requestAnimationFrame(() => document.querySelector(".home-strip [aria-pressed=true]")?.scrollIntoView({ block: "nearest", inline: "center" }));
        }} scene={scene} onStatusChange={setMapStatus} />
        <div className="map-context">
          <span className="map-context-status" data-testid="map-provider-status" data-status={mapStatus}>{mapStatusLabel}</span>
        </div>
        {((workplace && !trip && mapStatus === "ready") || scene.ranges.length === 2 || scene.links.length > 0) && <div className="map-legend-stack">
          {workplace && !trip && mapStatus === "ready" && <div className="map-range-label" role="group" aria-label="工作地步行估算圈" data-open={legendOpen}>
            <button type="button" className="map-range-toggle" aria-expanded={legendOpen} onClick={() => setLegendOpen(open => !open)}>
              <span title="按每分钟步行 75 米估算直线半径">步行估算</span>
              {selection.rangeVisible && <b>{Math.round(selection.radiusM / walkingMetersPerMinute)} 分</b>}
              <UiIcon name="down" />
            </button>
            {legendOpen && <div className="map-range-options">
              {walkingMinutes.map(minutes => {
                const radiusM = minutes * walkingMetersPerMinute;
                const active = selection.rangeVisible && selection.radiusM === radiusM;
                return <button key={minutes} aria-pressed={active}
                  onClick={() => onChange({ rangeVisible: !active, radiusM })}>{minutes} 分</button>;
              })}
              {selection.rangeVisible && <button type="button" className="map-range-off" onClick={() => onChange({ rangeVisible: false })}>关闭圈</button>}
              {selection.rangeVisible && <small>工作地直线半径 {selection.radiusM} 米 · 未计绕行</small>}
            </div>}
          </div>}
          {(scene.ranges.length === 2 || scene.links.length > 0) && <div className="spatial-key">
            {scene.ranges.length === 2 && <span><i />甲 <i />乙 · 深色交叠为步行估算共达区</span>}
            {scene.links.length > 0 && <span>点线 · 配套直线（{scene.links.length}）</span>}
          </div>}
        </div>}
      </div>
      {!!inset && !workplace && <div className="network-ready" data-status={mapStatus} role="status" style={{bottom: inset + 12}}>
        <UiIcon name="spark" />
        {mapStatus === "ready" ? "已接入高德真实路线"
          : mapStatus === "checking" || mapStatus === "loading" ? "正在连接高德地图"
            : "地图暂时加载不出来 · 请检查网络后刷新页面"}
      </div>}
      {children}
    </section>
  );
}
