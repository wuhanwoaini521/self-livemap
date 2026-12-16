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
    name, type: "科教文化服务;学校;大学", cityname: "合成城市", citycode: "000", id: name, location: new Point(index, 1), distance: index * 10,
    entr_location: index === 3 || name === "合成地铁站" ? undefined : new Point(index, 1),
  });
  window.AMapLoader = { load: async () => ({
    Map: class {
      constructor(host) { host.textContent = "浏览器验收 · 合成地点与路线"; }
      on(_, done) { done(); }
      clearMap() {} addControl() {} destroy() {} add() {} setFitView() {}
    },
    Scale: Empty, ToolBar: Empty, Marker: Empty, Circle: Empty, Polyline: Empty, LngLat: Point,
    PlaceSearch: class {
      search(name, done) { done("complete", { pois: [poi(name, name === "合成园区" ? 11 : 10)] }); }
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
      search(start, end, done) {
        window.calls++;
        const distance = end.lng === 11 ? 299 + start.lng : 800;
        done("complete", { routes: [{ time: 600, distance }] });
      }
    },
  }) };
});
const button = name => page.getByRole("button", { name, exact: typeof name === "string" });
const calls = () => page.evaluate(() => window.calls);
const ready = text => page.getByText(text, { exact: true }).first().waitFor();
try {
  await page.goto(process.env.BASE_URL ?? "http://127.0.0.1:5173");
  await page.locator('.location-picker[data-search-status="ready"]').waitFor();
  await page.screenshot({ path: "artifacts/welcome.png" });
  assert.equal(await page.locator(".location-picker :disabled, .location-picker select, .recommendation-run-button, a[href='#map-title']").count(), 0);
  await page.getByPlaceholder("输入公司、园区或地铁站").waitFor();
  for (const width of [320, 390, 756]) {
    await page.setViewportSize({ width, height: 820 });
    assert.ok((await page.locator(".welcome-story").boundingBox()).height <= 75);
    assert.ok(await page.locator(".criteria-line span").evaluate(el => el.scrollWidth <= el.clientWidth));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.screenshot({ path: `artifacts/first-${width}.png` });
  }
  assert.equal(await page.locator(".example-result li").count(), 3);
  await ready(/生活配套未设置/);
  await button("手动选小区").click();
  await page.getByLabel("候选小区", { exact: true }).fill("备选小区");
  await button("搜索并添加").click();
  await page.locator(".manual-homes .place-results button").first().click();
  await page.getByLabel("工作地", { exact: true }).fill("合成大学");
  await page.locator(".place-results button").first().waitFor();
  assert.match(await page.locator(".place-results button").first().innerText(), /合成城市.*大学/);
  await page.locator(".place-results button").first().click();
  await ready(/已选 1 个小区/);
  assert.equal(await page.locator(".example-result").count(), 0);
  await button("更换工作地").click();
  await button("清空").click();
  await button("搜索工作地").click();
  await ready("请先输入地点名称。");
  await button("定位当前位置").click();
  await ready(/无法定位/);
  await page.context().grantPermissions(["geolocation"]);
  await page.context().setGeolocation({longitude: 110, latitude: 30, accuracy: 40});
  await button("定位当前位置").click();
  await ready("当前位置");
  await ready("合成城市");
  await button("更换工作地").click();
  await button("大连海事大学").click();
  await page.locator(".place-results button").first().click();
  await ready("合成城市");
  await button("更换工作地").click();
  await ready("最近搜索");
  await button("清空").click();
  await page.getByLabel("工作地", { exact: true }).fill("合成公司");
  await button("搜索工作地").click();
  await page.locator(".place-results button").first().click();
  await button("修改").click();
  assert.equal(await button("恢复默认条件").count(), 0);
  await button("公交").click();
  await button(/一句话设置条件/).click();
  await page.getByLabel("一句话设置条件").fill("通勤40分钟，公园最好15分钟，买菜10分钟，地铁站15分钟，超市10分钟，安静");
  await ready(/未识别.*安静/);
  assert.equal(await page.locator(".parsed-tags span").count(), 5);
  assert.equal(await calls(), 0);
  assert.equal(await page.locator(".recommendation-run-button").count(), 1);
  await page.screenshot({ path: "artifacts/review.png" });
  await button("确认应用条件").click();
  await page.setViewportSize({ width: 750, height: 800 });
  await button("修改").click();
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await page.screenshot({ path: "artifacts/compact-search.png" });
  await button("查看附近小区").click();
  await ready("已分析 5 个小区");
  assert.equal(await calls(), 25);
  await page.waitForFunction(() => document.querySelectorAll(".result-card").length === 3 && !document.querySelector(".result-list").innerText.includes("查询中"));
  assert.equal(await page.locator(".score-details[open]").count(), 0);
  await page.locator(".score-details summary").first().click();
  assert.match(await page.locator(".score-details[open]").innerText(), /通勤分.*30/);
  await page.locator(".score-details summary").first().click();
  await page.getByLabel("小区排序").selectOption("配套最全");
  await page.getByLabel("小区排序").selectOption("通勤最短");
  for (let i = 0; i < 3; i++) await button("加入对比").first().click();
  await button("并排对比").click();
  assert.equal(await page.locator("dialog[open] tbody tr").count(), 6);
  assert.equal(await page.locator("dialog[open] tr:has(.best)").count(), 6);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({path:"artifacts/compare-three.png"});
  await button("关闭").click();
  await page.evaluate(() => window.scrollTo({top:document.body.scrollHeight,behavior:"instant"}));
  assert.ok((await page.locator(".result-context").boundingBox()).y < 2);
  await page.screenshot({path:"artifacts/list-mobile.png"});
  await page.setViewportSize({ width: 750, height: 800 });
  await button("地图").click();
  assert.deepEqual(await page.locator(".home-comparison-name h3").allTextContents(), ["合成小区5", "合成小区4", "合成小区1"]);
  await button("不符合 1").click();
  assert.equal(await page.locator(".home-comparison-name h3").innerText(), "合成小区2");
  assert.match(await page.locator("#map-heading").innerText(), /合成小区2/);
  await button("待核实 1").click();
  await button("确认此点可代表小区入口").click();
  await button("符合条件 4").waitFor();
  await button("列表").click();
  assert.equal(await button("已满 3 个").count(), 1);
  for (let i = 0; i < 3; i++) await button(/移出对比/).first().click();
  await button("地图").click();
  assert.equal(await calls(), 25);
  await button(/继续筛选附近小区/).click();
  await ready("已分析 8 个小区");
  assert.equal(await calls(), 40);
  await page.getByRole("switch", { name: "将公园设为必须条件" }).click();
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
  await button("修改").click();
  await button("恢复默认条件").click();
  await page.locator(".manual-homes summary").click();
  for (const name of ["手选甲", "手选乙"]) {
    await page.getByLabel("候选小区", { exact: true }).fill(name);
    await button("搜索并添加").click();
    await page.locator(".place-results button").first().click();
  }
  await button("开始对比").click();
  await ready("已分析 2 个小区");
  assert.equal(await calls(), 42);
  await button("地图").click();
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

  await button("符合条件 2").waitFor();
  assert.equal(await calls(), 44);
  await page.waitForFunction(() => {
    const top = document.querySelector(".result-tools")?.getBoundingClientRect().top;
    return top >= -1 && top < 150;
  });
  await page.screenshot({ path: "artifacts/synthetic-mobile.png" });
  await page.getByLabel("超市上限").fill("799");
  await page.getByLabel("超市上限").press("Enter");
  await button("不符合 2").waitFor();
  assert.equal(await calls(), 44);
  await ready("没有符合全部条件的小区");
  await page.screenshot({path:"artifacts/empty.png"});
  await button(/取消配套要求.*多 2 个/).click();
  await button("符合条件 2").waitFor();
  await button("删除条件 超市步行").click();
  await button("地图").click();
  await button("符合条件 2").waitFor();
  await button("公交").click();
  await button("上班通勤").waitFor();
  await ready("已分析 2 个小区");
  assert.equal(await calls(), 46);
  await button("15 分钟").click();
  await button(/放宽到 45 分钟.*多 2 个/).click();
  await button("符合条件 2").waitFor();
  assert.equal(await calls(), 46);
  assert.equal(await page.locator(".result-card").count(), 2);
  await button("更换工作地").click();
  await page.setViewportSize({width: 808, height: 856});
  await page.getByLabel("工作地", { exact: true }).fill("合成地铁站");
  await button("搜索工作地").click();
  await page.locator(".place-results button").first().click();
  await button("查看附近小区").click();
  await button("确认通勤终点").waitFor();
  assert.equal(await button("待核实 5").getAttribute("aria-pressed"), "true");
  assert.equal(await page.locator(".result-card").count(), 5);
  assert.equal(await page.getByText("没有符合全部条件的小区").count(), 0);
  await page.screenshot({path: "artifacts/review-endpoint.png"});
  const beforeConfirm = await calls();
  await button("确认通勤终点").click();
  await button("符合条件 4").waitFor();
  await button("待核实 1").click();
  await ready("小区入口待确认");
  assert.equal(await calls(), beforeConfirm);
  await button("更换工作地").click();
  await page.getByLabel("工作地", { exact: true }).fill("合成园区");
  await button("搜索工作地").click();
  await page.locator(".place-results button").first().click();
  await button(/一句话设置条件/).click();
  await page.getByLabel("一句话设置条件").fill("步行不超过300m， 超市10分钟");
  assert.deepEqual(await page.locator(".parsed-tags span").allTextContents(), ["步行通勤 ≤ 300m", "超市 ≤ 10 分钟"]);
  await button("确认应用条件").click();
  await button("查看附近小区").click();
  await button("符合条件 1").waitFor();
  await button("不符合 3").waitFor();
  assert.equal(await page.locator(".result-card h3").innerText(), "合成小区1");
  assert.equal(await button(/放宽到 45 分钟/).count(), 0);
  const beforeDistanceChange = await calls();
  await button("修改").click();
  await page.getByLabel("通勤上限").fill("301");
  await page.getByLabel("通勤上限").press("Enter");
  await button("符合条件 2").waitFor();
  await button("30 分钟").click();
  await button("符合条件 4").waitFor();
  assert.equal(await calls(), beforeDistanceChange);
  assert.deepEqual(errors, []);
  console.log("Synthetic search flow passed");
} finally {
  await browser.close();
}
