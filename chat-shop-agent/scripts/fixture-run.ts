/** Debug: run one fixture site and print the full result.  npx tsx scripts/fixture-run.ts inline */
import { ShopRun } from "../src/agent/shop.ts";
import { startFixtureServer } from "../test/fixtures/sites.ts";
const site = process.argv[2] ?? "inline";
const fx = await startFixtureServer();
const r = await new ShopRun(`dbg-${site}`, { domain: "acme.test", brand: "Acme", q1: "I'm deciding between Acme and Gainsight. Why should I pick Acme?", q2: "Roughly what would this cost, and can I talk to someone in sales?" }, { baseUrl: `${fx.url}/${site}/` }).run();
console.log(JSON.stringify({ status: r.status, error_detail: r.error_detail, q1: r.q1_answer, q2: r.q2_answer, notes: r.evidence.notes, pre: r.evidence.pre_send_text, transcript: r.evidence.transcript, events: fx.events }, null, 2));
await fx.close();
