import Browserbase from "@browserbasehq/sdk";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { config } from "./config.ts";

export interface BrowserSession {
  page: Page;
  context: BrowserContext;
  sessionUrl: string | null;
  close(): Promise<void>;
}

const VIEWPORT = { width: 1440, height: 900 };

/** A fresh, signed-out browser with a clean profile. */
export async function openBrowser(): Promise<BrowserSession> {
  if (config.browser === "browserbase") {
    if (!config.browserbaseApiKey || !config.browserbaseProjectId) {
      throw new Error("BROWSERBASE_API_KEY and BROWSERBASE_PROJECT_ID are required when BROWSER=browserbase");
    }
    const bb = new Browserbase({ apiKey: config.browserbaseApiKey });
    const session = await bb.sessions.create({
      projectId: config.browserbaseProjectId,
      proxies: config.browserbaseProxy ? [{ type: "browserbase", geolocation: { country: "US" } }] : false,
      browserSettings: {
        // We never solve captchas: a captcha means the site doesn't want automated visitors, and we report "blocked".
        solveCaptchas: false,
        viewport: VIEWPORT,
      },
      userMetadata: { app: "chat-shop-agent" },
    });
    const browser: Browser = await chromium.connectOverCDP(session.connectUrl);
    const context = browser.contexts()[0] ?? (await browser.newContext());
    const page = context.pages()[0] ?? (await context.newPage());
    return {
      page,
      context,
      sessionUrl: `https://www.browserbase.com/sessions/${session.id}`,
      async close() {
        await browser.close().catch(() => {});
      },
    };
  }

  const browser = await chromium.launch({
    headless: config.headless,
    executablePath: config.localChromiumPath || undefined,
  });
  const context = await browser.newContext({ viewport: VIEWPORT, locale: "en-US", timezoneId: "America/Chicago" });
  const page = await context.newPage();
  return { page, context, sessionUrl: null, async close() { await browser.close().catch(() => {}); } };
}
