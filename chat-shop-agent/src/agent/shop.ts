/**
 * One chat-shop run: visit the site like a buyer, find the chat, ask q1 and q2, record what came back.
 *
 * Honesty rules this file enforces:
 * - Reported answers are read from the page's DOM and checked to be verbatim before they're returned.
 *   The only exception is the OCR fallback, which is labelled source:"ocr" and named in error_detail.
 * - The only text ever typed is q1 or q2, checked character for character before pressing send.
 * - Every click passes forbiddenClickReason(); cookie banners only get "reject"/"close".
 * - Consent lines and personal-data fields stop the run before anything is sent.
 */
import type { Frame, Page } from "playwright-core";
import { config } from "../config.ts";
import { openBrowser, type BrowserSession } from "../browser.ts";
import { putPublic } from "../storage.ts";
import type { AnswerEvidence, ShopRequest, ShopResult, ShopStatus } from "../types.ts";
import { clickables, inputValue, linksIn, pageInfo, sel, tagContainer, textInputs, textOf, type Clickable } from "./dom.ts";
import {
  asksForContactDetails, findAvailabilityBanner, findConsentLine, forbiddenClickReason, isCookieDeclineLabel,
  isPersonalDataField, looksBlocked, navLinkRank,
} from "./guards.ts";
import { ocrReply, pickLauncher, type LlmUsage } from "./llm.ts";
import { extractReply, isVerbatimIn, normLine, toLines, waitForStableReply } from "./transcript.ts";
import { CHAT_FRAME_URL, scoreChatInput, scoreLauncher, vendorFromSignals } from "./widgets.ts";

const MAX_PAGES = 4;
const LAUNCHER_WAIT_MS = 8_000;
const OPEN_WAIT_MS = 10_000;
const POLL_MS = 2_000;
const STABLE_MS = 6_000;
const REPLY_CAP_MS = 45_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class Stop extends Error {
  constructor(public status: ShopStatus, public detail: string) { super(detail); }
}
/** The input we typed into turned out not to be a chat (pressing Enter navigated the page). */
class NotAChat extends Error {}

interface ChatHandle {
  frame: Frame;
  inputCsid: string;
  /** null = the whole frame document is the chat (widget iframes). */
  containerCsid: string | null;
}

