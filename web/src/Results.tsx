import { useEffect, useReducer, useRef } from "react";
import { nearbyServices, NeighborhoodSession, serviceTypes } from "./amapRoutes";
import { homeKey } from "./Neighborhood";
import { places, type ComparisonResponse, type HomeResult, type LocationRef, type Requirement } from "./types";
import "./results.css";
import { candidateLabel } from "./mapScene";

const categories = serviceTypes.filter(type => Object.values(places).includes(type.name));
export type Order = "综合评分" | "通勤最短" | "配套最全";

export function useScores(homes: LocationRef[], sessions: Map<string, NeighborhoodSession>, comparison: ComparisonResponse | null,
  targets: string[], weight = 60) {
  const [, refresh] = useReducer(n => n + 1, 0);
  const key = JSON.stringify(targets);
  useEffect(() => {
    if (!targets.length) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(async () => {
      for (const id of targets) {
        if (signal.aborted) break;
        const home = homes.find(item => item.id === id);
        if (!home) continue;
        const session = sessions.get(homeKey(home)) ?? new NeighborhoodSession();
        sessions.set(homeKey(home), session);
        await nearbyServices(home, session, signal, () => { if (!signal.aborted) refresh(); }, categories);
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
    const seconds = route?.errorCode ? null : route?.durationSec ?? null;
    const commute = seconds == null ? null : Math.max(0, 60 - Math.ceil(seconds / 60));
    const amenities = categories.map(type => {
      const result = session?.results.get(type);
      const nearest = result?.results[0];
      const meters = nearest?.distance ?? null;
      return { label: type.name, name: nearest?.location.label, meters,
        missing: !result || result.failed || (!!nearest && meters == null),
        text: !result ? (idle ? "未查询" : "查询中…") : result.failed ? "查询失败" : !nearest ? "未搜到" : meters == null ? "待核实" : meters + " m" };
    });
    const pending = categories.some(type => !session?.results.has(type));
    const count = amenities.some(item => item.missing) ? null :
      amenities.filter(item => item.meters != null && item.meters <= 800).length;
    const life = count == null ? null : Math.min(40, count * 15);
    const travelPoints = commute == null ? null : Math.round(commute * weight / 60);
    const lifePoints = life == null ? null : Math.round(life * (100 - weight) / 40);
    const total = travelPoints == null || lifePoints == null ? null : travelPoints + lifePoints;
    return [home.homeId, { home, seconds, meters: route?.errorCode ? null : route?.distanceM ?? null,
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

export function ResultList({ items, scores, walking, picks, toggle, showMap, comparison, rules, lookup, selectedHome }: {
  selectedHome: string;
  lookup: (id: string) => void;
  items: HomeResult[]; scores: Scores; walking: boolean; picks: string[];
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
        {s.idle ? <button onClick={() => lookup(home.homeId)}>查配套与评分</button> : <details className="score-details">
          <summary><b>{s.total ?? (s.pending ? "计算中" : "待核实")}</b>{s.total != null && " 分"} <span>为什么是这个分</span></summary>
          <div>
            <p>通勤分 <b>{s.commute ?? "待核实"} / 60</b>　每分钟扣 1 分，不足一分钟向上取整，最低 0 分。</p>
            <p>配套分 <b>{s.life ?? "待核实"} / 40</b>　直线 800 米内{ s.count == null ? "的配套尚未核实" : "有 " + s.count + " 类配套"}，每类 15 分，最多 40 分。</p>
            <p>按比例换算后分别四舍五入，通勤 {s.travelPoints ?? "待查"} / {s.weight}，配套 {s.lifePoints ?? "待查"} / {100 - s.weight}。</p>
            <p>两项相加，仅供选房参考。未确认入口的路线按地图点位估算。</p>
          </div>
        </details>}
      </div>
      <p className="commute-data">{walking ? "步行" : "公交"}通勤 <strong>{duration(s.seconds)}</strong> · {s.meters == null ? "距离待核实" : s.meters + " 米"}</p>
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
        <div key={item.label} title={item.name}><span>{item.label}</span><b>{item.text}</b></div>)}</div>
      <footer><small>高德 · 直线 1 公里内</small>
        <button onClick={event => { event.stopPropagation(); showMap(home.homeId); }}>地图与路线</button>
        <button aria-pressed={chosen} disabled={!chosen && picks.length >= 3}
          onClick={() => toggle(home.homeId)}>{chosen ? "已加入 ✓" : picks.length >= 3 ? "已满 3 个" : "加入对比"}</button>
      </footer>
    </article>;
  })}</div>;
}

export function CompareBar({ picks, scores, toggle }: {
  picks: string[]; scores: Scores; toggle: (id: string) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const selected = picks.flatMap(id => scores.has(id) ? [scores.get(id)!] : []);
  if (!selected.length) return null;
  const rows = [
    { title: "通勤时间", values: selected.map(s => s.seconds), format: duration },
    ...categories.map((type, i) => ({ title: type.name, values: selected.map(s => s.amenities[i].meters),
      format: (_: number | null, index: number) => selected[index].amenities[i].text })),
    { title: "综合评分", values: selected.map(s => s.total), format: (v: number | null) => v == null ? "待核实" : v + " 分" },
  ];
  return <>
    <div className="compare-bar">
      <strong>对比 {selected.length}/3</strong>
      <div>{selected.map(({ home }) => <button key={home.homeId} aria-label={"移出对比 " + home.label}
        onClick={() => toggle(home.homeId)}><span>{home.label}</span> ×</button>)}</div>
      <button disabled={selected.length < 2} onClick={() => ref.current?.showModal()}>{selected.length < 2 ? "再选一个" : "并排对比"}</button>
    </div>
    <dialog className="compare-dialog" ref={ref} aria-label="小区并排对比">
      <header><h2>小区对比</h2><button onClick={() => ref.current?.close()}>关闭</button></header>
      <table><thead><tr><th>对比项</th>{selected.map(({home}) =>
        <th key={home.homeId}>{home.label}{home.status === "not_met" ? "（不符合）" : home.status === "needs_review" ? "（待核实）" : ""}</th>)}</tr></thead>
        <tbody>{rows.map(row => {
          const known = row.values.filter((value): value is number => value != null);
          const best = row.title === "综合评分" ? Math.max(...known) : Math.min(...known);
          return <tr key={row.title}><th>{row.title}</th>{row.values.map((value, i) =>
            <td key={selected[i].home.homeId} className={value === best ? "best" : ""}>{row.format(value, i)}{value === best && <small>最优</small>}</td>)}</tr>;
        })}</tbody>
      </table>
      <p>配套为直线距离。仅比较已有数值，并列最优同时标记。</p>
    </dialog>
  </>;
}

export function Relaxation({ comparison, rules, count, apply }: {
  comparison: ComparisonResponse; rules: Requirement[]; count: number; apply: (rules: Requirement[]) => void;
}) {
  if (count >= 3 || !rules.some(rule => rule.required)) return null;
  const commute = rules[0];
  const canExtend = commute.required && commute.metric === "durationSec" && commute.maxValue < 2700;
  const canDrop = rules.slice(1).some(rule => rule.required);
  const failed = rules.filter(r => r.required && comparison.verdicts.some(v => v.requirementId === r.id && v.status === "fail"));
  function gain(extend: boolean, drop: boolean) {
    return comparison.homes.filter(home => home.status !== "meets_requirements" && rules.every(rule => {
      if (!rule.required || (drop && rule.category !== "commute")) return true;
      const verdict = comparison.verdicts.find(v => v.homeId === home.homeId && v.requirementId === rule.id);
      if (verdict?.status === "pass") return true;
      if (!extend || rule.category !== "commute" || verdict?.status !== "fail") return false;
      const route = comparison.evidence.find(e => e.homeId === home.homeId && e.category === "commute");
      return route?.durationSec != null && route.durationSec <= 2700;
    })).length;
  }
  const options = [
    { label: "放宽到 45 分钟", extend: true, drop: false, available: canExtend },
    { label: "取消配套要求", extend: false, drop: true, available: canDrop },
    { label: "同时放宽两项", extend: true, drop: true, available: canDrop && canExtend },
  ].filter(o => o.available).map(o => ({ ...o, extra: gain(o.extend, o.drop) }));
  return <aside className="relaxation">
    <strong>{count ? "仅 " + count + " 个小区符合条件" : "没有符合全部条件的小区"}</strong>
    <p>{failed.length ? failed.map(r => r.category === "commute" ? (r.metric === "distanceM" ? "步行通勤距离" : "通勤时间") : places[r.category]).join("、") + "超出上限。" : "路线或入口信息待核实。"}
      {options.length ? "以下增量仅统计已分析的小区。" : "请修改条件或核实路线。"}</p>
    {options.filter(o => !o.extend || !o.drop || o.extra > Math.max(...options.slice(0, 2).map(item => item.extra))).map(o =>
      <button key={o.label} onClick={() => apply(rules.map(r => r.category === "commute"
        ? (o.extend ? { ...r, maxValue: 2700 } : r) : o.drop ? { ...r, required: false } : r))}>
        {o.label} · 多 {o.extra} 个
      </button>)}
  </aside>;
}
