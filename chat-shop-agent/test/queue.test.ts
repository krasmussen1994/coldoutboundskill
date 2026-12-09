import { test } from "node:test";
import assert from "node:assert/strict";
import { JobQueue } from "../src/queue.ts";
import type { Job } from "../src/types.ts";
import { parseSuggestions } from "../src/autocomplete.ts";

const job = (id: string, domain: string) => ({ id, request: { domain, brand: "x", q1: "a", q2: "b" } }) as unknown as Job;

test("queue: concurrency cap and per-domain spacing", async () => {
  const log: string[] = [];
  let active = 0, maxActive = 0;
  const q = new JobQueue(
    async (j) => { active++; maxActive = Math.max(maxActive, active); log.push(`start ${j.id}`); await new Promise((r) => setTimeout(r, 30)); active--; },
    (j) => j.request.domain,
    { concurrency: 2, gapMs: 200 },
  );
  const wrap = (id: string, d: string) => q.push(job(id, d));
  wrap("a1", "a.com"); wrap("b1", "b.com"); wrap("c1", "c.com"); wrap("a2", "a.com");
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(maxActive, 2);
  assert.deepEqual(log.slice(0, 2), ["start a1", "start b1"]);
  assert.ok(log.includes("start a2"));
  assert.ok(log.indexOf("start c1") < log.indexOf("start a2"), "a2 must wait for the gap after a1");
});

test("autocomplete parsing strips the prefix and flags reversed suggestions", () => {
  const s = parseSuggestions("Totango", ["totango vs gainsight", "churnzero vs totango", "totango vs", "jak vs ratchet vs sly"]);
  assert.deepEqual(s.map((x) => [x.rank, x.competitor, x.reversed]), [[1, "gainsight", false], [2, "churnzero", true], [3, null, false], [4, null, false]]);
});
