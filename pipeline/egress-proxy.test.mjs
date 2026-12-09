import test from "node:test";
import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { createServer as createNetServer, connect as netConnect } from "node:net";
import { createEgressProxyServer, isAllowedEgressTarget, normalizeHostname } from "./egress-proxy.mjs";

function sendRawConnect(proxyPort, authority) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      host: "127.0.0.1",
      port: proxyPort,
      method: "CONNECT",
      path: authority
    });
    req.on("connect", (res, socket, head) => {
      resolve({ statusCode: res.statusCode, socket, head });
    });
    req.on("response", (res) => {
      res.resume();
      resolve({ statusCode: res.statusCode });
    });
    req.on("error", reject);
    req.end();
  });
}

test("isAllowedEgressTarget enforces domain allowlist, safe ports, and rejects IP literals", () => {
  assert.equal(isAllowedEgressTarget("hspharm.zhiye.com", 443), true);
  assert.equal(isAllowedEgressTarget("cttq.zhiye.com", 443), true);
  assert.equal(isAllowedEgressTarget("www.ajinga.com", 443), true);
  assert.equal(isAllowedEgressTarget("coapi.51job.com", 443), true);
  assert.equal(isAllowedEgressTarget("www.novonordisk.com.cn", 443), true);
  assert.equal(isAllowedEgressTarget("ehr.e-cspc.com", 8081), true);
  assert.equal(isAllowedEgressTarget("daiichisankyo.cnstaff.com", 443), true);
  assert.equal(isAllowedEgressTarget("www.qilu-pharma.com", 443), true);
  assert.equal(isAllowedEgressTarget("jobs.sanofi.cn", 443), true);
  assert.equal(isAllowedEgressTarget("pfizer.wd1.myworkdayjobs.com", 443), true);
  assert.equal(isAllowedEgressTarget("biibhr.wd3.myworkdayjobs.com", 443), true);
  assert.equal(isAllowedEgressTarget("jj.wd5.myworkdayjobs.com", 443), true);

  assert.equal(isAllowedEgressTarget("zhiye.com", 443), false);
  assert.equal(isAllowedEgressTarget("evilzhiye.com", 443), false);
  assert.equal(isAllowedEgressTarget("example.com", 443), false);
  assert.equal(isAllowedEgressTarget("hspharm.zhiye.com", 22), false);
  assert.equal(isAllowedEgressTarget("127.0.0.1", 443), false);
  assert.equal(isAllowedEgressTarget("169.254.169.254", 80), false);
  assert.equal(normalizeHostname("[::1]"), null);
  assert.equal(normalizeHostname("localhost"), null);
});

test("egress proxy rejects non-allowlisted CONNECT and plain HTTP hosts with 403", async (t) => {
  const proxy = createEgressProxyServer();
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => proxy.close(resolve)));
  const { port } = proxy.address();

  const blockedConnect = await sendRawConnect(port, "example.com:443");
  assert.equal(blockedConnect.statusCode, 403);
  blockedConnect.socket?.destroy();

  const blockedIp = await sendRawConnect(port, "127.0.0.1:443");
  assert.equal(blockedIp.statusCode, 403);
  blockedIp.socket?.destroy();

  const blockedPort = await sendRawConnect(port, "hspharm.zhiye.com:8443");
  assert.equal(blockedPort.statusCode, 403);
  blockedPort.socket?.destroy();

  const blockedHttp = await new Promise((resolve, reject) => {
    const req = httpRequest({
      host: "127.0.0.1",
      port,
      method: "GET",
      path: "http://example.com/",
      headers: { Host: "example.com" }
    }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on("error", reject);
    req.end();
  });
  assert.equal(blockedHttp, 403);
});

