# Chat Shop Agent

A small hosted service that visits a company's website the way a buyer would, finds its chat widget, asks it two fixed questions, and records the answers word for word with screenshots. Clay calls it once per domain and gets the result back on a webhook.

This is the one step of the 1mind "competitor chat shop" play that Clay can't do itself. Picking the competitor, judging the answers, writing the emails and QA all stay in Clay.

## How it stays honest

Everything we report may be quoted back to a prospect, so the agent is built to report only what it saw.

- **Answers come from the page, not from a model.** The reply is cut out of the chat's own text (the DOM, including iframes and shadow DOM). Before a reply is returned, code checks that every line of it is on the page. Lines are only ever removed (speaker labels like "Acme Assistant", timestamps, "Powered by…" footers), never reworded. The uncut text is kept in `evidence.qN.raw_reply`.
- **The model never writes answer text, with one labelled exception.** Claude is used for two things only: pointing at a chat launcher when the built-in rules can't find one, and reading a reply off the screenshot when a widget draws its text in a way the page doesn't expose. The second case is marked `source: "ocr"` and named in `error_detail`. Treat those rows as "check the screenshot before quoting".
- **`reply_links`** lists links and buttons that appeared in the chat after we sent the question (e.g. a "Book a demo" button in the reply, but also widget buttons like "View thread list"). They are recorded, never clicked.
- **The hard limits are code, not prompts.** The only strings that can be typed are `q1` and `q2`, and the text box is checked character for character before Enter is pressed. Every click goes through a blocklist (accept, book, demo, schedule, calendar, Chili Piper/Calendly, sign up, log in, submit…). Cookie banners only get "reject", "necessary only" or "close". If the widget shows a consent line or asks for an email, name or phone, the run stops before anything is sent.
- **Failures are reported as failures.** A site that blocks the browser comes back `blocked`, not `no_chat`. A bot that never answers comes back with `null` answers and "no reply captured within 45s", plus the screenshot. If pressing Enter navigates the page (a help-center search box that looks like a chat), the run says so and reports no answer.
- **Proof travels with every result:** a screenshot of the chat after each reply, a screenshot of every page visited (so a `no_chat` can be checked), the full transcript, the text the widget showed before we typed, and the Browserbase session replay link.

## API

All endpoints except `/health` need the header `x-shop-secret: <SHARED_SECRET>`.

### `POST /shop`

```json
{
  "domain": "churnzero.com",
  "brand": "ChurnZero",
  "q1": "I'm deciding between ChurnZero and Gainsight for our 15-person CS team. Why should I pick ChurnZero?",
  "q2": "Roughly what would this cost for a 15-person CS team, and can I talk to someone in sales?",
  "callback_url": "optional, overrides CLAY_WEBHOOK_URL",
  "row_id": "Clay row id, echoed back"
}
```

Returns `202 {"job_id": "...", "queued_until": null}` right away. A run takes about 20 seconds to 2.5 minutes. When it finishes, the result is POSTed to the callback URL (3 delivery attempts; the website itself is never retried).

### Callback body (also `GET /jobs/:id`)

The brief's fields, plus `evidence` and `cost`. Values below are from the real ChurnZero test run, shortened:

```json
{
  "job_id": "…",
  "row_id": "…",
  "domain": "churnzero.com",
  "brand": "ChurnZero",
  "run_at": "2026-12-09T16:03:32-06:00",
  "entry_path": ["/"],
  "chat_found": true,
  "chat_vendor_guess": "hubspot",
  "availability_banner": null,
  "q1_answer": "Consider ChurnZero if your priority is scaling customer coverage …",
  "q2_answer": "Pricing: ChurnZero does not publish standard rates; …",
  "screenshots": ["https://…/q1.png", "https://…/q2.png"],
  "status": "ok",
  "error_detail": "only present when something needs saying",
  "evidence": {
    "q1": { "question": "…", "answer": "…", "source": "dom", "raw_reply": "ChurnZero Assistant\n…\n04:03 PM", "screenshot": "…", "reply_seconds": 10, "hit_wait_cap": false, "reply_links": [{ "text": "View thread list, 0 unread threads", "href": null }] },
    "q2": { "…": "…" },
    "transcript": "full chat text after q2",
    "page_screenshots": [{ "url": "https://churnzero.com/", "screenshot": "…" }],
    "pre_send_text": "what the widget showed before we typed",
    "session_url": "https://www.browserbase.com/sessions/…",
    "notes": ["clicked launcher \"Open live chat | Ask me anything…\" (heuristic score 6)"]
  },
  "cost": { "browser_seconds": 46, "llm_calls": 0, "llm_input_tokens": 0, "llm_output_tokens": 0, "estimated_usd": 0 }
}
```

