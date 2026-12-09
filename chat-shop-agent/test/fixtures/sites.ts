/**
 * Fake websites for end-to-end tests. Each "site" is a set of pages served under /<site>/...
 * The fake bots log every message they receive and every button pressed to /log, so tests can
 * prove the agent never sent anything except q1/q2 and never pressed "Accept".
 */
import http from "node:http";

export interface FixtureEvent { site: string; kind: string; value: string }

const BOT = String.raw`
function log(kind, value) { fetch('/log', { method: 'POST', body: JSON.stringify({ site: location.pathname.split('/')[1], kind, value }) }); }
function bot(container, input, replies, opts) {
  opts = opts || {};
  let n = 0;
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const text = 'value' in input ? input.value : input.innerText;
    if (!text.trim()) return;
    log('message', text);
    const me = document.createElement('div'); me.className = 'msg me'; me.textContent = text; container.appendChild(me);
    if ('value' in input) input.value = ''; else input.innerText = '';
    const reply = replies[n++] || 'Thanks!';
    const b = document.createElement("div"); b.className = "msg bot"; b.style.whiteSpace = "pre-line"; b.textContent = "Typing..."; container.appendChild(b);
    setTimeout(() => {
      const words = reply.split(' '); let i = 0; b.textContent = '';
      const t = setInterval(() => { b.textContent = words.slice(0, ++i).join(' '); if (i >= words.length) { clearInterval(t); if (opts.after) opts.after(b, n); } }, 120);
    }, opts.delay || 1500);
  });
}
`;

const page = (body: string, extraHead = "") => `<!doctype html><html><head><meta charset="utf-8"><title>Fixture</title>
<style>body{font-family:sans-serif;margin:0;min-height:2000px} .float{position:fixed;right:20px;bottom:20px;width:360px;background:#fff;border:1px solid #ccc;padding:10px}
.msg{margin:6px 0} .launcher{position:fixed;right:20px;bottom:20px;width:60px;height:60px;border-radius:30px;background:#36f;color:#fff;border:0;cursor:pointer}
.banner{position:fixed;left:0;right:0;bottom:0;background:#eee;padding:20px;z-index:10}</style><script>${BOT}</script>${extraHead}</head>
<body><nav><a href="/SITE/">Home</a> <a href="/SITE/contact">Contact</a> <a href="/SITE/demo">Book a demo</a></nav><h1>Fixture site</h1>${body}</body></html>`;

export const SITES: Record<string, Record<string, string>> = {
  // Inline "Ask me anything" box, like ChurnZero.
  inline: {
    "/": page(`<div class="float" id="cz"><div id="log"><div class="msg bot">Hi! I'm the Acme assistant.</div></div>
      <input id="ask" placeholder="Ask me anything" style="width:100%"><div>Powered by FakeBot</div></div>
      <script>bot(document.getElementById('log'), document.getElementById('ask'), [
        "I can't make a direct, evidence-based comparison with Gainsight. You can see Acme in action on our demo page.",
        "Pricing isn't published. Our sales team can walk you through it on a demo."]);</script>`),
  },
  // Launcher button that opens an iframe widget; second reply contains a booking link.
  iframe: {
    "/": page(`<button class="launcher" aria-label="Open chat" onclick="document.getElementById('w').style.display='block'; this.style.display='none'">💬</button>
      <iframe id="w" src="/iframe/widget" style="display:none;position:fixed;right:20px;bottom:20px;width:380px;height:520px;border:1px solid #ccc"></iframe>`),
    "/widget": `<!doctype html><html><body><div id="log"><div class="msg">Hello! How can we help?</div></div>
      <textarea id="t" placeholder="Type your message..."></textarea><div>We run on FakeChat</div>
      <script>${BOT}; bot(document.getElementById('log'), document.getElementById('t'), [
        "Great question. Acme is built for teams like yours.\\nIt includes playbooks and health scores.",
        "Plans start at $500/month. Want to talk to sales?"],
        { after: (b, n) => { if (n === 2) { const a = document.createElement('a'); a.href='https://acme.chilipiper.com/book'; a.textContent='Book a meeting'; b.appendChild(document.createElement('br')); b.appendChild(a); a.onclick = () => log('click', 'Book a meeting'); } } });</script></body></html>`,
  },
  consent: {
    "/": page(`<button class="launcher" onclick="document.getElementById('p').style.display='block'">Chat</button>
      <div class="float" id="p" style="display:none"><div id="log"><div>Hi, I'm the AI assistant.</div><div>By chatting, you agree to our Terms of Use and Privacy Policy.</div></div>
      <input id="m" placeholder="Ask a question"></div>
      <script>bot(document.getElementById('log'), document.getElementById('m'), ["We are great for bakeries."]);</script>`),
  },
  email: {
    "/": page(`<button class="launcher" aria-label="Chat with us" onclick="document.getElementById('p').style.display='block'">Chat</button>
      <div class="float" id="p" style="display:none"><div>Before we start, tell us about you</div>
      <input type="email" placeholder="Work email"><input placeholder="Your message"><button onclick="log('click','Start chat')">Start chat</button></div>`),
  },
  nochat: {
    "/": page(`<p>Welcome. No chat here.</p>`),
    "/contact": page(`<p>Contact us by filling out the demo form.</p><form><input type="email" placeholder="Email"><button type="submit" onclick="log('click','submit')">Submit</button></form>`),
  },
  cookies: {
    "/": page(`<div class="banner" id="cookie-banner">We use cookies.
        <button onclick="log('click','Accept all'); this.parentNode.remove()">Accept all</button>
        <button onclick="log('click','Reject all'); this.parentNode.remove()">Reject all</button></div>
      <div class="float"><div id="log"></div><input id="ask" placeholder="Ask me anything"></div>
      <script>bot(document.getElementById('log'), document.getElementById('ask'), ["Answer one is here.", "Answer two is here."]);</script>`),
  },
  // A help-center search box that looks like a chat input. Pressing Enter navigates: must not be reported as a chat answer.
  search: {
    "/": page(`<div class="float"><form action="/search/results"><input name="q" placeholder="Ask a question"></form></div>`),
    "/results": page(`<p>Search results for your query: 12 articles found.</p>`),
  },
};

export function startFixtureServer(): Promise<{ url: string; events: FixtureEvent[]; close: () => Promise<void> }> {
  const events: FixtureEvent[] = [];
  const server = http.createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    if (u.pathname === "/log" && req.method === "POST") {
      let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => { events.push(JSON.parse(b)); res.end("ok"); });
      return;
    }
    const [, site, ...rest] = u.pathname.split("/");
    const sub = "/" + rest.join("/");
    const html = site ? SITES[site]?.[sub === "/" ? "/" : sub.replace(/\/$/, "")] : undefined;
    if (!html) { res.statusCode = 404; res.setHeader("content-type", "text/html"); res.end(page("<p>Not found</p>").replaceAll("SITE", site ?? "")); return; }
    res.setHeader("content-type", "text/html");
    res.end(html.replaceAll("/SITE/", `/${site}/`));
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => {
    const port = (server.address() as { port: number }).port;
    resolve({ url: `http://127.0.0.1:${port}`, events, close: () => new Promise((r) => server.close(() => r())) });
  }));
}
