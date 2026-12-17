import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";

mkdirSync("artifacts/fixtures", { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 850 } });
page.setDefaultTimeout(30000);
const errors = [];
const aiRequests = [];
const readings = [];
await page.route("**/api/v1/ai/explain", route => {
  readings.push(route.request().postDataJSON());
  return route.fulfill({json:{priority:"commute",advice:"请实地检查高峰过街等待时间。"}});
});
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
  window.polylineOptions = [];
  window.markerOptions = [];
  class Point { constructor(lng, lat) { this.lng = lng; this.lat = lat; } }
  class Empty {}
  class Marker { constructor(options) { this.options = options; window.markerOptions.push(options); } }
  class Polyline { constructor(options) { window.polylineOptions.push(options); } }
  const poi = (name, index) => ({
    name, type: "商务住宅;住宅小区", cityname: "合成城市", citycode: "000", id: name,
    location: new Point(index, 1), distance: index * 10,
    entr_location: index === 3 ? undefined : new Point(index, 1),
  });
  window.AMapLoader = { load: async () => ({
    Map: class {
      constructor(host) { this.host = host; }
      on(_, done) { done(); }
      clearMap() { this.host.replaceChildren(); }
      addControl() {} destroy() {}
      add(overlays) {
        for (const marker of overlays.filter(item => item instanceof Marker)) {
          const content = marker.options.content;
          Object.assign(content.style, { position:"absolute", left:"35%", top:"33%" });
          this.host.append(content);
        }
      }
      setFitView(overlays, immediate, avoid) { window.lastFit = avoid;
        window.circles = overlays.filter(item => item.circle).map(item => item.circle);
        window.fittedLabels = overlays.filter(item => item instanceof Marker).map(item => item.options.title); }
    },
    Scale: Empty, ToolBar: Empty, Marker, Circle: class { constructor(options) { this.circle = options; } }, Polyline, LngLat: Point,
    PlaceSearch: class {
      search(name, done) { done("complete", { pois: [poi(name, name === "新工作地" ? 11 : name === "合成创意园" ? 10.005 : 10)] }); }
      searchNearBy(name, point, radius, done) {
        if (radius === 1000) window.amenityCalls++;
        if (point.lng === 1 && name === "菜市场") return done("no_data", {});
        if (window.failOnce && name === "公园") {
          window.failOnce = false;
          return done("error", {});
        }
        if (radius === 1000 && point.lng === 4 && ["菜市场", "超市"].includes(name)) {
          return done("complete", { pois: name === "超市" ? [] : [poi("农鲜生超市", 69)] });
        }
        const pois = name === "小区"
          ? Array.from({ length: 8 }, (_, i) => poi("合成小区" + (i + 1), i + 1 + (point.lng === 11 ? 0.25 : 0)))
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
    Riding: class {
      search(start, end, done) {
        window.routeCalls++;
        done("complete", { routes: [{ time: start.lng === 8 ? 901 : 240, distance: 800, rides: [{ path: [start, end] }] }] });
      }
    },
    Walking: class {
      search(start, end, done) {
        window.routeCalls++;
        done("complete", { routes: [{ time: 300 + start.lng * 60, distance: 400 + start.lng * 100,
          steps: [{ path: [start, end] }] }] });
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
  for (const width of [320, 360, 390, 430, 756, 1280]) {
    await page.setViewportSize({ width, height: 820 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.equal(await page.locator(".location-picker").getAttribute("data-has-workplace"), "false");
    assert.equal(await page.getByPlaceholder("输入公司、园区或地铁站").isVisible(), true);
    assert.equal(await page.locator(".workbench-toolbar .ai-entry").isVisible(), true);
    assert.deepEqual(await page.locator(".workbench-toolbar button:visible").evaluateAll(nodes =>
      nodes.map(node => node.classList.contains("ai-entry"))), [true], "top bar should only show the AI entry");
    assert.equal(await page.locator(".workbench-control-row").count(), 0);
    assert.equal(await page.getByRole("button", { name: /权重/ }).count(), 0);
    assert.equal(await page.getByLabel("通勤方式").count(), 0);
    assert.equal(await page.getByLabel("通勤上限").count(), 0);
    assert.equal(await page.getByRole("button", { name: /修改筛选/ }).count(), 0);
    if (width < 900) {
      await page.waitForTimeout(300);
      const sheet = await page.locator(".decision-sheet").boundingBox();
      assert.ok(await page.locator(".decision-sheet").evaluate(node => {
        const scroll = node.querySelector(".decision-scroll");
        return scroll.scrollHeight <= scroll.clientHeight + 1;
      }), "start sheet should fit its content");
      assert.ok(sheet.height < 500, "start sheet should stay compact");
      await page.locator(".map-invitation").waitFor();
      const badge = await page.locator(".network-ready").boundingBox();
      assert.ok(badge && badge.y + badge.height < sheet.y);
      assert.equal(await page.locator(".model-ready").count(), 1);
      assert.ok(await page.locator(".quick-start-row .scenario-row").evaluate(node =>
        node.scrollWidth <= node.clientWidth &&
        [...node.querySelectorAll("button")].every(button => {
          const box = button.getBoundingClientRect();
          return box.width > 0 && box.left >= 0 && box.right <= innerWidth;
        })));
      if (width === 390) {
        await page.locator(".request-example").click();
        assert.equal(await page.getByLabel("一句话设置条件").inputValue(), "我在大连海事大学上班，步行不超过20分钟，周边要方便买菜");
        await btn("AI 理解需求").waitFor();
        assert.equal(aiRequests.length, 0);
        await btn("取消").click();
      }
    }
    await page.screenshot({ path: `artifacts/fixtures/first-${width}.png` });
  }

  await page.getByPlaceholder("输入公司、园区或地铁站").fill("上海张江高科");
  await btn("搜索工作地").click();
  await page.locator(".place-results button").first().click();
  await btn("单人通勤").click();
  await ready("已分析 5 个小区");
  await page.locator(".result-card").first().waitFor();
  await page.waitForFunction(() => window.amenityCalls === 8);
  await btn(/查本组配套与评分/).click();
  await page.waitForFunction(() => window.amenityCalls === 16 &&
    !document.querySelector(".result-list").innerText.includes("查询中"));
  assert.equal(await page.locator(".result-card").count(), 4);
  assert.equal(await page.evaluate(() => window.routeCalls), 5);
  assert.equal(await page.locator(".map-workspace").count(), 1);
  const continueButtonBox = await page.locator(".candidate-status-bar .recommendation-run-button").boundingBox();
  const manualStatusBox = await page.locator(".candidate-status-bar .manual-homes summary").boundingBox();
  assert.ok(continueButtonBox && manualStatusBox && Math.abs(continueButtonBox.y - manualStatusBox.y) <= 2,
    `recommendation action and manual home status should share one compact row: ${JSON.stringify({ continueButtonBox, manualStatusBox })}`);

  for (const width of [320, 360, 390, 430, 756]) {
    await page.setViewportSize({ width, height: 820 });
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.equal(await page.locator(".location-picker").getAttribute("data-has-workplace"), "true");
    const row = page.locator(".workbench-control-row");
    assert.equal(await row.isVisible(), true);
    assert.equal(await page.getByRole("button", { name: /权重/ }).isVisible(), true);
    assert.equal(await page.getByLabel("通勤方式").first().isVisible(), true);
    assert.equal(await page.getByLabel("通勤上限").isVisible(), true);
    assert.equal(await page.getByRole("button", { name: /修改筛选/ }).isVisible(), true);
    assert.ok(await row.evaluate(node => node.scrollWidth <= node.clientWidth &&
      [...node.querySelectorAll(".mobile-control,.filter-entry")].every(el => el.getBoundingClientRect().width > 0)));
    assert.ok(await page.locator(".weight-summary").evaluate(node =>
      node.textContent.includes("通勤 70% | 配套 30%") && node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight));
    await row.getByRole("button", {name:/权重/}).click();
    const box = await row.locator(".workbench-weight").boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= width);
    await page.screenshot({ path: `artifacts/fixtures/weight-${width}.png` });
    await row.getByRole("button", {name:/权重/}).click();
  }
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.waitForTimeout(300);

  const score = page.locator(".score-details summary b").first();
  const before = await score.innerText();
  const weight = page.getByLabel("通勤评分权重");
  for (let i = 0; i < 3; i++) await weight.press("ArrowLeft");
  assert.equal(await weight.inputValue(), "55");
  assert.match(await page.locator(".workbench-weight").innerText(), /55%/);
  await page.getByLabel("小区排序").selectOption("配套最全");
  await page.locator(".agent-trace li[data-phase=done]").nth(3).waitFor();
  await page.locator(".agent-chips").getByText("重生活配套").click();
  assert.equal(await weight.inputValue(), "30");
  await page.locator(".agent-baseline .agent-deltas").filter({hasText:"排名 ↑"}).waitFor();
  await btn("撤回推演").click();
  assert.equal(await weight.inputValue(), "55");
  assert.equal(await page.getByLabel("小区排序").inputValue(), "配套最全");
  await page.waitForFunction(() => window.polylineOptions.some(line => line.strokeDasharray?.[0] === 2));
  const selectedCard = page.locator(".result-card").first();
  const name = await selectedCard.locator("h3").innerText();
  const hoveredCard = page.locator(".result-card").nth(1);
  const hoveredName = await hoveredCard.locator("h3").innerText();
  const previousLines = await page.evaluate(() => window.polylineOptions.length);
  await hoveredCard.hover();
  await page.waitForFunction(name => document.querySelector(".result-card[data-map-selected=true] h3")?.textContent === name, hoveredName);
  await page.waitForFunction(previous => window.polylineOptions.length >= previous + 4, previousLines);
  const lineStyles = await page.evaluate(previous => window.polylineOptions.slice(previous).map(line => line.strokeOpacity), previousLines);
  assert.ok(lineStyles.some(opacity => opacity >= 0.9) && lineStyles.some(opacity => opacity <= 0.2));
  assert.match(await page.locator("#map-heading").innerText(), new RegExp(hoveredName));
  await selectedCard.getByRole("button", { name: "地图与路线" }).click();
  assert.equal(await page.locator(".result-card").count(), 4);
  assert.match(await page.locator("#map-heading").innerText(), new RegExp(name));
  assert.equal(await page.locator(".result-card[data-map-selected=true]").count(), 1);
  await page.locator(".decision-scroll").evaluate(node => node.scrollTop = 0);
  await page.screenshot({ path: "artifacts/fixtures/workbench-mock.png" });

  for (const width of [900, 320, 390]) {
    await page.setViewportSize({ width, height: 820 });
    await page.waitForTimeout(350);
    if (width < 900) {
      assert.equal(await page.locator(".map-invitation,.network-ready,.request-example").count(), 0);
      assert.equal(await page.locator(".view-switch").isVisible(), false);
      const pins = page.locator(".time-pin");
      assert.equal(await pins.filter({hasText:"★"}).count(), 1);
      assert.ok(await page.locator(".time-pin,.amap-location-pin-destination").evaluateAll(nodes => {
        const boxes = nodes.map(node => node.getBoundingClientRect());
        return boxes.length === 5 && boxes.every((a,i) => boxes.slice(i+1).every(b =>
          a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom));
      }));
      const [top, bottom, left, right] = await page.evaluate(() => window.lastFit);
      const sheet = await page.locator(".decision-sheet").boundingBox();
      assert.ok(bottom >= sheet.height && left === right && top + bottom < 820);
      const [route, nearby, compare] = await page.locator(".result-card").first().locator("footer button")
        .evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().toJSON()));
      assert.ok(route.y === compare.y && nearby.x - route.right >= 7 && compare.x - nearby.right >= 7 && compare.right < width);
    }
    await page.screenshot({ path: `artifacts/fixtures/results-${width}.png` });
  }
  const crossCategory = page.locator(".result-card").filter({hasText:"合成小区4"});
  assert.match(await crossCategory.locator('[data-kind="超市"]').innerText(), /690/);
  await crossCategory.getByRole("button", { name:"周边配套" }).click();
  await page.locator(".life-groups button").filter({hasText:"农鲜生超市"}).waitFor();
  assert.match(await page.locator(".life-groups").innerText(), /直线 690 米/);
  await page.waitForTimeout(350);
  assert.ok(await page.locator(".life-groups button").first().evaluate(node => node.offsetHeight < 95));
  await page.screenshot({path:"artifacts/fixtures/nearby-mobile.png"});
  await btn("返回候选列表").click();
  const handle = page.locator(".sheet-handle");
  await handle.click();
  await page.waitForTimeout(320);
  await handle.click();
  await page.waitForTimeout(320);
  for (const [dy, snap] of [[-150, "full"], [170, "half"], [180, "collapsed"], [-180, "half"]]) {
    const rect = await handle.boundingBox();
    await page.mouse.move(180, rect.y + 20);
    await page.mouse.down();
    await page.mouse.move(180, rect.y + 20 + dy, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(320);
    assert.equal(await page.locator(".decision-sheet").getAttribute("data-snap"), snap);
  }
  await handle.click();
  await page.waitForTimeout(320);
  await btn("加入对比").first().click();
  await btn("加入对比").first().click();
  await btn("并排对比").click();
  assert.equal(await page.locator(".compare-dialog[open] thead th").count(), 3);
  await page.locator(".compare-dialog").getByText("关闭", { exact: true }).click();
  await page.locator(".compare-bar div button").first().click();
  await page.locator(".compare-bar div button").first().click();
  await page.setViewportSize({ width: 1280, height: 820 });
  await btn(/一句话设置条件/).first().click();
  await page.getByLabel("一句话设置条件").fill("如果愿意多走十分钟，优先看生活配套");
  await btn("AI 理解需求").click();
  await ready("优先看配套最全");
  assert.equal(aiRequests.length, 1);
  assert.equal(JSON.stringify(aiRequests).includes("合成小区"), false);
  await btn("确认应用条件").click();
  await ready("已分析 5 个小区");
  assert.equal(await page.evaluate(() => window.routeCalls), 5);

  await page.getByText("双人通勤", { exact: true }).click();
  await page.getByLabel("第二工作地", { exact: true }).fill("合成创意园");
  await btn("搜索第二工作地").click();
  await page.locator(".pair .place-results button").first().click();
  await btn(/找两地中点附近小区/).click();
  await btn(/加入 3 个并筛选第一人/).waitFor();
  assert.equal(await page.evaluate(() => window.routeCalls), 5);
  await btn(/规划第二人路线/).click();
  await page.getByText(/双方符合/).first().waitFor();
  await page.getByText(/均衡度/).first().waitFor();
  await page.locator(".pair-route-key").waitFor();
  await page.getByText(/两人合计最短/).waitFor();
  await page.getByText(/用时差最小/).waitFor();
  await page.waitForFunction(() => window.circles.length === 2 &&
    window.circles[0].fillColor !== window.circles[1].fillColor);
  await page.locator(".agent-chips").getByText("双人折中", {exact:true}).click();
  await page.locator(".agent-conclusion strong").filter({hasText:"双人折中"}).waitFor();
  await btn("撤回推演").click();

  await page.getByLabel("通勤方式").getByRole("button", { name: "公交", exact: true }).click();
  await ready("已分析 5 个小区");
  assert.equal(await page.evaluate(() => window.routeCalls), 14);
  await page.getByLabel("通勤方式").getByRole("button", { name: "骑行", exact: true }).click();
  await page.locator(".commute-data").filter({ hasText: "骑行通勤 4分钟" }).first().waitFor();
  assert.equal(await page.evaluate(() => window.amenityCalls), 16);
  await page.setViewportSize({ width: 320, height: 720 });
  const summary = page.locator(".agent-trace > button").first();
  await summary.click();
  assert.equal(await page.locator(".agent-trace li").count(), 4);
  await summary.click();
  await page.locator(".agent-chips").getByText("改用步行").click();
  await page.locator(".agent-baseline .agent-deltas").filter({hasText:"通勤"}).waitFor();
  assert.equal(await page.evaluate(() => window.routeCalls), 19, "returning to walking reuses the original five routes");
  const calls = await page.evaluate(() => window.routeCalls);
  await btn("撤回推演").click();
  await page.locator(".commute-data").filter({hasText:"骑行通勤"}).first().waitFor();
  assert.equal(await page.evaluate(() => window.routeCalls), calls);
  assert.equal(await page.evaluate(() => window.amenityCalls), 16);
  await page.evaluate(() => window.failOnce = true);
  await btn("更换工作地").click();
  await page.getByRole("group", {name:"最近搜索"}).waitFor();
  await btn("清空最近搜索").click();
  assert.equal(await page.evaluate(() => localStorage.getItem("livemap.recentQueries")), null);
  await page.getByRole("group", {name:"示例地点"}).waitFor();
  await page.getByPlaceholder("输入公司、园区或地铁站").fill("新工作地");
  await page.locator(".place-results button").first().click();
  await page.waitForFunction(() => window.fittedLabels.includes("新工作地") &&
    !window.fittedLabels.includes("上海张江高科") && window.fittedLabels.length > 1);
  await btn(/补查暂缺配套/).click();
  await page.waitForFunction(() => window.amenityCalls === 25 && !document.querySelector(".poi-retry"));
  await page.locator(".result-card .score-details summary").first().click();
  const expanded = page.locator(".result-card:has(details[open])").first();
  await expanded.locator("h3").evaluate(node => { node.textContent = "较长的小区名称用于核对展开后的操作区域"; });
  assert.ok(await expanded.evaluate(node => node.scrollWidth <= node.clientWidth &&
    node.querySelector("footer").getBoundingClientRect().top >= node.querySelector("details").getBoundingClientRect().bottom));
  await page.setViewportSize({width:1440,height:900});
  await page.locator(".report-trigger").click();
  await btn("AI 解读选房取舍").click();
  await ready("请实地检查高峰过街等待时间。");
  await page.locator(".report-trigger").click();
  await page.locator(".report-trigger").click();
  await btn("AI 解读选房取舍").click();
  await ready("请实地检查高峰过街等待时间。");
  assert.equal(readings.length,1);
  assert.doesNotMatch(JSON.stringify(readings),/合成|lng|lat|homeId/);
  await page.locator(".report-trigger").click();
  await page.getByText("租金预算",{exact:true}).click();
  await page.getByLabel("月租上限（元）").fill("3500");
  await page.locator(".tool-panel label input[inputmode=numeric]").nth(1).fill("3300");
  await page.getByText(/符合路线条件且预算内 1 个/).waitFor();
  await page.getByText("批量粘贴报价").click();
  await page.getByLabel("小区报价").fill("合成小区2，3450");
  await btn("按小区名更新报价").click();
  await page.getByText(/符合路线条件且预算内 2 个/).waitFor();
  await page.getByText(/租金预算 ·/).click();
  await page.getByText("收藏与历史方案",{exact:true}).click();
  await btn("收藏当前方案").click();
  assert.doesNotMatch(await page.evaluate(()=>localStorage.getItem("livemap.favorites.v1")),/合成|工作地|lng|lat/);
  await page.getByText("双人通勤",{exact:true}).click();
  await page.getByLabel("第二工作地",{exact:true}).fill("合成创意园");
  await btn("搜索第二工作地").click();
  await page.locator(".pair .place-results button").first().click();
  await btn(/找两地中点附近小区/).click();
  await btn(/加入 3 个并筛选第一人/).click();
  await ready("已分析 8 个小区");
  await btn(/规划第二人路线/).click();
  await page.getByText(/两人合计最短/).waitFor();
  await page.screenshot({path:"artifacts/fixtures/pair-extended.png"});
  await btn(/两人合计最短/).click();
  const previousCalls = await page.evaluate(()=>[window.routeCalls,window.amenityCalls]);
  await page.getByLabel("通勤时间上限").getByRole("button", {name:"15 分",exact:true}).click();
  await page.locator(".gain-panel summary").click();
  await page.locator(".gain-panel button").filter({hasText:"16 分钟"}).click();
  await page.locator(".agent-baseline").filter({hasText:"放宽一项"}).waitFor();
  await btn("撤回推演").click();
  await page.locator(".gain-panel summary").waitFor();
  assert.deepEqual(await page.evaluate(()=>[window.routeCalls,window.amenityCalls]),previousCalls);
  await page.setViewportSize({ width:320, height:720 });
  await page.route("**/api/v1/ai/status", route => route.fulfill({json:{enabled:false}}));
  await page.goto(new URL("/?trial=1&economy=1",page.url()).href);
  await btn(/同意匿名计时/).click();
  await btn("未完成").click();
  await page.getByText(/未完成 · 本机记录/).waitFor();
  await page.locator(".request-example").click();
  await page.getByLabel("一句话设置条件").waitFor();
  assert.equal(await page.locator(".model-ready").count(), 0);
  assert.equal(await btn("AI 理解需求").count(), 0);
  assert.deepEqual(errors, []);
  console.log("Spatial workbench browser flow passed");
} finally {
  await browser.close();
}
