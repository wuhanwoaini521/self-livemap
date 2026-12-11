import { useEffect, useRef, useState } from "react";
import { fetchInitialComparison, reevaluateComparison } from "./api";
import { MapWorkspace } from "./MapWorkspace";
import type { MapSelection } from "./mapScene";
import type {
  Category,
  ComparisonResponse,
  Evidence,
  HomeResult,
  HomeStatus,
  OverallStatus,
  Requirement,
  Verdict,
} from "./types";

const INITIAL_REQUIREMENTS: Requirement[] = [
  {
    id: "commute-limit",
    category: "commute",
    metric: "durationSec",
    maxValue: 40 * 60,
    required: true,
  },
  {
    id: "park-limit",
    category: "park",
    metric: "durationSec",
    maxValue: 15 * 60,
    required: false,
  },
];

const OVERALL_COPY: Record<OverallStatus, { title: string; detail: string }> = {
  only_a_meets: {
    title: "只有 A 满足已设条件",
    detail: "按你设为“必须”的项目筛选：A 全部满足，B 至少有一项超出上限。",
  },
  only_b_meets: {
    title: "只有 B 满足已设条件",
    detail: "按你设为“必须”的项目筛选：B 全部满足，A 至少有一项超出上限。",
  },
  both_meet: {
    title: "两套都满足已设条件",
    detail: "A、B 都满足当前标为“必须”的时间上限。展开下方路线步骤，继续比较走法。",
  },
  both_not_met: {
    title: "两套都不满足全部硬条件",
    detail: "两套房都至少有一项必须条件超出上限。可以调宽上限，或将不必筛选的项目改为“仅对比”。",
  },
  needs_review: {
    title: "还有路线需要核实",
    detail: "有必须条件缺少路线时间，暂时无法判断；这不代表它达标或不达标。",
  },
  comparison_only: {
    title: "当前仅作路线对比",
    detail: "目前没有项目参与筛选，所以只展示 A、B 的时间，不判断哪套达标。",
  },
};

const HOME_STATUS_LABEL: Record<HomeStatus, string> = {
  meets_requirements: "符合必选条件",
  not_met: "未满足全部条件",
  needs_review: "有条件待核实",
  comparison_only: "未设置必选项",
};

function formatDuration(seconds: number | null): string {
  if (seconds === null) return "暂无可比证据";
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return remainder === 0
    ? `${minutes} 分钟`
    : `${minutes}分${String(remainder).padStart(2, "0")}秒`;
}

function requirementLabel(category: Category): string {
  return category === "commute" ? "公交通勤" : "公园步行";
}

function getVerdict(
  comparison: ComparisonResponse,
  homeId: string,
  requirementId: string,
): Verdict | undefined {
  return comparison.verdicts.find(
    (item) => item.homeId === homeId && item.requirementId === requirementId,
  );
}

function getVerdictLabel(verdict: Verdict | undefined): string {
  if (!verdict) return "待核实";
  switch (verdict.status) {
    case "pass":
      return "达标";
    case "fail":
      return "本次超出上限";
    case "unknown":
      return "待核实";
    case "not_required":
      return "未纳入筛选";
  }
}

function candidateLetter(homeId: string): string {
  return homeId === "home-a" ? "A" : "B";
}

