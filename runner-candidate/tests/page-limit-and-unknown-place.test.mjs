import test from 'node:test';
import assert from 'node:assert/strict';
import {candidateCompanies} from '../src/data/companyRegistry.ts';
import {buildStagedSourceCrawlPlans} from '../src/crawler/sourcePlan.ts';
import {runSourceCrawl} from '../src/crawler/runSourceCrawl.ts';
import {hasExactFosunMainlandGeography, mainlandDisplayCities} from '../src/crawler/fosunScopeGeography.ts';
import {beisenDomesticRecordScopeReview, createOfficialJsonSourceFetch} from '../src/crawler/officialJsonSourceFetch.ts';
import {classifyKelunLocation} from '../src/crawler/kelunMainlandScope.ts';

const capturedAt = '2026-12-13T00:00:00.000Z';
const plans = buildStagedSourceCrawlPlans(candidateCompanies);
async function crawl(sourceId, respond) {
  const plan = plans.find(entry => entry.source.id === sourceId);
  const fetch = createOfficialJsonSourceFetch({now: () => new Date(capturedAt), http: async request => ({
    status: 200, body: JSON.stringify(respond(request)), finalUrl: request.url, contentType: 'application/json', capturedAt
  })});
  return runSourceCrawl(plan, {fetch, isBaseline: false});
}

test('豪森岗位超过配置的 10 页、出现县级市时仍整家抓全', async () => {
  const rows = Array.from({length: 1130}, (_, i) => ({
    Id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, JobAdName: `医药代表 ${i}`,
    Category: '社会招聘', CategoryId: '1', Status: 1, LocNames: [i === 7 ? '昆山市' : '上海市']
  }));
  const result = await crawl('source-hansoh-social', ({body}) => {
    const {PageIndex, PageSize} = JSON.parse(body);
    return {Code: 200, Count: rows.length, PageIndex, Data: rows.slice(PageIndex * PageSize, (PageIndex + 1) * PageSize)};
  });
  assert.equal(result.truth.completenessVerified, true, JSON.stringify(result.observation));
  assert.equal(result.jobs.length, 1130);
  const county = result.jobs.find(job => job.officialTitle === '医药代表 7');
  assert.deepEqual([county.locationRaw, county.cities], ['昆山市', ['城市待核']]);
});

test('第一三共岗位超过配置的 10 页时仍整家抓全', async () => {
  const rows = Array.from({length: 200}, (_, i) => ({
    job_publish_id: String(i + 1), job_id: String(i + 1), job_name_show: `医药代表 ${i + 1}`, job_address_name: '上海'
  }));
  const result = await crawl('source-daiichi-sankyo-china-social', ({url}) => {
    const page = Number(new URL(url).searchParams.get('p') ?? 1);
    return {list: rows.slice((page - 1) * 15, page * 15), total: rows.length,
      page: {code: '', limit: `${(page - 1) * 15},15`, now: page, pageSize: 15, total: Math.ceil(rows.length / 15)}};
  });
  assert.equal(result.truth.completenessVerified, true, JSON.stringify(result.observation));
  assert.equal(result.jobs.length, 200);
});

test('国内招聘站的县级市和陌生中文地名保留岗位并记为城市待核', () => {
  for (const place of ['昆山市', '昆山', '启东市', '某某新区', '上海市 / 昆山市']) {
    assert(hasExactFosunMainlandGeography({LocNames: [place]}), place);
    assert.equal(beisenDomesticRecordScopeReview(undefined, [place], place, 'DOMESTIC_OFFICIAL_TENANT').scope, 'CHINA', place);
  }
  assert.deepEqual(mainlandDisplayCities(['昆山市']), ['城市待核']);
  assert.equal(classifyKelunLocation('昆山市'), 'MAINLAND');
});

test('境外、泛指和无法判断的地点仍不算国内', () => {
  for (const place of ['新加坡', '香港', '首尔', '江苏省·东京', '海外', '远程', '未披露', 'Unmapped locality']) {
    assert.equal(hasExactFosunMainlandGeography({LocNames: [place]}), false, place);
  }
});
