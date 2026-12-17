import { createPortal } from "react-dom";
import { useEffect, useRef, useState } from "react";
import { wgs84togcj02 } from "coordtransform";
import { fetchAMapJsApiConfig } from "./api";
import {
  loadAMap,
  shareSearch,
  type AMapPoi,
  type AMapSdk,
} from "./amap";
import type { LocationRef } from "./types";

interface Props {
  panel: HTMLElement | null;
  initialSearch?: string;
  preview: boolean;
  workplace: LocationRef | null;
  homes: LocationRef[];
  onWorkplaceChange: (location: LocationRef | null) => void;
  onHomesChange: (locations: LocationRef[]) => void;
  children: React.ReactNode;
  onCompare: () => void;
  onRecommend: (locations: LocationRef[]) => void;
  comparing: boolean;
  pendingRoutes: boolean;
  reviewing: boolean;
  error: string | null;
  onScenario: (scenario: "commute" | "pair" | "amenities") => void;
  activeScenario: "commute" | "pair" | "amenities" | null;
}

interface SearchState {
  results: AMapPoi[];
  loading: boolean;
  error: string | null;
}

const MAX_HOMES = 20;
const MAX_RECOMMENDATIONS = 20;
const NEIGHBORHOOD_SEARCH_RADIUS_M = 5000;

const sceneIcons = {
  commute: "M10 4a1.6 1.6 0 1 0 3.2 0A1.6 1.6 0 1 0 10 4M5 13l2-4 5-2 3 5 4 1m-7-6-2 7 5 3 1 5m-6-8-2 5-4 3",
  pair: "M5 8a3 3 0 1 0 6 0 3 3 0 1 0-6 0M2 20v-2a6 5 0 0 1 12 0v2m1-15a3 3 0 1 1 0 6m2 3q5 0 5 6",
  amenities: "M2 4h3l3 12h11l2-9H6M10 20h.5m6 0h.5",
};
function SceneIcon({ name }: { name: keyof typeof sceneIcons }) {
  return <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={sceneIcons[name]} /></svg>;
}

const HISTORY_KEY = "livemap.recentQueries";
function recentQueries(): string[] {
  try {
    const value = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "[]");
    return Array.isArray(value) ? value.filter(item => typeof item === "string").slice(0, 3) : [];
  } catch { return []; }
}

function cityName(poi: AMapPoi) {
  return String(poi.cityname || "") || String(poi.pname || "");
}

function toCoordinate(point: AMapPoi["location"] | AMapPoi["entr_location"]): [number, number] | null {
  if (typeof point === "string") {
    const [rawLng, rawLat] = point.split(",");
    const lng = Number(rawLng);
    const lat = Number(rawLat);
    return Number.isFinite(lng) && Number.isFinite(lat) ? [lng, lat] : null;
  }
  if (Array.isArray(point) && point.length >= 2) {
    const lng = Number(point[0]);
    const lat = Number(point[1]);
    return Number.isFinite(lng) && Number.isFinite(lat) ? [lng, lat] : null;
  }
  if (!point || typeof point !== "object") return null;
  const value = point as { lng?: number; lat?: number; getLng?: () => number; getLat?: () => number };
  const lng = typeof value.getLng === "function" ? value.getLng() : Number(value.lng);
  const lat = typeof value.getLat === "function" ? value.getLat() : Number(value.lat);
  return Number.isFinite(lng) && Number.isFinite(lat) ? [lng, lat] : null;
}

function fullAddress(poi: AMapPoi): string {
  const address = Array.isArray(poi.address) ? poi.address.join(" ") : poi.address;
  return address || poi.type || "高德地点";
}

function formatPoiDistance(value: AMapPoi["distance"]): string {
  if (value == null || value === "") return "距离待查";
  const meters = Number(value);
  if (!Number.isFinite(meters)) return "附近";
  return meters >= 1000 ? `${(meters / 1000).toFixed(1)} 公里直线` : `${Math.round(meters)} 米直线`;
}

