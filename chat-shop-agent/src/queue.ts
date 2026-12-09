/**
 * In-process job queue: at most CONCURRENCY runs at once, and never two runs on the same domain
 * closer together than DOMAIN_GAP_SECONDS (measured from the end of one to the start of the next).
 * A job runs exactly once; there are no automatic retries against a site.
 */
import { config } from "./config.ts";
import type { Job } from "./types.ts";

export class JobQueue {
  private waiting: Job[] = [];
  private running = new Set<string>();
  private runningDomains = new Set<string>();
  private lastEnd = new Map<string, number>();
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly worker: (job: Job) => Promise<void>,
    private readonly domainOf: (job: Job) => string,
    private readonly opts = { concurrency: config.concurrency, gapMs: config.domainGapMs },
  ) {}

  push(job: Job) {
    this.waiting.push(job);
    this.pump();
  }

  get stats() {
    return { waiting: this.waiting.length, running: this.running.size };
  }

  /** When a domain may next be visited (ms epoch), for status reporting. */
  nextSlot(domain: string): number {
    const last = this.lastEnd.get(domain);
    return last ? last + this.opts.gapMs : 0;
  }

  private pump() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    const now = Date.now();
    let soonest = Infinity;
    for (let i = 0; i < this.waiting.length && this.running.size < this.opts.concurrency; ) {
      const job = this.waiting[i]!;
      const d = this.domainOf(job);
      const ready = this.nextSlot(d);
      if (this.runningDomains.has(d)) { i++; continue; }
      if (ready > now) { soonest = Math.min(soonest, ready); i++; continue; }
      this.waiting.splice(i, 1);
      this.start(job, d);
    }
    if (soonest !== Infinity && this.waiting.length) {
      this.timer = setTimeout(() => this.pump(), Math.max(250, soonest - Date.now()));
      this.timer.unref?.();
    }
  }

  private start(job: Job, domain: string) {
    this.running.add(job.id);
    this.runningDomains.add(domain);
    void this.worker(job)
      .catch(() => {})
      .finally(() => {
        this.running.delete(job.id);
        this.runningDomains.delete(domain);
        this.lastEnd.set(domain, Date.now());
        this.pump();
      });
  }
}
