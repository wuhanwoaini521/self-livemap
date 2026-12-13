import { useEffect, useMemo, useState } from "react";
import { fetchAMapJsApiConfig } from "./api";
import {
  loadAMap,
  type AMapDistrict,
  type AMapPoi,
  type AMapSearchResult,
  type AMapSdk,
} from "./amap";
import type { LocationRef } from "./types";

interface Props {
  workplace: LocationRef | null;
  homes: LocationRef[];
  onWorkplaceChange: (location: LocationRef | null) => void;
  onHomesChange: (locations: LocationRef[]) => void;
  onCompare: () => void;
  onRecommend: (locations: LocationRef[]) => void;
  comparing: boolean;
  error: string | null;
}

interface SearchState {
  results: AMapPoi[];
  loading: boolean;
  error: string | null;
  searched: boolean;
}

const MAX_HOMES = 5;
const MAX_RECOMMENDATIONS = 5;
const NEIGHBORHOOD_SEARCH_RADIUS_M = 5000;

function districtOptions(result: AMapSearchResult): AMapDistrict[] {
  return result.districtList?.[0]?.districtList ?? [];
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
  const meters = Number(value);
  if (!Number.isFinite(meters)) return "附近";
  return meters >= 1000 ? `${(meters / 1000).toFixed(1)} 公里直线` : `${Math.round(meters)} 米直线`;
}

function usePlaceSearch(sdk: AMapSdk | null, regionCode: string | undefined) {
  const [state, setState] = useState<SearchState>({ results: [], loading: false, error: null, searched: false });

  const search = (query: string) => {
    if (!sdk || !regionCode || !query.trim()) return;
    setState({ results: [], loading: true, error: null, searched: false });
    const searcher = new sdk.PlaceSearch({
      city: regionCode,
      citylimit: true,
      pageSize: 8,
      extensions: "all",
    });
    searcher.search(query.trim(), (status, result) => {
      const pois = result.poiList?.pois ?? result.pois ?? [];
      if (status !== "complete") {
        setState({ results: [], loading: false, error: "地点搜索暂时失败，请调整关键词后重试。", searched: true });
        return;
      }
      setState({
        results: pois.filter(poi => toCoordinate(poi.location) !== null),
        loading: false,
        error: null,
        searched: true,
      });
    });
  };

  return { ...state, search, clear: () => setState({ results: [], loading: false, error: null, searched: false }) };
}

function locationFromPoi(poi: AMapPoi, cityCode: string | undefined): LocationRef | null {
  const entrance = toCoordinate(poi.entr_location);
  const coordinate = entrance ?? toCoordinate(poi.location);
  if (!coordinate || !poi.name) return null;
  return {
    id: poi.id || `${coordinate[0]},${coordinate[1]}`,
    label: poi.name,
    cityCode: poi.citycode || cityCode || null,
    lng: coordinate[0],
    lat: coordinate[1],
    entranceSource: "amap",
    entranceConfirmed: entrance !== null,
  };
}