export function usePlaceSearch(sdk: AMapSdk | null, regionCode: string | undefined) {
  const [state, setState] = useState<SearchState>({ results: [], loading: false, error: null });

  const version = useRef(0);
  const activeQuery = useRef("");
  const debounce = useRef<number | undefined>(undefined);
  useEffect(() => () => { window.clearTimeout(debounce.current); version.current++; }, []);
  const clear = () => {
    window.clearTimeout(debounce.current);
    activeQuery.current = "";
    version.current++;
    setState({ results: [], loading: false, error: null });
  };
  function search(query: string) {
    window.clearTimeout(debounce.current);
    if (query.trim() && query.trim() === activeQuery.current) return;
    const token = ++version.current;
    const fail = (error: string) => {
      if (token !== version.current) return;
      activeQuery.current = "";
      setState({ results: [], loading: false, error });
    };
    if (!sdk) return; // The picker owns the shared connection status.
    if (!query.trim()) return fail("请先输入地点名称。");
    activeQuery.current = query.trim();
    setState({ results: [], loading: true, error: null });
    const timer = window.setTimeout(() => {
      if (token !== version.current) return;
      fail("搜索超时，请重试。");
      version.current++;
    }, 15000);
    const searcher = new sdk.PlaceSearch({
      city: regionCode || "全国", citylimit: Boolean(regionCode), pageSize: 8, extensions: "all",
    });
    shareSearch(JSON.stringify(["keyword", regionCode, query.trim()]),
      done => searcher.search(query.trim(), done), (status, result) => {
      window.clearTimeout(timer);
      if (token !== version.current) return;
      if (status !== "complete") return fail("没找到地点，请加上城市名再搜索。");
      const results = (result.poiList?.pois ?? result.pois ?? []).filter(poi => poi.name && toCoordinate(poi.location));
      if (!results.length) activeQuery.current = "";
      setState({ results, loading: false, error: results.length ? null : "没找到地点，请加上城市名再搜索。" });
    });
  }
  function suggest(query: string) {
    if (query.trim() && query.trim() === activeQuery.current) return;
    clear();
    if (query.trim().length >= 2) debounce.current = window.setTimeout(() => search(query), 220);
  }
  return { ...state, search, suggest, clear };
}

export function selectedWorkplace(poi: AMapPoi): LocationRef | null {
  const location = locationFromPoi(poi, undefined);
  if (!location || location.entranceConfirmed) return location;
  return { ...location, entranceSource: "user", entranceConfirmed: true };
}

function locationFromPoi(poi: AMapPoi, cityCode: string | undefined): LocationRef | null {
  const entrance = toCoordinate(poi.entr_location);
  const coordinate = entrance ?? toCoordinate(poi.location);
  if (!coordinate || !poi.name) return null;
  return {
    id: poi.id || `${coordinate[0]},${coordinate[1]}`,
    label: poi.name,
    cityCode: String(poi.citycode || "") || cityCode || null,
    lng: coordinate[0],
    lat: coordinate[1],
    entranceSource: "amap",
    entranceConfirmed: entrance !== null,
  };
}

