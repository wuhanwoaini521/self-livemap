import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { places, type Facility } from "./types";
import { reevaluateComparison } from "./api";
import { homeKey, Neighborhood, type LocalTrip } from "./Neighborhood";
import { calculateAMapEvidence, serviceTypes, type NeighborhoodSession } from "./amapRoutes";
import { CompareBar, ResultList, Relaxation, ordered, useScores, type Order } from "./Results";
import { LocationPicker } from "./LocationPicker";
import { Advice, useAdvisor } from "./Advisor";
import { PairPlanner, PlanHistory } from "./Decision";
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
  { id: "commute-limit", category: "commute", metric: "durationSec", maxValue: 30 * 60, required: true },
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

const extras: Facility[] = ["park", "supermarket", "market", "subway"];

function defaultRule(category: Category): Requirement {
  return INITIAL_REQUIREMENTS.find(rule => rule.category === category) ??
    { id: category + "-limit", category, metric: "distanceM", maxValue: 800, required: true };
}

function threshold(rule: Requirement) {
  return rule.metric === "distanceM" ? rule.maxValue + "m" : rule.maxValue / 60 + " 分钟";
}

function describe(rule: Requirement, walk: boolean) {
  const label = rule.category === "commute" ? (walk ? "步行通勤" : "公交通勤") : places[rule.category];
  return label + " ≤ " + threshold(rule) + (rule.required ? "" : "（仅对比）");
}

function parsePreferences(text: string) {
  const rules = new Map<Category, Requirement>();
  const skipped: string[] = [];
  let walk: boolean | undefined;
  for (const part of text.split(/[，,。；;、\n]|以及|并且/).filter(value => value.trim())) {
    const walkingOnly = /^\s*步行\s*(?:距离|路程)?\s*(?:不超过|最多|≤|<=)?\s*\d+\s*(?:分钟?|米|m)\s*(?:以内|内)?\s*$/i.test(part);
    const names = walkingOnly ? ["通勤"] : part.match(/通勤|上班|公园|超市|菜市场|买菜|地铁站?/g);
    const matches = [...part.matchAll(/(\d+)\s*(分钟?|米|m)/gi)];
    const value = Number(matches[0]?.[1]);
    const distance = /米|m/i.test(matches[0]?.[2] || "");
    if (!names || names.length !== 1 || matches.length !== 1 || value < 1 || value > (distance ? 5000 : 120) ||
        /至少|以上|不少于|不低于|小时|公里|[.负-]|不用|无需|不考虑|不想|不要|大于|超过/.test(part.replaceAll("不超过", ""))) {
      skipped.push(part);
      continue;
    }
    const category: Category = walkingOnly || /通勤|上班/.test(part) ? "commute" : /公园/.test(part) ? "park"
      : /超市/.test(part) ? "supermarket" : /地铁/.test(part) ? "subway" : "market";
    if (category === "commute") {
      if (/公交/.test(part) && (distance || /步行/.test(part))) { skipped.push(part); continue; }
      walk = /公交/.test(part) ? false : distance || /步行/.test(part) ? true : undefined;
    }
    rules.set(category, { ...defaultRule(category), metric: distance ? "distanceM" : "durationSec",
      maxValue: distance ? value : value * 60, required: !/最好|仅对比|参考|偏好/.test(part) });
  }
  return { rules: [...rules.values()], skipped, walk };
}

