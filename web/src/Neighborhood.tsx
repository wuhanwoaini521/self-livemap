import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { NeighborhoodSession, nearbyServices, planLocalWalk, serviceTypes, type ServicePlace, type ServiceType, type Walk } from "./amapRoutes";
import { createAMapNavigation, searchAMapAround, type NearbyMCPPlace } from "./api";
import type { Evidence, LocationRef } from "./types";
import "./neighborhood.css";

export interface LocalTrip {
  home: LocationRef;
  destination: LocationRef;
  walk: Walk | null;
  loading: boolean;
}

const groups = [...new Set(serviceTypes.map(type => type.group))];
type Choice = ServicePlace & { type: ServiceType; walk?: Walk };

const serviceIcons = {
  吃饭买菜: "M2 10h20l-3 10H5L2 10Zm5 0 4-7m6 7-4-7M9 14v3m6-3v3",
  公共交通: "M5 19V6Q5 3 8 3h8q3 0 3 3v13H5Zm0-7h14M8 16h1m6 0h1M7 19v2m10-2v2",
  就医购药: "M3 8h18v13H3zM8 8V4h8v4m-4 4v5m-2.5-2.5h5",
  运动休闲: "M2 10v4m3-7v10m3-12v14m0-7h8m0-7v14m3-12v10m3-7v4",
};

function ServiceArt({ group }: { group: ServiceType["group"] }) {
  return <svg className="service-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
      <path d={serviceIcons[group]} />
  </svg>;
}

function duration(seconds: number) {
  return Math.floor(seconds / 60) + "分" + (seconds % 60 ? seconds % 60 + "秒" : "");
}

function distanceLabel(item: Choice) {
  return item.walk?.durationSec != null ? "步行 " + duration(item.walk.durationSec)
    : item.distance != null ? `直线 ${item.distance} 米` : "距离待查";
}

function byDistance(a: Choice, b: Choice) {
  return (a.distance ?? Infinity) - (b.distance ?? Infinity);
}

export function homeKey(place: LocationRef) {
  return JSON.stringify([place.id, place.cityCode, place.lng, place.lat]);
}

