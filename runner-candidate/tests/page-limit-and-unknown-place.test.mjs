import test from 'node:test';
import assert from 'node:assert/strict';
import {candidateCompanies} from '../src/data/companyRegistry.ts';
import {buildStagedSourceCrawlPlans} from '../src/crawler/sourcePlan.ts';
import {runSourceCrawl} from '../src/crawler/runSourceCrawl.ts';
import {hasExactFosunMainlandGeography, mainlandDisplayCities} from '../src/crawler/fosunScopeGeography.ts';
import {createHotjobLegacySourceFetch} from '../src/crawler/hotjobLegacySourceFetch.ts';
import {beisenDomesticRecordScopeReview, createOfficialJsonSourceFetch, isCnstaffMainlandRecord} from '../src/crawler/officialJsonSourceFetch.ts';
import {explicitlyOutsideChina} from '../src/crawler/hotjobEvidence.ts';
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

test('写在“中国”后面的港澳台，以及明确的海外地点，不算国内', () => {
  for (const place of ['中国香港', '中国台湾', '中国 香港', '港澳台', '海外市场', '境外地区', '科特迪瓦']) {
    assert.equal(hasExactFosunMainlandGeography({LocNames: [place]}), false, place);
  }
  for (const place of ['瑞典', '丹麦', '悉尼', '港澳台', '境外地区', '中国香港']) {
    assert.equal(isCnstaffMainlandRecord({}, place), false, place);
  }
  for (const place of ['义乌市', '中国上海', '不限', '上海外高桥']) assert.equal(isCnstaffMainlandRecord({}, place), true, place);
});

test('华润岗位超过配置的 5 页时仍整家抓全，总数不实时不会一直翻页', async () => {
  const plan = plans.find(entry => entry.source.id === 'source-cr-pharma-social');
  for (const [declared, actual] of [[73, 73], [73, 60]]) {
    let requests = 0;
    const rows = Array.from({length: actual}, (_, i) => ({PostId: String(i + 1), PostName: `岗位 ${i + 1}`, WorkPlace: '上海'}));
    const fetch = createHotjobLegacySourceFetch({now: () => new Date(capturedAt), http: async ({url, body}) => {
      requests++;
      const page = Number(new URLSearchParams(body).get('currentPage'));
      return {status: 200, finalUrl: url, contentType: 'application/json', capturedAt, body: JSON.stringify({
        data: {details: rows.slice((page - 1) * 10, page * 10), rowCount: declared, currentPage: page}, pageCount: Math.ceil(declared / 10), rowSize: 10
      })};
    }});
    const result = await runSourceCrawl(plan, {fetch, isBaseline: false});
    assert.equal(result.truth.completenessVerified, declared === actual, JSON.stringify(result.observation));
    assert.equal(result.jobs.length, declared === actual ? 73 : 0);
    assert(requests <= 8, `请求 ${requests} 次`);
  }
});

test('优时比总数不实时遇到空页就停', async () => {
  const plan = plans.find(entry => entry.source.id === 'source-ucb-china-social'), entryUrl = plan.source.officialEntryUrl;
  const bootstrap = {widgetApiEndpoint: 'https://careers.ucb.com/widgets', country: 'global', deviceType: 'desktop', locale: 'zh_global',
    refNum: 'UCB1GLOBAL', pageName: 'search-results', pageId: 'page17-ds'};
  for (const [declared, actual] of [[260, 260], [60, 55]]) {
    let requests = 0;
    const rows = Array.from({length: actual}, (_, i) => ({jobSeqNo: `UCB${i + 1}`, reqId: String(i + 1), jobId: String(i + 1), title: `Role ${i + 1}`,
      location: 'Shanghai, Shanghai, China', city: 'Shanghai', state: 'Shanghai', country: 'China', applyUrl: '', externalApply: false,
      visibilityType: 'External', siteType: 'external', jobVisibility: ['external']}));
    const fetch = createOfficialJsonSourceFetch({now: () => new Date(capturedAt), http: async ({url, body}) => {
      requests++;
      const entry = url === entryUrl, {from = 0, size = 50} = entry ? {} : JSON.parse(body);
      return {status: 200, finalUrl: url, capturedAt, contentType: entry ? 'text/html' : 'application/json',
        body: entry ? `<script>var phApp=${JSON.stringify(bootstrap)};</script>` : JSON.stringify({refineSearch: {status: 200, from, totalHits: declared,
          data: {jobs: rows.slice(from, from + size), aggregations: [], ui_selections: {country: ['China']}}}})};
    }});
    const result = await runSourceCrawl(plan, {fetch, isBaseline: false});
    assert.equal(result.truth.completenessVerified, declared === actual, JSON.stringify(result.observation));
    assert(requests <= 8, `请求 ${requests} 次`);
  }
});

test('华润的港澳台岗位排除，含大陆城市的多地岗位保留', () => {
  for (const place of ['香港', '中国香港', '中国-香港', '台湾台北']) assert.equal(explicitlyOutsideChina(place), true, place);
  for (const place of ['中国', '上海', '香港/深圳', '上海外高桥', '义乌市']) assert.equal(explicitlyOutsideChina(place), false, place);
});
