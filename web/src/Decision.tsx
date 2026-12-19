import { UiIcon } from "./UiIcon";
import { useEffect, useState } from "react";
import { fetchAMapJsApiConfig } from "./api";
import { loadAMap, type AMapSdk } from "./amap";
import { calculateAMapEvidence } from "./amapRoutes";
import { residentialSearch, residentialPois, locationFromPoi, selectedWorkplace, PlaceSearchField, usePlaceSearch } from "./LocationPicker";
import { duration, verifiedRoute } from "./Results";
import { homeKey } from "./Neighborhood";
import { travelLabels, type TravelMode, type Evidence, type LocationRef, type Requirement } from "./types";

type Ranked = { index: number; status: "pass" | "over" | "unknown" };
const labels = { pass: "双方符合", over: "第二人超时", unknown: "待核实" };

export function PairPlanner({ showHome, origin, allHomes, addHomes, rules, homes, first, onSummary, onMapRoutes, onRanking }: {
  showHome: (id:string) => void;
  origin: LocationRef; allHomes: LocationRef[]; rules: Requirement[]; addHomes: (homes: LocationRef[]) => void;
  homes: LocationRef[]; first: Evidence[];
  onRanking: (ids: string[], busy: boolean, error: boolean) => void;
  onSummary: (summary: string) => void;
  onMapRoutes: (target: LocationRef | null, routes: Evidence[]) => void;
}) {
  const [sdk, setSdk] = useState<AMapSdk | null>(null);
  const [query, setQuery] = useState("");
  const [target, setTarget] = useState<LocationRef | null>(null);
  const [nearby, setNearby] = useState<LocationRef[] | null>(null);
  const [minutes, setMinutes] = useState(30);
  const [mode, setMode] = useState<TravelMode>("walking");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<"plan" | "report" | null>(null);
  const [message, setMessage] = useState("");
  const [routes, setRoutes] = useState(new Map<string, Evidence>());
  const [report, setReport] = useState<{key: string; rows: Ranked[]}>();
  const [retry, setRetry] = useState(0);
  const search = usePlaceSearch(sdk, undefined);
  useEffect(() => {
    onMapRoutes(target, [...routes.values()].filter(route => route.mode === mode));
  }, [onMapRoutes, routes, target, mode]);
  useEffect(() => {
    fetchAMapJsApiConfig().then(loadAMap).then(setSdk).catch(() => setMessage("地图暂未连接"));
  }, []);
  const keyOf = (home: LocationRef) => JSON.stringify([homeKey(home), target && homeKey(target), mode]);
  const missing = homes.filter(home => !routes.has(keyOf(home)));
  const data = homes.map(home => {
    const a = first.find(item => item.category === "commute" && item.homeId === home.id);
    const b = routes.get(keyOf(home));
    return { first: a && verifiedRoute(a) ? a.durationSec : null,
      second: b && verifiedRoute({...b, origin:home}) ? b.durationSec : null };
  });
  const key = JSON.stringify({ minutes, candidates: data });
  const ready = !!target?.entranceConfirmed && homes.length > 0 && !missing.length;
  useEffect(() => {
    if (!ready) return;
    setFailure(null);
    setMessage("");
    const controller = new AbortController();
    fetch("/api/v1/pair", { method: "POST", headers: {"Content-Type":"application/json"}, body: key, signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw Error();
        const rows = await response.json();
        if (!controller.signal.aborted) setReport({key, rows});
      }).catch(() => { if (!controller.signal.aborted) { setFailure("report"); setMessage("双人比较暂不可用，请重试。"); } });
    return () => controller.abort();
  }, [key, ready, retry]);
  const qualified = ready && report?.key === key ? report.rows.flatMap(({index, status}) => {
    const { first, second } = data[index];
    return status === "pass" && first != null && second != null
      ? [{ id: homes[index].id, label: homes[index].label, first, second, longest: Math.max(first, second), sum: first + second }] : [];
  }) : [];
  const unavailable = !!target && (failure === "plan" || (ready && failure === "report"));
  useEffect(() => {
    onRanking(qualified.map(row => row.id), busy || (ready && report?.key !== key && !unavailable), unavailable);
  }, [qualified, busy, ready, report?.key, key, unavailable, onRanking]);
  const [best, nextBest] = qualified;
  const shortest = [...qualified].sort((a,b) => a.sum - b.sum)[0];
  const gap = (row: typeof best) => Math.abs(row.first - row.second);
  const fairest = [...qualified].sort((a,b) => gap(a) - gap(b))[0];
  const additions = nearby?.filter(candidate => !allHomes.some(h => h.id === candidate.id))
    .slice(0, Math.min(3, 20 - allHomes.length));
  const facilities = rules.filter(r => r.category !== "commute").length;
  function discover() {
    if (busy || !target || !sdk || origin.lng == null || origin.lat == null || target.lng == null || target.lat == null) return;
    setBusy(true);
    setMessage("正在查找两地中点附近的住宅…");
    const city = origin.cityCode || target.cityCode || undefined;
    residentialSearch(sdk, city, (origin.lng + target.lng)/2, (origin.lat + target.lat)/2, (status, result) => {
      setBusy(false);
      if (status !== "complete" && status !== "no_data") {
        setMessage("检索失败，可重试或手动添加。");
        return;
      }
      const unique = new Map<string, LocationRef>();
      for (const poi of residentialPois(result.poiList?.pois ?? result.pois ?? [])) {
        const h = locationFromPoi(poi, city);
        if (h && h.id !== origin.id && h.id !== target.id && !unique.has(h.id)) unique.set(h.id, h);
      }
      setNearby([...unique.values()]);
      setMessage("");
    });
  }
  let summary = "";
  if (best) {
    const gap = Math.abs(best.first - best.second);
    summary = best.label + " · 第一人 " + duration(best.first) + "，第二人 " + duration(best.second) +
      (gap ? "，" + (best.first > best.second ? "第一人" : "第二人") + "多用 " + duration(gap) : "，两人用时相同") + "。";
    if (!nextBest) summary += "只有这一处双方达标，暂无其他可比较方案。";
    else if (best.longest < nextBest.longest) summary += "相比" + nextBest.label + "，较长一程从" +
      duration(nextBest.longest) + "缩短至" + duration(best.longest) + "，优先减轻通勤较久一方的负担。";
    else summary += "与" + nextBest.label + "的最长单程相同，" + (best.sum === nextBest.sum ?
      "总用时也相同，两处并列。" : "两人合计少用" + duration(nextBest.sum - best.sum) + "。");
  } else if (ready && report?.key === key) summary = "暂无双方都达标且路线完整的候选。";
  useEffect(() => { onSummary(summary); }, [summary, onSummary]);

  async function plan() {
    if (!target || busy) return;
    setFailure(null);
    setBusy(true);
    try {
      const result = await calculateAMapEvidence(missing, target, ["commute"], [], setMessage, mode);
      const next = new Map(routes);
      for (const home of missing) {
        const route = result.find(item => item.homeId === home.id);
        if (route) next.set(keyOf(home), route);
      }
      setRoutes(next);
      setMessage("");
    } catch { setFailure("plan"); setMessage("路线暂不可用，请重试。"); }
    finally { setBusy(false); }
  }

  return <section className="pair">
    <p>当前比较第一人入选的 {homes.length} 个小区，优先缩短两人中更长的通勤，用时相同时比较总时长。</p>
    {!target ? <PlaceSearchField title="第二工作地" query={query} setQuery={value => {setQuery(value); search.clear();}}
      search={search.search} loading={search.loading} results={search.results} error={search.error}
      buttonLabel="搜索第二工作地" onSelect={poi => {setTarget(selectedWorkplace(poi)); setRoutes(new Map()); search.clear();}} /> :
      <div className="advice"><strong>{target.label}</strong>
        <button disabled={busy} onClick={() => { setTarget(null); setNearby(null); setMessage(""); setRoutes(new Map()); }}>换第二工作地</button>
      </div>}
    {target && <div className="midpoint">
      {origin.cityCode && target.cityCode && origin.cityCode !== target.cityCode ? <p>两处工作地跨城市，请手动添加折中小区。</p> :
        allHomes.length >= 20 ? <p>候选已满 20 个，请先移除部分小区。</p> :
        !additions ? <button disabled={busy || !sdk} onClick={discover}>找两地中点附近小区 · 最多 1 次搜索</button> :
        additions.length ? <>
          <p>中点 5 公里内 · {additions.map(h => h.label + (h.entranceConfirmed ? "" : "（入口待确认）")).join("、")}</p>
          <button disabled={busy} onClick={() => addHomes([...allHomes,...additions])}>加入 {additions.length} 个并筛选第一人</button>
          <small>最多新增 {additions.length * facilities} 次配套检索、{additions.length * (1 + 3*facilities)} 条路线。第二人路线按需规划。</small>
        </> : <p>中点附近暂未发现更多候选，可手动添加。</p>}
      <small>地理中点仅用于找小区，实际折中以双方路线为准。</small>
    </div>}
    <div className="advice">
      <select aria-label="第二人出行方式" value={mode} onChange={e => setMode(e.target.value as TravelMode)}>
        {Object.entries(travelLabels).map(([key,label]) => <option value={key} key={key}>{label}</option>)}</select>
      <select aria-label="第二人时间上限" value={minutes} onChange={e => setMinutes(Number(e.target.value))}>
        {[15,30,45,60].map(m => <option key={m} value={m}>{m} 分钟</option>)}</select>
      {target?.entranceConfirmed && missing.length > 0 && <button disabled={busy} onClick={plan}>规划第二人路线（{missing.length} 条）</button>}
    </div>
    {target && !homes.length && <p>第一人暂无入选小区，可先放宽条件或补充中点候选。</p>}
    {message && <p role="status">{message}</p>}
    {ready && failure === "report" && <button onClick={() => {setMessage("");setRetry(r => r+1);}}>重试判定</button>}
    {best && <div className="pair-conclusions">
      <button type="button" className="pair-main-result" onClick={()=>showHome(best.id)}>
        <span className="pair-result-kicker">最长单程最短</span>
        <strong>{best.label}</strong>
        <b>{duration(best.longest)}</b>
      </button>
      <div className="pair-alt-results">
        <button type="button" onClick={()=>showHome(shortest.id)}>
          <span>两人合计最短</span><strong>{shortest.label}</strong><b>{duration(shortest.sum)}</b>
        </button>
        <button type="button" onClick={()=>showHome(fairest.id)}>
          <span>用时差最小</span><strong>{fairest.label}</strong><b>相差 {duration(gap(fairest))}</b>
        </button>
      </div>
    </div>}
    {(summary || (best && best.sum > shortest.sum)) && <details className="pair-why">
      <summary>为什么推荐它</summary>
      {summary && <p className="pair-explanation">{summary} 均衡度为较短用时占较长用时的比例，仅供参考。</p>}
      {best && best.sum > shortest.sum && <p className="pair-tradeoff">选择折中方案，两人合计多用 {duration(best.sum-shortest.sum)}，较长一程节省 {duration(shortest.longest-best.longest)}。</p>}
    </details>}
    {ready && report?.key === key && <div className="pair-details">
      <h4>逐个小区对比</h4>
      {report.rows.map(({index, status}) => {
        const first = data[index].first;
        const second = data[index].second;
        const difference = first == null || second == null ? null : Math.abs(first - second);
        const longest = first == null || second == null ? null : Math.max(first, second);
        const balance = difference == null || longest == null ? null : longest === 0 ? 100 : Math.round((1 - difference / longest) * 100);
        return <p className="pair-result" key={homes[index].id}>
          <strong>{homes[index].label} · {labels[status]}</strong>
          <span>第一人 {duration(first)}</span><span>第二人 {duration(second)}</span>
          <span>通勤差距 {difference == null ? "待核实" : duration(difference)}</span>
          <span>均衡度 {balance == null ? "待核实" : `${balance}%`}</span>
        </p>;
      })}
    </div>}
    {ready && homes.some(h => routes.get(keyOf(h))?.errorCode) && <button onClick={() => setRoutes(new Map([...routes].filter(([,r]) => !r.errorCode)))}>重新选择失败路线</button>}
  </section>;
}