export function App() {
  const [requirements, setRequirements] = useState<Requirement[]>(() =>
    INITIAL_REQUIREMENTS.map((item) => ({ ...item })),
  );
  const [evidence, setEvidence] = useState<Evidence[] | null>(null);
  const [comparison, setComparison] = useState<ComparisonResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [evaluating, setEvaluating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [initialRetry, setInitialRetry] = useState(0);
  const [evaluationRetry, setEvaluationRetry] = useState(0);
  const [openEvidenceId, setOpenEvidenceId] = useState<string | null>(null);
  const [mapSelection, setMapSelection] = useState<MapSelection>({ category: "commute", home: "all", routesVisible: true, rangeVisible: false, radiusM: 1000, selectedRouteId: null });
  const lastEvaluatedKey = useRef("");
  const requirementKey = JSON.stringify(requirements);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);

    fetchInitialComparison(INITIAL_REQUIREMENTS)
      .then((result) => {
        if (!active) return;
        lastEvaluatedKey.current = JSON.stringify(INITIAL_REQUIREMENTS);
        setEvidence(result.evidence);
        setComparison(result);
        setLoading(false);
      })
      .catch((cause: unknown) => {
        if (!active) return;
        setError(cause instanceof Error ? cause.message : "演示数据暂时无法读取。请重试。 ");
        setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [initialRetry]);

  useEffect(() => {
    if (!evidence || requirementKey === lastEvaluatedKey.current) return;

    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      setEvaluating(true);
      setError(null);

      reevaluateComparison(evidence, requirements, controller.signal)
        .then((result) => {
          if (!controller.signal.aborted) {
            lastEvaluatedKey.current = requirementKey;
            setComparison(result);
          }
        })
        .catch((cause: unknown) => {
          if (controller.signal.aborted) return;
          lastEvaluatedKey.current = "";
          setError(cause instanceof Error ? cause.message : "条件重算失败。请重试。");
        })
        .finally(() => {
          if (!controller.signal.aborted) setEvaluating(false);
        });
    }, 180);

    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [evidence, evaluationRetry, requirementKey, requirements]);

  const updateRequirement = (
    category: Category,
    update: Partial<Pick<Requirement, "required" | "maxValue">>,
  ) => {
    setRequirements((current) =>
      current.map((item) =>
        item.category === category ? { ...item, ...update } : item,
      ),
    );
  };

  const retry = () => {
    if (evidence) setEvaluationRetry((value) => value + 1);
    else setInitialRetry((value) => value + 1);
  };

  const overview = comparison
    ? OVERALL_COPY[comparison.overallStatus]
    : null;

  return (
    <div className="app-shell">
      <header className="site-header">
        <a className="brand" href="#top" aria-label="住这儿，回到顶部">
          <span>住这儿</span>
          <span className="brand-dot" aria-hidden="true">·</span>
        </a>
        <div className="header-meta">
          <span className="header-edition">房源出行对比</span>
          <span className="demo-pill"><i /> 合成演示</span>
        </div>
      </header>

      <main id="top" className="page-content">
        <section className="hero" aria-labelledby="page-title">
          <div className="hero-copy">
            <p className="eyebrow"><span>A/B 两套房源对比</span></p>
            <h1 id="page-title">比较通勤和公园用时</h1>
            <p className="hero-description">
              先设定出行时间上限，再决定哪些条件计入筛选，最后对照 A、B 的结果和路线。
            </p>
            <div className="hero-context">
              <span>A、B 是虚构房源</span>
              <span className="context-separator" />
              <span>地点和路线均为演示数据</span>
            </div>
          </div>
          <a className="hero-action" href="#map-title">查看地图与路线</a>
        </section>

        <div className="comparison-workspace">
        <aside className="filter-sidebar" aria-label="条件设置">
          <h2>你对住处的要求</h2>
          <p>按顺序设置条件，结果会自动更新。</p>
          <section className="filter-step" aria-labelledby="limit-step-title">
            <div className="filter-step-heading">
              <span className="workflow-index" aria-hidden="true">01</span>
              <div>
                <h3 id="limit-step-title">设置时间上限</h3>
                <p>分别调整两项出行时长</p>
              </div>
            </div>
            <div className="filter-step-controls">
              {requirements.map(requirement => <RequirementLimitControl key={requirement.id} requirement={requirement} disabled={loading || !evidence}
                onLimitChange={maxValue => updateRequirement(requirement.category, { maxValue })} />)}
            </div>
          </section>
          <section className="filter-step" aria-labelledby="filter-step-title">
            <div className="filter-step-heading">
              <span className="workflow-index" aria-hidden="true">02</span>
              <div>
                <h3 id="filter-step-title">选择计入筛选的条件</h3>
                <p>“仅对比”仍显示时间，不参与达标判断</p>
              </div>
            </div>
            <div className="requirement-mode-list">
              {requirements.map(requirement => <RequirementModeControl key={requirement.id} requirement={requirement} disabled={loading || !evidence}
                onRequiredChange={required => updateRequirement(requirement.category, { required })} />)}
            </div>
          </section>
          <p className="sidebar-help">“计入筛选”的项目必须全部满足；“仅对比”的项目只显示时间。等于上限也算达标。</p>
          <button type="button" className="reset-filters" disabled={loading || !evidence} onClick={() => setRequirements(INITIAL_REQUIREMENTS.map(item => ({ ...item })))}>恢复默认条件</button>
        </aside>
        <MapWorkspace comparison={comparison} requirements={requirements} selection={mapSelection} busy={loading}
          onChange={update => setMapSelection(current => ({ ...current, ...update }))}
          onRouteSelect={id => { setMapSelection(current => ({ ...current, selectedRouteId: id })); setOpenEvidenceId(id); }} />
        </div>

        <section
          className={`overview-panel ${comparison ? `overview-${comparison.overallStatus}` : ""}`}
          aria-labelledby="overview-title"
          aria-live="polite"
          data-testid="overview-panel"
        >
          <div className="overview-heading">
            <div>
              <p className="section-kicker">当前筛选结果</p>
              <h2 id="overview-title">
                {loading ? "正在整理两套路线…" : requirementKey !== lastEvaluatedKey.current || evaluating || error ? "条件已更新，等待判定" : overview?.title ?? "演示结果暂不可用"}
              </h2>
              <p className="overview-description">
                {loading
                  ? "正在载入本地合成证据。"
                  : error ? "请求未完成，请重试；下方保留的是上次成功获取的演示路线。" : overview?.detail ?? "确认 API 正在运行后重试。"}
              </p>
            </div>
          </div>
          <div className="candidate-summaries" aria-label="两套房的条件汇总">
            {comparison?.homes.map((home) => (
              <HomeSummary key={home.homeId} home={home} pending={evaluating || requirementKey !== lastEvaluatedKey.current || !!error} />
            )) ?? (
              <>
                <div className="candidate-summary placeholder-summary"><span>A</span><i /></div>
                <div className="candidate-summary placeholder-summary"><span>B</span><i /></div>
              </>
            )}
          </div>
        </section>

        {error && (
          <div className="error-banner" role="alert">
            <span>{error}</span>
            <button type="button" onClick={retry}>再试一次</button>
          </div>
        )}

        <section className="evidence-section" aria-labelledby="evidence-title">
          <div className="section-heading evidence-heading">
            <div>
              <p className="section-kicker">路线详情</p>
              <h2 id="evidence-title">A/B 出行时间与路线步骤</h2>
            </div>
            <p className="evidence-note">
              {evaluating ? <><span className="loading-dot" /> 正在更新结果</> : "展开可看起点、终点和途经说明"}
            </p>
          </div>

          {loading ? (
            <div className="loading-card" role="status">正在准备演示路线…</div>
          ) : comparison ? (
            <div className="evidence-grid">
              <EvidenceCard
                category="commute"
                pending={evaluating || requirementKey !== lastEvaluatedKey.current || !!error}
                requirement={requirements.find((item) => item.category === "commute")!}
                comparison={comparison}
                openEvidenceId={openEvidenceId}
                onToggleEvidence={id => { setOpenEvidenceId(id); if (id) setMapSelection(current => ({ ...current, category: "commute", home: "all", selectedRouteId: id })); }}
              />
              <EvidenceCard
                category="park"
                pending={evaluating || requirementKey !== lastEvaluatedKey.current || !!error}
                requirement={requirements.find((item) => item.category === "park")!}
                comparison={comparison}
                openEvidenceId={openEvidenceId}
                onToggleEvidence={id => { setOpenEvidenceId(id); if (id) setMapSelection(current => ({ ...current, category: "park", home: "all", selectedRouteId: id })); }}
              />
            </div>
          ) : (
            <div className="loading-card error-card">
              <span>本地演示数据暂不可用。</span>
              <button type="button" onClick={retry}>重新加载</button>
            </div>
          )}
        </section>

        <details className="usage-explanation">
          <summary>这些结果怎么得出？地图接入后会有什么变化？</summary>
          <p>当前 A 通勤 34 分钟、公园步行 19 分钟；B 通勤 42 分钟、公园步行 7 分钟。默认只筛选 40 分钟以内的通勤，所以只有 A 符合条件。将公园 15 分钟也计入筛选后，两套房都无法满足全部条件。</p>
          <p>地图里的房源选择只控制展示，不会改变两套房的筛选结果。切换通勤或公园会更换目的地和路线；隐藏路线不会删除证据。缺少时间时显示“待核实”，不会当成 0 分钟。</p>
          <p>接入真实地图与路线数据后，将标出 A/B 房源入口、工作地点或公园入口，用绿色实线和紫色虚线区分路线。选中路线突出显示，点击标记可查看说明。当前演示地点没有坐标，填入 Key 后还需配置真实地点并取得路线数据。</p>
        </details>
        <footer className="page-footer">
          <p>演示数据为虚构地点和预置路线，不代表真实导航、房源或实际出行时间。</p>
        </footer>
      </main>
    </div>
  );
}

