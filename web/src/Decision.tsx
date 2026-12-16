import { useEffect, useState } from "react";
import { fetchAMapJsApiConfig } from "./api";
import { loadAMap, type AMapSdk } from "./amap";
import { calculateAMapEvidence } from "./amapRoutes";
import { locationFromPoi, PlaceSearchField, usePlaceSearch } from "./LocationPicker";
import { duration } from "./Results";
import { homeKey } from "./Neighborhood";
import type { Evidence, LocationRef, Requirement } from "./types";

type Ranked = { index: number; status: "pass" | "over" | "unknown" };
const labels = { pass: "双方符合", over: "第二人超时", unknown: "待核实" };

export function PairPlanner({ homes, first, onMapRoutes }: {
  homes: LocationRef[]; first: Evidence[];
  onMapRoutes: (target: LocationRef | null, routes: Evidence[]) => void;
}) {
  const [sdk, setSdk] = useState<AMapSdk | null>(null);
  const [query, setQuery] = useState("");
  const [target, setTarget] = useState<LocationRef | null>(null);
  const [minutes, setMinutes] = useState(30);
  const [walking, setWalking] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [routes, setRoutes] = useState(new Map<string, Evidence>());
  const [report, setReport] = useState<{key: string; rows: Ranked[]}>();
  const [retry, setRetry] = useState(0);
  const search = usePlaceSearch(sdk, undefined);
  useEffect(() => {
    onMapRoutes(target, [...routes.values()].filter(route => route.mode === (walking ? "walking" : "transit")));
  }, [onMapRoutes, routes, target, walking]);
  useEffect(() => {
    fetchAMapJsApiConfig().then(loadAMap).then(setSdk).catch(() => setMessage("地图暂未连接"));
  }, []);
  const keyOf = (home: LocationRef) => JSON.stringify([homeKey(home), target && homeKey(target), walking]);
  const missing = homes.filter(home => !routes.has(keyOf(home)));
  const data = homes.map(home => {
    const a = first.find(item => item.category === "commute" && item.homeId === home.id);
    const b = routes.get(keyOf(home));
    return { first: a && !a.errorCode && a.origin.entranceConfirmed && a.destination.entranceConfirmed ? a.durationSec : null,
      second: b && !b.errorCode && home.entranceConfirmed && target?.entranceConfirmed ? b.durationSec : null };
  });
  const key = JSON.stringify({ minutes, candidates: data });
  const ready = !!target?.entranceConfirmed && homes.length > 0 && !missing.length;
  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    fetch("/api/v1/pair", { method: "POST", headers: {"Content-Type":"application/json"}, body: key, signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw Error();
        const rows = await response.json();
        if (!controller.signal.aborted) setReport({key, rows});
      }).catch(() => { if (!controller.signal.aborted) setMessage("双人比较暂不可用，请重试。"); });
    return () => controller.abort();
  }, [key, ready, retry]);
  async function plan() {
    if (!target || busy) return;
    setBusy(true);
    try {
      const result = await calculateAMapEvidence(missing, target, ["commute"], [], setMessage, walking);
      const next = new Map(routes);
      for (const home of missing) {
        const route = result.find(item => item.homeId === home.id);
        if (route) next.set(keyOf(home), route);
      }
      setRoutes(next);
      setMessage("");
    } catch { setMessage("路线查询失败，请重试。"); }
    finally { setBusy(false); }
  }
  if (!homes.length) return <p>请先取得第一人符合条件的小区。</p>;
  return <section className="pair">
    <p>仅比较第一人入选的 {homes.length} 个小区，优先缩短两人中更长的通勤，用时相同时比较总时长。</p>
    {!target ? <PlaceSearchField title="第二工作地" query={query} setQuery={value => {setQuery(value); search.clear();}}
      search={search.search} loading={search.loading} results={search.results} error={search.error}
      buttonLabel="搜索第二工作地" onSelect={poi => {setTarget(locationFromPoi(poi, undefined)); setRoutes(new Map()); search.clear();}} /> :
      <div className="advice"><strong>{target.label}</strong>
        <button disabled={busy} onClick={() => { setTarget(null); setRoutes(new Map()); }}>换第二工作地</button>
        {!target.entranceConfirmed && <button onClick={() => setTarget({...target, entranceConfirmed:true})}>确认第二人终点</button>}
      </div>}
    <div className="advice">
      <select aria-label="第二人出行方式" value={walking ? "步行" : "公交"} onChange={e => setWalking(e.target.value === "步行")}>
        <option>步行</option><option>公交</option></select>
      <select aria-label="第二人时间上限" value={minutes} onChange={e => setMinutes(Number(e.target.value))}>
        {[15,30,45,60].map(m => <option key={m} value={m}>{m} 分钟</option>)}</select>
      {target?.entranceConfirmed && missing.length > 0 && <button disabled={busy} onClick={plan}>规划第二人路线（{missing.length} 条）</button>}
    </div>
    {message && <p role="status">{message}</p>}
    {ready && message.includes("比较暂不可用") && <button onClick={() => {setMessage("");setRetry(r => r+1);}}>重试判定</button>}
    {ready && report?.key === key && report.rows.map(({index, status}) => {
      const first = data[index].first;
      const second = data[index].second;
      const difference = first == null || second == null ? null : Math.abs(first - second);
      const longest = Math.max(first ?? 0, second ?? 0);
      const balance = difference == null ? null : longest === 0 ? 100 : Math.round((1 - difference / longest) * 100);
      return <p className="pair-result" key={homes[index].id}>
        <strong>{homes[index].label} · {labels[status]}</strong>
        <span>第一人 {duration(first)}</span><span>第二人 {duration(second)}</span>
        <span>通勤差距 {difference == null ? "待核实" : duration(difference)}</span>
        <span>均衡度 {balance == null ? "待核实" : `${balance}%`}</span>
      </p>;
    })}
    {ready && homes.some(h => routes.get(keyOf(h))?.errorCode) && <button onClick={() => setRoutes(new Map([...routes].filter(([,r]) => !r.errorCode)))}>重新选择失败路线</button>}
  </section>;
}

