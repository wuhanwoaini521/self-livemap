import { Trial, Budget, Usage, rentLabel, type Quotes } from "./Tools";
import { UiIcon } from "./UiIcon";
import { useCallback, useEffect, useReducer, useRef, useState, type CSSProperties } from "react";
import { Conclusion, Delta, Trace, measurements, type Baseline, type Intent } from "./Agent";
import { Drawer, type Snap } from "./Drawer";
import { travelLabels, type TravelMode, places, type Facility } from "./types";
import { reevaluateComparison } from "./api";
import { homeKey, Neighborhood, type LocalTrip } from "./Neighborhood";
import { calculateAMapEvidence, nearbyServices, serviceTypes, type NeighborhoodSession } from "./amapRoutes";
import { CompareBar, ResultList, categories, ordered, useScores, verifiedRoute, type Order } from "./Results";
import { LocationPicker } from "./LocationPicker";
import { gains, Recommendation, Advice, ChangePreview, useAdvisor } from "./Advisor";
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

const exampleRequest = "我在大连海事大学上班，步行不超过20分钟，周边要方便买菜";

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

function describe(rule: Requirement, walk: TravelMode) {
  const label = rule.category === "commute" ? travelLabels[walk] + "通勤" : places[rule.category];
  return label + " ≤ " + threshold(rule) + (rule.required ? "" : "（仅对比）");
}

function parsePreferences(text: string) {
  const rules = new Map<Category, Requirement>();
  const skipped: string[] = [];
  let walk: TravelMode | undefined;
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
      walk = /公交/.test(part) ? "transit" : /骑行/.test(part) ? "riding" : distance || /步行/.test(part) ? "walking" : undefined;
    }
    rules.set(category, { ...defaultRule(category), metric: distance ? "distanceM" : "durationSec",
      maxValue: distance ? value : value * 60, required: !/最好|仅对比|参考|偏好/.test(part) });
  }
  return { rules: [...rules.values()], skipped, walk };
}

export function App() {
  const [session, restart] = useReducer((n: number) => n + 1, 0);
  return <Workspace key={session} onHome={restart} />;
}