function HomeSummary({ home, pending = false }: { home: HomeResult; pending?: boolean }) {
  const letter = candidateLetter(home.homeId);
  return (
    <div className={`candidate-summary summary-${home.status}`} data-testid={`summary-${letter}`}>
      <span className="candidate-letter">{letter}</span>
      <div className="candidate-summary-copy">
        <span className="candidate-name">{home.label}</span>
        <span className="candidate-verdict">{pending ? "等待更新判定" : HOME_STATUS_LABEL[home.status]}</span>
      </div>
    </div>
  );
}

function RequirementLimitControl({
  requirement,
  disabled,
  onLimitChange,
}: {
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
      <div className="requirement-limit-heading">
        <div>
          <h4>{label}</h4>
          <p>{isCommute ? "到同一个工作地点" : "步行到公园入口"}</p>
        </div>
      </div>
      <div className="limit-row">
        <label htmlFor={`${requirement.id}-range`}>可接受上限</label>
        <output htmlFor={`${requirement.id}-range`}>
          {minutes}<small> 分钟</small>
        </output>
      </div>
      <input
        id={`${requirement.id}-range`}
        className="limit-range"
        type="range"
        min={min}
        max={max}
        step={step}
        value={minutes}
        disabled={disabled}
        aria-label={`${label}时长上限`}
        onChange={(event) => onLimitChange(Number(event.currentTarget.value) * 60)}
      />
      <div className="range-scale" aria-hidden="true">
        <span>{min} 分</span>
        <span>{max} 分</span>
      </div>
    </article>
  );
}

