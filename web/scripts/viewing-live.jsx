import { createRoot } from "react-dom/client";
import { CompareBar, categories } from "../src/Results";
import { loadAMap } from "../src/amap";
import { fetchAMapJsApiConfig } from "../src/api";
import "../src/styles.css";
import "../src/workspace.css";

async function mount() {
  const sdk = await loadAMap(await fetchAMapJsApiConfig());
  const search = new sdk.PlaceSearch({ city: "上海市", citylimit: true, pageSize: 3 });
  async function landmark(name) {
    return new Promise((resolve, reject) => search.search(name, (status, data) => {
      const poi = data?.poiList?.pois?.[0] ?? data?.pois?.[0];
      if (status !== "complete" || !poi?.id || !poi.location) return reject(new Error("place"));
      resolve({ id: poi.id, label: poi.name, lng: poi.location.getLng(), lat: poi.location.getLat(),
        entranceSource: "amap", entranceConfirmed: false, cityCode: poi.citycode });
    }));
  }
  const origin = await landmark("上海人民广场");
  const homes = [await landmark("上海博物馆人民广场馆"), await landmark("上海大剧院")];
  if (new Set([origin, ...homes].map(p => p.id)).size !== 3) throw new Error("places");
  // Only supply the comparison selection. Leave unrelated scores unknown.
  const scores = new Map(homes.map(p => [p.id, {
    home: { homeId: p.id, label: p.label }, seconds: null, total: null,
    amenities: categories.map(() => ({ meters: null, text: "待核实" })),
  }]));
  const MapClass = sdk.Map;
  sdk.Map = class extends MapClass {
    constructor(...args) { super(...args); window.viewingMap = this; }
  };
  createRoot(document.getElementById("root")).render(
    <CompareBar quotes={{}} picks={homes.map(p => p.id)} scores={scores}
      toggle={() => {}} origin={origin} homes={homes} />
  );
}
mount().catch(() => { document.body.dataset.failed = "true"; });