export function Neighborhood({ home, sessions, routes, trip, onTrip, onResults, personalizedTerms = [] }: {
  onResults: () => void;
  sessions: Map<string, NeighborhoodSession>;
  home: LocationRef;
  routes: Evidence[];
  trip: LocalTrip | null;
  onTrip: Dispatch<SetStateAction<LocalTrip | null>>;
  personalizedTerms?: string[];
}) {
  const key = homeKey(home);
  const [session] = useState(() => sessions.get(key) ?? new NeighborhoodSession());
  const results = [...session.services.values()];
  const [retry, setRetry] = useState(0);
  const [requested, setRequested] = useState(false);
  const [expanded, setExpanded] = useState<ServiceType["group"] | null>(null);
  const [mcpKeyword, setMcpKeyword] = useState("");
  const [mcpResults, setMcpResults] = useState<NearbyMCPPlace[]>([]);
  const [mcpBusy, setMcpBusy] = useState(false);
  const [mcpMessage, setMcpMessage] = useState("");
  const [mcpNavigation, setMcpNavigation] = useState<Record<string, string>>({});
  const [walks, setWalks] = useState(() => new Map(session.walks));
  const request = useRef(0);
  const tripBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!trip || !tripBox.current) return;
    const rect = tripBox.current.getBoundingClientRect();
    if (rect.bottom > window.innerHeight || rect.top < 0) {
      tripBox.current.scrollIntoView({ block: "center", behavior: "instant" });
    }
  }, [trip]);
  useEffect(() => {
    sessions.set(key, session);
    if (!requested) return;
    if (session.results.size === serviceTypes.length) return;
    const controller = new AbortController();
    session.loadingDetails = true;
    onResults();
    const timer = window.setTimeout(() => {
      void nearbyServices(home, session, controller.signal, onResults).finally(() => {
        if (!controller.signal.aborted) {
          session.loadingDetails = false;
          onResults();
        }
      });
    }, 350);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
      session.loadingDetails = false;
      onResults();
    };
  }, [key, sessions, session, retry, requested]);

  useEffect(() => () => { request.current++; }, []);
  const failed = [...session.results.values()].filter(item => item.failed);
  const pending = requested && session.results.size < serviceTypes.length;
  const choices: Choice[] = results.flatMap(({ type, results: points }) => points.map(point => {
    const previous = routes.find(route => route.mode === "walking" && !route.errorCode &&
      route.destination.id === point.location.id && route.destination.lng === point.location.lng &&
      route.destination.lat === point.location.lat);
    return { ...point, type, walk: walks.get(homeKey(point.location)) ?? previous };
  })).sort(byDistance);

  async function select(item: Choice) {
    const token = ++request.current;
    const destination = item.location;
    const existing = item.walk ?? session.walks.get(homeKey(destination));
    if (existing) {
      onTrip({ home, destination, walk: existing, loading: false });
      return;
    }
    onTrip({ home, destination, walk: null, loading: true });
    const target = homeKey(destination);
    let task = session.walking.get(target);
    if (!task) {
      task = planLocalWalk(home, destination).catch(() => null).then(walk => {
        if (walk) session.walks.set(target, walk);
        session.walking.delete(target);
        return walk;
      });
      session.walking.set(target, task);
    }
    const walk = await task;
    if (request.current !== token) return;
    if (walk) setWalks(new Map(session.walks));
    onTrip(current => current?.loading && current.home.id === home.id && current.destination.id === destination.id
      ? { home, destination, walk, loading: false } : current);
  }

  const closeBy = serviceTypes.filter(type => choices.some(item => item.type === type &&
    item.distance !== null && item.distance <= 500));
  const farther = serviceTypes.filter(type => !closeBy.includes(type) && choices.some(item =>
    item.type === type && item.distance !== null && item.distance > 500));
  const unknownDistances = serviceTypes.filter(type => choices.some(item => item.type === type)
    && !closeBy.includes(type) && !farther.includes(type));
  const missing = serviceTypes.filter(type => results.some(item =>
    item.type === type && !item.failed && !item.results.length));
  const selected = choices.find(item => item.location.id === trip?.destination.id);
  async function searchPersonalized(keyword = mcpKeyword) {
    const clean = keyword.trim();
    if (!clean || home.lng == null || home.lat == null) return;
    setMcpKeyword(clean);
    setMcpBusy(true);
    setMcpMessage("");
    try {
      const response = await searchAMapAround(clean, {lng:home.lng,lat:home.lat});
      setMcpResults(response.results);
      if (!response.results.length) setMcpMessage("1 公里内暂未查到相关地点");
    } catch (error) {
      setMcpMessage(error instanceof Error ? error.message : "高德周边搜索暂时不可用");
      setMcpResults([]);
    } finally { setMcpBusy(false); }
  }
  async function navigatePersonalized(place: NearbyMCPPlace) {
    try {
      const {url} = await createAMapNavigation(place.location);
      setMcpNavigation(previous => ({...previous,[place.id]:url}));
    } catch {
      setMcpMessage("导航链接暂时不可用，请稍后重试");
    }
  }
  function recommendation(group: ServiceType["group"]) {
    const options = choices.filter(item => item.type.group === group);
    return group === "吃饭买菜"
      ? options.find(item => item.type.name !== "餐饮") ?? options[0] : options[0];
  }
  const firstType = expanded && recommendation(expanded)?.type;
  const inspected = choices.filter(item => item.type.group === expanded)
    .sort((a, b) => Number(b.type === firstType) - Number(a.type === firstType)
      || serviceTypes.indexOf(a.type) - serviceTypes.indexOf(b.type) || byDistance(a, b));
  const alternatives = choices.filter(item => item.type === selected?.type && item.walk?.durationSec != null)
    .sort((a, b) => a.walk!.durationSec! - b.walk!.durationSec!);
  const fastest = alternatives[0];
  const extraMeters = selected?.distance != null && trip?.walk?.distanceM != null
    ? trip.walk.distanceM - selected.distance : null;
  return <section className="life-panel" aria-label="周边配套" aria-busy={pending}>
    <header>
      <h2>{home.label} · 周边配套</h2>
      <span>高德 · 直线 1 公里内</span>
    </header>
    {!requested && session.results.size < serviceTypes.length && <div className="quick-input advice">
      <button onClick={() => setRequested(true)}>查完整周边配套</button>
      <small>最多补查 {serviceTypes.length - session.results.size} 类，切换小区不会自动查询。</small>
    </div>}
    <section className="personalized-amenities" aria-label="个性化周边搜索">
      <strong>按你的生活偏好找配套</strong>
      <form onSubmit={event => { event.preventDefault(); void searchPersonalized(); }}>
        <input aria-label="个性化配套关键词" value={mcpKeyword} maxLength={80}
          onChange={event => setMcpKeyword(event.currentTarget.value)} placeholder="例如：宠物医院、游泳馆" />
        <button disabled={mcpBusy || !mcpKeyword.trim() || home.lng == null}>{mcpBusy ? "搜索中…" : "搜索"}</button>
      </form>
      <div className="personalized-suggestions">
        {[...new Set([...personalizedTerms, "宠物医院","健身房","充电站","游泳馆"])].slice(0,6).map(keyword =>
          <button key={keyword} disabled={mcpBusy || home.lng == null}
            onClick={() => void searchPersonalized(keyword)}>{keyword}</button>)}
      </div>
      {mcpMessage && <p role="status">{mcpMessage}</p>}
      {!!mcpResults.length && <ul className="personalized-results">
        {mcpResults.map(place => <li key={place.id}>
          {place.photo[0] && <img src={place.photo[0]} alt="" loading="lazy" />}
          <div><strong>{place.name}</strong><small>{place.address || place.businessArea || "地址待补充"}</small>
            <small>直线 {place.distance} 米{place.rating ? ` · 评分 ${place.rating}` : ""}
              {place.openingHours ? ` · ${place.openingHours}` : ""}</small>
            <small>{place.source || "高德 MCP"}</small>
          </div>
          {mcpNavigation[place.id] ? <a href={mcpNavigation[place.id]}>导航</a>
            : <button onClick={() => void navigatePersonalized(place)}>导航</button>}
        </li>)}
      </ul>}
      <small>高德 MCP 实时查询，距离为直线估算，营业信息以地点详情为准。</small>
    </section>
    {(requested || results.length > 0) && <div className="life-groups">
      {groups.map(group => {
        const best = recommendation(group);
        const waiting = serviceTypes.some(type => type.group === group && !results.some(result => result.type === type));
        const unavailable = failed.some(item => item.type.group === group);
        return <button key={group} aria-expanded={expanded === group} disabled={!best}
          title={best?.location.label}
          onClick={() => {
            request.current++;
            onTrip(null);
            setExpanded(expanded === group ? null : group);
          }}>
          <span><ServiceArt group={group} />{group}<i aria-hidden="true">{best && (expanded === group ? "−" : "＋")}</i></span>
          <strong>{best?.location.label ?? (waiting ? (requested ? "查询中…" : "未查询") : unavailable ? "查询不完整" : "暂未搜到")}</strong>
          <small>{best && `${best.type.name} · ${best.distance == null ? "距离待查" : `直线 ${best.distance} 米`}`}</small>
        </button>;
      })}
    </div>}
    {(requested || results.length > 0) && <details className="life-summary">
      <summary>{pending ? `正在查找生活配套 · ${session.results.size} / ${serviceTypes.length}` : "查看周边分布与推荐依据"}{!home.entranceConfirmed && " · 起点待确认"}</summary>
    <p>
      {pending ? `正在查找生活配套 · ${session.results.size} / ${serviceTypes.length}`
        : closeBy.length ? `500 米内找到${closeBy.map(type => type.name).join("、")}。`
        : choices.length ? "本次没有查到直线 500 米内有明确距离的配套。" : "暂未查到可推荐的地点。"}
      {!pending && farther.length > 0 && ` 500 米至 1 公里有${farther.map(type => type.name).join("、")}。`}
      {!pending && unknownDistances.length > 0 && ` ${unknownDistances.map(type => type.name).join("、")}距离待查。`}
      {!pending && missing.length > 0 && ` 1 公里内未搜到${missing.map(type => type.name).join("、")}。`}
    </p>
      买菜优先看超市和菜市场，其他按直线距离展示。展开可查步行路线。
    </details>}
    {expanded && <div className="life-list">
      {inspected.map(item => <button key={item.type.name + item.location.id} className="service-row"
        aria-pressed={selected?.location.id === item.location.id}
        onClick={() => void select(item)}>
        <span>{item.type.name}</span>
        <span><strong>{item.location.label}</strong><small>{item.address}</small></span>
        <span>{distanceLabel(item)}<small>{item.walk && item.distance != null ? `直线 ${item.distance} 米` : "看步行路线 ›"}</small></span>
      </button>)}
    </div>}
    {failed.length > 0 && <p>{failed.map(item => item.type.name).join("、")}暂时没有返回结果。
      <button disabled={pending} onClick={() => {
        failed.forEach(item => session.results.delete(item.type));
        setRetry(value => value + 1);
        setRequested(true);
        onResults();
      }}>重试失败项</button></p>}
    {trip && <div ref={tripBox} className="life-trip" key={trip.destination.id}>
      <button onClick={() => { request.current++; onTrip(null); }}>返回筛选路线</button>
      <strong>步行到{trip.destination.label}</strong>
      <p aria-live="polite">{trip.loading ? "正在规划…" : trip.walk?.durationSec != null
        ? duration(trip.walk.durationSec) + (trip.walk.distanceM != null ? ` · 路程 ${trip.walk.distanceM} 米` : "")
        : "步行路线暂不可用，点击地点重试"}
        {!trip.destination.entranceConfirmed && " · 终点为地图点位"}</p>
      {extraMeters != null && extraMeters > 0 && <p>步行比直线多约 {extraMeters} 米，注意小区出入口和过街位置。</p>}
      {alternatives.length > 1 && fastest && <p>已规划的 {alternatives.length} 个{fastest.type.name}中，
        {fastest.location.label} 步行用时最短（{duration(fastest.walk!.durationSec!)}）。</p>}
      {!!trip.walk?.routeSteps.length && <details><summary>展开步行指引</summary>
        <ol>{trip.walk.routeSteps.map((step, index) => <li key={index}>{step}</li>)}</ol></details>}
      <a href="#map-title">查看地图 ↓</a>
    </div>}
  </section>;
}
