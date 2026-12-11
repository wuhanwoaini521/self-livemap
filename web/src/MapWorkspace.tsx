import { buildMapScene, type MapSelection } from "./mapScene";
import type { ComparisonResponse, Requirement } from "./types";

interface Props {
  comparison: ComparisonResponse | null;
  requirements: Requirement[];
  selection: MapSelection;
  onChange: (update: Partial<MapSelection>) => void;
  onRouteSelect: (id: string) => void;
  busy: boolean;
}

export function MapWorkspace({ comparison, requirements, selection, onChange, onRouteSelect, busy }: Props) {
  const scene = buildMapScene(comparison, selection, requirements);
  const commute = selection.category === "commute";
  return (
    <section className="map-workspace" aria-labelledby="map-title">
      <div className="map-toolbar">
        <div>
          <p className="section-kicker workflow-kicker"><span className="workflow-index" aria-hidden="true">03</span>查看 A/B 结果</p>
          <h2 id="map-title">选择场景，对照路线</h2>
        </div>
        <div className="map-tabs" role="group" aria-label="出行场景">
          <button type="button" aria-pressed={commute} onClick={() => onChange({ category: "commute", selectedRouteId: null })}>上班通勤</button>
          <button type="button" aria-pressed={!commute} onClick={() => onChange({ category: "park", selectedRouteId: null })}>公园步行</button>
        </div>
      </div>
      <div className="map-controls">
        <label>查看房源 <select value={selection.home} onChange={event => onChange({ home: event.target.value as MapSelection["home"], selectedRouteId: null })}>
          <option value="all">A、B 一起看</option><option value="home-a">只看 A · 云岚里</option><option value="home-b">只看 B · 松石巷</option>
        </select></label>
        <label><input type="checkbox" checked={selection.routesVisible} onChange={event => onChange({ routesVisible: event.target.checked })} />显示路线</label>
        <label><input type="checkbox" checked={selection.rangeVisible} onChange={event => onChange({ rangeVisible: event.target.checked })} />显示距离圈</label>
        {selection.rangeVisible && <label>房源周边 <select value={selection.radiusM} onChange={event => onChange({ radiusM: Number(event.target.value) })}>
          <option value={500}>500 米</option><option value={1000}>1 公里</option><option value={2000}>2 公里</option>
        </select></label>}
      </div>
      <div className="map-stage" aria-label="地图预留区域">
        <div className="map-context"><span>{commute ? "公交 / 地铁 → 共同工作地点" : "步行 → 南岸公园入口"}</span><span>地图待接入</span></div>
        <div className="map-empty"><span className="map-empty-label">地图区域</span><h3>这里将显示房源、路线和范围</h3><p>地图尚未接入。你可以先选择场景、房源与图层，并查看下方的路线说明。</p><p>演示地点没有真实坐标，暂不绘制位置或路线。</p></div>
        <div className="map-legend" aria-label="地图标注图例"><span className="legend-a">A · 绿色实线</span><span className="legend-b">B · 紫色虚线</span><span>终点 · 工作地点 / 公园入口</span></div>
      </div>
      <div className="map-readout" aria-live="polite">
        <div><strong>当前显示设置</strong><p>{selection.home === "all" ? "两套房源" : `房源 ${selection.home === "home-a" ? "A" : "B"}`} · {selection.routesVisible ? `${scene.routes.length} 条路线待标注` : "路线图层已隐藏"} · {selection.rangeVisible ? `${scene.ranges.length} 个 ${selection.radiusM} 米距离圈待绘制` : "距离圈已隐藏"}</p><p>当前场景上限 {scene.requirement.maxValue / 60} 分钟 · {scene.requirement.required ? "计入筛选" : "仅对比"}</p></div>
        <p>距离圈表示直线距离，不等于步行可达范围，也不参与时间筛选。</p>
      </div>
      <div className="map-route-list" aria-label="选中场景的路线">
        {scene.routeOptions.map(route => <button type="button" key={route.id} className={`map-route-option route-${route.homeId}`} aria-pressed={route.selected} onClick={() => onRouteSelect(route.id)}>
          <span>{route.label} · {comparison?.homes.find(home => home.homeId === route.homeId)?.label}</span>
          <strong>{route.evidence.durationSec === null ? "时间未知" : `${route.evidence.durationSec / 60} 分钟`}</strong>
          <small>{route.selected ? "已选中 · 下方已展开步骤" : "选择路线并展开步骤"}</small>
        </button>)}
        {!comparison && <p role="status">{busy ? "正在读取路线…" : "路线数据暂不可用，请在下方重试。"}</p>}
      </div>
      {scene.selectedRoute && <p className="map-selected-note">选中路线：{scene.selectedRoute.origin.label} → {scene.selectedRoute.destination.label}。接入地图后，将突出显示这条路线并缩放到完整路径。</p>}
    </section>
  );
}
