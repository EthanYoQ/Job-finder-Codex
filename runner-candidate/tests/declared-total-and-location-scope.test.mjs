import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';

const capturedAt = '2026-12-13T00:00:00.000Z';
// 可选：指向线上保存的官网原始响应目录，用真实数据重放同一组断言。
const archived = process.env.JOBFINDER_ARCHIVED_PAGES;
const archivedBodies = (dir, pattern) => readdirSync(join(archived, dir), {recursive: true})
  .filter(name => pattern.test(name)).map(name => JSON.parse(readFileSync(join(archived, dir, name), 'utf8')));

for (const candidate of ['runner-candidate', 'web-candidate']) {
  const root = `../../${candidate}`;
  const {candidateCompanies} = await import(`${root}/src/data/companyRegistry.ts`);
  const {buildStagedSourceCrawlPlans} = await import(`${root}/src/crawler/sourcePlan.ts`);
  const {createOfficialJsonSourceFetch} = await import(`${root}/src/crawler/officialJsonSourceFetch.ts`);
  const {runSourceCrawl, replayStrictSourceQualityEvidence} = await import(`${root}/src/crawler/runSourceCrawl.ts`);
  const plans = buildStagedSourceCrawlPlans(candidateCompanies);

  async function crawl(sourceId, bodyFor) {
    const plan = plans.find(entry => entry.source.id === sourceId);
    const urls = [];
    const fetch = createOfficialJsonSourceFetch({now: () => new Date(capturedAt), http: async ({url}) => {
      urls.push(url);
      return {status: 200, body: JSON.stringify(bodyFor(new URL(url))), finalUrl: url, contentType: 'application/json', capturedAt};
    }});
    const result = await runSourceCrawl(plan, {fetch, isBaseline: false});
    const replayed = () => replayStrictSourceQualityEvidence({
      plan, evidence: result.fetchEvidence, paginationEvaluation: result.paginationEvaluation,
      reconciliation: result.reconciliation, jobs: result.jobs, capturedAt
    });
    return {result, urls, replayed};
  }

  const bmsRows = total => Array.from({length: total}, (_, i) => ({
    id: 137484251800 + i, name: `Synthetic Role ${i + 1}`, positionUrl: `/careers/job/${137484251800 + i}`,
    locations: ['Shanghai - CN'], standardizedLocations: ['Shanghai, Shanghai, CN'], postedTs: 1793836800,
    workLocationOption: 'onsite', locationFlexibility: null
  }));
  const bmsPage = (rows, total = rows.length) => url => {
    const start = Number(url.searchParams.get('start'));
    return {status: 200, data: {count: total, positions: rows.slice(start, start + 10)}};
  };
  const daiichiPage = rows => url => {
    const page = Number(/\/p\/(\d+)/u.exec(decodeURIComponent(url.href))?.[1] ?? url.searchParams.get('p') ?? 1);
    return {list: rows.slice((page - 1) * 15, page * 15), total: rows.length,
      page: {code: '', limit: `${(page - 1) * 15},15`, now: page, pageSize: 15, total: Math.ceil(rows.length / 15)}};
  };
  const daiichiRow = (id, location, extra = {}) => ({
    job_publish_id: String(id), job_id: String(id), job_name_show: `医药代表 ${id}`, job_address_name: location, ...extra
  });

  test(`${candidate} BMS 岗位数超过旧的 50 条上限时仍按官网总数抓全`, async () => {
    for (const total of [59, 230]) {
      const {result, urls, replayed} = await crawl('source-bms-china-social', bmsPage(bmsRows(total)));
      assert.equal(result.truth.completenessVerified, true, JSON.stringify(result.observation));
      assert.equal(result.jobs.length, total);
      assert.equal(urls.length, Math.ceil(total / 10));
      assert.equal(replayed(), true);
    }
  });

  test(`${candidate} BMS 官网中途返回空页时立即停止且不判为抓全`, async () => {
    const {result, urls} = await crawl('source-bms-china-social', bmsPage(bmsRows(20), 59));
    assert.equal(result.truth.completenessVerified, false);
    assert.equal(urls.length, 3);
  });

  test(`${candidate} 第一三共没见过的国内地名和标题空格不影响整家上线`, async () => {
    const rows = [daiichiRow(1, '上海'), daiichiRow(2, '金华'), daiichiRow(3, '义乌'), daiichiRow(4, '横琴'),
      daiichiRow(5, '北京', {job_name_show: '区域经理 '})];
    const {result} = await crawl('source-daiichi-sankyo-china-social', daiichiPage(rows));
    assert.equal(result.truth.completenessVerified, true, JSON.stringify(result.observation));
    assert.deepEqual(result.jobs.map(job => job.locationRaw), ['上海', '金华', '义乌', '横琴', '北京']);
  });

  if (archived && candidate === 'runner-candidate') test(`${candidate} 线上原始响应重放`, async () => {
    const bms = new Map(archivedBodies('bms', /^p\d+\.json$/u).flatMap(body => body.data.positions).map(row => [row.id, row]));
    const bmsRun = await crawl('source-bms-china-social', bmsPage([...bms.values()]));
    assert.equal(bmsRun.result.truth.completenessVerified, true, JSON.stringify(bmsRun.result.observation));
    assert.equal(bmsRun.result.jobs.length, bms.size);
    const pages = new Map(archivedBodies('daiichi', /cnstaff-page-\d+/u).map(body => [body.page.now, body]));
    const run = await crawl('source-daiichi-sankyo-china-social', url => [...pages.values()].find(body => body.page.now === daiichiPage([])(url).page.now));
    assert.equal(run.result.truth.completenessVerified, true, JSON.stringify(run.result.observation));
    assert.equal(run.result.jobs.length, pages.get(1).total);
    console.log(candidate, {bms: bmsRun.result.jobs.length, daiichi: run.result.jobs.length,
      bmsPending: bmsRun.result.jobs.filter(job => job.cities.includes('城市待核')).length});
  });
}
