import { createServer, request as httpRequest } from "node:http";
import { connect, isIP } from "node:net";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_EGRESS_ALLOWED_HOSTS = Object.freeze([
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
  "biibhr.wd3.myworkdayjobs.com",
  "jj.wd5.myworkdayjobs.com",
  ".myworkdaycdn.com",
  "www.myworkday.com"
]);

export const DEFAULT_EGRESS_ALLOWED_PORTS = Object.freeze([80, 443, 8081]);

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade"
]);

function filterHopByHopHeaders(rawHeaders) {
  const nominated = new Set();
  const connection = rawHeaders?.connection;
  const connectionValues = Array.isArray(connection) ? connection : connection ? [connection] : [];
  for (const entry of connectionValues) {
    for (const token of String(entry).split(",")) {
      const name = token.trim().toLowerCase();
      if (name) nominated.add(name);
    }
  }
  const headers = {};
  for (const [key, value] of Object.entries(rawHeaders ?? {})) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower) || nominated.has(lower)) continue;
    headers[key] = value;
  }
  return headers;
}

export function parseAllowlistHosts(raw = process.env.JOBFINDER_EGRESS_ALLOW_HOSTS) {
  const extra = (raw ?? "")
    .split(",")
    .map(entry => entry.trim().toLowerCase())
    .filter(Boolean);
  return [...new Set([...DEFAULT_EGRESS_ALLOWED_HOSTS, ...extra])];
}

export function normalizeHostname(rawHost) {
  const host = String(rawHost ?? "").trim().toLowerCase().replace(/\.+$/u, "");
  if (!host || host.length > 253) return null;
  if (host.startsWith("[") || host.endsWith("]") || isIP(host) !== 0) return null;
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    return null;
  }
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/u.test(host)) {
    return null;
  }
  return host;
}

export function isAllowedEgressTarget(
  rawHost,
  port,
  allowHosts = DEFAULT_EGRESS_ALLOWED_HOSTS,
  allowedPorts = DEFAULT_EGRESS_ALLOWED_PORTS
) {
  const host = normalizeHostname(rawHost);
  if (!host || !Number.isSafeInteger(port) || !allowedPorts.includes(port)) {
    return false;
  }
  return allowHosts.some(pattern => {
    const rule = pattern.trim().toLowerCase();
    if (!rule) return false;
    if (rule.startsWith(".")) {
      return host.endsWith(rule) && host.length > rule.length;
    }
    return host === rule;
  });
}

function parseConnectAuthority(authority) {
  const value = String(authority ?? "").trim();
  if (!value || value.includes("@") || value.includes("/") || value.startsWith("[")) {
    return null;
  }
  const match = /^([^:]+):(\d{1,5})$/u.exec(value);
  if (!match) return null;
  const port = Number(match[2]);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) return null;
  return { host: match[1], port };
}

