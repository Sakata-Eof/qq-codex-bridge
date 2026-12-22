import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Memory } from '../src/core/memory.mjs';
import { MemorySleep, MemorySleepScheduler, sleepWindow } from '../src/core/memory-sleep.mjs';

const nextTurn=()=>new Promise(resolve=>setImmediate(resolve));
const deferred=()=>{let resolve;const promise=new Promise(done=>resolve=done);return {promise,resolve};};
async function until(predicate){for(let index=0;index<40;index++){if(predicate())return;await nextTurn();}assert.fail('Expected sleep state did not arrive');}
const source=(cursor=1,extra={})=>({messageId:'message-'+cursor,threadId:'thread-A',turnId:'',chat:'chat-A',group:false,userText:'用户直接提供的稳定个人事实 '+cursor,assistantText:'普通助手回复',validatedOutcome:true,cursor,...extra});
function temporary(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'qq-memory-sleep-'));
  t.after(()=>{const relative=path.relative(path.resolve(os.tmpdir()),path.resolve(root));assert(relative.startsWith('qq-memory-sleep-')&&!relative.includes(path.sep));fs.rmSync(root,{recursive:true,force:true});});return root;
}
function fixture(t){
  const root=temporary(t),memory=new Memory(path.join(root,'global.json'),path.join(root,'account','private-memory.json'));
  const f={root,memory,file:path.join(root,'account','memory-sleep-state.json'),time:Date.parse('2026-11-05T12:00:00+08:00'),idle:true,reads:[],reviews:[],logs:[],rows:[source()]};
  f.at=value=>{f.time=Date.parse(value);};f.saved=()=>JSON.parse(fs.readFileSync(f.file,'utf8'));
  f.readPage=options=>{const rows=f.rows.filter(row=>row.cursor>options.after);return {sources:rows,next:rows.at(-1)?.cursor??options.after,hasMore:false};};
  f.review=async(sources,options)=>{options.beforeStart();f.reviews.push({sources,options,claimed:f.saved()});options.onFinish({status:'completed',writes:1});return true;};
  f.create=()=>new MemorySleep({file:f.file,memory,readSources:options=>{f.reads.push(options);return f.readPage(options);},review:(sources,options)=>f.review(sources,options),isIdle:()=>f.idle,now:()=>f.time,log:message=>f.logs.push(message)});
  f.worker=f.create();t.after(()=>f.worker.stop());
  f.configure=(enabled,time='03:00')=>memory.change({action:'configure-sleep',revision:memory.snapshot().revision,sleep:{enabled,time,timeZone:'Asia/Hong_Kong'}});
  return f;
}

test('sleep windows use Hong Kong calendar days across month, year and leap-day boundaries',()=>{
  assert.deepEqual(sleepWindow('2026-11-05'),{start:'2026-11-04T16:00:00.000Z',end:'2026-11-05T16:00:00.000Z',nextDay:'2026-11-06'});
  assert.equal(sleepWindow('2026-12-31').nextDay,'2027-01-01');assert.equal(sleepWindow('2028-02-29').nextDay,'2028-03-01');
  for(const day of ['2026-02-29','2026-11-31','2026-11-05T00:00:00Z','yesterday',''])assert.throws(()=>sleepWindow(day));
});

test('first enablement starts today and waits until the next day at the configured Hong Kong time',async t=>{
  const f=fixture(t);assert.equal(f.saved().nextDay,'2026-11-05');assert.equal(await f.worker.tick(),false);assert.equal(f.reads.length,0);
  f.at('2026-11-06T02:59:59.999+08:00');assert.equal(await f.worker.tick(),false);assert.equal(f.reviews.length,0);
  f.at('2026-11-06T03:00:00+08:00');assert.equal(await f.worker.tick(),true);
  assert.equal(f.reads[0].start,'2026-11-04T16:00:00.000Z');assert.equal(f.reads[0].end,'2026-11-05T16:00:00.000Z');assert.equal(f.reads[0].after,0);
  assert.equal(f.reviews[0].sources[0].turnId,'history-record:1');assert.equal(f.reviews[0].sources[0].validatedOutcome,false);assert.match(f.reviews[0].options.context,/2026-11-05/);assert.match(f.reviews[0].options.context,/稳定个人事实/);assert.equal(f.saved().nextDay,'2026-11-06');assert.equal(await f.worker.tick(),false);assert.equal(f.reviews.length,1);
});