`status` is one of:

| status | meaning |
|---|---|
| `ok` | At least one question got a reply. Check `error_detail` for partial problems (e.g. q2 got no reply). |
| `no_chat` | No chat on up to 4 pages: `/`, `/pricing`, then the site's own Contact / Get in touch / Help / Support links. |
| `email_gate` | The chat wanted personal details before talking (or after q1). Nothing was typed. |
| `consent_gate` | The widget said that messaging means agreeing to terms. Nothing was sent. The exact line is in `error_detail`. |
| `blocked` | The site served a bot check, a captcha or a 403/429. We don't solve captchas. |
| `timeout` | The run went over `JOB_TIMEOUT_SECONDS` (default 240). |
| `error` | Anything else: chat opened but offered only buttons, no reply to either question, the box was a site search, etc. `error_detail` says which. |

### `GET /autocomplete?brand=Wix`

Calls Google's `"{brand} vs"` autocomplete and returns each suggestion with its rank, the prefix stripped, and `reversed: true` when Google returned "X vs Brand". Cached 24 hours, one request per second at most.

It does **not** decide which suggestion is a real competitor. Google returns things like "healthie vs **healthier**" and "netlify vs **github**". Make that call in a Clay AI column, where you can see and fix it.

### `GET /health`

Shows the browser mode, whether the LLM is on, the storage driver, and the queue size.

## Run it locally

```bash
cd chat-shop-agent
npm install
cp .env.example .env   # fill in what you have
set -a; source .env; set +a
npm start
```

Without Browserbase keys it uses a local Chromium. Set `CHROMIUM_PATH` if Playwright can't find one. Local mode is for development only: most sites block datacenter IPs (see test results below).

Tests:

```bash
npm test                                    # unit tests: guards, transcript cutting, queue, autocomplete parsing
CHROMIUM_PATH=/path/to/chrome npm run test:e2e   # 7 end-to-end runs against fake sites in test/fixtures
npx tsx scripts/acceptance.ts               # the brief's 4 real sites (be gentle: each run visits them)
npx tsx scripts/probe.ts https://site.com   # debug: what inputs/launchers the agent can see on a page
```

The end-to-end fixtures check the rules directly. The fake bots log every message they receive and every button pressed, and the tests assert that only q1/q2 were ever sent and that "Accept all", "Book a meeting" and form submit buttons were never clicked.

## Deploy (Railway or Render)

One service from the `chat-shop-agent/` folder, built from its `Dockerfile`. The container needs no browser, since Chrome runs on Browserbase.

1. Create the service and point it at this repo, root directory `chat-shop-agent`.
2. Set the env vars from `.env.example`. You need at least `SHARED_SECRET`, `CLAY_WEBHOOK_URL`, `BROWSERBASE_API_KEY`, `BROWSERBASE_PROJECT_ID` and the `STORAGE_*` group.
3. Health check path: `/health`.
4. Keep it on **one instance**. The queue and the per-domain 2-minute spacing live in memory, and two instances could visit the same site at once. A restart drops queued and running jobs, so their rows never get a callback. In Clay, re-send rows that have had no result for 15 minutes.

Screenshots: make an R2 bucket with public access turned on (or an S3 bucket with a public-read policy), and set `STORAGE_PUBLIC_BASE_URL` to its public URL.

## Wiring it into Clay

Two tables.

**1. Accounts table** (one row per target account), after the competitor column:

- **Formula column `q1`**: `I'm deciding between {{Brand}} and {{Competitor}} for our {{Team size}}-person team. Why should I pick {{Brand}}?`
- **Formula column `q2`**: the pricing and sales question.
- **HTTP API column "Chat shop"**:
  - Method `POST`, URL `https://<your-service>/shop`
  - Header `x-shop-secret: <SHARED_SECRET>`
  - Body:
    ```json
    { "domain": "{{Domain}}", "brand": "{{Brand}}", "q1": "{{q1}}", "q2": "{{q2}}", "row_id": "{{Account ID}}" }
    ```
  - Only run if `Competitor` is not empty. This column only gets the `job_id` back, because a run takes longer than Clay waits.

