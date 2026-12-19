import test from "node:test";
import assert from "node:assert/strict";
import { isCloudflareChallengeHtmlResponse } from "../src/crawler/novartisBrowserHtmlClient.ts";

test("Cloudflare challenge detection needs a 403/429 status plus a challenge marker", () => {
  assert.equal(isCloudflareChallengeHtmlResponse({ status: 403, body: "<html><head><title>Just a moment...</title></head></html>" }), true);
  assert.equal(isCloudflareChallengeHtmlResponse({ status: 403, body: '<script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"></script>' }), true);
  assert.equal(isCloudflareChallengeHtmlResponse({ status: 429, body: "<div>Enable JavaScript and cookies to continue</div>" }), true);
  assert.equal(isCloudflareChallengeHtmlResponse({ status: 403, body: "<html><head><title>请稍候…</title></head></html>" }), true);
  assert.equal(isCloudflareChallengeHtmlResponse({ status: 403, body: "<h1>Forbidden</h1><p>The server understood the request but refuses to authorize it.</p>" }), false);
  assert.equal(isCloudflareChallengeHtmlResponse({ status: 200, body: "<html><title>Just a moment...</title></html>" }), false);
  assert.equal(isCloudflareChallengeHtmlResponse({ status: 500, body: "Just a moment..." }), false);
  assert.equal(isCloudflareChallengeHtmlResponse({ status: 200, body: '<div class="view-header">Showing 292 results</div>' }), false);
});
