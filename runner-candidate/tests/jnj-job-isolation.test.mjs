import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {loadDirectPlans,identityForSource} from '../scripts/direct-round.ts';
import {createWorkdaySourceFetch} from '../src/crawler/workdaySourceFetch.ts';
import {withLocalOfficialDom} from '../src/crawler/localOfficialSourceFetch.ts';
import {runSourceCrawl,replayStrictSourceQualityEvidence} from '../src/crawler/runSourceCrawl.ts';
import {memoryDb} from './memory-db.mjs';
import {withPortableCrawlLease} from '../src/crawler/portableCrawlLease.ts';
import {runP0CrawlBatch} from '../src/crawler/runCrawlBatch.ts';
import {verifyAGradeCompletenessCertificateReceipt} from '../src/crawler/completenessCertificate.ts';
import {JNJ_CAREERS_CHINA_FETCH_CONFIG} from '../src/crawler/jnjCareersChinaSourceFetch.ts';
import {OFFICIAL_API_JSON_CONFIG} from '../src/crawler/companyRecruitmentProfiles/shared.ts';
const FOREIGN_FACETS={'turkey-facet':'Istanbul, Istanbul, Turkey','korea-facet':'Seoul, Seoul, Korea, Republic of'};

const at='2026-12-08T16:00:00.000Z';

function buildJnjWorkdayFixture(plan,mode) {
 const origin='https://jj.wd5.myworkdayjobs.com';
 const sitePath='/JJ';
 const apiJobs=`${origin}/wday/cxs/${plan.workday.tenant}/${plan.workday.site}/jobs`;
 const mainlandLoc=plan.workday.locationFacetPolicy.mainlandDescriptorAliases[0];
 const foreignLoc=plan.workday.locationFacetPolicy.foreignDescriptorAliases[0];
 const rows=[
  {title:'JNJ Medical Liaison 1',externalPath:'/job/Shanghai-China/JNJ-Medical-Liaison-1_R-000001',locationsText:mainlandLoc,bulletFields:['R-000001']},
  {title:'JNJ Regulatory Manager 2',externalPath:'/job/Beijing-China/JNJ-Regulatory-Manager-2_R-000002',locationsText:mainlandLoc,bulletFields:['R-000002']},
  {title:'JNJ Multi-Site Specialist 3',externalPath:'/job/Multi-Location/JNJ-Multi-Site-Specialist-3_R-000003',locationsText:'2 Locations',bulletFields:['R-000003']}
 ];
 if(mode==='missing-title')rows[1]={...rows[1],title:''};
 if(mode==='non-object')rows[1]=null;
 if(mode==='duplicate')rows[1]=rows[0];
 const listTotal=mode==='missing-page'?21:rows.length;
 const http=async req=>{
  if(req.url!==apiJobs)throw Error(`Unexpected list url: ${req.url}`);
  const parsed=JSON.parse(req.body);
  if(!parsed.appliedFacets?.locations){
   return {status:200,finalUrl:req.url,contentType:'application/json',capturedAt:at,
    body:JSON.stringify({total:listTotal,jobPostings:[],userAuthenticated:false,facets:[{facetParameter:'locations',descriptor:'Locations',values:[{id:'loc-cn-1',descriptor:mainlandLoc,count:listTotal},...(FOREIGN_FACETS[mode]?[{id:'loc-foreign-1',descriptor:FOREIGN_FACETS[mode],count:1}]:[])]}]})};
  }
  return {status:200,finalUrl:req.url,contentType:'application/json',capturedAt:at,
   body:JSON.stringify({total:listTotal,jobPostings:parsed.offset===0?rows:[],userAuthenticated:false})};
 };
 const detailHttp=async req=>{
  const expectedPrefix=`${origin}/wday/cxs/${plan.workday.tenant}/${plan.workday.site}`;
  if(!req.url.startsWith(expectedPrefix))throw Error(`Unexpected detail url: ${req.url}`);
  const externalPath=req.url.slice(expectedPrefix.length);
  if(mode==='detail-503')return {status:503,finalUrl:req.url,contentType:'text/html',capturedAt:at,body:'Unavailable'};
  if(mode==='detail-403')return {status:403,finalUrl:req.url,contentType:'text/html',capturedAt:at,body:'Forbidden'};
  if(mode==='detail-429')return {status:429,finalUrl:req.url,contentType:'text/html',capturedAt:at,body:'Rate limited',retryAfter:{value:'60',delayMs:60000}};
  return {status:200,finalUrl:req.url,contentType:'application/json',capturedAt:at,
   body:JSON.stringify({jobPostingInfo:{title:'JNJ Multi-Site Specialist 3',jobPostingSiteId:plan.workday.site,jobPostingId:externalPath.split('/').at(-1),jobReqId:'R-000003',externalUrl:`${origin}${sitePath}${externalPath}`,posted:true,canApply:true,location:mainlandLoc,additionalLocations:[foreignLoc]}})};
 };
 return createWorkdaySourceFetch({http,detailHttp,now:()=>new Date(at)});
}