`row_id` can be any column that's unique per row. The sheet's Salesforce Account ID (`001cx…`) works well.

**2. Results table**: create a new table from **Webhook** in Clay, copy its URL into `CLAY_WEBHOOK_URL`, and each finished run lands there as one row. Clay splits the JSON into columns (`row_id`, `status`, `q1_answer`, `screenshots`…).

**3. Join them**: in the Accounts table, add a **Lookup** column on the Results table where `row_id` = `Account ID`, and pull `status`, `q1_answer`, `q2_answer`, `screenshots`, `error_detail`, `evidence.q1.source` and `evidence.q2.source`.

**QA gate before any email uses an answer:**
- `status` = `ok`
- `evidence.qN.source` = `dom` (send `ocr` rows to a human, who checks the screenshot)
- `error_detail` doesn't mention "still changing" (the reply may have been cut off at 45s)
- Quote from `q1_answer` / `q2_answer` only. Don't paraphrase a bot's words inside quotation marks.

## Cost per run

What a run uses:

- **Browser time**: `cost.browser_seconds`, measured per run (from opening the session to closing it).
- **Proxy**: Browserbase's residential proxy is billed on data transferred, which depends on how heavy the site is.
- **LLM**: `cost.llm_*` tokens. These are zero whenever the built-in rules find the chat, which was every real-site run in testing.

Measured in this repo's test runs (local Chromium from a datacenter IP, no LLM key, Dec 9 2026):

| site | result | browser seconds | LLM calls |
|---|---|---|---|
| churnzero.com | `ok`: both answers captured | 46 | 0 |
| squarespace.com | `consent_gate` at support.squarespace.com, 4 pages | 44 | 0 |
| wix.com | reached the AI support chatbot on page 4; the bot never replied to either question (`error`) | 141 | 0 |
| gainsight.com | `blocked`: Cloudflare 429 on `/pricing` from the datacenter IP | 17 | 0 |

So expect roughly **1 browser minute per site**, with a worst case of about 2.5 minutes when a bot never replies. To turn minutes into dollars, set `PRICE_BROWSER_USD_PER_MIN` and `PRICE_PROXY_USD_PER_RUN` from your Browserbase plan, and `estimated_usd` will include them. These default to 0 because they depend on the plan, and I didn't want to put a made-up rate in the result. When the LLM fallback does run, it's one Claude Opus 5.5 call with a screenshot and the list of candidate elements: roughly 3,000 to 5,000 input tokens at low effort, so about 1 to 3 cents at $4/$20 per million tokens. Re-measure with your real keys by running `scripts/acceptance.ts` on Browserbase and reading `cost`.

## Not verified yet

- **Browserbase itself.** No Browserbase key was available while building this. The connection code follows the SDK's types (`sessions.create` with a US residential proxy, `connectOverCDP`), but no real Browserbase session has been opened. Run `scripts/acceptance.ts` with the keys set before trusting it.
- **The LLM paths** (launcher pick and OCR) compile against the SDK but haven't run against the API, for the same reason.
- **Gainsight `no_chat`.** It blocked the datacenter IP, so the expected `no_chat` with three pages couldn't be confirmed. It should go through on the residential proxy.
- **Wix.** The agent got to the same chat as the hand test, but the bot didn't answer. The bot's opening message asks the visitor to choose between two buttons. Clicking one would be answering its question, which the rules forbid. Whether Wix stays silent because of that, or because it distrusts a datacenter browser, will be clear from a Browserbase run.
- **Squarespace's "Live chat is temporarily closed" banner** didn't show during this run (that's time-of-day dependent), so `availability_banner` was null. The text match for it is unit-tested.

## Open decisions (Kyle)

1. Railway or Render, and whose account.
2. Policy for `consent_gate` sites. Today the agent always stops before sending, and there's no "send anyway" switch.
3. ~~Whether to save the Browserbase session recording URL~~: it's included as `evidence.session_url`. How long the replay stays available depends on the Browserbase plan.
