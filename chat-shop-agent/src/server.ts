import { randomUUID, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { z } from "zod";
import { autocomplete } from "./autocomplete.ts";
import { deliver } from "./callback.ts";
import { config } from "./config.ts";
import { normalizeDomain, ShopRun } from "./agent/shop.ts";
import { JobQueue } from "./queue.ts";
import type { Job } from "./types.ts";

const jobs = new Map<string, Job>();

const queue = new JobQueue(
  async (job) => {
    job.state = "running";
    job.result = await new ShopRun(job.id, job.request).run();
    job.state = "done";
    console.log(JSON.stringify({ job: job.id, domain: job.result.domain, status: job.result.status, secs: job.result.cost.browser_seconds }));
    await deliver(job);
  },
  (job) => normalizeDomain(job.request.domain),
);

const ShopBody = z.object({
  domain: z.string().min(3),
  brand: z.string().min(1),
  q1: z.string().min(1).max(1000),
  q2: z.string().min(1).max(1000),
  callback_url: z.string().url().optional().or(z.literal("")),
  row_id: z.string().optional(),
});

function authorized(header: string | undefined): boolean {
  if (!config.sharedSecret) return false;
  const a = Buffer.from(header ?? "");
  const b = Buffer.from(config.sharedSecret);
  return a.length === b.length && timingSafeEqual(a, b);
}

const app = new Hono();

app.get("/health", (c) => c.json({ ok: true, browser: config.browser, llm: config.llmEnabled, storage: config.storage.driver, queue: queue.stats }));

app.use("/shop", async (c, next) => (authorized(c.req.header("x-shop-secret")) ? next() : c.json({ error: "unauthorized" }, 401)));
app.use("/jobs/*", async (c, next) => (authorized(c.req.header("x-shop-secret")) ? next() : c.json({ error: "unauthorized" }, 401)));
app.use("/autocomplete", async (c, next) => (authorized(c.req.header("x-shop-secret")) ? next() : c.json({ error: "unauthorized" }, 401)));

app.post("/shop", async (c) => {
  const parsed = ShopBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "invalid body", issues: parsed.error.issues }, 400);
  const body = parsed.data;
  const callbackUrl = body.callback_url || config.clayWebhookUrl || null;
  const job: Job = {
    id: randomUUID(),
    request: { ...body, callback_url: callbackUrl ?? undefined },
    state: "queued",
    created_at: new Date().toISOString(),
    result: null,
    callback: { url: callbackUrl, delivered: false, attempts: 0, last_error: null },
  };
  jobs.set(job.id, job);
  queue.push(job);
  const domain = normalizeDomain(body.domain);
  const next = queue.nextSlot(domain);
  return c.json({ job_id: job.id, queued_until: next > Date.now() ? new Date(next).toISOString() : null }, 202);
});

app.get("/jobs/:id", (c) => {
  const job = jobs.get(c.req.param("id"));
  if (!job) return c.json({ error: "not found" }, 404);
  if (!job.result) return c.json({ job_id: job.id, state: job.state, row_id: job.request.row_id ?? null, domain: job.request.domain });
  return c.json({ ...job.result, state: job.state, callback: job.callback });
});

app.get("/autocomplete", async (c) => {
  const brand = c.req.query("brand");
  if (!brand) return c.json({ error: "brand is required" }, 400);
  try {
    return c.json(await autocomplete(brand));
  } catch (e) {
    const status = (e as { status?: number }).status === 429 ? 429 : 502;
    return c.json({ error: (e as Error).message }, status);
  }
});

// Screenshots when STORAGE_DRIVER=local (development only; use R2/S3 in production).
app.get("/files/*", async (c) => {
  const rel = c.req.path.replace(/^\/files\//, "");
  if (rel.includes("..")) return c.text("bad path", 400);
  try {
    const buf = await readFile(path.join(config.storage.localDir, "files", rel));
    return c.body(buf, 200, { "content-type": rel.endsWith(".png") ? "image/png" : "application/octet-stream" });
  } catch {
    return c.text("not found", 404);
  }
});

if (!config.sharedSecret) console.warn("SHARED_SECRET is not set: every /shop request will be rejected");
serve({ fetch: app.fetch, port: config.port }, (i) => console.log(`chat-shop-agent listening on :${i.port} (browser=${config.browser}, llm=${config.llmEnabled})`));