test('JNJ Workday: bad list fields or single opaque 503 preserve old jobs while 429 and list corruption fail source-wide',async()=>{
 const plan=(await loadDirectPlans()).find(p=>p.sourceId==='source-johnson-innovative-medicine-social').plan;
 for(const mode of ['good','missing-title','non-object','detail-503','detail-403','detail-429','duplicate','missing-page']){
  const fetch=buildJnjWorkdayFixture(plan,mode);
  const result=await runSourceCrawl(plan,{fetch,isBaseline:false});
  if(['detail-403','detail-429','duplicate','missing-page'].includes(mode)){
   assert.equal(result.truth.completenessVerified,false,mode);
   if(mode==='detail-429')assert.equal(result.transportFailure?.code,'OFFICIAL_HTTP_429');
   continue;
  }
  assert.equal(result.truth.completenessVerified,true,`${mode}: ${JSON.stringify(result.observation)}`);
  assert.equal(result.jobs.length,mode==='good'?3:2,mode);
  assert.equal(replayStrictSourceQualityEvidence({plan,evidence:result.fetchEvidence,paginationEvaluation:result.paginationEvaluation,reconciliation:result.reconciliation,jobs:result.jobs,capturedAt:result.observation.crawledAt.toISOString()}),true,mode);
  if(mode!=='good'){
   const evidence=structuredClone(result.fetchEvidence);
   assert.equal(evidence.jobQuarantines.length,1,mode);
   evidence.jobQuarantines[0].sourceJobId='wrong';
   assert.equal(replayStrictSourceQualityEvidence({plan,evidence,paginationEvaluation:result.paginationEvaluation,reconciliation:result.reconciliation,jobs:result.jobs,capturedAt:result.observation.crawledAt.toISOString()}),false,mode);
  }
 }
});

// turkey-facet：Workday 写 Turkey，新版 ICU 的 Intl.DisplayNames 把 TR 叫 Türkiye，严格回放仍须认出它是境外。
// korea-facet：国名 Korea, Republic of 自带逗号，拆段后也须认出。
test('JNJ Workday atomic admission accepts clean and isolated runs with an A-grade certificate',async t=>{
 const plan=(await loadDirectPlans()).find(p=>p.sourceId==='source-johnson-innovative-medicine-social').plan;
 const workspaceRoot=await mkdtemp(join(tmpdir(),'jnj-workday-batch-'));
 t.after(()=>rm(workspaceRoot,{recursive:true,force:true}));
 for(const mode of ['good','missing-title','detail-503','turkey-facet','korea-facet']){
  const memory=memoryDb(),candidate={id:`synthetic-jnj-wd-${mode}`,commitSha:'a'.repeat(40),rosterHash:'b'.repeat(64),sourcePlanHash:'c'.repeat(64),sourceConfigHash:'d'.repeat(64),adapterBundleHash:'e'.repeat(64)};
  const fetch=buildJnjWorkdayFixture(plan,mode);
  const result=await withPortableCrawlLease(memory.db,lease=>runP0CrawlBatch([plan],{
   db:memory.db,identity:identityForSource(candidate,plan.source.id),now:()=>new Date(at),
   publicationPolicy:'SOURCE_ATOMIC_LAST_GOOD_V1',portableLease:lease,workspaceRoot,fetch,
   getPreviousJobs:async()=>[],getRecentObservations:async()=>[],isBaselineCompleted:async()=>false,
   getTrustedCompletenessBaseline:async()=>null,getFirstAcceptedCurrentPolicyReceipt:async()=>null
  }));
  const row=memory.rows[0];
  assert.equal(result.status,'SUCCESS',`${mode}: ${JSON.stringify(row)}`);
  assert.equal(row.atomicCommitState,'COMMITTED');
  assert.equal(row.dedupeOutputCount,['good','turkey-facet','korea-facet'].includes(mode)?3:2);
  assert.equal(verifyAGradeCompletenessCertificateReceipt({
   certificate:JSON.parse(JSON.stringify(row.completenessCertificate)),
   certificateSha256:row.completenessCertificateSha256,
   expected:{releaseCandidateId:candidate.id,batchId:result.batchId,sourceResultId:row.id,sourceId:plan.source.id,sourceConfigSha256:row.sourceConfigHash}
  }).status,'PASS');
 }
});

test('withLocalOfficialDom routes migrated JNJ Workday plan to HTTP while retaining legacy DOM dispatch',async()=>{
 const workdayPlan=(await loadDirectPlans()).find(p=>p.sourceId==='source-johnson-innovative-medicine-social').plan;
 let domCalls=0,httpCalls=0;
 const wrapped=withLocalOfficialDom(async plan=>{
  httpCalls++;
  return {ok:true,planSource:plan.source.id};
 },async()=>{
  domCalls++;
  return {};
 });
 const wdRes=await wrapped(workdayPlan);
 assert.equal(wdRes.ok,true);
 assert.equal(httpCalls,1);
 assert.equal(domCalls,0);

 const legacyPlan=structuredClone(workdayPlan);
 delete legacyPlan.workday;
 legacyPlan.json=OFFICIAL_API_JSON_CONFIG;
 legacyPlan.profileBoundSource={kind:'jnj-careers-china',config:JNJ_CAREERS_CHINA_FETCH_CONFIG};
 await assert.rejects(wrapped(legacyPlan),/JNJ_DOM_CAPTURE_REQUIRED/);
 assert.equal(domCalls,1);
 assert.equal(httpCalls,1);
});
