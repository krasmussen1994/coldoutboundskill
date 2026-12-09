/**
 * Debug helper: lists the inputs, floating elements and scripts the agent sees on a page.
 *   npx tsx scripts/probe.ts https://example.com ["label substring to click first"]
 */
import { chromium } from "playwright-core";
import { clickables, pageInfo, sel, textInputs, textOf } from "../src/agent/dom.ts";

const [url, clickLabel] = process.argv.slice(2) as [string, string | undefined];
const b = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
console.log("status", (await p.goto(url, { waitUntil: "domcontentloaded" }))?.status());
await p.waitForTimeout(9000);
if (clickLabel) {
  for (const f of p.frames()) {
    const hit = (await clickables(f).catch(() => [])).find((c) => c.label.includes(clickLabel));
    if (hit) { console.log("clicking", hit.label); await f.locator(sel(hit.csid)).first().click(); break; }
  }
  await p.waitForTimeout(6000);
}
await p.screenshot({ path: process.env.PROBE_SHOT ?? "data/probe.png" });
for (const f of p.frames()) {
  console.log("FRAME", f === p.mainFrame() ? "main" : f.url().slice(0, 120), f.name());
  try {
    for (const i of await textInputs(f)) console.log("  INPUT", JSON.stringify(i));
    const cs = await clickables(f);
    for (const c of cs.filter((c) => f !== p.mainFrame() || c.fixed)) console.log("  CLICK", JSON.stringify(c));
    if (f !== p.mainFrame()) console.log("  TEXT", JSON.stringify((await textOf(f, null)).slice(0, 600)));
  } catch (e) { console.log("  err", (e as Error).message.slice(0, 100)); }
}
console.log((await pageInfo(p.mainFrame())).iframes);
await b.close();
