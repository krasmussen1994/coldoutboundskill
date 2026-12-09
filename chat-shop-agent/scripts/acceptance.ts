/**
 * Runs the brief's four acceptance sites directly (no server, no callback) and prints the results.
 *   npx tsx scripts/acceptance.ts                 # all four
 *   npx tsx scripts/acceptance.ts churnzero.com   # one
 */
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { ShopRun } from "../src/agent/shop.ts";

const SITES: Record<string, { brand: string; competitor: string; expect: string }> = {
  "wix.com": { brand: "Wix", competitor: "Squarespace", expect: "ok" },
  "squarespace.com": { brand: "Squarespace", competitor: "Wix", expect: "consent_gate" },
  "churnzero.com": { brand: "ChurnZero", competitor: "Gainsight", expect: "ok" },
  "gainsight.com": { brand: "Gainsight", competitor: "ChurnZero", expect: "no_chat" },
};

const only = process.argv.slice(2);
const rows = [];
await mkdir("data/acceptance", { recursive: true });
for (const [domain, s] of Object.entries(SITES)) {
  if (only.length && !only.includes(domain)) continue;
  const q1 = `I'm deciding between ${s.brand} and ${s.competitor} for our 15-person team. Why should I pick ${s.brand}?`;
  const q2 = `Roughly what would this cost for a 15-person team, and can I talk to someone in sales?`;
  const t = Date.now();
  const r = await new ShopRun(randomUUID(), { domain, brand: s.brand, q1, q2, row_id: `acceptance-${domain}` }).run();
  await writeFile(`data/acceptance/${domain}.json`, JSON.stringify(r, null, 2));
  rows.push({ domain, expected: s.expect, got: r.status, pass: r.status === s.expect, secs: Math.round((Date.now() - t) / 1000) });
  console.log(`\n=== ${domain}: ${r.status} (expected ${s.expect})`);
  console.log(JSON.stringify({ entry_path: r.entry_path, vendor: r.chat_vendor_guess, banner: r.availability_banner, error_detail: r.error_detail,
    q1_answer: r.q1_answer, q2_answer: r.q2_answer, notes: r.evidence.notes, cost: r.cost }, null, 2));
}
console.table(rows);