export function LocationPicker({
  workplace,
  homes,
  onWorkplaceChange,
  onHomesChange,
  onCompare,
  onRecommend,
  comparing,
  error,
}: Props) {
  const [sdk, setSdk] = useState<AMapSdk | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const [districtError, setDistrictError] = useState<string | null>(null);
  const [provinces, setProvinces] = useState<AMapDistrict[]>([]);
  const [cities, setCities] = useState<AMapDistrict[]>([]);
  const [districts, setDistricts] = useState<AMapDistrict[]>([]);
  const [provinceCode, setProvinceCode] = useState("");
  const [cityCode, setCityCode] = useState("");
  const [districtCode, setDistrictCode] = useState("");
  const [workQuery, setWorkQuery] = useState("");
  const [homeQuery, setHomeQuery] = useState("");
  const [recommendedNeighborhoods, setRecommendedNeighborhoods] = useState<AMapPoi[]>([]);
  const [recommendationsLoading, setRecommendationsLoading] = useState(false);
  const [recommendationsError, setRecommendationsError] = useState<string | null>(null);
  const regionCode = districtCode || cityCode;
  const workSearch = usePlaceSearch(sdk, regionCode || undefined);
  const homeSearch = usePlaceSearch(sdk, regionCode || undefined);
  const selectedProvince = useMemo(() => provinces.find(item => item.adcode === provinceCode), [provinces, provinceCode]);
  const selectedCity = useMemo(() => cities.find(item => item.adcode === cityCode), [cities, cityCode]);
  const selectedDistrict = useMemo(() => districts.find(item => item.adcode === districtCode), [districts, districtCode]);
  const canCompare = Boolean(workplace && homes.length >= 2 && homes.length <= MAX_HOMES && regionCode);

  useEffect(() => {
    if (!sdk || !workplace || workplace.lng === null || workplace.lat === null || !regionCode) {
      setRecommendedNeighborhoods([]);
      setRecommendationsLoading(false);
      setRecommendationsError(null);
      return;
    }

    let active = true;
    setRecommendedNeighborhoods([]);
    setRecommendationsLoading(true);
    setRecommendationsError(null);
    const searcher = new sdk.PlaceSearch({
      city: regionCode,
      citylimit: true,
      type: "商务住宅",
      pageSize: 20,
      extensions: "all",
    });
    searcher.searchNearBy("小区", new sdk.LngLat(workplace.lng, workplace.lat), NEIGHBORHOOD_SEARCH_RADIUS_M, (status, result) => {
      if (!active) return;
      if (status !== "complete") {
        setRecommendationsError("附近小区检索失败，可以继续手动搜索小区。");
        setRecommendationsLoading(false);
        return;
      }
      const candidates = (result.poiList?.pois ?? result.pois ?? [])
        .filter(poi => Boolean(poi.name && toCoordinate(poi.location)))
        .filter(poi => poi.id !== workplace.id && (/小区/.test(poi.name ?? "") || /住宅区|住宅小区/.test(poi.type ?? "")))
        .sort((left, right) => Number(left.distance ?? Number.POSITIVE_INFINITY) - Number(right.distance ?? Number.POSITIVE_INFINITY))
        .slice(0, MAX_RECOMMENDATIONS);
      setRecommendedNeighborhoods(candidates);
      setRecommendationsLoading(false);
    });

    return () => { active = false; };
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
        if (!loadedSdk) return;
        setSdk(loadedSdk);
        setMapReady(true);
      })
      .catch(() => {
        if (active) setMapReady(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!sdk) return;
    const searcher = new sdk.DistrictSearch({ level: "country", subdistrict: 1, extensions: "base" });
    searcher.search("中国", (status, result) => {
      if (status !== "complete") {
        setDistrictError("暂时无法读取行政区，请检查高德地图配置和网络。 ");
        return;
      }
      setProvinces(districtOptions(result));
    });
  }, [sdk]);

  const clearSelectedPlaces = () => {
    onWorkplaceChange(null);
    onHomesChange([]);
    setWorkQuery("");
    setHomeQuery("");
    workSearch.clear();
    homeSearch.clear();
  };

  const loadChildren = (keyword: string, level: string, done: (items: AMapDistrict[]) => void) => {
    if (!sdk) return;
    setDistrictError(null);
    const searcher = new sdk.DistrictSearch({ level, subdistrict: 1, extensions: "base" });
    searcher.search(keyword, (status, result) => {
      if (status !== "complete") {
        setDistrictError("行政区查询暂时失败，请重新选择上一级区域。 ");
        done([]);
        return;
      }
      done(districtOptions(result));
    });
  };

  const changeProvince = (value: string) => {
    clearSelectedPlaces();
    setProvinceCode(value);
    setCityCode("");
    setDistrictCode("");
    setCities([]);
    setDistricts([]);
    const province = provinces.find(item => item.adcode === value);
    if (province) loadChildren(province.name || "", "province", setCities);
  };

  const changeCity = (value: string) => {
    clearSelectedPlaces();
    setCityCode(value);
    setDistrictCode("");
    setDistricts([]);
    const city = cities.find(item => item.adcode === value);
    if (city) loadChildren(city.name || "", "city", setDistricts);
  };

  const changeDistrict = (value: string) => {
    clearSelectedPlaces();
    setDistrictCode(value);
  };

  const setWorkplaceFromPoi = (poi: AMapPoi) => {
    const location = locationFromPoi(poi, selectedCity?.citycode);
    if (!location) return;
    onWorkplaceChange(location);
    setWorkQuery("");
    workSearch.clear();
  };

  const addHomeFromPoi = (poi: AMapPoi) => {
    const location = locationFromPoi(poi, selectedCity?.citycode);
    if (!location || homes.length >= MAX_HOMES || homes.some(home => home.id === location.id)) return;
    onHomesChange([...homes, location]);
    setHomeQuery("");
    homeSearch.clear();
  };

  const recommendedHomesForComparison = () => {
    const uniqueHomes = new Map(homes.map(home => [home.id, home]));
    for (const poi of recommendedNeighborhoods) {
      const location = locationFromPoi(poi, selectedCity?.citycode);
      if (location && !uniqueHomes.has(location.id)) uniqueHomes.set(location.id, location);
    }
    return [...uniqueHomes.values()].slice(0, MAX_HOMES);
  };

  const removeHome = (id: string) => onHomesChange(homes.filter(home => home.id !== id));

  return (
    <section className="location-picker" aria-labelledby="location-picker-title">
      <div className="location-picker-heading">
        <div>
          <p className="section-kicker">开始比较</p>
          <h2 id="location-picker-title">选择工作地和小区</h2>
        </div>
        <span className="location-count">{homes.length}/{MAX_HOMES}</span>
      </div>
      <p className="location-picker-intro">先限定省、市、区，再从高德地点结果中确认位置。每次最多比较 5 个小区。</p>

      <div className="area-select-grid">
        <label>
          <span>省份</span>
          <select aria-label="省份" value={provinceCode} disabled={!mapReady || provinces.length === 0} onChange={event => changeProvince(event.currentTarget.value)}>
            <option value="">选择省份</option>
            {provinces.map(item => <option key={item.adcode} value={item.adcode}>{item.name}</option>)}
          </select>
        </label>
        <label>
          <span>城市</span>
          <select aria-label="城市" value={cityCode} disabled={!provinceCode || cities.length === 0} onChange={event => changeCity(event.currentTarget.value)}>
            <option value="">选择城市</option>
            {cities.map(item => <option key={item.adcode} value={item.adcode}>{item.name}</option>)}
          </select>
        </label>
        <label>
          <span>区域</span>
          <select aria-label="区域" value={districtCode} disabled={!cityCode || districts.length === 0} onChange={event => changeDistrict(event.currentTarget.value)}>
            <option value="">选择区域</option>
            {districts.map(item => <option key={item.adcode} value={item.adcode}>{item.name}</option>)}
          </select>
        </label>
      </div>
      {districtError && <p className="field-message" role="alert">{districtError}</p>}
      {!mapReady && <p className="field-message">正在连接高德地点服务；请确认 JS API Key 和安全密钥已配置。</p>}
      {selectedProvince && selectedCity && selectedDistrict && <p className="selected-area">当前范围：{selectedProvince.name} · {selectedCity.name} · {selectedDistrict.name}</p>}

      <PlaceSearchField
        title="工作地"
        description="搜索公司、园区、写字楼或地铁站"
        query={workQuery}
        setQuery={setWorkQuery}
        search={workSearch.search}
        loading={workSearch.loading}
        error={workSearch.error}
        searched={workSearch.searched}
        results={workSearch.results}
        selected={workplace}
        onSelect={setWorkplaceFromPoi}
        onClear={() => { onWorkplaceChange(null); workSearch.clear(); }}
        onConfirm={() => workplace && onWorkplaceChange({ ...workplace, entranceSource: "user", entranceConfirmed: true })}
        disabled={!regionCode || !sdk || comparing}
        buttonLabel="搜索工作地"
      />

      {workplace && <section className="neighborhood-recommendations" aria-labelledby="nearby-neighborhoods-title">
        <div className="recommendation-heading">
          <strong id="nearby-neighborhoods-title">公司附近的小区</strong>
          <span>5 公里内</span>
        </div>
        <p>按直线距离推荐地图中的住宅小区 POI。加入后会按你的通勤和公园条件筛选；这里不提供在售/在租房源或价格。</p>
        {recommendationsLoading && <p className="recommendation-status" role="status">正在查找附近小区…</p>}
        {recommendationsError && <p className="field-message" role="alert">{recommendationsError}</p>}
        {!recommendationsLoading && !recommendationsError && recommendedNeighborhoods.length === 0 && <p className="recommendation-status">暂未找到附近小区，可用下方搜索手动添加。</p>}
        {recommendedNeighborhoods.length > 0 && <ul className="recommendation-list">
          {recommendedNeighborhoods.map((poi, index) => {
            const location = locationFromPoi(poi, selectedCity?.citycode);
            const added = Boolean(location && homes.some(home => home.id === location.id));
            return <li key={poi.id || location?.id || `${poi.name}-${index}`}>
              <span className="recommendation-copy"><strong>{poi.name}</strong><small>{fullAddress(poi)} · {formatPoiDistance(poi.distance)}</small></span>
              <button type="button" disabled={!location || added || homes.length >= MAX_HOMES || comparing} onClick={() => addHomeFromPoi(poi)}>{added ? "已加入" : "加入候选"}</button>
            </li>;
          })}
        </ul>}
        <button
          type="button"
          className="recommendation-run-button"
          disabled={recommendationsLoading || comparing || recommendedHomesForComparison().length < 2}
          onClick={() => onRecommend(recommendedHomesForComparison())}
        >
          {comparing ? "正在按条件筛选…" : "按当前条件筛选附近小区"}
        </button>
      </section>}

      <PlaceSearchField
        title="候选小区"
        description={`添加 2–${MAX_HOMES} 个目标小区`}
        query={homeQuery}
        setQuery={setHomeQuery}
        search={homeSearch.search}
        loading={homeSearch.loading}
        error={homeSearch.error}
        searched={homeSearch.searched}
        results={homeSearch.results}
        selected={null}
        onSelect={addHomeFromPoi}
        disabled={!regionCode || !sdk || comparing || homes.length >= MAX_HOMES}
        buttonLabel="搜索并添加"
      />

      {homes.length > 0 && <ul className="selected-home-list" aria-label="已选候选小区">
        {homes.map((home, index) => <li key={home.id}>
          <span className={`mini-letter letter-${["a", "b", "c", "d", "e"][index]}`}>{String.fromCharCode(65 + index)}</span>
          <span className="selected-home-copy"><strong>{home.label}</strong><small>{home.entranceConfirmed ? "入口点已确认" : "POI 点位待确认"}</small></span>
          <span className="selected-home-actions">
            {!home.entranceConfirmed && <button type="button" aria-label={`确认 ${home.label} 的路线起点`} disabled={comparing} onClick={() => onHomesChange(homes.map(item => item.id === home.id ? { ...item, entranceSource: "user", entranceConfirmed: true } : item))}>确认点位</button>}
            <button type="button" aria-label={`移除 ${home.label}`} disabled={comparing} onClick={() => removeHome(home.id)}>移除</button>
          </span>
        </li>)}
      </ul>}
      <p className="location-note">有入口坐标时优先使用入口；否则地图点位可能是小区中心。只有确认该点可代表门口后，系统才会据此判定达标。</p>
      {error && <p className="field-message field-error" role="alert">{error}</p>}
      <button type="button" className="analyze-button" disabled={!canCompare || comparing} onClick={onCompare}>
        {comparing ? "正在计算路线…" : "开始对比"}
      </button>
      {!workplace && <p className="analyze-hint">需要 1 个工作地和至少 2 个候选小区</p>}
    </section>
  );
}

