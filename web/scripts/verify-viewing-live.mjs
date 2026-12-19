import { chromium } from "playwright";
import assert from "node:assert/strict";

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
page.setDefaultTimeout(30000);
let walking = 0, plans = 0;
page.on("request", request => {
  const path = new URL(request.url()).pathname;
  if (path.includes("/direction/walking")) walking++;
  if (path.endsWith("/viewing-plan")) plans++;
});
const open = page.getByRole("button", { name: "本页查看看房地图" });
const dialog = page.getByRole("dialog", { name: "站内看房地图" });
let stage = "load";
try {
  await page.route("**/src/main.tsx*", route => route.fulfill({
    contentType: "text/javascript", body: 'import "/scripts/viewing-live.jsx";',
  }));
  await page.goto("http://127.0.0.1:5173/", { waitUntil: "domcontentloaded" });
  stage = "public places";
  await page.waitForSelector(".compare-go,body[data-failed]");
  assert.equal(await page.locator(".compare-go").count(), 1);
  await page.locator(".compare-go").click();
  stage = "MCP plan";
  const response = page.waitForResponse(r => r.url().endsWith("/viewing-plan"), { timeout: 80000 });
  await page.getByRole("button", { name: "规划看房顺序", exact: true }).click();
  const result = await response;
  console.log("MCP HTTP", result.status());
  assert.ok(result.ok());
  const plan = await result.json();
  assert.equal(plan.legs.length, 2);
  const missing = plan.legs.filter(l => !l.geometry?.length).length;
  console.log({ missing, seconds: plan.totalDuration, meters: plan.totalDistance });
  await page.locator(".viewing-plan-note").waitFor();
  const totals = await page.locator(".viewing-totals").innerText();
  assert.equal(walking, 0);
  stage = "JS walking";
  await open.click();
  await dialog.locator(".viewing-map-plan p").filter({hasText:/补充轨迹|轨迹来自|暂不可用/}).waitFor();
  console.log("JS walking requests", walking);
  assert.equal(walking, missing);
  assert.equal(await dialog.getByText(/部分轨迹暂不可用/).count(), 0);
  stage = "map overlays";
  await page.waitForFunction(() => window.viewingMap?.getAllOverlays("polyline").length === 2);
  const lines = await page.evaluate(() => window.viewingMap.getAllOverlays("polyline").map(line => line.getPath().length));
  console.log("rendered vertices", lines);
  assert.ok(lines.every(n => n > 2));
  assert.equal(await dialog.locator(".viewing-map-plan li").filter({hasText:"JS API"}).count(), missing);
  await dialog.getByRole("button", { name: "关闭" }).click();
  assert.equal(await page.locator(".viewing-totals").innerText(), totals);
  stage = "mobile reopen";
  await page.setViewportSize({ width: 390, height: 844 });
  await open.click();
  await page.waitForTimeout(700);
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth && el.querySelector(".viewing-map-canvas").clientHeight >= 220));
  assert.equal(plans, 1);
  assert.equal(walking, missing);
  console.log("PASS: map, totals, mobile reopen, reuse");
} catch (error) {
  console.error("FAIL", stage, error.name, { walking, plans });
  process.exitCode = 1;
} finally { await browser.close(); }
