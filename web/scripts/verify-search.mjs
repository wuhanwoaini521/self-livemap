import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";

mkdirSync("artifacts", { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 850 } });
page.setDefaultTimeout(30000);
const errors = [];
const aiRequests = [];
page.on("pageerror", error => errors.push(error.message));
await page.route("**/api/v1/ai/status", route => route.fulfill({ json: { enabled: true } }));
await page.route("**/api/v1/ai/interpret", route => {
  aiRequests.push(route.request().postDataJSON());
  return route.fulfill({ json: {
    mode: null, focus: "amenities", unsupported: false,
    changes: [{ category: "commute", unit: "minute", value: 40, required: true }],
  } });
});
await page.route("**/api/v1/map-config", route => route.fulfill({
  json: { enabled: true, key: "synthetic", servicePath: "/fixture" },
}));
await page.addInitScript(() => {
  window.routeCalls = 0;
  window.amenityCalls = 0;
  class Point { constructor(lng, lat) { this.lng = lng; this.lat = lat; } }
  class Empty {}
  const poi = (name, index) => ({
    name, type: "商务住宅;住宅小区", cityname: "合成城市", citycode: "000", id: name,
    location: new Point(index, 1), distance: index * 10,
    entr_location: index === 3 ? undefined : new Point(index, 1),
  });
  window.AMapLoader = { load: async () => ({
    Map: class {
      constructor(host) { host.textContent = "合成地图"; }
      on(_, done) { done(); }
      clearMap() {} addControl() {} destroy() {} add() {} setFitView() {}
    },
    Scale: Empty, ToolBar: Empty, Marker: Empty, Circle: Empty, Polyline: Empty, LngLat: Point,
    PlaceSearch: class {
      search(name, done) { done("complete", { pois: [poi(name, 10)] }); }
      searchNearBy(name, point, radius, done) {
        if (radius === 1000) window.amenityCalls++;
        const pois = name === "小区"
          ? Array.from({ length: 8 }, (_, i) => poi("合成小区" + (i + 1), i + 1))
          : [poi(name, 12)];
        done("complete", { pois });
      }
    },
    Transfer: class {
      search(start, end, done) {
        window.routeCalls++;
        done("complete", { plans: [{ time: 300 + start.lng * 60 }] });
      }
    },
    Walking: class {
      search(start, end, done) {
        window.routeCalls++;
        done("complete", { routes: [{ time: 300 + start.lng * 60, distance: 400 + start.lng * 100 }] });
      }
    },
  }) };
});

const btn = name => page.getByRole("button", { name, exact: typeof name === "string" });
const ready = text => page.getByText(text, { exact: true }).first().waitFor();
try {
  await page.goto(process.env.BASE_URL ?? "http://127.0.0.1:5173");
  await page.locator('.location-picker[data-search-status="ready"]').waitFor();
  assert.equal(await page.locator(".example-result,.welcome-story").count(), 0);
  await page.getByPlaceholder("输入公司、园区或地铁站").waitFor();
  await page.locator(".map-workspace .map-stage").waitFor();
  for (const width of [320, 390, 756, 1280]) {
    await page.setViewportSize({ width, height: 820 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.screenshot({ path: `artifacts/first-${width}.png` });
  }

  await btn("单人通勤").click();
  await ready("已分析 5 个小区");
  await page.locator(".result-card").first().waitFor();
  await page.waitForFunction(() => window.amenityCalls === 12 &&
    !document.querySelector(".result-list").innerText.includes("查询中"));
  assert.equal(await page.locator(".result-card").count(), 4);
  assert.equal(await page.evaluate(() => window.routeCalls), 5);
  assert.equal(await page.locator(".map-workspace").count(), 1);

  const score = page.locator(".score-details summary b").first();
  const before = await score.innerText();
  const weight = page.getByLabel("通勤评分权重");
  for (let i = 0; i < 3; i++) await weight.press("ArrowLeft");
  assert.equal(await weight.inputValue(), "55");
  assert.match(await page.locator(".workbench-weight").innerText(), /55%/);
  await page.getByLabel("小区排序").selectOption("配套最全");
  const selectedCard = page.locator(".result-card").first();
  const name = await selectedCard.locator("h3").innerText();
  await selectedCard.getByRole("button", { name: "地图与路线" }).click();
  assert.equal(await page.locator(".result-card").count(), 4);
  assert.match(await page.locator("#map-heading").innerText(), new RegExp(name));
  assert.equal(await page.locator(".result-card[data-map-selected=true]").count(), 1);
  await page.screenshot({ path: "artifacts/workbench.png" });

  await btn("AI 智能选房 ✦").click();
  await page.getByLabel("一句话设置条件").fill("如果愿意多走十分钟，优先看生活配套");
  await btn("AI 理解需求").click();
  await ready("优先看配套最全");
  assert.equal(aiRequests.length, 1);
  assert.equal(JSON.stringify(aiRequests).includes("合成小区"), false);
  await btn("确认应用条件").click();
  await ready("已分析 5 个小区");
  assert.equal(await page.evaluate(() => window.routeCalls), 5);

  await page.getByRole("button", { name: "双人通勤 ⇄" }).click();
  await page.getByLabel("第二工作地", { exact: true }).fill("合成创意园");
  await btn("搜索第二工作地").click();
  await page.locator(".pair .place-results button").first().click();
  await btn(/规划第二人路线/).click();
  await page.getByText(/双方符合/).first().waitFor();
  await page.getByText(/均衡度/).first().waitFor();
  await page.locator(".pair-route-key").waitFor();

  await page.getByLabel("通勤方式").getByRole("button", { name: "公交", exact: true }).click();
  await ready("已分析 5 个小区");
  assert.equal(await page.evaluate(() => window.routeCalls), 14);
  assert.deepEqual(errors, []);
  console.log("Spatial workbench browser flow passed");
} finally {
  await browser.close();
}
