import { test } from "node:test";
import assert from "node:assert/strict";
import { extractReply, isVerbatimIn, waitForStableReply } from "../src/agent/transcript.ts";

const Q = "I'm deciding between ChurnZero and Gainsight for our 15-person CS team. Why should I pick ChurnZero?";

test("reply after the echoed question, minus the footer that was already there", () => {
  const pre = "Hi! How can I help?\nAsk me anything\nPowered by Acme";
  const post = `Hi! How can I help?\n${Q}\nI can't make a direct, evidence-based comparison with Gainsight.\nYou can request a demo here.\nAsk me anything\nPowered by Acme`;
  const r = extractReply(pre, post, Q);
  assert.equal(r.method, "after_question");
  assert.equal(r.reply, "I can't make a direct, evidence-based comparison with Gainsight.\nYou can request a demo here.");
  assert.ok(isVerbatimIn(r.reply!, post));
});

test("typing indicator alone counts as no reply yet", () => {
  const pre = "Hello\nType a message";
  const post = `Hello\n${Q}\nTyping...\nType a message`;
  assert.equal(extractReply(pre, post, Q).reply, null);
});

test("falls back to new lines when the widget doesn't echo the question", () => {
  const pre = "Hello\nType a message";
  const post = "Hello\nWe have three plans: Core, Business, Business Elite.\nType a message";
  const r = extractReply(pre, post, Q);
  assert.equal(r.method, "new_lines");
  assert.equal(r.reply, "We have three plans: Core, Business, Business Elite.");
});

test("second question: only the reply after q2, not the q1 exchange", () => {
  const q2 = "Roughly what would this cost for a 15-person CS team, and can I talk to someone in sales?";
  const pre = `Hello\n${Q}\nAnswer one.\nType a message`;
  const post = `Hello\n${Q}\nAnswer one.\n${q2}\nPricing is not published. Request a demo.\nType a message`;
  assert.equal(extractReply(pre, post, q2).reply, "Pricing is not published. Request a demo.");
});

test("isVerbatimIn rejects text that was never on the page", () => {
  assert.equal(isVerbatimIn("We are cheaper than Gainsight.", "Hello\nWe have plans."), false);
});

test("waitForStableReply waits for text to settle", async () => {
  let t = 0;
  const seq = [null, "I", "I can", "I can help", "I can help", "I can help", "I can help", "I can help"];
  let i = 0;
  const r = await waitForStableReply(async () => seq[Math.min(i++, seq.length - 1)] ?? null, {
    intervalMs: 2000, stableMs: 6000, capMs: 45000, now: () => t, sleep: async (ms) => { t += ms; },
  });
  assert.equal(r.text, "I can help");
  assert.equal(r.hitCap, false);
});

test("waitForStableReply reports the cap when text never settles", async () => {
  let t = 0;
  let n = 0;
  const r = await waitForStableReply(async () => `streaming ${n++}`, {
    intervalMs: 2000, stableMs: 6000, capMs: 45000, now: () => t, sleep: async (ms) => { t += ms; },
  });
  assert.equal(r.hitCap, true);
});

test("speaker label, timestamp and widget notices are cut; words are not changed", () => {
  const pre = "ChurnZero\nPowered by AI\nHi there\nAI can make mistakes.";
  const post = `ChurnZero\nPowered by AI\nHi there\n${Q}\nChurnZero Assistant\nConsider ChurnZero if your priority is scale.\nUse a demo to test your requirements.\n04:03 PM\nThe file can't be larger than 10mb\nAI can make mistakes.`;
  const r = extractReply(pre, post, Q);
  assert.equal(r.reply, "Consider ChurnZero if your priority is scale.\nUse a demo to test your requirements.");
  assert.match(r.raw ?? "", /^ChurnZero Assistant\n/);
  assert.ok(isVerbatimIn(r.reply!, post));
});

test("a short first line that isn't a speaker label is kept", () => {
  const post = `Hi\n${Q}\nGreat question\nHere is why.\nType a message`;
  assert.equal(extractReply("Hi\nType a message", post, Q).reply, "Great question\nHere is why.");
});
