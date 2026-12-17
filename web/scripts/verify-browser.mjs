import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";

const baseUrl = process.env.BASE_URL ?? "http://127.0.0.1:5173";
const artifactsDir = process.env.ARTIFACTS_DIR ?? join(process.cwd(), "artifacts");
mkdirSync(artifactsDir, { recursive: true });
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const apiRequests = { evaluate: 0 };
const externalRequests = [];
const browserErrors = [];

page.on("request", request => {
  const url = new URL(request.url());
  if (url.origin !== new URL(baseUrl).origin) externalRequests.push(url.href);
  if (url.pathname.endsWith("/api/v1/evaluate")) apiRequests.evaluate += 1;
});
page.on("console", message => {
  if (message.type() === "error") browserErrors.push(message.text());
});
page.on("pageerror", error => browserErrors.push(error.message));

async function searchAndSelect(inputLabel, buttonLabel, keyword, resultIncludes) {
  await page.getByRole("searchbox", { name: inputLabel, exact: true }).fill(keyword);
  await page.getByRole("button", { name: buttonLabel }).click();
  const results = page.locator(".place-results button");
  await results.first().waitFor({ timeout: 20000 });
  const count = await results.count();
  let selected = results.first();
  for (let index = 0; index < count; index += 1) {
    const candidate = results.nth(index);
    if ((await candidate.innerText()).includes(resultIncludes)) {
      selected = candidate;
      break;
    }
  }
  await selected.click();
}

