import test from 'node:test';
import assert from 'node:assert/strict';
import { loadDirectPlans } from '../runner-candidate/scripts/direct-round.ts';
import { candidateCompanies } from '../web-candidate/src/data/companyRegistry.ts';
import { buildStagedSourceCrawlPlans, sourcePlanConfigSha256 } from '../web-candidate/src/crawler/sourcePlan.ts';
import { getSourceQualityPolicy, SOURCE_QUALITY_POLICY_ID, SOURCE_QUALITY_RECEIPT_SCHEMA } from '../web-candidate/src/crawler/sourceQualityAdmission.ts';
import { selectPortableSourceSnapshots, verifiedMembers, projectPortableSourceJobs } from '../web-candidate/src/domain/portablePublicSnapshot.ts';
import { hashJobPersistedProjection } from '../web-candidate/src/domain/jobProjectionDeltaReceipt.ts';
import { validateSavedSnapshot } from '../web-candidate/src/server/savedPublicSnapshot.ts';
import {hashCanonicalStringSet} from '../web-candidate/src/crawler/runtimeBatchIdentity.ts';
import {createHash} from 'node:crypto';
import {B_GRADE_TRAVERSAL_CERTIFICATE_SCHEMA_VERSION,SANOFI_COMPACT_CERTIFICATE_SCHEMA_VERSION,BAYER_COMPACT_CERTIFICATE_SCHEMA_VERSION} from '../web-candidate/src/crawler/traversalCertificate.ts';

const routes = await loadDirectPlans(), reader = buildStagedSourceCrawlPlans(candidateCompanies);

test('all 36 writer source identities and configurations match the packaged reader', () => {
  for (const route of routes) {
    const plan = reader.find(plan => plan.source.id === route.sourceId);
    assert.ok(plan, route.sourceId);
    assert.equal(plan.company.id, route.companyId);
    assert.equal(sourcePlanConfigSha256(plan), route.sourceConfigSha256, route.sourceId);
    if (route.route === 'PORTABLE') assert.ok(getSourceQualityPolicy(plan), route.sourceId);
  }
});

test('compact to full native B receipt keeps the prior verified visibility floor',()=>{
 for(const [sourceId,compact] of [['source-sanofi-china-social',SANOFI_COMPACT_CERTIFICATE_SCHEMA_VERSION],['source-bayer-healthcare-social',BAYER_COMPACT_CERTIFICATE_SCHEMA_VERSION]]){
  const route=routes.find(r=>r.sourceId===sourceId),plan=reader.find(p=>p.source.id===sourceId),times=['2026-11-06T00:00:00.000Z','2026-11-06T00:10:00.000Z'];
  const rows=times.map((at,i)=>({id:`result-${i}`,releaseCandidateId:'instabox-synthetic',batchId:`batch-${i}`,sourceId,sourceConfigHash:route.sourceConfigSha256,
   transportState:'SUCCEEDED',adapterState:'SUCCEEDED',completenessState:'VERIFIED',atomicCommitState:'COMMITTED',startedAt:new Date(at),finishedAt:new Date(at),dedupeOutputCount:1,
   completenessCertificateSha256:'a'.repeat(64),completenessCertificate:{schemaVersion:i?B_GRADE_TRAVERSAL_CERTIFICATE_SCHEMA_VERSION:compact,counts:{finalUniqueJobCount:1,quarantinedJobCount:i}},observations:[{crawledAt:new Date(at)}],
   batch:{id:`batch-${i}`,releaseCandidateId:'instabox-synthetic',kind:'SCHEDULED',status:'SUCCESS'}}));
  const selection=selectPortableSourceSnapshots([plan],rows,{currentTime:new Date(times[1])})[0];assert.equal(selection.state,'PUBLISHING');assert.equal(selection.selectedSourceResultId,'result-1');assert.equal(selection.visibilityFloor,times[0]);
 }
});