function PlaceSearchField({
  title,
  description,
  query,
  setQuery,
  search,
  loading,
  error,
  searched,
  results,
  selected,
  onSelect,
  onClear,
  onConfirm,
  disabled,
  buttonLabel,
}: {
  title: string;
  description: string;
  query: string;
  setQuery: (value: string) => void;
  search: (query: string) => void;
  loading: boolean;
  error: string | null;
  searched: boolean;
  results: AMapPoi[];
  selected: LocationRef | null;
  onSelect: (poi: AMapPoi) => void;
  onClear?: () => void;
  onConfirm?: () => void;
  disabled: boolean;
  buttonLabel: string;
}) {
  const id = title === "工作地" ? "workplace-search" : "home-search";
  return (
    <div className="place-search-field">
      <div className="place-search-label">
        <label htmlFor={id}>{title}</label>
        <span>{description}</span>
      </div>
      {selected ? (
        <div className="selected-place">
          <span className="selected-place-copy"><strong>{selected.label}</strong><small>{selected.entranceConfirmed ? "路线端点已确认" : "POI 点位待确认"}</small></span>
          {!selected.entranceConfirmed && <button type="button" onClick={onConfirm}>确认点位</button>}
          <button type="button" aria-label="更换工作地" onClick={() => { onClear?.(); setQuery(""); }}>更换</button>
        </div>
      ) : (
        <form className="place-search-row" onSubmit={event => { event.preventDefault(); search(query); }}>
          <input id={id} value={query} disabled={disabled} placeholder={title === "工作地" ? "输入单位或办公地点" : "输入小区名称"} onChange={event => setQuery(event.currentTarget.value)} />
          <button type="submit" disabled={disabled || !query.trim() || loading}>{loading ? "搜索中" : buttonLabel}</button>
        </form>
      )}
      {error && <p className="field-message" role="alert">{error}</p>}
      {results.length > 0 && <ul className="place-results" aria-label={`${title}搜索结果`}>
        {results.map((poi, index) => <li key={poi.id || `${poi.name}-${index}`}>
          <button type="button" onClick={() => onSelect(poi)}>
            <strong>{poi.name}</strong>
            <span>{fullAddress(poi)}</span>
          </button>
        </li>)}
      </ul>}
      {!loading && query.trim() && results.length === 0 && !error && !selected && <p className="search-hint">{searched ? "没有找到匹配地点，请换个关键词重试。" : "提交关键词后，从地点结果中选择。"}</p>}
    </div>
  );
}
