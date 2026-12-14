import { useEffect, useRef, useState, type CSSProperties } from "react";
import { places, type Facility } from "./types";
import { reevaluateComparison } from "./api";
import { calculateAMapEvidence, nearbyServices } from "./amapRoutes";
import { LocationPicker } from "./LocationPicker";
import { MapWorkspace } from "./MapWorkspace";
import { candidateLabel, CANDIDATE_COLORS, type MapSelection } from "./mapScene";
import type {
  Category,
  ComparisonResponse,
  Evidence,
  HomeResult,
  LocationRef,
  Requirement,
  Verdict,
} from "./types";

const INITIAL_REQUIREMENTS: Requirement[] = [
  { id: "commute-limit", category: "commute", metric: "durationSec", maxValue: 40 * 60, required: true },
  { id: "park-limit", category: "park", metric: "durationSec", maxValue: 15 * 60, required: false },
];

const icons = {
  map: "M3 5l6-2 6 2 6-2v16l-6 2-6-2-6 2z M9 3v16 M15 5v16",
  commute: "M5 17V6Q5 3 8 3h8q3 0 3 3v11q0 2-2 2H7q-2 0-2-2z M5 7h14M5 13h14M8 16h1m6 0h1M7 19v2m10-2v2",
  park: "M12 2L6 10h3l-5 7h16l-5-7h3z M12 17v5",
  subway: "M5 15V6q0-3 3-3h8q3 0 3 3v9q0 3-3 3H8q-3 0-3-3z M5 11h14M8 14h1m6 0h1M9 18l-3 3m9-3 3 3",
  supermarket: "M2 4h3l3 12h11l2-9H6M10 20h.5m6 0h.5",
  market: "M3 10l2-6h14l2 6q-2 5-6 1-3 4-6 0-4 4-6-1z M5 13v7h14v-7m-9 7v-5h4v5",
  walk: "M15 4a1.5 1.5 0 1 0 0 .1M5 12l3-4 5-1 3 5 4 1M13 7l-2 7 4 3 1 5M11 14l-3 6-4 1",
};

function Icon({ name }: { name: keyof typeof icons }) {
  return <svg className={"glyph glyph-" + name} viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icons[name]} /></svg>;
}

function formatDuration(seconds: number | null): string {
  if (seconds === null) return "暂无路线时间";
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return remainder === 0 ? `${minutes} 分钟` : `${minutes}分${String(remainder).padStart(2, "0")}秒`;
}

function requirementLabel(category: Category): string {
  return category === "commute" ? "通勤" : places[category] + "步行";
}

function getVerdict(comparison: ComparisonResponse, homeId: string, requirementId: string): Verdict | undefined {
  return comparison.verdicts.find(item => item.homeId === homeId && item.requirementId === requirementId);
}

function getVerdictLabel(verdict: Verdict | undefined): string {
  if (!verdict) return "待核实";
  switch (verdict.status) {
    case "pass": return "符合条件";
    case "fail": return "超出上限";
    case "unknown": return "待核实";
    case "not_required": return "仅作参考";
  }
}

function rankedHomes(comparison: ComparisonResponse, requirements: Requirement[]) {
  const requiredCategories = requirements.filter(item => item.required).map(item => item.category);
  const categoryOrder = [...requiredCategories, ...requirements.filter(item => !item.required).map(item => item.category)];
  return comparison.homes
    .filter(home => requiredCategories.length === 0
      ? home.status === "comparison_only"
      : home.status === "meets_requirements")
    .sort((left, right) => {
      for (const category of categoryOrder) {
        const leftTime = comparison.evidence.find(item => item.homeId === left.homeId && item.category === category)?.durationSec ?? Number.POSITIVE_INFINITY;
        const rightTime = comparison.evidence.find(item => item.homeId === right.homeId && item.category === category)?.durationSec ?? Number.POSITIVE_INFINITY;
        if (leftTime !== rightTime) return leftTime - rightTime;
      }
      return left.label.localeCompare(right.label, "zh-CN");
    });

}

function evaluationKey(homeIds: string[], requirements: Requirement[]): string {
  return JSON.stringify({ homeIds, requirements });
}