export function App() {
  const [workplace, setWorkplace] = useState<LocationRef | null>(null);
  const [homes, setHomes] = useState<LocationRef[]>([]);
  const [requirements, setRequirements] = useState<Requirement[]>(() => INITIAL_REQUIREMENTS.map(item => ({ ...item })));
  const [evidence, setEvidence] = useState<Evidence[] | null>(null);
  const [comparison, setComparison] = useState<ComparisonResponse | null>(null);
  const [group, setGroup] = useState<HomeResult["status"] | null>(null);
  const [order, setOrder] = useState<Order>("综合评分");
  const [weight, setWeight] = useState(60);
  const [activeScenario, setActiveScenario] = useState<"commute" | "pair" | "amenities" | null>(null);
  const [pairExpanded, setPairExpanded] = useState(false);
  const [pairMap, setPairMap] = useState<{ target: LocationRef; routes: Evidence[] } | null>(null);
  const syncPairMap = useCallback((target: LocationRef | null, routes: Evidence[]) => {
    setPairMap(target ? { target, routes } : null);
  }, []);
  const [view, setView] = useState<"列表" | "地图">("列表");
  const [picks, setPicks] = useState<string[]>([]);
  const [scoreRequests, setScoreRequests] = useState<string[]>([]);
  const [, refreshServices] = useState(0);
  const requestScores = (ids: string[]) => setScoreRequests(previous => [...new Set([...previous, ...ids])]);
  const [pickerVersion, setPickerVersion] = useState(0);
  const togglePick = (id: string) => setPicks(prev => prev.includes(id)
    ? prev.filter(item => item !== id) : prev.length < 3 ? [...prev, id] : prev);
  const [phrase, setPhrase] = useState("");
  const [editor, setEditor] = useState<"filters" | "phrase" | null>(null);
  const advisor = useAdvisor();
  const parsed = advisor.proposal ? { rules: advisor.rules, walk: advisor.walk, skipped: [] } : parsePreferences(phrase);
  const reviewing = editor === "phrase" && !!phrase.trim();
  const [progress, setProgress] = useState("");
  const [calculating, setCalculating] = useState(false);
  const [evaluating, setEvaluating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sessions] = useState(() => new Map<string, NeighborhoodSession>());
  const [trip, setTrip] = useState<LocalTrip | null>(null);
  const [walking, setWalking] = useState(true);
  const autoScoredKey = useRef("");
  useEffect(() => {
    advisor.clear();
  }, [editor, requirements, walking]);
  const [mapSelection, setMapSelection] = useState<MapSelection>({
    category: "commute", home: "all", routesVisible: true, rangeVisible: true, radiusM: 1000, selectedRouteId: null,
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
    if (workplace && workplace.id !== location?.id) {
      setPairMap(null);
      advisor.clear(true);
      setPhrase("");
    }
    setWorkplace(location);
    if (location && workplace?.id === location.id && evidence) {
      setEvidence(evidence.map(item => item.category === "commute" ? { ...item, destination: location } : item));
      lastEvaluatedKey.current = "";
      return;
    }
    sessions.clear();
    setScoreRequests([]);
    setView("列表");
    setPicks([]);
    if (!location) {
      setPickerVersion(n => n + 1);
      setEditor(null);
      window.scrollTo({ top: 0, behavior: "instant" });
      requestAnimationFrame(() => document.getElementById("workplace-search")?.focus());
    }
    if (workplace) setHomes([]);
    clearComparison();
  };

  const updateHomes = (locations: LocationRef[]) => {
    const retained = new Set(locations.map(homeKey));
    setScoreRequests(prev => prev.filter(id => locations.some(home => home.id === id)));
    for (const key of sessions.keys()) if (!retained.has(key)) sessions.delete(key);
    setPicks(prev => prev.filter(id => locations.some(home => home.id === id)));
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

  const compare = async (selectedHomes: LocationRef[] = homes, walk = walking, rules = requirements) => {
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
        rules.map(item => item.category), (evidence ?? []).filter(item =>
          (item.category !== "commute" || item.mode === (walk ? "walking" : "transit")) &&
          selectedHomes.some(home => home.id === item.homeId) && rules.some(rule => rule.category === item.category)
          && (!item.errorCode || selectedHomes.length > homes.length)), setProgress, walk);
      setEvidence(routeEvidence);
      await runEvaluation(routeEvidence, selectedHomes, rules);
    } catch (cause) {
      lastEvaluatedKey.current = "";
      setError(cause instanceof Error ? cause.message : "路线计算失败，请检查高德地图配置后重试。");
    } finally {
      setCalculating(false);
    }
  };

  const applyScenario = (scenario: "commute" | "pair" | "amenities") => {
    setActiveScenario(scenario);
    setPhrase("");
    setEditor(null);
    advisor.clear(true);
    setWalking(true);
    const minutes = scenario === "amenities" ? 45 : 30;
    const next = requirements.map(rule => rule.category === "commute"
      ? { ...rule, metric: "durationSec" as const, maxValue: minutes * 60 } : rule);
    setRequirements(next);
    setWeight(scenario === "commute" ? 70 : scenario === "pair" ? 50 : 30);
    setOrder(scenario === "amenities" ? "配套最全" : scenario === "pair" ? "通勤最短" : "综合评分");
    setPairExpanded(scenario === "pair");
    setView("列表");
    if (workplace && homes.length >= 2) void compare(homes, true, next);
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

  const updateRequirement = (category: Category, update: Partial<Pick<Requirement, "required" | "maxValue" | "metric">>) => {
    setGroup(null);
    setRequirements(current => current.map(item => item.category === category ? { ...item, ...update } : item));
  };

  const applyRules = (changes: Requirement[], walk = walking, replace = false) => {
    const next = new Map((replace ? [] : requirements).map(rule => [rule.category, rule]));
    changes.forEach(rule => next.set(rule.category, rule));
    const rules = [...next.values()].sort((a, b) => Object.keys(places).indexOf(a.category) - Object.keys(places).indexOf(b.category));
    setRequirements(rules);
    if (walking !== walk) {
      setWalking(walk);
      focus("all", "commute");
    }
    if (evidence && (walking !== walk || rules.some(rule => !evidence.some(item => item.category === rule.category)))) {
      void compare(homes, walk, rules);
    }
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
  useEffect(() => {
    if (comparison && !comparisonPending && ranked.length === 0 && !group && matchMedia("(max-width: 920px)").matches) {
      document.getElementById("results")?.scrollIntoView({ block: "start", behavior: "instant" });
    }
  }, [comparison, comparisonPending, ranked.length, group]);
  const groups = comparison ? [
    { key: requirements.some(item => item.required) ? "meets_requirements" : "comparison_only", title: requirements.some(item => item.required) ? "符合条件" : "仅对比", items: ranked },
    { key: "needs_review", title: "待核实", items: comparison.homes.filter(home => home.status === "needs_review") },
    { key: "not_met", title: "不符合", items: comparison.homes.filter(home => home.status === "not_met") },
  ] as const : [];
  const awaitingReview = !ranked.length && !!groups[1]?.items.length;
  const active = groups.find(item => item.key === group && item.items.length) ?? groups[awaitingReview ? 1 : 0];
  const scores = useScores(homes, sessions, comparison, comparison ? scoreRequests : [], weight);
  const unscored = active?.items.filter(item => scores.get(item.homeId)?.idle) ?? [];
  const visible = comparison && active?.items.length ? {
    ...comparison, homes: ordered(active.items, scores, order),
    evidence: comparison.evidence.filter(item => active.items.some(home => home.homeId === item.homeId)),
  } : null;
  useEffect(() => {
    if (!comparison || comparisonPending || !active?.items.length) return;
    const key = JSON.stringify([workplace?.id, comparison.homes.map(home => home.homeId)]);
    if (autoScoredKey.current === key) return;
    autoScoredKey.current = key;
    const ids = ordered(active.items, scores, "通勤最短").slice(0, 3)
      .filter(item => !scoreRequests.includes(item.homeId))
      .filter(item => {
        const home = homes.find(candidate => candidate.id === item.homeId);
        const session = home && sessions.get(homeKey(home));
        return !session || !Object.values(places).every(name =>
          session.results.has(serviceTypes.find(type => type.name === name)!));
      }).map(item => item.homeId);
    if (ids.length) setScoreRequests(previous => [...new Set([...previous, ...ids])]);
  }, [comparison, comparisonPending, active?.items, scores, workplace?.id, scoreRequests, sessions, homes]);
  const current = visible?.homes.find(home => home.homeId === mapSelection.home) ?? visible?.homes[0];
  useEffect(() => {
    if (view === "地图" && current && current.homeId !== mapSelection.home) {
      setMapSelection(prev => ({ ...prev, home: current.homeId }));
    }
  }, [view, current?.homeId, mapSelection.home]);
  const location = homes.find(home => home.id === current?.homeId);
  useEffect(() => { setTrip(null); }, [current?.homeId]);
  const localTrip = trip && trip.home.id === current?.homeId ? trip : null;
  const selected = visible?.evidence.filter(item => item.homeId === current?.homeId) ?? [];
  const route = selected.find(item => item.category === mapSelection.category);
  const focus = (home: string, category = mapSelection.category) =>
    setMapSelection(prev => ({ ...prev, home, category, selectedRouteId: null }));
  const removeRule = (category: Category) => {
    if (category === "commute") updateRequirement("commute", { required: false });
    else {
      if (mapSelection.category === category) focus("all", "commute");
      setRequirements(current => current.filter(item => item.category !== category));
    }
  };
  const chips = <div className="filter-chips">
    {requirements.map(rule => <span key={rule.id}>{rule.category === "commute" && !rule.required
      ? (walking ? "步行通勤 · 仅对比" : "公交通勤 · 仅对比") : describe(rule, walking)}
      {(rule.required || rule.category !== "commute") && <button disabled={calculating}
        aria-label={"删除条件 " + requirementLabel(rule.category)} onClick={() => removeRule(rule.category)}>×</button>}
    </span>)}
    {requirements.length === 1 && <small>生活配套未设置</small>}
  </div>;
  const showMap = (home: string) => {
    const issue = comparison?.verdicts.find(v => v.homeId === home && (v.status === "fail" || v.status === "unknown"));
    const category = requirements.find(r => r.id === issue?.requirementId)?.category ?? "commute";
    setTrip(null);
    focus(home, category);
    setView("列表");
    requestAnimationFrame(() => document.querySelector(".map-workspace")?.scrollIntoView({ block: "center", behavior:"smooth" }));
  };
  const changed = !walking || requirements.length > 1 || !requirements[0].required ||
    requirements[0].metric !== "durationSec" || requirements[0].maxValue !== INITIAL_REQUIREMENTS[0].maxValue;
  const changeMode = (walk: boolean) => {
    if (walking === walk) return;
    const commute = requirements[0];
    applyRules(!walk && commute.metric === "distanceM" ?
      [{ ...INITIAL_REQUIREMENTS[0], required: commute.required }] : [], walk);
  };

  return (
    <div className={"app-shell" + (picks.length ? " has-picks" : "")}>
      <header className="site-header">
        <span className="brand">
          <img src="/favicon.svg" width="34" height="34" alt="" />住这儿
        </span>
        <h1>日常路线对比</h1>
        <button className="header-ai" onClick={() => {
          setEditor("phrase");
          requestAnimationFrame(() => document.getElementById("query-phrase")?.focus());
        }}>AI 智能选房 ✦</button>
        <button onClick={() => {
          if (!comparison) {
            document.querySelector<HTMLButtonElement>('.scenario-row button[aria-label="双人折中"]')?.click();
            return;
          }
          setPairExpanded(true);
          requestAnimationFrame(() => document.querySelector(".pair")?.scrollIntoView({block:"center",behavior:"smooth"}));
        }}>双人通勤 ⇄</button>
      </header>
      {workplace && <div className="result-context" data-testid="recommendation-summary">
        <div className="context-location"><Icon name="map" /><strong>{workplace.label}</strong>
          <button aria-label="更换工作地" disabled={calculating || evaluating} onClick={() => updateWorkplace(null)}>更换</button>
        </div>
        {chips}
        <button aria-label="修改筛选条件" onClick={() => {
          setEditor("filters");
          requestAnimationFrame(() => document.querySelector(".entry-head")?.scrollIntoView({ block: "start" }));
        }}>修改</button>
      </div>}
      <main id="top" className="page-content">
        <div className="comparison-workspace">
            <LocationPicker key={pickerVersion}
              preview={false}
              workplace={workplace}
              homes={homes}
              onWorkplaceChange={updateWorkplace}
              onHomesChange={updateHomes}
              onCompare={compare}
              onRecommend={compare}
              reviewing={reviewing}
              pendingRoutes={!!evidence && requirements.some(rule => !evidence.some(item => item.category === rule.category))}
              comparing={calculating || evaluating}
              error={error}
              onScenario={applyScenario}
              activeScenario={activeScenario}
            >
              <div className="workbench-toolbar">
                <div className="workbench-control-row">
                  <div className="workbench-mode" role="group" aria-label="通勤方式">
                    <strong>通勤</strong>
                    {([true, false] as const).map(walk => <button key={String(walk)} aria-pressed={walking === walk}
                      disabled={calculating || evaluating} onClick={() => changeMode(walk)}>{walk ? "步行" : "公交"}</button>)}
                  </div>
                  <div className="workbench-time" role="group" aria-label="通勤时间上限">
                    <span>时间上限</span>
                    {[15,30,45,60].map(minutes => <button key={minutes} aria-pressed={requirements[0]?.metric === "durationSec" && requirements[0]?.maxValue === minutes * 60}
                      disabled={calculating || evaluating} onClick={() => updateRequirement("commute",{metric:"durationSec",maxValue:minutes*60})}>{minutes} 分</button>)}
                  </div>
                  <label className="workbench-weight">通勤 {weight}% <input type="range" min="10" max="90" step="5"
                    value={weight} aria-label="通勤评分权重" onChange={event => setWeight(Number(event.currentTarget.value))} /> 配套 {100-weight}%</label>
                </div>
                <div className="criteria-line workbench-criteria">
                  <span className="workbench-rule-labels">{requirements.map(rule => <span key={rule.id}>{describe(rule,walking)}</span>)}
                    {requirements.length === 1 && <small>生活配套未设置</small>}</span>
                  <button aria-expanded={editor === "filters"} onClick={() => setEditor(editor === "filters" ? null : "filters")}>{editor === "filters" ? "收起" : "修改"}</button>
                  <button aria-expanded={editor === "phrase"} onClick={() => setEditor(editor === "phrase" ? null : "phrase")}><span aria-hidden="true">✦ </span>一句话设置条件</button>
                </div>
              </div>
              {editor === "filters" && <div className="criteria-editor">
                {requirements.map(rule => <RequirementLimitControl key={rule.id} requirement={rule} walking={walking}
                  disabled={calculating} onMode={changeMode}
                  onLimitChange={(maxValue, metric) => updateRequirement(rule.category, { maxValue, metric })}
                  onRequiredChange={required => updateRequirement(rule.category, { required })}
                  onRemove={() => removeRule(rule.category)} />)}
                <div className="preference-input">
                  {extras.filter(category => !requirements.some(rule => rule.category === category)).map(category =>
                    <button key={category} disabled={calculating} onClick={() => applyRules([defaultRule(category)])} aria-label={`＋ ${places[category]}`}><Icon name={category} />{places[category]} ＋</button>)}
                </div>
                {requirements.length > 1 && <small>配套按高德规划的步行路线筛选。</small>}
                {changed && <button className="reset-filters" disabled={calculating} onClick={() => {
                  setRequirements(INITIAL_REQUIREMENTS);
                  setWeight(60);
                  setTrip(null);
                  advisor.clear(true);
                  setWalking(true);
                  if (!walking && evidence) void compare(homes, true, INITIAL_REQUIREMENTS);
                  setPhrase("");
                  focus("all", "commute");
                }}>恢复默认条件</button>}
              </div>}
              {editor === "phrase" && <div className="quick-input">
                <textarea id="query-phrase" aria-label="一句话设置条件" rows={2} maxLength={240}
                  placeholder="例如：步行上班不超过30分钟，公园800米内，超市500米内"
                  value={phrase} onChange={event => { advisor.clear(); setPhrase(event.currentTarget.value); }} />
                {advisor.enabled && <div className="advice">
                  {reviewing && !advisor.proposal && <button disabled={advisor.busy}
                    onClick={() => void advisor.ask(phrase, requirements, walking)}>{advisor.busy ? "理解中…" : "AI 理解需求"}</button>}
                  {advisor.proposal && <button onClick={() => advisor.clear()}>改用本地识别</button>}
                  <small>点击 AI 才发送输入和筛选偏好，请勿填写住址。{comparison && "试试“多走10分钟，优先看配套”。"}</small>
                </div>}
                {advisor.message && <p role="status">{advisor.message}</p>}
                {reviewing && <div aria-live="polite">
                  <small>{advisor.proposal ? "AI 建议" : "本地识别"} · 确认后更新以下条件，其他条件保留</small>
                  <div className="parsed-tags">
                    {advisor.priority && !advisor.unsupported && <span>优先看{advisor.priority}</span>}
                    {advisor.walk !== undefined && !parsed.rules.some(r => r.category === "commute") && <span>{advisor.walk ? "步行" : "公交"}通勤</span>}
                    {parsed.rules.map(rule => <span key={rule.id}>{describe(rule, parsed.walk ?? walking)}</span>)}
                  </div>
                  {advisor.proposal?.unsupported && <p>部分需求无法核实，仅支持通勤、生活配套和综合评分。</p>}
                  {!!parsed.skipped.length && <p>未识别（请用逗号分隔并注明分钟或米）{parsed.skipped.join("、")}</p>}
                  {(!!parsed.rules.length || (advisor.proposal && !advisor.unsupported)) && <button className="recommendation-run-button" disabled={calculating || advisor.busy} onClick={() => {
                    if (parsed.rules.length || parsed.walk !== undefined) applyRules(parsed.rules, parsed.walk);
                    advisor.confirm();
                    setPhrase("");
                    setEditor(null);
                  }}>确认应用条件</button>}
                  <button className="discard" onClick={() => { setPhrase(""); setEditor(null); }}>取消</button>
                </div>}
              </div>}
              {calculating && <p role="status">{progress}</p>}
            </LocationPicker>

          <div className="comparison-main" id="results">
            {!comparison && !calculating && <section className="empty-workbench">
              <strong>{workplace ? "正在准备工作地周边的小区" : "选择工作地，开始比较日常路线"}</strong>
              <p>{workplace ? "系统会检索附近候选，并自动规划首批路线。" : "输入公司、园区或地铁站，或点上方场景快速开始。"}</p>
            </section>}
            {visible && <div className="result-tools">
              <label>排序 <select aria-label="小区排序" value={order} onChange={e => setOrder(e.target.value as Order)}>
                {["综合评分", "通勤最短", "配套最全"].map(label => <option key={label}>{label}</option>)}
              </select></label>
              <div>{(["列表", "地图"] as const).map(mode => <button key={mode} aria-pressed={view === mode}
                onClick={() => {
                  if (mode === "地图" && current) focus(current.homeId);
                  setView(mode);
                }}>{mode}</button>)}</div>
            </div>}
            {advisor.enabled && !comparisonPending && comparison && <Advice items={ranked} scores={scores} focus={advisor.focus}
              follow={() => {
                setEditor("phrase");
                requestAnimationFrame(() => document.getElementById("query-phrase")?.focus());
              }} />}
            <div className="decision-tools" hidden={!comparison || comparisonPending}>
              <details className="quick-input decision" open={pairExpanded} onToggle={event => setPairExpanded(event.currentTarget.open)}>
                <summary>双人通勤</summary>
                <PairPlanner key={workplace?.id} homes={homes.filter(h => ranked.some(r => r.homeId === h.id))}
                  first={comparison?.evidence ?? []} onMapRoutes={syncPairMap} />
              </details>
              <PlanHistory plan={{rules: requirements, walking, weight}} describe={describe} restore={p => {
                advisor.clear(true);
                setWeight(p.weight);
                applyRules(p.rules, p.walking, true);
              }} />
            </div>
            {view === "列表" && !comparisonPending && unscored.length > 0 && <div className="quick-input advice">
              <button onClick={() => requestScores(unscored.map(item => item.homeId))}>查本组配套与评分</button>
              <small>{unscored.length} 个小区，最多 {unscored.length * 4} 次周边搜索。也可单独查询，未查项不计分。</small>
            </div>}
            {comparison && <div className="result-groups" role="group" aria-label="筛选结果">
              <strong aria-live="polite">{comparisonPending ? "正在更新…" : `已分析 ${comparison.homes.length} 个小区`}</strong>
              {groups.map(item => <button key={item.key} disabled={!item.items.length || comparisonPending} aria-pressed={active?.key === item.key} onClick={() => {
                setGroup(item.key);

                setMapSelection(current => ({ ...current, home: "all", selectedRouteId: null }));
              }}>{item.title} {item.items.length}</button>)}
            </div>}
            {comparison && !comparisonPending && awaitingReview && active?.key === "needs_review" && <aside className="relaxation" role="status">
              {workplace && !workplace.entranceConfirmed && requirements[0].required ? <>
                <strong>请确认通勤终点是否为「{workplace.label}」</strong>
                <p>这 {active.items.length} 个小区都以这里为终点。确认后会按已有路线重新筛选。</p>
                <button onClick={() => updateWorkplace({ ...workplace, entranceSource: "user", entranceConfirmed: true })}>确认通勤终点</button>
                <button onClick={() => updateWorkplace(null)}>更换地点</button>
              </> : <>
                <strong>{active.items.length} 个小区尚不能判断是否符合条件</strong>
                <p>请在“地图与路线”中核对点位或重试缺失的路线。</p>
              </>}
            </aside>}
            {comparison && !comparisonPending && !awaitingReview && <Relaxation comparison={comparison} rules={requirements} count={ranked.length}
              apply={rules => { setRequirements(rules); setGroup(null); setView("列表"); }} />}
            {comparison && !visible && !comparisonPending && <p className="empty-guide">可切换到{groups.filter(g => g.items.length).map(g => "“" + g.title + "”").join("或")}查看具体原因。</p>}
            {calculating && <div className="loading-results" role="status">{progress}
              {[1, 2, 3].map(item => <div key={item} aria-hidden="true"><i /><i /><i /></div>)}
            </div>}
            {view === "列表" && visible && <ResultList items={visible.homes} selectedHome={mapSelection.home} scores={scores} walking={walking}
              lookup={id => requestScores([id])}
              picks={picks} toggle={togglePick} showMap={showMap} comparison={visible} rules={requirements} />}
            {view === "地图" && visible && <div className="home-overview">
              <section className="home-choices" aria-label="选小区查看路线和周边">
                <header>小区<span>{activeRequirement.category === "commute" ? (walking ? "步行通勤" : "公交通勤") : requirementLabel(activeRequirement.category)}</span></header>
                <div className="home-strip">
              {visible.homes.map((home, index) => {
                const items = visible.evidence.filter(item => item.homeId === home.homeId);
                const issue = visible.verdicts.find(item => item.homeId === home.homeId &&
                  item.status === (home.status === "not_met" ? "fail" : "unknown"));
                const problem = requirements.find(rule => rule.id === issue?.requirementId);
                return <button key={home.homeId} className="home-comparison-card" aria-pressed={current?.homeId === home.homeId}
                  style={{ "--candidate-color": CANDIDATE_COLORS[index % CANDIDATE_COLORS.length] } as CSSProperties}
                  onClick={() => { setTrip(null); focus(home.homeId, problem?.category ?? mapSelection.category); }}>
                  <span className="candidate-letter">{candidateLabel(index)}</span>
                  <span className="home-comparison-name" title={home.label}><h3>{home.label}</h3></span>
                  <span className="route-times">{[activeRequirement, ...requirements.filter(rule => rule !== activeRequirement)].map(rule => {
                    const item = items.find(entry => entry.category === rule.category);
                    const verdict = getVerdict(visible, home.homeId, rule.id);
                    return <span key={rule.id} className={comparisonPending ? "" : "metric-" + verdict?.status}>
                      {rule === activeRequirement && <Icon name={rule.category === "commute" && walking ? "walk" : rule.category} />}
                      <span className={rule === activeRequirement ? "primary-label" : undefined}>{rule.category === "commute" ? "通勤" : places[rule.category]}</span>
                      <b>{rule.metric === "distanceM" ? (item?.distanceM == null ? "待查" : item.distanceM + "m")
                        : item?.durationSec == null ? "待查" : formatDuration(item.durationSec)}</b>
                      {!comparisonPending && verdict?.status === "fail" && (rule.metric === "distanceM" ? " · 超距" : " · 超时")}
                      {!comparisonPending && verdict?.status === "unknown" && item?.durationSec != null && " · 待确认"}
                    </span>;
                  })}</span>
                </button>;
              })}
                </div>
              </section>
              {location && <Neighborhood key={homeKey(location)} sessions={sessions} home={location}
                onResults={() => refreshServices(value => value + 1)}
                routes={selected} trip={localTrip} onTrip={setTrip} />}
            </div>}
            {error && <div className="error-banner" role="alert"><span>{error}</span><button onClick={retry}>重试</button></div>}
            <MapWorkspace trip={localTrip} comparison={visible ?? null} walking={walking}
              pairRoutes={visible && pairMap ? pairMap.routes.filter(route => visible.homes.some(home => home.homeId === route.homeId)) : []}
              pairDestination={visible ? pairMap?.target ?? null : null}
              requirements={requirements}
              selection={{ ...mapSelection, home: current?.homeId ?? "all", selectedRouteId: route?.id ?? null }}
              selectedHomes={homes} workplace={workplace} busy={calculating}
              onChange={update => {
                if (update.home || update.category) setTrip(null);
                setMapSelection(prev => ({ ...prev, ...update }));
              }}
              heading={current && visible ? candidateLabel(visible.homes.indexOf(current)) + " · " + current.label
                : workplace ? workplace.label + " · 附近路线" : "工作地周边地图"}
            >
              {current && location && visible && <div className="home-info">
                {localTrip ? <button onClick={() => setTrip(null)}>返回小区通勤与筛选路线</button> : route ? <div className="route-panel" key={route.id}>
                  <div className="route-line">
                    <strong><Icon name={route.mode === "walking" ? "walk" : "commute"} />{route.mode === "walking" ? "步行" : "公交"}到{route.destination.label}</strong>
                    <b>{formatDuration(route.durationSec)}</b>
                  </div>
                  <p>{comparisonPending ? "正在更新" : getVerdictLabel(getVerdict(visible, current.homeId, activeRequirement.id))}
                    {activeRequirement.required && ` · 上限 ${threshold(activeRequirement)}`}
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
                <CommunityReviews key={"review-" + current.homeId} homeId={current.homeId} />
              </div>}
              {!comparison && <div className="home-info"><p>{workplace ? "规划首批小区通勤后，地图会显示路线和直线生活圈。" : "选择工作地后，小区、路线和周边空间信息会显示在这里。"}</p></div>}
            </MapWorkspace>
            {comparison && <><details className="usage-explanation">
              <summary>结果如何计算</summary>
              <p>综合评分由通勤（60 分）与配套（40 分）相加。配套最全按直线 800 米内有记录的超市、菜市场、地铁站、公园类别数排序。卡片展示直线距离，必选配套按规划的步行路线判断。</p>
              <p>通勤按所选公交或步行方式规划；每个小区按选定类别搜索 5 公里内的设施，优先检查最近的 3 个，再取其中有路线结果且步行时间最短的一条。</p>
              <p>时间或所需路程缺失、端点未确认时，必选项标为“待核实”。缺少路线几何时，地图不绘制直线代替路线。最近搜索词保存在本机，可在搜索框下清空。</p>
            </details>
            <footer className="page-footer"><p>路线时间是高德规划结果，受查询时刻、地点点位和路线服务返回情况影响。</p></footer></>}
          </div>
        </div>
      </main>
      {comparison && <CompareBar picks={picks} scores={scores} toggle={togglePick} />}
    </div>
  );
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

function RequirementLimitControl({ requirement, walking, disabled, onMode, onLimitChange, onRequiredChange, onRemove }: {
  walking: boolean;
  onMode: (walk: boolean) => void;
  onRemove: () => void;
  requirement: Requirement;
  disabled: boolean;
  onLimitChange: (maxValue: number, metric: Requirement["metric"]) => void;
  onRequiredChange: (required: boolean) => void;
}) {
  const { category, required, metric, maxValue } = requirement;
  const commute = category === "commute";
  const label = commute ? "通勤" : places[category];
  const unit = metric === "distanceM" ? 1 : 60;
  const value = maxValue / unit;
  return <div className="rule">
    <div className="rule-row">
      <strong><Icon name={commute && walking ? "walk" : category} />{label}</strong>
      {commute ? <div className="mode-picker" aria-label="通勤方式">
        {[true, false].map(walk => <button key={String(walk)} disabled={disabled}
          aria-pressed={walking === walk} onClick={() => onMode(walk)}>{walk ? "步行" : "公交"}</button>)}
      </div> : null}
      {(!commute || metric === "distanceM") && <label>≤ <input type="number" aria-label={label + "上限"} min={1} max={unit === 1 ? 5000 : 120}
        key={metric + maxValue} defaultValue={value} onBlur={event => {
          if (event.currentTarget.validity.valid && event.currentTarget.valueAsNumber > 0) onLimitChange(event.currentTarget.valueAsNumber * unit, metric);
          else event.currentTarget.value = String(value);
        }} onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }} />{unit === 1 ? "m" : "分钟"}</label>}
      <button role="switch" aria-label={`将${label}设为必须条件`} disabled={disabled} aria-checked={required}
        onClick={() => onRequiredChange(!required)}>{required ? "✓ 必须" : "仅对比"}</button>
      {!commute && <button disabled={disabled} aria-label={`移除${label}`} onClick={onRemove}>×</button>}
    </div>
    {commute && metric === "distanceM" && <small>按步行路线距离筛选。选择下方分钟数可改为限时，切换公交默认 30 分钟。</small>}
    {commute && <div className="presets">{[15, 30, 45, 60].map(minutes =>
      <button key={minutes} disabled={disabled} aria-pressed={metric === "durationSec" && minutes === value}
        onClick={() => onLimitChange(minutes * 60, "durationSec")}>{minutes} 分钟</button>)}</div>}
  </div>;
}
