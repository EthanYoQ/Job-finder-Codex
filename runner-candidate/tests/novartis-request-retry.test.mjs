import test from 'node:test';
import assert from 'node:assert/strict';
import {candidateCompanies} from '../src/data/companyRegistry.ts';
import {buildStagedSourceCrawlPlans} from '../src/crawler/sourcePlan.ts';
import {acquireNovartisNativePartitions} from '../src/crawler/novartisNativePartitions.ts';
import {runSourceCrawl} from '../src/crawler/runSourceCrawl.ts';

const plan = buildStagedSourceCrawlPlans(candidateCompanies).find(entry => entry.source.id === 'source-novartis-social');
const ids = ['REQ-10000001', 'REQ-10000002'];
const row = id => `<tr><td class="views-field-field-job-title"><a href="https://www.novartis.com.cn/careers/career-search/job/details/${id.toLowerCase()}-test">Job ${id}</a></td><td class="views-field-field-job-country">China</td><td class="views-field-field-job-work-location">Shanghai</td></tr>`;

const rootFilters = '<select name="functional_area[]"><option value="FCT_QA">QA</option></select><select name="country[]"><option value="LOC_CN" selected>China</option></select><select name="field_job_posted_date"><option value="All" selected>All</option></select>';

// statuses：发到功能分区页的前几次请求依次返回的状态码，之后都正常；'half' 表示 200 但页面缺少列表。
async function acquire(statuses) {
  const page = rows => `<div class="view-header">Showing 2 results</div><table class="views-table"><tbody>${rows.map(row).join('')}</tbody></table>`;
  const pending = [...statuses]; const waits = []; let partitionRequests = 0;
  const fetched = await acquireNovartisNativePartitions(plan, async ({url}) => {
    const partition = new URL(url).searchParams.has('functional_area[0]');
    if (partition) partitionRequests += 1;
    const next = partition && pending.length ? pending.shift() : 200;
    const half = next === 'half';
    return {status: half ? 200 : next, body: half ? '<html><title>职位搜索</title></html>' : url === plan.source.officialEntryUrl ? page([]) + rootFilters : page(ids),
      finalUrl: url, contentType: 'text/html', capturedAt: new Date().toISOString()};
  }, async ms => { waits.push(ms); });
  return {fetched, waits, partitionRequests};
}

test('诺华单个请求偶发 500 或只返回半个页面时原地重试，整轮仍抓全', async () => {
  const {fetched, waits, partitionRequests} = await acquire([500, 'half', 502]);
  assert.equal(fetched.ok, true, fetched.failureReason);
  assert.deepEqual([waits.length, partitionRequests], [3, 4]);
  const result = await runSourceCrawl(plan, {fetch: async () => fetched, isBaseline: false});
  assert.equal(result.truth.completenessVerified, true);
  assert.equal(result.jobs.length, 2);
});

test('诺华持续异常时有限次后失败；403 和 429 不重试', async () => {
  for (const failure of [500, 'half']) {
    assert.deepEqual(await acquire(Array(4).fill(failure)).then(x => [x.fetched.ok, x.partitionRequests]), [false, 4], String(failure));
  }
  for (const status of [403, 429]) {
    assert.deepEqual(await acquire([status]).then(x => [x.fetched.ok, x.waits.length, x.partitionRequests]), [false, 0, 1], String(status));
  }
});
