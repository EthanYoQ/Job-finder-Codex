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
  "pfizer.wd1.myworkdayjobs.com",
  "biibhr.wd3.myworkdayjobs.com"
]);

type RuntimeEnv = Readonly<Record<string, string | undefined>>;
type ProxyAgentFactory = (proxyUrl: string) => unknown;

const require = createRequire(import.meta.url);
const cachedAgents = new Map<string, unknown>();

function parseProxyUrl(env: RuntimeEnv = process.env): string | undefined {
  const raw = env.JOBFINDER_EGRESS_PROXY_URL?.trim();
  if (!raw) return undefined;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    if (!parsed.hostname) return undefined;
    return parsed.origin;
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
  if (!parseProxyUrl(env)) return false;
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

function defaultProxyAgentFactory(proxyUrl: string): unknown {
  const undici = require("undici") as { ProxyAgent: new (uri: string) => unknown };
  return new undici.ProxyAgent(proxyUrl);
}

export function officialEgressFetchDispatcher(
  targetUrl: string,
  env: RuntimeEnv = process.env,
  createProxyAgent: ProxyAgentFactory = defaultProxyAgentFactory
): unknown | undefined {
  const proxyUrl = parseProxyUrl(env);
  if (!proxyUrl || !matchesOfficialEgressProxyHost(targetUrl, env)) {
    return undefined;
  }
  if (createProxyAgent !== defaultProxyAgentFactory) {
    return createProxyAgent(proxyUrl);
  }
  let agent = cachedAgents.get(proxyUrl);
  if (!agent) {
    agent = createProxyAgent(proxyUrl);
    cachedAgents.set(proxyUrl, agent);
  }
  return agent;
}

export function officialPlaywrightProxyOption(
  targetUrl: string,
  env: RuntimeEnv = process.env
): { server: string } | undefined {
  const proxyUrl = parseProxyUrl(env);
  if (!proxyUrl || !matchesOfficialEgressProxyHost(targetUrl, env)) {
    return undefined;
  }
  return { server: proxyUrl };
}
