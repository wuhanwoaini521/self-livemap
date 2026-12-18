import { memoJob, record } from "./usage";
import { useEffect, useRef, useState } from "react";
import { places, type TravelMode, type Category, type Facility, type Requirement, type HomeResult, type ComparisonResponse } from "./types";
import { duration, verifiedRoute, type useScores } from "./Results";

const priorities = { ...places, commute: "通勤最短", amenities: "配套最全", score: "综合评分" };
type Focus = keyof typeof priorities;
type Proposal = {
  workplace?: string | null;
  preferences?: Facility[];
  customPreferences?: string[];
  mode: TravelMode | null;
  focus: Focus;
  changes: { category: Category; unit: "minute" | "meter"; value: number; required: boolean }[];
  unsupported: boolean;
};

export function useAdvisor() {
  const [enabled, setEnabled] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [focus, setFocus] = useState<Focus | null>(null);
  const [preferences, setPreferences] = useState<Facility[]>([]);
  const [customPreferences, setCustomPreferences] = useState<string[]>([]);
  const request = useRef<AbortController | null>(null);
  const session = useRef("");
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/v1/ai/status", { signal: controller.signal })
      .then(async response => { if (response.ok) setEnabled((await response.json()).enabled === true); }).catch(() => {});
    return () => { controller.abort(); request.current?.abort(); };
  }, []);

  function clear(reset = false) {
    request.current?.abort();
    setProposal(null);
    setBusy(false);
    setMessage("");
    if (reset) { setFocus(null); setPreferences([]); setCustomPreferences([]); session.current = ""; }
  }

  async function ask(text: string, requirements: Requirement[], mode: TravelMode) {
    clear();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    try {
      session.current ||= crypto.randomUUID();
      const current = requirements.map(({ category, required, metric, maxValue }) => ({
        category, required, unit: metric === "durationSec" ? "minute" : "meter",
        value: metric === "durationSec" ? maxValue / 60 : maxValue,
      }));
      record("ai");
      const response = await fetch("/api/v1/ai/interpret", {
        method: "POST", signal: controller.signal, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, current, session: session.current, focus: focus ?? "score", mode }),
      });
      if (controller.signal.aborted) return;
      if (!response.ok) {
        setUnavailable(true);
        setMessage(response.status === 429 ? "请求繁忙或额度不足，请稍后再试。" :
          response.status === 400 ? "模型请求被拒绝，请检查 AI_MODEL 是否在当前服务的模型清单内。" :
          [401, 403].includes(response.status) ? "模型鉴权失败，请检查后端密钥和访问权限。" :
          "AI 未返回有效建议，请调整描述或使用本地识别。");
        return;
      }
      const answer: Proposal = await response.json();
      if (!controller.signal.aborted) { setUnavailable(false); setProposal(answer); }
    } catch {
      if (!controller.signal.aborted) { setUnavailable(true); setMessage("AI 暂时无法连接，可继续使用本地识别。"); }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const rules: Requirement[] = proposal?.changes.map(item => ({
    id: item.category + "-limit", category: item.category, required: item.required,
    metric: item.unit === "minute" ? "durationSec" : "distanceM",
    maxValue: item.unit === "minute" ? item.value * 60 : item.value,
  })) ?? [];
  const walk = proposal?.mode ?? undefined;
  const proposed = proposal?.preferences ?? [];
  const proposedCustom = proposal?.customPreferences ?? [];
  const unsupported = proposal?.unsupported && !proposal.workplace && !proposed.length && !proposedCustom.length && !rules.length && walk === undefined && proposal.focus === (focus ?? "score");
  return { enabled, ready: enabled && !unavailable && !busy, busy, message, clear, ask, proposal, focus, rules, walk, unsupported, preferences, proposed, customPreferences, proposedCustom,
    priority: proposal && priorities[proposal.focus],
    confirm() {
      if (proposal) {
        setFocus(proposal.focus);
        if (proposed.length || proposal.focus !== focus) setPreferences(proposed);
        setCustomPreferences(proposedCustom);
      }
      clear();
    } };
}

type Scores = ReturnType<typeof useScores>;