test('the daily reader exports committed Merck jobs and holds invalid membership', async () => {
  const route = routes.find(row => row.sourceId === 'source-merck-china-social');
  const plan = reader.find(plan => plan.source.id === route.sourceId);
  const at = '2026-10-31T00:00:00.000Z';
  const row = { id: 'synthetic-result', releaseCandidateId: 'instabox-synthetic', batchId: 'synthetic-batch', sourceId: route.sourceId,
    sourceConfigHash: route.sourceConfigSha256, transportState: 'SUCCEEDED', adapterState: 'SUCCEEDED', completenessState: 'VERIFIED', atomicCommitState: 'COMMITTED',
    failureCode: null, failureReason: null, blockerCode: null, blockerReason: null, startedAt: new Date(at), finishedAt: new Date(at), dedupeOutputCount: 1,
    canonicalCurrentJobSetSha256: hashCanonicalStringSet(['merck-job']), canonicalGraceJobSetSha256: hashCanonicalStringSet([]),
    canonicalVisibleJobSetSha256: hashCanonicalStringSet(['merck-job']), observations: [],
    completenessCertificateSha256: 'a'.repeat(64), completenessCertificate: { schemaVersion: 'plan-bound-source-quality-v1', policyId: 'PLAN_BOUND_SOURCE_QUALITY_V1',
      observation: { crawledAt: at }, counts: { finalUniqueJobCount: 1 } },
    batch: { id: 'synthetic-batch', releaseCandidateId: 'instabox-synthetic', kind: 'SCHEDULED', status: 'SUCCESS', startedAt: new Date(at), finishedAt: new Date(at) } };
  const legacyRow = { ...row, sourceConfigHash: '3bce85185c99c4513a907f87fe3da9e8297392a8e0b9b1c52f57da09f2fe7d38' };
  const members = ['CURRENT', 'VISIBLE'].map(setKind => ({ setKind, jobKey: 'merck-job',
    jobKeySha256: createHash('sha256').update('merck-job').digest('hex'), lifecycleStatus: 'ACTIVE', missingCount: 0,
    releaseCandidateId: row.releaseCandidateId, batchId: row.batchId, sourceId: row.sourceId, sourceResultId: row.id }));
  const job = { id: 'job-1', dedupeKey: 'merck-job', companyId: route.companyId, sourceId: route.sourceId, officialTitle: 'Sales Representative',
    officialUrl: 'https://careers.example.com/job-1', officialPublishedAt: null, city: '北京', cities: ['北京'], locationRaw: '北京', category: 'SALES',
    isNew: false, lastSeenAt: new Date(at), lifecycleStatus: 'ACTIVE', visibleInFrontend: true, missingSuccessCount: 0 };

  const { readPortablePublicSnapshot } = await import('../web-candidate/src/db/portablePublicSnapshotRepository.ts');
  const read = async (result, lifecycleMembers) => validateSavedSnapshot(await readPortablePublicSnapshot({
    async $transaction(operation, options) {
      assert.equal(options.isolationLevel, 'RepeatableRead');
      assert.equal(options.timeout, 120_000);
      return operation({
        $queryRawUnsafe: async () => [result],
        lifecycleSetEvidenceMember: { findMany: async () => lifecycleMembers },
        job: { findMany: async () => [job] }
      });
    }
  }, { currentTime: new Date(at) }, [plan]));
  const current = await read(row, members);
  assert.equal(current.totalJobs, 1);
  assert.equal(current.lastUpdatedAt, at);
  assert.deepEqual(current.sources[0].jobs.map(({ id, sourceResultId, category }) => ({ id, sourceResultId, category })),
    [{ id: job.id, sourceResultId: row.id, category: '销售' }]);
  assert.deepEqual(await read(legacyRow, members), current);

  const invalid = await read(legacyRow, members.slice(0, 1));
  assert.equal(invalid.totalJobs, 0);
  assert.equal(invalid.sources[0].state, 'HOLD');
  assert.ok(invalid.sources[0].reasons.includes('PROJECTION_INTEGRITY_HOLD'));
});