export function LocationPicker({
  panel, initialSearch = "",
  workplace,
  homes,
  onWorkplaceChange,
  onHomesChange,
  children,
  onCompare,
  onRecommend,
  comparing, pendingRoutes, reviewing, preview,
  onScenario,
  activeScenario,
  error,
}: Props) {
  const [sdk, setSdk] = useState<AMapSdk | null>(null);
  const [unconfigured, setUnconfigured] = useState(false);
  const [connectionError, setConnectionError] = useState("");
  const [recent, setRecent] = useState(recentQueries);
  const [fallbackRecentCleared, setFallbackRecentCleared] = useState(false);
  const [city, setCity] = useState("");
  const [locating, setLocating] = useState(false);
  const [positionError, setPositionError] = useState("");
  const locateVersion = useRef(0);
  const [picking, setPicking] = useState(false);
  const [manual, setManual] = useState(false);
  const [workQuery, setWorkQuery] = useState(initialSearch);
  const [matching, setMatching] = useState(!!initialSearch);
  const [pendingScenario, setPendingScenario] = useState(false);
  const autoComparison = useRef("");
  const [homeQuery, setHomeQuery] = useState("");
  const [recommendedNeighborhoods, setRecommendedNeighborhoods] = useState<AMapPoi[]>([]);
  const [recommendationsLoading, setRecommendationsLoading] = useState(false);
  const [recommendationsError, setRecommendationsError] = useState<string | null>(null);
  const regionCode = workplace?.cityCode || undefined;
  const workSearch = usePlaceSearch(sdk, undefined);
  const homeSearch = usePlaceSearch(sdk, workplace ? regionCode || city : undefined);
  const canCompare = homes.length >= 2 && homes.length <= MAX_HOMES;

  useEffect(() => {
    if (!sdk || !workplace || workplace.lng === null || workplace.lat === null) {
      setRecommendedNeighborhoods([]);
      setRecommendationsLoading(false);
      setRecommendationsError(null);
      return;
    }

    let active = true;
    setRecommendedNeighborhoods([]);
    setRecommendationsLoading(true);
    setRecommendationsError(null);
    const timer = window.setTimeout(() => {
      active = false;
      setRecommendationsLoading(false);
      setRecommendationsError("附近小区检索超时，请手动添加或重新选择工作地。");
    }, 15000);
    const searcher = new sdk.PlaceSearch({
      city: regionCode || "全国",
      citylimit: Boolean(regionCode),
      type: "商务住宅",
      pageSize: 20,
      extensions: "all",
    });
    const center = new sdk.LngLat(workplace.lng, workplace.lat);
    shareSearch(JSON.stringify(["homes", regionCode, workplace.lng, workplace.lat, NEIGHBORHOOD_SEARCH_RADIUS_M]),
      done => searcher.searchNearBy("小区", center, NEIGHBORHOOD_SEARCH_RADIUS_M, done), (status, result) => {
      if (!active) return;
      window.clearTimeout(timer);
      if (status !== "complete") {
        setRecommendationsError("附近小区检索失败，可以继续手动搜索小区。");
        setRecommendationsLoading(false);
        return;
      }
      const nearby = result.poiList?.pois ?? result.pois ?? [];
      if (workplace.id === "current-position" || workplace.id === "map-point") setCity(nearby.map(cityName).find(Boolean) ?? "");
      const candidates = nearby
        .filter(poi => Boolean(poi.name && toCoordinate(poi.location)))
        .filter(poi => poi.id !== workplace.id && (/小区/.test(poi.name ?? "") || /住宅区|住宅小区/.test(poi.type ?? "")))
        .sort((left, right) => Number(left.distance ?? Number.POSITIVE_INFINITY) - Number(right.distance ?? Number.POSITIVE_INFINITY))
        .slice(0, MAX_RECOMMENDATIONS);
      setRecommendedNeighborhoods(candidates);
      setRecommendationsLoading(false);
    });

    return () => { active = false; window.clearTimeout(timer); };
  }, [regionCode, sdk, workplace?.id, workplace?.lat, workplace?.lng]);

  useEffect(() => {
    let active = true;
    fetchAMapJsApiConfig()
      .then(config => {
        if (!config.enabled) return null;
        return loadAMap(config);
      })
      .then(loadedSdk => {
        if (!active) return;
        if (!loadedSdk) {
          setUnconfigured(true);
          setConnectionError("高德地图未配置，暂时无法搜索地点。");
          return;
        }
        setSdk(loadedSdk);
      })
      .catch(() => {
        if (active) setConnectionError("高德地图连接失败，请刷新后重试。");
      });
    return () => {
      active = false;
    };
  }, []);

  // Catch input entered before the map SDK finished loading.
  useEffect(() => {
    if (sdk && workQuery.trim()) {
      if (matching) workSearch.search(workQuery);
      else workSearch.suggest(workQuery);
    }
  }, [sdk]);

  const changeQuery = (value: string, suggest = false) => {
    setMatching(false);
    setPendingScenario(false);
    setPicking(false);
    locateVersion.current++;
    setPositionError("");
    setLocating(false);
    setWorkQuery(value);
    if (suggest && sdk) workSearch.suggest(value);
    else workSearch.clear();
  };

  function locate() {
    changeQuery("");
    if (!sdk) return;
    const token = locateVersion.current;
    setLocating(true);
    const fail = () => {
      if (token !== locateVersion.current) return;
      setLocating(false);
      setPositionError("无法定位，请允许浏览器定位或直接搜索工作地。");
    };
    if (!navigator.geolocation) return fail();
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      if (token !== locateVersion.current) return;
      const [lng, lat] = wgs84togcj02(coords.longitude, coords.latitude);
      setCity("");
      setLocating(false);
      onWorkplaceChange({ id: "current-position", label: "当前位置", cityCode: null,
        lng, lat, entranceSource: "amap", entranceConfirmed: false });
    }, fail, { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 });
  }

  const setWorkplaceFromPoi = (poi: AMapPoi) => {
    const location = selectedWorkplace(poi);
    if (!location) return;
    const keyword = workQuery.trim();
    const next = [keyword, ...recent.filter(item => item !== keyword)].slice(0, 3);
    setRecent(next);
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(next)); } catch { /* memory only */ }
    setCity(cityName(poi));
    changeQuery("");
    onWorkplaceChange(location);
  };

  const addHomeFromPoi = (poi: AMapPoi) => {
    const location = locationFromPoi(poi, regionCode);
    if (!location || homes.length >= MAX_HOMES || homes.some(home => home.id === location.id)) return;
    onHomesChange([...homes, location]);
    setHomeQuery("");
    homeSearch.clear();
  };

  const recommendedHomesForComparison = () => {
    const uniqueHomes = new Map(homes.map(home => [home.id, home]));
    for (const poi of recommendedNeighborhoods) {
      const location = locationFromPoi(poi, regionCode);
      if (location && !uniqueHomes.has(location.id)) uniqueHomes.set(location.id, location);
    }
    return [...uniqueHomes.values()].slice(0, Math.min(MAX_HOMES, homes.length + 5));
  };

  const nextHomes = recommendedHomesForComparison();
  const newCount = nextHomes.length - homes.length;
  const searchLabel = pendingRoutes ? "补查新增配套路线" : manual ? "开始对比"
    : homes.length ? `继续筛选附近小区（新增 ${newCount} 个）` : "查看附近小区";
  const removeHome = (id: string) => onHomesChange(homes.filter(home => home.id !== id));

  useEffect(() => {
    if (!matching || !workSearch.results.length) return;
    const exact = workSearch.results.filter(poi => poi.name?.trim() === workQuery.trim());
    if (exact.length === 1) setWorkplaceFromPoi(exact[0]);
    else document.getElementById("workplace-search")?.focus();
  }, [matching, workSearch.results]);

  useEffect(() => {
    if (!pendingScenario || !workSearch.results.length) return;
    setWorkplaceFromPoi(workSearch.results[0]);
  }, [pendingScenario, workSearch.results]);

  useEffect(() => {
    if (!workplace || manual || comparing || reviewing || recommendationsLoading ||
      recommendedNeighborhoods.length < 2 || nextHomes.length < 2) return;
    const key = workplace.id;
    if (autoComparison.current === key) return;
    autoComparison.current = key;
    onRecommend(nextHomes);
  }, [workplace?.id, manual, comparing, reviewing, recommendationsLoading, recommendedNeighborhoods, homes, onRecommend]);

  const runPreset = (scenario: "commute" | "pair" | "amenities", query: string) => {
    onScenario(scenario);
    setManual(false);
    if (workplace) {
      if (homes.length < 2 && recommendedNeighborhoods.length >= 2) onRecommend(recommendedHomesForComparison());
      return;
    }
    setWorkQuery(query);
    setPendingScenario(true);
    workSearch.search(query);
  };

  const [width, setWidth] = useState(() => window.innerWidth);
  const mobile = width < 900;
  useEffect(() => {
    const update = () => setWidth(window.innerWidth);
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  const sampleRecent = ["上海张江高科", "大连海事大学"];
  const mobileRecent = recent.length ? recent : (width >= 680 && !fallbackRecentCleared ? sampleRecent : []);
  const scenarios = <div className="scenario-row" role="group" aria-label="快捷场景和地点">
        {mobile && !workplace && <span>快捷选房场景:</span>}
        <button aria-pressed={activeScenario === "commute"} aria-label="单人通勤" onClick={() => runPreset("commute", "上海张江高科")}>{mobile && <SceneIcon name="commute" />}单人通勤</button>
        <button aria-pressed={activeScenario === "pair"} aria-label="双人折中" onClick={() => runPreset("pair", "上海张江高科")}>{mobile && <SceneIcon name="pair" />}双人折中</button>
        <button aria-pressed={activeScenario === "amenities"} aria-label="生活配套优先" onClick={() => runPreset("amenities", "上海张江高科")}>{mobile && <SceneIcon name="amenities" />}生活配套优先</button></div>;
  return (<>
    <aside className="filter-sidebar" aria-label="地点选择与生活半径筛选">
    <section className="location-picker" data-has-workplace={!!workplace} aria-label="工作地与筛选条件"
      data-search-status={sdk ? "ready" : unconfigured ? "not-configured" : connectionError ? "error" : "loading"}>
      {width > 1250 ? scenarios : !mobile &&
      <select className="compact-scenario" aria-label="快捷场景" value="" onChange={event => {
        const key = event.target.value;
        if (key === "commute" || key === "pair" || key === "amenities") runPreset(key, "上海张江高科");
      }}>
        <option value="" disabled>场景</option>
        <option value="commute">单人通勤</option>
        <option value="pair">双人折中</option>
        <option value="amenities">生活配套优先</option>
      </select>}
        {panel && (mobile || !workplace) && createPortal(<div className="quick-start-row">
          {mobile && scenarios}
          {!workplace && !picking && !workSearch.results.length && !workSearch.loading && <>
          {mobile ? (mobileRecent.length > 0 ?
            <div className="shortcut-places" role="group" aria-label="最近搜索">
              <span>最近搜索:</span>
              {mobileRecent.slice(0, 1).map(term => <button key={term} title={term} onClick={() => { changeQuery(term); workSearch.search(term); }}>{term}</button>)}
              <button aria-label="清空最近搜索" onClick={() => {
                setRecent([]);
                setFallbackRecentCleared(true);
                try { localStorage.removeItem(HISTORY_KEY); } catch { /* memory only */ }
              }}>清空</button>
              {mobileRecent.slice(1).map(term => <button key={term} title={term} onClick={() => { changeQuery(term); workSearch.search(term); }}>{term}</button>)}
            </div> :
            <div className="shortcut-places" role="group" aria-label="示例地点">
              <span>示例地点:</span>
              {sampleRecent.map(term => <button key={term} title={term} onClick={() => { changeQuery(term); workSearch.search(term); }}>{term}</button>)}
            </div>) :
            [recent, ["大连海事大学", "北京中关村", "上海张江高科"].filter(item => !recent.includes(item))].map((items, index) => items.length > 0 &&
            <div key={index} className="shortcut-places" role="group" aria-label={index ? "示例地点" : "最近搜索"}>
              {!index && <span>最近</span>}
              {items.map(term => <button key={term} title={term} onClick={() => { changeQuery(term); workSearch.search(term); }}>{term}</button>)}
              {!index && <button aria-label="清空最近搜索" onClick={() => {
                setRecent([]);
                try { localStorage.removeItem(HISTORY_KEY); } catch { /* memory only */ }
              }}>清空</button>}
            </div>)}
          </>}
        </div>, panel)}
      {preview && <h2 id="location-picker-title" className="compact-title"><i>01</i>选择工作地</h2>}
      {workplace ? preview && <div className="work-tags">
        <div><strong>{workplace.label}</strong>
          <small>{city && <span>{city}</span>} {workplace.entranceConfirmed ? "路线终点已确认" : "请核对路线终点"}</small>
        </div>
        {preview && !comparing && <button aria-label="重新选择地点" onClick={() => onWorkplaceChange(null)}>更换</button>}
        {!workplace.entranceConfirmed && !comparing && <button onClick={() => onWorkplaceChange({ ...workplace, entranceSource: "user", entranceConfirmed: true })}>确认点位</button>}
      </div> : <>
        <PlaceSearchField title="工作地" query={workQuery} setQuery={(value, composing) => changeQuery(value, !composing)} search={workSearch.search}
          loading={workSearch.loading} error={connectionError || positionError || workSearch.error} results={workSearch.results}
          onSelect={poi => setWorkplaceFromPoi(poi)}
          buttonLabel="搜索工作地" onLocate={locate} locating={locating} />
        {matching && <small role="status">{workSearch.results.length ? "请从高德结果中选择工作地，选定后继续选房。" :
          workSearch.error || connectionError ? "请修改工作地名称后重试，已保留选房偏好。" : "正在匹配工作地…"}</small>}
        {!sdk && !connectionError && <small role="status">正在连接高德地图…</small>}
        {panel && createPortal(<div className="fallback-links">
          <button aria-expanded={picking} onClick={() => {
            changeQuery("");
            setPicking(!picking);
          }}>{picking ? "收起地图" : "地图选点"}</button>
          <button aria-expanded={manual} onClick={() => {
            changeQuery("");
            setManual(!manual);
            if (!manual) requestAnimationFrame(() => document.getElementById("home-search")?.focus());
          }}>{manual ? "收起手动选择" : "手动选小区"}</button>
        </div>, panel)}
        {picking && sdk && <PointPicker sdk={sdk} onPick={point => {
          changeQuery("");
          setCity("");
          onWorkplaceChange(point);
        }} />}
      </>}
      {children}
      {panel && (workplace || manual) && createPortal(<div className="candidate-status-bar">
        {workplace && <div className="neighborhood-recommendations" aria-label="附近小区">
          {(!preview || manual) && recommendationsLoading && <p className="recommendation-status" role="status">正在查找附近小区…</p>}
          {(!preview || manual) && recommendationsError && <p className="field-message" role="alert">{recommendationsError}</p>}
          {!preview && !recommendationsLoading && !recommendationsError && recommendedNeighborhoods.length === 0 && <p className="recommendation-status">暂未找到附近小区，可用下方搜索手动添加。</p>}
          {!manual && !recommendationsLoading && nextHomes.length === 1 && <p>至少需要两个小区，请手动补充。</p>}
        </div>}
        {!comparing && !reviewing && (manual || pendingRoutes ? canCompare : newCount > 0 && nextHomes.length >= 2) &&
          <button className="recommendation-run-button" onClick={() => manual || pendingRoutes ? onCompare() : onRecommend(nextHomes)}>{searchLabel}</button>}
        <details className="manual-homes" open={manual} onToggle={event => setManual(event.currentTarget.open)}>
          <summary>{!workplace ? "已选小区" : manual ? "返回附近推荐" : "手动选小区"}{homes.length ? ` · 已选 ${homes.length} 个` : ""}</summary>
          {!workplace && <p className="location-note">可先添加 2–20 个小区，再选择工作地计算通勤。</p>}
          {recommendedNeighborhoods.length > 0 && <ul className="recommendation-list">
            {recommendedNeighborhoods.slice(0, 5).map((poi, index) => {
              const location = locationFromPoi(poi, regionCode);
              const added = Boolean(location && homes.some(home => home.id === location.id));
              return <li key={poi.id || location?.id || `${poi.name}-${index}`}>
                <span className="recommendation-copy"><strong>{poi.name}</strong><small>{fullAddress(poi)} · {formatPoiDistance(poi.distance)}</small></span>
                <button type="button" disabled={!location || added || homes.length >= MAX_HOMES || comparing} onClick={() => addHomeFromPoi(poi)}>{added ? "已加入" : "加入候选"}</button>
              </li>;
            })}
          </ul>}

          {!comparing && homes.length < MAX_HOMES && <PlaceSearchField title="候选小区"
            query={homeQuery} setQuery={value => { setHomeQuery(value); homeSearch.clear(); }}
            search={homeSearch.search} loading={homeSearch.loading} error={homeSearch.error}
            results={homeSearch.results} selectedHomes={homes} onSelect={addHomeFromPoi} buttonLabel="搜索并添加" />}

          {homes.length > 0 && <ul className="selected-home-list" aria-label="已选候选小区">
            {homes.map((home, index) => <li key={home.id}>
              <span className={`mini-letter letter-${["a", "b", "c", "d", "e"][index % 5]}`}>{index + 1}</span>
              <span className="selected-home-copy"><strong>{home.label}</strong><small>{home.entranceConfirmed ? "入口点已确认" : "POI 点位待确认"}</small></span>
              <span className="selected-home-actions">
                {!home.entranceConfirmed && <button type="button" aria-label={`确认 ${home.label} 的路线起点`} disabled={comparing} onClick={() => onHomesChange(homes.map(item => item.id === home.id ? { ...item, entranceSource: "user", entranceConfirmed: true } : item))}>确认点位</button>}
                <button type="button" aria-label={`移除 ${home.label}`} disabled={comparing} onClick={() => removeHome(home.id)}>移除</button>
              </span>
            </li>)}
          </ul>}
          {homes.length > 0 && <p className="location-note">地图点位可能在小区中心，请核对入口位置后再确认。</p>}
        </details>
      </div>, panel)}
      {error && <p className="field-message field-error" role="alert">{error}</p>}
    </section>
    </aside>
  </>);
}

export function PlaceSearchField({ title, query, setQuery, search, loading, error, results, onSelect, buttonLabel, onLocate, locating, selectedHomes }: {
  selectedHomes?: LocationRef[];
  title: string;
  query: string;
  setQuery: (value: string, composing?: boolean) => void;
  search: (query: string) => void;
  loading: boolean;
  error: string | null;
  results: AMapPoi[];
  onSelect: (poi: AMapPoi) => void;
  buttonLabel: string;
  onLocate?: () => void;
  locating?: boolean;
}) {
  const composing = useRef(false);
  const [closed, setClosed] = useState(false);
  useEffect(() => { if (results.length) setClosed(false); }, [results]);
  return (<div className="place-search-field" onKeyDown={event => {
    if (event.key === "Enter" && !closed && !composing.current && results.length && !loading && event.target instanceof HTMLInputElement) {
      event.preventDefault();
      onSelect(results[0]);
      return;
    }
    if (event.key === "Escape") setClosed(true);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const choices = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(".place-results button:enabled")];
      if (!choices.length) return;
      event.preventDefault();
      const index = choices.indexOf(event.target as HTMLButtonElement);
      if (event.key === "ArrowUp" && index === 0) event.currentTarget.querySelector("input")?.focus();
      else choices[(index + (event.key === "ArrowDown" ? 1 : -1) + choices.length) % choices.length].focus();
    }
  }}>
      <form className="search-line" onSubmit={event => { event.preventDefault(); setClosed(false); search(query); }}>
        <span className="search-icon" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="11" cy="11" r="7.2" /><path d="m16.4 16.4 4.6 4.6" /></svg></span>
        <input aria-label={title} type="search" id={onLocate ? "workplace-search" : "home-search"}
          value={query} placeholder={onLocate ? "输入公司、园区或地铁站" : "输入小区名称"}
          autoComplete="off" onFocus={() => setClosed(false)}
          onCompositionStart={() => { composing.current = true; }}
          onCompositionEnd={event => { composing.current = false; setClosed(false); setQuery(event.currentTarget.value); }}
          onChange={event => { setClosed(false); setQuery(event.currentTarget.value, composing.current); }} />
        <button type="submit" aria-label={buttonLabel}>{loading ? "搜索中" : "搜索"}</button>
        {onLocate && <button type="button" onClick={onLocate} aria-label="定位当前位置">
          <svg width="18" height="18" viewBox="0 0 24 24" stroke="currentColor" fill="none" strokeWidth="2" aria-hidden="true"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/><path d="M12 0v4m0 16v4M0 12h4m16 0h4"/></svg>
          <span>定位</span></button>}
      </form>
      {locating && <small role="status">正在获取位置…</small>}
      {error && <p className="field-message" role="alert">{error}</p>}
      {!closed && results.length > 0 && <ul className="place-results" aria-label={`${title}搜索结果`}>
        {results.map((poi, index) => <li key={poi.id || `${poi.name}-${index}`}>
          <button type="button" disabled={selectedHomes?.some(item => item.id === poi.id)} onClick={() => onSelect(poi)}>
            <strong>{poi.name}{selectedHomes?.some(item => item.id === poi.id) && " · 已加入"}</strong>
            <span>{[cityName(poi) || "城市待确认", poi.type?.split(";").pop() || "地点", poi.adname, poi.address && fullAddress(poi)].filter(Boolean).join(" · ")}</span>
          </button>
        </li>)}
      </ul>}
    </div>
  );
}

