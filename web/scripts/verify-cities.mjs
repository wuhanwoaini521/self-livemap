import { chromium } from "playwright";
import assert from "node:assert/strict";

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: {width:1440, height:900} });
page.setDefaultTimeout(22000);
let search = 0, route = 0, blocked = 0;
const seen = new Set();
await page.route("**/*", request => {
  const url = new URL(request.request().url());
  const place = url.pathname.includes("/place/");
  if (!place && !url.pathname.includes("/direction/")) return request.continue();
  url.searchParams.delete("callback");
  url.searchParams.delete("_");
  const key = url.toString();
  if (seen.has(key) || (place ? search >= 6 : route >= 15)) {
    blocked++;
    return request.abort();
  }
  seen.add(key);
  if (place) search++; else route++;
  return request.continue();
});
try {
  await page.goto("http://127.0.0.1:5173/?economy=1");
  await page.locator('[data-search-status="ready"]').waitFor();
  for (const [city, term] of [["上海","张江高科"],["北京","中关村"],["深圳","深大"]]) {
    const before = search;
    await page.locator("#workplace-search").fill(city+term);
    await page.locator(".place-results button").filter({hasText:city}).filter({hasText:term}).first().click();
    const response = await page.waitForResponse(r=>r.url().endsWith("/api/v1/evaluate"),{timeout:45000});
    const result = await response.json();
    assert.ok(response.ok() && result.homes?.length >= 2);
    const valid = result.evidence.filter(e=>e.source==="amap" && !e.errorCode && e.durationSec!=null);
    console.log(city,{homes:result.homes.length, routes:valid.length, verified:valid.filter(e=>e.origin.entranceConfirmed && e.destination.entranceConfirmed).length, search:search-before});
    assert.ok(valid.length);
    await page.getByRole("tab", { name: "决策工具", exact: true }).click();
    await page.locator(".report-trigger").waitFor();
    const calls = [search,route];
    await page.locator(".report-trigger").click();
    await page.getByLabel("通勤评分权重").press("ArrowRight");
    await page.getByRole("button",{name:"45 分",exact:true}).click();
    await page.waitForResponse(r=>r.url().endsWith("/api/v1/evaluate"));
    await page.waitForTimeout(600);
    assert.deepEqual([search,route],calls);
    await page.getByRole("button",{name:"30 分",exact:true}).click();
    await page.waitForResponse(r=>r.url().endsWith("/api/v1/evaluate"));
    await page.getByRole("button",{name:"更换工作地"}).click();
  }
  assert.equal(blocked,0);
} finally {
  console.log({search,route,blocked});
  await browser.close();
}
