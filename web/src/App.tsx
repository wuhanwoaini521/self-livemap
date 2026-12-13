import { useEffect, useRef, useState, type CSSProperties } from "react";
import { reevaluateComparison } from "./api";
import { calculateAMapEvidence } from "./amapRoutes";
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

function formatDuration(seconds: number | null): string {
  if (seconds === null) return "暂无路线时间";
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return remainder === 0 ? `${minutes} 分钟` : `${minutes}分${String(remainder).padStart(2, "0")}秒`;
}

function requirementLabel(category: Category): string {
  return category === "commute" ? "公交通勤" : "公园步行";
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

function overallCopy(comparison: ComparisonResponse): { title: string; detail: string } {
  const met = comparison.homes.filter(home => home.status === "meets_requirements").length;
  const failed = comparison.homes.filter(home => home.status === "not_met").length;
  const review = comparison.homes.filter(home => home.status === "needs_review").length;
  switch (comparison.overallStatus) {
    case "only_a_meets":
      return { title: "只有候选 A 满足已设条件", detail: "A 全部满足必须条件，B 至少有一项超出上限。" };
    case "only_b_meets":
      return { title: "只有候选 B 满足已设条件", detail: "B 全部满足必须条件，A 至少有一项超出上限。" };
    case "both_meet":
    case "all_meet":
      return { title: "所有候选都满足已设条件", detail: `共 ${comparison.homes.length} 个小区，当前标为“必须”的项目均达标。` };
    case "both_not_met":
    case "none_meet":
      return { title: "没有候选满足全部硬条件", detail: `有 ${failed} 个小区至少一项必须条件超出上限；可调整时间上限或条件范围。` };
    case "some_meet":
      return { title: `${met} 个候选满足已设条件`, detail: `${comparison.homes.length} 个候选中，${met} 个符合，${failed} 个超出，${review} 个还需核实。` };
    case "needs_review":
      return { title: "部分路线还需要核实", detail: "路线缺失或服务未返回可比较时间；待核实不代表达标或超时。" };
    case "comparison_only":
      return { title: "当前只比较路线，不筛选候选", detail: "把任一项目设为“计入筛选”后，系统会按时间上限判断。" };
  }
}

function recommendationCopy(comparison: ComparisonResponse, requirements: Requirement[]): string {
  const requiredCategories = requirements.filter(item => item.required).map(item => item.category);
  const categoryOrder = [...requiredCategories, ...requirements.filter(item => !item.required).map(item => item.category)];
  const eligible = comparison.homes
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

  const unconfirmed = comparison.homes.filter(home => home.status === "needs_review").length;
  if (eligible.length === 0 && unconfirmed > 0) return `${unconfirmed} 个候选缺少可用路线或准确点位，暂时无法推荐；请确认点位或更换候选。`;
  if (eligible.length === 0) return "当前没有小区满足全部必选条件；可放宽时限，或查看更远范围的小区。";
  const names = eligible.slice(0, 3).map(home => home.label).join("、");
  const remainder = eligible.length > 3 ? ` 等 ${eligible.length} 个` : "";
  const reviewNote = unconfirmed > 0 ? `另有 ${unconfirmed} 个候选缺少可用路线或准确点位，暂不参与推荐。` : "";
  if (requiredCategories.length === 0) return `尚未设置必选条件，按路线耗时优先排序：${names}${remainder}。${reviewNote}`;
  return `建议优先了解：${names}${remainder}。先筛掉不满足必选条件的小区，再按对应路线耗时由短到长排序。${reviewNote}`;
}

function evaluationKey(homeIds: string[], requirements: Requirement[]): string {
  return JSON.stringify({ homeIds, requirements });
}

const COMMUNITY_VOICE_TERMS = [
  { text: "通勤省时", size: "small", tone: "muted" },
  { text: "生活配套", size: "large", tone: "accent" },
  { text: "小区安静", size: "medium", tone: "primary" },
  { text: "夜间环境", size: "small", tone: "muted" },
  { text: "出入口", size: "small", tone: "muted" },
  { text: "停车方便", size: "medium", tone: "primary" },
  { text: "绿化不错", size: "medium", tone: "primary" },
  { text: "附近公园", size: "small", tone: "muted" },
  { text: "采光充足", size: "medium", tone: "primary" },
  { text: "交通便利", size: "hero", tone: "primary" },
  { text: "物业响应", size: "medium", tone: "primary" },
  { text: "噪声感受", size: "small", tone: "muted" },
  { text: "楼间距", size: "small", tone: "muted" },
  { text: "买菜便利", size: "medium", tone: "primary" },
  { text: "步行可达", size: "large", tone: "accent" },
  { text: "便利店", size: "small", tone: "muted" },
] as const;

export function App() {
  const [workplace, setWorkplace] = useState<LocationRef | null>(null);
  const [homes, setHomes] = useState<LocationRef[]>([]);
  const [requirements, setRequirements] = useState<Requirement[]>(() => INITIAL_REQUIREMENTS.map(item => ({ ...item })));
  const [evidence, setEvidence] = useState<Evidence[] | null>(null);
  const [comparison, setComparison] = useState<ComparisonResponse | null>(null);
  const [calculating, setCalculating] = useState(false);
  const [evaluating, setEvaluating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openEvidenceId, setOpenEvidenceId] = useState<string | null>(null);
  const [mapSelection, setMapSelection] = useState<MapSelection>({
    category: "commute", home: "all", routesVisible: true, rangeVisible: false, radiusM: 1000, selectedRouteId: null,
  });
  const lastEvaluatedKey = useRef("");
  const homeIds = homes.map(home => home.id);
  const homeIdsKey = JSON.stringify(homeIds);
  const currentEvaluationKey = evaluationKey(homeIds, requirements);
  const activeRequirement = requirements.find(item => item.category === mapSelection.category)!;
  const comparisonPending = calculating || evaluating || Boolean(evidence && currentEvaluationKey !== lastEvaluatedKey.current);

  const clearComparison = () => {
    setEvidence(null);
    setComparison(null);
    setError(null);
    setOpenEvidenceId(null);
    lastEvaluatedKey.current = "";
  };

  const updateWorkplace = (location: LocationRef | null) => {
    setWorkplace(location);
    clearComparison();
  };

  const updateHomes = (locations: LocationRef[]) => {
    setHomes(locations);
    clearComparison();
    setMapSelection(current => ({ ...current, home: "all", selectedRouteId: null }));
  };

  const confirmParkPoint = (evidenceId: string) => {
    setEvidence(current => current?.map(item => item.id === evidenceId && item.category === "park"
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
  };

  const compare = async (selectedHomes: LocationRef[] = homes) => {
    if (!workplace || selectedHomes.length < 2 || selectedHomes.length > 5) return;
    setHomes(selectedHomes);
    setCalculating(true);
    setError(null);
    setComparison(null);
    setEvidence(null);
    setOpenEvidenceId(null);
    try {
      const routeEvidence = await calculateAMapEvidence(selectedHomes, workplace);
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
    if (!evidence || calculating || currentEvaluationKey === lastEvaluatedKey.current) return;
    const controller = new AbortController();
    const key = currentEvaluationKey;
    const timer = window.setTimeout(() => {
      lastEvaluatedKey.current = key;
      setEvaluating(true);
      setError(null);
      reevaluateComparison(homeIds, evidence, requirements, controller.signal)
        .then(result => {
          if (!controller.signal.aborted) setComparison(result);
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
    setRequirements(current => current.map(item => item.category === category ? { ...item, ...update } : item));
  };

  const retry = () => {
    if (evidence && homes.length >= 2) {
      void runEvaluation(evidence, homes, requirements).catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : "条件重算失败，请重试。");
      });
    } else {
      void compare();
    }
  };

  const overview = comparison ? overallCopy(comparison) : null;
  const recommendation = comparison && !calculating && !evaluating ? recommendationCopy(comparison, requirements) : null;

  return (
    <div className="app-shell">
      <header className="site-header">
        <a className="brand" href="#top" aria-label="住这儿，回到顶部">
          <span>住这儿</span><span className="brand-dot" aria-hidden="true">·</span>
        </a>
        <nav className="site-nav" aria-label="主导航">
          <a className="site-nav-link is-active" href="#top" aria-current="page">房源对比</a>
        </nav>
        <div className="header-meta"><span className="demo-pill"><i aria-hidden="true" />高德路线</span></div>
      </header>

      <main id="top" className="page-content">
        <section className="page-intro" aria-labelledby="page-title">
          <div className="hero-copy">
            <p className="eyebrow">房源出行对比</p>
            <h1 id="page-title">一个工作地，多个小区怎么选？</h1>
          </div>
          <p className="hero-description">选定行政区和地点，对比每个小区的公交通勤与附近公园步行时间。</p>
          <a className="hero-action" href="#map-title">查看地图</a>
        </section>

        <div className="comparison-workspace">
          <aside className="filter-sidebar" aria-label="地点选择与生活半径筛选">
            <LocationPicker
              workplace={workplace}
              homes={homes}
              onWorkplaceChange={updateWorkplace}
              onHomesChange={updateHomes}
              onCompare={compare}
              onRecommend={compare}
              comparing={calculating}
              error={error}
            />
            <div className="filter-sidebar-intro filter-sidebar-secondary">
              <h2>你的生活半径</h2>
              <p>时间上限只改变筛选判断，不会重新请求路线。</p>
            </div>
            <section className="filter-step" aria-labelledby="limit-step-title">
              <div className="filter-step-heading">
                <span className="workflow-index" aria-hidden="true">01</span>
                <div><h3 id="limit-step-title">时间上限</h3><p>设置你能接受的最长出行时间</p></div>
              </div>
              <div className="filter-step-controls">
                {requirements.map(requirement => <RequirementLimitControl
                  key={requirement.id}
                  requirement={requirement}
                  disabled={calculating}
                  onLimitChange={maxValue => updateRequirement(requirement.category, { maxValue })}
                />)}
              </div>
            </section>
            <section className="filter-step" aria-labelledby="filter-step-title">
              <div className="filter-step-heading">
                <span className="workflow-index" aria-hidden="true">02</span>
                <div><h3 id="filter-step-title">筛选条件</h3><p>选择哪些项目必须达标</p></div>
              </div>
              <div className="requirement-mode-list">
                {requirements.map(requirement => <RequirementModeControl
                  key={requirement.id}
                  requirement={requirement}
                  disabled={calculating}
                  onRequiredChange={required => updateRequirement(requirement.category, { required })}
                />)}
              </div>
            </section>
            <p className="sidebar-help">计入筛选的项目必须全部满足；仅对比的项目仍显示时间。等于上限也算达标。</p>
            <button
              type="button"
              className="reset-filters"
              disabled={calculating}
              onClick={() => setRequirements(INITIAL_REQUIREMENTS.map(item => ({ ...item })))}
            >恢复默认条件</button>
          </aside>

          <div className="comparison-main">
            <div className="candidate-comparison-grid" aria-label="当前场景的小区对比">
              {comparison ? comparison.homes.map((home, index) => <HomeComparisonCard
                key={home.homeId}
                home={home}
                candidateIndex={index}
                comparison={comparison}
                category={mapSelection.category}
                requirement={activeRequirement}
                pending={comparisonPending}
              />) : (
                <div className="comparison-placeholder">
                  <strong>{calculating ? "正在规划候选路线" : "等待你选择比较地点"}</strong>
                  <span>{calculating ? "逐个小区计算通勤和附近公园步行路线。" : "确认 1 个工作地和至少 2 个小区后，点击“开始对比”。"}</span>
                </div>
              )}
            </div>

            <MapWorkspace
              comparison={comparison}
              requirements={requirements}
              selection={mapSelection}
              selectedHomes={homes}
              workplace={workplace}
              busy={calculating}
              onChange={update => setMapSelection(current => ({ ...current, ...update }))}
              onRouteSelect={id => {
                setMapSelection(current => ({ ...current, selectedRouteId: id }));
                setOpenEvidenceId(id);
              }}
            >
              <section className={`overview-panel ${comparison ? `overview-${comparison.overallStatus}` : ""}`} aria-labelledby="overview-title" aria-live="polite">
                <div className="overview-heading">
                  <div>
                    <p className="section-kicker">当前筛选结果</p>
                    <h2 id="overview-title">
                      {calculating ? "正在计算真实路线…" : evaluating ? "条件已更新，正在重新判断" : overview?.title ?? (error ? "暂时无法完成对比" : "选好地点后开始分析")}
                    </h2>
                    <p className="overview-description">
                      {calculating
                        ? "通勤使用高德公交路线；公园会比较附近候选的实际步行时间。"
                        : overview?.detail ?? (error ? "请检查高德 JS API Key、安全密钥或地点选择，然后重试。" : "地图只显示你确认的地点和高德返回的路线。")}
                    </p>
                    {recommendation && <p className="recommendation-summary" data-testid="recommendation-summary">{recommendation}</p>}
                  </div>
                </div>
                {comparison && <a className="overview-link" href="#evidence-title">查看路线详情</a>}
                {!comparison && error && <button type="button" className="overview-retry" onClick={retry}>重试</button>}
              </section>
            </MapWorkspace>

            <section className="community-voice-preview" aria-labelledby="community-voice-title" data-testid="community-feedback-preview">
              <div className="section-heading community-voice-heading">
                <div><p className="section-kicker">社区口碑 · 功能预览</p><h2 id="community-voice-title">路线之外，也看看日常体验</h2></div>
                <span className="demo-only-label">虚构演示 · 非真实评价</span>
              </div>
              <p className="community-voice-disclaimer">以下关键词与字号只用于演示，不对应任何实际小区或住户，也不代表真实词频。</p>
              <ul className="community-voice-cloud" aria-label="模拟词频的社区生活评价关键词">
                {COMMUNITY_VOICE_TERMS.map(term => <li key={term.text} className={`community-voice-word word-${term.size} tone-${term.tone}`}>{term.text}</li>)}
              </ul>
              <p className="community-voice-future">后续接入授权评价来源后，可展示来源、更新时间、评价数量和多维口碑摘要。</p>
            </section>

            {error && <div className="error-banner" role="alert"><span>{error}</span><button type="button" onClick={retry}>重试</button></div>}

            {comparison && <section className="evidence-section" aria-labelledby="evidence-title">
              <div className="section-heading evidence-heading">
                <div><p className="section-kicker">路线详情</p><h2 id="evidence-title">各小区的出行时间与路线步骤</h2></div>
                <p className="evidence-note">{evaluating ? <><span className="loading-dot" /> 正在更新判定</> : "展开可查看路线端点与高德步骤"}</p>
              </div>
              <div className="evidence-grid">
                <EvidenceCard
                  category="commute"
                  pending={evaluating}
                  requirement={requirements.find(item => item.category === "commute")!}
                  comparison={comparison}
                  openEvidenceId={openEvidenceId}
                  onConfirmParkPoint={confirmParkPoint}
                  onToggleEvidence={id => {
                    setOpenEvidenceId(id);
                    if (id) setMapSelection(current => ({ ...current, category: "commute", home: "all", selectedRouteId: id }));
                  }}
                />
                <EvidenceCard
                  category="park"
                  pending={evaluating}
                  requirement={requirements.find(item => item.category === "park")!}
                  comparison={comparison}
                  openEvidenceId={openEvidenceId}
                  onConfirmParkPoint={confirmParkPoint}
                  onToggleEvidence={id => {
                    setOpenEvidenceId(id);
                    if (id) setMapSelection(current => ({ ...current, category: "park", home: "all", selectedRouteId: id }));
                  }}
                />
              </div>
            </section>}

            <details className="usage-explanation">
              <summary>结果如何计算</summary>
              <p>你选中的工作地用于公交通勤规划；每个小区会搜索 5 公里内的公园候选，优先检查最近的 3 个，再取其中有路线结果且步行时间最短的一条。</p>
              <p>高德没有返回时间或几何时，结果标为“待核实”，地图不绘制直线代替路线。行政区与地点选择只在当前页面内存中保留，不会保存到服务端。</p>
            </details>
            <footer className="page-footer"><p>路线时间是高德规划结果，受查询时刻、地点点位和路线服务返回情况影响。</p></footer>
          </div>
        </div>
      </main>
    </div>
  );
}

function HomeComparisonCard({
  home,
  candidateIndex,
  comparison,
  category,
  requirement,
  pending,
}: {
  home: HomeResult;
  candidateIndex: number;
  comparison: ComparisonResponse;
  category: Category;
  requirement: Requirement;
  pending: boolean;
}) {
  const letter = candidateLabel(candidateIndex);
  const evidence = comparison.evidence.find(item => item.homeId === home.homeId && item.category === category);
  const verdict = getVerdict(comparison, home.homeId, requirement.id);
  const scenario = category === "commute" ? "公共交通 · 至工作地点" : "步行 · 至附近公园";
  const status = pending ? "等待更新判定" : evidence?.errorCode ? "待核实路线" : getVerdictLabel(verdict);
  const style = { "--candidate-color": CANDIDATE_COLORS[candidateIndex % CANDIDATE_COLORS.length] } as CSSProperties;
  return (
    <article className="home-comparison-card" data-testid={`summary-${letter}`} style={style}>
      <span className="candidate-letter">{letter}</span>
      <div className="home-comparison-copy">
        <div className="home-comparison-name"><h3>{home.label}</h3><span>已选地点</span></div>
        <p>{scenario}</p>
      </div>
      <div className="home-comparison-result">
        <strong>{formatDuration(evidence?.durationSec ?? null)}</strong>
        <span className={`home-comparison-status status-${pending ? "unknown" : verdict?.status ?? "unknown"}`}>{status}</span>
      </div>
    </article>
  );
}

function RequirementLimitControl({ requirement, disabled, onLimitChange }: {
  requirement: Requirement;
  disabled: boolean;
  onLimitChange: (maxValue: number) => void;
}) {
  const label = requirementLabel(requirement.category);
  const minutes = requirement.maxValue / 60;
  const isCommute = requirement.category === "commute";
  const min = isCommute ? 20 : 5;
  const max = isCommute ? 60 : 30;
  const step = isCommute ? 5 : 1;
  return (
    <article className={`requirement-limit requirement-${requirement.category}`}>
      <div className="requirement-limit-heading"><div><h4>{label}</h4><p>{isCommute ? "到同一个工作地点" : "到附近公园入口"}</p></div></div>
      <div className="limit-row"><label htmlFor={`${requirement.id}-range`}>可接受上限</label><output htmlFor={`${requirement.id}-range`}>{minutes}<small> 分钟</small></output></div>
      <input id={`${requirement.id}-range`} className="limit-range" type="range" min={min} max={max} step={step} value={minutes} disabled={disabled} aria-label={`${label}时长上限`} onChange={event => onLimitChange(Number(event.currentTarget.value) * 60)} />
      <div className="range-scale" aria-hidden="true"><span>{min} 分</span><span>{max} 分</span></div>
    </article>
  );
}

function RequirementModeControl({ requirement, disabled, onRequiredChange }: {
  requirement: Requirement;
  disabled: boolean;
  onRequiredChange: (required: boolean) => void;
}) {
  const label = requirementLabel(requirement.category);
  const isCommute = requirement.category === "commute";
  return (
    <div className="requirement-mode-row">
      <div><strong>{label}</strong><p>{isCommute ? "通勤时间" : "公园步行时间"}</p></div>
      <button type="button" className={`requirement-switch ${requirement.required ? "is-required" : ""}`} role="switch" aria-checked={requirement.required} aria-label={`将${label}设为必须条件`} disabled={disabled} onClick={() => onRequiredChange(!requirement.required)}>
        <span className="switch-knob" /><span>{requirement.required ? "计入筛选" : "仅对比"}</span>
      </button>
    </div>
  );
}

function EvidenceCard({ category, pending, requirement, comparison, openEvidenceId, onToggleEvidence, onConfirmParkPoint }: {
  category: Category;
  pending: boolean;
  requirement: Requirement;
  comparison: ComparisonResponse;
  openEvidenceId: string | null;
  onToggleEvidence: (id: string | null) => void;
  onConfirmParkPoint: (id: string) => void;
}) {
  const isCommute = category === "commute";
  const title = isCommute ? "到工作地点" : "到各小区附近公园";
  const subtitle = isCommute ? "公交通勤规划" : "对每个小区单独规划步行";
  return (
    <article className={`evidence-card evidence-${category}`} data-testid={`${category}-card`}>
      <header className="evidence-card-header">
        <div className="evidence-card-title"><span className="card-index" aria-hidden="true">{isCommute ? "01" : "02"}</span><div><p className="card-overline">{isCommute ? "通勤" : "公园步行"}</p><h3>{title}</h3><p className="card-subtitle">{subtitle}</p></div></div>
        <span className={`requirement-tag ${requirement.required ? "tag-required" : "tag-optional"}`}>{requirement.required ? "计入筛选" : "仅供参考"}</span>
      </header>
      <div className="metric-columns">
        {comparison.homes.map((home, index) => {
          const evidence = comparison.evidence.find(item => item.homeId === home.homeId && item.category === category);
          const verdict = getVerdict(comparison, home.homeId, requirement.id);
          const evidenceId = evidence?.id ?? `${home.homeId}-${category}-missing`;
          const expanded = openEvidenceId === evidenceId;
          const letter = candidateLabel(index);
          const style = { "--candidate-color": CANDIDATE_COLORS[index % CANDIDATE_COLORS.length] } as CSSProperties;
          return (
            <div className="metric-column" key={home.homeId} style={style}>
              <div className="metric-candidate"><span className="mini-letter">{letter}</span><span>{home.label}</span></div>
              <p className="metric-value">{formatDuration(evidence?.durationSec ?? null)}</p>
              <span className={`metric-status status-${pending ? "unknown" : verdict?.status ?? "unknown"}`}><i aria-hidden="true" /> {evidence?.errorCode ? "待核实" : pending ? "等待更新判定" : getVerdictLabel(verdict)}</span>
              <button type="button" className="route-toggle" aria-expanded={expanded} aria-controls={`route-${evidenceId}`} aria-label={`查看 ${letter} 的${isCommute ? "通勤" : "公园"}路线证据`} disabled={!evidence} onClick={() => onToggleEvidence(expanded ? null : evidenceId)}>
                {expanded ? "收起路线步骤" : "展开路线步骤"}<span aria-hidden="true">{expanded ? "−" : "+"}</span>
              </button>
              {expanded && evidence && <div className="route-detail" id={`route-${evidenceId}`}>
                <div className="route-endpoints"><span>{evidence.origin.label}</span><span className="route-endpoint-arrow" aria-hidden="true">→</span><span>{evidence.destination.label}</span></div>
                {category === "park" && !evidence.destination.entranceConfirmed && <div className="route-endpoint-confirm"><p>当前路线终点使用公园 POI 点位，可能不是实际入口。</p><button type="button" onClick={() => onConfirmParkPoint(evidence.id)}>将此点确认为公园入口</button></div>}
                {evidence.routeSteps.length > 0 ? <ol>{evidence.routeSteps.map((step, stepIndex) => <li key={`${evidence.id}-${stepIndex}`}>{step}</li>)}</ol> : <p className="route-empty-note">{evidence.errorCode ? "高德未返回可用路线，请更换地点后重试。" : "高德返回了路线时间，当前没有可展开的分段说明。"}</p>}
                <div className="route-detail-footer"><span>{evidence.source === "amap" ? "高德路线结果" : "合成演示数据"}</span><span>{formatDuration(evidence.durationSec)}</span></div>
              </div>}
            </div>
          );
        })}
      </div>
      <footer className="evidence-card-footer"><span><i aria-hidden="true" /> 高德路径规划结果</span><span>上限 {requirement.maxValue / 60} 分钟</span></footer>
    </article>
  );
}
