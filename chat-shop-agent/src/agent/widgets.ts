/** Chat vendor fingerprints and the heuristics that pick a launcher or a chat input. */
import type { Clickable, TextInput } from "./dom.ts";

const VENDORS: [string, RegExp][] = [
  ["intercom", /intercom(cdn)?\.(io|com)|intercom-(messenger|launcher)/i],
  ["drift", /drift(t)?\.com|drift-(widget|frame)|js\.driftt/i],
  ["hubspot", /usemessages\.com|hubspot-messages|hubspot\.com\/conversations|hs-scripts\.com/i],
  ["qualified", /qualified\.com|q-messenger/i],
  ["zendesk", /zdassets\.com|zendesk\.com\/embeddable|ze-snippet|web-messenger|webWidget/i],
  ["salesforce", /embeddedservice|salesforce-scrt|my\.salesforce-sites|embeddedMessaging|force\.com\/embeddedservice/i],
  ["ada", /ada\.support|ada-(button|chat)-frame/i],
  ["freshchat", /freshchat|wchat\.freshchat|fc_frame/i],
  ["liveperson", /liveperson\.net|lpcdn|lpsnmedia/i],
  ["tidio", /tidio/i],
  ["crisp", /crisp\.chat/i],
  ["tawk", /tawk\.to/i],
  ["gorgias", /gorgias/i],
  ["livechat", /livechatinc|cdn\.livechat|chat-widget-container/i],
  ["olark", /olark/i],
  ["kustomer", /kustomerapp|kustomer/i],
  ["gladly", /gladly/i],
  ["front", /frontapp\.com\/chat|chat-assets\.frontapp/i],
  ["forethought", /forethought/i],
  ["decagon", /decagon/i],
  ["sierra", /sierra\.chat|sierra\.ai/i],
  ["chatbase", /chatbase/i],
  ["voiceflow", /voiceflow/i],
  ["1mind", /1mind|superhuman\.ai/i],
  ["warmly", /warmly/i],
  ["avaamo", /avaamo/i],
];

export function vendorFromSignals(signals: string[]): string | null {
  const hay = signals.join(" ");
  for (const [name, re] of VENDORS) if (re.test(hay)) return name;
  return null;
}

export const CHAT_FRAME_URL = new RegExp(VENDORS.map(([, re]) => re.source).join("|"), "i");

const LAUNCHER_WORDS = /\b(chat|message|messag(e|ing)|ask|help|talk|support|assistant|questions?|conversation|messenger|need help|live agent|ai)\b/i;
const EXPLICIT_LAUNCHER = /^(chat|start (a )?(new )?(chat|conversation)|chat (now|with us|with (an? )?(expert|agent|specialist|ai|support|sales|our team))|live chat|message us|send us a message|ask (ai|a question|us anything|me anything)|open (chat|messenger|the chat)|chat with [a-z ]+)$/i;

export interface ScoredClickable extends Clickable {
  frameIndex: number;
  frameUrl: string;
  score: number;
  why: string[];
}

export function scoreLauncher(c: Clickable, frameUrl: string, viewport: { w: number; h: number }): { score: number; why: string[] } {
  const why: string[] = [];
  let score = 0;
  const label = c.label.split(" | ").map((s) => s.trim()).filter(Boolean);
  const anyLabel = label.join(" ");
  if (CHAT_FRAME_URL.test(frameUrl)) { score += 4; why.push("inside a chat-vendor frame"); }
  if (label.some((l) => EXPLICIT_LAUNCHER.test(l))) { score += 5; why.push("label is a chat call-to-action"); }
  else if (LAUNCHER_WORDS.test(anyLabel)) { score += 2; why.push("label mentions chat/help/ask"); }
  else if (anyLabel && !CHAT_FRAME_URL.test(frameUrl)) { score -= 4; why.push("labelled, but not about chat"); }
  const cx = c.rect.x + c.rect.w / 2;
  const cy = c.rect.y + c.rect.h / 2;
  const bottomCorner = cy > viewport.h * 0.6 && (cx > viewport.w * 0.6 || cx < viewport.w * 0.3);
  if (c.fixed && bottomCorner) { score += 3; why.push("floating in a bottom corner"); }
  else if (c.fixed) { score += 1; why.push("floating"); }
  const small = c.rect.w <= 120 && c.rect.h <= 120;
  if (c.fixed && bottomCorner && small && !anyLabel) { score += 1; why.push("small unlabeled floating bubble"); }
  if (c.inCookieBanner) { score -= 20; why.push("inside cookie banner"); }
  if (/\b(play|watch|video|learn more|read more|see how|explore)\b/i.test(anyLabel)) { score -= 6; why.push("looks like media or a marketing link"); }
  if (label.every((l) => l.length > 60)) { score -= 3; why.push("label is a sentence, not a button"); }
  if (/search|menu|navigation|close|dismiss|cookie|language|country|log ?in|sign ?in|cart/i.test(anyLabel)) { score -= 6; why.push("looks like site chrome"); }
  if (c.href && /^https?:/i.test(c.href) && !/#|javascript:/i.test(c.href) && !EXPLICIT_LAUNCHER.test(anyLabel)) { score -= 2; why.push("navigates away"); }
  return { score, why };
}

const CHAT_INPUT_WORDS = /ask|question|message|chat|how can (we|i) help|type (here|your)|talk to|write|reply|what('s| is) on your mind|anything/i;

export interface ScoredInput extends TextInput {
  frameIndex: number;
  frameUrl: string;
  score: number;
}

export function scoreChatInput(i: TextInput, frameUrl: string, isMainFrame: boolean): number {
  const text = `${i.placeholder} ${i.label} ${i.name}`;
  if (/search|filter|find|coupon|promo|newsletter/i.test(text) || i.type === "search") return -100;
  let s = 0;
  if (!isMainFrame && CHAT_FRAME_URL.test(frameUrl)) s += 4;
  else if (!isMainFrame) s += 1;
  if (CHAT_INPUT_WORDS.test(text)) s += 3;
  if (i.fixed) s += 2;
  if (i.tag === "textarea" || i.type === "contenteditable") s += 1;
  if (i.disabled) s -= 3;
  return s;
}
