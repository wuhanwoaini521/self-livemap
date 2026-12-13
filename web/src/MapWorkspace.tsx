import { useMemo, useState } from "react";
import { AmapCanvas, type AMapStatus } from "./AmapCanvas";
import type { CSSProperties, ReactNode } from "react";
import { buildMapScene, type MapSelection } from "./mapScene";
import { candidateLabel, CANDIDATE_COLORS } from "./mapScene";
import type { ComparisonResponse, LocationRef, Requirement } from "./types";

interface Props {
  comparison: ComparisonResponse | null;
  requirements: Requirement[];
  selection: MapSelection;
  onChange: (update: Partial<MapSelection>) => void;
  onRouteSelect: (id: string) => void;
  busy: boolean;
  selectedHomes: LocationRef[];
  workplace: LocationRef | null;
  children: ReactNode;
}

function formatRouteDuration(durationSec: number | null): string {
  if (durationSec === null) return "时间未知";
  const minutes = Math.floor(durationSec / 60);
  const seconds = durationSec % 60;
  return seconds === 0 ? `${minutes} 分钟` : `${minutes}分${String(seconds).padStart(2, "0")}秒`;
}

export function MapWorkspace({ comparison, requirements, selection, onChange, onRouteSelect, busy, selectedHomes, workplace, children }: Props) {
  const scene = useMemo(
    () => buildMapScene(comparison, selection, requirements, selectedHomes, workplace),
    [comparison, selection, requirements, selectedHomes, workplace],
  );
  const [mapStatus, setMapStatus] = useState<AMapStatus>("checking");
  const commute = selection.category === "commute";
  const mapStatusLabel = mapStatus === "ready"
    ? "高德地图已连接"
    : mapStatus === "loading" || mapStatus === "checking"
      ? "正在连接高德地图"
      : mapStatus === "error"
        ? "高德地图连接失败"
        : "高德地图待配置";
  return (
    <section className="map-workspace" aria-labelledby="map-title">
      <div className="map-toolbar">
        <div className="map-toolbar-leading">
          <div className="map-title-group">
            <h2 id="map-title">地图与路线</h2>
            <p>{commute ? "公交 / 地铁 · 至工作地点" : "步行 · 至公园入口"}</p>
          </div>
          <div className="map-tabs" role="group" aria-label="出行场景">
            <button type="button" aria-pressed={commute} onClick={() => onChange({ category: "commute", selectedRouteId: null })}>上班通勤</button>
            <button type="button" aria-pressed={!commute} onClick={() => onChange({ category: "park", selectedRouteId: null })}>公园步行</button>
          </div>
        </div>
        <details className="map-layer-menu">
          <summary>地图图层</summary>
          <div className="map-controls">
            <label className="map-control-select"><span>查看房源</span><select value={selection.home} onChange={event => onChange({ home: event.target.value as MapSelection["home"], selectedRouteId: null })}>
              <option value="all">全部候选</option>{comparison?.homes.map((home, index) => <option key={home.homeId} value={home.homeId}>只看 {candidateLabel(index)} · {home.label}</option>)}
            </select></label>
            <label><input type="checkbox" checked={selection.routesVisible} onChange={event => onChange({ routesVisible: event.target.checked })} />显示路线</label>
            <label><input type="checkbox" checked={selection.rangeVisible} onChange={event => onChange({ rangeVisible: event.target.checked })} />显示距离圈</label>
            {selection.rangeVisible && <label className="map-control-select"><span>范围</span><select value={selection.radiusM} onChange={event => onChange({ radiusM: Number(event.target.value) })}>
              <option value={500}>500 米</option><option value={1000}>1 公里</option><option value={2000}>2 公里</option>
            </select></label>}
          </div>
        </details>
      </div>
      <div className="map-stage" aria-label="地图预留区域">
        <AmapCanvas scene={scene} onStatusChange={setMapStatus} />
        <div className="map-context">
          <span>{commute ? "公共交通 · 至工作地点" : "公园步行 · 至公园入口"}</span>
          <span className="map-context-status" data-testid="map-provider-status" data-status={mapStatus}>{mapStatusLabel}</span>
        </div>
        <div className="map-legend" aria-label="路线样式预设">
          <strong>候选路线</strong>
          {scene.routeOptions.map(route => {
            const index = comparison?.homes.findIndex(home => home.homeId === route.homeId) ?? 0;
            return <span key={route.id} className="map-legend-item" style={{ "--candidate-color": CANDIDATE_COLORS[Math.max(index, 0) % CANDIDATE_COLORS.length] } as CSSProperties}><i aria-hidden="true" />{route.label} · {route.lineStyle === "solid" ? "实线" : "虚线"}</span>;
          })}
          {!comparison && <span>{scene.markers.length ? "已标记所选地点，开始对比后绘制路线" : "选择地点后标记"}</span>}
        </div>
      </div>
      <div className="map-readout" aria-live="polite">
        <div><strong>当前显示设置</strong><p>{selection.home === "all" ? `${comparison?.homes.length ?? selectedHomes.length} 个候选` : `候选 ${candidateLabel(Math.max(0, comparison?.homes.findIndex(home => home.homeId === selection.home) ?? selectedHomes.findIndex(home => home.id === selection.home)))}`} · {selection.routesVisible ? `${scene.routes.length} 条已返回路线` : "路线图层已隐藏"} · {selection.rangeVisible ? `${scene.ranges.length} 个 ${selection.radiusM} 米距离圈` : "距离圈已隐藏"}</p><p>当前场景上限 {scene.requirement.maxValue / 60} 分钟 · {scene.requirement.required ? "计入筛选" : "仅对比"}</p></div>
        <p>距离圈表示直线距离，不等于步行可达范围，也不参与时间筛选。</p>
      </div>
      {children}
      <div className="map-route-list" aria-label="选中场景的路线">
        {scene.routeOptions.map(route => {
          const index = Math.max(0, comparison?.homes.findIndex(home => home.homeId === route.homeId) ?? 0);
          return <button type="button" key={route.id} className="map-route-option" style={{ "--candidate-color": CANDIDATE_COLORS[index % CANDIDATE_COLORS.length] } as CSSProperties} aria-pressed={route.selected} onClick={() => onRouteSelect(route.id)}>
          <span>{route.label} · {comparison?.homes.find(home => home.homeId === route.homeId)?.label}</span>
          <strong>{formatRouteDuration(route.evidence.durationSec)}</strong>
          <small>{route.selected ? "已选中 · 下方已展开步骤" : "选择路线并展开步骤"}</small>
        </button>;
        })}
        {!comparison && <p role="status">{busy ? "正在规划路线…" : "选择地点并开始对比后显示路线。"}</p>}
      </div>
      {scene.selectedRoute && <p className="map-selected-note">选中路线：{scene.selectedRoute.origin.label} → {scene.selectedRoute.destination.label}。时间和线条来自高德路线结果。</p>}
    </section>
  );
}