const extras: Facility[] = ["supermarket", "market", "subway"];

function defaultRule(category: Category): Requirement {
  return INITIAL_REQUIREMENTS.find(rule => rule.category === category) ??
    { id: category + "-limit", category, metric: "durationSec", maxValue: 600, required: true };
}

function parsePreferences(text: string) {
  const rules = new Map<Category, Requirement>();
  const skipped: string[] = [];
  for (const part of text.split(/[，,。；;、\n]|以及|并且/).filter(value => value.trim())) {
    const names = part.match(/通勤|上班|公园|超市|菜市场|买菜|地铁站?/g);
    const times = [...part.matchAll(/(\d+)\s*分(?:钟)?/g)];
    const minutes = Number(times[0]?.[1]);
    if (!names || names.length !== 1 || times.length !== 1 || minutes < 1 || minutes > 120 ||
        /至少|以上|不少于|不低于|小时|公里|米|[.负-]|不用|无需|不考虑/.test(part)) {
      skipped.push(part);
      continue;
    }
    const category: Category = /通勤|上班/.test(part) ? "commute" : /公园/.test(part) ? "park"
      : /超市/.test(part) ? "supermarket" : /地铁/.test(part) ? "subway" : "market";
    rules.set(category, { ...defaultRule(category), maxValue: minutes * 60, required: !/最好|仅对比|参考|偏好/.test(part) });
  }
  return { rules: [...rules.values()], skipped };
}