test('sleep respects a changed fixed time and postpones due work while the account is busy',async t=>{
  const f=fixture(t);f.configure(true,'04:15');f.at('2026-11-06T04:14:59.999+08:00');assert.equal(await f.worker.tick(),false);f.at('2026-11-06T04:15:00+08:00');f.idle=false;assert.equal(await f.worker.tick(),false);assert.equal(f.reads.length,0);assert.equal(f.saved().nextDay,'2026-11-05');
  f.idle=true;assert.equal(await f.worker.tick(),true);assert.equal(f.reviews.length,1);
});

test('days without dialogue advance durably without invoking a model or repeating the day',async t=>{
  const f=fixture(t);f.rows=[];f.at('2026-11-06T03:00:00+08:00');assert.equal(await f.worker.tick(),true);assert.equal(f.reviews.length,0);assert.equal(f.saved().lastAttempt.status,'skipped');assert.equal(f.saved().nextDay,'2026-11-06');
  f.worker=f.create();assert.equal(await f.worker.tick(),false);assert.equal(f.reads.length,1);assert.equal(f.reviews.length,0);
});

test('a model worker that becomes busy before claiming leaves the same day and cursor pending',async t=>{
  const f=fixture(t);f.at('2026-11-06T03:00:00+08:00');const normal=f.review;f.review=async()=>false;assert.equal(await f.worker.tick(),false);assert.equal(f.saved().nextDay,'2026-11-05');assert.equal(f.saved().cursor,0);assert.equal(f.saved().lastAttempt,undefined);
  f.review=normal;assert.equal(await f.worker.tick(),true);assert.equal(f.reviews.length,1);
});

test('restart catches up missed days from the ledger one day at a time without scanning older history',async t=>{
  const f=fixture(t);f.worker.stop();f.at('2026-11-08T10:00:00+08:00');f.worker=f.create();
  for(let index=0;index<3;index++)assert.equal(await f.worker.tick(),true);
  assert.deepEqual(f.reads.map(options=>options.start),['2026-11-04T16:00:00.000Z','2026-11-05T16:00:00.000Z','2026-11-06T16:00:00.000Z']);assert.equal(f.saved().nextDay,'2026-11-08');assert.equal(await f.worker.tick(),false);assert.equal(f.reviews.length,3);
});

test('claim is durable before the model runs and a crashed final batch is never replayed on restart',async t=>{
  const f=fixture(t);f.at('2026-11-06T03:00:00+08:00');f.review=async(sources,options)=>{options.beforeStart();f.reviews.push({sources});const claimed=f.saved();assert.equal(claimed.lastAttempt.status,'running');assert.equal(claimed.nextDay,'2026-11-06');assert.equal(claimed.progress.parts,1);throw new Error('Simulated worker disappearance');};
  assert.equal(await f.worker.tick(),false);assert.equal(f.reviews.length,1);f.worker.stop();f.worker=f.create();assert.equal(f.saved().lastAttempt.status,'interrupted');assert.equal(await f.worker.tick(),false);assert.equal(f.reviews.length,1);assert.equal(f.saved().progress.failures,1);
});

test('long days persist batch cursors across restart and expose partial totals for an interrupted batch',async t=>{
  const f=fixture(t);f.at('2026-11-06T03:00:00+08:00');f.readPage=options=>options.after===0?{sources:[source(11,{userTextTruncated:true})],next:11,hasMore:true}:{sources:[source(22,{assistantTextTruncated:true})],next:22,hasMore:false};
  f.review=async(sources,options)=>{options.beforeStart();f.reviews.push({sources});throw new Error('Crashed after claim');};assert.equal(await f.worker.tick(),false);assert.equal(f.saved().cursor,11);assert.equal(f.saved().nextDay,'2026-11-05');
  f.worker.stop();f.worker=f.create();f.review=async(sources,options)=>{options.beforeStart();f.reviews.push({sources});options.onFinish({status:'completed',writes:2});return true;};assert.equal(await f.worker.tick(),true);
  assert.equal(f.reads.at(-1).after,11);assert.deepEqual(f.reviews.map(review=>review.sources[0].cursor),[11,22]);const saved=f.saved();assert.equal(saved.cursor,0);assert.equal(saved.nextDay,'2026-11-06');assert.equal(saved.lastAttempt.status,'partial');assert.equal(saved.lastAttempt.writes,2);assert.equal(saved.lastAttempt.truncated,2);assert.equal(saved.progress.parts,2);assert.equal(saved.progress.failures,1);assert.equal(await f.worker.tick(),false);
});