test('native A-grade quarantines retain verified GRACE jobs in the public projection',()=>{
 const route=routes.find(row=>row.sourceId==='source-lilly-china-social'),plan=reader.find(plan=>plan.source.id===route.sourceId),at='2026-11-06T00:00:00.000Z';
 const row={id:'synthetic-result',releaseCandidateId:'instabox-synthetic',batchId:'synthetic-batch',sourceId:route.sourceId,sourceConfigHash:route.sourceConfigSha256,
  transportState:'SUCCEEDED',adapterState:'SUCCEEDED',completenessState:'VERIFIED',atomicCommitState:'COMMITTED',failureCode:null,failureReason:null,blockerCode:null,blockerReason:null,
  startedAt:new Date(at),finishedAt:new Date(at),dedupeOutputCount:1,canonicalCurrentJobSetSha256:hashCanonicalStringSet(['current']),canonicalGraceJobSetSha256:hashCanonicalStringSet(['held']),canonicalVisibleJobSetSha256:hashCanonicalStringSet(['current','held']),
  completenessCertificateSha256:'a'.repeat(64),batch:{id:'synthetic-batch',releaseCandidateId:'instabox-synthetic',kind:'SCHEDULED',status:'SUCCESS'}};
 const members=[['CURRENT','current',0],['GRACE','held',1],['VISIBLE','current',0],['VISIBLE','held',1]].map(([setKind,jobKey,missingCount])=>({releaseCandidateId:row.releaseCandidateId,batchId:row.batchId,sourceId:row.sourceId,sourceResultId:row.id,setKind,jobKey,jobKeySha256:createHash('sha256').update(jobKey).digest('hex'),lifecycleStatus:'ACTIVE',missingCount}));
 for(const quarantined of [false,true]){
  const receipt={schemaVersion:'a-grade-official-total-v2',grade:'A',observedAt:at,counts:{finalUniqueJobCount:1,validationDiscardCount:quarantined?1:0},...(quarantined?{jobQuarantineLedger:[{rawLocatorSha256:'b'.repeat(64),pageSequence:0,recordIndex:1}]}:{})};
  const selected=selectPortableSourceSnapshots([plan],[{...row,completenessCertificate:receipt}],{currentTime:new Date(at)})[0];assert.equal(selected.state,'PUBLISHING');
  assert.deepEqual([...verifiedMembers(selected.selected,members).keys()],quarantined?['current','held']:['current']);
 }
});

