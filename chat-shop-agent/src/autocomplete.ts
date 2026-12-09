/**
 * Google autocomplete for "{brand} vs". Returns the raw suggestions with the prefix stripped and
 * their rank. It does NOT decide which suggestion is a real competitor: that judgment belongs in
 * Clay (an AI column), where it can be reviewed and re-run.
 */
const TTL_MS = 24 * 60 * 60 * 1000;
const cache = new Map<string, { at: number; value: AutocompleteResult }>();
let lastCall = 0;
const MIN_GAP_MS = 1000; // be gentle with Google; requests are serialized through this gap

export interface AutocompleteResult {
  brand: string;
  query: string;
  fetched_at: string;
  cached: boolean;
  suggestions: { rank: number; raw: string; competitor: string | null; reversed: boolean }[];
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

export function parseSuggestions(brand: string, raw: string[]): AutocompleteResult["suggestions"] {
  const b = norm(brand);
  return raw.map((r, i) => {
    const s = norm(r);
    let competitor: string | null = null;
    let reversed = false;
    if (s.startsWith(`${b} vs `)) competitor = s.slice(b.length + 4).trim() || null;
    else if (s.startsWith(`${b} vs`) && s.length > b.length + 3) competitor = s.slice(b.length + 3).trim() || null;
    else if (s.endsWith(` vs ${b}`)) { competitor = s.slice(0, -(b.length + 4)).trim() || null; reversed = true; }
    return { rank: i + 1, raw: r, competitor, reversed };
  });
}

export async function autocomplete(brand: string): Promise<AutocompleteResult> {
  const key = norm(brand);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return { ...hit.value, cached: true };

  const wait = lastCall + MIN_GAP_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCall = Date.now();

  const query = `${brand} vs`;
  const url = `https://suggestqueries.google.com/complete/search?client=firefox&q=${encodeURIComponent(query)}`;
  const res = await fetch(url, { headers: { "user-agent": "Mozilla/5.0 (compatible; chat-shop-agent)" } });
  if (res.status === 429) throw Object.assign(new Error("Google rate-limited the autocomplete request"), { status: 429 });
  if (!res.ok) throw new Error(`autocomplete HTTP ${res.status}`);
  const body = (await res.json()) as [string, string[]];
  const value: AutocompleteResult = {
    brand,
    query,
    fetched_at: new Date().toISOString(),
    cached: false,
    suggestions: parseSuggestions(brand, body[1] ?? []),
  };
  cache.set(key, { at: Date.now(), value });
  return value;
}
