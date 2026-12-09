import { config } from "./config.ts";
import type { Job } from "./types.ts";

/** POSTs the result to Clay. Delivery is retried (3 tries); the site visit itself never is. */
export async function deliver(job: Job): Promise<void> {
  const url = job.callback.url;
  if (!url || !job.result) return;
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (config.callbackHeaderName && config.callbackHeaderValue) headers[config.callbackHeaderName] = config.callbackHeaderValue;
  for (let attempt = 1; attempt <= 3; attempt++) {
    job.callback.attempts = attempt;
    try {
      const res = await fetch(url, { method: "POST", headers, body: JSON.stringify(job.result) });
      if (res.ok) { job.callback.delivered = true; job.callback.last_error = null; return; }
      job.callback.last_error = `HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`;
    } catch (e) {
      job.callback.last_error = (e as Error).message;
    }
    await new Promise((r) => setTimeout(r, attempt * 5000));
  }
}
