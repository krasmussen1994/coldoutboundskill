/**
 * Code that runs inside the page. Kept as plain-JS strings (not TS functions) so the TypeScript
 * runner can't inject helpers that don't exist in the browser.
 *
 * Elements we may act on get a `data-cs-id` attribute; Playwright's CSS engine reaches into open
 * shadow roots, so `[data-cs-id="12"]` finds them later.
 */
import type { Frame } from "playwright-core";

const PRELUDE = String.raw`
const __cs = window.__cs || (window.__cs = { n: 0 });
function csTag(el) {
  if (!el.getAttribute('data-cs-id')) el.setAttribute('data-cs-id', String(++__cs.n));
  return el.getAttribute('data-cs-id');
}
function isVisible(el) {
  if (!el || !el.getBoundingClientRect) return false;
  const r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return false;
  let e = el;
  while (e && e.nodeType === 1) {
    const s = getComputedStyle(e);
    if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
    e = e.parentElement || (e.getRootNode && e.getRootNode().host) || null;
  }
  return true;
}
function parentOf(e) { return e.parentElement || (e.getRootNode && e.getRootNode().host) || null; }
function isFixed(el) {
  let e = el;
  while (e && e.nodeType === 1) {
    const p = getComputedStyle(e).position;
    if (p === 'fixed' || p === 'sticky') return true;
    e = parentOf(e);
  }
  return false;
}
function labelOf(el) {
  const parts = [el.getAttribute('aria-label'), el.getAttribute('title'), el.getAttribute('alt'),
    (el.innerText || el.textContent || '').trim().slice(0, 120)];
  const img = el.querySelector && el.querySelector('img[alt],svg title');
  if (img) parts.push(img.getAttribute('alt') || img.textContent);
  return parts.filter(Boolean).join(' | ').replace(/\s+/g, ' ').trim().slice(0, 200);
}
function visibleText(root) {
  const out = [];
  const SKIP = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1, INPUT: 1, TEXTAREA: 1, SELECT: 1, SVG: 1 };
  function walk(node) {
    if (node.nodeType === 3) {
      const ws = node.parentElement ? getComputedStyle(node.parentElement).whiteSpace : 'normal';
      const t = ws.startsWith('pre') || ws === 'break-spaces' ? node.textContent.replace(/[ \t]+/g, ' ') : node.textContent.replace(/\s+/g, ' ');
      if (t.trim()) out.push(t); return;
    }
    if (node.nodeType !== 1 && node.nodeType !== 11) return;
    let block = false;
    if (node.nodeType === 1) {
      if (SKIP[node.tagName.toUpperCase()]) return;
      if (node.getAttribute('contenteditable') === 'true' || node.getAttribute('role') === 'textbox') return;
      const s = getComputedStyle(node);
      if (s.display === 'none' || s.visibility === 'hidden') return;
      block = !s.display.startsWith('inline') || node.tagName === 'BR';
      if (block) out.push('\n');
    }
    let kids;
    if (node.nodeType === 1 && node.shadowRoot) kids = node.shadowRoot.childNodes;
    else if (node.nodeType === 1 && node.tagName === 'SLOT') { kids = node.assignedNodes({ flatten: true }); if (!kids.length) kids = node.childNodes; }
    else kids = node.childNodes;
    for (const k of kids) walk(k);
    if (block) out.push('\n');
  }
  walk(root || document.body);
  return out.join('').replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{2,}/g, '\n').trim();
}
function allElements(root) {
  const res = [];
  (function rec(r) {
    for (const el of r.querySelectorAll('*')) { res.push(el); if (el.shadowRoot) rec(el.shadowRoot); }
  })(root || document);
  return res;
}
function rectOf(el) { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; }
`;

export interface Clickable {
  csid: string;
  tag: string;
  label: string;
  href: string | null;
  fixed: boolean;
  rect: { x: number; y: number; w: number; h: number };
  inCookieBanner: boolean;
}

export interface TextInput {
  csid: string;
  tag: string;
  type: string;
  name: string;
  placeholder: string;
  label: string;
  autocomplete: string;
  fixed: boolean;
  disabled: boolean;
  rect: { x: number; y: number; w: number; h: number };
}

export interface PageInfo {
  title: string;
  text: string;
  viewport: { w: number; h: number };
  scriptSrcs: string[];
  iframes: { src: string; title: string; id: string; name: string; fixed: boolean; rect: { x: number; y: number; w: number; h: number } }[];
  links: { text: string; href: string }[];
}

export async function pageInfo(frame: Frame): Promise<PageInfo> {
  return frame.evaluate(`(() => { ${PRELUDE}
    return {
      title: document.title,
      text: visibleText(document.body).slice(0, 20000),
      viewport: { w: innerWidth, h: innerHeight },
      scriptSrcs: [...document.scripts].map(s => s.src).filter(Boolean),
      iframes: [...document.querySelectorAll('iframe')].filter(isVisible).map(f => ({ src: f.src || '', title: f.title || '', id: f.id || '', name: f.name || '', fixed: isFixed(f), rect: rectOf(f) })),
      links: [...document.querySelectorAll('a[href]')].filter(isVisible).map(a => ({ text: labelOf(a), href: a.href })).slice(0, 600),
    };
  })()`);
}

