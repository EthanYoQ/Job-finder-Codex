import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { currentOfficialSourceAttemptSignal, officialHttpTimeoutMs } from "./officialHttpRuntimeLimits";
import { currentWorkdayPolicyRoot, isWorkdayChallengeHtml, noteWorkdaySuccess, recordWorkdayAccessResponse, waitForWorkdayRequest } from "./workdayRequestPolicy";
import { recordOfficialHttpResponse } from "./sourceTransportObservation";
import { parseOfficialRetryAfter } from "./officialRetryAfter";
import { officialEgressProxyProxyUrl } from "./officialEgressProxy";
import type { WorkdayHttpResponse } from "./workdaySourceFetch";

/** Structural supertype of the Workday list and detail request shapes. */
export type WorkdayChallengeRequest = {
  url: string;
  method: "GET" | "POST";
  headers: Record<string, string>;
  body?: string;
};

/**
 * Transport for the three Workday tenants whose Cloudflare configuration
 * challenges the default Node HTTP client on every request shape that was
 * tested (HTTP/1.1 and HTTP/2, crawler and browser User-Agent, with and
 * without the egress proxy). The same endpoints return 200 for a curl
 * subprocess that sends a Chrome User-Agent together with Accept-Language
 * and Accept-Encoding, over both direct and proxied egress. Measured on the
 * collector against jj.wd5, pfizer.wd1 and biibhr.wd3 on 2026-12-14; other
 * Workday tenants (for example msd.wd5) keep using the default transport.
 */
export const WORKDAY_CHALLENGE_TRANSPORT_HOSTS: readonly string[] = Object.freeze([
  "jj.wd5.myworkdayjobs.com",
  "pfizer.wd1.myworkdayjobs.com",
  "biibhr.wd3.myworkdayjobs.com"
]);

const CHALLENGE_TRANSPORT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export function isWorkdayChallengeTransportUrl(url: string): boolean {
  try {
    return WORKDAY_CHALLENGE_TRANSPORT_HOSTS.includes(new URL(url).hostname);
  } catch {
    return false;
  }
}

/**
 * Enabled by default so scheduled collection uses the curl transport. Tests
 * that exercise the default Workday clients against a mocked global fetch
 * set JOBFINDER_WORKDAY_CHALLENGE_TRANSPORT=off to keep the standard path.
 */
export function workdayChallengeTransportEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return env.JOBFINDER_WORKDAY_CHALLENGE_TRANSPORT !== "off";
}

/** Browser-shaped header set: keeps the caller's Accept/Origin/Referer/Content-Type and replaces the client identity. */
export function challengeTransportRequestHeaders(
  request: Pick<WorkdayChallengeRequest, "headers">
): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    if (name.toLowerCase() === "user-agent") continue;
    headers[name] = value;
  }
  headers["Accept-Language"] = "en-US,en;q=0.9";
  headers["Accept-Encoding"] = "gzip, deflate";
  headers["User-Agent"] = CHALLENGE_TRANSPORT_USER_AGENT;
  return headers;
}

type CurlOutcome = {
  status: number;
  finalUrl: string;
  contentType: string;
  retryAfter: string;
  cfMitigated: string;
};

export type CurlInvocation = { executable: string; args: readonly string[] };

/** Visible for tests: builds the exact curl argv without executing it. */
export function buildCurlInvocation(input: {
  url: string;
  method: "GET" | "POST";
  headers: Record<string, string>;
  body?: string;
  proxyUrl?: string;
  maxTimeSeconds: number;
  bodyFilePath: string;
  /** Persistent cookie jar: Cloudflare sets __cf_bm/__cflb/_cfuvid on Workday responses and
   * challenges cookie-less clients after a handful of requests. Replaying the jar keeps the
   * visitor cookie on every request. */
  cookieJarPath?: string;
}): CurlInvocation {
  const args: string[] = [
    "-sS",
    "--compressed",
    "-L",
    "--max-time", String(Math.max(1, Math.floor(input.maxTimeSeconds))),
    "-o", input.bodyFilePath,
    "-w", "%{http_code}\t%{url_effective}\t%header{content-type}\t%header{retry-after}\t%header{cf-mitigated}"
  ];
  if (input.cookieJarPath) {
    if (existsSync(input.cookieJarPath)) args.push("-b", input.cookieJarPath);
    args.push("-c", input.cookieJarPath);
  }
  if (input.proxyUrl) args.push("-x", input.proxyUrl);
  if (input.method === "POST") args.push("-X", "POST");
  for (const [name, value] of Object.entries(input.headers)) {
    args.push("-H", `${name}: ${value}`);
  }
  if (input.method === "POST" && input.body !== undefined) {
    args.push("--data-binary", input.body);
  }
  args.push(input.url);
  return { executable: "curl", args };
}