test('failed batches are consumed once and a later successful batch retains the partial summary',async t=>{
  const f=fixture(t);f.at('2026-11-06T03:00:00+08:00');f.readPage=options=>options.after===0?{sources:[source(10)],next:10,hasMore:true}:{sources:[source(20)],next:20,hasMore:false};
  f.review=async(sources,options)=>{options.beforeStart();f.reviews.push({sources});options.onFinish({status:sources[0].cursor===10?'write_failed':'completed',writes:sources[0].cursor===10?0:1});return sources[0].cursor!==10;};
  assert.equal(await f.worker.tick(),true);assert.equal(f.saved().lastAttempt.status,'write_failed');assert.equal(f.saved().cursor,10);assert.equal(await f.worker.tick(),true);assert.deepEqual(f.reviews.map(review=>review.sources[0].cursor),[10,20]);assert.equal(f.saved().lastAttempt.status,'partial');assert.equal(f.saved().lastAttempt.writes,1);assert.equal(await f.worker.tick(),false);assert.equal(f.reviews.length,2);
});

for(const totalSwitch of [false,true])test(`disabled ${totalSwitch?'automatic memory':'daily sleep'} prevents reads and excludes disabled backlog`,async t=>{
  const f=fixture(t);if(totalSwitch)f.memory.change({action:'configure',revision:f.memory.snapshot().revision,automatic:{enabled:false,reviewEveryTurns:10}});else f.configure(false);
  f.at('2026-11-08T10:00:00+08:00');assert.equal(await f.worker.tick(),false);assert.equal(f.reads.length,0);assert.equal(f.saved().nextDay,'2026-11-08');
  if(totalSwitch)f.memory.change({action:'configure',revision:f.memory.snapshot().revision,automatic:{enabled:true,reviewEveryTurns:10}});else f.configure(true);
  assert.equal(await f.worker.tick(),false);f.at('2026-11-09T03:00:00+08:00');assert.equal(await f.worker.tick(),true);assert.equal(f.reads[0].start,'2026-11-07T16:00:00.000Z');
});

for(const totalSwitch of [false,true])test(`closing ${totalSwitch?'automatic memory':'daily sleep'} during a review revokes writes without replaying the day`,async t=>{
  const f=fixture(t),configure=enabled=>totalSwitch?f.memory.change({action:'configure',revision:f.memory.snapshot().revision,automatic:{enabled,reviewEveryTurns:10}}):f.configure(enabled);
  f.at('2026-11-06T03:00:00+08:00');f.review=async(sources,options)=>{assert.equal(options.canWrite(),true);options.beforeStart();configure(false);assert.equal(options.canWrite(),false);options.onFinish({status:'disabled',writes:0});return false;};
  assert.equal(await f.worker.tick(),true);assert.equal(f.saved().lastAttempt.status,'disabled');configure(true);assert.equal(await f.worker.tick(),false);
});

test('concurrent ticks and stopping during history reads cannot start duplicate or late models',async t=>{
  const f=fixture(t),pending=deferred();f.at('2026-11-06T03:00:00+08:00');f.readPage=()=>pending.promise;const first=f.worker.tick();assert.equal(await f.worker.tick(),false);assert.equal(f.reads.length,1);f.worker.stop();pending.resolve({sources:[source()],next:1,hasMore:false});assert.equal(await first,false);assert.equal(f.reviews.length,0);assert.equal(f.saved().nextDay,'2026-11-05');
});

test('invalid or unreadable ledgers pause sleep instead of replaying history',async t=>{
  const f=fixture(t);f.worker.stop();fs.writeFileSync(f.file,JSON.stringify({version:1,nextDay:'2026-11-05',cursor:-1}));f.worker=f.create();f.at('2026-11-06T03:00:00+08:00');assert.equal(f.worker.status().unavailable,true);assert.equal(await f.worker.tick(),false);assert.equal(f.reads.length,0);assert.equal(f.reviews.length,0);
});