function PointPicker({ sdk, onPick }: { sdk: AMapSdk; onPick: (point: LocationRef) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const [point, setPoint] = useState<LocationRef | null>(null);
  const [status, setStatus] = useState("正在加载地图…");
  useEffect(() => {
    if (!host.current) return;
    let map: InstanceType<AMapSdk["Map"]>;
    try {
      map = new sdk.Map(host.current, { zoom: 12, resizeEnable: true });
    } catch {
      setStatus("地图加载失败，请返回搜索或手动选择小区。");
      return;
    }
    const timer = window.setTimeout(() => setStatus("加载超时，请检查网络或返回搜索。"), 15000);
    map.addControl(new sdk.ToolBar());
    map.on("complete", () => {
      window.clearTimeout(timer);
      setStatus("拖动或缩放地图，点击工作地入口。");
    });
    map.on("click", event => {
      const position = toCoordinate(event.lnglat);
      if (!position) return;
      map.clearMap();
      map.add(new sdk.Marker({ position }));
      setPoint({ id: "map-point", label: "地图选点", cityCode: null, lng: position[0], lat: position[1],
        entranceSource: "user", entranceConfirmed: true });
    });
    return () => { window.clearTimeout(timer); map.destroy(); };
  }, [sdk]);
  return <div className="point-picker">
    <div className="point-map" ref={host} aria-label="工作地选点地图" />
    <small role="status">{point ? "已标记位置，可重新点选。" : status}</small>
    {point && <button onClick={() => onPick(point)}>确认工作地</button>}
  </div>;
}
