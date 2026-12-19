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
await page.route("**/api/v1/amap/viewing-plan", route => {
  const body = route.request().postDataJSON();
  const stops = body.destinations.map(destination => ({ name: destination.name, poiId: destination.poiId }));
  const legs = body.destinations.map((destination, index) => ({
    from: index ? body.destinations[index - 1].name : "工作地",
    to: destination.name,
    duration: index === 0 ? 480 : 60,
    distance: index === 0 ? 600 : null,
    geometry: null,
  }));
  return route.fulfill({ json: { stops, legs, totalDuration: 540, totalDistance: null } });
});
await page.addInitScript(() => {
  window.routeCalls = 0;
  window.amenityCalls = 0;
  window.polylineOptions = [];
  window.markerOptions = [];
  class Point { constructor(lng, lat) { this.lng = lng; this.lat = lat; } }
  class Empty {}
  class Marker { constructor(options) { this.options = options; window.markerOptions.push(options); } }
  class Polyline { constructor(options) { window.polylineOptions.push(options); } }
  class InfoWindow {
    constructor(options) { this.options = options; this.content = null; }
    setContent(node) { this.content = node; }
    open(map) {
      if (!this.content) return;
      this.content.classList.add("mock-info-window");
      map.host.append(this.content);
    }
    close() { this.content?.remove(); }
  }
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
    Scale: Empty, ToolBar: Empty, Marker, InfoWindow, Circle: class { constructor(options) { this.circle = options; } }, Polyline, LngLat: Point,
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
        if (window.failViewingOnce) {
          window.failViewingOnce = false;
          return done("error", {});
        }
        done("complete", { routes: [{ time: 300 + start.lng * 60, distance: 400 + start.lng * 100,
          steps: [{ path: [start, end] }] }] });
      }
    },
  }) };
});

