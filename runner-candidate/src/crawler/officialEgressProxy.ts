import { createRequire } from "node:module";

export const DEFAULT_OFFICIAL_EGRESS_PROXY_HOSTS = Object.freeze([
  ".zhiye.com",
  ".ajinga.com",
  ".51job.com",
  ".51jobcdn.com",
  ".novonordisk.com.cn",
  ".beisen.com",
  ".beisencdn.com",
  "ehr.e-cspc.com",
  "daiichisankyo.cnstaff.com",
  "www.qilu-pharma.com",
  "jobs.sanofi.cn",
  // 2026-12-19 retry via the publisher egress IP was challenged identically (429 page
  // Client IP 43.108.20.246 after 13 list requests + first detail; jj after ~5), so the
  // challenge is not egress-IP specific — the missing piece is the Cloudflare visitor
  // cookie (__cf_bm etc.), see workdayChallengeTransport cookie jar. jj.wd5 and
  // pfizer.wd1 stay direct from the collector.
  "biibhr.wd3.myworkdayjobs.com",
  ".myworkdaycdn.com",
  "www.myworkday.com"
]);

type RuntimeEnv = Readonly<Record<string, string | undefined>>;
export type OfficialEgressFetchTarget = {
  fetchImpl: typeof fetch;
  dispatcher: unknown;
};
type ProxyAgentFactory = (proxyUrl: string) => unknown;
type EgressTargetFactory = (proxyUrl: string) => OfficialEgressFetchTarget;

const require = createRequire(import.meta.url);
const cachedTargets = new Map<string, OfficialEgressFetchTarget>();

function parseProxyEndpoint(env: RuntimeEnv = process.env): { origin: string; host: string } | undefined {
  const raw = env.JOBFINDER_EGRESS_PROXY_URL?.trim();
  if (!raw) return undefined;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "[::1]") return undefined;
    return { origin: parsed.origin, host: parsed.host };
  } catch {
    return undefined;
  }
}

export function configuredOfficialEgressProxyHosts(env: RuntimeEnv = process.env): string[] {
  const extra = (env.JOBFINDER_EGRESS_PROXY_HOSTS ?? "")
    .split(",")
    .map(entry => entry.trim().toLowerCase())
    .filter(Boolean);
  return [...new Set([...DEFAULT_OFFICIAL_EGRESS_PROXY_HOSTS, ...extra])];
}

export function matchesOfficialEgressProxyHost(
  targetUrl: string,
  env: RuntimeEnv = process.env
): boolean {
  if (!parseProxyEndpoint(env)) return false;
  let hostname: string;
  try {
    hostname = new URL(targetUrl).hostname.trim().toLowerCase().replace(/\.+$/u, "");
  } catch {
    return false;
  }
  if (!hostname) return false;
  return configuredOfficialEgressProxyHosts(env).some(pattern => {
    if (pattern.startsWith(".")) {
      return hostname.endsWith(pattern) && hostname.length > pattern.length;
    }
    return hostname === pattern;
  });
}

function loadUndiciModule(): {
  fetch: typeof fetch;
  ProxyAgent: new (uri: string) => unknown;
} {
  return require("undici") as {
    fetch: typeof fetch;
    ProxyAgent: new (uri: string) => unknown;
  };
}

function defaultEgressTargetFactory(proxyUrl: string): OfficialEgressFetchTarget {
  const undici = loadUndiciModule();
  return {
    fetchImpl: undici.fetch,
    dispatcher: new undici.ProxyAgent(proxyUrl)
  };
}

/** Proxy origin to use for the given target URL, or undefined when the target is not proxied. */
export function officialEgressProxyProxyUrl(
  targetUrl: string,
  env: RuntimeEnv = process.env
): string | undefined {
  const proxy = parseProxyEndpoint(env);
  if (!proxy || !matchesOfficialEgressProxyHost(targetUrl, env)) return undefined;
  return proxy.origin;
}

export function officialEgressFetchTarget(
  targetUrl: string,
  env: RuntimeEnv = process.env,
  createTarget: EgressTargetFactory = defaultEgressTargetFactory
): OfficialEgressFetchTarget | undefined {
  const proxy = parseProxyEndpoint(env);
  if (!proxy || !matchesOfficialEgressProxyHost(targetUrl, env)) {
    return undefined;
  }
  if (createTarget !== defaultEgressTargetFactory) {
    return createTarget(proxy.origin);
  }
  let target = cachedTargets.get(proxy.origin);
  if (!target) {
    target = createTarget(proxy.origin);
    cachedTargets.set(proxy.origin, target);
  }
  return target;
}

export function officialEgressFetchDispatcher(
  targetUrl: string,
  env: RuntimeEnv = process.env,
  createProxyAgent?: ProxyAgentFactory
): unknown | undefined {
  if (!createProxyAgent) {
    return officialEgressFetchTarget(targetUrl, env)?.dispatcher;
  }
  const proxy = parseProxyEndpoint(env);
  if (!proxy || !matchesOfficialEgressProxyHost(targetUrl, env)) {
    return undefined;
  }
  return createProxyAgent(proxy.origin);
}

export function officialPlaywrightProxyOption(
  targetUrl: string,
  env: RuntimeEnv = process.env
): { server: string } | undefined {
  const proxy = parseProxyEndpoint(env);
  if (!proxy || !matchesOfficialEgressProxyHost(targetUrl, env)) {
    return undefined;
  }
  return { server: proxy.origin };
}

export function buildOfficialEgressPacScript(
  proxyHost: string,
  hosts: readonly string[]
): string {
  const rules = hosts
    .map(pattern => pattern.trim().toLowerCase().replace(/\.+$/u, ""))
    .filter(Boolean);
  return [
    "function FindProxyForURL(url, host) {",
    '  var h = String(host || "").toLowerCase().replace(/\\.+$/g, "");',
    `  var rules = ${JSON.stringify(rules)};`,
    "  for (var i = 0; i < rules.length; i++) {",
    "    var r = rules[i];",
    '    if (r.charAt(0) === ".") {',
    "      if (h.length > r.length && h.slice(h.length - r.length) === r) return " + JSON.stringify(`PROXY ${proxyHost}`) + ";",
    "    } else if (h === r) {",
    "      return " + JSON.stringify(`PROXY ${proxyHost}`) + ";",
    "    }",
    "  }",
    '  return "DIRECT";',
    "}"
  ].join("\n");
}

export function officialPlaywrightProxyArgs(
  targetUrl: string,
  env: RuntimeEnv = process.env
): string[] {
  const proxy = parseProxyEndpoint(env);
  if (!proxy || !matchesOfficialEgressProxyHost(targetUrl, env)) {
    return [];
  }
  const pacScript = buildOfficialEgressPacScript(proxy.host, configuredOfficialEgressProxyHosts(env));
  return [`--proxy-pac-url=data:application/x-ns-proxy-autoconfig;base64,${Buffer.from(pacScript, "utf8").toString("base64")}`];
}
