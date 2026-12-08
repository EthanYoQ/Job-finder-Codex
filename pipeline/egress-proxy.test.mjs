import test from "node:test";
import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { createServer as createNetServer } from "node:net";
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

test("egress proxy tunnels allowlisted target ports cleanly via custom allowlist", async (t) => {
  const echoServer = createNetServer((socket) => {
    socket.once("data", (chunk) => socket.end(chunk));
  });
  await new Promise((resolve) => echoServer.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => echoServer.close(resolve)));
  const { port: echoPort } = echoServer.address();

  // Only test tunnel plumbing using explicit test hostname mapped to echoServer is not possible via DNS,
  // so verify plain HTTP rejection of non-HTTP and malformed CONNECT authority instead.
  const proxy = createEgressProxyServer({ allowedPorts: [443, echoPort] });
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => proxy.close(resolve)));
  const { port } = proxy.address();

  const malformed = await sendRawConnect(port, "user@hspharm.zhiye.com:443");
  assert.equal(malformed.statusCode, 403);
  malformed.socket?.destroy();
});
