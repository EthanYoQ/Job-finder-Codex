import test from "node:test";
import assert from "node:assert/strict";
import { createServer as createHttpServer, request as httpRequest } from "node:http";
import { connect as netConnect } from "node:net";
import { createEgressProxyServer } from "../../pipeline/egress-proxy.mjs";
import {
  buildOfficialEgressPacScript,
  matchesOfficialEgressProxyHost,
  officialEgressFetchDispatcher,
  officialEgressFetchTarget,
  officialPlaywrightProxyArgs,
  officialPlaywrightProxyOption
} from "../src/crawler/officialEgressProxy.ts";
import { officialDomProxyArgs } from "../src/crawler/local-browser/official-dom.mjs";
import { fetchWithOfficialTimeout } from "../src/crawler/officialHttpRuntimeLimits.ts";

const env = { JOBFINDER_EGRESS_PROXY_URL: "http://127.0.0.1:18080" };

test("matchesOfficialEgressProxyHost routes only allowlisted China/rate-limited Workday hosts", () => {
  assert.equal(matchesOfficialEgressProxyHost("https://hspharm.zhiye.com/social", env), true);
  assert.equal(matchesOfficialEgressProxyHost("https://www.ajinga.com/msdchina/professionals", env), true);
  assert.equal(matchesOfficialEgressProxyHost("https://coapi.51job.com/job_list.php?ctmid=3479", env), true);
  assert.equal(matchesOfficialEgressProxyHost("https://www.novonordisk.com.cn/bin/nncorp/careersearch", env), true);
  assert.equal(matchesOfficialEgressProxyHost("https://ehr.e-cspc.com:8081/RedseaPlatform/x", env), true);
  assert.equal(matchesOfficialEgressProxyHost("https://daiichisankyo.cnstaff.com/recruit", env), true);
  assert.equal(matchesOfficialEgressProxyHost("https://www.qilu-pharma.com/JobPosting_list.html", env), true);
  assert.equal(matchesOfficialEgressProxyHost("https://jobs.sanofi.cn/foo", env), true);
  assert.equal(matchesOfficialEgressProxyHost("https://pfizer.wd1.myworkdayjobs.com/wday/cxs/pfizer/PfizerCareers/jobs", env), true);
  assert.equal(matchesOfficialEgressProxyHost("https://biibhr.wd3.myworkdayjobs.com/wday/cxs/biibhr/external/jobs", env), true);
  assert.equal(matchesOfficialEgressProxyHost("https://cdn.myworkdaycdn.com/app.js", env), true);
  assert.equal(matchesOfficialEgressProxyHost("https://www.myworkday.com/", env), true);

  assert.equal(matchesOfficialEgressProxyHost("https://www.novartis.com.cn/careers", env), false);
  assert.equal(matchesOfficialEgressProxyHost("https://jj.wd5.myworkdayjobs.com/wday/cxs/jj/JJ/jobs", env), false);
  assert.equal(matchesOfficialEgressProxyHost("https://hspharm.zhiye.com/social", {}), false);
  assert.equal(matchesOfficialEgressProxyHost("https://hspharm.zhiye.com/social", { JOBFINDER_EGRESS_PROXY_URL: "not-a-url" }), false);
  assert.equal(matchesOfficialEgressProxyHost("https://hspharm.zhiye.com/social", { JOBFINDER_EGRESS_PROXY_URL: "http://evil.example:18080" }), false);
  assert.equal(matchesOfficialEgressProxyHost("https://hspharm.zhiye.com/social", { JOBFINDER_EGRESS_PROXY_URL: "http://[::1]:18080" }), true);
});