function fmtRunAt(d: Date, tz: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", timeZoneName: "longOffset" })
      .formatToParts(d).map((p) => [p.type, p.value]),
  );
  const off = (parts.timeZoneName ?? "GMT").replace("GMT", "") || "+00:00";
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}${off}`;
}

export function normalizeDomain(input: string): string {
  return input.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^www\./, "");
}

export class ShopRun {
  readonly req: ShopRequest;
  readonly domain: string;
  readonly jobId: string;
  /** Origin to visit. Always https://{domain} in production; tests point it at a local fixture server. */
  private readonly base: URL;
  private readonly siteHost: string;
  private session: BrowserSession | null = null;
  private startedAt = 0;
  private usage: LlmUsage = { calls: 0, input: 0, output: 0 };
  private visited = new Set<string>();
  private shotN = 0;
  result: ShopResult;

  constructor(jobId: string, req: ShopRequest, opts: { baseUrl?: string } = {}) {
    this.jobId = jobId;
    this.req = req;
    this.domain = normalizeDomain(req.domain);
    this.base = new URL(opts.baseUrl ?? `https://${this.domain}`);
    this.siteHost = this.base.hostname.replace(/^www\./, "");
    this.result = {
      job_id: jobId,
      row_id: req.row_id ?? null,
      domain: this.domain,
      brand: req.brand,
      run_at: fmtRunAt(new Date(), config.timezone),
      entry_path: [],
      chat_found: false,
      chat_vendor_guess: null,
      availability_banner: null,
      q1_answer: null,
      q2_answer: null,
      screenshots: [],
      status: "error",
      evidence: { q1: null, q2: null, transcript: null, page_screenshots: [], pre_send_text: null, session_url: null, notes: [] },
      cost: { browser_seconds: 0, llm_calls: 0, llm_input_tokens: 0, llm_output_tokens: 0, estimated_usd: 0 },
    };
  }

  private note(s: string) { this.result.evidence.notes.push(s); }

  async run(): Promise<ShopResult> {
    const timeout = new Promise<never>((_, rej) =>
      setTimeout(() => rej(new Stop("timeout", `job exceeded ${config.jobTimeoutMs / 1000}s`)), config.jobTimeoutMs).unref(),
    );
    try {
      await Promise.race([this.execute(), timeout]);
    } catch (e) {
      if (e instanceof Stop) {
        this.result.status = e.status;
        this.result.error_detail = [this.result.error_detail, e.detail].filter(Boolean).join(" | ");
      } else {
        this.result.status = "error";
        this.result.error_detail = [this.result.error_detail, `unexpected: ${(e as Error).message}`].filter(Boolean).join(" | ");
      }
    } finally {
      await this.session?.close();
      const secs = this.startedAt ? (Date.now() - this.startedAt) / 1000 : 0;
      const p = config.pricing;
      this.result.cost = {
        browser_seconds: Math.round(secs),
        llm_calls: this.usage.calls,
        llm_input_tokens: this.usage.input,
        llm_output_tokens: this.usage.output,
        estimated_usd: Number(
          ((secs / 60) * p.browserUsdPerMinute + (config.browser === "browserbase" && config.browserbaseProxy ? p.proxyUsdPerRun : 0) +
            (this.usage.input / 1e6) * p.llmInputUsdPerMTok + (this.usage.output / 1e6) * p.llmOutputUsdPerMTok).toFixed(4),
        ),
      };
    }
    return this.result;
  }

  private async execute() {
    this.startedAt = Date.now();
    this.session = await openBrowser();
    this.result.evidence.session_url = this.session.sessionUrl;
    const page = this.session.page;
    page.setDefaultTimeout(15_000);

    const home = new URL("./", this.base).href;
    const homeLinks = await this.visit(page, home);
    let chat = await this.findChat(page);

    if (!chat) {
      const pricingLinks = await this.visit(page, new URL("./pricing", this.base).href);
      chat = await this.findChat(page);
      let lastLinks = pricingLinks;
      while (!chat && this.result.entry_path.length < MAX_PAGES) {
        const next = this.pickNavLink([...lastLinks, ...homeLinks]);
        let url: string;
        if (next) {
          url = next.href;
          this.note(`followed "${next.text}" link to ${next.href}`);
        } else if (!this.visited.has(this.key(new URL("./contact", this.base).href))) {
          url = new URL("./contact", this.base).href;
          this.note("no Contact/Help/Support link found on the site; tried /contact directly");
        } else break;
        lastLinks = await this.visit(page, url);
        chat = await this.findChat(page);
      }
    }

    if (!chat) {
      this.result.status = "no_chat";
      this.result.error_detail = `no chat launcher or chat input found on ${this.result.entry_path.length} page(s): ${this.result.entry_path.join(", ")}`;
      return;
    }

    this.result.chat_found = true;
    await this.converse(page, chat);
  }

  // ---------- navigation ----------

  private key(url: string): string {
    try { const u = new URL(url); return `${u.hostname.replace(/^www\./, "")}${u.pathname.replace(/\/$/, "")}`; } catch { return url; }
  }

  private display(url: string): string {
    try {
      const u = new URL(url);
      return u.hostname.replace(/^www\./, "") === this.siteHost ? u.pathname || "/" : `${u.origin}${u.pathname}`;
    } catch { return url; }
  }

  private sameSite(href: string): boolean {
    try { const h = new URL(href).hostname.replace(/^www\./, ""); return h === this.siteHost || h.endsWith(`.${this.siteHost}`); } catch { return false; }
  }

  private pickNavLink(links: { text: string; href: string }[]): { text: string; href: string } | null {
    let best: { text: string; href: string; rank: number } | null = null;
    for (const l of links) {
      if (!l.href || !/^https?:/i.test(l.href) || !this.sameSite(l.href)) continue;
      if (this.visited.has(this.key(l.href))) continue;
      const labels = l.text.split(" | ");
      const rank = Math.min(...labels.map(navLinkRank));
      if (rank === Infinity) continue;
      if (forbiddenClickReason(l.text, l.href)) continue;
      if (!best || rank < best.rank) best = { ...l, rank };
    }
    return best;
  }

  /** Loads a page, checks for blocks, handles cookies, screenshots it. Returns the page's links. */
  private async visit(page: Page, url: string): Promise<{ text: string; href: string }[]> {
    if (this.result.entry_path.length >= MAX_PAGES) return [];
    this.visited.add(this.key(url));
    this.result.entry_path.push(this.display(url));
    let status: number | null = null;
    try {
      const resp = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
      status = resp?.status() ?? null;
      await page.waitForLoadState("load", { timeout: 10_000 }).catch(() => {});
    } catch (e) {
      if (this.result.entry_path.length === 1) throw new Stop("error", `could not load ${url}: ${(e as Error).message.split("\n")[0]}`);
      this.note(`could not load ${url}: ${(e as Error).message.split("\n")[0]}`);
      return [];
    }
    this.visited.add(this.key(page.url()));
    if (this.key(page.url()) !== this.key(url)) this.note(`${this.display(url)} redirected to ${page.url()}`);
    if (status && status >= 400) this.note(`${this.display(url)} returned HTTP ${status}`);

    const info = await pageInfo(page.mainFrame());
    const blocked = looksBlocked(info.title, info.text, status);
    if (blocked) {
      await this.pageShot(page, url);
      throw new Stop("blocked", `${this.display(url)}: ${blocked}`);
    }

    // Nudge lazy-loaded widgets the way a person scrolling would.
    await page.mouse.move(720, 450).catch(() => {});
    await page.mouse.wheel(0, 500).catch(() => {});
    await sleep(600);
    await page.mouse.wheel(0, -500).catch(() => {});

    await this.handleCookies(page);
    const banner = findAvailabilityBanner(info.text);
    if (banner && !this.result.availability_banner) this.result.availability_banner = banner;
    await this.pageShot(page, url);
    return info.links;
  }

  private async pageShot(page: Page, url: string) {
    try {
      const buf = await page.screenshot({ fullPage: false });
      const shot = await putPublic(`${this.jobId}/page-${++this.shotN}.png`, buf, "image/png");
      this.result.evidence.page_screenshots.push({ url: page.url() || url, screenshot: shot });
    } catch (e) {
      this.result.evidence.page_screenshots.push({ url: page.url() || url, screenshot: null });
      this.note(`page screenshot failed: ${(e as Error).message}`);
    }
  }

  private cookiesHandled = new Set<string>();
  private async handleCookies(page: Page, quiet = false) {
    if (this.cookiesHandled.has(this.key(page.url()))) return;
    const KNOWN = [
      "#onetrust-reject-all-handler", "#CybotCookiebotDialogBodyButtonDecline", ".osano-cm-denyAll", "#truste-consent-required",
      '[data-testid="uc-deny-all-button"]', "#didomi-notice-disagree-button", ".cky-btn-reject", "#wt-cli-reject-btn", ".cmplz-deny",
      'button[data-cookiefirst-action="reject"]', "#hs-eu-decline-button", ".iubenda-cs-reject-btn",
    ];
    if (!quiet) await sleep(1200); // banners usually animate in
    for (const frame of page.frames()) {
      for (const s of KNOWN) {
        const loc = frame.locator(s).first();
        if (await loc.isVisible().catch(() => false)) {
          const label = ((await loc.innerText().catch(() => "")) || s).trim();
          if (/accept|allow|agree/i.test(label)) continue;
          await loc.click({ timeout: 3000 }).catch(() => {});
          this.note(`cookie banner: clicked "${label}"`);
          this.cookiesHandled.add(this.key(page.url()));
          await sleep(500);
          return;
        }
      }
    }
    for (const frame of page.frames()) {
      let items: Clickable[] = [];
      try { items = await clickables(frame); } catch { continue; }
      const isConsentFrame = /consent|cookie|onetrust|truste|cmp|privacy/i.test(frame.url());
      const decline = items.find(
        (c) => (c.inCookieBanner || isConsentFrame) && c.label.split(" | ").some(isCookieDeclineLabel) && !forbiddenClickReason(c.label.replace(/close|dismiss/gi, ""), null),
      );
      if (decline) {
        await frame.locator(sel(decline.csid)).first().click({ timeout: 3000 }).catch(() => {});
        this.note(`cookie banner: clicked "${decline.label}"`);
        this.cookiesHandled.add(this.key(page.url()));
        await sleep(500);
        return;
      }
      if (items.some((c) => c.inCookieBanner) && !quiet) {
        this.note("cookie banner present with no reject/close option; left it open (never clicked accept)");
        return;
      }
    }
  }

  // ---------- finding the chat ----------

  private vendorSignals(page: Page, scripts: string[]): string[] {
    return [...scripts, ...page.frames().map((f) => `${f.url()} ${f.name()}`)];
  }

  private async findChat(page: Page): Promise<ChatHandle | null> {
    const deadline = Date.now() + LAUNCHER_WAIT_MS;
    let lastCandidates: { frame: Frame; c: Clickable; score: number }[] = [];
    let cookieChecks = 0;
    while (true) {
      if (cookieChecks++ % 3 === 2) await this.handleCookies(page, true);
      const info = await pageInfo(page.mainFrame()).catch(() => null);
      const signals = this.vendorSignals(page, info?.scriptSrcs ?? []);
      const vendor = vendorFromSignals(signals);
      const viewport = info?.viewport ?? { w: 1440, h: 900 };

      // 1) A chat input already on screen (inline "Ask me anything" boxes, open messengers).
      const input = await this.bestChatInput(page, 5);
      if (input) {
        this.result.chat_vendor_guess = vendor ?? "custom";
        return this.handleFromInput(input.frame, input.csid);
      }

      // 2) A launcher to click.
      lastCandidates = [];
      for (const frame of page.frames()) {
        let items: Clickable[] = [];
        try { items = await clickables(frame); } catch { continue; }
        for (const c of items) {
          let { score } = scoreLauncher(c, frame === page.mainFrame() ? "" : frame.url(), viewport);
          const bottomCorner = c.fixed && c.rect.y > viewport.h * 0.6;
          if (vendor && bottomCorner) score += 2;
          if (score > 0) lastCandidates.push({ frame, c, score });
        }
      }
      lastCandidates.sort((a, b) => b.score - a.score);
      const top = lastCandidates.find((x) => x.score >= 5 && !forbiddenClickReason(x.c.label, x.c.href));
      if (top) {
        const opened = await this.openLauncher(page, top.frame, top.c, `heuristic score ${top.score}`);
        if (opened) { this.result.chat_vendor_guess = vendorFromSignals(this.vendorSignals(page, info?.scriptSrcs ?? [])) ?? "custom"; return opened; }
        lastCandidates = lastCandidates.filter((x) => x !== top);
      }
      if (Date.now() >= deadline) break;
      await sleep(1000);
    }

    // 3) Ask the model to point at a launcher among the elements we listed. We still apply every guard.
    if (config.llmEnabled && lastCandidates.length) {
      const pool = lastCandidates.slice(0, 30);
      const shot = await page.screenshot().catch(() => null);
      if (shot) {
        const pick = await pickLauncher(this.usage, shot, pool.map((x, i) => ({
          index: i, label: x.c.label, tag: x.c.tag, fixed: x.c.fixed, rect: x.c.rect, frame: x.frame === page.mainFrame() ? "" : x.frame.url().slice(0, 80),
        }))).catch((e) => { this.note(`launcher model call failed: ${(e as Error).message}`); return null; });
        const chosen = pick && pick.index !== null ? pool[pick.index] : undefined;
        if (chosen && !forbiddenClickReason(chosen.c.label, chosen.c.href)) {
          const opened = await this.openLauncher(page, chosen.frame, chosen.c, `model pick: ${pick!.reason}`);
          if (opened) {
            const info = await pageInfo(page.mainFrame()).catch(() => null);
            this.result.chat_vendor_guess = vendorFromSignals(this.vendorSignals(page, info?.scriptSrcs ?? [])) ?? "custom";
            return opened;
          }
        }
      }
    }
    return null;
  }

  private async bestChatInput(page: Page, minScore: number, exclude?: Set<string>): Promise<{ frame: Frame; csid: string; score: number } | null> {
    let best: { frame: Frame; csid: string; score: number } | null = null;
    for (const frame of page.frames()) {
      let inputs: Awaited<ReturnType<typeof textInputs>> = [];
      try { inputs = await textInputs(frame); } catch { continue; }
      for (const i of inputs) {
        // Inputs that existed before the launcher click are usually site forms, except inside a known
        // chat-vendor frame, where the box is often visible in the collapsed widget already.
        if (exclude?.has(`${frame.url()}#${i.csid}`) && !(frame !== page.mainFrame() && CHAT_FRAME_URL.test(frame.url()))) continue;
        if (isPersonalDataField(i)) continue;
        const s = scoreChatInput(i, frame.url(), frame === page.mainFrame());
        if (s >= minScore && (!best || s > best.score)) best = { frame, csid: i.csid, score: s };
      }
    }
    return best;
  }

  /** Personal-data fields visible inside chat frames or floating containers: the chat wants details first. */
  private async personalFieldsInChat(page: Page): Promise<string[]> {
    const found: string[] = [];
    for (const frame of page.frames()) {
      const isChatFrame = frame !== page.mainFrame() && CHAT_FRAME_URL.test(frame.url());
      let inputs: Awaited<ReturnType<typeof textInputs>> = [];
      try { inputs = await textInputs(frame); } catch { continue; }
      for (const i of inputs) if ((isChatFrame || i.fixed) && isPersonalDataField(i)) found.push(i.placeholder || i.label || i.name || i.type);
    }
    return found;
  }

  private async handleFromInput(frame: Frame, inputCsid: string): Promise<ChatHandle> {
    const isMain = frame === frame.page().mainFrame();
    const containerCsid = isMain ? await tagContainer(frame, inputCsid) : null;
    return { frame, inputCsid, containerCsid };
  }

  private async openLauncher(page: Page, frame: Frame, c: Clickable, why: string): Promise<ChatHandle | null> {
    const before = new Set<string>();
    for (const f of page.frames()) {
      try { for (const i of await textInputs(f)) before.add(`${f.url()}#${i.csid}`); } catch { /* frame gone */ }
    }
    const pagesBefore = page.context().pages().length;
    const urlBefore = page.url();
    await frame.locator(sel(c.csid)).first().click({ timeout: 5000 }).catch(() => {});
    this.note(`clicked launcher "${c.label || "(unlabeled)"}" (${why})`);

    // A launcher that opens a new tab or navigates is a link, not a chat. Go back and keep looking.
    if (page.context().pages().length > pagesBefore) {
      const extra = page.context().pages().slice(pagesBefore);
      for (const p of extra) await p.close().catch(() => {});
      this.note("that click opened a new tab; closed it");
      return null;
    }
    if (this.key(page.url()) !== this.key(urlBefore)) {
      this.note(`that click navigated to ${page.url()}; not a chat launcher`);
      await page.goBack({ timeout: 15_000 }).catch(() => {});
      return null;
    }

    const deadline = Date.now() + OPEN_WAIT_MS;
    let pressedStart = 0;
    let reclicks = 0;
    let tick = 0;
    while (Date.now() < deadline) {
      await sleep(1000);
      tick++;
      // Widgets whose script hadn't finished loading ignore the first click. Same element, already vetted.
      if ((tick === 4 || tick === 7) && reclicks < 2 && pressedStart === 0) {
        const loc = frame.locator(sel(c.csid)).first();
        if (await loc.isVisible().catch(() => false)) {
          await loc.click({ timeout: 3000 }).catch(() => {});
          reclicks++;
          this.note("chat hadn't opened; clicked the launcher again");
        }
      }
      const input = await this.bestChatInput(page, 3, before);
      if (input) return this.handleFromInput(input.frame, input.csid);

      const personal = await this.personalFieldsInChat(page);
      if (personal.length) {
        await this.gateShot(page);
        throw new Stop("email_gate", `chat asks for personal details before it will talk (fields: ${personal.slice(0, 4).join(", ")})`);
      }

      // Messenger home screens: "Send us a message", "Ask a question", "Start a conversation"...
      if (pressedStart < 2) {
        const START = /^(send us a message|new (conversation|chat|message)|start (a |the )?(new )?(conversation|chat)|ask (a question|ai|us)|chat (now|with (us|ai|an? \w+))|message us|get help|ask)$/i;
        for (const f of page.frames()) {
          if (f === page.mainFrame() && !(await this.anyFixedNew(f))) continue;
          let items: Clickable[] = [];
          try { items = await clickables(f); } catch { continue; }
          const btn = items.find((x) => x.label.split(" | ").some((l) => START.test(normLine(l))) && !forbiddenClickReason(x.label, x.href));
          if (btn) {
            await f.locator(sel(btn.csid)).first().click({ timeout: 4000 }).catch(() => {});
            this.note(`clicked "${btn.label}" inside the chat`);
            pressedStart++;
            break;
          }
        }
      }
    }
    // Opened something but no free-text box: a buttons-only bot or a closed chat. Record what we saw.
    for (const f of page.frames()) {
      const ins = await textInputs(f).catch(() => []);
      if (ins.length) this.note(`inputs in ${f === page.mainFrame() ? "page" : f.url().slice(0, 80)}: ${ins.map((i) => `${i.tag}[${i.placeholder || i.name || i.type}] score=${scoreChatInput(i, f.url(), f === page.mainFrame())}${isPersonalDataField(i) ? " personal" : ""}${before.has(`${f.url()}#${i.csid}`) ? " pre-existing" : ""}`).join("; ")}`);
    }
    const chatText = await this.anyChatText(page);
    if (chatText) {
      this.result.evidence.pre_send_text = chatText.slice(0, 4000);
      const banner = findAvailabilityBanner(chatText);
      if (banner) this.result.availability_banner = banner;
      await this.gateShot(page);
      throw new Stop("error", banner
        ? `chat opened but shows "${banner}" and has no text box to type in`
        : "chat opened but offers no free-text box (buttons-only menu); nothing was sent");
    }
    this.note("launcher click didn't open anything we could type into");
    return null;
  }

  private async anyFixedNew(frame: Frame): Promise<boolean> {
    try { return (await textInputs(frame)).some((i) => i.fixed) || (await clickables(frame)).some((c) => c.fixed); } catch { return false; }
  }

  private async anyChatText(page: Page): Promise<string | null> {
    for (const f of page.frames()) {
      if (f !== page.mainFrame() && CHAT_FRAME_URL.test(f.url())) {
        const t = await textOf(f, null).catch(() => "");
        if (t.trim()) return t;
      }
    }
    return null;
  }

  private async gateShot(page: Page) {
    try {
      const url = await putPublic(`${this.jobId}/gate.png`, await page.screenshot(), "image/png");
      this.result.screenshots.push(url);
    } catch { /* evidence is best-effort */ }
  }

  // ---------- the conversation ----------

  private async chatText(h: ChatHandle): Promise<string> {
    if (h.frame.isDetached()) return "";
    return textOf(h.frame, h.containerCsid).catch(() => "");
  }

  /** Re-find the input after a re-render (React widgets often replace the element). */
  private async refreshInput(page: Page, h: ChatHandle): Promise<ChatHandle | null> {
    if (!h.frame.isDetached()) {
      const v = await h.frame.locator(sel(h.inputCsid)).count().catch(() => 0);
      if (v > 0) return h;
      let inputs: Awaited<ReturnType<typeof textInputs>> = [];
      try { inputs = await textInputs(h.frame); } catch { /* fallthrough */ }
      const best = inputs
        .filter((i) => !isPersonalDataField(i))
        .map((i) => ({ i, s: scoreChatInput(i, h.frame.url(), h.frame === page.mainFrame()) }))
        .sort((a, b) => b.s - a.s)[0];
      if (best && best.s >= 2) return { ...h, inputCsid: best.i.csid };
    }
    const again = await this.bestChatInput(page, 3);
    return again ? this.handleFromInput(again.frame, again.csid) : null;
  }

  private async converse(page: Page, chat: ChatHandle) {
    const pre = await this.chatText(chat);
    this.result.evidence.pre_send_text = pre.slice(0, 4000) || null;

    const banner = findAvailabilityBanner(pre);
    if (banner) this.result.availability_banner = banner;

    const consent = findConsentLine(pre);
    if (consent) {
      await this.panelShot(page, chat, "consent");
      throw new Stop("consent_gate", `widget says: "${consent}"`);
    }
    const personal = await this.personalFieldsInChat(page);
    if (personal.length) {
      await this.panelShot(page, chat, "gate");
      throw new Stop("email_gate", `chat asks for personal details before it will talk (fields: ${personal.slice(0, 4).join(", ")})`);
    }

    const q1 = await this.ask(page, chat, this.req.q1, "q1");
    this.result.evidence.q1 = q1.evidence;
    this.result.q1_answer = q1.evidence.answer;
    if (q1.evidence.screenshot) this.result.screenshots.push(q1.evidence.screenshot);

    let h2 = await this.refreshInput(page, q1.handle);
    const personalAfter = await this.personalFieldsInChat(page);
    if (personalAfter.length && (!h2 || (q1.evidence.answer && asksForContactDetails(q1.evidence.answer)))) {
      this.result.evidence.transcript = await this.chatText(q1.handle);
      throw new Stop("email_gate", `after q1 the chat asked for personal details (fields: ${personalAfter.slice(0, 4).join(", ")}); q2 not sent`);
    }
    if (!h2) {
      this.result.evidence.transcript = await this.chatText(q1.handle);
      throw new Stop("error", "after q1 the chat no longer had a text box; q2 not sent");
    }

    const q2 = await this.ask(page, h2, this.req.q2, "q2");
    this.result.evidence.q2 = q2.evidence;
    this.result.q2_answer = q2.evidence.answer;
    if (q2.evidence.screenshot) this.result.screenshots.push(q2.evidence.screenshot);
    this.result.evidence.transcript = (await this.chatText(q2.handle)) || null;

    const problems: string[] = [];
    for (const [k, ev] of [["q1", q1.evidence], ["q2", q2.evidence]] as const) {
      if (ev.source === "ocr") problems.push(`${k} answer read by OCR from the screenshot (not from page text); check it against the screenshot`);
      if (ev.answer === null) problems.push(`${k}: no reply captured within ${REPLY_CAP_MS / 1000}s`);
      if (ev.hit_wait_cap && ev.answer) problems.push(`${k}: reply was still changing at the ${REPLY_CAP_MS / 1000}s cap; text may be incomplete`);
    }
    if (q1.evidence.answer === null && q2.evidence.answer === null) {
      this.result.status = "error";
      this.result.error_detail = problems.join(" | ");
      return;
    }
    this.result.status = "ok";
    if (problems.length) this.result.error_detail = problems.join(" | ");
  }

  private async ask(page: Page, handle: ChatHandle, question: string, tag: "q1" | "q2"): Promise<{ evidence: AnswerEvidence; handle: ChatHandle }> {
    // Hard limit: the only strings that may ever be typed.
    if (question !== this.req.q1 && question !== this.req.q2) throw new Error("refusing to type text that isn't q1 or q2");

    let h = (await this.refreshInput(page, handle)) ?? handle;
    const pre = await this.chatText(h);
    const preLinks = new Set((await linksIn(h.frame, h.containerCsid).catch(() => [])).map((l) => `${l.text}|${l.href}`));

    const input = h.frame.locator(sel(h.inputCsid)).first();
    await input.click({ timeout: 5000 });
    await input.fill("").catch(() => {});
    await input.pressSequentially(question, { delay: 8 });
    let typed = normLine(await inputValue(h.frame, h.inputCsid));
    if (typed !== normLine(question)) {
      await input.fill(question).catch(() => {});
      typed = normLine(await inputValue(h.frame, h.inputCsid));
    }
    if (typed !== normLine(question)) {
      await input.fill("").catch(() => {});
      throw new Stop("error", `${tag}: the text box did not hold the question exactly as given (it showed "${typed.slice(0, 80)}"); nothing was sent`);
    }

    const urlBefore = page.url();
    await input.press("Enter");
    await sleep(2500);
    if (this.key(page.url()) !== this.key(urlBefore)) {
      throw new Stop("error", `${tag}: pressing Enter navigated to ${page.url()}, so the box was a site search, not a chat`);
    }
    const echoed = toLines(await this.chatText(h)).some((l) => l.includes(normLine(question).slice(0, 60)));
    const stillTyped = normLine(await inputValue(h.frame, h.inputCsid).catch(() => "")) === normLine(question);
    if (!echoed && stillTyped) {
      const p = h.containerCsid ? `${sel(h.containerCsid)} ` : "";
      const sendBtn = h.frame
        .locator([`button[aria-label*="send" i]`, `button[title*="send" i]`, `button[type="submit"]`, `[data-testid*="send" i]`].map((s) => p + s).join(", "))
        .first();
      const label = (await sendBtn.getAttribute("aria-label").catch(() => null)) ?? (await sendBtn.innerText().catch(() => "")) ?? "";
      if ((await sendBtn.count()) > 0 && !forbiddenClickReason(label)) {
        await sendBtn.click({ timeout: 3000 }).catch(() => {});
        this.note(`${tag}: Enter didn't send; clicked the send button`);
      }
    }

    const waited = await waitForStableReply(
      async () => {
        if (h.frame.isDetached()) {
          const re = await this.refreshInput(page, h);
          if (re) h = re;
        }
        return extractReply(pre, await this.chatText(h), question).reply;
      },
      { intervalMs: POLL_MS, stableMs: STABLE_MS, capMs: REPLY_CAP_MS },
    );

    const post = await this.chatText(h);
    const raw = extractReply(pre, post, question).raw;
    let answer = waited.text;
    let source: AnswerEvidence["source"] = answer ? "dom" : "none";
    if (answer && !isVerbatimIn(answer, post)) {
      // The reply changed between our last poll and now. Re-extract from the final text rather than report stale words.
      const again = extractReply(pre, post, question).reply;
      answer = again && isVerbatimIn(again, post) ? again : null;
      source = answer ? "dom" : "none";
      this.note(`${tag}: reply text changed after it looked settled; re-read from the final page text`);
    }

    const shotBuf = await this.panelShot(page, h, tag);
    if (!answer && shotBuf) {
      const ocr = await ocrReply(this.usage, shotBuf.buf, question).catch(() => null);
      if (ocr) { answer = ocr; source = "ocr"; }
    }

    const postLinks = await linksIn(h.frame, h.containerCsid).catch(() => []);
    const newLinks = postLinks.filter((l) => !preLinks.has(`${l.text}|${l.href}`));

    return {
      handle: h,
      evidence: {
        question,
        answer,
        source,
        raw_reply: raw,
        screenshot: shotBuf?.url ?? null,
        reply_seconds: answer ? Math.round(waited.elapsedMs / 1000) : null,
        hit_wait_cap: waited.hitCap,
        reply_links: newLinks,
      },
    };
  }

  /** Screenshot of the chat panel: the widget iframe, or the container element for inline chats. */
  private async panelShot(page: Page, h: ChatHandle, name: string): Promise<{ buf: Buffer; url: string } | null> {
    let buf: Buffer | null = null;
    try {
      if (h.containerCsid && !h.frame.isDetached()) {
        buf = await h.frame.locator(sel(h.containerCsid)).first().screenshot({ timeout: 5000 });
      } else if (h.frame !== page.mainFrame() && !h.frame.isDetached()) {
        const el = await h.frame.frameElement();
        buf = await el.screenshot({ timeout: 5000 });
      }
    } catch (e) {
      this.note(`${name}: panel screenshot failed (${(e as Error).message.split("\n")[0]}); used the full viewport`);
    }
    try {
      buf ??= await page.screenshot();
      const url = await putPublic(`${this.jobId}/${name}.png`, buf, "image/png");
      if (name === "consent" || name === "gate") this.result.screenshots.push(url);
      return { buf, url };
    } catch (e) {
      this.note(`${name}: screenshot upload failed (${(e as Error).message})`);
      return null;
    }
  }
}