const topics = { commute:"通勤体验", coverage:"日常配套", verify:"现场核实", balance:"双人分工" };
type Reading = { priority: keyof typeof topics; advice: string };
const readOnce = memoJob<Reading>(() => true, 30 * 60_000, "savedAI");

function Interpretation({ payload, names }: {payload: string; names: string}) {
  const [reading, setReading] = useState<Reading>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function explain() {
    setBusy(true);
    setError("");
    try {
      setReading(await readOnce(payload, async () => {
        record("ai");
        const response = await fetch("/api/v1/ai/explain", {
          method:"POST", headers:{"Content-Type":"application/json"}, signal:AbortSignal.timeout(35000),
          body:JSON.stringify({...JSON.parse(payload), session:crypto.randomUUID()}),
        });
        if (!response.ok) throw Error(response.status === 429 ? "额度不足或请求繁忙" : "暂时无法解读");
        return response.json();
      }));
    } catch (e) { setError((e instanceof Error ? e.message : "连接失败") + "，仍可查看上方规划指标。"); }
    finally { setBusy(false); }
  }
  return <div className="reading">
    {reading ? <><strong>AI 建议 · {topics[reading.priority]}</strong><p>{reading.advice}</p></> :
      <><button disabled={busy} onClick={explain}>{busy ? "正在分析取舍…" : error ? "重试解读" : "AI 解读选房取舍"}</button>
      <small>仅发送匿名相对指标和偏好，不查询地图。</small></>}
    {error && <p role="alert">{error}</p>}
    {reading && <small>针对{names}的看房建议，现场情况请实地核实。</small>}
  </div>;
}