test("egress proxy tunnels allowlisted target hosts cleanly and flushes 502 errors", async (t) => {
  const echoServer = createNetServer((socket) => {
    socket.once("data", (chunk) => socket.end(chunk));
  });
  await new Promise((resolve) => echoServer.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => echoServer.close(resolve)));
  const { port: echoPort } = echoServer.address();

  let failUpstream = false;
  const proxy = createEgressProxyServer({
    connectUpstream: () => failUpstream
      ? netConnect({ host: "127.0.0.1", port: 1 })
      : netConnect({ host: "127.0.0.1", port: echoPort })
  });
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => proxy.close(resolve)));
  const { port } = proxy.address();

  const tunnel = await sendRawConnect(port, "hspharm.zhiye.com:443");
  assert.equal(tunnel.statusCode, 200);
  const echoed = await new Promise((resolve, reject) => {
    let body = "";
    tunnel.socket.setEncoding("utf8");
    tunnel.socket.on("data", (chunk) => { body += chunk; });
    tunnel.socket.on("end", () => resolve(body));
    tunnel.socket.on("error", reject);
    tunnel.socket.end("hello-egress-tunnel");
  });
  assert.equal(echoed, "hello-egress-tunnel");

  failUpstream = true;
  const gatewayErr = await sendRawConnect(port, "hspharm.zhiye.com:443");
  assert.equal(gatewayErr.statusCode, 502);
  gatewayErr.socket?.destroy();

  const malformed = await sendRawConnect(port, "user@hspharm.zhiye.com:443");
  assert.equal(malformed.statusCode, 403);
  malformed.socket?.destroy();
});

test("egress proxy strips fixed and Connection-nominated hop-by-hop headers and destroys truncated responses", async (t) => {
  const seenRequestHeaders = [];
  let truncateNext = false;
  const target = (await import("node:http")).createServer((req, res) => {
    seenRequestHeaders.push(req.headers);
    if (truncateNext) {
      res.writeHead(200, { "content-length": "20", "content-type": "text/plain" });
      res.write("partial", () => res.socket?.destroy());
      return;
    }
    res.writeHead(200, {
      "content-type": "text/plain",
      connection: "X-Upstream-Secret",
      "x-upstream-secret": "drop-me",
      "x-keep": "yes"
    });
    res.end("ok");
  });
  await new Promise((resolve) => target.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => target.close(resolve)));
  const { port: targetPort } = target.address();

  const proxy = createEgressProxyServer({
    allowHosts: ["target.zhiye.com"],
    allowedPorts: [targetPort],
    upstreamHttpRequest: (options, cb) => httpRequest({ ...options, hostname: "127.0.0.1", port: targetPort }, cb)
  });
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => proxy.close(resolve)));
  const { port: proxyPort } = proxy.address();

  const okRes = await new Promise((resolve, reject) => {
    const req = httpRequest({
      host: "127.0.0.1",
      port: proxyPort,
      method: "GET",
      path: `http://target.zhiye.com:${targetPort}/hello`,
      headers: {
        Host: `target.zhiye.com:${targetPort}`,
        Connection: "X-Local",
        "X-Local": "drop-req",
        "X-Forward-Me": "keep-req"
      }
    }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => { body += c; });
      res.on("end", () => resolve({ statusCode: res.statusCode, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end();
  });
  assert.equal(okRes.statusCode, 200);
  assert.equal(okRes.body, "ok");
  assert.equal(okRes.headers["x-keep"], "yes");
  assert.equal(okRes.headers["x-upstream-secret"], undefined);
  assert.equal(seenRequestHeaders[0]["x-local"], undefined);
  assert.equal(seenRequestHeaders[0]["x-forward-me"], "keep-req");

  truncateNext = true;
  await assert.rejects(() => new Promise((resolve, reject) => {
    const req = httpRequest({
      host: "127.0.0.1",
      port: proxyPort,
      method: "GET",
      path: `http://target.zhiye.com:${targetPort}/trunc`
    }, (res) => {
      res.resume();
      res.on("end", () => resolve("unexpected-end"));
      res.on("aborted", () => reject(new Error("aborted")));
      res.on("error", reject);
      res.on("close", () => { if (!res.complete) reject(new Error("truncated")); });
    });
    req.on("error", reject);
    req.end();
  }), /aborted|truncated|ECONNRESET|socket hang up/iu);
});
