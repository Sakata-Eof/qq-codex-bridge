import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { History, UNASSIGNED } from '../src/history/store.mjs';

const range={start:'2026-11-04T16:00:00.000Z',end:'2026-11-05T16:00:00.000Z'};
function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'qq-history-memory-')),config={appId:'test-memory',users:[]};let history=new History(config,root),sequence=0;
  t.after(()=>{history.close();const relative=path.relative(path.resolve(os.tmpdir()),path.resolve(root));assert(relative.startsWith('qq-history-memory-')&&!relative.includes(path.sep));fs.rmSync(root,{recursive:true,force:true});});
  return {get history(){return history;},reopen(){history.close();history=new History(config,root);},record(user='A',entry={}){history.record(user,{recordId:'row-'+(++sequence),time:'2026-11-05T03:00:00.000Z',kind:'inbound',threadId:'thread-A',messageId:'message-'+sequence,text:'用户直接陈述的事实',chat:'chat-A',group:false,...entry});},read(options={}){return history.memorySources('A',{...range,...options});}};
}

test('daily memory sources stay within the QQ account and exact completed task identity',t=>{
  const f=fixture(t);f.record('A',{messageId:'same-message',text:'我的常用设备是测试电脑',group:true,chat:'group-A'});
  f.record('A',{messageId:'same-message',kind:'result',status:'completed',text:'Earlier result',turnId:'earlier-turn'});
  f.record('A',{messageId:'same-message',kind:'outbound',text:'Duplicate QQ delivery'});
  f.record('B',{messageId:'same-message',kind:'result',status:'completed',text:'PRIVATE B',turnId:'private-turn'});
  f.record('A',{messageId:'same-message',threadId:'other-thread',kind:'result',status:'completed',text:'OTHER THREAD'});
  f.record('A',{messageId:'same-message',kind:'result',status:'completed',text:'Latest completed result',turnId:'correct-turn'});
  f.record('A',{messageId:'same-message',kind:'result',status:'failed',text:'Failed later attempt',turnId:'failed-turn'});
  const page=f.read();assert.equal(page.sources.length,1);assert.equal(page.hasMore,false);
  const source=page.sources[0];assert.equal(source.userText,'我的常用设备是测试电脑');assert.equal(source.assistantText,'Latest completed result');assert.equal(source.turnId,'correct-turn');assert.equal(source.threadId,'thread-A');assert.equal(source.chat,'group-A');assert.equal(source.group,true);assert.equal(source.validatedOutcome,false);assert.equal(page.next,source.cursor);
  assert.equal(JSON.stringify(page).includes('PRIVATE B'),false);
});

test('daily sources exclude imports, unassigned controls, missing identities and command-only messages',t=>{
  const f=fixture(t);
  for(const entry of [{source:'codex-import'}, {threadId:UNASSIGNED}, {threadId:''}, {messageId:''}, {messageId:null}, {text:'  \t\n'}, {text:'/status'}, {text:' /remember 一次控制消息'}, {text:'/codex'}, {text:'/codex \n\t'}, {text:'/codexical is not the command'}])f.record('A',entry);
  f.record('A',{text:'/codex 我的工作是测试工程师',messageId:'valid-codex'});f.record('A',{text:'/codex\t使用制表分隔的任务',messageId:'valid-tab'});f.record('A',{text:'这是当前用户原话',messageId:'valid-plain'});
  assert.deepEqual(f.read().sources.map(source=>[source.messageId,source.userText]),[['valid-codex','我的工作是测试工程师'],['valid-tab','使用制表分隔的任务'],['valid-plain','这是当前用户原话']]);
});

test('daily sources use a half-open normalized time range and preserve insertion cursor order',t=>{
  const f=fixture(t);f.record('A',{time:'2026-11-04T15:59:59.999Z',messageId:'before'});f.record('A',{time:range.start,messageId:'start'});f.record('A',{time:'2026-11-05T15:59:59.999Z',messageId:'late'});f.record('A',{time:'2026-11-05T00:00:00.000Z',messageId:'inserted-later'});f.record('A',{time:range.end,messageId:'end'});
  const page=f.read({start:'2026-11-05T00:00:00+08:00',end:'2026-11-06T00:00:00+08:00'});assert.deepEqual(page.sources.map(source=>source.messageId),['start','late','inserted-later']);assert.deepEqual([...page.sources.map(source=>source.cursor)].sort((a,b)=>a-b),page.sources.map(source=>source.cursor));
});