export function Recommendation({ items, scores, focus, preferences, commute, aiMode }: {
  aiMode?: TravelMode;
  preferences: Facility[]; commute: Requirement;
  items: HomeResult[]; scores: Scores; focus: Focus | null;
}) {
  const eligible = items.flatMap(home => {
    const score = scores.get(home.homeId);
    return score?.verified && (home.status === "meets_requirements" || home.status === "comparison_only")
      ? [score] : [];
  });
  const wanted = preferences.map(key => places[key]);
  const hasPreferences = wanted.length > 0;
  const metric = hasPreferences ? "amenities" : focus ?? (eligible.length && eligible.every(s => s.total != null) ? "score" : "commute");
  const choices = eligible.flatMap(s => {
    const nearby = s.amenities.filter(a => wanted.includes(a.label));
    const complete = nearby.every(a => !a.missing);
    const value = hasPreferences ? (complete ? nearby.filter(a => a.meters != null && a.meters <= 800).length : null)
      : metric === "commute" ? s.seconds : metric === "score" ? s.total :
      metric === "amenities" ? s.count : s.amenities.find(a => a.label === places[metric])?.meters;
    if (s.seconds == null) return [];
    const actual = commute.metric === "durationSec" ? s.seconds : s.meters;
    const within = actual == null ? null : actual <= commute.maxValue;
    const description = hasPreferences ? nearby.map(a => a.label + " " + a.text).join(" · ") :
      value == null ? "配套待补查" : metric === "commute" ? duration(value) : metric === "score" ? value + " 分" :
      metric === "amenities" ? "800 米内 " + value + " 类" : "直线 " + value + " 米";
    return [{ label: s.home.label, value, description, seconds: s.seconds, count: s.count, within }];
  });
  const descending = metric === "score" || metric === "amenities";
  const byGoal = !commute.required && !!focus;
  const incomplete = choices.some(c => c.value == null);
  choices.sort((a, b) => {
    if (byGoal && (a.within === true) !== (b.within === true)) return a.within ? -1 : 1;
    if (a.value == null || b.value == null) return Number(a.value == null) - Number(b.value == null) || a.seconds - b.seconds;
    return (descending ? b.value - a.value : a.value - b.value) || a.seconds - b.seconds;
  });
  const [best, second] = choices;
  if (!best) return <p>暂无已核实且符合必选条件的小区。请核对通勤端点，或查看下方放宽建议。</p>;
  const delta = second ? second.seconds - best.seconds : 0;
  const monthlyDelta = second && delta !== 0 ? Math.max(1, Math.round(Math.abs(delta) * 44 / 60)) : null;
  const payload = JSON.stringify({
    mode:aiMode, focus:metric, preferences, weight:eligible[0].weight,
    commute:!second ? "single" : delta > 0 ? "faster" : delta < 0 ? "slower" : "same",
    coverage:best.count == null || second?.count == null ? "unknown" :
      best.count > second.count ? "more" : best.count < second.count ? "less" : "same",
    incomplete:choices.some(c => c.count == null), balanced:null,
  });
  const tied = choices.filter(c => c.value === best.value && c.seconds === best.seconds && (!byGoal || c.within === best.within));
  return <div className="recommendation">
    <strong className="recommendation-title">{best.value == null ? "暂按通勤排序" : !second ? "仅一处可核实" : tied.length > 1 ? "并列推荐" : "优先看"} · {tied.map(c => c.label).join("、")}</strong>
    {second && delta !== 0 && monthlyDelta != null && <p className="recommendation-key">按每月 22 天、往返同耗时估算，首选比{second.label}每月{delta > 0 ? "节省" : "多花"}约 <b>{monthlyDelta} 分钟</b>。</p>}
    {second && best.count != null && second.count != null && best.count !== second.count &&
      <p className="recommendation-note">相比{second.label}，首选在直线 800 米内{best.count > second.count ? "多" : "少"}覆盖 {Math.abs(best.count-second.count)} 类配套。</p>}
    {aiMode && <Interpretation key={payload} payload={payload} names={best.label} />}
    {hasPreferences && best.value != null && <p className="recommendation-note">首选单程 {duration(best.seconds)}，直线 800 米内覆盖 {best.value}/{wanted.length} 类指定配套。
      {second && second.value != null && best.value > second.value && <>比{second.label}多覆盖 {best.value - second.value} 类。</>}</p>}
    <p className="recommendation-note">{byGoal && "先看通勤目标内的小区。"}按{hasPreferences ? "直线 800 米内的" + wanted.join("、") + "覆盖数" : priorities[metric]}比较 {choices.length}/{items.length} 个小区
      {choices.length < items.length && "，未达标或缺证据的候选不参与"}。{!focus && metric === "commute" && "配套未查齐，先比较通勤。"}
      {second && best.value != null && second.value === best.value && best.seconds < second.seconds && "指标相同，优先通勤更短者。"}</p>
    {incomplete && <p className="recommendation-note">仅 {choices.filter(c => c.value != null).length} 个小区有完整偏好数据。缺项未按零分处理，可在卡片上单独补查。</p>}
    {choices.slice(0, 3).map((c, i) => {
      const delta = c.seconds - best.seconds;
      return <p className="recommendation-choice" key={i}><strong>{c.label}</strong> · {c.description}
        {byGoal && (c.within == null ? " · 目标待核实" : c.within ? " · 目标内" : " · 超出期望")}
        {metric !== "commute" && " · 通勤 " + duration(c.seconds)}
        {i > 0 && (delta ? "，比首位" + (delta > 0 ? "多" : "少") + duration(Math.abs(delta)) : "，通勤相同")}
        {metric !== "amenities" && c.count != null && " · 800 米内 " + c.count + " 类配套"}</p>;
    })}
  </div>;
}

function additionalHomes(comparison: ComparisonResponse, required: Requirement[], rule: Requirement) {
  return comparison.homes.flatMap(home => {
      if (home.status !== "not_met") return [];
      const routes = comparison.evidence.filter(e => e.homeId === home.homeId);
      if (!required.every(r => {
        const verdict = comparison.verdicts.find(v => v.homeId === home.homeId && v.requirementId === r.id);
        return verdict?.status === (r === rule ? "fail" : "pass") &&
          verifiedRoute(routes.find(e => e.category === r.category));
      })) return [];
      const value = routes.find(e => e.category === rule.category)?.[rule.metric];
      return value != null && value > rule.maxValue ? [{ home, value }] : [];
  }).sort((a, b) => a.value - b.value);
}