test("officialEgressFetchTarget, officialPlaywrightProxyArgs, and fetchWithOfficialTimeout route selectively", async (t) => {
  assert.equal(officialEgressFetchDispatcher("https://www.novartis.com.cn/careers", env), undefined);
  assert.equal(officialPlaywrightProxyOption("https://www.novartis.com.cn/careers", env), undefined);
  assert.deepEqual(officialPlaywrightProxyOption("https://hspharm.zhiye.com/social", env), { server: "http://127.0.0.1:18080" });
  assert.deepEqual(officialPlaywrightProxyArgs("https://www.novartis.com.cn/careers", env), []);

  const pacArgs = officialPlaywrightProxyArgs("https://hspharm.zhiye.com/social", env);
  assert.equal(pacArgs.length, 1);
  assert.ok(pacArgs[0].startsWith("--proxy-pac-url=data:application/x-ns-proxy-autoconfig;base64,"));
  const decodedPac = Buffer.from(pacArgs[0].split(",", 2)[1], "base64").toString("utf8");
  const findProxy = new Function(`${decodedPac}\nreturn FindProxyForURL;`)();
  assert.equal(findProxy("https://hspharm.zhiye.com/social", "hspharm.zhiye.com"), "PROXY 127.0.0.1:18080");
  assert.equal(findProxy("https://cdn.myworkdaycdn.com/main.js", "cdn.myworkdaycdn.com"), "PROXY 127.0.0.1:18080");
  assert.equal(findProxy("https://res.wx.qq.com/a.js", "res.wx.qq.com"), "DIRECT");
  assert.ok(buildOfficialEgressPacScript("127.0.0.1:18080", [".zhiye.com"]).includes("PROXY 127.0.0.1:18080"));

  let created = 0;
  const sentinel = { kind: "proxy-agent" };
  const dispatcher = officialEgressFetchDispatcher("https://hspharm.zhiye.com/social", env, (proxyUrl) => {
    created += 1;
    assert.equal(proxyUrl, "http://127.0.0.1:18080");
    return sentinel;
  });
  assert.equal(created, 1);
  assert.equal(dispatcher, sentinel);

  const realTarget = officialEgressFetchTarget("https://hspharm.zhiye.com/social", env);
  assert.ok(realTarget && typeof realTarget.fetchImpl === "function" && typeof realTarget.dispatcher === "object");

  const captured = [];
  const res = await fetchWithOfficialTimeout("https://hspharm.zhiye.com/social", { method: "GET" }, {
    egressResolver: (url) => url.includes("hspharm.zhiye.com")
      ? {
          dispatcher: sentinel,
          fetchImpl: async (input, init) => {
            captured.push({ input, dispatcher: init?.dispatcher });
            return new Response("ok", { status: 200 });
          }
        }
      : undefined
  });
  assert.equal(res.status, 200);
  assert.deepEqual(captured, [{ input: "https://hspharm.zhiye.com/social", dispatcher: sentinel }]);

  // Live proxy round-trip with matched undici fetch + ProxyAgent over createEgressProxyServer.
  const targetHits = [];
  const targetServer = createHttpServer((req, reply) => {
    targetHits.push(req.url);
    reply.writeHead(200, { "content-type": "text/plain" });
    reply.end("proxied-live-ok");
  });
  await new Promise((resolve) => targetServer.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => {
    targetServer.closeAllConnections?.();
    targetServer.close(resolve);
  }));
  const targetPort = targetServer.address().port;

  const proxyServer = createEgressProxyServer({
    connectUpstream: () => netConnect({ host: "127.0.0.1", port: targetPort }),
    upstreamHttpRequest: (options, cb) => httpRequest({ ...options, hostname: "127.0.0.1", port: targetPort }, cb)
  });
  await new Promise((resolve) => proxyServer.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => {
    proxyServer.closeAllConnections?.();
    proxyServer.close(resolve);
  }));
  const proxyPort = proxyServer.address().port;
  const liveTarget = officialEgressFetchTarget(
    "https://hspharm.zhiye.com/social",
    { JOBFINDER_EGRESS_PROXY_URL: `http://127.0.0.1:${proxyPort}` }
  );
  const liveRes = await liveTarget.fetchImpl("http://hspharm.zhiye.com/ping", {
    dispatcher: liveTarget.dispatcher,
    signal: AbortSignal.timeout(5_000)
  });
  assert.equal(liveRes.status, 200);
  assert.equal(await liveRes.text(), "proxied-live-ok");
  assert.deepEqual(targetHits, ["/ping"]);
  await liveTarget.dispatcher.destroy?.();
});

test("officialDomProxyArgs configures proxy PAC for CSPC and Boehringer DOM sources", () => {
  for (const [sourceId, sampleUrl, host] of [
    ["source-cspc-social", "https://ehr.e-cspc.com:8081/RedseaPlatform/x", "ehr.e-cspc.com"],
    ["source-boehringer-ingelheim-china-social", "https://campus.51job.com/BI/recruitSociety.html", "campus.51job.com"]
  ]) {
    const args = officialDomProxyArgs(sourceId, env);
    assert.equal(args.length, 1);
    assert.ok(args[0].startsWith("--proxy-pac-url=data:application/x-ns-proxy-autoconfig;base64,"));
    const decodedPac = Buffer.from(args[0].split(",", 2)[1], "base64").toString("utf8");
    const findProxy = new Function(`${decodedPac}\nreturn FindProxyForURL;`)();
    assert.equal(findProxy(sampleUrl, host), "PROXY 127.0.0.1:18080");
    assert.deepEqual(officialDomProxyArgs(sourceId, {}), []);
  }
  assert.deepEqual(officialDomProxyArgs("source-johnson-innovative-medicine-social", env), []);
});