export function App() {
  const [workplace, setWorkplace] = useState<LocationRef | null>(null);
  const [homes, setHomes] = useState<LocationRef[]>([]);
  const [requirements, setRequirements] = useState<Requirement[]>(() => INITIAL_REQUIREMENTS.map(item => ({ ...item })));
  const [evidence, setEvidence] = useState<Evidence[] | null>(null);
  const [comparison, setComparison] = useState<ComparisonResponse | null>(null);
  const [group, setGroup] = useState<HomeResult["status"] | null>(null);
  const [phrase, setPhrase] = useState("");
  const parsed = parsePreferences(phrase);
  const [progress, setProgress] = useState("");
  const [calculating, setCalculating] = useState(false);
  const [evaluating, setEvaluating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [walking, setWalking] = useState(false);
  const [mapSelection, setMapSelection] = useState<MapSelection>({
    category: "commute", home: "all", routesVisible: true, rangeVisible: false, radiusM: 1000, selectedRouteId: null,
  });
  const lastEvaluatedKey = useRef("");
  const homeIds = homes.map(home => home.id);
  const homeIdsKey = JSON.stringify(homeIds);
  const currentEvaluationKey = evaluationKey(homeIds, requirements);
  const activeRequirement = requirements.find(item => item.category === mapSelection.category) ?? requirements[0];
  const comparisonPending = calculating || evaluating || Boolean(evidence && currentEvaluationKey !== lastEvaluatedKey.current);

  const clearComparison = () => {
    setEvidence(null);
    setEvaluating(false);
    setComparison(null);
    setError(null);

    lastEvaluatedKey.current = "";
  };

  const updateWorkplace = (location: LocationRef | null) => {
    setWorkplace(location);
    if (location && workplace?.id === location.id && evidence) {
      setEvidence(evidence.map(item => item.category === "commute" ? { ...item, destination: location } : item));
      lastEvaluatedKey.current = "";
      return;
    }
    setHomes([]);
    clearComparison();
  };

  const updateHomes = (locations: LocationRef[]) => {
    setHomes(locations);
    if (evidence && locations.length === homes.length && locations.every((home, i) => home.id === homes[i].id)) {
      setEvidence(evidence.map(item => ({ ...item, origin: locations.find(home => home.id === item.homeId)! })));
      lastEvaluatedKey.current = "";
      return;
    }
    clearComparison();
    setMapSelection(current => ({ ...current, home: "all", selectedRouteId: null }));
  };

  const confirmDestination = (evidenceId: string) => {
    setEvidence(current => current?.map(item => item.id === evidenceId && item.category !== "commute"
      ? { ...item, destination: { ...item.destination, entranceSource: "user", entranceConfirmed: true } }
      : item) ?? null);
    setError(null);
    lastEvaluatedKey.current = "";
  };

  const runEvaluation = async (routeEvidence: Evidence[], selectedHomes: LocationRef[], selectedRequirements: Requirement[]) => {
    const key = evaluationKey(selectedHomes.map(home => home.id), selectedRequirements);
    lastEvaluatedKey.current = key;
    const result = await reevaluateComparison(selectedHomes.map(home => home.id), routeEvidence, selectedRequirements);
    setComparison(result);
    setGroup(null);
  };

  const jumpToResults = useRef(false);
  useEffect(() => {
    if (!jumpToResults.current || (!calculating && !comparison && !error)) return;
    if (window.matchMedia("(max-width: 900px)").matches) {
      document.querySelector(".comparison-main")?.scrollIntoView({ block: "start", behavior: "instant" });
    }
    if (!calculating) jumpToResults.current = false;
  }, [calculating, comparison, error]);

  const compare = async (selectedHomes: LocationRef[] = homes, walk = walking) => {
    if (calculating || !workplace || selectedHomes.length < 2 || selectedHomes.length > 20) return;
    setHomes(selectedHomes);
    setProgress("准备规划路线…");
    setGroup(null);
    jumpToResults.current = true;
    setMapSelection(current => ({ ...current, home: "all", selectedRouteId: null }));
    setCalculating(true);
    setError(null);
    setComparison(null);
    setEvidence(null);

    try {
      const routeEvidence = await calculateAMapEvidence(selectedHomes, workplace,
        requirements.map(item => item.category), (evidence ?? []).filter(item =>
          (item.category !== "commute" || item.mode === (walk ? "walking" : "transit")) &&
          selectedHomes.some(home => home.id === item.homeId) && requirements.some(rule => rule.category === item.category)
          && (!item.errorCode || selectedHomes.length > homes.length)), setProgress, walk);
      setEvidence(routeEvidence);
      await runEvaluation(routeEvidence, selectedHomes, requirements);
    } catch (cause) {
      lastEvaluatedKey.current = "";
      setError(cause instanceof Error ? cause.message : "路线计算失败，请检查高德地图配置后重试。");
    } finally {
      setCalculating(false);
    }
  };

  useEffect(() => {
    if (!evidence || calculating) return;
    if (currentEvaluationKey === lastEvaluatedKey.current) {
      setEvaluating(false);
      return;
    }
    const controller = new AbortController();
    const key = currentEvaluationKey;
    const timer = window.setTimeout(() => {
      setEvaluating(true);
      setError(null);
      reevaluateComparison(homeIds, evidence, requirements, controller.signal)
        .then(result => {
          if (!controller.signal.aborted) {
            lastEvaluatedKey.current = key;
            setComparison(result);
            setGroup(null);
            setMapSelection(current => ({ ...current, home: "all", selectedRouteId: null }));
          }
        })
        .catch((cause: unknown) => {
          if (controller.signal.aborted) return;
          lastEvaluatedKey.current = "";
          setError(cause instanceof Error ? cause.message : "条件重算失败，请重试。");
        })
        .finally(() => {
          if (!controller.signal.aborted) setEvaluating(false);
        });
    }, 180);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [calculating, currentEvaluationKey, evidence, homeIdsKey, requirements]);

  const updateRequirement = (category: Category, update: Partial<Pick<Requirement, "required" | "maxValue">>) => {
    setGroup(null);
    setRequirements(current => current.map(item => item.category === category ? { ...item, ...update } : item));
  };

  const applyRules = (changes: Requirement[]) => {
    const next = new Map(requirements.map(rule => [rule.category, rule]));
    changes.forEach(rule => next.set(rule.category, rule));
    setRequirements([...next.values()].sort((a, b) => Object.keys(places).indexOf(a.category) - Object.keys(places).indexOf(b.category)));
    setPhrase("");
  };

  const retry = () => {
    if (evidence && homes.length >= 2) {
      setError(null);
      lastEvaluatedKey.current = "";
      setEvidence([...evidence]);
    } else {
      void compare();
    }
  };

  const ranked = comparison ? rankedHomes(comparison, requirements) : [];
  const groups = comparison ? [
    { key: requirements.some(item => item.required) ? "meets_requirements" : "comparison_only", title: requirements.some(item => item.required) ? "符合条件" : "仅对比", items: ranked },
    { key: "needs_review", title: "待核实", items: comparison.homes.filter(home => home.status === "needs_review") },
    { key: "not_met", title: "不符合", items: comparison.homes.filter(home => home.status === "not_met") },
  ] as const : [];
  const active = groups.find(item => item.key === group && item.items.length) ?? groups.find(item => item.items.length);
  const visible = comparison && active ? {
    ...comparison, homes: active.items,
    evidence: comparison.evidence.filter(item => active.items.some(home => home.homeId === item.homeId)),
  } : null;
  const current = visible?.homes.find(home => home.homeId === mapSelection.home) ?? visible?.homes[0];
  const location = homes.find(home => home.id === current?.homeId);
  const selected = visible?.evidence.filter(item => item.homeId === current?.homeId) ?? [];
  const route = selected.find(item => item.category === mapSelection.category);
  const focus = (home: string, category = mapSelection.category) =>
    setMapSelection(prev => ({ ...prev, home, category, selectedRouteId: null }));
  const limits = requirements.filter(rule => rule.required).map(rule =>
    (rule.category === "commute" ? (walking ? "步行上班" : "公交通勤") : requirementLabel(rule.category)) + " ≤ " + rule.maxValue / 60 + " 分钟");
  const changeMode = (walk: boolean) => {
    if (walking === walk) return;
    setWalking(walk);
    focus("all", "commute");
    if (evidence) void compare(homes, walk);
  };

  return (
    <div className="app-shell">
      <header className="site-header">
        <a className="brand" href="#top" aria-label="住这儿，回到顶部">
          <img src="/favicon.svg" width="34" height="34" alt="" />住这儿
        </a>
        <h1>一个工作地，多个小区怎么选？</h1>
        <a href="#map-title"><Icon name="map" />查看地图</a>
      </header>
      <main id="top" className="page-content">
        <div className="comparison-workspace">
          <aside className="filter-sidebar" aria-label="地点选择与生活半径筛选">
            <LocationPicker
              workplace={workplace}
              homes={homes}
              onWorkplaceChange={updateWorkplace}
              onHomesChange={updateHomes}
              onCompare={compare}
              onRecommend={compare}
              comparing={calculating || evaluating}
              error={error}
            >
              <div className="filter-heading">
                <h2 className="compact-title"><i>02</i>筛选条件</h2>
                <div className="mode-picker" aria-label="通勤方式">
                  {[false, true].map(walk => <button key={String(walk)} disabled={calculating || evaluating}
                    aria-pressed={walking === walk} onClick={() => changeMode(walk)}>{walk ? "步行" : "公交"}</button>)}
                </div>
              </div>
              {requirements.map(requirement => <RequirementLimitControl
                key={requirement.id} requirement={requirement} disabled={calculating}
                onLimitChange={maxValue => updateRequirement(requirement.category, { maxValue })}
                onRequiredChange={required => updateRequirement(requirement.category, { required })}
                onRemove={() => {
                  if (mapSelection.category === requirement.category) focus("all", "commute");
                  setRequirements(current => current.filter(rule => rule.category !== requirement.category));
                }}
              />)}
              <div className="preference-input">
                {extras.filter(category => !requirements.some(rule => rule.category === category)).map(category =>
                  <button key={category} disabled={calculating} onClick={() => applyRules([defaultRule(category)])} aria-label={`＋ ${places[category]}`}><Icon name={category} />{places[category]} ＋</button>)}
              </div>
              <div className="secondary-actions">
              <details className="quick-input">
                <summary>一句话设置条件</summary>
                <textarea id="query-phrase" aria-label="一句话设置条件" disabled={calculating} rows={2} maxLength={240} placeholder="通勤不超过30分钟，公园最好15分钟，买菜10分钟" value={phrase} onChange={event => setPhrase(event.currentTarget.value)} />
                {phrase && <div aria-live="polite">
                  {parsed.rules.map(rule => <p key={rule.id}>{requirementLabel(rule.category)} ≤ {rule.maxValue / 60} 分钟 · {rule.required ? "计入筛选" : "仅对比"}</p>)}
                  {parsed.skipped.length > 0 && <p>未识别（请用逗号分隔并注明分钟）{parsed.skipped.join("、")}</p>}
                  <button disabled={calculating || !parsed.rules.length} onClick={() => applyRules(parsed.rules)}>应用识别到的条件</button>
                </div>}
              </details>
              <button
                type="button"
                className="reset-filters"
                disabled={calculating} onClick={() => {
                  setRequirements(INITIAL_REQUIREMENTS);
                  setPhrase("");
                  setMapSelection(current => ({ ...current, category: "commute", selectedRouteId: null }));
                }}
              >恢复默认条件</button>
              </div>
              {calculating && <p role="status">{progress}</p>}
              {evidence && requirements.some(rule => !evidence.some(item => item.category === rule.category)) &&
                <button className="analyze-button" disabled={calculating || evaluating} onClick={() => void compare()}>补查新增配套路线</button>}
            </LocationPicker>
          </aside>

          <div className="comparison-main" id="results">
            {comparison && <div className="filter-summary" data-testid="recommendation-summary">
              <a href="#top">修改条件</a>
              <strong>{limits.length ? "须全部满足" : "仅对比，不筛选"}</strong> {limits.join(" · ")}
            </div>}
            {comparison && <div className="result-groups" role="group" aria-label="筛选结果">
              <strong aria-live="polite">{comparisonPending ? "正在更新…" : `已分析 ${comparison.homes.length} 个小区`}</strong>
              {groups.map(item => <button key={item.key} disabled={!item.items.length || comparisonPending} aria-pressed={active?.key === item.key} onClick={() => {
                setGroup(item.key);

                setMapSelection(current => ({ ...current, home: "all", selectedRouteId: null }));
              }}>{item.title} {item.items.length}</button>)}
            </div>}
            {calculating && <div className="comparison-placeholder" role="status">{progress}</div>}
            {visible && <div className="home-strip" aria-label="选小区查看路线和周边">
              {visible.homes.map((home, index) => {
                const items = visible.evidence.filter(item => item.homeId === home.homeId);
                const issue = visible.verdicts.find(item => item.homeId === home.homeId &&
                  item.status === (home.status === "not_met" ? "fail" : "unknown"));
                const problem = requirements.find(rule => rule.id === issue?.requirementId);
                return <button key={home.homeId} className="home-comparison-card" aria-pressed={current?.homeId === home.homeId}
                  style={{ "--candidate-color": CANDIDATE_COLORS[index % CANDIDATE_COLORS.length] } as CSSProperties}
                  onClick={() => focus(home.homeId, problem?.category ?? mapSelection.category)}>
                  <span className="candidate-letter">{candidateLabel(index)}</span>
                  <span className="home-comparison-name"><h3>{home.label}</h3></span>
                  <span className="route-times">{[activeRequirement, ...requirements.filter(rule => rule !== activeRequirement)].map(rule => {
                    const item = items.find(entry => entry.category === rule.category);
                    const verdict = getVerdict(visible, home.homeId, rule.id);
                    return <span key={rule.id} className={comparisonPending ? "" : "metric-" + verdict?.status}>
                      {rule === activeRequirement && <Icon name={rule.category} />}
                      {rule.category === "commute" ? "通勤" : places[rule.category]} <b>{item?.durationSec == null ? "待查" : formatDuration(item.durationSec)}</b>
                      {!comparisonPending && verdict?.status === "fail" && " · 超时"}
                      {!comparisonPending && verdict?.status === "unknown" && item?.durationSec != null && " · 待确认"}
                    </span>;
                  })}</span>
                </button>;
              })}
            </div>}
            {error && <div className="error-banner" role="alert"><span>{error}</span><button onClick={retry}>重试</button></div>}
            <MapWorkspace comparison={visible} walking={walking}
              requirements={requirements}
              selection={{ ...mapSelection, home: current?.homeId ?? "all", selectedRouteId: route?.id ?? null }}
              selectedHomes={homes} workplace={workplace} busy={calculating}
              onChange={update => setMapSelection(prev => ({ ...prev, ...update }))}
              heading={current && visible ? candidateLabel(visible.homes.indexOf(current)) + " · " + current.label : "地图与路线"}
            >
              {current && location && visible && <div className="home-info">
                {route ? <div className="route-panel" key={route.id}>
                  <div className="route-line">
                    <strong><Icon name={route.mode === "walking" ? "walk" : "commute"} />{route.mode === "walking" ? "步行" : "公交"}到{route.destination.label}</strong>
                    <b>{formatDuration(route.durationSec)}</b>
                  </div>
                  <p>{comparisonPending ? "正在更新" : getVerdictLabel(getVerdict(visible, current.homeId, activeRequirement.id))}
                    {activeRequirement.required && ` · 上限 ${activeRequirement.maxValue / 60} 分钟`}
                    {route.distanceM != null && ` · 全程 ${route.distanceM} 米`}
                    {route.mode === "transit" && route.walkingM != null && ` · 步行 ${route.walkingM} 米`}
                    {route.transfers != null && ` · 换乘 ${route.transfers} 次`}
                  </p>
                  {route.errorCode ? <div className="route-warning">
                    {route.errorCode === "not_found" ? "附近未找到该设施" : "高德未返回可用路线"}
                    <button disabled={calculating || evaluating} onClick={() => void compare()}>重试路线</button>
                    {route.category === "commute" && <button disabled={evaluating} onClick={() => changeMode(!walking)}>改用{walking ? "公交" : "步行"}通勤</button>}
                  </div> : <>
                    {!location.entranceConfirmed && <p>起点可能在小区中心。<button disabled={evaluating} onClick={() => updateHomes(homes.map(home => home.id === location.id ? { ...home, entranceSource: "user", entranceConfirmed: true } : home))}>确认此点可代表小区入口</button></p>}
                    {!route.destination.entranceConfirmed && <p>终点可能在地点中心。<button disabled={evaluating} onClick={() => {
                      if (route.category === "commute" && workplace) updateWorkplace({ ...workplace, entranceSource: "user", entranceConfirmed: true });
                      else confirmDestination(route.id);
                    }}>确认此点可代表终点入口</button></p>}
                    <details className="route-detail">
                      <summary>路线步骤{route.routeSteps.length > 0 && ` · ${route.routeSteps.length} 步`}</summary>
                      {route.routeSteps.length ? <ol>{route.routeSteps.map((step, i) => <li key={i}>{step}</li>)}</ol> : <p>高德暂未提供分段指引。</p>}
                    </details>
                  </>}
                </div> : <p>尚未规划该路线。<button onClick={() => void compare()}>补查路线</button></p>}
                <Neighborhood key={current.homeId} home={location} routes={selected.filter(item => item.category !== "commute" &&
                  requirements.some(rule => rule.category === item.category))} onSelect={category => focus(current.homeId, category)} />
                <CommunityReviews key={"review-" + current.homeId} homeId={current.homeId} />
              </div>}
            </MapWorkspace>
            <details className="usage-explanation">
              <summary>结果如何计算</summary>
              <p>通勤按所选公交或步行方式规划；每个小区按选定类别搜索 5 公里内的设施，优先检查最近的 3 个，再取其中有路线结果且步行时间最短的一条。</p>
              <p>时间缺失或端点未确认时，必选项标为“待核实”。缺少路线几何时，地图不绘制直线代替路线。行政区与地点选择只在当前页面内存中保留，不会保存到服务端。</p>
            </details>
            <footer className="page-footer"><p>路线时间是高德规划结果，受查询时刻、地点点位和路线服务返回情况影响。</p></footer>
          </div>
        </div>
      </main>
    </div>
  );
}

function Neighborhood({ home, routes, onSelect }: {
  home: LocationRef;
  routes: Evidence[];
  onSelect: (category: Category) => void;
}) {
  const [services, setServices] = useState<Awaited<ReturnType<typeof nearbyServices>>>();
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  async function load() {
    setLoading(true);
    try {
      const data = await nearbyServices(home);
      setServices(data);
      setFailed(data.some(item => item.failed));
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }
  return <section className="neighborhood">
    <div className="route-line"><h3><Icon name="map" />周边配套</h3>
      {(!services || failed) && <button disabled={loading} onClick={load}>{loading ? "查询中…" : failed ? "重新查询" : "查 1 公里生活圈"}</button>}
    </div>
    {routes.map(item => <button className="nearby-route" key={item.id} onClick={() => onSelect(item.category)}>
      <span>{item.destination.label}</span>
      <span>{item.durationSec == null ? "路线待核实" : "步行 " + formatDuration(item.durationSec)} ›</span>
    </button>)}
    {!services && <p>可查询附近超市、菜市场、地铁站、药房和餐饮。</p>}
    {failed && <p role="alert">部分配套查询失败，请重试。</p>}
    {services && <><p>高德周边搜索 · 距小区点位的直线距离</p>
      {services.map(item => <div key={item.name} className="service-row"><b>{item.name}</b>
        <span>{item.failed ? "查询失败" : item.results.map(place => place.name +
          (place.distance == null ? "" : `（${place.distance} 米）`)).join("、") || "范围内未找到"}</span></div>)}</>}
  </section>;
}

interface ReviewSummary {
  source: string;
  updatedAt: string;
  count: number;
  summary: string;
  highlights?: string[];
  concerns?: string[];
}

function CommunityReviews({ homeId }: { homeId: string }) {
  const [reviews, setReviews] = useState<ReviewSummary | null>();
  const [failed, setFailed] = useState(false);
  async function load() {
    setFailed(false);
    try {
      const response = await fetch("/api/v1/reviews", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ homeId }),
      });
      if (!response.ok) throw new Error();
      setReviews(await response.json());
    } catch {
      setFailed(true);
    }
  }
  return <details onToggle={event => {
    if (event.currentTarget.open && reviews === undefined) void load();
  }}>
    <summary>社区口碑</summary>
    {failed ? "读取失败，请重新展开重试" : reviews === undefined ? "正在查询…" : reviews === null ? <><p>暂无授权住户评价，无法判断物业、噪声和停车体验。</p>
      <p>看房时可询问物业报修要多久、晚间车位是否紧张，并在晚高峰听一听临街噪声。</p></> :
      <><p>{reviews.summary}</p>
        {!!reviews.highlights?.length && <p>住户认可 · {reviews.highlights.join("、")}</p>}
        {!!reviews.concerns?.length && <p>住户提到的问题 · {reviews.concerns.join("、")}</p>}
        <small>{reviews.source} · {reviews.count} 条评价 · {reviews.updatedAt} 更新</small></>}
  </details>;
}