export type Plan = { rules: Requirement[]; mode: TravelMode; weight: number };
const favoritesKey = "livemap.favorites.v1";

function readFavorites(): Plan[] {
  try {
    const plans = JSON.parse(localStorage.getItem(favoritesKey) || "[]");
    return plans.filter((p: Plan) => Object.hasOwn(travelLabels,p.mode) &&
      Number.isInteger(p.weight) && p.weight >= 10 && p.weight <= 90 &&
      p.rules[0].category === "commute" && p.rules.length <= 5 &&
      new Set(p.rules.map(r => r.category)).size === p.rules.length &&
      p.rules.every(r => ["commute","park","market","supermarket","subway"].includes(r.category) &&
        typeof r.id === "string" && typeof r.required === "boolean" &&
        ["durationSec","distanceM"].includes(r.metric) && Number.isInteger(r.maxValue) &&
        r.maxValue > 0 && r.maxValue <= (r.metric === "durationSec" ? 7200 : 5000))).slice(0,8);
  } catch { return []; }
}

export function PlanHistory({ plan, restore, describe }: {
  plan: Plan; restore: (value: Plan) => void; describe: (r: Requirement, mode: TravelMode) => string;
}) {
  const [history, setHistory] = useState<Plan[]>([]);
  const [saved, setSaved] = useState<Plan[]>(readFavorites);
  const [storageError, setStorageError] = useState(false);
  function save(next: Plan[]) {
    setSaved(next);
    try {
      if (next.length) localStorage.setItem(favoritesKey, JSON.stringify(next));
      else localStorage.removeItem(favoritesKey);
      setStorageError(false);
    } catch { setStorageError(true); }
  }
  const key = JSON.stringify(plan);
  const add = (list: Plan[]) => [plan, ...list.filter(p => JSON.stringify(p) !== key)].slice(0, 8);
  useEffect(() => {
    const timer = window.setTimeout(() => setHistory(add), 650);
    return () => window.clearTimeout(timer);
  }, [key]);
  const active = saved.some(p => JSON.stringify(p) === key);
  return <details className="quick-input decision tool-card">
    <summary>收藏与历史方案</summary>
    <p>收藏保存在本机浏览器，历史仅本页有效。最多各 8 组，不保存地址。恢复时新增配套或切换通勤方式会重新规划。</p>
    <button onClick={() => save(active ? saved.filter(p => JSON.stringify(p) !== key) : add(saved))}> {active ? "取消收藏" : "收藏当前方案"}</button>
    <button onClick={() => {setHistory([]);save([]);}}>清空记录</button>
    {storageError && <p role="alert">本机存储不可用，修改仅本页有效。</p>}
    {[...saved, ...history.filter(p => !saved.some(s => JSON.stringify(s) === JSON.stringify(p)))].map(p =>
      <p key={JSON.stringify(p)}>{saved.includes(p) && <UiIcon name="star" />}{p.rules.map(r => describe(r,p.mode)).join(" · ")} · 通勤权重 {p.weight}%
        {JSON.stringify(p) === key ? "（当前）" : <button onClick={() => restore(p)}>恢复方案</button>}</p>)}
  </details>;
}
