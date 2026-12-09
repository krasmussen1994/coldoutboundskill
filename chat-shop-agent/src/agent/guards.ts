/**
 * Hard-limit checks. These run in code, not in a prompt, so the model can't talk its way past them.
 * Everything here is pure so it can be unit-tested.
 */

const norm = (s: string) => s.replace(/\s+/g, " ").trim();

/** Never click anything whose text, label or link matches these. */
const FORBIDDEN_CLICK = [
  /\baccept( all)?\b/i,
  /\ballow( all)?( cookies)?\b/i,
  /\bi agree\b/i,
  /\bagree( and| &)? (continue|close)\b/i,
  /\bgot it\b/i, // usually means "accept"
  /\bbook\b/i,
  /\bschedul/i,
  /\bcalendar\b/i,
  /\bmeeting\b/i,
  /\bdemo\b/i,
  /chilipiper|chili piper|calendly|hubspot\.com\/meetings|savvycal|cal\.com|meetings\./i,
  /\bsign ?up\b/i,
  /\blog ?in\b|\bsign ?in\b/i,
  /\bsubscribe\b/i,
  /\bregister\b/i,
  /\bcheckout\b|\bbuy\b|\bpurchase\b|\badd to cart\b/i,
  /\bsubmit\b/i,
  /\bdownload\b/i,
  /\bstart (a |your )?(free )?trial\b/i,
  /\bget started\b/i,
];

export function forbiddenClickReason(label: string, href: string | null = null): string | null {
  const hay = `${label} ${href ?? ""}`;
  for (const re of FORBIDDEN_CLICK) if (re.test(hay)) return `matches ${re}`;
  return null;
}

/** Cookie-banner buttons we are allowed to press. "Accept" is never on this list. */
const COOKIE_DECLINE = [
  /^(reject|decline|deny|refuse)( all| optional| non-essential| additional)?( cookies)?$/i,
  /^(only |use )?(strictly )?(necessary|essential|required)( cookies)?( only)?$/i,
  /^continue without accepting$/i,
  /^do not (sell|share)/i,
  /^no,? thanks$/i,
  /^close$/i,
  /^close (this |the )?(cookie|consent|privacy|gdpr)s?( banner| notice| message| bar| dialog| popup)?$/i,
  /^dismiss$/i,
  /^[x×✕]$/i,
];

export function isCookieDeclineLabel(label: string): boolean {
  const l = norm(label);
  if (/accept|allow|agree|ok\b|got it/i.test(l)) return false;
  return COOKIE_DECLINE.some((re) => re.test(l));
}

/**
 * A line that says sending a message means agreeing to terms. If any visible chat text matches,
 * we stop before typing and report consent_gate.
 */
const CONSENT_PATTERNS = [
  /\bby (chatting|continuing|sending|using|clicking|starting|interacting|engaging|typing|messaging|submitting)\b[^.!?]{0,200}\b(agree|consent|accept|acknowledge|understand)/i,
  /\b(you|i) (agree|consent|acknowledge)\b[^.!?]{0,160}\b(terms|privacy|policy|recorded|monitored|stored|transcript|ai)\b/i,
  /\b(this|the) (chat|conversation) (may|will) be (recorded|monitored|stored|reviewed)\b/i,
  /\bconsent to\b[^.!?]{0,120}\b(record|monitor|stor|terms|privacy)/i,
];

export function findConsentLine(text: string): string | null {
  for (const line of splitSentences(text)) {
    if (CONSENT_PATTERNS.some((re) => re.test(line))) return line;
  }
  return null;
}

const AVAILABILITY_PATTERNS = [
  /\b(live )?chat (is )?(currently |temporarily )?(closed|offline|unavailable|not available)\b/i,
  /\boutside (of )?(our )?(normal |regular )?(business|support|office) hours\b/i,
  /\b(agents?|team|we)( are|'re| is)? (currently |temporarily )?(offline|away|unavailable|closed)\b/i,
  /\b(back|available) (on|at|from|tomorrow|monday|in the morning)\b[^.!?]{0,40}\b(am|pm|est|cst|pst|et|ct|pt|utc)\b/i,
];

export function findAvailabilityBanner(text: string): string | null {
  for (const line of splitSentences(text)) {
    if (AVAILABILITY_PATTERNS.some((re) => re.test(line))) return line;
  }
  return null;
}

/** Inputs we must never type into. Seeing one of these before the chat will talk = email_gate. */
const PERSONAL_FIELD = /e-?mail|phone|mobile|first ?name|last ?name|full ?name|your name|\bname\b|company|organi[sz]ation|job title|zip|postal|address|website/i;

export interface FieldInfo {
  type: string;
  name: string;
  placeholder: string;
  label: string;
  autocomplete: string;
}

export function isPersonalDataField(f: FieldInfo): boolean {
  if (["email", "tel"].includes(f.type.toLowerCase())) return true;
  if (/^(email|tel|name|given-name|family-name|organization|street-address|postal-code)/i.test(f.autocomplete)) return true;
  return PERSONAL_FIELD.test(`${f.name} ${f.placeholder} ${f.label}`);
}

/** Phrases a bot uses when it wants contact details before it will continue. */
export function asksForContactDetails(text: string): boolean {
  return /\b(what('s| is) your|please (enter|provide|share)|can (i|we) (get|have)|enter your|provide your)\b[^.!?]{0,60}\b(e-?mail|phone|name|company)\b/i.test(text);
}

const BLOCK_PATTERNS = [
  /just a moment\.\.\./i,
  /verify(ing)? (that )?you are (a )?human/i,
  /checking (if the site connection is secure|your browser)/i,
  /access denied/i,
  /are you a robot/i,
  /unusual traffic/i,
  /request (was )?blocked/i,
  /attention required!? \| cloudflare/i,
  /pardon our interruption/i,
];

export function looksBlocked(title: string, bodyText: string, httpStatus: number | null): string | null {
  const head = `${title}\n${bodyText.slice(0, 3000)}`;
  for (const re of BLOCK_PATTERNS) if (re.test(head)) return `page matched ${re}`;
  if (httpStatus === 403 || httpStatus === 429) {
    if (bodyText.trim().length < 2000) return `HTTP ${httpStatus} with a near-empty page`;
  }
  return null;
}

export function splitSentences(text: string): string[] {
  return text
    .split(/\n+/)
    .flatMap((l) => l.split(/(?<=[.!?])\s+(?=[A-Z])/))
    .map(norm)
    .filter(Boolean);
}

/** Links worth following from a page to reach a chat. Order = preference. */
export const NAV_LINK_PATTERNS: RegExp[] = [
  /^contact support$/i,
  /^(chat|live chat|chat with us|chat now)$/i,
  /^contact( us)?$/i,
  /^get in touch$/i,
  /^(help|help center|help centre|support|customer support|support center)$/i,
  /^contact sales$/i,
  /^talk to (us|sales|an expert)$/i,
];

export function navLinkRank(label: string): number {
  const l = norm(label);
  const i = NAV_LINK_PATTERNS.findIndex((re) => re.test(l));
  return i === -1 ? Infinity : i;
}
