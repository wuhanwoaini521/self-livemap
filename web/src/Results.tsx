import { UiIcon } from "./UiIcon";
import { AmapCanvas, type AMapStatus } from "./AmapCanvas";
import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { createAMapNavigation, createAMapPersonalMap, planAMapViewing, type ViewingPlan } from "./api";
import { nearbyServices, NeighborhoodSession, planLocalWalk, serviceTypes } from "./amapRoutes";
import { homeKey } from "./Neighborhood";
import { places, travelLabels, type TravelMode, type Evidence, type ComparisonResponse, type HomeResult, type LocationRef, type Requirement } from "./types";
import "./results.css";
import { candidateLabel, CANDIDATE_COLORS, type MapScene } from "./mapScene";

export const categories = serviceTypes.filter(type => Object.values(places).includes(type.name));
export type Order = "综合评分" | "通勤最短" | "配套最全";

export function verifiedRoute(route: Evidence | undefined) {
  return route?.source === "amap" && !route.errorCode &&
    route.origin.entranceSource !== "synthetic" && route.destination.entranceSource !== "synthetic" &&
    route.origin.entranceConfirmed && route.destination.entranceConfirmed;
}

export function useScores(homes: LocationRef[], sessions: Map<string, NeighborhoodSession>, comparison: ComparisonResponse | null,
  targets: string[], weight = 60, shortlist?: { ids: string[]; names: string[] }) {
  const [, refresh] = useReducer(n => n + 1, 0);
  const ids = [...new Set([...targets, ...shortlist?.ids ?? []])];
  const key = JSON.stringify([targets, shortlist]);
  useEffect(() => {
    if (!ids.length) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(async () => {
      for (const id of ids) {
        if (signal.aborted) break;
        const home = homes.find(item => item.id === id);
        if (!home) continue;
        const session = sessions.get(homeKey(home)) ?? new NeighborhoodSession();
        sessions.set(homeKey(home), session);
        const requested = targets.includes(id) ? categories : categories.filter(type => shortlist?.names.includes(type.name));
        await nearbyServices(home, session, signal, () => { if (!signal.aborted) refresh(); }, requested);
        if (!signal.aborted) refresh();
      }
    }, 350);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [key, homes, sessions]);

  return new Map(comparison?.homes.map(home => {
    const origin = homes.find(item => item.id === home.homeId);
    const session = origin && sessions.get(homeKey(origin));
    const idle = !targets.includes(home.homeId) && categories.some(type => !session?.results.has(type));
    const route = comparison.evidence.find(item => item.homeId === home.homeId && item.category === "commute");
    const seconds = route?.source !== "amap" || route.errorCode ? null : route?.durationSec ?? null;
    const commute = seconds == null ? null : Math.max(0, 60 - Math.ceil(seconds / 60));
    const services = session?.services;
    const amenities = categories.map(type => {
      const result = services?.get(type);
      const nearest = result?.results[0];
      const meters = nearest?.distance ?? null;
      return { label: type.name, name: nearest?.location.label, point: nearest?.location, meters,
        missing: !result || result.failed || (!!nearest && meters == null),
        text: !result ? (idle && !(shortlist?.ids.includes(home.homeId) && shortlist.names.includes(type.name)) ? "未查询" : "查询中…")
          : result.failed ? "暂缺 · 可重试" : !nearest ? "未搜到" : meters == null ? "待核实" : meters + " m" };
    });
    const pending = categories.some(type => !session?.results.has(type));
    const count = pending || amenities.some(item => item.missing) ? null :
      amenities.filter(item => item.meters != null && item.meters <= 800).length;
    const life = count == null ? null : Math.min(40, count * 15);
    const travelPoints = commute == null ? null : Math.round(commute * weight / 60);
    const lifePoints = life == null ? null : Math.round(life * (100 - weight) / 40);
    const total = travelPoints == null || lifePoints == null ? null : travelPoints + lifePoints;
    return [home.homeId, { home, verified: verifiedRoute(route) && seconds != null, seconds, meters: route?.errorCode ? null : route?.distanceM ?? null,
      commute, life, count, total, amenities, pending, idle, weight, travelPoints, lifePoints }];
  }));
}

type Scores = ReturnType<typeof useScores>;
type Score = Scores extends Map<string, infer S> ? S : never;

export function ordered(items: HomeResult[], scores: Scores, order: Order) {
  const value = (s: Score) => order === "通勤最短" ? s.seconds ?? Infinity
    : -(order === "配套最全" ? s.count ?? -1 : s.total ?? -1);
  return [...items].sort((a, b) => {
    const left = scores.get(a.homeId)!;
    const right = scores.get(b.homeId)!;
    return value(left) - value(right) || (left.seconds ?? Infinity) - (right.seconds ?? Infinity);
  });
}

export function duration(seconds: number | null) {
  if (seconds == null) return "待核实";
  return Math.floor(seconds / 60) + "分" + (seconds % 60 ? String(seconds % 60).padStart(2, "0") + "秒" : "钟");
}

export function ResultList({ items, scores, mode, picks, toggle, showMap, comparison, rules, lookup, details, selectedHome, badge }: {
  badge: (id: string) => React.ReactNode;
  selectedHome: string;
  details: (id: string) => void;
  lookup: (id: string) => void;
  items: HomeResult[]; scores: Scores; mode: TravelMode; picks: string[];
  toggle: (id: string) => void; showMap: (id: string, scroll?: boolean) => void;
  comparison: ComparisonResponse; rules: Requirement[];
}) {
  return <div className="result-list">{items.map((home, index) => {
    const s = scores.get(home.homeId)!;
    const chosen = picks.includes(home.homeId);
    const issues = comparison.verdicts.filter(v => v.homeId === home.homeId && (v.status === "fail" || v.status === "unknown"));
    return <article key={home.homeId} className="result-card" data-map-selected={selectedHome === home.homeId}
      onMouseEnter={() => showMap(home.homeId, false)} onFocus={() => showMap(home.homeId, false)}
      onClick={() => showMap(home.homeId, false)} tabIndex={0}>
      <div className="result-heading">
        <span className="result-letter" aria-hidden="true">{candidateLabel(index)}</span>
        <h3 title={home.label}>{home.label}</h3>
        {s.idle ? <button onClick={() => lookup(home.homeId)}>查配套与评分 · ≤4 次</button> : <details className="score-details">
          <summary><b>{s.total ?? (s.pending ? "计算中" : "待核实")}</b>{s.total != null && " 分"} <span>为什么是这个分<UiIcon name="down" /></span></summary>
          <div>
            <p>通勤分 <b>{s.commute ?? "待核实"} / 60</b>　每分钟扣 1 分，不足一分钟向上取整，最低 0 分。</p>
            <p>配套分 <b>{s.life ?? "待核实"} / 40</b>　直线 800 米内{ s.count == null ? "的配套尚未核实" : "有 " + s.count + " 类配套"}，每类 15 分，最多 40 分。</p>
            <p>按比例换算后分别四舍五入，通勤 {s.travelPoints ?? "待查"} / {s.weight}，配套 {s.lifePoints ?? "待查"} / {100 - s.weight}。</p>
            <p>两项相加，仅供选房参考。未确认入口的路线按地图点位估算。</p>
          </div>
        </details>}
      </div>
      {badge(home.homeId)}
      <p className="commute-data">{travelLabels[mode]}通勤 <strong>{duration(s.seconds)}</strong> · {s.meters == null ? "距离待核实" : s.meters + " 米"}</p>
      {!!issues.length && <p className="issues">{[...new Set(issues.flatMap(v => {
        const rule = rules.find(r => r.id === v.requirementId);
        const category = rule?.category;
        const name = category && category !== "commute" ? places[category] : "通勤";
        if (v.status === "fail") return [name + "超出上限"];
        const route = comparison.evidence.find(e => e.homeId === home.homeId && e.category === category);
        if (!route || route.errorCode) return [name + (route?.errorCode === "not_found" ? "未搜到" : "路线暂不可用")];
        const reasons = [];
        if (!route.origin.entranceConfirmed) reasons.push("小区入口待确认");
        if (!route.destination.entranceConfirmed) reasons.push(name + "终点待确认");
        if (rule && route[rule.metric] == null) reasons.push(name + (rule.metric === "distanceM" ? "距离缺失" : "时间缺失"));
        return reasons.length ? reasons : [name + "待核实"];
      }))].join(" · ")}</p>}
      <div className="amenity-grid">{s.amenities.filter(item => !s.idle || item.text !== "未查询").map(item =>
        <div key={item.label} data-kind={item.label} title={item.name}><span>{item.label}</span><b>{item.text}</b></div>)}</div>
      <footer>
        <button className="card-nearby" onClick={event => { event.stopPropagation(); details(home.homeId); }}>
          <UiIcon name="amenities" /><span>周边配套</span>
        </button>
        <button className="card-route" onClick={event => { event.stopPropagation(); showMap(home.homeId); }}>地图与路线</button>
        <button className="card-compare" aria-pressed={chosen} disabled={!chosen && picks.length >= 3}
          onClick={() => toggle(home.homeId)}>{chosen ? <>已加入 <UiIcon name="check" /></> : picks.length >= 3 ? "已满 3 个" : "加入对比"}</button>
      </footer>
    </article>;
  })}</div>;
}

export function CompareBar({ quotes, picks, scores, toggle, children, origin, homes }: {
  quotes: Record<string, string>;
  children: React.ReactNode;
  picks: string[]; scores: Scores; toggle: (id: string) => void;
  origin: LocationRef | null;
  homes: LocationRef[];
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [mapUrl, setMapUrl] = useState("");
  const [plan, setPlan] = useState<ViewingPlan | null>(null);
  const [navigation, setNavigation] = useState<Record<string, string>>({});
  const [mapStatus, setMapStatus] = useState<AMapStatus>("checking");
  const viewingMapRef = useRef<HTMLDialogElement>(null);
  const selected = useMemo(() => picks.flatMap(id => scores.has(id) ? [scores.get(id)!] : []), [picks, scores]);
  const revision = useRef(0);
  const [drawing, setDrawing] = useState(false);
  const [paths, setPaths] = useState<Record<number, [number, number][]>>({});
  const points = useMemo(() => selected.flatMap(({home}) => {
    const location = homes.find(item => item.id === home.homeId);
    return location && location.lng != null && location.lat != null && location.entranceSource !== "synthetic"
      ? [location] : [];
  }), [selected, homes]);
  const start = origin?.lng != null && origin.lat != null ? origin : null;
  const itinerary = JSON.stringify([start, ...points].map(p => [p?.id, p?.lng, p?.lat]));
  useEffect(() => {
    setPlan(null); setPaths({}); setDrawing(false);
    setMapUrl(""); setNavigation({}); setNotice("");
    return () => { revision.current++; };
  }, [itinerary]);
  const viewingScene = useMemo<MapScene>(() => {
    const orderedStops = plan?.stops.flatMap(stop => points.filter(point => point.id === stop.poiId)) ?? [];
    const routes = plan && start ? plan.legs.flatMap((leg, index) => {
      const destination = orderedStops[index];
      const routeOrigin = index === 0 ? start : orderedStops[index - 1];
      const path = paths[index] ?? leg.geometry;
      if (!destination || !routeOrigin || !path || path.length < 2) return [];
      return [{
        id: `viewing-leg-${index}`, homeId: destination.id, label: `第 ${index + 1} 段`,
        color: CANDIDATE_COLORS[index % CANDIDATE_COLORS.length], lineStyle: "solid" as const,
        selected: true, origin: routeOrigin, destination, path, evidence: { source: "amap" as const },
      }];
    }) : [];
    const orderById = new Map((plan?.stops ?? []).map((stop, index) => [stop.poiId, index + 1]));
    return {
      markers: [
        ...(start ? [{ location: start, kind: "destination" as const, homeId: null, candidateIndex: null, tag: "起点", details: ["看房路线出发地"] }] : []),
        ...points.map((location, candidateIndex) => {
          const order = orderById.get(location.id) ?? candidateIndex + 1;
          const leg = plan?.legs.find((_, index) => plan.stops[index]?.poiId === location.id);
          return {
            location, kind: "home" as const, homeId: location.id, candidateIndex: order - 1, tag: String(order),
            details: [plan ? `建议第 ${order} 站` : `已选看房点 ${candidateIndex + 1}`,
              ...(leg?.duration == null ? [] : [`从上一站步行约 ${Math.ceil(leg.duration / 60)} 分钟`])],
          };
        }),
      ],
      routes, routeOptions: routes, links: [], ranges: [],
      requirement: { id: "viewing-map", category: "commute", metric: "durationSec", maxValue: 0, required: false },
      selectedRoute: routes[0] ?? null,
    };
  }, [plan, points, start, paths]);
  if (!selected.length) return null;
  const viewingStops = plan ? plan.stops.flatMap(stop => points.filter(point => point.id === stop.poiId)) : points;
  async function showViewingMap() {
    if (points.length !== selected.length) {
      setNotice("请先确认工作地和已选小区的坐标，再查看看房地图。");
      return;
    }
    viewingMapRef.current?.showModal();
    if (!plan || !start || drawing) return;
    const request = revision.current;
    const stops = [start, ...plan.stops.map(stop => points.find(p => p.id === stop.poiId))];
    setDrawing(true);
    try {
      await Promise.all(plan.legs.map(async (leg, index) => {
        const from = stops[index], to = stops[index + 1];
        if (!from || !to || paths[index] || (leg.geometry?.length ?? 0) >= 2) return;
        const walk = await planLocalWalk(from, to).catch(() => null);
        const path = walk?.routeGeometry;
        if (request === revision.current && path && path.length >= 2) {
          setPaths(previous => ({ ...previous, [index]: path }));
        }
      }));
    } finally {
      if (request === revision.current) setDrawing(false);
    }
  }
  async function makePlan() {
    if (!start || points.length !== selected.length) return;
    const request = ++revision.current;
    setBusy(true); setNotice(""); setPlan(null); setPaths({}); setDrawing(false);
    try {
      const result = await planAMapViewing({lng:start.lng!,lat:start.lat!}, points.map(home =>
        ({poiId:home.id,name:home.label,lng:home.lng!,lat:home.lat!})));
      if (request === revision.current) setPlan(result);
    } catch (error) {
      if (request === revision.current) setNotice(error instanceof Error ? error.message : "看房路线暂时不可用");
    }
    finally { setBusy(false); }
  }
  async function makeMap() {
    if (points.length !== selected.length) return;
    setBusy(true); setNotice(""); setMapUrl("");
    try { setMapUrl((await createAMapPersonalMap(points.map(home =>
      ({poiId:home.id,name:home.label,lng:home.lng!,lat:home.lat!})))).url); }
    catch (error) { setNotice(error instanceof Error ? error.message : "看房地图暂时无法生成"); }
    finally { setBusy(false); }
  }
  async function navigate(home: LocationRef) {
    if (home.lng == null || home.lat == null) return;
    setBusy(true); setNotice("");
    try {
      const result = await createAMapNavigation({lng:home.lng!,lat:home.lat!});
      setNavigation(previous => ({...previous,[home.id]:result.url}));
    }
    catch (error) { setNotice(error instanceof Error ? error.message : "导航链接暂时不可用"); }
    finally { setBusy(false); }
  }
  const rows = [
    ...(selected.some(s => quotes[s.home.homeId]) ? [{title:"月租报价（自填）", values:selected.map(s => Number(quotes[s.home.homeId]) || null), format:(v:number|null) => v == null ? "待核实" : v + " 元"}] : []),
    { title: "通勤时间", values: selected.map(s => s.seconds), format: duration },
    ...categories.map((type, i) => ({ title: type.name, values: selected.map(s => s.amenities[i].meters),
      format: (_: number | null, index: number) => selected[index].amenities[i].text })),
    { title: "综合评分", values: selected.map(s => s.total), format: (v: number | null) => v == null ? "待核实" : v + " 分" },
  ];
  const formatMeters = (meters: number | null) => meters == null ? "待核实"
    : meters >= 1000 ? (meters / 1000).toFixed(1) + " 公里" : Math.round(meters) + " 米";
  const plannedStops = plan
    ? plan.stops.map(stop => ({ id: stop.poiId, label: stop.name }))
    : selected.map(({ home }) => ({ id: home.homeId, label: home.label }));
  const totalDuration = plan ? (plan.totalDuration == null ? "待核实" : "约 " + Math.ceil(plan.totalDuration / 60) + " 分钟") : "待核实";
  const totalDistance = plan ? formatMeters(plan.totalDistance) : "待核实";
  return <>
    <div className="compare-bar" role="region" aria-label="已选对比小区">
      <strong>对比 {selected.length}/3</strong>
      <div className="compare-picks">{selected.map(({ home }) => <button key={home.homeId} type="button" aria-label={"移出对比 " + home.label}
        onClick={() => toggle(home.homeId)}><span>{home.label}</span><i aria-hidden="true">×</i></button>)}</div>
      <button type="button" className="compare-go" disabled={selected.length < 2} onClick={() => ref.current?.showModal()}>{selected.length < 2 ? "再选一个" : "并排对比"}</button>
    </div>
    <dialog className="compare-dialog" ref={ref} aria-label="小区并排对比">
      <header><h2>小区对比</h2><button type="button" onClick={() => ref.current?.close()}>关闭</button></header>
      <div className="compare-recommendation">{children}</div>
      <table><thead><tr><th>对比项</th>{selected.map(({home}) =>
        <th key={home.homeId}>{home.label}{home.status === "not_met" ? "（不符合）" : home.status === "needs_review" ? "（待核实）" : ""}</th>)}</tr></thead>
        <tbody>{rows.map(row => {
          const known = row.values.filter((value): value is number => value != null);
          const best = row.title === "综合评分" ? Math.max(...known) : Math.min(...known);
          return <tr key={row.title}><th>{row.title}</th>{row.values.map((value, i) =>
            <td key={selected[i].home.homeId} className={value === best ? "best" : ""}>{row.format(value, i)}{value === best && <small>最优</small>}</td>)}</tr>;
        })}</tbody>
      </table>
      <p className="compare-footnote">配套为直线距离。仅比较已有数值，并列最优同时标记。</p>
      <section className="viewing-planning" aria-label="看房安排">
        <header className="viewing-planning-head">
          <div>
            <h3>看房安排</h3>
            <p>工作地出发 · 已选 {selected.length} 个小区</p>
          </div>
          <div className="viewing-totals" aria-live="polite">
            <div><small>预计总步行</small><strong>{totalDuration}</strong></div>
            <div><small>总距离</small><strong>{totalDistance}</strong></div>
          </div>
        </header>
        <ol className="viewing-timeline">
          <li className="timeline-origin">
            <span className="timeline-mark" aria-hidden="true">起</span>
            <div className="timeline-body">
              <small>出发地</small>
              <strong>{start?.label ?? origin?.label ?? "工作地待确认"}</strong>
              {!start && <em className="timeline-missing">出发地坐标待核实</em>}
            </div>
          </li>
          {plannedStops.map((stop, index) => {
            const leg = plan?.legs[index];
            const location = homes.find(item => item.id === stop.id);
            const timeText = leg ? (leg.duration == null ? "步行时间待核实" : "步行约 " + Math.ceil(leg.duration / 60) + " 分钟")
              : "步行时间待核实";
            const distanceText = leg ? (leg.distance == null ? "距离待核实" : formatMeters(leg.distance)) : "距离待核实";
            const navUrl = location ? navigation[location.id] : undefined;
            return <li key={stop.id + "-" + index} className="timeline-stop">
              <div className="timeline-leg">
                <span>{timeText}</span><span>{distanceText}</span>
              </div>
              <span className="timeline-mark" aria-hidden="true">{index + 1}</span>
              <div className="timeline-body">
                <small>第 {index + 1} 站</small>
                <strong>{stop.label}</strong>
                {location && (navUrl
                  ? <a className="timeline-nav-link" href={navUrl} target="_blank" rel="noreferrer">高德导航 ↗</a>
                  : <button type="button" className="timeline-nav" disabled={busy || location.lng == null || location.lat == null}
                    onClick={() => void navigate(location)}>高德导航到本站</button>)}
                {!location && <em className="timeline-missing">站点坐标待核实</em>}
              </div>
            </li>;
          })}
        </ol>
        <div className="viewing-planning-actions">
          <button type="button" className="viewing-btn viewing-btn-primary" disabled={busy || !start || points.length !== selected.length}
            onClick={() => void makePlan()}>{busy ? "正在处理…" : plan ? "重新规划看房顺序" : "规划看房顺序"}</button>
          <button type="button" className="viewing-btn" disabled={points.length !== selected.length} onClick={showViewingMap}>本页查看看房地图</button>
          <button type="button" className="viewing-btn" disabled={busy || points.length !== selected.length} onClick={() => void makeMap()}>
            {busy && !mapUrl ? "正在处理…" : "生成高德分享链接"}
          </button>
          {mapUrl && <a className="viewing-map-link" href={mapUrl} target="_blank" rel="noreferrer">在高德地图打开 ↗</a>}
        </div>
        {notice && <p className="viewing-notice" role="status">{notice}</p>}
        {plan && <p className="viewing-plan-note" aria-live="polite">建议顺序：{plan.stops.map((stop, index) => `${index + 1}. ${stop.name}`).join(" → ")}</p>}
      </section>
    </dialog>
    <dialog className="viewing-map-dialog" ref={viewingMapRef} aria-label="站内看房地图">
      <header>
        <div><h2>看房地图</h2><p>工作地和已选小区 · {mapStatus === "ready" ? "地图已加载" : mapStatus === "error" || mapStatus === "not-configured" ? "地图暂不可用" : "正在加载地图"}</p></div>
        <button type="button" onClick={() => viewingMapRef.current?.close()}>关闭</button>
      </header>
      <div className="viewing-map-canvas">
        <AmapCanvas inset={0} scene={viewingScene} onPick={() => {}} onStatusChange={setMapStatus} hideNotice />
      </div>
      <footer className="viewing-map-footer">
        <div className="viewing-map-stops">
          {start && <span><b>起点</b>{start.label}</span>}
          {viewingStops.map((home, index) => <span key={home.id}><b>{index + 1}</b>{home.label}</span>)}
        </div>
        {plan
          ? <section className="viewing-map-plan"><strong>建议看房顺序 · 步行约 {Math.ceil(plan.totalDuration / 60)} 分钟</strong>
            <p role="status">{drawing ? "正在补查步行轨迹…" : viewingScene.routes.length < plan.legs.length
              ? "部分轨迹暂不可用，缺失路段仅标出站点。"
              : Object.keys(paths).length ? "高德 JS API 补充轨迹，时间和距离沿用 MCP 规划。" : "轨迹来自高德 MCP。"}</p>
            <ol>{plan.legs.map((leg, index) => <li key={index}>
              <span className="leg-swatch" style={{ backgroundColor: CANDIDATE_COLORS[index % CANDIDATE_COLORS.length] }} />
              {leg.from} → {leg.to}{leg.duration != null && ` · ${Math.ceil(leg.duration / 60)} 分钟`}
              {paths[index] ? " · JS API" : (leg.geometry?.length ?? 0) >= 2 ? " · MCP" : !drawing && " · 暂无轨迹"}
            </li>)}</ol>
          </section>
          : <p>地图标出工作地和已选小区。返回「看房安排」可规划看房顺序。</p>}
      </footer>
    </dialog>
  </>;
}
