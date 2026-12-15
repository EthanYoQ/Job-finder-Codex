import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyJob} from '../../web-candidate/src/domain/jobClassification.ts';
import {resolvedPublishedJobCities} from '../../web-candidate/src/domain/jobLocation.ts';

const category = (officialTitle, sourceId = 'source-any-social') => classifyJob({officialTitle, category: '其他', sourceId}).category;

test('通用兜底规则对任何公司都能识别常见标题', () => {
  for (const [title, expected] of [
    ['SMR Derm 延安', '销售'], ['GI-DSM-北京', '销售'], ['Regional Manager', '销售'], ['Rep-Retail-乌鲁木齐', '销售'],
    ['属地销售专员（浙江）', '销售'], ['感染广西2办-M11新增-南宁市场', '销售'], ['重点客户主管KAS-喀什', 'KA'],
    ['Senior Account Manager', 'KA'], ['招商经理（浙江）', '渠道'], ['Commercial Operation Manager', '商务'],
    ['区域市场组经理', '市场'], ['MM/AMD, Diabetes', '市场'], ['Medical Science Liasion -PC', '医学事务'],
    ['Director, Clinical Research', '研发/科学'], ['资深毒性病理学家', '研发/科学'], ['SCRA', '临床运营'],
    ['质量主管', '质量'], ['灯检操作工', '生产/工程'], ['自控高级经理', '生产/工程'], ['高级系统管理员', '数据/IT'],
    ['出纳', '职能'], ['主厨/厨师长', '职能'], ['订单专员', '供应链/采购'], ['Sr National Bidding Manager', '市场准入/政府事务']
  ]) assert.equal(category(title), expected, title);
});

test('末尾兜底给其他定大类和子类，不抢已有规则', () => {
  const classified = (officialTitle, category = '其他') => classifyJob({officialTitle, category, sourceId: 'source-any-social'});
  for (const [title, expected, sub] of [
    ['临床研究启动经理-北京', '临床运营', '临床研究执行'], ['Oncology TA Head , GRS', '注册', '注册事务'],
    ['Head of Growth & Business Expansion', '商务', '业务拓展'], ['Senior Business Innovation Manager', '商务', '业务拓展'],
    ['Sr. Manager, Strategic Planning', '商务', '商业运营'], ['战略规划高级经理', '商务', '商业运营'], ['学术推广经理（广州）', '市场', '品牌市场'],
    ['(Senior) MA', '医学事务', '医学顾问'], ['MA Manager - Derm', '医学事务', '医学顾问'], ['高级业务经理', '销售', '医药销售']
  ]) assert.deepEqual(classified(title), {category: expected, subcategory: sub}, title);
  for (const [title, expected] of [
    ['学术推广代表', '销售'], ['学术推广专员', '销售'], ['IT战略规划经理', '数据/IT'], ['GRS IT Lead', '数据/IT'],
    ['Clinical Strategic Planning Lead', '其他'], ['Senior Market Access MA', '市场准入/政府事务'], ['医保MA', '其他'], ['MA Policy Manager', '其他'], ['（高级）业务经理', '销售'], ['M&A Project Lead', '其他'],
    ['海外业务经理', '其他']
  ]) assert.equal(classified(title).category, expected, title);
  assert.deepEqual(classified('(SR) Strategic Planning Manager', '商务'), {category: '商务', subcategory: '商业运营'});
});

test('看不出职能的标题保持其他，专用规则仍优先', () => {
  for (const title of ['项目经理', '内科医生', '运营经理']) assert.equal(category(title), '其他', title);
  assert.equal(classifyJob({officialTitle: '零售代表-上海', category: '其他'}).subcategory, '零售销售');
  assert.equal(classifyJob({officialTitle: '医学科学联络官MSL-肿瘤', category: '其他'}).subcategory, '医学联络');
});

test('官网或人工已给出的大类不会被兜底规则改写', () => {
  assert.equal(classifyJob({officialTitle: 'SMR Derm 延安', category: '市场'}).category, '市场');
});

test('任何地级市的官网拼音都能识别，同音城市仍按省份判断', () => {
  const cities = (locationRaw, sourceId = 'source-novartis-social') => resolvedPublishedJobCities({
    sourceId, locationRaw, officialTitle: 'Medical Representative', officialUrl: 'https://example.test/1', city: '城市待核', cities: ['城市待核']
  });
  for (const [raw, expected] of [
    ['Xuchang (Henan Province)', ['许昌']], ['China, Wulanchabu', ['乌兰察布']], ['Nan Ping, China', ['南平']],
    ['Ha Er Bing, China', ['哈尔滨']], ['Taizhou (Zhejiang Province)', ['台州']], ['Taizhou, China', []], ['Newtown, Henan', []]
  ]) assert.deepEqual(cities(raw), expected, raw);
});
