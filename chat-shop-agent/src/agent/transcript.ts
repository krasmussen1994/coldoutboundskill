/**
 * Pulls the bot's reply out of two snapshots of chat text: one taken just before we pressed send,
 * one taken after the reply stopped changing. Pure functions, unit-tested.
 *
 * The rule that keeps this honest: every character we return is a substring of text that was on
 * the page. We only ever cut lines away; we never rewrite them.
 */

export const normLine = (s: string) => s.replace(/\s+/g, " ").trim();

export function toLines(text: string): string[] {
  return text.split(/\n+/).map(normLine).filter(Boolean);
}

const TYPING_INDICATOR =
  /^(typing|is typing|.* is typing\.*|thinking|generating|searching|writing|working on it|one moment|loading|\.{2,}|…|●+|•+)\.*$/i;

/** Bits of chrome that sit after the last message in many widgets. Removed only from the tail. */
const TRAILING_CHROME =
  /^(powered by .*|we run on .*|ai-generated.*|ai generated.*|type (a|your) (message|question).*|ask (a|me|us) .*\?*|write a (message|reply).*|send|send message|press enter.*|just now|now|\d{1,2}:\d{2}\s*(am|pm)?|\d+[smh] ago|a few seconds ago|was this helpful\??|helpful\??|yes|no|👍|👎|copy|retry|regenerate|reply\.*|message\.*)$/i;

export function isTypingIndicator(text: string): boolean {
  const l = normLine(text);
  return l.length === 0 || TYPING_INDICATOR.test(l);
}

/** Index of the last line that is our question (exact, or containing it, or its first 60 chars). */
export function findQuestionLine(lines: string[], question: string): number {
  const q = normLine(question);
  const head = q.slice(0, 60);
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!;
    if (l === q || l.includes(q)) return i;
  }
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i]!.includes(head)) return i;
  }
  return -1;
}

export interface ReplyExtraction {
  reply: string | null;
  /** The text between our question and the widget footer before speaker labels/timestamps were removed. */
  raw: string | null;
  method: "after_question" | "new_lines" | "none";
}

const SPEAKER_LABEL = /^[\p{L}\p{N}'’ .&-]{1,40}\b(assistant|bot|agent|ai|copilot|concierge|helper|support|team|guide)$/iu;
const TIMESTAMP = /^(\d{1,2}:\d{2}\s*(am|pm)?|just now|now|\d+\s*(s|sec|m|min|mins|h|hr)s?( ago)?|today( at)? \d{1,2}:\d{2}\s*(am|pm)?)$/i;
const WIDGET_ERROR = /\b(file|attachment)s?\b.*\b(larger|size|mb|kb|not supported)\b|^to (attach|send) .* first\.?$/i;

/**
 * Removes a leading speaker label ("Acme Assistant") and a trailing timestamp plus any short widget
 * notices after it. Only ever deletes whole lines.
 */
export function stripMessageChrome(lines: string[]): string[] {
  const out = [...lines];
  if (out.length > 1 && SPEAKER_LABEL.test(out[0]!)) out.shift();
  for (let i = out.length - 1; i >= 1; i--) {
    if (!TIMESTAMP.test(out[i]!)) continue;
    const tail = out.slice(i + 1);
    if (tail.length <= 2 && tail.every((l) => l.length < 80 && (WIDGET_ERROR.test(l) || TRAILING_CHROME.test(l)))) {
      out.splice(i);
    }
    break;
  }
  while (out.length && (WIDGET_ERROR.test(out[out.length - 1]!) || TIMESTAMP.test(out[out.length - 1]!))) out.pop();
  return out;
}

/**
 * pre:  chat text right before send.  post: chat text after the reply settled.
 * 1. Find our question in `post`; the reply is what comes after it.
 * 2. Drop the tail that was already there before we sent (input placeholder, "Powered by"...).
 * 3. Drop typing indicators and trailing widget chrome.
 * If the widget never echoes our question, fall back to lines that are new since `pre`.
 */
export function extractReply(pre: string, post: string, question: string): ReplyExtraction {
  const preLines = toLines(pre);
  const postLines = toLines(post);

  const qi = findQuestionLine(postLines, question);
  let candidate: string[];
  let method: ReplyExtraction["method"];

  if (qi >= 0) {
    candidate = postLines.slice(qi + 1);
    method = "after_question";
    // Remove the common suffix shared with the pre-send snapshot: that's static chrome below the
    // conversation (input box, footer), not something the bot said.
    let k = 0;
    while (
      k < candidate.length &&
      k < preLines.length &&
      candidate[candidate.length - 1 - k] === preLines[preLines.length - 1 - k]
    ) {
      k++;
    }
    candidate = candidate.slice(0, candidate.length - k);
  } else {
    const seen = new Map<string, number>();
    for (const l of preLines) seen.set(l, (seen.get(l) ?? 0) + 1);
    candidate = [];
    for (const l of postLines) {
      const c = seen.get(l) ?? 0;
      if (c > 0) seen.set(l, c - 1);
      else candidate.push(l);
    }
    const q = normLine(question);
    candidate = candidate.filter((l) => l !== q && !l.includes(q));
    method = "new_lines";
  }

  candidate = candidate.filter((l) => !isTypingIndicator(l));
  while (candidate.length && TRAILING_CHROME.test(candidate[candidate.length - 1]!)) candidate.pop();
  while (candidate.length && TRAILING_CHROME.test(candidate[0]!) && !/[a-z]{4,}.*[a-z]{4,}/i.test(candidate[0]!)) candidate.shift();

  const raw = candidate.join("\n").trim();
  const reply = stripMessageChrome(candidate).join("\n").trim();
  if (!reply) return { reply: null, raw: raw || null, method: "none" };
  return { reply, raw, method };
}

/** True if every line of `reply` appears, verbatim, in `source`. The last check before we report text. */
export function isVerbatimIn(reply: string, source: string): boolean {
  const src = toLines(source);
  const srcJoined = src.join("\n");
  return toLines(reply).every((l) => srcJoined.includes(l));
}

/**
 * Decides when a reply has finished: poll every `intervalMs`, done when the text has been unchanged
 * for `stableMs` after it first became non-empty, or when `capMs` passes.
 */
export async function waitForStableReply(
  read: () => Promise<string | null>,
  opts: { intervalMs: number; stableMs: number; capMs: number; now?: () => number; sleep?: (ms: number) => Promise<void> },
): Promise<{ text: string | null; elapsedMs: number; hitCap: boolean }> {
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const start = now();
  let last: string | null = null;
  let lastChange = start;
  while (true) {
    const cur = await read();
    const t = now();
    if (cur !== last) {
      last = cur;
      lastChange = t;
    }
    if (last && t - lastChange >= opts.stableMs) return { text: last, elapsedMs: t - start, hitCap: false };
    if (t - start >= opts.capMs) return { text: last, elapsedMs: t - start, hitCap: true };
    await sleep(opts.intervalMs);
  }
}