test('daily source pages advance only returned sources and report exact remaining work',t=>{
  const f=fixture(t);for(let index=1;index<=5;index++)f.record('A',{messageId:'m'+index,text:'fact '+index});
  const first=f.read({limit:2}),second=f.read({limit:2,after:first.next}),third=f.read({limit:2,after:second.next}),empty=f.read({after:third.next});
  assert.deepEqual(first.sources.map(source=>source.messageId),['m1','m2']);assert.equal(first.hasMore,true);assert.equal(second.hasMore,true);assert.deepEqual(third.sources.map(source=>source.messageId),['m5']);assert.equal(third.hasMore,false);assert.deepEqual(empty,{sources:[],next:third.next,hasMore:false});
  const byChars=f.read({maxChars:7});assert.deepEqual(byChars.sources.map(source=>source.messageId),['m1']);assert.equal(byChars.hasMore,true);
});

test('long first sources cannot stall pagination and their bounded text is explicitly marked',t=>{
  const f=fixture(t);f.record('A',{messageId:'long',text:'用'.repeat(8100)});f.record('A',{kind:'result',status:'completed',messageId:'long',text:'答'.repeat(4100)});f.record('A',{messageId:'short',text:'短事实'});
  const first=f.read({maxChars:10});assert.equal(first.sources.length,1);assert.equal(first.sources[0].userText.length,8000);assert.equal(first.sources[0].assistantText.length,4000);assert.equal(first.sources[0].userTextTruncated,true);assert.equal(first.sources[0].assistantTextTruncated,true);assert.equal(first.hasMore,true);
  const next=f.read({after:first.next,maxChars:10});assert.deepEqual(next.sources.map(source=>source.messageId),['short']);assert.equal(next.hasMore,false);assert.equal(next.sources[0].userTextTruncated,undefined);
});

test('bounded candidate scans skip arbitrarily many invalid codex controls without losing facts',t=>{
  const f=fixture(t);for(let index=0;index<210;index++)f.record('A',{text:'/codex-invalid-'+index});f.record('A',{messageId:'first',text:'事实一'});for(let index=0;index<110;index++)f.record('A',{text:'/codex \t\n'});f.record('A',{messageId:'second',text:'事实二'});for(let index=0;index<105;index++)f.record('A',{text:'/codexical'});
  const first=f.read({limit:1}),second=f.read({after:first.next,limit:1});assert.deepEqual(first.sources.map(source=>source.messageId),['first']);assert.equal(first.hasMore,true);assert.deepEqual(second.sources.map(source=>source.messageId),['second']);assert.equal(second.hasMore,false);
});

test('daily source evidence remains readable from durable history after reopening the database',t=>{
  const f=fixture(t);f.record('A',{messageId:'durable',text:'服务重启后仍保留的用户事实'});const before=f.read();f.reopen();assert.deepEqual(f.read(),before);
});

test('daily memory queries reject invalid ranges and unbounded or unsafe pagination',t=>{
  const f=fixture(t);
  for(const options of [{start:'yesterday'}, {start:'2026-02-30T00:00:00Z'}, {start:'2026-11-05T24:00:00Z'}, {end:range.start}, {start:range.end}, {after:-1}, {after:1.5}, {after:Number.MAX_SAFE_INTEGER+1}, {limit:0}, {limit:1001}, {limit:'2'}, {maxChars:0}, {maxChars:1000001}, {maxChars:Infinity}])assert.throws(()=>f.read(options));
  assert.throws(()=>f.history.memorySources('',range));assert.throws(()=>f.history.memorySources('A'));assert.deepEqual(f.read(),{sources:[],next:0,hasMore:false});
});
