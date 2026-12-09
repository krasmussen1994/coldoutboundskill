function num(name: string, fallback: number): number {
  const v = process.env[name];
  if (v === undefined || v === "") return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`${name} must be a number, got "${v}"`);
  return n;
}

export const config = {
  port: num("PORT", 8080),
  sharedSecret: process.env.SHARED_SECRET ?? "",
  clayWebhookUrl: process.env.CLAY_WEBHOOK_URL ?? "",
  /** Optional extra header on callbacks, e.g. CALLBACK_HEADER_NAME=x-clay-webhook-auth */
  callbackHeaderName: process.env.CALLBACK_HEADER_NAME ?? "",
  callbackHeaderValue: process.env.CALLBACK_HEADER_VALUE ?? "",

  /** "browserbase" in production; "local" uses a Chromium on this machine (dev only). */
  browser: (process.env.BROWSER ?? (process.env.BROWSERBASE_API_KEY ? "browserbase" : "local")) as
    | "browserbase"
    | "local",
  browserbaseApiKey: process.env.BROWSERBASE_API_KEY ?? "",
  browserbaseProjectId: process.env.BROWSERBASE_PROJECT_ID ?? "",
  /** Residential US proxy via Browserbase. Set to "false" to use Browserbase's datacenter IPs. */
  browserbaseProxy: (process.env.BROWSERBASE_PROXY ?? "true") !== "false",
  localChromiumPath: process.env.CHROMIUM_PATH ?? "",
  headless: (process.env.HEADLESS ?? "true") !== "false",

  anthropicModel: process.env.ANTHROPIC_MODEL ?? "claude-opus-5-5",
  llmEnabled: Boolean(process.env.ANTHROPIC_API_KEY) && process.env.LLM !== "off",

  concurrency: num("CONCURRENCY", 3),
  /** Minimum gap between two runs on the same domain. */
  domainGapMs: num("DOMAIN_GAP_SECONDS", 120) * 1000,
  /** Hard cap on one job, browser time included. */
  jobTimeoutMs: num("JOB_TIMEOUT_SECONDS", 240) * 1000,
  timezone: process.env.RUN_TZ ?? "America/Chicago",

  storage: {
    /** "s3" (works for R2 too) or "local". */
    driver: (process.env.STORAGE_DRIVER ?? (process.env.STORAGE_BUCKET ? "s3" : "local")) as "s3" | "local",
    bucket: process.env.STORAGE_BUCKET ?? "",
    region: process.env.STORAGE_REGION ?? "auto",
    endpoint: process.env.STORAGE_ENDPOINT ?? "",
    accessKeyId: process.env.STORAGE_ACCESS_KEY_ID ?? "",
    secretAccessKey: process.env.STORAGE_SECRET_ACCESS_KEY ?? "",
    /** Public base URL objects are served from, e.g. https://pub-xxxx.r2.dev */
    publicBaseUrl: (process.env.STORAGE_PUBLIC_BASE_URL ?? "").replace(/\/$/, ""),
    localDir: process.env.LOCAL_DATA_DIR ?? "./data",
    /** Base URL of this service, used for local-storage file links. */
    selfBaseUrl: (process.env.PUBLIC_URL ?? `http://localhost:${num("PORT", 8080)}`).replace(/\/$/, ""),
  },

  /** Prices for the cost estimate. Browser and proxy default to 0 because they depend on your Browserbase plan: set them, or estimated_usd only counts LLM tokens. */
  pricing: {
    browserUsdPerMinute: num("PRICE_BROWSER_USD_PER_MIN", 0),
    proxyUsdPerRun: num("PRICE_PROXY_USD_PER_RUN", 0),
    llmInputUsdPerMTok: num("PRICE_LLM_INPUT_USD_PER_MTOK", 4),
    llmOutputUsdPerMTok: num("PRICE_LLM_OUTPUT_USD_PER_MTOK", 20),
  },
};

export type Config = typeof config;