const btn = name => page.getByRole("button", { name, exact: typeof name === "string" });
const ready = text => page.getByText(text, { exact: true }).first().waitFor();
const showTab = name => page.getByRole("tab", { name, exact: true }).click();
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
    const topAiButton = page.locator(".workbench-toolbar .ai-entry");
    assert.equal(await topAiButton.isVisible(), true, "top bar AI entry should exist before a workplace is chosen");
    assert.match(await topAiButton.innerText(), /AI 选房/);
    const startAiButton = page.locator(".start-panel .start-action button");
    assert.equal(await startAiButton.isVisible(), true);
    assert.match(await startAiButton.innerText(), /描述我的选房需求/);
    assert.equal(await page.locator(".start-steps li").count(), 3, "start panel should explain the three steps");
    await page.getByText("高德小区与路线估算，不含房源和价格。").waitFor();
    assert.equal(await page.locator(".workbench-control-row").isVisible(), true, "control row should be visible before a workplace is chosen");
    if (width < 900) {
      assert.equal(await page.getByRole("button", { name: /权重/ }).isVisible(), true);
      assert.equal(await page.locator('.workbench-control-row select[aria-label="通勤方式"]').isVisible(), true);
      assert.equal(await page.locator('.workbench-control-row select[aria-label="通勤上限"]').isVisible(), true);
      assert.equal(await page.getByRole("button", { name: /修改筛选/ }).isVisible(), true);
      assert.equal(await page.locator(".try-say").isVisible(), true, "try-say bar should be visible in the mobile start drawer");
      assert.match(await page.locator(".try-say").innerText(), /试着说/);
      assert.equal(await page.locator(".quick-start-row .scenario-row").isVisible(), true);
      assert.equal(await page.locator(".quick-start-row .shortcut-places").isVisible(), true);
      assert.equal(await page.locator(".quick-start-row .fallback-links").isVisible(), true);
      const invitation = await page.locator(".map-invitation").innerText();
      assert.match(invitation, /请输入或选择工作地开始日常通勤对比/);
    }
    if (width >= 900) {
      const slogan = await page.locator(".start-panel > p").first().innerText();
      assert.equal(slogan.startsWith("0"), false, `desktop start slogan should not begin with 0: ${slogan}`);
      assert.equal((await page.locator("body").innerText()).includes("0比较真实路线"), false);
    }
    if (width < 900) {
      await page.waitForTimeout(300);
      const sheet = await page.locator(".decision-sheet").boundingBox();
      assert.ok(await page.locator(".decision-sheet").evaluate(node => {
        const scroll = node.querySelector(".decision-scroll");
        return scroll.scrollHeight <= scroll.clientHeight + 1;
      }), "start sheet should fit its content");
      assert.ok(sheet.height < 540, "start sheet should stay compact");
      assert.equal(await page.locator(".start-steps").isVisible(), false);
      assert.equal(await page.locator(".request-example").count(), 0);
      await page.locator(".map-invitation").waitFor();
      const badge = await page.locator(".network-ready").boundingBox();
      assert.ok(badge && badge.y + badge.height < sheet.y);
      assert.equal(await page.locator(".model-ready").count(), 1);
      assert.ok(await page.locator(".quick-start-row .scenario-row").evaluate(node =>
        [...node.querySelectorAll("button")].every(button => {
          const box = button.getBoundingClientRect();
          return box.width > 0 && box.left >= 0 && box.right <= innerWidth;
        }) &&
        getComputedStyle(node).flexWrap === "nowrap"));
      if (width === 360 || width === 390) {
        const scenarioLayout = await page.locator(".quick-start-row .scenario-row").evaluate(node => {
          const buttons = [...node.querySelectorAll("button")];
          const rects = buttons.map(button => button.getBoundingClientRect());
          const styles = buttons.map(button => getComputedStyle(button));
          const row = node.getBoundingClientRect();
          const label = node.firstElementChild.getBoundingClientRect();
          return {
            count: buttons.length,
            minHeight: Math.min(...rects.map(r => r.height)),
            maxHeight: Math.max(...rects.map(r => r.height)),
            minFont: Math.min(...styles.map(style => parseFloat(style.fontSize))),
            backgrounds: styles.map(style => style.backgroundColor),
            borders: styles.map(style => style.borderTopColor),
            radii: styles.map(style => parseFloat(style.borderTopLeftRadius)),
            justify: getComputedStyle(node).justifyContent,
            flexWrap: getComputedStyle(node).flexWrap,
            sameRow: rects.every(rect => Math.abs(rect.top - rects[0].top) <= 1),
            rightEdge: Math.max(...rects.map(rect => rect.right)),
            leftAligned: Math.abs(label.left - row.left) <= 1 && rects.every((rect, i) => i === 0 || rect.top > rects[i - 1].top || rect.left >= rects[i - 1].right - 1),
            ordered: label.right <= rects[0].left + 1,
          };
        });
        assert.equal(scenarioLayout.count, 3);
        assert.ok(scenarioLayout.minHeight >= 35 && scenarioLayout.maxHeight <= 37, `scenario chips should be 36px tall at ${width}px`);
        assert.ok(scenarioLayout.minFont >= (width === 390 ? 11 : 10), `scenario chip text may shrink but stay legible at ${width}px`);
        assert.ok(scenarioLayout.backgrounds.every(color => color === "rgb(255, 255, 255)"), `scenario chips should be white at ${width}px`);
        assert.ok(scenarioLayout.borders.every(color => color === "rgb(226, 228, 218)"), `scenario chips should use the light gray border at ${width}px`);
        assert.ok(scenarioLayout.radii.every(radius => radius >= 17), `scenario chips should be pills at ${width}px`);
        assert.notEqual(scenarioLayout.justify, "center", "scenario row should be left aligned");
        assert.equal(scenarioLayout.flexWrap, "nowrap");
        assert.equal(scenarioLayout.sameRow, true, "scenario chips should stay on one line");
        assert.equal(scenarioLayout.leftAligned, true);
        assert.equal(scenarioLayout.ordered, true);
        assert.ok(await page.locator(".quick-start-row .scenario-row button").evaluateAll(nodes =>
          nodes.every(node => {
            const box = node.getBoundingClientRect();
            return box.left >= 0 && box.right <= innerWidth;
          })), "scenario chips should remain inside the viewport on one line");
      }
      if (width === 390) {
        const headline = await page.locator(".start-panel h2").evaluate(node => {
          const rect = node.getBoundingClientRect();
          const style = getComputedStyle(node);
          return { lines: Math.round(rect.height / parseFloat(style.lineHeight)), text: node.innerText };
        });
        assert.equal(headline.lines, 1, "start headline should stay on one line at 390px");
        const closeup = await page.evaluate(() => {
          const style = selector => getComputedStyle(document.querySelector(selector));
          const rect = selector => document.querySelector(selector).getBoundingClientRect();
          const handleBar = style(".sheet-handle i");
          const headlineStyle = style(".start-panel h2");
          const button = style(".start-panel .start-action button");
          const ready = style(".model-ready");
          const readyTail = getComputedStyle(document.querySelector(".model-ready"), "::before");
          const chip = style(".scenario-row button");
          const chipIcon = style(".scenario-row button .ui-icon");
          const trySay = style(".try-say");
          const fallback = style(".fallback-links button");
          const fallbackSep = style(".fallback-links button + button");
          const pills = [...document.querySelectorAll(".workbench-control-row .mode-select, .workbench-control-row .limit-select, .workbench-control-row .weight-summary, .workbench-control-row .filter-entry")]
            .map(node => {
              const box = node.getBoundingClientRect();
              const nodeStyle = node.matches("select") ? getComputedStyle(node) : getComputedStyle(node.querySelector("select") ?? node);
              return { left: box.left, right: box.right, top: box.top, bg: getComputedStyle(node.querySelector("select") ?? node).backgroundColor, font: parseFloat(nodeStyle.fontSize) };
            });
          const row = document.querySelector(".workbench-control-row");
          const gaps = [
            [".sheet-handle", ".start-panel h2"],
            [".start-panel h2", ".start-panel > p"],
            [".start-panel > p", ".start-action"],
            [".start-action", ".scenario-row"],
            [".scenario-row", ".shortcut-places"],
            [".shortcut-places", ".fallback-links"],
            [".fallback-links", ".try-say"],
          ].map(([a, b]) => rect(b).top - rect(a).bottom);
          return {
            bg: style(".decision-sheet").backgroundColor,
            radius: parseFloat(style(".decision-sheet").borderTopLeftRadius),
            handleWidth: parseFloat(handleBar.width),
            handleHeight: parseFloat(handleBar.height),
            handleBg: handleBar.backgroundColor,
            titleSize: parseFloat(style(".sheet-title").fontSize),
            titleWeight: style(".sheet-title").fontWeight,
            actionSize: parseFloat(style(".sheet-action").fontSize),
            headlineSize: parseFloat(headlineStyle.fontSize),
            headlineWeight: headlineStyle.fontWeight,
            headlineColor: headlineStyle.color,
            headlineSpacing: headlineStyle.letterSpacing,
            headlineWrap: headlineStyle.whiteSpace,
            subtitleSize: parseFloat(style(".start-panel > p").fontSize),
            subtitleGap: style(".start-panel > p").gap,
            subtitleIcon: style(".start-panel > p .ui-spark").color,
            buttonHeight: parseFloat(button.height),
            buttonRadius: parseFloat(button.borderTopLeftRadius),
            buttonPad: button.paddingLeft,
            buttonFont: parseFloat(button.fontSize),
            buttonBg: button.backgroundImage,
            readyBg: ready.backgroundColor,
            readyBorder: ready.borderTopColor,
            readyFont: parseFloat(ready.fontSize),
            readyTail: readyTail.content,
            readyBadge: style(".ready-badge").backgroundColor,
            chipHeight: parseFloat(chip.height),
            chipBg: chip.backgroundColor,
            chipBorder: chip.borderTopColor,
            chipIcon: chipIcon.color,
            recentBg: style(".shortcut-places button").backgroundColor,
            recentPin: style(".shortcut-places button .ui-pin").color,
            fallbackFont: parseFloat(fallback.fontSize),
            fallbackIcon: style(".fallback-links .ui-icon").color,
            fallbackSep: fallbackSep.borderLeftColor,
            tryBg: trySay.backgroundColor,
            tryBorder: trySay.borderTopColor,
            tryBorderStyle: trySay.borderTopStyle,
            tryRadius: parseFloat(trySay.borderTopLeftRadius),
            tryPad: trySay.padding,
            tryFont: parseFloat(trySay.fontSize),
            tryColor: trySay.color,
            tryIcon: style(".try-say .ui-spark").color,
            pills,
            overflowX: getComputedStyle(row).overflowX,
            rowFits: row.scrollWidth <= row.clientWidth,
            gaps,
          };
        });
        assert.equal(closeup.bg, "rgb(247, 243, 232)");
        assert.equal(closeup.radius, 24);
        assert.equal(closeup.handleWidth, 44);
        assert.equal(closeup.handleHeight, 5);
        assert.equal(closeup.handleBg, "rgb(207, 212, 204)");
        assert.equal(closeup.titleSize, 16);
        assert.equal(Number(closeup.titleWeight), 700);
        assert.equal(closeup.actionSize, 14);
        assert.ok(closeup.headlineSize >= 27 && closeup.headlineSize <= 28);
        assert.equal(Number(closeup.headlineWeight), 800);
        assert.equal(closeup.headlineColor, "rgb(20, 53, 44)");
        assert.equal(closeup.headlineSpacing, "-0.5px");
        assert.equal(closeup.headlineWrap, "nowrap");
        assert.equal(closeup.subtitleSize, 13);
        assert.equal(closeup.subtitleGap, "6px");
        assert.equal(closeup.subtitleIcon, "rgb(231, 191, 104)");
        assert.equal(closeup.buttonHeight, 54);
        assert.equal(closeup.buttonRadius, 14);
        assert.equal(closeup.buttonPad, "20px");
        assert.equal(closeup.buttonFont, 17);
        assert.match(closeup.buttonBg, /linear-gradient/);
        assert.match(closeup.buttonBg, /rgb\(35, 117, 94\)/);
        assert.match(closeup.buttonBg, /rgb\(23, 94, 76\)/);
        assert.equal(closeup.readyBg, "rgb(238, 246, 239)");
        assert.equal(closeup.readyBorder, "rgb(207, 228, 214)");
        assert.equal(closeup.readyFont, 13);
        assert.notEqual(closeup.readyTail, "none");
        assert.equal(closeup.readyBadge, "rgb(35, 117, 94)");
        assert.equal(closeup.chipHeight, 36);
        assert.equal(closeup.chipBg, "rgb(255, 255, 255)");
        assert.equal(closeup.chipBorder, "rgb(226, 228, 218)");
        assert.equal(closeup.chipIcon, "rgb(164, 113, 62)");
        assert.equal(closeup.recentBg, "rgb(238, 246, 239)");
        assert.equal(closeup.recentPin, "rgb(28, 96, 80)");
        assert.equal(closeup.fallbackFont, 14);
        assert.equal(closeup.fallbackIcon, "rgb(30, 43, 37)");
        assert.equal(closeup.fallbackSep, "rgb(216, 220, 210)");
        assert.equal(closeup.tryBg, "rgb(238, 246, 239)");
        assert.equal(closeup.tryBorder, "rgb(185, 214, 194)");
        assert.equal(closeup.tryBorderStyle, "dashed");
        assert.equal(closeup.tryRadius, 12);
        assert.equal(closeup.tryPad, "12px 14px");
        assert.equal(closeup.tryFont, 13.5);
        assert.equal(closeup.tryColor, "rgb(23, 94, 76)");
        assert.equal(closeup.tryIcon, "rgb(28, 96, 80)");
        assert.ok(closeup.gaps.every(gap => gap >= 17.5 && gap <= 22.5), `start drawer row gaps: ${JSON.stringify(closeup.gaps)}`);
        assert.equal(closeup.pills.length, 4);
        assert.equal(closeup.overflowX, "visible");
        assert.equal(closeup.rowFits, true, "four control pills should fit the row without horizontal scrolling at 390px");
        assert.ok(closeup.pills.every(pill => pill.left >= 0 && pill.right <= 390 && pill.bg === "rgb(255, 255, 255)" &&
          pill.font >= 12.4 && pill.font <= 13.1), `control pills should stay visible in one white row: ${JSON.stringify(closeup.pills)}`);
        assert.ok(Math.max(...closeup.pills.map(pill => pill.top)) - Math.min(...closeup.pills.map(pill => pill.top)) <= 1);
        const searchBox = await page.locator(".search-line").boundingBox();
        const aiBox = await topAiButton.boundingBox();
        assert.ok(searchBox && aiBox && Math.abs(searchBox.height - aiBox.height) <= 1 && aiBox.height >= 50,
          `search bar and top AI button should share the same ~52px height: ${JSON.stringify({ searchBox, aiBox })}`);
        assert.ok(aiBox.x - (searchBox.x + searchBox.width) >= 6, "top AI button should sit beside the search bar with spacing");
        assert.ok(await page.locator(".try-say").evaluate(node => {
          const style = getComputedStyle(node);
          return style.borderStyle === "dashed" && parseFloat(style.borderTopWidth) >= 1 && parseFloat(style.borderTopLeftRadius) >= 12;
        }), "try-say bar should use the dashed light-green capsule style");
        await page.locator(".start-guide summary").click();
        await page.locator(".start-steps").waitFor();
        await page.locator(".start-guide summary").click();
        await page.locator(".try-say").click();
        assert.equal(await page.getByLabel("一句话设置条件").inputValue(), "我在大连海事大学上班，步行不超过20分钟，周边要方便买菜");
        await btn("AI 理解需求").waitFor();
        await btn("取消").click();
        await topAiButton.click();
        await page.locator(".phrase-panel .request-example").waitFor();
        await topAiButton.click();
        await startAiButton.click();
        await page.locator(".phrase-panel .request-example").waitFor();
        await page.locator(".request-example").click();
        assert.equal(await page.getByLabel("一句话设置条件").inputValue(), "我在大连海事大学上班，步行不超过20分钟，周边要方便买菜");
        await btn("AI 理解需求").waitFor();
        assert.equal(aiRequests.length, 0);
        assert.equal(await page.locator(".request-example").count(), 0);
        await btn("取消").click();
        const topbarBefore = await page.locator(".location-picker").boundingBox();
        await page.locator(".start-panel .start-action button").click();
        const startPanel = await page.locator(".start-panel .phrase-panel").boundingBox();
        const sheetWidth = await page.locator(".decision-sheet .decision-scroll").evaluate(node => {
          const style = getComputedStyle(node);
          return node.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        });
        assert.ok(startPanel && Math.abs(startPanel.width - sheetWidth) <= 1.5,
          `start panel AI editor should match drawer content width: ${JSON.stringify({ startPanel, sheetWidth })}`);
        const topbarAfter = await page.locator(".location-picker").boundingBox();
        assert.deepEqual(topbarBefore, topbarAfter, "opening the AI editor in the drawer should not move the top bar");
        await page.getByLabel("一句话设置条件").fill("步行不超过20分钟");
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
  const firstPin = page.locator(".time-pin").first();
  const firstPinName = (await firstPin.getAttribute("aria-label")).split(" ")[0];
  await firstPin.click();
  const infoWindow = page.locator(".mock-info-window");
  await infoWindow.waitFor();
  assert.match(await infoWindow.innerText(), new RegExp(firstPinName));
  assert.equal(await infoWindow.getByRole("button", { name: "周边配套", exact: true }).count(), 1, "marker info window should offer the nearby entry");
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

  // Tabs: conclusion and analysis stay above, tools contain the four decision modules.
  assert.equal(await page.getByRole("tab", { name: "候选小区", exact: true }).getAttribute("aria-selected"), "true");
  const conclusionBox = await page.locator(".agent-conclusion").boundingBox();
  const traceBox = await page.locator(".agent-trace").boundingBox();
  const tabsBox = await page.locator(".workspace-tabs").boundingBox();
  assert.ok(conclusionBox && traceBox && tabsBox && conclusionBox.y < tabsBox.y && traceBox.y < tabsBox.y,
    "conclusion and analysis trace should sit above the tabs");
  await showTab("决策工具");
  assert.equal(await page.locator(".tools-panel").isVisible(), true);
  for (const label of ["双人通勤", "租金预算", "收藏与历史方案"]) {
    assert.equal(await page.locator(".tools-panel").getByText(label, { exact: true }).isVisible(), true, `tools tab should contain ${label}`);
  }
  assert.equal(await page.locator(".tools-panel .report-trigger").isVisible(), true, "tools tab should contain the AI decision report");
  assert.equal(await page.locator(".result-card").first().isVisible(), false, "candidate cards should be hidden in tools tab");
  await showTab("候选小区");
  assert.equal(await page.locator(".result-card").first().isVisible(), true);

  // Card footer: three actions with a visible primary nearby button.
  const footerActions = await page.locator(".result-card").first().locator("footer button").evaluateAll(nodes => nodes.map(node => ({
    text: node.innerText.trim(), background: getComputedStyle(node).backgroundColor,
    icons: node.querySelectorAll(".ui-icon").length,
  })));
  assert.deepEqual(footerActions.map(item => item.text), ["周边配套", "地图与路线", "加入对比"]);
  assert.ok(footerActions[0].icons >= 1, "nearby primary button should include an icon");
  assert.match(footerActions[0].background, /28, 96, 80/, "nearby primary button should use the deep green primary color");

  // Desktop compare bar: one slim row with picks and the primary comparison action.
  await page.locator(".result-card").first().getByRole("button", { name: "加入对比", exact: true }).click();
  await page.locator(".result-card").nth(1).getByRole("button", { name: "加入对比", exact: true }).click();
  const desktopBar = page.locator(".compare-bar");
  await desktopBar.waitFor();
  const desktopBarBox = await desktopBar.boundingBox();
  assert.ok(desktopBarBox && desktopBarBox.height <= 64, `desktop compare bar should be <=64px: ${JSON.stringify(desktopBarBox)}`);
  assert.equal(await desktopBar.locator(".viewing-actions").count(), 0, "compare bar should not stack viewing actions");
  assert.equal(await desktopBar.locator(":scope > *").count(), 3, "compare bar should keep one compact row");
  assert.match(await desktopBar.innerText(), /对比 2\/3/);
  assert.equal(await desktopBar.locator("div button").count(), 2);
  assert.equal(await desktopBar.getByRole("button", { name: "并排对比", exact: true }).isVisible(), true);
  assert.ok(await desktopBar.evaluate(node => {
    const centers = [...node.children].map(child => {
      const box = child.getBoundingClientRect();
      return box.top + box.height / 2;
    });
    return Math.max(...centers) - Math.min(...centers) <= 8;
  }), "compare bar items should share one row");
  await desktopBar.locator("div button").first().click();
  await desktopBar.locator("div button").first().click();
  assert.equal(await page.locator(".compare-bar").count(), 0);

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
    assert.ok(await row.evaluate(node => getComputedStyle(node).overflowX === "visible" &&
      [...node.querySelectorAll(".mobile-control,.filter-entry")].every(el => el.getBoundingClientRect().width > 0)));
    const controlPills = await row.locator(".mode-select, .limit-select, .weight-summary, .filter-entry").evaluateAll(nodes =>
      nodes.map(node => {
        const box = node.getBoundingClientRect();
        return { left: box.left, right: box.right, top: box.top };
      }));
    assert.equal(controlPills.length, 4);
    assert.ok(controlPills.every(pill => pill.left >= 0 && pill.right <= width), `control pills should stay inside ${width}px`);
    if (width === 390) {
      assert.ok(Math.max(...controlPills.map(pill => pill.top)) - Math.min(...controlPills.map(pill => pill.top)) <= 1,
        "all four control pills should share one visible row at 390px");
      assert.ok(await row.evaluate(node => node.scrollWidth <= node.clientWidth), "control row should not need horizontal scrolling at 390px");
    }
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
  const analysisToggle = page.locator(".agent-trace > button[aria-expanded]");
  assert.equal(await analysisToggle.getAttribute("aria-expanded"), "false");
  await analysisToggle.click();
  await page.locator(".agent-trace li[data-phase=done]").nth(3).waitFor();
  await analysisToggle.click();
  await page.locator(".agent-chips").getByText("更看重配套").click();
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
    if (width === 900) {
      const aiButton = page.locator(".workbench-toolbar .ai-entry");
      assert.match(await aiButton.innerText(), /AI 选房/, "900px top bar should keep the compact AI label");
      assert.ok(await aiButton.evaluate(node => node.scrollWidth <= node.clientWidth + 1),
        "900px top bar should not squeeze the AI button label");
    }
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
      const footer = await page.locator(".result-card").first().locator("footer button")
        .evaluateAll(nodes => nodes.map(node => ({ text: node.innerText.trim(), rect: node.getBoundingClientRect().toJSON(), icons: node.querySelectorAll(".ui-icon").length })));
      const [nearby, route, compare] = footer;
      assert.deepEqual(footer.map(item => item.text), ["周边配套", "地图与路线", "加入对比"]);
      assert.ok(nearby.icons >= 1, "nearby primary button should show its icon on mobile");
      assert.ok(route.rect.y === compare.rect.y && nearby.rect.y === compare.rect.y &&
        route.rect.x - nearby.rect.right >= 6 && compare.rect.x - route.rect.right >= 6 &&
        nearby.rect.left >= 0 && compare.rect.right < width,
      `card footer actions should fit in three columns: ${JSON.stringify(footer)}`);
    }
    await page.screenshot({ path: `artifacts/fixtures/results-${width}.png` });
  }
  const crossCategory = page.locator(".result-card").filter({hasText:"合成小区4"});
  assert.match(await crossCategory.locator('[data-kind="超市"]').innerText(), /690/);
  await crossCategory.getByRole("button", { name:"周边配套" }).click();
  await page.locator(".life-groups button").filter({hasText:"农鲜生超市"}).waitFor();
  assert.match(await page.locator(".life-groups").innerText(), /直线 690 米/);
  assert.match(await btn("返回候选列表").innerText(), /←[\s\S]*返回候选列表/);
  await page.waitForTimeout(350);
  assert.ok(await page.locator(".life-groups button").first().evaluate(node => node.offsetHeight < 95));
  await page.screenshot({path:"artifacts/fixtures/nearby-mobile.png"});
  const drawerBody = page.locator(".decision-scroll");
  assert.equal(await drawerBody.evaluate(node => node.scrollTop), 0);
  assert.ok((await page.locator(".life-panel").boundingBox()).y < 340);
  await drawerBody.evaluate(node => { node.scrollTop = node.scrollHeight; });
  const back = await btn("返回候选列表").boundingBox();
  const body = await drawerBody.boundingBox();
  assert.ok(back.y >= body.y && back.y < body.y + 20);
  await btn("返回候选列表").click();
  assert.equal(await drawerBody.evaluate(node => node.scrollTop), 0);
  const handle = page.locator(".sheet-handle");
  await handle.click();
  await page.waitForTimeout(320);
  await handle.click();
  await page.waitForTimeout(320);
  assert.equal(await page.locator(".decision-sheet").getAttribute("data-snap"), "half");
  const halfSheet = await page.locator(".decision-sheet").boundingBox();
  const halfFirstCard = await page.locator(".result-card").first().boundingBox();
  assert.equal(await page.locator(".agent-conclusion").isVisible(), true, "half sheet should show the conclusion card");
  assert.ok(halfSheet && halfFirstCard && halfFirstCard.y < halfSheet.y + halfSheet.height &&
    halfFirstCard.y > halfSheet.y + 120, `half sheet should reveal only the top of the first card: ${JSON.stringify({ halfSheet, halfFirstCard })}`);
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
  assert.equal(await page.locator(".decision-sheet").getAttribute("data-snap"), "full");
  await btn("加入对比").first().click();
  await btn("加入对比").first().click();
  const mobileBar = page.locator(".compare-bar");
  await mobileBar.waitFor();
  const mobileBarBox = await mobileBar.boundingBox();
  assert.ok(mobileBarBox && mobileBarBox.height <= 72, `mobile compare bar should be <=72px: ${JSON.stringify(mobileBarBox)}`);
  assert.equal(await mobileBar.locator(".viewing-actions").count(), 0, "mobile compare bar should not stack viewing actions");
  assert.equal(await mobileBar.locator(":scope > *").count(), 3, "mobile compare bar should keep one compact row");
  const handleBox = await handle.boundingBox();
  assert.ok(handleBox && mobileBarBox.y > handleBox.y + handleBox.height, "compare bar should not cover the drawer handle");
  await drawerBody.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await page.waitForTimeout(100);
  const lastCardBox = await page.locator(".result-card").last().boundingBox();
  assert.ok(lastCardBox && lastCardBox.y + lastCardBox.height <= mobileBarBox.y + 1,
    `last card should scroll above the compare bar: ${JSON.stringify({ lastCardBox, mobileBarBox })}`);
  await drawerBody.evaluate(node => { node.scrollTop = 0; });
  await btn("并排对比").click();
  assert.equal(await page.locator(".compare-dialog[open] thead th").count(), 3);
  const viewing = page.locator(".viewing-planning");
  await viewing.waitFor();
  assert.equal(await viewing.getByRole("heading", { name: "看房安排" }).isVisible(), true);
  assert.equal(await viewing.locator(".viewing-timeline .timeline-origin").count(), 1);
  assert.equal(await viewing.locator(".viewing-timeline .timeline-stop").count(), 2);
  assert.match(await viewing.locator(".timeline-stop").nth(0).innerText(), /第 1 站/);
  assert.match(await viewing.locator(".timeline-stop").nth(1).innerText(), /第 2 站/);
  assert.match(await viewing.locator(".timeline-leg").nth(0).innerText(), /待核实/);
  assert.match(await viewing.locator(".viewing-totals").innerText(), /待核实/);
  assert.equal(await viewing.getByRole("button", { name: "本页查看看房地图", exact: true }).isVisible(), true);
  assert.equal(await viewing.getByRole("button", { name: "生成高德分享链接", exact: true }).isVisible(), true);
  assert.equal(await viewing.getByRole("button", { name: "规划看房顺序", exact: true }).isVisible(), true);
  assert.equal(await viewing.getByRole("button", { name: "高德导航到本站", exact: true }).count(), 2);
  await viewing.getByRole("button", { name: "规划看房顺序", exact: true }).click();
  await viewing.locator(".viewing-totals").getByText("约 9 分钟", { exact: true }).waitFor();
  assert.match(await viewing.locator(".viewing-totals").innerText(), /总距离\s*待核实/);
  assert.match(await viewing.locator(".timeline-leg").nth(0).innerText(), /8 分钟/);
  assert.match(await viewing.locator(".timeline-leg").nth(0).innerText(), /600 米/);
  assert.match(await viewing.locator(".timeline-leg").nth(1).innerText(), /待核实/);
  const openViewing = viewing.getByRole("button", { name: "本页查看看房地图" });
  const beforeViewing = await page.evaluate(() => { window.failViewingOnce = true; return window.routeCalls; });
  assert.equal(beforeViewing, 5);
  await openViewing.click();
  const viewingMap = page.getByRole("dialog", { name: "站内看房地图" });
  await viewingMap.getByText(/部分轨迹暂不可用/).waitFor();
  assert.equal(await viewingMap.locator("li").filter({hasText:"暂无轨迹"}).count(), 1);
  assert.equal(await page.evaluate(() => window.routeCalls), beforeViewing + 2);
  await viewingMap.getByRole("button", { name: "关闭" }).click();
  await openViewing.click();
  await viewingMap.getByText(/高德 JS API 补充轨迹/).waitFor();
  assert.equal(await viewingMap.locator("li").filter({hasText:"JS API"}).count(), 2);
  assert.match(await viewingMap.locator(".viewing-map-plan strong").innerText(), /9 分钟/);
  await viewingMap.getByRole("button", { name: "关闭" }).click();
  await openViewing.click();
  await viewingMap.getByText(/高德 JS API 补充轨迹/).waitFor();
  const viewingCalls = await page.evaluate(() => window.routeCalls) - beforeViewing;
  assert.equal(viewingCalls, 3);
  await viewingMap.getByRole("button", { name: "关闭" }).click();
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
  assert.equal(await page.evaluate(() => window.routeCalls), 5 + viewingCalls);

  await showTab("决策工具");
  await page.getByText("双人通勤", { exact: true }).click();
  await page.getByLabel("第二工作地", { exact: true }).fill("合成创意园");
  await btn("搜索第二工作地").click();
  await page.locator(".pair .place-results button").first().click();
  await btn(/找两地中点附近小区/).click();
  await btn(/加入 3 个并筛选第一人/).waitFor();
  assert.equal(await page.evaluate(() => window.routeCalls), 5 + viewingCalls);
  await btn(/规划第二人路线/).click();
  await page.getByText(/双方符合/).first().waitFor();
  await page.getByText("为什么推荐它", { exact: true }).click();
  await page.getByText(/均衡度/).first().waitFor();
  await page.locator(".pair-route-key").waitFor();
  await page.getByText(/两人合计最短/).waitFor();
  await page.getByText(/用时差最小/).waitFor();
  await page.waitForFunction(() => window.circles.length === 2 &&
    window.circles[0].fillColor !== window.circles[1].fillColor);
  await page.locator(".agent-chips").getByText("双人折中", {exact:true}).click();
  await page.locator(".agent-conclusion strong").filter({hasText:"双人折中"}).waitFor();
  await btn("撤回推演").click();
  await showTab("候选小区");

  await page.getByLabel("通勤方式").getByRole("button", { name: "公交", exact: true }).click();
  await ready("已分析 5 个小区");
  assert.equal(await page.evaluate(() => window.routeCalls), 14 + viewingCalls);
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
  assert.equal(await page.evaluate(() => window.routeCalls), 19 + viewingCalls, "returning to walking reuses the original five routes");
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
  await showTab("决策工具");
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
  await page.getByRole("tab", { name: "候选小区", exact: true }).waitFor();
  await showTab("候选小区");
  await ready("已分析 8 个小区");
  await showTab("决策工具");
  await btn(/规划第二人路线/).click();
  await page.getByText(/两人合计最短/).waitFor();
  await page.screenshot({path:"artifacts/fixtures/pair-extended.png"});
  await btn(/两人合计最短/).click();
  const previousCalls = await page.evaluate(()=>[window.routeCalls,window.amenityCalls]);
  await page.getByLabel("通勤时间上限").getByRole("button", {name:"15 分",exact:true}).click();
  await page.getByRole("tab", { name: "候选小区", exact: true }).waitFor();
  await showTab("候选小区");
  await page.locator(".gain-panel summary").click();
  await page.locator(".gain-panel button").filter({hasText:"16 分钟"}).click();
  await page.locator(".agent-baseline").filter({hasText:"放宽一项"}).waitFor();
  await btn("撤回推演").click();
  await page.locator(".gain-panel summary").waitFor();
  assert.deepEqual(await page.evaluate(()=>[window.routeCalls,window.amenityCalls]),previousCalls);
  await showTab("决策工具");
  const favorites = await page.evaluate(() => localStorage.getItem("livemap.favorites.v1"));
  await btn("返回首页").click();
  await page.locator("#workplace-search").waitFor();
  assert.equal(await page.locator(".result-card,.pair,.compare-bar,.context-location").count(), 0);
  assert.equal(await page.evaluate(() => localStorage.getItem("livemap.favorites.v1")), favorites);
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await page.locator("#workplace-search").fill("合成园区测试工作地点");
    await btn("搜索工作地").click();
    await page.locator(".place-results button").first().click();
    await btn("返回首页").waitFor();
    assert.ok(await page.locator(".context-location").evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await btn(width === 1280 ? "住这儿，返回首页" : "返回首页").click();
    await page.locator("#workplace-search").waitFor();
    assert.equal(await page.locator("#workplace-search").inputValue(), "");
  }
  await page.setViewportSize({ width:320, height:720 });
  await page.route("**/api/v1/ai/status", route => route.fulfill({json:{enabled:false}}));
  await page.goto(new URL("/?trial=1&economy=1",page.url()).href);
  await btn(/同意匿名计时/).click();
  await btn("未完成").click();
  await page.getByText(/未完成 · 本机记录/).waitFor();
  await page.locator(".start-action button").click();
  await page.locator(".request-example").click();
  await page.getByLabel("一句话设置条件").waitFor();
  assert.equal(await page.locator(".model-ready").count(), 0);
  assert.equal(await btn("AI 理解需求").count(), 0);
  assert.deepEqual(errors, []);
  console.log("Spatial workbench browser flow passed");
} finally {
  await browser.close();
}