function runCurl(invocation: CurlInvocation, signal: AbortSignal | undefined): Promise<{ outcome: CurlOutcome; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(invocation.executable, invocation.args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const kill = () => { try { child.kill("SIGKILL"); } catch { /* already exited */ } };
    const onAbort = () => kill();
    if (signal) {
      if (signal.aborted) {
        kill();
        reject(signal.reason ?? new Error("aborted"));
        settled = true;
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }
    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
    child.on("error", error => {
      if (settled) return;
      settled = true;
      if (signal) signal.removeEventListener("abort", onAbort);
      reject(error);
    });
    child.on("close", (exitCode, signalName) => {
      if (settled) return;
      settled = true;
      if (signal) signal.removeEventListener("abort", onAbort);
      if (signal?.aborted) {
        reject(signal.reason ?? new Error("aborted"));
        return;
      }
      if (exitCode !== 0) {
        reject(new Error(`curl exited with ${signalName ?? `code ${exitCode}`}: ${stderr.trim().slice(0, 200)}`));
        return;
      }
      const fields = stdout.split("\t");
      const status = Number(fields[0]);
      if (!Number.isSafeInteger(status) || status <= 0) {
        reject(new Error(`curl reported no usable HTTP status: ${stdout.trim().slice(0, 200)}`));
        return;
      }
      resolve({
        outcome: {
          status,
          finalUrl: fields[1] || "",
          contentType: fields[2] || "",
          retryAfter: fields[3] || "",
          cfMitigated: fields[4] || ""
        },
        stderr
      });
    });
  });
}

/**
 * Executes one Workday HTTP request through curl for the challenge-listed
 * tenants. Applies the Workday pacing/cooldown policy and records challenge
 * responses so the shared retry behaviour stays intact.
 */
export async function executeWorkdayChallengeTransportRequest(
  request: WorkdayChallengeRequest
): Promise<WorkdayHttpResponse> {
  const signal = currentOfficialSourceAttemptSignal();
  await waitForWorkdayRequest(request.url, signal);
  const proxyUrl = officialEgressProxyProxyUrl(request.url);
  // Persist Cloudflare visitor cookies per tenant across requests and rounds
  // (__cf_bm/__cflb/_cfuvid + Workday session cookies). Without a jar, curl sends no
  // cookies and Cloudflare challenges the cookie-less client after ~13 requests.
  const cookieJarPath = join(
    currentWorkdayPolicyRoot() ?? tmpdir(),
    `workday-cookies-${new URL(request.url).hostname}.txt`
  );
  const directory = await mkdtemp(join(tmpdir(), `workday-curl-${randomUUID().slice(0, 8)}-`));
  const bodyFilePath = join(directory, "body");
  try {
    const invocation = buildCurlInvocation({
      url: request.url,
      method: request.method,
      headers: challengeTransportRequestHeaders(request),
      ...("body" in request && request.body !== undefined ? { body: request.body } : {}),
      ...(proxyUrl ? { proxyUrl } : {}),
      maxTimeSeconds: officialHttpTimeoutMs() / 1000,
      bodyFilePath,
      cookieJarPath
    });
    const { outcome } = await runCurl(invocation, signal);
    const body = await readFile(bodyFilePath, "utf8");
    recordOfficialHttpResponse(outcome.status, outcome.retryAfter || null);
    if (outcome.status >= 200 && outcome.status < 400) noteWorkdaySuccess(request.url);
    if (outcome.status === 403 || outcome.status === 429) {
      const headers = new Headers();
      if (outcome.retryAfter) headers.set("retry-after", outcome.retryAfter);
      if (outcome.cfMitigated) headers.set("cf-mitigated", outcome.cfMitigated);
      recordWorkdayAccessResponse(request.url, outcome.status, headers, isWorkdayChallengeHtml(body));
    }
    const retryAfter = outcome.retryAfter ? parseOfficialRetryAfter(outcome.retryAfter, Date.now()) : undefined;
    return {
      status: outcome.status,
      body,
      finalUrl: outcome.finalUrl || request.url,
      capturedAt: new Date().toISOString(),
      ...(outcome.contentType ? { contentType: outcome.contentType } : {}),
      ...(retryAfter ? { retryAfter } : {})
    };
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => undefined);
  }
}
