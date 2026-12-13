import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {mapWithWorkers} from '../src/crawler/boundedWorkers.ts';

test('保持并发上限和结果顺序，慢任务不拖住其他工人',async()=>{
 let active=0,peak=0;const started=[];
 const result=await mapWithWorkers([40,1,1,1,1,1],2,async(ms,i)=>{started.push(i);peak=Math.max(peak,++active);await wait(ms);active--;return i*10;});
 assert.deepEqual(result,[0,10,20,30,40,50]);assert.equal(peak,2);assert.deepEqual(started,[0,1,2,3,4,5]);
});
test('失败后不再取新任务，等在途任务结束再抛出首个错误',async()=>{
 const finished=[];
 await assert.rejects(mapWithWorkers([1,2,3,4],2,async n=>{await wait(n===1?1:15);finished.push(n);if(n===1)throw Error('首个失败');}),/首个失败/);
 assert.deepEqual(finished,[1,2]);
});