test('portableCommittedResultsSql unpacks certificates once, gates observations, and filters redundant SOURCE_NOT_DUE', async () => {
  const { portableCommittedResultsSql } = await import('../web-candidate/src/db/portablePublicSnapshotRepository.ts');
  const sql = portableCommittedResultsSql(reader);
  assert.match(sql, /\blatest_not_due AS\s*\(/);
  assert.match(sql, /NOT \(\([^)]*'SOURCE_NOT_DUE'[^)]*\) IS TRUE\) OR r\.id IN \(SELECT id FROM latest_not_due\)/);
  assert.match(sql, /CASE WHEN r\."atomicCommitState"='COMMITTED' AND r\."completenessState"='VERIFIED'\s+THEN \(SELECT coalesce\(jsonb_agg\(/);
  assert.match(sql, /LEFT JOIN LATERAL jsonb_to_record\(/);
});

test('Pfizer transition from prior A-grade to B-grade Delta preserves prior visibility and GRACE history', () => {
  const route = routes.find(row => row.sourceId === 'source-pfizer-china-social');
  const plan = reader.find(item => item.source.id === route.sourceId);
  const priorAt = '2026-12-03T16:05:00.000Z';
  const currentAt = '2026-12-09T00:05:00.000Z';
  const priorHash = '44247af9aeabbb56f362594c2442bf609347ef0754533157fed387bc35bb8e81';
  const sha = value => createHash('sha256').update(value).digest('hex');
  const keptKey = `${route.sourceId}:kept`;
  const graceKey = `${route.sourceId}:grace`;
  const buildJobRow = (jobId, dedupeKey, missingSuccessCount, seenAt) => ({
    id: jobId,
    companyId: route.companyId,
    sourceId: route.sourceId,
    dedupeKey,
    sourceJobId: jobId,
    officialTitle: `Pfizer Role ${jobId}`,
    officialUrl: `https://pfizer.wd1.myworkdayjobs.com/PfizerCareers/job/China/${jobId}`,
    listUrl: plan.source.officialEntryUrl,
    locationRaw: 'China - Shanghai - STIT',
    city: '上海',
    cities: ['上海'],
    category: 'OTHER',
    humanCorrectedCategory: null,
    humanCorrectedTitle: null,
    auxiliaryChineseTitle: null,
    officialPublishedAt: null,
    missingSuccessCount,
    lifecycleStatus: 'ACTIVE',
    visibleInFrontend: true,
    isNew: false,
    lastSeenAt: new Date(seenAt)
  });
  const keptRow = buildJobRow('kept', keptKey, 0, currentAt);
  const graceRow = buildJobRow('grace', graceKey, 1, priorAt);

  const priorRow = {
    id: 'pfizer-a-grade-prior',
    releaseCandidateId: 'instabox-synthetic',
    batchId: 'pfizer-prior-batch',
    sourceId: route.sourceId,
    sourceConfigHash: priorHash,
    transportState: 'SUCCEEDED',
    adapterState: 'SUCCEEDED',
    completenessState: 'VERIFIED',
    atomicCommitState: 'COMMITTED',
    failureCode: null,
    failureReason: null,
    blockerCode: null,
    blockerReason: null,
    startedAt: new Date(priorAt),
    finishedAt: new Date(priorAt),
    dedupeOutputCount: 2,
    canonicalCurrentJobSetSha256: hashCanonicalStringSet([keptKey, graceKey]),
    canonicalGraceJobSetSha256: hashCanonicalStringSet([]),
    canonicalVisibleJobSetSha256: hashCanonicalStringSet([keptKey, graceKey]),
    adapterVersion: '1'.repeat(64),
    canonicalOutputSetSha256: hashCanonicalStringSet([keptKey, graceKey]),
    observations: [{
      observedFrom: new Date(priorAt),
      observedTo: new Date(priorAt),
      crawledAt: new Date(priorAt),
      sourceId: route.sourceId,
      sourceResultId: 'pfizer-a-grade-prior',
      batchId: 'pfizer-prior-batch',
      releaseCandidateId: 'instabox-synthetic',
      sourceConfigSha256: priorHash,
      adapterVersion: '1'.repeat(64),
      successful: true,
      transportSucceeded: true,
      adapterSucceeded: true,
      completenessVerified: true,
      atomicCommitSucceeded: true,
      canonicalOutputSha256: hashCanonicalStringSet([keptKey, graceKey])
    }],
    completenessCertificateSha256: 'b'.repeat(64),
    completenessCertificate: {
      schemaVersion: 'a-grade-official-total-v2',
      grade: 'A',
      observedAt: priorAt,
      counts: { finalUniqueJobCount: 2, validationDiscardCount: 0 }
    },
    batch: { id: 'pfizer-prior-batch', releaseCandidateId: 'instabox-synthetic', kind: 'SCHEDULED', status: 'SUCCESS' }
  };

  const priorOnly = selectPortableSourceSnapshots([plan], [priorRow], { currentTime: new Date(priorAt) })[0];
  assert.equal(priorOnly.state, 'PUBLISHING', JSON.stringify(priorOnly.reasons));
  assert.equal(priorOnly.health, 'HEALTHY');
  assert.equal(priorOnly.policyId, 'STRICT_PLAN_BOUND_OFFICIAL_TOTAL_REPLAY_V1');
  assert.equal(priorOnly.selectedSourceResultId, priorRow.id);

  const deltaRow = {
    id: 'pfizer-b-grade-delta',
    releaseCandidateId: 'instabox-synthetic',
    batchId: 'pfizer-b-batch',
    sourceId: route.sourceId,
    sourceConfigHash: route.sourceConfigSha256,
    transportState: 'SUCCEEDED',
    adapterState: 'SUCCEEDED',
    completenessState: 'VERIFIED',
    atomicCommitState: 'COMMITTED',
    failureCode: null,
    failureReason: null,
    blockerCode: null,
    blockerReason: null,
    startedAt: new Date(currentAt),
    finishedAt: new Date(currentAt),
    dedupeOutputCount: 1,
    canonicalCurrentJobSetSha256: hashCanonicalStringSet([keptKey]),
    canonicalGraceJobSetSha256: hashCanonicalStringSet([graceKey]),
    canonicalVisibleJobSetSha256: hashCanonicalStringSet([keptKey, graceKey]),
    observations: [{
      observedFrom: new Date(currentAt),
      observedTo: new Date(currentAt),
      crawledAt: new Date(currentAt),
      sourceId: route.sourceId,
      sourceResultId: 'pfizer-b-grade-delta',
      batchId: 'pfizer-b-batch',
      releaseCandidateId: 'instabox-synthetic',
      sourceConfigSha256: route.sourceConfigSha256,
      adapterVersion: '1'.repeat(64),
      successful: true,
      transportSucceeded: true,
      adapterSucceeded: true,
      completenessVerified: true,
      atomicCommitSucceeded: true,
      canonicalOutputSha256: hashCanonicalStringSet([keptKey])
    }],
    adapterVersion: '1'.repeat(64),
    canonicalOutputSetSha256: hashCanonicalStringSet([keptKey]),
    completenessCertificateSha256: 'c'.repeat(64),
    completenessCertificate: {
      schemaVersion: 'job-projection-delta-receipt-v1',
      binding: {
        releaseCandidateId: 'instabox-synthetic',
        batchId: 'pfizer-b-batch',
        sourceResultId: 'pfizer-b-grade-delta',
        sourceId: route.sourceId
      },
      verifiedAt: currentAt,
      observedAt: currentAt,
      members: [
        ...(['CURRENT', 'VISIBLE'].map(setKind => ({
          releaseCandidateId: 'instabox-synthetic',
          batchId: 'pfizer-b-batch',
          sourceId: route.sourceId,
          sourceResultId: 'pfizer-b-grade-delta',
          setKind,
          jobKey: keptKey,
          jobKeySha256: sha(keptKey),
          lifecycleStatus: 'ACTIVE',
          missingCount: 0,
          jobProjectionSha256: hashJobPersistedProjection(keptRow),
          lastPresentResultId: 'pfizer-b-grade-delta',
          lastConfirmedObservedAt: currentAt,
          lifecycleLastSeenAt: currentAt
        }))),
        ...(['GRACE', 'VISIBLE'].map(setKind => ({
          releaseCandidateId: 'instabox-synthetic',
          batchId: 'pfizer-b-batch',
          sourceId: route.sourceId,
          sourceResultId: 'pfizer-b-grade-delta',
          setKind,
          jobKey: graceKey,
          jobKeySha256: sha(graceKey),
          lifecycleStatus: 'ACTIVE',
          missingCount: 1,
          jobProjectionSha256: hashJobPersistedProjection(graceRow),
          lastPresentResultId: priorRow.id,
          lastConfirmedObservedAt: priorAt,
          lifecycleLastSeenAt: priorAt
        })))
      ],
      legacyCertificate: {
        schemaVersion: B_GRADE_TRAVERSAL_CERTIFICATE_SCHEMA_VERSION,
        counts: { finalUniqueJobCount: 1, validationDiscardCount: 0 },
        mainTraversal: {
          matchKeyKind: 'SOURCE_JOB_ID',
          canonicalMatchKeySetSha256: hashCanonicalStringSet(['kept'])
        }
      }
    },
    batch: { id: 'pfizer-b-batch', releaseCandidateId: 'instabox-synthetic', kind: 'SCHEDULED', status: 'SUCCESS' }
  };

  const transitioned = selectPortableSourceSnapshots([plan], [priorRow, deltaRow], { currentTime: new Date(currentAt) })[0];
  assert.equal(transitioned.state, 'PUBLISHING', JSON.stringify(transitioned.reasons));
  assert.equal(transitioned.health, 'HEALTHY');
  assert.equal(transitioned.policyId, 'STRICT_PLAN_BOUND_INDEPENDENT_TRAVERSAL_REPLAY_V2');
  assert.equal(transitioned.selectedSourceResultId, deltaRow.id);
  assert.equal(transitioned.visibilityFloor, currentAt);
  const members = [
    ['CURRENT', keptKey, 0],
    ['GRACE', graceKey, 1],
    ['VISIBLE', keptKey, 0],
    ['VISIBLE', graceKey, 1]
  ].map(([setKind, jobKey, missingCount]) => ({
    releaseCandidateId: deltaRow.releaseCandidateId,
    batchId: deltaRow.batchId,
    sourceId: deltaRow.sourceId,
    sourceResultId: deltaRow.id,
    setKind,
    jobKey,
    jobKeySha256: sha(jobKey),
    lifecycleStatus: 'ACTIVE',
    missingCount
  }));
  const priorMembers = [
    ['CURRENT', keptKey, 0],
    ['CURRENT', graceKey, 0],
    ['VISIBLE', keptKey, 0],
    ['VISIBLE', graceKey, 0]
  ].map(([setKind, jobKey, missingCount]) => ({
    releaseCandidateId: priorRow.releaseCandidateId,
    batchId: priorRow.batchId,
    sourceId: priorRow.sourceId,
    sourceResultId: priorRow.id,
    setKind,
    jobKey,
    jobKeySha256: sha(jobKey),
    lifecycleStatus: 'ACTIVE',
    missingCount
  }));
  assert.deepEqual([...verifiedMembers(transitioned.selected, members).keys()], [keptKey, graceKey]);
  const projected = projectPortableSourceJobs(transitioned, members, [keptRow, graceRow], { currentTime: new Date(currentAt) }, priorMembers);
  assert.equal(projected.state, 'PUBLISHING', JSON.stringify(projected.reasons));
  assert.equal(projected.visibleJobCount, 2);
  assert.deepEqual(projected.jobs.map(job => job.id), ['grace', 'kept']);
  const projectedGrace = projected.jobs.find(job => job.id === 'grace');
  assert.equal(projectedGrace.inGrace, true);
  assert.equal(projectedGrace.lastConfirmedObservedAt, priorAt);

  const mismatchedSanofiSchemaRow = {
    ...deltaRow,
    id: 'pfizer-wrong-compact-schema',
    sourceConfigHash: route.sourceConfigSha256,
    completenessCertificate: {
      ...deltaRow.completenessCertificate,
      legacyCertificate: {
        ...deltaRow.completenessCertificate.legacyCertificate,
        schemaVersion: 'sanofi-cn-dual-chain-attestation-v1'
      }
    }
  };
  const rejected = selectPortableSourceSnapshots([plan], [mismatchedSanofiSchemaRow], { currentTime: new Date(currentAt) })[0];
  assert.equal(rejected.state, 'HOLD');
  assert.ok(rejected.reasons.includes('RECEIPT_INTEGRITY_HOLD'), JSON.stringify(rejected.reasons));

  const unwrappedWrongSchemaRow = {
    ...priorRow,
    id: 'pfizer-unwrapped-wrong-schema',
    sourceConfigHash: route.sourceConfigSha256,
    completenessCertificate: {
      ...priorRow.completenessCertificate,
      schemaVersion: 'sanofi-cn-dual-chain-attestation-v1'
    }
  };
  const unclaimed = selectPortableSourceSnapshots([plan], [unwrappedWrongSchemaRow], { currentTime: new Date(currentAt) })[0];
  assert.equal(unclaimed.state, 'HOLD');
  assert.ok(unclaimed.reasons.includes('CURRENT_CONFIG_HAS_NO_ACCEPTED_RECEIPT'), JSON.stringify(unclaimed.reasons));
});

test('Organon PRIOR_COMMITTED_CONFIG_HASHES keeps prior config snapshot readable after switching to ORGANON_PHENOM_ONLY_V1', () => {
  const route = routes.find(row => row.sourceId === 'source-organon-china-social');
  const plan = reader.find(item => item.source.id === route.sourceId);
  const priorAt = '2026-11-18T20:07:00.000Z';
  const priorHash = 'd56e212c03224c44b0be11afc07709ae9b2fbfd2a69c24ce773c0f192fa603d2';
  const priorRow = {
    id: 'organon-prior-row',
    releaseCandidateId: 'instabox-synthetic',
    batchId: 'organon-prior-batch',
    sourceId: route.sourceId,
    sourceConfigHash: priorHash,
    transportState: 'SUCCEEDED',
    adapterState: 'SUCCEEDED',
    completenessState: 'VERIFIED',
    atomicCommitState: 'COMMITTED',
    failureCode: null,
    failureReason: null,
    blockerCode: null,
    blockerReason: null,
    startedAt: new Date(priorAt),
    finishedAt: new Date(priorAt),
    dedupeOutputCount: 3,
    canonicalCurrentJobSetSha256: hashCanonicalStringSet(['k1', 'k2', 'k3']),
    canonicalGraceJobSetSha256: hashCanonicalStringSet([]),
    canonicalVisibleJobSetSha256: hashCanonicalStringSet(['k1', 'k2', 'k3']),
    observations: [{ crawledAt: new Date(priorAt) }],
    completenessCertificateSha256: 'c'.repeat(64),
    completenessCertificate: {
      schemaVersion: SOURCE_QUALITY_RECEIPT_SCHEMA,
      policyId: SOURCE_QUALITY_POLICY_ID,
      observation: { crawledAt: priorAt },
      counts: { finalUniqueJobCount: 3, validationDiscardCount: 0 }
    },
    batch: { id: 'organon-prior-batch', releaseCandidateId: 'instabox-synthetic', kind: 'SCHEDULED', status: 'SUCCESS' }
  };
  const selected = selectPortableSourceSnapshots([plan], [priorRow], { currentTime: new Date(priorAt) })[0];
  assert.equal(selected.state, 'PUBLISHING', JSON.stringify(selected.reasons));
  assert.equal(selected.health, 'HEALTHY');
  assert.equal(selected.selectedSourceResultId, priorRow.id);
});

test('JNJ PRIOR_COMMITTED_CONFIG_HASHES keeps prior config snapshot readable after migrating to Workday CXS', () => {
  const route = routes.find(row => row.sourceId === 'source-johnson-innovative-medicine-social');
  const plan = reader.find(item => item.source.id === route.sourceId);
  const priorAt = '2026-12-03T16:05:00.000Z';
  const priorHash = '80d9610e77965de2e15efba070735e77227c70efedb543d110bb259f75782cf3';
  const priorRow = {
    id: 'jnj-prior-row',
    releaseCandidateId: 'instabox-synthetic',
    batchId: 'jnj-prior-batch',
    sourceId: route.sourceId,
    sourceConfigHash: priorHash,
    transportState: 'SUCCEEDED',
    adapterState: 'SUCCEEDED',
    completenessState: 'VERIFIED',
    atomicCommitState: 'COMMITTED',
    failureCode: null,
    failureReason: null,
    blockerCode: null,
    blockerReason: null,
    startedAt: new Date(priorAt),
    finishedAt: new Date(priorAt),
    dedupeOutputCount: 2,
    canonicalCurrentJobSetSha256: hashCanonicalStringSet(['j1', 'j2']),
    canonicalGraceJobSetSha256: hashCanonicalStringSet([]),
    canonicalVisibleJobSetSha256: hashCanonicalStringSet(['j1', 'j2']),
    observations: [{ crawledAt: new Date(priorAt) }],
    completenessCertificateSha256: 'd'.repeat(64),
    completenessCertificate: {
      schemaVersion: 'a-grade-official-total-v2',
      grade: 'A',
      observedAt: priorAt,
      counts: { finalUniqueJobCount: 2, validationDiscardCount: 0 }
    },
    batch: { id: 'jnj-prior-batch', releaseCandidateId: 'instabox-synthetic', kind: 'SCHEDULED', status: 'SUCCESS' }
  };
  const selected = selectPortableSourceSnapshots([plan], [priorRow], { currentTime: new Date(priorAt) })[0];
  assert.equal(selected.state, 'PUBLISHING', JSON.stringify(selected.reasons));
  assert.equal(selected.health, 'HEALTHY');
  assert.equal(selected.selectedSourceResultId, priorRow.id);
});
