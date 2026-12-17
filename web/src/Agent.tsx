import { UiIcon } from "./UiIcon";
import { useState } from "react";
import type { ComparisonResponse, Evidence, HomeResult, Requirement, TravelMode } from "./types";
import { travelLabels } from "./types";
import { duration, type Order, type useScores } from "./Results";
import type { MapSelection } from "./mapScene";
import "./agent.css";

type Scores = ReturnType<typeof useScores>;
type Metric = { rank: number; seconds: number | null; total: number | null };
export function measurements(items: HomeResult[], scores: Scores) {
  const values = new Map<string, Metric>();
  for (const home of items) {
    const s = scores.get(home.homeId);
    if (s?.verified) values.set(home.homeId, { rank: values.size + 1, seconds: s.seconds, total: s.total });
  }
  return values;
}

export interface Baseline {
  label: string; values: Map<string, Metric>; travel: TravelMode; weight: number;
  order: Order; requirements: Requirement[]; comparison: ComparisonResponse;
  evidence: Evidence[]; selection: MapSelection; group: HomeResult["status"] | null;
  pair: boolean;
}

export function Delta({ before, after }: { before?: Metric; after?: Metric }) {
  if (!after || !before) return null;
  const rank = before.rank - after.rank;
  const seconds = after.seconds != null && before.seconds != null ? after.seconds - before.seconds : null;
  const score = after.total != null && before.total != null ? after.total - before.total : null;
  if (!rank && !seconds && !score) return null;
  return <span className="agent-deltas">
    {seconds != null && seconds !== 0 && <b data-gain={seconds < 0}>通勤 {seconds < 0 ? "−" : "+"}{Math.floor(Math.abs(seconds) / 60) || ""}{Math.abs(seconds) >= 60 && "分"}{Math.abs(seconds) % 60 ? Math.abs(seconds) % 60 + "秒" : ""}</b>}
    {score != null && score !== 0 && <b data-gain={score > 0}>综合分 {score > 0 && "+"}{score}</b>}
    {!!rank && <b data-gain={rank > 0}>排名 {rank > 0 ? "↑" : "↓"}{Math.abs(rank)}</b>}
  </span>;
}

