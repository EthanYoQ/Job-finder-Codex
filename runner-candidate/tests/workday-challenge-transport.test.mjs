import test from "node:test";
import assert from "node:assert/strict";
import {
  WORKDAY_CHALLENGE_TRANSPORT_HOSTS,
  buildCurlInvocation,
  challengeTransportRequestHeaders,
  isWorkdayChallengeTransportUrl,
  workdayChallengeTransportEnabled
} from "../src/crawler/workdayChallengeTransport.ts";

test("the curl transport is enabled by default and only tests turn it off", () => {
  assert.equal(workdayChallengeTransportEnabled({}), true);
  assert.equal(workdayChallengeTransportEnabled({ JOBFINDER_WORKDAY_CHALLENGE_TRANSPORT: "on" }), true);
  assert.equal(workdayChallengeTransportEnabled({ JOBFINDER_WORKDAY_CHALLENGE_TRANSPORT: "off" }), false);
});

const jj = "https://jj.wd5.myworkdayjobs.com/wday/cxs/jj/JJ/jobs";
const pfizer = "https://pfizer.wd1.myworkdayjobs.com/wday/cxs/pfizer/PfizerCareers/jobs";
const biogen = "https://biibhr.wd3.myworkdayjobs.com/wday/cxs/biibhr/external/jobs";
const msd = "https://msd.wd5.myworkdayjobs.com/wday/cxs/msd/SearchJobs/jobs";
const amgen = "https://amgen.wd1.myworkdayjobs.com/wday/cxs/amgen/Careers/jobs";

test("only the three challenge-listed tenants use the curl transport", () => {
  assert.equal(WORKDAY_CHALLENGE_TRANSPORT_HOSTS.length, 3);
  for (const url of [jj, pfizer, biogen]) assert.equal(isWorkdayChallengeTransportUrl(url), true);
  for (const url of [msd, amgen, "https://www.careers.jnj.com/en/jobs/", "not a url"]) {
    assert.equal(isWorkdayChallengeTransportUrl(url), false);
  }
});

test("headers keep the caller semantics and swap the client identity for the browser shape", () => {
  const headers = challengeTransportRequestHeaders({
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      Origin: "https://jj.wd5.myworkdayjobs.com",
      Referer: "https://jj.wd5.myworkdayjobs.com/JJ",
      "User-Agent": "job-search-crawler/0.1"
    }
  });
  assert.equal(headers["Content-Type"], "application/json");
  assert.equal(headers.Accept, "application/json");
  assert.equal(headers.Origin, "https://jj.wd5.myworkdayjobs.com");
  assert.equal(headers.Referer, "https://jj.wd5.myworkdayjobs.com/JJ");
  assert.notEqual(headers["User-Agent"], "job-search-crawler/0.1");
  assert.match(headers["User-Agent"], /^Mozilla\/5\.0 \(Windows NT 10\.0; Win64; x64\).*Chrome\/131\.0\.0\.0 Safari\/537\.36$/u);
  assert.equal(headers["Accept-Language"], "en-US,en;q=0.9");
  assert.equal(headers["Accept-Encoding"], "gzip, deflate");
  assert.equal(Object.keys(headers).filter(name => name.toLowerCase() === "user-agent").length, 1);
});

test("curl argv preserves method, headers, proxy and exact body bytes", () => {
  const body = JSON.stringify({ appliedFacets: {}, limit: 20, offset: 0, searchText: "China" });
  const { executable, args } = buildCurlInvocation({
    url: jj,
    method: "POST",
    headers: challengeTransportRequestHeaders({
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Referer: "https://jj.wd5.myworkdayjobs.com/JJ",
        "User-Agent": "job-search-crawler/0.1"
      }
    }),
    body,
    proxyUrl: "http://127.0.0.1:18080",
    maxTimeSeconds: 45,
    bodyFilePath: "/tmp/body"
  });
  assert.equal(executable, "curl");
  assert.deepEqual(args.slice(0, 7), ["-sS", "--compressed", "-L", "--max-time", "45", "-o", "/tmp/body"]);
  const writeOut = args[args.indexOf("-w") + 1];
  assert.ok(writeOut.includes("%{http_code}"));
  assert.ok(writeOut.includes("%{url_effective}"));
  assert.ok(writeOut.includes("%header{content-type}"));
  assert.ok(writeOut.includes("%header{retry-after}"));
  assert.ok(writeOut.includes("%header{cf-mitigated}"));
  const proxyIndex = args.indexOf("-x");
  assert.equal(args[proxyIndex + 1], "http://127.0.0.1:18080");
  assert.ok(args.includes("-X"));
  assert.equal(args[args.indexOf("-X") + 1], "POST");
  const headerIndex = args.indexOf("-H");
  assert.equal(args[headerIndex + 1], "Content-Type: application/json");
  assert.equal(args[args.indexOf("--data-binary") + 1], body);
  assert.equal(args.at(-1), jj);
});

test("GET invocations carry no method flag and no body", () => {
  const { args } = buildCurlInvocation({
    url: `${pfizer.replace(/\/jobs$/u, "")}/job/R123456`,
    method: "GET",
    headers: { Accept: "application/json" },
    maxTimeSeconds: 45,
    bodyFilePath: "/tmp/body"
  });
  assert.ok(!args.includes("-X"));
  assert.ok(!args.includes("--data-binary"));
  assert.equal(args.indexOf("-x"), -1);
});

test("curl invocations persist Cloudflare visitor cookies in a jar", async () => {
  const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const directory = await mkdtemp(join(tmpdir(), "workday-cookie-jar-"));
  try {
    const jar = join(directory, "workday-cookies-jj.wd5.myworkdayjobs.com.txt");
    // Missing jar: only -c (write) is passed so curl starts a fresh jar without failing.
    const fresh = buildCurlInvocation({ url: jj, method: "POST", headers: { Accept: "application/json" }, body: "{}",
      maxTimeSeconds: 45, bodyFilePath: "/tmp/body", cookieJarPath: jar });
    assert.equal(fresh.args[fresh.args.indexOf("-c") + 1], jar);
    assert.equal(fresh.args.indexOf("-b"), -1);
    // Existing jar: both -b (replay __cf_bm/__cflb/_cfuvid) and -c are passed.
    await writeFile(jar, "#HttpOnly_.jj.wd5.myworkdayjobs.com\tTRUE\t/\tTRUE\t0\t__cf_bm\tabc\n", "utf8");
    const replayed = buildCurlInvocation({ url: jj, method: "GET", headers: { Accept: "application/json" },
      maxTimeSeconds: 45, bodyFilePath: "/tmp/body", cookieJarPath: jar });
    assert.equal(replayed.args[replayed.args.indexOf("-b") + 1], jar);
    assert.equal(replayed.args[replayed.args.indexOf("-c") + 1], jar);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