export type Plan = { rules: Requirement[]; walking: boolean; weight: number };
export function PlanHistory({ plan, restore, describe }: {
  plan: Plan; restore: (value: Plan) => void; describe: (r: Requirement, walk: boolean) => string;
}) {
  const [history, setHistory] = useState<Plan[]>([]);
  const [saved, setSaved] = useState<Plan[]>([]);
  const key = JSON.stringify(plan);
  const add = (list: Plan[]) => [plan, ...list.filter(p => JSON.stringify(p) !== key)].slice(0, 8);
  useEffect(() => {
    const timer = window.setTimeout(() => setHistory(add), 650);
    return () => window.clearTimeout(timer);
  }, [key]);
  const active = saved.some(p => JSON.stringify(p) === key);
  return <details className="quick-input decision">
    <summary>收藏与历史方案 · 本页有效</summary>
    <p>仅保留筛选条件和评分权重，不保存地址。恢复时新增配套或切换通勤方式会重新规划。</p>
    <button onClick={() => setSaved(active ? saved.filter(p => JSON.stringify(p) !== key) : add)}> {active ? "取消收藏" : "收藏当前方案"}</button>
    <button onClick={() => {setHistory([]);setSaved([]);}}>清空记录</button>
    {[...saved, ...history.filter(p => !saved.some(s => JSON.stringify(s) === JSON.stringify(p)))].map(p =>
      <p key={JSON.stringify(p)}>{saved.includes(p) && "★ "}{p.rules.map(r => describe(r,p.walking)).join(" · ")} · 通勤权重 {p.weight}%
        {JSON.stringify(p) === key ? "（当前）" : <button onClick={() => restore(p)}>恢复方案</button>}</p>)}
  </details>;
}
