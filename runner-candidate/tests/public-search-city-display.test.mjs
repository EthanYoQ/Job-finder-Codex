import test from 'node:test';
import assert from 'node:assert/strict';
import {searchPortableSnapshot} from '../../web-candidate/src/server/portablePublicationApi.ts';

const job=(id,cities,locationRaw)=>({id,companyId:'c',sourceId:'source-test',title:'岗位',officialTitle:'岗位',city:cities[0],cities,locationRaw,
 category:'其他',isNew:false,officialUrl:`https://example.test/${id}`,lastSeenAt:'2026-12-13T16:00:00.000Z',officialPublishedAt:null,inGrace:false});
const snapshot={lastUpdatedAt:'2026-12-13T16:00:00.000Z',sources:[],coverage:{companies:[]},companies:[{companyId:'c',companyName:'测试公司',required:true,publishingSourceIds:['source-test'],reasons:[],sources:[],
 jobs:[job('a',['Shanghai','Shanghai Municipality'],'Shanghai, Shanghai Municipality'),job('b',['河北省-邢台'],'河北省-邢台'),job('c',['成都市'],'成都市'),job('d',['Remote'],'Remote')]}]};

test('岗位显示的城市名与筛选项一致，无法识别的显示城市待核并保留官网原文',()=>{
 const all=searchPortableSnapshot({city:'全部城市'},snapshot);
 const shown=Object.fromEntries(all.companies.flatMap(c=>c.jobs.map(j=>[j.id,j.cities])));
 assert.deepEqual(shown,{a:['上海'],b:['邢台'],c:['成都'],d:['城市待核']});
 assert.equal(all.companies[0].jobs.find(j=>j.id==='d').locationRaw,'Remote');
 assert.deepEqual(searchPortableSnapshot({city:'上海'},snapshot).companies.flatMap(c=>c.jobs.map(j=>j.id)),['a']);
});