export async function clickables(frame: Frame): Promise<Clickable[]> {
  return frame.evaluate(`(() => { ${PRELUDE}
    const COOKIE = /(^|[\s_-])(cookie|consent|gdpr|onetrust|cookiebot|osano|truste|didomi|usercentrics|cmp|privacy-banner|cky|cmplz)/i;
    const sel = 'button,a,[role=button],[role=link],[tabindex],[onclick],div,span,img,svg';
    const out = [];
    for (const el of allElements(document)) {
      if (!el.matches(sel)) continue;
      const tag = el.tagName.toLowerCase();
      const interactive = tag === 'button' || tag === 'a' || el.getAttribute('role') === 'button' || el.hasAttribute('onclick') || el.hasAttribute('tabindex') || getComputedStyle(el).cursor === 'pointer';
      if (!interactive || !isVisible(el)) continue;
      // skip wrappers whose interactive child we will list anyway
      if ((tag === 'div' || tag === 'span' || tag === 'svg' || tag === 'img') && el.querySelector && el.querySelector('button,a,[role=button]')) continue;
      let inCookie = false, e = el;
      for (let i = 0; e && i < 12 && e !== document.body && e !== document.documentElement; i++, e = parentOf(e)) { if (COOKIE.test((e.id || '') + ' ' + (typeof e.className === 'string' ? e.className : '') + ' ' + (e.getAttribute && (e.getAttribute('aria-label') || '')))) { inCookie = true; break; } }
      out.push({ csid: csTag(el), tag, label: labelOf(el), href: el.href || el.getAttribute('href') || null, fixed: isFixed(el), rect: rectOf(el), inCookieBanner: inCookie });
      if (out.length > 800) break;
    }
    return out;
  })()`);
}

export async function textInputs(frame: Frame): Promise<TextInput[]> {
  return frame.evaluate(`(() => { ${PRELUDE}
    const out = [];
    for (const el of allElements(document)) {
      const tag = el.tagName.toLowerCase();
      const ce = el.getAttribute('contenteditable') === 'true' || el.getAttribute('role') === 'textbox';
      if (!(tag === 'textarea' || (tag === 'input' && /^(text|email|tel|search|)$/i.test(el.type || '')) || ce)) continue;
      if (!isVisible(el)) continue;
      let label = el.getAttribute('aria-label') || '';
      if (el.id) { const l = document.querySelector('label[for="' + CSS.escape(el.id) + '"]'); if (l) label += ' ' + l.textContent; }
      const pl = el.closest && el.closest('label'); if (pl) label += ' ' + pl.textContent;
      out.push({ csid: csTag(el), tag, type: el.type || (ce ? 'contenteditable' : ''), name: el.name || el.id || '', placeholder: el.getAttribute('placeholder') || el.getAttribute('data-placeholder') || el.getAttribute('aria-placeholder') || '',
        label: label.replace(/\s+/g, ' ').trim().slice(0, 120), autocomplete: el.getAttribute('autocomplete') || '', fixed: isFixed(el), disabled: !!el.disabled || el.getAttribute('aria-disabled') === 'true' || el.readOnly === true, rect: rectOf(el) });
    }
    return out;
  })()`);
}

/**
 * The element that holds the conversation around an input: the highest fixed/sticky ancestor if
 * there is one (floating widgets), otherwise the ancestor a few levels up that still fits in the
 * viewport. Tagged with data-cs-container so we can read and screenshot it later.
 */
export async function tagContainer(frame: Frame, inputCsid: string): Promise<string | null> {
  return frame.evaluate(`(() => { ${PRELUDE}
    const input = allElements(document).find(e => e.getAttribute('data-cs-id') === ${JSON.stringify(inputCsid)});
    if (!input) return null;
    let best = null, e = parentOf(input), depth = 0, fixedTop = null;
    while (e && e.nodeType === 1 && e !== document.body && e !== document.documentElement) {
      const p = getComputedStyle(e).position;
      if (p === 'fixed' || p === 'sticky') fixedTop = e;
      const r = e.getBoundingClientRect();
      if (depth < 10 && r.width <= innerWidth * 0.98 && r.height <= innerHeight * 1.5) best = e;
      e = parentOf(e); depth++;
    }
    const c = fixedTop || best || input;
    return csTag(c);
  })()`);
}

export async function textOf(frame: Frame, csid: string | null): Promise<string> {
  return frame.evaluate(`(() => { ${PRELUDE}
    const id = ${JSON.stringify(csid)};
    if (!id) return visibleText(document.body);
    const el = allElements(document).find(e => e.getAttribute('data-cs-id') === id);
    return el ? visibleText(el) : '';
  })()`);
}

export async function linksIn(frame: Frame, csid: string | null): Promise<{ text: string; href: string | null }[]> {
  return frame.evaluate(`(() => { ${PRELUDE}
    const id = ${JSON.stringify(csid)};
    const root = id ? allElements(document).find(e => e.getAttribute('data-cs-id') === id) : document.body;
    if (!root) return [];
    const els = [...(root.shadowRoot ? allElements(root.shadowRoot) : []), ...allElements(root)];
    return els.filter(e => (e.tagName === 'A' || e.tagName === 'BUTTON' || e.getAttribute('role') === 'button') && isVisible(e))
      .map(e => ({ text: labelOf(e), href: e.href || e.getAttribute('href') || null })).filter(l => l.text || l.href).slice(0, 100);
  })()`);
}

export async function inputValue(frame: Frame, csid: string): Promise<string> {
  return frame.evaluate(`(() => { ${PRELUDE}
    const el = allElements(document).find(e => e.getAttribute('data-cs-id') === ${JSON.stringify(csid)});
    if (!el) return '';
    return ('value' in el && typeof el.value === 'string') ? el.value : (el.innerText || el.textContent || '');
  })()`);
}

export const sel = (csid: string) => `[data-cs-id="${csid}"]`;
