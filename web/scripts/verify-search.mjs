import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";

mkdirSync("artifacts", { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.setDefaultTimeout(30000);
const errors = [];
page.on("pageerror", error => errors.push(error.message));
await page.route("**/api/v1/map-config", route => route.fulfill({
  json: { enabled: true, key: "synthetic", servicePath: "/fixture" },
}));
await page.addInitScript(() => {
  window.calls = 0;
  window.nearbyCalls = 0;
  class Empty {}
  class Point {
    constructor(lng, lat) { this.lng = lng; this.lat = lat; }
  }
  const poi = (name, index) => ({
    name, id: name, location: new Point(index, 1), distance: index * 10,
    entr_location: index === 3 ? undefined : new Point(index, 1),
  });
  window.AMapLoader = { load: async () => ({
    Map: class {
      constructor(host) { host.textContent = "浏览器验收 · 合成地点与路线"; }
      on(_, done) { done(); }
      clearMap() {} addControl() {} destroy() {} add() {} setFitView() {}
    },
    Scale: Empty, ToolBar: Empty, Marker: Empty, Circle: Empty, Polyline: Empty, LngLat: Point,
    DistrictSearch: class {
      search(_, done) { done("complete", { districtList: [{ districtList: [{ name: "合成区域", adcode: "000001", citycode: "000" }] }] }); }
    },
    PlaceSearch: class {
      search(name, done) { done("complete", { pois: [poi(name, 10)] }); }
      searchNearBy(name, point, radius, done) {
        if (radius === 1000) window.nearbyCalls++;
        const pois = name === "小区" ? Array.from({ length: 8 }, (_, i) => poi("合成小区" + (i + 1), i + 1)) : [poi(name, 12)];
        done("complete", { pois });
      }
    },
    Transfer: class {
      search(start, end, done) {
        window.calls++;
        done("complete", { plans: [{ time: start.lng === 2 ? 2401 : 1800 - start.lng }] });
      }
    },
    Walking: class {
      search(start, end, done) { window.calls++; done("complete", { routes: [{ time: 600 }] }); }
    },
  }) };
});
const button = name => page.getByRole("button", { name, exact: typeof name === "string" });
const calls = () => page.evaluate(() => window.calls);
const ready = text => page.getByText(text, { exact: true }).first().waitFor();
try {
  await page.goto(process.env.BASE_URL ?? "http://127.0.0.1:5173");
  await page.locator(".welcome-story").waitFor();
  await page.screenshot({ path: "artifacts/welcome.png" });
  for (const label of ["省份", "城市", "区域"]) await page.getByLabel(label, { exact: true }).selectOption("000001");
  await page.getByLabel("工作地", { exact: true }).fill("合成公司");
  await button("搜索工作地").click();
  await page.locator(".place-results button").first().click();
  await button("公交").click();
  await page.locator(".quick-input summary").click();
  await page.getByLabel("一句话设置条件").fill("通勤40分钟，公园最好15分钟，买菜10分钟，地铁站15分钟，超市10分钟，安静");
  await ready(/未识别.*安静/);
  await button("应用识别到的条件").click();
  await page.setViewportSize({ width: 750, height: 800 });
  await page.locator(".quick-input summary").click();
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await page.screenshot({ path: "artifacts/compact-search.png" });
  await button("按当前条件筛选附近小区").click();
  await ready("已分析 5 个小区");
  assert.equal(await calls(), 25);
  assert.deepEqual(await page.locator(".home-comparison-name h3").allTextContents(), ["合成小区5", "合成小区4", "合成小区1"]);
  await button("不符合 1").click();
  assert.equal(await page.locator(".home-comparison-name h3").innerText(), "合成小区2");
  assert.match(await page.locator("#map-heading").innerText(), /合成小区2/);
  await button("待核实 1").click();
  await button("确认此点可代表小区入口").click();
  await button("符合条件 4").waitFor();
  assert.equal(await calls(), 25);
  await button(/继续筛选附近小区/).click();
  await ready("已分析 8 个小区");
  assert.equal(await calls(), 40);
  await page.getByRole("switch", { name: "将公园步行设为必须条件" }).click();
  await page.waitForResponse(response => response.url().endsWith("/evaluate"));
  assert.equal(await calls(), 40);
  await button("地铁站步行").click();
  await page.locator(".route-detail summary").click();
  await page.locator('.life-panel[aria-busy="false"]').waitFor();
  await button(/吃饭买菜/).click();
  assert.equal(await page.locator(".service-row").count(), 3);
  await page.getByText("社区口碑", { exact: true }).click();
  await ready(/暂无授权住户评价/);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await page.screenshot({ path: "artifacts/synthetic-results.png" });
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  }
  await page.locator(".manual-homes summary").click();
  await button("开始对比").click();
  await ready("已分析 8 个小区");
  assert.equal(await calls(), 40);
  await page.setViewportSize({ width: 390, height: 844 });
  await button("更换工作地").click();
  await page.getByLabel("工作地", { exact: true }).fill("合成单位");
  await button("搜索工作地").click();
  await page.locator(".place-results button").first().click();
  await button("恢复默认条件").click();
  for (const name of ["手选甲", "手选乙"]) {
    await page.getByLabel("候选小区", { exact: true }).fill(name);
    await button("搜索并添加").click();
    await page.locator(".place-results button").first().click();
  }
  await button("开始对比").click();
  await ready("已分析 2 个小区");
  assert.equal(await calls(), 42);
  const loaded = page.locator('.life-panel[aria-busy="false"]');
  const cards = page.locator(".home-comparison-card");
  await loaded.waitFor();
  await cards.nth(1).click();
  await loaded.waitFor();
  const beforeReturn = await page.evaluate(() => window.nearbyCalls);
  await cards.first().click();
  await loaded.waitFor();
  for (const width of [390, 756, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    const left = await page.locator(".home-choices").boundingBox();
    const right = await loaded.boundingBox();
    assert.ok(width === 390 ? right.y >= left.y + left.height - 1 : right.x >= left.x + left.width - 1);
    await page.locator(".home-overview").screenshot({ path: `artifacts/overview-${width}.png` });
  }
  assert.equal(await page.evaluate(() => window.nearbyCalls), beforeReturn);
  await page.setViewportSize({ width: 390, height: 844 });
  await button("＋ 超市").click();
  await button("补查新增配套路线").click();
  await button("符合条件 2").waitFor();
  assert.equal(await calls(), 44);
  await page.waitForFunction(() => {
    const top = document.querySelector(".result-groups")?.getBoundingClientRect().top;
    return top >= -1 && top < 150;
  });
  await page.screenshot({ path: "artifacts/synthetic-mobile.png" });
  await button("公交").click();
  await button("上班通勤").waitFor();
  await ready("已分析 2 个小区");
  assert.equal(await calls(), 46);
  assert.deepEqual(errors, []);
  console.log("Synthetic search flow passed");
} finally {
  await browser.close();
}