type Phase = "wait" | "busy" | "done" | "warn";
type Step = [string, Phase, string];
export function Trace(p: {
  mobile: boolean; parsing: boolean; rejected: boolean; constraints: number;
  routes: Evidence[]; planning: boolean; evaluating: boolean; error: boolean; progress: string;
  poi: { done: number; pending: number; failed: number }; retry: () => void;
  ready: boolean; eligible: number; pairBusy: boolean; pairError: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const { done, pending, failed } = p.poi;
  const valid = p.routes.filter(r => r.source === "amap" && !r.errorCode && r.durationSec != null);
  const lost = p.routes.length - valid.length;
  const busy = p.planning || p.pairBusy;
  const steps: Step[] = [
    ["理解你的条件", p.parsing ? "busy" : p.rejected ? "warn" : "done",
      p.parsing ? "理解中" : p.rejected ? "请核对输入" : p.constraints + " 项条件"],
    ["计算真实路线", busy ? "busy" : lost || p.pairError || (p.error && !p.routes.length) ? "warn" : valid.length ? "done" : "wait",
      busy ? (p.pairBusy ? "双人推演中" : p.progress) : p.pairError ? "双人待重试" : lost ? lost + " 条待补" :
        valid.length ? new Set(valid.filter(r => r.category === "commute").map(r => r.homeId)).size + " 个小区" : p.error ? "请重试" : "等待选点"],
    ["查看周边配套", pending ? "busy" : failed ? "warn" : done ? "done" : "wait",
      pending ? done + "/" + (done + pending + failed) + " 项" : failed ? failed + " 项暂缺" : done ? done + " 项已查" : "按需查询"],
    ["选出更合适的", p.error ? "warn" : p.evaluating || pending || busy ? "busy" : !p.ready ? "wait" : p.eligible ? "done" : "warn",
      p.error ? "待重试" : p.evaluating || busy ? "重算中" : pending ? "暂排" : !p.ready ? "等待证据" :
        p.eligible ? p.eligible + " 个可比" : "暂无达标项"],
  ];
  const active = steps.find(s => s[1] === "busy") ?? steps.find(s => s[1] === "warn") ?? steps[3];
  const open = !p.mobile || expanded;
  return <section className="agent-trace" aria-label="AI 选房过程">
    {p.mobile ? <button aria-expanded={open} onClick={() => setExpanded(!expanded)}>
      <UiIcon name="spark" /> AI 已帮你比过 · {active[0]} <span>{active[2]} <UiIcon name="down" /></span>
    </button> : <strong><UiIcon name="spark" /> AI 是怎么选的</strong>}
    {open && <ol>{steps.map(([name, phase, info], index) =>
      <li key={name} data-phase={phase}><i>{phase === "done" ? <UiIcon name="check" /> : phase === "warn" ? "!" : phase === "busy" ? "…" : index+1}</i>
        {name}<small title={info}>{info}</small></li>)}</ol>}
    {!!failed && !pending && <button className="poi-retry" onClick={p.retry}>补查暂缺配套 · {failed} 项</button>}
  </section>;
}

export type Intent = "travel" | "weight" | "pair";
export function Conclusion(p: {
  items: HomeResult[]; order: Order; weight: number; mode: TravelMode;
  partner?: Evidence[]; pair: boolean; paired: boolean; previous: Baseline | null; undo: () => void;
  run: (intent: Intent, label: string) => void; values: Map<string, Metric>;
}) {
  const best = p.items.find(home => p.values.has(home.homeId));
  const metric = best && p.values.get(best.homeId);
  const runner = p.items.find(home => p.values.get(home.homeId)?.rank === 2);
  const second = runner && p.values.get(runner.homeId);
  const advantage = !p.pair && metric && second && p.order === "综合评分" &&
    metric.total != null && second.total != null ? metric.total - second.total : null;
  const partner = p.pair && best ? p.partner?.find(item => item.homeId === best.homeId) : undefined;
  const change = p.mode === "riding" ? "walking" : "riding";
  const chips: [Intent, string][] = [["travel", "改用" + travelLabels[change]],
    ["weight", p.weight > 30 ? "更看重配套" : "重通勤"]];
  if (!p.pair && p.values.size) chips.push(["pair", p.paired ? "双人折中" : "和同伴一起选"]);
  return <section className="agent-conclusion" aria-label="AI 决策建议">
    <strong>{best && metric ? <>{p.pair ? "双人折中" : p.order} · {best.label}</> : "暂无可核实的达标方案"}</strong>
    {best && metric && <p>{partner ? "甲 " : "首选通勤 "}{duration(metric.seconds)}{partner && " · 乙 " + duration(partner.durationSec)}{metric.total != null ? " · 综合 " + metric.total + " 分" : " · 配套待补齐"}
      {" · "}{p.values.size} 个可比</p>}
    {best && !partner && metric?.total == null && p.order === "综合评分" && <p>评分证据不足，暂按通勤用时比较。</p>}
    {runner && advantage != null && advantage > 0 && <p>比{runner.label}高 {advantage} 分，通勤权重 {p.weight}%。</p>}
    {p.previous && <div className="agent-baseline">
      <span>{p.previous.label}</span>
      {best && !p.previous.values.has(best.homeId) && <b>新入选</b>}
      {p.values.size !== p.previous.values.size && <span>可比 {p.previous.values.size} → {p.values.size}</span>}
      {best && <Delta before={p.previous.values.get(best.homeId)} after={metric} />}
      <button onClick={p.undo}>撤回推演</button>
    </div>}
    <div className="agent-chips">{chips.map(([action,label]) =>
      <button key={action} onClick={() => p.run(action,label)}>{label}</button>)}</div>
  </section>;
}