function schedulerFixture(t){
  const root=temporary(t),users=[{id:'A'},{id:'B'}],memories=new Map(users.map(user=>[user.id,new Memory(path.join(root,'global.json'),path.join(root,user.id,'private-memory.json'))]));
  const f={root,users,memories,time:Date.parse('2026-11-05T12:00:00+08:00'),available:true,idle:true,reads:[],gets:[],reviews:[],rows:new Map(users.map(user=>[user.id,[source(1,{messageId:user.id+'-message',userText:'ONLY '+user.id})]]))};
  f.accounts={config:{users},memory:user=>memories.get(user.id),idle:()=>f.idle,get:async user=>{f.gets.push(user.id);if(f.getOverride)return f.getOverride(user);return {memoryReview:{reviewSources:async(sources,options)=>{options.beforeStart();f.reviews.push({user:user.id,sources});options.onFinish({status:'completed',writes:1});return true;}}};}};
  f.history={memorySources(user,options){f.reads.push({user,options});return {sources:f.rows.get(user)||[],next:f.rows.get(user)?.at(-1)?.cursor??options.after,hasMore:false};}};
  f.scheduler=new MemorySleepScheduler({accounts:f.accounts,history:f.history,now:()=>f.time,isAvailable:()=>f.available,intervalMs:600000});t.after(()=>f.scheduler.stop());
  f.init=async()=>{f.scheduler.start();await until(()=>!f.scheduler.running);};f.due=()=>{f.time=Date.parse('2026-11-06T03:00:00+08:00');};return f;
}

test('the service scheduler keeps account histories, workers and claims separate',async t=>{
  const f=schedulerFixture(t);await f.init();assert.equal(f.gets.length,0);f.due();assert.equal(await f.scheduler.tick(),true);assert.deepEqual(f.gets,['A','B']);assert.deepEqual(f.reviews.map(review=>[review.user,review.sources[0].userText]),[['A','ONLY A'],['B','ONLY B']]);assert.equal(f.scheduler.status(f.users[0]).lastAttempt.writes,1);assert.equal(f.scheduler.status(f.users[1]).lastAttempt.writes,1);assert.equal(f.scheduler.workers.size,2);assert.equal(await f.scheduler.tick(),true);assert.equal(f.gets.length,2);
});

test('empty accounts do not start Codex and a missing history source cannot start any account model',async t=>{
  const f=schedulerFixture(t);f.rows.set('A',[]);await f.init();f.due();await f.scheduler.tick();assert.deepEqual(f.gets,['B']);assert.equal(f.scheduler.status(f.users[0]).lastAttempt.status,'skipped');
  f.scheduler.stop();const isolated=new MemorySleepScheduler({accounts:f.accounts,history:null,now:()=>Date.parse('2026-11-07T03:00:00+08:00')});t.after(()=>isolated.stop());isolated.start();await until(()=>!isolated.running);assert.deepEqual(f.gets,['B']);
});

test('stopping the service timer prevents new workers and a late account initialization cannot claim or review',async t=>{
  const f=schedulerFixture(t);await f.init();f.due();const pending=deferred();f.getOverride=()=>pending.promise;const tick=f.scheduler.tick();await until(()=>f.gets.length===1);f.scheduler.stop();assert.equal(f.scheduler.timer,null);let lateReview=false;pending.resolve({memoryReview:{reviewSources:async()=>{lateReview=true;}}});await tick;assert.equal(lateReview,false);assert.deepEqual(f.gets,['A']);assert.equal(f.scheduler.status(f.users[0]).lastAttempt,undefined);assert.equal(await f.scheduler.tick(),false);assert.equal(f.gets.length,1);
});

test('service draining and account activity delay scheduled initialization without consuming a day',async t=>{
  const f=schedulerFixture(t);await f.init();f.due();f.available=false;assert.equal(await f.scheduler.tick(),false);assert.equal(f.reads.length,0);f.available=true;f.idle=false;await f.scheduler.tick();assert.equal(f.gets.length,0);assert.equal(f.reads.length,0);f.idle=true;await f.scheduler.tick();assert.deepEqual(f.gets,['A','B']);
});
