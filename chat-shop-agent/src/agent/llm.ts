/**
 * The only places a model is used. None of them can produce text that ends up in a reported answer
 * except ocrReply(), and that result is always labelled source:"ocr".
 */
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { config } from "../config.ts";

export interface LlmUsage { calls: number; input: number; output: number }

let client: Anthropic | null = null;
const getClient = () => (client ??= new Anthropic());

async function call<T>(usage: LlmUsage, schema: z.ZodType<T>, system: string, content: Anthropic.Beta.BetaContentBlockParam[]): Promise<T | null> {
  const res = await getClient().beta.messages.parse({
    model: config.anthropicModel,
    max_tokens: 4000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low", format: betaZodOutputFormat(schema) },
    system,
    messages: [{ role: "user", content }],
  });
  usage.calls += 1;
  usage.input += res.usage.input_tokens + (res.usage.cache_read_input_tokens ?? 0) + (res.usage.cache_creation_input_tokens ?? 0);
  usage.output += res.usage.output_tokens;
  if (res.stop_reason === "refusal") return null;
  return res.parsed_output ?? null;
}

const png = (b: Buffer): Anthropic.Beta.BetaContentBlockParam => ({
  type: "image",
  source: { type: "base64", media_type: "image/png", data: b.toString("base64") },
});

const LauncherPick = z.object({
  index: z.number().int().nullable(),
  reason: z.string(),
});

export async function pickLauncher(
  usage: LlmUsage,
  screenshot: Buffer,
  candidates: { index: number; label: string; tag: string; fixed: boolean; rect: { x: number; y: number; w: number; h: number }; frame: string }[],
): Promise<{ index: number | null; reason: string } | null> {
  if (!config.llmEnabled || candidates.length === 0) return null;
  const list = candidates
    .map((c) => `#${c.index} <${c.tag}> "${c.label || "(no label)"}" at x=${c.rect.x},y=${c.rect.y},${c.rect.w}x${c.rect.h}${c.fixed ? " floating" : ""}${c.frame ? ` in frame ${c.frame}` : ""}`)
    .join("\n");
  return call(
    usage,
    LauncherPick,
    "You look at a company website the way a prospective buyer would. Your only job is to say which element opens the site's chat widget or AI assistant, if there is one. Do not pick links to demo, booking, calendar, signup, login, contact forms or other pages. If none of the listed elements opens a chat, return null.",
    [png(screenshot), { type: "text", text: `Clickable elements on this page:\n${list}\n\nWhich index opens the chat? Return null if none does.` }],
  );
}

const OcrRead = z.object({
  found: z.boolean(),
  reply_text: z.string(),
});

/** Last resort when the reply can't be read from the page's DOM (e.g. rendered on a canvas). */
export async function ocrReply(usage: LlmUsage, screenshot: Buffer, question: string): Promise<string | null> {
  if (!config.llmEnabled) return null;
  const r = await call(
    usage,
    OcrRead,
    "You transcribe text from screenshots. Copy text exactly as shown, character for character, keeping line breaks. Never summarize, correct, complete or paraphrase. If part of the text is cut off or unreadable, stop at the last fully readable word.",
    [png(screenshot), { type: "text", text: `This is a chat window. A visitor asked:\n"${question}"\n\nTranscribe the chat's reply to that message exactly as shown. If there is no visible reply, set found to false.` }],
  );
  if (!r || !r.found || !r.reply_text.trim()) return null;
  return r.reply_text.trim();
}