try {
  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "基于高德地图的 AI 空间选房决策助手" }).waitFor();
  await page.waitForFunction(() => {
    const status = document.querySelector(".location-picker")?.getAttribute("data-search-status");
    return ["not-configured", "ready", "error"].includes(status ?? "");
  }, { timeout: 30000 });
  await page.screenshot({ path: join(artifactsDir, "home.png") });
  const mapConfigResponse = await page.request.get(new URL("/api/v1/map-config", baseUrl).href);
  assert.equal(mapConfigResponse.ok(), true, "map configuration endpoint should respond");
  const mapConfig = await mapConfigResponse.json();

  if (mapConfig.enabled) {
    assert.equal(await page.locator(".location-picker select, .location-picker :disabled, .recommendation-run-button, a[href='#map-title']").count(), 0);
    await page.screenshot({ path: join(artifactsDir, "first-visit.png") });
    await searchAndSelect("工作地", "搜索工作地", "大连海事大学", "大连海事大学");
    await page.getByRole("button", { name: "修改筛选", exact: true }).click();
    assert.equal(await page.getByLabel("通勤方式").getByRole("button", { name: "步行", exact: true }).first().getAttribute("aria-pressed"), "true");
    assert.equal(await page.locator(".rule-row").count(), 1);
    await page.locator(".result-card").first().waitFor({ timeout: 90000 });
    await page.waitForFunction(() => !document.querySelector(".loading-results"), null, { timeout: 90000 });
    assert.ok(await page.locator(".result-card").count() >= 2, "workplace selection should automatically compare the first nearby candidates");
    await page.getByRole("button", { name: "收起筛选", exact: true }).click();
    await page.screenshot({ path: join(artifactsDir, "selected.png") });
    await page.waitForFunction(() => !document.querySelector(".result-list")?.innerText.includes("查询中"), null, {timeout: 65000});
    await page.screenshot({path: join(artifactsDir, "ranked.png")});
    await page.getByRole("button", {name:"地图",exact:true}).click();
    await page.locator(".home-info").waitFor({ timeout: 60000 });
    await page.getByRole("button", { name: "查完整周边配套" }).click();
    await page.locator('.life-panel[aria-busy="false"]').waitFor({ timeout: 85000 });
    console.log("Nearby groups with results", await page.locator(".life-groups button:enabled").count());
    for (const width of [756, 390, 320, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      const overview = page.locator(".home-overview");
      assert.equal(await overview.evaluate(node => node.scrollWidth > node.clientWidth), false);
      await overview.screenshot({ path: join(artifactsDir, `nearby-${width}.png`) });
    }
    assert.ok(apiRequests.evaluate >= 1, "route results should be evaluated by the existing API rules");
    assert.ok(await page.locator(".selected-home-list li").count() >= 2);
    assert.ok(await page.locator(".home-comparison-card").count() >= 1, "show the first nonempty result group");
    await page.getByTestId("recommendation-summary").waitFor();

    const nearby = page.locator(".life-groups button:enabled").first();
    await nearby.click();
    const place = page.locator(".service-row").first();
    const name = await place.locator("strong").innerText();
    await place.click();
    await page.waitForFunction(() => document.querySelector(".life-trip p")?.textContent.includes("路程"));
    assert.ok((await page.locator("#map-heading").innerText()).includes(name));
    await page.getByRole("button", { name: "返回小区通勤与筛选路线", exact: true }).click();
    await nearby.click();

    await page.getByRole("button", { name: "修改筛选", exact: true }).click();
    const evaluateBeforeFilterChange = apiRequests.evaluate;
    const selectedBefore = await page.locator(".selected-home-list li").count();
    const filterEvaluation = page.waitForResponse(response => response.url().endsWith("/api/v1/evaluate") && response.request().method() === "POST");
    await page.getByRole("switch", { name: "将通勤设为必须条件" }).click();
    const evaluation = await filterEvaluation;
    assert.ok(apiRequests.evaluate > evaluateBeforeFilterChange, "changing a filter should reevaluate stored route evidence");
    assert.equal((await evaluation.json()).homes.length, selectedBefore, "reevaluate all candidates across groups");

    await page.getByRole("button", { name: "恢复默认条件" }).click();
    await page.getByRole("button", { name: "步行上班" }).click();
    const steps = page.locator(".route-detail summary");
    if (await steps.count()) {
      await steps.click();
      assert.equal(await page.locator(".route-detail").evaluate(node => node.open), true);
      await steps.click();
    } else await page.locator(".route-warning").waitFor();

    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  } else {
    assert.equal(await page.locator(".home-comparison-card, .evidence-card, .map-route-option").count(), 0, "unconfigured state should avoid demo calculations");
  }

  for (const viewport of [
    { width: 1280, height: 800 },
    { width: 1440, height: 900 },
    { width: 1920, height: 1080 },
  ]) {
    await page.setViewportSize(viewport);
    const layout = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth > window.innerWidth,
      controlsWidth: document.querySelector(".filter-sidebar")?.getBoundingClientRect().width ?? null,
      resultsLeft: document.querySelector(".comparison-main .result-tools")?.getBoundingClientRect().left ?? null,
      mapLeft: document.querySelector(".comparison-main .map-workspace")?.getBoundingClientRect().left ?? null,
      mapWidth: document.querySelector(".map-workspace")?.getBoundingClientRect().width ?? null,
    }));
    assert.equal(layout.overflow, false, `layout should not overflow at ${viewport.width}px`);
    assert.ok(layout.controlsWidth !== null && layout.controlsWidth <= viewport.width);
    assert.ok(layout.resultsLeft !== null && layout.mapLeft !== null && layout.mapLeft > layout.resultsLeft);
    assert.ok(layout.mapWidth !== null && layout.mapWidth > 0);
    if (!mapConfig.enabled) await page.screenshot({ path: join(artifactsDir, `ui-${viewport.width}x${viewport.height}.png`), fullPage: false });
  }

  if (mapConfig.enabled) {
    const status = await page.getByTestId("map-provider-status").getAttribute("data-status");
    assert.equal(status, "ready", "configured AMap JS API should initialize");
    assert.ok(externalRequests.length > 0, "configured AMap should load its online SDK");
    assert.ok(externalRequests.every(url => {
      const hostname = new URL(url).hostname;
      return ["amap.com", "autonavi.com", "amapauto.com"].some(domain => hostname === domain || hostname.endsWith(`.${domain}`));
    }), "configured map should request resources only from AMap domains");
  } else {
    assert.equal(await page.locator(".location-picker").getAttribute("data-search-status"), "not-configured");
    assert.deepEqual(externalRequests, [], "unconfigured map should not contact external services");
  }
  assert.deepEqual(browserErrors, [], "the page should not emit browser console errors");

  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, `layout should not overflow at ${width}px`);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => window.scrollTo(0, 0));
  if (!mapConfig.enabled) await page.screenshot({ path: join(artifactsDir, "ui-390x844.png"), fullPage: false });
  console.log("Browser checks passed (Playwright 1.62). Screenshots:", artifactsDir);
} finally {
  await browser.close();
}
