import { test } from "node:test";
import assert from "node:assert/strict";
import {
  findAvailabilityBanner, findConsentLine, forbiddenClickReason, isCookieDeclineLabel, isPersonalDataField, looksBlocked, navLinkRank,
} from "../src/agent/guards.ts";

test("never clicks accept, booking or calendar links", () => {
  assert.ok(forbiddenClickReason("Accept all"));
  assert.ok(forbiddenClickReason("Book a meeting"));
  assert.ok(forbiddenClickReason("Pick a time", "https://acme.chilipiper.com/book/x"));
  assert.ok(forbiddenClickReason("Schedule a demo"));
  assert.equal(forbiddenClickReason("Chat with us"), null);
  assert.equal(forbiddenClickReason("Open chat"), null);
});

test("cookie banner: decline yes, accept never", () => {
  assert.equal(isCookieDeclineLabel("Reject all"), true);
  assert.equal(isCookieDeclineLabel("Necessary cookies only"), true);
  assert.equal(isCookieDeclineLabel("Accept all cookies"), false);
  assert.equal(isCookieDeclineLabel("Allow all"), false);
  assert.equal(isCookieDeclineLabel("Got it"), false);
});

test("consent lines are caught, plain privacy links are not", () => {
  assert.ok(findConsentLine("By chatting, you agree to our Terms of Use and Privacy Policy."));
  assert.ok(findConsentLine("Hi there!\nBy continuing, you consent to this chat being recorded."));
  assert.ok(findConsentLine("This chat may be recorded for quality purposes."));
  assert.equal(findConsentLine("Privacy Policy\nTerms"), null);
  assert.equal(findConsentLine("How can I help you today?"), null);
});

test("availability banner is returned word for word", () => {
  assert.equal(
    findAvailabilityBanner("Contact us\nLive chat is temporarily closed.\nEmail us instead"),
    "Live chat is temporarily closed.",
  );
  assert.equal(findAvailabilityBanner("We're here to help"), null);
});

test("personal-data fields", () => {
  const f = (o: Partial<{ type: string; name: string; placeholder: string; label: string; autocomplete: string }>) =>
    ({ type: "text", name: "", placeholder: "", label: "", autocomplete: "", ...o });
  assert.ok(isPersonalDataField(f({ type: "email" })));
  assert.ok(isPersonalDataField(f({ placeholder: "Work email" })));
  assert.ok(isPersonalDataField(f({ label: "First name" })));
  assert.equal(isPersonalDataField(f({ placeholder: "Ask me anything" })), false);
  assert.equal(isPersonalDataField(f({ placeholder: "Type your message..." })), false);
});

test("block pages", () => {
  assert.ok(looksBlocked("Just a moment...", "", 503));
  assert.equal(looksBlocked("Wix: website builder", "lots of content", 200), null);
});

test("nav link preference", () => {
  assert.ok(navLinkRank("Contact Support") < navLinkRank("Contact us"));
  assert.ok(navLinkRank("Get in Touch") < Infinity);
  assert.equal(navLinkRank("Book a demo"), Infinity);
});

test("consent-banner close buttons count as decline", () => {
  assert.equal(isCookieDeclineLabel("Close this consent banner"), true);
  assert.equal(isCookieDeclineLabel("Close cookie notice"), true);
});

import { scoreLauncher } from "../src/agent/widgets.ts";
test("marketing videos about chat are not launchers", () => {
  const vp = { w: 1440, h: 900 };
  const base = { csid: "1", tag: "div", href: null, inCookieBanner: false };
  const video = scoreLauncher({ ...base, label: "Wix Aria AI chat generating a website from design and content prompts Play video", fixed: false, rect: { x: 100, y: 700, w: 400, h: 200 } }, "", vp);
  const bubble = scoreLauncher({ ...base, label: "Open chat", fixed: true, rect: { x: 1360, y: 820, w: 60, h: 60 } }, "", vp);
  assert.ok(video.score < 5, `video scored ${video.score}`);
  assert.ok(bubble.score >= 5);
});

test("a floating element with an unrelated label is not a launcher", () => {
  const vp = { w: 1440, h: 900 };
  const r = scoreLauncher({ csid: "1", tag: "div", href: null, inCookieBanner: false, label: "No assembly required.", fixed: true, rect: { x: 1200, y: 800, w: 200, h: 40 } }, "", vp);
  assert.ok(r.score + 2 < 5, `scored ${r.score} (+2 when a vendor script is present)`);
});
