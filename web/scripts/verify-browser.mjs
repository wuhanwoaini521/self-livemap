import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";

const baseUrl = process.env.BASE_URL ?? "http://127.0.0.1:5173";
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const apiRequests = { compare: 0, evaluate: 0 };
const externalRequests = [];

page.on("request", (request) => {
  const url = new URL(request.url());
  if (url.origin !== new URL(baseUrl).origin) externalRequests.push(url.href);
  const path = url.pathname;
  if (path.endsWith("/api/v1/compare")) apiRequests.compare += 1;
  if (path.endsWith("/api/v1/evaluate")) apiRequests.evaluate += 1;
});

try {
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: "只有 A 满足已设条件" }).waitFor();
  assert.equal(apiRequests.compare, 1, "initial comparison should load once");
  assert.equal(await page.getByText("34 分钟", { exact: true }).count(), 1);
  assert.equal(await page.getByText("42 分钟", { exact: true }).count(), 1);

  const compareRequestsBeforeToggle = apiRequests.compare;
  await page.getByRole("switch", { name: "将公园步行设为必须条件" }).click();
  await page.getByRole("heading", { name: "两套都不满足全部硬条件" }).waitFor();
  assert.ok(apiRequests.evaluate <= 4, "rapid threshold edits should be debounced");
  assert.equal(await page.getByText("19 分钟", { exact: true }).count(), 1);
  assert.equal(await page.getByText("7 分钟", { exact: true }).count(), 1);
  assert.equal(apiRequests.compare, compareRequestsBeforeToggle);
  assert.ok(apiRequests.evaluate >= 1, "threshold changes should call evaluate");

  const parkLimit = page.getByRole("slider", { name: "公园步行时长上限" });
  const evaluateRequestsBeforeSlider = apiRequests.evaluate;
  for (let step = 0; step < 5; step += 1) await parkLimit.press("ArrowRight");
  await page.getByRole("heading", { name: "只有 A 满足已设条件" }).waitFor();
  assert.ok(apiRequests.evaluate > evaluateRequestsBeforeSlider);
  assert.equal(apiRequests.compare, compareRequestsBeforeToggle);

  for (let step = 0; step < 5; step += 1) await parkLimit.press("ArrowLeft");
  await page.getByRole("heading", { name: "两套都不满足全部硬条件" }).waitFor();

  await page.getByRole("button", { name: "查看 A 的公园路线证据" }).click();
  await page.getByText("绕行一段弯行路后，从公园南门进入").waitFor();
  const desktopOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  );
  assert.equal(desktopOverflow, false, "desktop layout should not overflow horizontally");
  assert.deepEqual(externalRequests, [], "the demo should make no external network requests");
  await page.screenshot({ path: join(tmpdir(), "self-livemap-desktop.png"), fullPage: true });

  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const mobileOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    assert.equal(mobileOverflow, false, `layout should not overflow at ${width}px`);
  }
  await page.screenshot({ path: join(tmpdir(), "self-livemap-mobile.png"), fullPage: true });

  console.log(
    `Browser checks passed (Playwright 1.62): compare=${apiRequests.compare}, evaluate=${apiRequests.evaluate}. Screenshots: ${tmpdir()}`,
  );
} finally {
  await browser.close();
}
