import test from "node:test";
import assert from "node:assert/strict";
import {
  matchesOfficialEgressProxyHost,
  officialEgressFetchDispatcher,
  officialPlaywrightProxyOption
} from "../src/crawler/officialEgressProxy.ts";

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

  assert.equal(matchesOfficialEgressProxyHost("https://www.novartis.com.cn/careers", env), false);
  assert.equal(matchesOfficialEgressProxyHost("https://jj.wd5.myworkdayjobs.com/wday/cxs/jj/JJ/jobs", env), false);
  assert.equal(matchesOfficialEgressProxyHost("https://hspharm.zhiye.com/social", {}), false);
  assert.equal(matchesOfficialEgressProxyHost("https://hspharm.zhiye.com/social", { JOBFINDER_EGRESS_PROXY_URL: "not-a-url" }), false);
});

test("officialEgressFetchDispatcher and officialPlaywrightProxyOption stay undefined for direct hosts", () => {
  assert.equal(officialEgressFetchDispatcher("https://www.novartis.com.cn/careers", env), undefined);
  assert.equal(officialPlaywrightProxyOption("https://www.novartis.com.cn/careers", env), undefined);
  assert.deepEqual(officialPlaywrightProxyOption("https://hspharm.zhiye.com/social", env), { server: "http://127.0.0.1:18080" });

  let created = 0;
  const sentinel = { kind: "proxy-agent" };
  const dispatcher = officialEgressFetchDispatcher("https://hspharm.zhiye.com/social", env, (proxyUrl) => {
    created += 1;
    assert.equal(proxyUrl, "http://127.0.0.1:18080");
    return sentinel;
  });
  assert.equal(created, 1);
  assert.equal(dispatcher, sentinel);

  const realDispatcher = officialEgressFetchDispatcher("https://hspharm.zhiye.com/social", env);
  assert.ok(realDispatcher && typeof realDispatcher === "object");
});