function RequirementModeControl({
  requirement,
  disabled,
  onRequiredChange,
}: {
  requirement: Requirement;
  disabled: boolean;
  onRequiredChange: (required: boolean) => void;
}) {
  const label = requirementLabel(requirement.category);
  const isCommute = requirement.category === "commute";

  return (
    <div className="requirement-mode-row">
      <div>
        <strong>{label}</strong>
        <p>{isCommute ? "通勤时间" : "公园步行时间"}</p>
      </div>
      <button
        type="button"
        className={`requirement-switch ${requirement.required ? "is-required" : ""}`}
        role="switch"
        aria-checked={requirement.required}
        aria-label={`将${label}设为必须条件`}
        disabled={disabled}
        onClick={() => onRequiredChange(!requirement.required)}
      >
        <span className="switch-knob" />
        <span>{requirement.required ? "计入筛选" : "仅对比"}</span>
      </button>
    </div>
  );
}

function EvidenceCard({
  category,
  pending,
  requirement,
  comparison,
  openEvidenceId,
  onToggleEvidence,
}: {
  category: Category;
  pending: boolean;
  requirement: Requirement;
  comparison: ComparisonResponse;
  openEvidenceId: string | null;
  onToggleEvidence: (id: string | null) => void;
}) {
  const isCommute = category === "commute";
  const title = isCommute ? "到工作地点" : "到南岸公园";
  const subtitle = isCommute
    ? "公交 / 地铁通勤"
    : "步行到公园入口";
  const homes = ["home-a", "home-b"];

  return (
    <article className={`evidence-card evidence-${category}`} data-testid={`${category}-card`}>
      <header className="evidence-card-header">
        <div className="evidence-card-title">
          <span className="card-index" aria-hidden="true">
            {isCommute ? "01" : "02"}
          </span>
          <div>
            <p className="card-overline">{isCommute ? "通勤" : "公园步行"}</p>
            <h3>{title}</h3>
            <p className="card-subtitle">{subtitle}</p>
          </div>
        </div>
        <span className={`requirement-tag ${requirement.required ? "tag-required" : "tag-optional"}`}>
          {requirement.required ? "计入筛选" : "仅供参考"}
        </span>
      </header>

      <div className="metric-columns">
        {homes.map((homeId) => {
          const evidence = comparison.evidence.find(
            (item) => item.homeId === homeId && item.category === category,
          );
          const home = comparison.homes.find((item) => item.homeId === homeId);
          const verdict = getVerdict(comparison, homeId, requirement.id);
          const evidenceId = evidence?.id ?? `${homeId}-${category}-missing`;
          const expanded = openEvidenceId === evidenceId;
          const label = candidateLetter(homeId);

          return (
            <div className="metric-column" key={homeId}>
              <div className="metric-candidate">
                <span className={`mini-letter letter-${label.toLowerCase()}`}>{label}</span>
                <span>{home?.label ?? `候选 ${label}`}</span>
              </div>
              <p className="metric-value">
                {formatDuration(evidence?.durationSec ?? null)}
              </p>
              <span className={`metric-status status-${pending ? "unknown" : verdict?.status ?? "unknown"}`}>
                <i aria-hidden="true" /> {pending ? "等待更新判定" : getVerdictLabel(verdict)}
              </span>
              <button
                type="button"
                className="route-toggle"
                aria-expanded={expanded}
                aria-controls={`route-${evidenceId}`}
                aria-label={`查看 ${label} 的${isCommute ? "通勤" : "公园"}路线证据`}
                disabled={!evidence}
                onClick={() => onToggleEvidence(expanded ? null : evidenceId)}
              >
                {expanded ? "收起路线步骤" : "展开路线步骤"}
                <span aria-hidden="true">{expanded ? "−" : "+"}</span>
              </button>
              {expanded && evidence && (
                <div className="route-detail" id={`route-${evidenceId}`}>
                  <div className="route-endpoints">
                    <span>{evidence.origin.label}</span>
                    <span className="route-endpoint-arrow" aria-hidden="true">→</span>
                    <span>{evidence.destination.label}</span>
                  </div>
                  <ol>
                    {evidence.routeSteps.map((step, index) => (
                      <li key={`${evidence.id}-${index}`}>{step}</li>
                    ))}
                  </ol>
                  <div className="route-detail-footer">
                    <span>预置演示步骤 · 非真实导航</span>
                    <span>{formatDuration(evidence.durationSec)}</span>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <footer className="evidence-card-footer">
        <span><i aria-hidden="true" /> 合成数据 · 不代表真实路线</span>
        <span>上限 {requirement.maxValue / 60} 分钟</span>
      </footer>
    </article>
  );
}

