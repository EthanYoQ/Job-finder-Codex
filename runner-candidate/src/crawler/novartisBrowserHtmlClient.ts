import { currentOfficialSourceAttemptSignal } from "./officialHttpRuntimeLimits";
import type { HttpHtmlClient, HttpHtmlResponse } from "./httpHtmlSourceFetch";

/** Cloudflare managed-challenge markers served to non-browser clients (HTTP 403/429,
 * "Just a moment..." plus challenge-platform script and cf-chl markers). */
const CLOUDFLARE_CHALLENGE_MARKERS = [
  /\/cdn-cgi\/challenge-platform\//iu,
  /Enable JavaScript and cookies to continue/iu,
  /<title>\s*Just a moment\.\.\.\s*<\/title>/iu,
  /<title>\s*请稍候…?\s*<\/title>/iu,
  /cf-chl-/iu
];

export function isCloudflareChallengeHtmlResponse(
  response: Pick<HttpHtmlResponse, "status" | "body">
): boolean {
  if (response.status !== 403 && response.status !== 429) return false;
  return CLOUDFLARE_CHALLENGE_MARKERS.some((pattern) => pattern.test(response.body));
}

/**
 * Novartis' careers site sits behind a Cloudflare managed challenge that rejects plain
 * HTTP clients from every datacenter egress (collector and publisher alike) with 403
 * "Just a moment..." since 2026-12-17, while the production Chromium browser passes.
 * This client tries the normal HTTP transport first and, only when it receives a
 * Cloudflare challenge, switches the rest of the acquisition to the production browser.
 * Injected test transports never reach the browser because their 200 responses are not
 * challenges. Every response keeps the HttpHtmlClient shape so evidence, replay and
 * quality admission see the same HTML structure as before.
 */
export function createNovartisBrowserFallbackHttpClient(base: HttpHtmlClient): {
  http: HttpHtmlClient;
  close: () => Promise<void>;
} {
  let browser: import("playwright-core").Browser | undefined;
  let page: import("playwright-core").Page | undefined;
  let switchedToBrowser = false;

  const ensurePage = async (): Promise<import("playwright-core").Page> => {
    if (page) return page;
    const { chromium } = await import("playwright-core");
    const { FORMAL_CHROMIUM_ARGS, FORMAL_CHROMIUM_PATH } = await import("../readiness/formalBrowserPreflight");
    browser = await chromium.launch({
      ...(process.platform === "linux"
        ? { executablePath: FORMAL_CHROMIUM_PATH, args: [...FORMAL_CHROMIUM_ARGS] }
        : { channel: "chrome" as const }),
      headless: true,
      chromiumSandbox: true,
      timeout: 60_000
    });
    const context = await browser.newContext({ locale: "zh-CN" });
    page = await context.newPage();
    return page;
  };

  const browserFetch = async (request: Parameters<HttpHtmlClient>[0]): Promise<HttpHtmlResponse> => {
    const signal = currentOfficialSourceAttemptSignal();
    signal?.throwIfAborted();
    const activePage = await ensurePage();
    const response = await activePage.goto(request.url, { waitUntil: "domcontentloaded", timeout: 60_000 });
    if (!response) throw new Error("NOVARTIS_BROWSER_NAVIGATION_FAILED");
    let status = response.status();
    let body = await activePage.content();
    // A managed challenge is usually solved by the page's own JS; a reload after a short
    // pause then returns the real page (verified on 2026-12-19). Try a few times without
    // changing URL, user agent or cookies.
    let reloads = 0;
    while (reloads < 8 && isCloudflareChallengeHtmlResponse({ status, body })) {
      reloads += 1;
      await activePage.waitForTimeout(3_000);
      const reloaded = await activePage.reload({ waitUntil: "domcontentloaded", timeout: 60_000 }).catch(() => null);
      if (reloaded) status = reloaded.status();
      body = await activePage.content();
    }
    const selector = /\/job\/details\//iu.test(new URL(request.url).pathname) ? "article" : "table.views-table";
    if (!isCloudflareChallengeHtmlResponse({ status, body })) {
      // The list/table (or detail article) is server-rendered in the DOM at domcontentloaded;
      // never wait for the "load" event here: analytics and images can hold it for 15s per page.
      await activePage.locator(selector).first().waitFor({ state: "attached", timeout: 8_000 }).catch(() => undefined);
      body = await activePage.content();
    }
    signal?.throwIfAborted();
    return {
      status,
      body,
      finalUrl: request.url,
      contentType: "text/html; charset=utf-8",
      capturedAt: new Date().toISOString()
    };
  };

  const http: HttpHtmlClient = async (request) => {
    if (!switchedToBrowser) {
      const response = await base(request);
      if (!isCloudflareChallengeHtmlResponse(response)) return response;
      switchedToBrowser = true;
    }
    return browserFetch(request);
  };

  return {
    http,
    close: async () => {
      const activeBrowser = browser;
      browser = undefined;
      page = undefined;
      if (activeBrowser) await activeBrowser.close().catch(() => undefined);
    }
  };
}