function denySocket(socket, status = 403, message = "Forbidden") {
  if (socket.destroyed) return;
  if (!socket.writable) {
    socket.destroy();
    return;
  }
  const timer = setTimeout(() => {
    if (!socket.destroyed) socket.destroy();
  }, 1_000);
  timer.unref?.();
  socket.once("finish", () => {
    clearTimeout(timer);
    if (!socket.destroyed) socket.destroy();
  });
  socket.end(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

export function createEgressProxyServer({
  allowHosts = parseAllowlistHosts(),
  allowedPorts = DEFAULT_EGRESS_ALLOWED_PORTS,
  connectTimeoutMs = 15_000,
  idleTimeoutMs = 120_000,
  connectUpstream = ({ host, port }) => connect({ host, port }),
  upstreamHttpRequest = httpRequest
} = {}) {
  const server = createServer((req, res) => {
    let target;
    try {
      const hostHeader = req.headers.host;
      target = req.url?.startsWith("http://") || req.url?.startsWith("https://")
        ? new URL(req.url)
        : hostHeader
          ? new URL(req.url ?? "/", `http://${hostHeader}`)
          : null;
    } catch {
      target = null;
    }
    if (!target || target.protocol !== "http:") {
      res.writeHead(403, { Connection: "close" });
      res.end();
      return;
    }
    const port = target.port ? Number(target.port) : 80;
    if (!isAllowedEgressTarget(target.hostname, port, allowHosts, allowedPorts)) {
      res.writeHead(403, { Connection: "close" });
      res.end();
      return;
    }
    const headers = filterHopByHopHeaders(req.headers);
    headers.host = target.port ? `${target.hostname}:${port}` : target.hostname;
    const upstream = upstreamHttpRequest({
      hostname: target.hostname,
      port,
      method: req.method,
      path: `${target.pathname}${target.search}`,
      headers,
      timeout: idleTimeoutMs
    }, upstreamRes => {
      upstreamRes.on("error", () => {
        if (!res.destroyed) res.destroy();
      });
      upstreamRes.on("close", () => {
        if (!upstreamRes.complete && !res.destroyed) res.destroy();
      });
      res.writeHead(upstreamRes.statusCode ?? 502, filterHopByHopHeaders(upstreamRes.headers));
      upstreamRes.pipe(res);
    });
    upstream.on("timeout", () => upstream.destroy(new Error("Upstream request timeout")));
    upstream.on("error", () => {
      if (!res.headersSent) {
        res.writeHead(502, { Connection: "close" });
        res.end();
      } else {
        res.destroy();
      }
    });
    req.on("aborted", () => upstream.destroy());
    req.pipe(upstream);
  });

  server.requestTimeout = idleTimeoutMs;
  server.headersTimeout = 30_000;

  server.on("connect", (req, clientSocket, head) => {
    const parsed = parseConnectAuthority(req.url);
    if (!parsed || !isAllowedEgressTarget(parsed.host, parsed.port, allowHosts, allowedPorts)) {
      denySocket(clientSocket, 403, "Forbidden");
      return;
    }

    let settled = false;
    const upstream = connectUpstream({ host: parsed.host, port: parsed.port });
    upstream.setNoDelay(true);
    clientSocket.setNoDelay(true);

    const cleanup = () => {
      if (!clientSocket.destroyed) clientSocket.destroy();
      if (!upstream.destroyed) upstream.destroy();
    };

    upstream.setTimeout(connectTimeoutMs, () => {
      if (!settled) {
        settled = true;
        if (!upstream.destroyed) upstream.destroy();
        denySocket(clientSocket, 504, "Gateway Timeout");
      } else {
        cleanup();
      }
    });

    upstream.once("connect", () => {
      settled = true;
      upstream.setTimeout(idleTimeoutMs);
      clientSocket.setTimeout(idleTimeoutMs);
      if (clientSocket.destroyed || !clientSocket.writable) {
        cleanup();
        return;
      }
      clientSocket.write("HTTP/1.1 200 Connection Established\r\nProxy-Agent: jobfinder-egress-proxy\r\n\r\n");
      if (head && head.length > 0) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });

    clientSocket.on("timeout", cleanup);
    upstream.on("error", () => {
      if (!settled) {
        settled = true;
        if (!upstream.destroyed) upstream.destroy();
        denySocket(clientSocket, 502, "Bad Gateway");
      } else {
        cleanup();
      }
    });
    clientSocket.on("error", cleanup);
    clientSocket.on("close", () => { if (!upstream.destroyed) upstream.destroy(); });
    upstream.on("close", () => { if (!clientSocket.destroyed) clientSocket.destroy(); });
  });

  server.on("clientError", (_err, socket) => {
    denySocket(socket, 400, "Bad Request");
  });

  return server;
}

const isEntrypoint = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  const host = (process.env.JOBFINDER_EGRESS_PROXY_HOST ?? "127.0.0.1").trim();
  const port = Number(process.env.JOBFINDER_EGRESS_PROXY_PORT ?? "18080");
  if ((host !== "127.0.0.1" && host !== "::1") && process.env.JOBFINDER_EGRESS_ALLOW_NON_LOOPBACK !== "1") {
    throw new Error(`Refusing non-loopback bind host ${host}`);
  }
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid egress proxy port: ${process.env.JOBFINDER_EGRESS_PROXY_PORT}`);
  }
  const server = createEgressProxyServer();
  server.listen(port, host, () => {
    console.error(JSON.stringify({ status: "EGRESS_PROXY_LISTENING", host, port }));
  });
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 2000).unref();
    });
  }
}