function Workspace({ onHome }: { onHome: () => void }) {
  const [workplace, setWorkplace] = useState<LocationRef | null>(null);
  const [quotes, setQuotes] = useState<Quotes>({});
  const [budget, setBudget] = useState("");
  const [onDemand, setOnDemand] = useState(() => {
    if (new URLSearchParams(window.location.search).get("economy") === "1") return true;
    try { return localStorage.getItem("livemap.onDemand") === "1"; } catch { return false; }
  });
  const [homes, setHomes] = useState<LocationRef[]>([]);
  const [requirements, setRequirements] = useState<Requirement[]>(() => INITIAL_REQUIREMENTS.map(item => ({ ...item })));
  const [evidence, setEvidence] = useState<Evidence[] | null>(null);
  const [comparison, setComparison] = useState<ComparisonResponse | null>(null);
  const [group, setGroup] = useState<HomeResult["status"] | null>(null);
  const [order, setOrder] = useState<Order>("综合评分");
  const [weight, setWeight] = useState(60);
  const [activeScenario, setActiveScenario] = useState<"commute" | "pair" | "amenities" | null>(null);
  const [baseline, setBaseline] = useState<Baseline | null>(null);
  const [pairSort, setPairSort] = useState(false);
  const [pairState, setPairState] = useState({ ids: [] as string[], busy: false, error: false });
  const updatePairRanking = useCallback((ids: string[], busy: boolean, error: boolean) => {
    setPairState(previous => previous.busy === busy && previous.error === error &&
      previous.ids.length === ids.length && ids.every((id, i) => previous.ids[i] === id)
      ? previous : {ids, busy, error});
  }, []);
  const [pairExpanded, setPairExpanded] = useState(false);
  const [pairMap, setPairMap] = useState<{ target: LocationRef; routes: Evidence[] } | null>(null);
  const syncPairMap = useCallback((target: LocationRef | null, routes: Evidence[]) => {
    setPairMap(target ? { target, routes } : null);
  }, []);
  const [view, setView] = useState<"列表" | "地图">("列表");
  const [workspaceTab, setWorkspaceTab] = useState<"candidates" | "tools">("candidates");
  const [picks, setPicks] = useState<string[]>([]);
  const [scoreRequests, setScoreRequests] = useState<string[]>([]);
  const [, refreshServices] = useState(0);
  const requestScores = (ids: string[]) => setScoreRequests(previous => [...new Set([...previous, ...ids])]);
  const [pickerVersion, setPickerVersion] = useState(0);
  const [initialSearch, setInitialSearch] = useState("");
  const [checkNearby, setCheckNearby] = useState(true);
  const [pendingNames, setPendingNames] = useState<string[]>([]);
  const [shortlist, setShortlist] = useState<{ ids: string[]; names: string[] }>();
  const togglePick = (id: string) => setPicks(prev => prev.includes(id)
    ? prev.filter(item => item !== id) : prev.length < 3 ? [...prev, id] : prev);
  const [phrase, setPhrase] = useState("");
  const [editor, setEditor] = useState<"filters" | "phrase" | "weight" | null>(null);
  const advisor = useAdvisor();
  const parsed = advisor.proposal ? { rules: advisor.rules, walk: advisor.walk, skipped: [] } : parsePreferences(phrase);
  const destination = advisor.proposal?.workplace;
  const changingPlace = !!destination && destination !== workplace?.label;
  const proposedCommute = parsed.rules.find(r => r.category === "commute") ?? requirements[0];
  const reviewing = editor === "phrase" && !!phrase.trim();
  const [progress, setProgress] = useState("");
  const [calculating, setCalculating] = useState(false);
  const [evaluating, setEvaluating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sessions] = useState(() => new Map<string, NeighborhoodSession>());
  const [trip, setTrip] = useState<LocalTrip | null>(null);
  const [travel, setTravel] = useState<TravelMode>("walking");
  const [panel, setPanel] = useState<HTMLDivElement | null>(null);
  const [routePreview, setRoutePreview] = useState(false);
  const [snap, setSnap] = useState<Snap>("half");
  const [inset, setInset] = useState(0);
  const autoScored = useRef(false);
  const [pairSummary, setPairSummary] = useState("");
  useEffect(() => {
    advisor.clear();
  }, [editor, requirements, travel]);
  const [mapSelection, setMapSelection] = useState<MapSelection>({
    category: "commute", home: "all", routesVisible: true, rangeVisible: true, radiusM: 750, selectedRouteId: null,
  });
  const lastEvaluatedKey = useRef("");
  const homeIds = homes.map(home => home.id);
  const homeIdsKey = JSON.stringify(homeIds);
  const currentEvaluationKey = evaluationKey(homeIds, requirements);
  const activeRequirement = requirements.find(item => item.category === mapSelection.category) ?? requirements[0];
  const comparisonPending = calculating || evaluating || Boolean(evidence && currentEvaluationKey !== lastEvaluatedKey.current);

  const clearComparison = () => {
    setBaseline(null);
    setPairSort(false);
    setEvidence(null);
    setEvaluating(false);
    setComparison(null);
    setError(null);

    lastEvaluatedKey.current = "";
  };

  const updateWorkplace = (location: LocationRef | null) => {
    setBaseline(null);
    if (!workplace && location && editor === "phrase") {
      setEditor(null);
      advisor.clear();
    }
    if (!location) { autoScored.current = false; setQuotes({}); }
    if (workplace?.id !== location?.id) {
      setRoutePreview(false);
      setSnap("half");
    }
    if (workplace && workplace.id !== location?.id) {
      setPairExpanded(false);
      setPairSort(false);
      setPairState({ids: [], busy: false, error: false});
      setPairMap(null);
      setPairSummary("");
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
    setWorkspaceTab("candidates");
    setPicks([]);
    if (!location) {
      setInitialSearch("");
      setShortlist(undefined);
      setPendingNames([]);
      setPickerVersion(n => n + 1);
      setEditor(null);
      window.scrollTo({ top: 0, behavior: "instant" });
      requestAnimationFrame(() => document.getElementById("workplace-search")?.focus());
    }
    if (workplace) setHomes([]);
    clearComparison();
  };

  const updateHomes = (locations: LocationRef[]) => {
    setBaseline(null);
    const retained = new Set(locations.map(homeKey));
    setScoreRequests(prev => prev.filter(id => locations.some(home => home.id === id)));
    for (const key of sessions.keys()) if (!retained.has(key)) sessions.delete(key);
    setPicks(prev => prev.filter(id => locations.some(home => home.id === id)));
    setHomes(locations);
    setQuotes(prev => Object.fromEntries(locations.flatMap(h => prev[h.id] ? [[h.id,prev[h.id]]] : [])));
    if (evidence && locations.length === homes.length && locations.every((home, i) => home.id === homes[i].id)) {
      setEvidence(evidence.map(item => ({ ...item, origin: locations.find(home => home.id === item.homeId)! })));
      lastEvaluatedKey.current = "";
      return;
    }
    clearComparison();
    setMapSelection(current => ({ ...current, home: "all", selectedRouteId: null }));
  };

  const confirmDestination = (evidenceId: string) => {
    setBaseline(null);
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

  const compare = async (selectedHomes: LocationRef[] = homes, walk = travel, rules = requirements, retryId?: string) => {
    if (calculating || !workplace || selectedHomes.length < 2 || selectedHomes.length > 20) return;
    if (selectedHomes !== homes || retryId) setBaseline(null);
    setHomes(selectedHomes);
    setProgress("准备规划路线…");
    setGroup(null);
    setSnap("half");
    setMapSelection(current => ({ ...current, home: "all", selectedRouteId: null }));
    setCalculating(true);
    setError(null);
    setComparison(null);
    setEvidence(null);

    try {
      const routeEvidence = await calculateAMapEvidence(selectedHomes, workplace,
        rules.map(item => item.category), (evidence ?? []).filter(item =>
          (item.category !== "commute" || item.mode === walk) &&
          selectedHomes.some(home => home.id === item.homeId) && rules.some(rule => rule.category === item.category)
          && item.id !== retryId), setProgress, walk);
      setEvidence(routeEvidence);
      await runEvaluation(routeEvidence, selectedHomes, rules);
    } catch (cause) {
      lastEvaluatedKey.current = "";
      setError(cause instanceof Error ? cause.message : "路线计算失败，请检查网络后重试。");
    } finally {
      setCalculating(false);
    }
  };

  const applyScenario = (scenario: "commute" | "pair" | "amenities") => {
    setPendingNames([]);
    setShortlist(undefined);
    setBaseline(null);
    setPairSort(false);
    setActiveScenario(scenario);
    setPhrase("");
    setEditor(null);
    advisor.clear(true);
    setTravel("walking");
    const minutes = scenario === "amenities" ? 45 : 30;
    const next = requirements.map(rule => rule.category === "commute"
      ? { ...rule, metric: "durationSec" as const, maxValue: minutes * 60 } : rule);
    setRequirements(next);
    setWeight(scenario === "commute" ? 70 : scenario === "pair" ? 50 : 30);
    setOrder(scenario === "amenities" ? "配套最全" : scenario === "pair" ? "通勤最短" : "综合评分");
    setPairExpanded(scenario === "pair");
    setView("列表");
    if (workplace && homes.length >= 2) void compare(homes, "walking", next);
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
    setBaseline(null);
    setGroup(null);
    setRequirements(current => current.map(item => item.category === category ? { ...item, ...update } : item));
  };

  const applyRules = (changes: Requirement[], walk = travel, replace = false) => {
    const next = new Map((replace ? [] : requirements).map(rule => [rule.category, rule]));
    changes.forEach(rule => next.set(rule.category, rule));
    const rules = [...next.values()].sort((a, b) => Object.keys(places).indexOf(a.category) - Object.keys(places).indexOf(b.category));
    setRequirements(rules);
    if (travel !== walk) {
      setTravel(walk);
      focus("all", "commute");
    }
    if (evidence && (travel !== walk || rules.some(rule => !evidence.some(item => item.category === rule.category)))) {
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
  const groups = comparison ? [
    { key: requirements.some(item => item.required) ? "meets_requirements" : "comparison_only", title: requirements.some(item => item.required) ? "符合条件" : "仅对比", items: ranked },
    { key: "needs_review", title: "待核实", items: comparison.homes.filter(home => home.status === "needs_review") },
    { key: "not_met", title: "不符合", items: comparison.homes.filter(home => home.status === "not_met") },
  ] as const : [];
  const awaitingReview = !ranked.length && !!groups[1]?.items.length;
  const active = groups.find(item => item.key === group && item.items.length) ?? groups[awaitingReview ? 1 : 0];
  useEffect(() => {
    if (!comparison || comparisonPending || (autoScored.current && !pendingNames.length)) return;
    const ids = comparison.evidence.filter(route => route.category === "commute" && verifiedRoute(route) &&
      route.durationSec != null && ranked.some(home => home.homeId === route.homeId))
      .sort((a, b) => a.durationSec! - b.durationSec!).slice(0, 2).map(route => route.homeId);
    if (ids.length) {
      autoScored.current = true;
      if (pendingNames.length) setShortlist({ ids, names: pendingNames });
      else if (!onDemand) requestScores(ids);
      setPendingNames([]);
    }
  }, [comparison, comparisonPending, pendingNames, onDemand]);
  const scores = useScores(homes, sessions, comparison, comparison ? scoreRequests : [], weight, comparison ? shortlist : undefined);
  const unscored = active?.items.filter(item => scores.get(item.homeId)?.idle) ?? [];
  const pairActive = pairSort && pairState.ids.length > 0 && !!pairMap && !pairState.busy;
  const sorted = ordered(ranked, scores, order);
  const leaders = pairActive ? pairState.ids.flatMap(id => sorted.filter(item => item.homeId === id)) : sorted;
  const values = measurements(leaders, scores);
  const visible = comparison && active?.items.length ? {
    ...comparison, homes: pairActive && active.items === ranked
      ? [...leaders, ...sorted.filter(item => !values.has(item.homeId))]
      : ordered(active.items, scores, order),
    evidence: comparison.evidence.filter(item => active.items.some(home => home.homeId === item.homeId)),
  } : null;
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
    setMapSelection(prev => prev.home === home && prev.category === category && !prev.selectedRouteId
      ? prev : { ...prev, home, category, selectedRouteId: null });
  const removeRule = (category: Category) => {
    setBaseline(null);
    if (category === "commute") updateRequirement("commute", { required: false });
    else {
      if (mapSelection.category === category) focus("all", "commute");
      setRequirements(current => current.filter(item => item.category !== category));
    }
  };
  const showMap = (home: string, scroll = true) => {
    setTrip(null);
    focus(home);
    setView("列表");
    if (scroll && inset) { setRoutePreview(true); setSnap("collapsed"); }
  };
  const openDetails = (id: string) => {
    showMap(id, false);
    setWorkspaceTab("candidates");
    setView("地图");
    if (inset) setSnap("full");
  };
  const comparisonReady = !!comparison && !comparisonPending;
  const changed = travel !== "walking" || requirements.length > 1 || !requirements[0].required ||
    requirements[0].metric !== "durationSec" || requirements[0].maxValue !== INITIAL_REQUIREMENTS[0].maxValue;
  const changeMode = (walk: TravelMode) => {
    if (travel === walk) return;
    const commute = requirements[0];
    applyRules(walk !== "walking" && commute.metric === "distanceM" ?
      [{ ...INITIAL_REQUIREMENTS[0], required: commute.required }] : [], walk);
  };

  const failures = homes.flatMap(home => {
    const session = sessions.get(homeKey(home));
    if (!session) return [];
    const types = [...session.results.values()].filter(r => r.failed).map(r => r.type);
    return types.length ? [{home, session, types}] : [];
  });
  let done = 0, pending = 0;
  for (const home of homes) {
    const session = sessions.get(homeKey(home));
    const requested = scoreRequests.includes(home.id) ? categories : categories.filter(type =>
      shortlist?.ids.includes(home.id) && shortlist.names.includes(type.name));
    const queue = new Set([...(session?.loadingDetails ? serviceTypes : requested), ...(session?.pending.keys() ?? [])]);
    pending += [...queue].filter(type => !session?.results.has(type)).length;
    done += [...(session?.results.values() ?? [])].filter(item => !item.failed).length;
  }
  const [retrying, setRetrying] = useState(false);
  const retryController = useRef<AbortController | null>(null);
  useEffect(() => () => retryController.current?.abort(), [homeIdsKey, workplace]);
  async function retryMissing() {
    if (retrying) return;
    setRetrying(true);
    const controller = new AbortController();
    retryController.current = controller;
    try {
      for (const {home, session, types} of failures) {
        if (controller.signal.aborted || sessions.get(homeKey(home)) !== session) break;
        types.forEach(type => session.results.delete(type));
        await nearbyServices(home, session, controller.signal,
          () => refreshServices(n => n + 1), types);
      }
    } finally { retryController.current = null; setRetrying(false); }
  }
  const trace = (workplace || advisor.busy || advisor.message) && <Trace
    parsing={advisor.busy} rejected={!!advisor.message} constraints={requirements.length}
    planning={calculating && !evidence} progress={progress} evaluating={comparisonPending}
    error={!!error} ready={!!comparison} eligible={values.size}
    routes={[...(evidence ?? []), ...(pairMap?.routes.filter(r => ranked.some(h => h.homeId === r.homeId)) ?? [])]}
    pairBusy={pairState.busy} pairError={pairState.error}
    poi={{done, pending: pending + Number(retrying && !pending), failed: failures.reduce((n,f) => n + f.types.length, 0)}}
    retry={() => void retryMissing()} />;
  const options = comparison && !comparisonPending ? gains(comparison, requirements) : [];
  function relax(rules: Requirement[]) {
    if (!comparison || !evidence || comparisonPending) return;
    autoScored.current = true;
    setBaseline({label:"放宽一项", values, comparison, evidence, travel, weight, order, requirements,
      selection:mapSelection, group, pair:pairActive});
    setPairSort(false);
    setRequirements(rules);
    setGroup(null);
    setTrip(null);
    setView("列表");
  }

  function undo() {
    if (!baseline || calculating || evaluating) return;
    lastEvaluatedKey.current = evaluationKey(homeIds, baseline.requirements);
    setTravel(baseline.travel);
    setWeight(baseline.weight);
    setOrder(baseline.order);
    setPairSort(baseline.pair);
    setRequirements(baseline.requirements);
    setEvidence(baseline.evidence);
    setComparison(baseline.comparison);
    setMapSelection(baseline.selection);
    setGroup(baseline.group);
    setTrip(null);
    setError(null);
    setBaseline(null);
  }
  function simulate(intent: Intent, label: string) {
    if (!comparison || !evidence || comparisonPending) return;
    if (intent === "pair" && !pairState.ids.length) {
      setWorkspaceTab("tools");
      setPairExpanded(true);
      if (inset) setSnap("full");
      requestAnimationFrame(() => document.getElementById("pair-planner")?.scrollIntoView({block:"center"}));
      return;
    }
    setBaseline({label, values, comparison, evidence, travel, weight, order, requirements,
      selection: mapSelection, group, pair: pairActive});
    setGroup(null);
    setTrip(null);
    setView("列表");
    setPairSort(intent === "pair");
    if (intent === "travel") {
      changeMode(travel === "riding" ? "walking" : "riding");
    } else {
      setOrder("综合评分");
      if (intent === "weight") setWeight(weight > 30 ? 30 : 75);
      focus(intent === "pair" ? pairState.ids[0] : "all", "commute");
    }
  }

  function openRequest() {
    if (editor === "phrase") {
      setEditor(null);
      return;
    }
    setEditor("phrase");
    requestAnimationFrame(() => document.getElementById("query-phrase")?.focus({ preventScroll: true }));
  }
  const phrasePanel = editor === "phrase" ? <div className="quick-input phrase-panel">
    <textarea id="query-phrase" aria-label="一句话设置条件" rows={2} maxLength={240}
      placeholder="说说工作地点、通勤时间和周边需求"
      value={phrase} onChange={event => { advisor.clear(); setPhrase(event.currentTarget.value); }} />
    {!workplace && !phrase && <button className="request-example" onClick={() => {
      advisor.clear();
      setPhrase(exampleRequest);
      document.getElementById("query-phrase")?.focus();
    }}>填入示例 · {exampleRequest}</button>}
    {advisor.enabled && !advisor.proposal && <small>点击 AI 才发送需求和偏好，请勿填写住址。</small>}
    {advisor.message && <p role="status">{advisor.message}</p>}
    {reviewing && <div aria-live="polite">
      {advisor.proposal ? <div className="intent-card">
        <strong>AI 理解的选房需求</strong>
        <dl>
          <dt>工作地</dt><dd>{destination || workplace?.label || "待选择"}{changingPlace && " · 待高德匹配"}</dd>
          <dt>通勤</dt><dd>{travelLabels[parsed.walk ?? travel]} · {proposedCommute.required ? "必须" : "优先"}在 {threshold(proposedCommute)} 内</dd>
          {advisor.proposed.length > 0 && <><dt>附近配套</dt><dd>{advisor.proposed.map(key => places[key]).join("、")}</dd></>}
          {parsed.rules.filter(r => r.category !== "commute").map(r => <div key={r.id}><dt>路线条件</dt><dd>{describe(r, "walking")}</dd></div>)}
        </dl>
        {advisor.proposed.length ? <>
          <p>先看通勤目标内，再比直线 800 米内的配套覆盖。</p>
          <label><input type="checkbox" checked={checkNearby} onChange={e => setCheckNearby(e.target.checked)} />
            补查通勤最快的两处，最多 {advisor.proposed.length * 2} 次配套搜索</label>
        </> : <span>优先看{advisor.priority}</span>}
        {changingPlace && workplace && <p>确认后替换当前工作地并清空旧候选。</p>}
      </div> : <div className="parsed-tags">
        <small>本地识别</small>
        {parsed.rules.map(rule => <span key={rule.id}>{describe(rule, parsed.walk ?? travel)}</span>)}
      </div>}
      {advisor.proposal?.unsupported && <p>部分需求无法核实，仅支持通勤、生活配套和综合评分。</p>}
      {!changingPlace && comparison && !comparisonPending && <ChangePreview comparison={comparison} rules={requirements}
        changes={parsed.rules} modeChanged={(parsed.walk ?? travel) !== travel} />}
      {!!parsed.skipped.length && <p>有 {parsed.skipped.length} 项未识别，请分句注明分钟或米。</p>}
      <div className="phrase-actions">
      {advisor.enabled && !advisor.proposal && <button disabled={advisor.busy}
        onClick={() => void advisor.ask(phrase, requirements, travel)}>{advisor.busy ? "理解中…" : "AI 理解需求"}</button>}
      {(!!parsed.rules.length || (advisor.proposal && !advisor.unsupported)) && <button className="apply-phrase" disabled={calculating || advisor.busy} onClick={() => {
        if (changingPlace) {
          updateWorkplace(null);
          setInitialSearch(destination);
          setRequirements(current => {
            const merged = new Map(current.map(rule => [rule.category, rule]));
            parsed.rules.forEach(rule => merged.set(rule.category, rule));
            return [...merged.values()];
          });
          setTravel(parsed.walk ?? travel);
          focus("all", "commute");
        } else if (parsed.rules.length || parsed.walk !== undefined) applyRules(parsed.rules, parsed.walk);
        if (advisor.proposal) {
          autoScored.current = true;
          setPendingNames(checkNearby ? advisor.proposed.map(key => places[key]) : []);
          setShortlist(undefined);
        }
        advisor.confirm();
        setPhrase("");
        setEditor(null);
      }}>{changingPlace ? "确认并开始智能选房" : "确认应用条件"}</button>}
      {advisor.proposal && <button onClick={() => advisor.clear()}>改用本地识别</button>}
      <button className="discard" onClick={() => { setPhrase(""); setEditor(null); }}>取消</button>
      </div>
    </div>}
  </div> : null;
  return (
    <div className={"app-shell" + (picks.length ? " has-picks" : "")}>
      {new URLSearchParams(window.location.search).get("trial") === "1" && <Trial picks={picks.length}/>}
      <header className="site-header">
        <button type="button" className="brand" onClick={onHome} aria-label="住这儿，返回首页">
          <img src="/favicon.svg" width="34" height="34" alt="" />住这儿
        </button>
        <h1>基于高德地图的 AI 空间选房决策助手</h1>
      </header>
      <main id="top" className="page-content">
        <div className="comparison-workspace">
            <LocationPicker panel={panel} key={pickerVersion} initialSearch={initialSearch}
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
              {workplace && <div className="context-location" data-testid="recommendation-summary">
                <button type="button" className="home-link" aria-label="返回首页" onClick={onHome}>
                  <UiIcon name="home" />首页
                </button>
                <strong title={workplace.label}>{workplace.label}</strong>
                <button aria-label="更换工作地" disabled={calculating || evaluating} onClick={() => updateWorkplace(null)}>更换</button>
              </div>}
              <div className="workbench-toolbar">
                <div className="workbench-control-row">
                  {inset > 0 && <>
                    <div className="mode-select"><UiIcon name={travel} /><UiIcon name="down" /><select className="mobile-control" aria-label="通勤方式" value={travel} disabled={calculating || evaluating}
                      onChange={e => changeMode(e.target.value as TravelMode)}>
                      {(Object.keys(travelLabels) as TravelMode[]).map(mode => <option key={mode} value={mode}>{travelLabels[mode]}</option>)}
                    </select></div>
                    <div className="limit-select"><UiIcon name="down" /><select className="mobile-control" aria-label="通勤上限" disabled={calculating || evaluating}
                      value={requirements[0].metric === "durationSec" ? requirements[0].maxValue / 60 : ""}
                      onChange={e => updateRequirement("commute", {metric:"durationSec", maxValue:Number(e.target.value) * 60})}>
                      {requirements[0].metric === "distanceM" && <option value="" disabled>{requirements[0].maxValue}米</option>}
                      {requirements[0].metric === "durationSec" && ![15,30,45,60].includes(requirements[0].maxValue / 60) &&
                        <option value={requirements[0].maxValue / 60}>{requirements[0].maxValue / 60}分</option>}
                      {[15,30,45,60].map(minutes => <option key={minutes} value={minutes}>≤{minutes}分</option>)}
                    </select></div>
                    <button className="mobile-control weight-summary" aria-expanded={editor === "weight"}
                      onClick={() => setEditor(editor === "weight" ? null : "weight")}>权重：通勤 {weight}% <span className="accessible-hint">|</span><UiIcon name="split" /> <span>配套 {100 - weight}%</span></button>
                  </>}
                  <div className="travel-controls">
                    <div className="workbench-mode" role="group" aria-label="通勤方式">
                      <strong>通勤</strong>
                      {(Object.keys(travelLabels) as TravelMode[]).map(walk => <button key={String(walk)} aria-pressed={travel === walk}
                        disabled={calculating || evaluating} onClick={() => changeMode(walk)}>{travelLabels[walk]}</button>)}
                    </div>
                    <div className="workbench-time" role="group" aria-label="通勤时间上限">
                      <span>时间上限</span>
                      {[15,30,45,60].map(minutes => <button key={minutes} aria-pressed={requirements[0]?.metric === "durationSec" && requirements[0]?.maxValue === minutes * 60}
                        disabled={calculating || evaluating} onClick={() => updateRequirement("commute",{metric:"durationSec",maxValue:minutes*60})}>{minutes} 分</button>)}
                    </div>
                  </div>
                  <div className="weight-controls">
                    <label className="workbench-weight" data-open={editor === "weight"}>通勤 {weight}% <input type="range" min="10" max="90" step="5"
                      value={weight} aria-label="通勤评分权重" onChange={event => { setPairSort(false); setWeight(Number(event.currentTarget.value)); }} /> 配套 {100-weight}%</label>
                    <button className="filter-entry" aria-expanded={editor === "filters"} onClick={() => setEditor(editor === "filters" ? null : "filters")}>{editor === "filters" ? "收起筛选" : "修改筛选"}<UiIcon name="filters" /></button>
                  </div>
                </div>
                <div className="workbench-actions">
                  <div>
                    <button className="ai-entry" aria-expanded={editor === "phrase"} onClick={openRequest}><UiIcon name="spark" /><span className="ai-label-wide">AI 选房</span><span className="ai-label-compact">AI 选房</span><span className="accessible-hint"> · 一句话设置条件</span></button>
                  </div>

                </div>
              </div>
              {editor === "filters" && <div className="criteria-editor">
                {requirements.map(rule => <RequirementLimitControl key={rule.id} requirement={rule} travel={travel}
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
                  setTravel("walking");
                  if (travel !== "walking" && evidence) void compare(homes, "walking", INITIAL_REQUIREMENTS);
                  setPhrase("");
                  focus("all", "commute");
                }}>恢复默认条件</button>}
              </div>}
              {workplace && phrasePanel}
              {calculating && <p role="status">{progress}</p>}
            </LocationPicker>

          <div className="comparison-main" id="results">
            <MapWorkspace trip={localTrip} comparison={visible ?? null} mode={travel} scores={scores} inset={inset}
              onDetails={openDetails}
              pairRoutes={visible && pairMap ? pairMap.routes.filter(route => visible.homes.some(home => home.homeId === route.homeId)) : []}
              pairDestination={visible ? pairMap?.target ?? null : null}
              requirements={requirements}
              selection={{ ...mapSelection, home: current?.homeId ?? "all", selectedRouteId: route?.id ?? null }}
              selectedHomes={homes} workplace={workplace} busy={calculating}
              onChange={update => {
                if (update.home || update.category) setTrip(null);
                if (update.home && inset && snap === "collapsed") setRoutePreview(true);
                setMapSelection(prev => ({ ...prev, ...update }));
              }}
              heading={current && visible ? candidateLabel(visible.homes.indexOf(current)) + " · " + current.label
                : workplace ? workplace.label + " · 附近路线" : "工作地周边地图"}
            >
              {current && location && visible && <div className="home-info" data-preview={routePreview}>
                {localTrip ? <button onClick={() => setTrip(null)}>返回小区通勤与筛选路线</button> : route ? <div className="route-panel" key={route.id}>
                  <div className="route-line">
                    <strong><Icon name={route.mode === "walking" ? "walk" : "commute"} />{travelLabels[route.mode]}到{route.destination.label}</strong>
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
                    <button disabled={calculating || evaluating} onClick={() => void compare(homes, travel, requirements, route.id)}>重试路线</button>
                    {route.category === "commute" && <button disabled={evaluating} onClick={() => changeMode(travel === "walking" ? "transit" : "walking")}>改用{travel === "walking" ? "公交" : "步行"}通勤</button>}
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
            </MapWorkspace>
            <Drawer snap={snap} onSnap={next => { setRoutePreview(false); setSnap(next); }} onInset={setInset} count={comparison?.homes.length ?? 0}
              detail={view === "地图" && !!visible}>
            {comparisonReady && view === "列表" && <Conclusion items={leaders} values={values}
              order={order} weight={weight} mode={travel} partner={pairMap?.routes} pair={pairActive} paired={!!pairState.ids.length}
              previous={baseline} run={simulate} undo={undo} />}
            {(!comparisonReady || view === "列表") && trace}
            <div ref={setPanel} className={"candidate-slot" + (comparisonReady && view === "地图" ? " detail-hidden" : "")} />
            {workplace && <>
              <div className="workspace-tabs" role="tablist" aria-label="结果页签"
                hidden={!comparisonReady || view !== "列表"}>
                <button type="button" role="tab" id="candidates-tab" aria-selected={workspaceTab === "candidates"}
                  aria-controls="candidates-panel" onClick={() => setWorkspaceTab("candidates")}>候选小区</button>
                <button type="button" role="tab" id="tools-tab" aria-selected={workspaceTab === "tools"}
                  aria-controls="tools-panel" onClick={() => setWorkspaceTab("tools")}>决策工具</button>
              </div>
              <section id="candidates-panel" role="tabpanel" aria-labelledby="candidates-tab"
                className="workspace-panel candidate-panel"
                hidden={!comparisonReady || view !== "列表" || workspaceTab !== "candidates"}>
                <div className="result-toolbar">
                  {visible && <div className="result-tools">
                    <label>排序 <select aria-label="小区排序" value={pairActive ? "双人折中" : order} onChange={e => { setPairSort(false); setOrder(e.target.value as Order); }}>
                      {pairActive && <option disabled>双人折中</option>}
                      {["综合评分", "通勤最短", "配套最全"].map(label => <option key={label}>{label}</option>)}
                    </select></label>
                    <div className="view-switch">{(["列表", "地图"] as const).map(mode => <button key={mode} aria-pressed={view === mode}
                      onClick={() => {
                        if (mode === "地图" && current) focus(current.homeId);
                        setView(mode);
                      }}>{mode}</button>)}</div>
                  </div>}
                  <div className="result-actions">
                    {view === "列表" && !comparisonPending && unscored.length > 0 && <div className="quick-input advice">
                      <button title={`${unscored.length} 个待查，最多 ${unscored.length * 4} 次搜索`}
                        onClick={() => requestScores(unscored.map(item => item.homeId))}>查本组配套与评分 · ≤{unscored.length * 4} 次</button>
                    </div>}
                  </div>
                </div>
                {comparison && <div className="result-groups" role="group" aria-label="筛选结果">
                  <strong aria-live="polite">{comparisonPending ? "正在更新…" : `已分析 ${comparison.homes.length} 个小区`}</strong>
                  {groups.map(item => <button key={item.key} disabled={!item.items.length || comparisonPending} aria-pressed={active?.key === item.key} onClick={() => {
                    setGroup(item.key);
                    setMapSelection(current => ({ ...current, home: "all", selectedRouteId: null }));
                  }}>{item.title} {item.items.length}</button>)}
                </div>}
                {comparison && !comparisonPending && awaitingReview && active?.key === "needs_review" && <aside className="relaxation" role="status">
                  {workplace && !workplace.entranceConfirmed && requirements[0].required ? <div className="confirm-destination">
                    <strong title={workplace.label}>{workplace.label}</strong>
                    <button onClick={() => updateWorkplace({ ...workplace, entranceSource: "user", entranceConfirmed: true })}>确认通勤终点</button>
                    <button onClick={() => updateWorkplace(null)}>更换地点</button>
                  </div> : <>
                    <strong>{active.items.length} 个小区尚不能判断是否符合条件</strong>
                    <p>请在“地图与路线”中核对点位或重试缺失的路线。</p>
                  </>}
                </aside>}
                {comparison && !visible && !comparisonPending && <p className="empty-guide">可切换到{groups.filter(g => g.items.length).map(g => "“" + g.title + "”").join("或")}查看具体原因。</p>}
                {view === "列表" && options.length > 0 && <details className="gain-panel" key={currentEvaluationKey}>
                  <summary>放宽一项 · 最多新增 {Math.max(...options.map(o => o.extra.length))} 个小区</summary>
                  <small>每行独立估算，只计算已核实的现有路线，可撤回。</small>
                  {options.map(o => <div key={o.rule.id + o.maxValue}>
                    <button onClick={() => relax(requirements.map(r => r === o.rule ? {...r,maxValue:o.maxValue} : r))}>{o.label} · +{o.extra.length} 个</button>
                    <p>{o.extra.map(a => a.home.label).join("、")}</p>
                  </div>)}
                </details>}
                {baseline && error && <button disabled={calculating || evaluating} onClick={undo}>撤回推演</button>}
                {view === "列表" && visible && <ResultList items={visible.homes} selectedHome={mapSelection.home} scores={scores} mode={travel}
                  badge={id => <>{rentLabel(quotes[id], budget)}{baseline && !comparisonPending && <Delta before={baseline.values.get(id)} after={values.get(id)} />}</>}
                  lookup={id => requestScores([id])}
                  details={openDetails}
                  picks={picks} toggle={togglePick} showMap={showMap} comparison={visible} rules={requirements} />}
              </section>
              <section id="tools-panel" role="tabpanel" aria-labelledby="tools-tab"
                className="workspace-panel tools-panel"
                hidden={!comparisonReady || view !== "列表" || workspaceTab !== "tools"}>
                <div className="decision-tools" aria-label="决策工具">
                  <details id="pair-planner" className="quick-input decision tool-card" open={pairExpanded} onToggle={event => setPairExpanded(event.currentTarget.open)}>
                    <summary>双人通勤</summary>
                    <PairPlanner origin={workplace} allHomes={homes} rules={requirements}
                      addHomes={next => { autoScored.current = true; void compare(next); }} key={workplace.id} homes={homes.filter(h => ranked.some(r => r.homeId === h.id))}
                      showHome={id => { setGroup(null); focus(id, "commute"); setTrip(null); setView("列表"); if (inset) setSnap("collapsed"); }}
                      first={comparison?.evidence ?? []} onRanking={updatePairRanking} onSummary={setPairSummary} onMapRoutes={syncPairMap} />
                  </details>
                  <Budget homes={homes} quotes={quotes} setQuotes={setQuotes} budget={budget} setBudget={setBudget}
                    eligible={ranked.map(h => h.homeId)} select={id => {setGroup(null); showMap(id);}} />
                  <PlanHistory plan={{rules: requirements, mode: travel, weight}} describe={describe} restore={p => {
                    advisor.clear(true);
                    setWeight(p.weight);
                    applyRules(p.rules, p.mode, true);
                  }} />
                  <div className="tool-card tool-report">
                    {!comparisonPending && comparison && <Advice mode={travel} items={ranked} scores={scores} focus={advisor.focus}
                      comparison={comparison} rules={requirements} pair={pairSummary} preferences={advisor.preferences}
                      openPair={() => {
                        setWorkspaceTab("tools");
                        if (inset) setSnap("full");
                        setPairExpanded(true);
                        requestAnimationFrame(() => document.getElementById("pair-planner")?.scrollIntoView({block:"center"}));
                      }}
                      apply={relax}
                      follow={!advisor.enabled ? undefined : () => {
                        setEditor("phrase");
                        requestAnimationFrame(() => document.getElementById("query-phrase")?.focus());
                      }} />}
                  </div>
                </div>
                <Usage onDemand={onDemand} change={value => {
                  setOnDemand(value);
                  try { localStorage.setItem("livemap.onDemand", value ? "1" : "0"); } catch { /* session only */ }
                }} />
                {comparison && <><details className="usage-explanation">
                  <summary>结果如何计算</summary>
                  <p>综合评分按通勤 {weight}%、配套 {100-weight}% 加权。配套最全按直线 800 米内有记录的超市、菜市场、地铁站、公园类别数排序。卡片展示直线距离，必选配套按规划的步行路线判断。</p>
                  <p>通勤按所选步行、骑行或公交方式规划；每个小区按选定类别搜索 5 公里内的设施，优先检查最近的 3 个，再取其中有路线结果且步行时间最短的一条。</p>
                  <p>时间或所需路程缺失、端点未确认时，必选项标为“待核实”。缺少路线几何时，地图不绘制直线代替路线。最近搜索词保存在本机，可在搜索框下清空。</p>
                </details>
                <footer className="page-footer"><p>路线时间是高德规划结果，受查询时刻、地点点位和路线服务返回情况影响。</p></footer></>}
              </section>
            </>}
            {comparisonReady && view === "地图" && <>
              <div className="detail-header">
                <button type="button" className="detail-back" onClick={() => { setTrip(null); setView("列表"); }}>
                  <span aria-hidden="true">← </span>返回候选列表
                </button>
                {current && <span className="detail-title">{candidateLabel(visible?.homes.indexOf(current) ?? 0)} · {current.label}</span>}
              </div>
              {visible && <div className="home-overview">
                <section className="home-choices" aria-label="选小区查看路线和周边">
                  <header>小区<span>{activeRequirement.category === "commute" ? travelLabels[travel] + "通勤" : requirementLabel(activeRequirement.category)}</span></header>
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
                        {rule === activeRequirement && <Icon name={rule.category === "commute" && travel === "walking" ? "walk" : rule.category} />}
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
                  personalizedTerms={advisor.customPreferences}
                  onResults={() => refreshServices(value => value + 1)}
                  routes={selected} trip={localTrip} onTrip={trip => { setTrip(trip); if (trip && inset) { setRoutePreview(true); setSnap("collapsed"); } }} />}
              </div>}
            </>}
            {!comparisonReady && <>
              {!workplace && <div className="start-panel">
                <span>第一步 · 选工作地</span>
                <h2>从工作地出发，找到合适的家。</h2>
                <p><UiIcon name="spark" />比较真实路线、周边配套和两个人的通勤时间。</p>
                <div className="start-action">
                  <button onClick={openRequest} aria-expanded={editor === "phrase"}><UiIcon name="spark" />{editor === "phrase" ? "收起需求" : "描述我的选房需求"}</button>
                  {advisor.ready && <span className="model-ready" role="status"><span className="ready-badge"><UiIcon name="check" /></span>AI 已就绪</span>}
                </div>
                {phrasePanel}
              </div>}
              {!comparisonReady && !workplace && <button type="button" className="try-say" onClick={() => {
                advisor.clear();
                setPhrase(exampleRequest);
                if (editor === "phrase") {
                  requestAnimationFrame(() => document.getElementById("query-phrase")?.focus({ preventScroll: true }));
                } else {
                  openRequest();
                }
              }}>
                <UiIcon name="spark" />
                <span>试着说：“{exampleRequest}”</span>
              </button>}
              {!comparisonReady && !workplace && <div className="start-guide-block">
                <details className="start-guide" open={!inset}>
                  <summary>如何选房</summary>
                  <ol className="start-steps" aria-label="选房步骤">
                    <li><i>1</i><span><strong>选工作地</strong>——公司、园区或地铁站</span></li>
                    <li><i>2</i><span><strong>设条件</strong>——通勤上限和生活配套，或一句话告诉 AI</span></li>
                    <li><i>3</i><span><strong>比小区</strong>——看真实路线、评分和双人通勤，再决定先看哪套</span></li>
                  </ol>
                </details>
                <p className="start-trust">高德小区与路线估算，不含房源和价格。</p>
              </div>}
              {calculating && <div className="loading-results" role="status">{progress}
                {[1, 2, 3].map(item => <div key={item} aria-hidden="true"><i /><i /><i /></div>)}
              </div>}
            </>}
            {error && <div className="error-banner" role="alert"><span>{error}</span><button onClick={retry}>重试</button></div>}
            </Drawer>
          </div>
        </div>
      </main>
      {comparison && !comparisonPending && <CompareBar quotes={quotes} picks={picks} scores={scores} toggle={togglePick} origin={workplace} homes={homes}>
        <Recommendation items={comparison.homes.filter(h => picks.includes(h.homeId))} scores={scores} focus={advisor.focus}
          preferences={advisor.preferences} commute={requirements[0]} />
      </CompareBar>}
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

function RequirementLimitControl({ requirement, travel, disabled, onMode, onLimitChange, onRequiredChange, onRemove }: {
  travel: TravelMode;
  onMode: (walk: TravelMode) => void;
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
      <strong><Icon name={commute && travel === "walking" ? "walk" : category} />{label}</strong>
      {commute ? <div className="mode-picker" aria-label="通勤方式">
        {(Object.keys(travelLabels) as TravelMode[]).map(walk => <button key={walk} disabled={disabled}
          aria-pressed={travel === walk} onClick={() => onMode(walk)}>{travelLabels[walk]}</button>)}
      </div> : null}
      {(!commute || metric === "distanceM") && <label>≤ <input type="number" aria-label={label + "上限"} min={1} max={unit === 1 ? 5000 : 120}
        key={metric + maxValue} defaultValue={value} onBlur={event => {
          if (event.currentTarget.validity.valid && event.currentTarget.valueAsNumber > 0) onLimitChange(event.currentTarget.valueAsNumber * unit, metric);
          else event.currentTarget.value = String(value);
        }} onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }} />{unit === 1 ? "m" : "分钟"}</label>}
      <button role="switch" aria-label={`将${label}设为必须条件`} disabled={disabled} aria-checked={required}
        onClick={() => onRequiredChange(!required)}>{required ? <><UiIcon name="check" /> 必须</> : "仅对比"}</button>
      {!commute && <button disabled={disabled} aria-label={`移除${label}`} onClick={onRemove}>×</button>}
    </div>
    {commute && metric === "distanceM" && <small>按步行路线距离筛选。选择下方分钟数可改为限时，切换骑行或公交默认 30 分钟。</small>}
    {commute && <div className="presets">{[15, 30, 45, 60].map(minutes =>
      <button key={minutes} disabled={disabled} aria-pressed={metric === "durationSec" && minutes === value}
        onClick={() => onLimitChange(minutes * 60, "durationSec")}>{minutes} 分钟</button>)}</div>}
  </div>;
}