function RequirementLimitControl({ requirement, disabled, onLimitChange, onRequiredChange, onRemove }: {
  onRemove: () => void;
  requirement: Requirement;
  disabled: boolean;
  onLimitChange: (maxValue: number) => void;
  onRequiredChange: (required: boolean) => void;
}) {
  const label = requirementLabel(requirement.category);
  const minutes = requirement.maxValue / 60;

  return <div className="limit-control">
    <label htmlFor={requirement.id}><Icon name={requirement.category} />{label}</label>
    <span>≤ <input id={requirement.id} type="number" min="1" max="120" disabled={disabled}
      key={minutes} defaultValue={minutes} onBlur={event => {
        const value = event.currentTarget.valueAsNumber;
        if (Number.isInteger(value) && value > 0 && value <= 120) onLimitChange(value * 60);
        else event.currentTarget.value = String(minutes);
      }} onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }} /> 分钟</span>
    <button role="switch" aria-label={`将${label}设为必须条件`} disabled={disabled} aria-checked={requirement.required}
      onClick={() => onRequiredChange(!requirement.required)}>{requirement.required ? "✓ 必须" : "仅对比"}</button>
    {requirement.category !== "commute" && requirement.category !== "park" &&
      <button disabled={disabled} aria-label={`移除${label}`} onClick={onRemove}>×</button>}
  </div>;
}
