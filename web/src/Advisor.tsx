import { useEffect, useRef, useState } from "react";
import { places, type Category, type Requirement, type HomeResult } from "./types";
import { duration, type useScores } from "./Results";

const priorities = { ...places, commute: "通勤最短", amenities: "配套最全", score: "综合评分" };
type Focus = keyof typeof priorities;
type Proposal = {
  mode: "walking" | "transit" | null;
  focus: Focus;
  changes: { category: Category; unit: "minute" | "meter"; value: number; required: boolean }[];
  unsupported: boolean;
};

export function useAdvisor() {
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [focus, setFocus] = useState<Focus | null>(null);
  const request = useRef<AbortController | null>(null);
  const session = useRef("");
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/v1/ai/status", { signal: controller.signal })
      .then(response => response.json()).then(data => setEnabled(data.enabled === true)).catch(() => {});
    return () => { controller.abort(); request.current?.abort(); };
  }, []);

  function clear(reset = false) {
    request.current?.abort();
    setProposal(null);
    setBusy(false);
    setMessage("");
    if (reset) { setFocus(null); session.current = ""; }
  }

  async function ask(text: string, requirements: Requirement[], walking: boolean) {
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
      const response = await fetch("/api/v1/ai/interpret", {
        method: "POST", signal: controller.signal, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, current, session: session.current, focus: focus ?? "score", mode: walking ? "walking" : "transit" }),
      });
      if (controller.signal.aborted) return;
      if (!response.ok) {
        setMessage(response.status === 429 ? "请求繁忙或额度不足，请稍后再试。" :
          response.status === 400 ? "模型请求被拒绝，请检查 AI_MODEL 是否在当前服务的模型清单内。" :
          [401, 403].includes(response.status) ? "模型鉴权失败，请检查后端密钥和访问权限。" :
          "AI 未返回有效建议，请调整描述或使用本地识别。");
        return;
      }
      const answer: Proposal = await response.json();
      if (!controller.signal.aborted) setProposal(answer);
    } catch {
      if (!controller.signal.aborted) setMessage("AI 暂时无法连接，可继续使用本地识别。");
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const rules: Requirement[] = proposal?.changes.map(item => ({
    id: item.category + "-limit", category: item.category, required: item.required,
    metric: item.unit === "minute" ? "durationSec" : "distanceM",
    maxValue: item.unit === "minute" ? item.value * 60 : item.value,
  })) ?? [];
  const walk = proposal?.mode ? proposal.mode === "walking" : undefined;
  const unsupported = proposal?.unsupported && !rules.length && walk === undefined && proposal.focus === (focus ?? "score");
  return { enabled, busy, message, clear, ask, proposal, focus, rules, walk, unsupported,
    priority: proposal && priorities[proposal.focus],
    confirm() { if (proposal) setFocus(proposal.focus); clear(); } };
}

export function Advice({ items, scores, focus, follow }: {
  items: HomeResult[]; scores: ReturnType<typeof useScores>; focus: Focus | null; follow: () => void;
}) {
  const choices = items.flatMap(home => {
    const score = scores.get(home.homeId);
    if (!score || !focus) return [];
    const value = focus === "commute" ? score.seconds : focus === "score" ? score.total :
      focus === "amenities" ? score.count : score.amenities.find(a => a.label === places[focus])?.meters;
    if (value == null) return [];
    const description = focus === "commute" ? "通勤 " + Math.floor(value / 60) + " 分 " + value % 60 + " 秒" :
      focus === "score" ? "综合 " + value + " 分" : focus === "amenities" ? "直线 800 米内覆盖 " + value + " 类配套" :
      "距" + places[focus] + "直线 " + value + " 米";
    return [{ label: home.label, description, value, seconds: score.seconds, count: score.count, total: score.total }];
  });
  const descending = focus === "score" || focus === "amenities";
  choices.sort((a, b) => (descending ? b.value - a.value : a.value - b.value) ||
    (a.seconds ?? Infinity) - (b.seconds ?? Infinity));
  const best = choices[0];
  const second = choices[1];
  const gap = best && second ? Math.abs(best.value - second.value) : 0;
  const difference = focus === "commute" ? duration(gap) : gap + (focus === "score" ? " 分" : focus === "amenities" ? " 类" : " 米");
  const trade = best?.seconds != null && second?.seconds != null ? best.seconds - second.seconds : null;
  return <div className="quick-input advice">
    <button onClick={follow}><span aria-hidden="true">✦ </span>{focus ? "继续追问" : "AI 选房分析"}</button>
    {focus && <div aria-live="polite">
      <strong>选房报告 · 优先看{priorities[focus]}</strong>
      {best ? <p>{choices.slice(0, 2).map(item => item.label + " · " + item.description +
        (focus !== "commute" && item.seconds != null ? "，通勤约 " + Math.ceil(item.seconds / 60) + " 分钟" : "")).join(" / ")}</p>
        : <p>{items.length ? items.some(item => scores.get(item.homeId)?.idle) && focus !== "commute"
          ? "请先在符合条件的列表中查询配套，可只查感兴趣的小区。" : "暂无可核实的指标。"
          : "当前没有可推荐的小区，可尝试放宽条件。"}</p>}
      {best && <details className="personal-report">
        <summary>为什么推荐{best.label}？</summary>
        <p>按已确认的偏好，在 {choices.length} 个有数据的候选中
          {second ? gap ? "领先第二名 " + difference : "前两名指标相同，优先展示通勤较短者" : "只有该小区可供判断"}。</p>
        {second && focus !== "commute" && trade != null && <p>与{second.label}相比，
          {trade === 0 ? "通勤用时相同" : "单程" + (trade > 0 ? "多用" : "节省") + duration(Math.abs(trade))}。</p>}
        <p>{best.total == null ? "综合分尚不完整，建议补查配套。" :
          "综合 " + best.total + " 分，直线 800 米内覆盖 " + best.count + " 类配套。"}
          看房前请复核实际出入口和高峰时段路线。</p>
        <small>AI 提取偏好，页面根据本轮高德指标计算差异。直线距离仅供参考。</small>
      </details>}
      {choices.length < items.length && <small>仅比较有数据的 {choices.length} 个小区，缺失项未参与。</small>}
    </div>}
  </div>;
}
