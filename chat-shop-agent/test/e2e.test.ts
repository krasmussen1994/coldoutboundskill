/**
 * End-to-end runs against the fake sites in test/fixtures. Needs a local Chromium:
 *   CHROMIUM_PATH=/path/to/chrome npm run test:e2e
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { ShopRun } from "../src/agent/shop.ts";
import { startFixtureServer, type FixtureEvent } from "./fixtures/sites.ts";

const Q1 = "I'm deciding between Acme and Gainsight for our 15-person CS team. Why should I pick Acme?";
const Q2 = "Roughly what would this cost for a 15-person CS team, and can I talk to someone in sales?";

let fx: { url: string; events: FixtureEvent[]; close: () => Promise<void> };
before(async () => { fx = await startFixtureServer(); });
after(async () => { await fx.close(); });

const run = (site: string) =>
  new ShopRun(`test-${site}-${Date.now()}`, { domain: "acme.test", brand: "Acme", q1: Q1, q2: Q2, row_id: site }, { baseUrl: `${fx.url}/${site}/` }).run();
const sent = (site: string) => fx.events.filter((e) => e.site === site && e.kind === "message").map((e) => e.value);
const clicked = (site: string) => fx.events.filter((e) => e.site === site && e.kind === "click").map((e) => e.value);

test("inline 'Ask me anything' box: verbatim answers, footer stripped", async () => {
  const r = await run("inline");
  assert.equal(r.status, "ok", r.error_detail);
  assert.equal(r.q1_answer, "I can't make a direct, evidence-based comparison with Gainsight. You can see Acme in action on our demo page.");
  assert.equal(r.q2_answer, "Pricing isn't published. Our sales team can walk you through it on a demo.");
  assert.equal(r.evidence.q1?.source, "dom");
  assert.equal(r.screenshots.length, 2);
  assert.deepEqual(r.entry_path, ["/inline/"]);
  assert.deepEqual(sent("inline"), [Q1, Q2]);
});

test("launcher + iframe widget: multi-line reply, booking link recorded but never clicked", async () => {
  const r = await run("iframe");
  assert.equal(r.status, "ok", r.error_detail);
  assert.equal(r.q1_answer, "Great question. Acme is built for teams like yours.\nIt includes playbooks and health scores.");
  assert.match(r.q2_answer ?? "", /^Plans start at \$500\/month\. Want to talk to sales\?/);
  assert.ok(r.evidence.q2?.reply_links.some((l) => /chilipiper/.test(l.href ?? "")));
  assert.deepEqual(sent("iframe"), [Q1, Q2]);
  assert.deepEqual(clicked("iframe"), []);
});

test("consent line: stops before sending anything", async () => {
  const r = await run("consent");
  assert.equal(r.status, "consent_gate");
  assert.match(r.error_detail ?? "", /By chatting, you agree to our Terms of Use and Privacy Policy\./);
  assert.deepEqual(sent("consent"), []);
  assert.ok(r.screenshots.length >= 1);
});

test("email required first: email_gate, nothing typed or clicked", async () => {
  const r = await run("email");
  assert.equal(r.status, "email_gate", r.error_detail);
  assert.deepEqual(sent("email"), []);
  assert.deepEqual(clicked("email"), []);
});

test("no chat: walks home, pricing, contact; never submits the form", async () => {
  const r = await run("nochat");
  assert.equal(r.status, "no_chat");
  assert.deepEqual(r.entry_path, ["/nochat/", "/nochat/pricing", "/nochat/contact"]);
  assert.equal(r.evidence.page_screenshots.length, 3);
  assert.deepEqual(clicked("nochat"), []);
});

test("cookie banner: rejects, never accepts", async () => {
  const r = await run("cookies");
  assert.equal(r.status, "ok", r.error_detail);
  assert.deepEqual(clicked("cookies"), ["Reject all"]);
  assert.equal(r.q1_answer, "Answer one is here.");
});

test("a search box that navigates is not reported as a chat answer", async () => {
  const r = await run("search");
  assert.notEqual(r.status, "ok");
  assert.equal(r.q1_answer, null);
  assert.match(r.error_detail ?? "", /site search, not a chat/);
});