export function ChangePreview({ comparison, rules, changes, modeChanged }: {
  comparison: ComparisonResponse; rules: Requirement[]; changes: Requirement[]; modeChanged: boolean;
}) {
  const newCategories = changes.filter(change => change.category !== "commute" &&
    !comparison.evidence.some(e => e.category === change.category));
  if (newCategories.length) return <p>应用后最多新增 {newCategories.length * comparison.homes.length} 次配套搜索，缓存命中时会复用。查询前无法确定收益。</p>;
  if (modeChanged) return <p>切换出行方式需要重新规划通勤，暂不估算收益。</p>;
  const edits = changes.filter(c => !rules.some(r => r.category === c.category && r.required === c.required &&
    r.maxValue === c.maxValue && r.metric === c.metric));
  if (edits.length !== 1) return null;
  const change = edits[0];
  const current = rules.find(r => r.category === change.category);
  if (!current?.required || !change.required || current.metric !== change.metric || current.maxValue >= change.maxValue) return null;
  const extra = additionalHomes(comparison, rules.filter(r => r.required), current)
    .filter(item => item.value <= change.maxValue);
  return <p>复用已有路线，新增 {extra.length} 个达标小区{extra.length > 0 && " · " + extra.map(item => item.home.label).join("、")}。待核实项未计入。</p>;
}

export function gains(comparison: ComparisonResponse, rules: Requirement[]) {
  const required = rules.filter(r => r.required);
  return required.flatMap(rule => {
    const timed = rule.metric === "durationSec";
    const additions = additionalHomes(comparison, required, rule);
    if (!additions.length) return [];
    const unit = timed ? 60 : 1;
    const limit = timed ? 7200 : 5000;
    const nearest = Math.ceil(additions[0].value / unit) * unit;
    const limits = [nearest, Math.min(limit, rule.maxValue + (timed ? 600 : 500))];
    return limits.flatMap((maxValue, index) => {
      const extra = additions.filter(a => a.value <= maxValue);
      if (maxValue > limit || !extra.length || (index && extra.every(a => a.value <= nearest))) return [];
      const label = rule.category === "commute" ? "通勤" : places[rule.category];
      return [{ rule, maxValue, extra, label: label + " " + rule.maxValue / unit + " → " + maxValue / unit + (timed ? " 分钟" : " 米") }];
    });
  });
}

export function Advice({ comparison, rules, items, scores, focus, follow, apply, pair, openPair, preferences, mode }: {
  mode: TravelMode;
  preferences: Facility[];
  comparison: ComparisonResponse; rules: Requirement[]; items: HomeResult[]; scores: Scores;
  focus: Focus | null; follow?: () => void; apply: (rules: Requirement[]) => void;
  pair: string; openPair: () => void;
}) {
  const options = gains(comparison, rules);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => { if (focus) setExpanded(true); }, [focus]);
  return <>
    <button className="report-trigger" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? "收起报告" : follow ? "AI 选房报告" : "选房报告"}{!expanded && options.length > 0 && " · 可放宽"}
    </button>
    {expanded && <section className="decision-report" aria-label="选房决策报告">
      <header><strong>选房决策报告</strong>{follow && <button onClick={follow}>{focus ? "继续追问" : "告诉 AI 你的偏好"}</button>}</header>
      <Recommendation items={items} scores={scores} focus={focus} preferences={preferences} commute={rules[0]} aiMode={follow ? mode : undefined} />
      <h4>只放宽一项，能多选哪些小区？</h4>
      {options.length ? options.map(({rule, maxValue, extra, label}) => <div className="gain" key={rule.id + maxValue}>
        <button onClick={() => apply(rules.map(r => r === rule ? {...r, maxValue} : r))}>采用 · {label}</button>
        <p>新增 {extra.length} 个 · {extra.map(({home, value}) => home.label + "（" +
          (rule.metric === "durationSec" ? duration(value) : value + " 米") + "）").join("、")}</p>
      </div>) : <p>当前样本中没有可通过单项放宽新增的已核实小区。</p>}
      <h4>双人通勤如何取舍？</h4>
      {pair && <p>{pair}</p>}
      <button onClick={openPair}>{pair ? "查看双人路线明细" : "设置第二工作地"}</button>
      <p><small>仅使用本轮高德规划与已查配套。配套覆盖按直线距离，筛选按路线。查看报告不发起地图查询。</small></p>
    </section>}
  </>;
}
