import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ReleaseNotifications, formatReleaseNotice } from '../src/ops/release-notifications.mjs';

const release={id:'mobile-message-combining-v1',text:'已支持连续图片和文字合并处理。'};
const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};};
function fixture(t,options={}) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'qq-release-notices-')),file=path.join(root,'runtime','release-notifications.json'),users=[{id:'A'},{id:'B'}],sent=[],records=[];
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const config={file,users:()=>users,send:async(user,text)=>{sent.push({user,text});return {id:`platform-${user.id}`};},record:async(user,entry)=>{records.push({user,entry});},...options};
  const notifications=new ReleaseNotifications(config);
  return {root,file,users,sent,records,config,notifications,state:()=>JSON.parse(fs.readFileSync(file,'utf8'))};
}

test('new release previews use the shared heading and title without writing and match delivery and history exactly',async t=>{
  const f=fixture(t),input={id:'sleep-memory-v1',title:' 每日睡眠整理 ',text:' \n每日凌晨整理长期记忆。\n保留用户事实的原文依据。 \n'};
  const expected='【QQ Codex Bridge 更新通知】\n主题：每日睡眠整理\n\n更新内容：\n每日凌晨整理长期记忆。\n保留用户事实的原文依据。';
  const preview=f.notifications.preview(input);
  assert.deepEqual(preview,{id:input.id,title:'每日睡眠整理',text:expected,legacy:false});assert.equal(fs.existsSync(f.file),false);assert.equal(fs.existsSync(f.file+'.tmp'),false);assert.equal(f.sent.length,0);assert.equal(f.records.length,0);
  await f.notifications.broadcast(input);
  assert(f.sent.every(entry=>entry.text===preview.text));assert(f.records.every(({entry})=>entry.text===preview.text&&entry.title==='每日睡眠整理'));
  assert.equal(f.state().releases[0].text,input.text);assert.deepEqual(f.state().releases[0].notice,{version:1,title:'每日睡眠整理',text:expected});
  assert.deepEqual(f.notifications.preview({id:'default-title',text:' 默认主题正文 '}),{id:'default-title',title:'功能更新',text:'【QQ Codex Bridge 更新通知】\n主题：功能更新\n\n更新内容：\n默认主题正文',legacy:false});
});

test('invalid titles and final message limits reject before ledger creation or any delivery attempt',async t=>{
  const f=fixture(t),overhead=formatReleaseNotice({text:'x'}).length-1;
  assert.equal(formatReleaseNotice({text:'更'.repeat(1400-overhead)}).length,1400);
  assert.match(formatReleaseNotice({title:'题'.repeat(60),text:'正文'}),/主题：题/);
  const invalid=[
    ...['',' ','多行\n标题','多行\r标题','含\u0000控制符','题'.repeat(61)].map(title=>({id:'invalid-title',title,text:'正文'})),
    {id:'oversized',text:'更'.repeat(1401-overhead)},
    // Local paths grow when rendered as QQ Markdown even when source text fits within 1400 characters.
    {id:'oversized-markdown',text:'[本机路径](C:\\'+ '*'.repeat(900)+')'},
  ];
  for(const input of invalid){assert.throws(()=>f.notifications.preview(input));await assert.rejects(f.notifications.broadcast(input));assert.equal(fs.existsSync(f.file),false);assert.equal(fs.existsSync(f.file+'.tmp'),false);}
  assert.equal(f.sent.length,0);assert.equal(f.records.length,0);
});

test('saved titles survive restart and omitted-title repeats while conflicting explicit titles never send',async t=>{
  const f=fixture(t),input={...release,title:'消息合并'};await f.notifications.broadcast(input);
  const restored=new ReleaseNotifications(f.config);f.users.push({id:'C'});
  const preview=restored.preview(release);assert.equal(preview.title,'消息合并');assert.equal(preview.text,f.sent[0].text);
  const counts=await restored.broadcast(release);assert.equal(counts.skipped,2);assert.equal(counts.sent,1);assert.equal(f.sent.at(-1).text,preview.text);
  await assert.rejects(restored.broadcast({...release,title:'另一个主题'}),/不同/);assert.throws(()=>restored.preview({...release,title:'另一个主题'}),/不同/);assert.equal(f.sent.length,3);assert.equal(f.state().releases[0].notice.title,'消息合并');
});

test('legacy release states remain skipped and newly paired recipients receive the exact original text',async t=>{
  const users=['A','B','C','D','E'].map(id=>({id})),f=fixture(t,{users:()=>users}),text=' \n旧通知的原文及换行必须保留。\n ';
  const recipients=['sent','failed','unknown','attempted'].map((status,index)=>({userId:users[index].id,status,attemptedAt:'2026-10-15T00:00:00Z'}));
  fs.mkdirSync(path.dirname(f.file),{recursive:true});fs.writeFileSync(f.file,JSON.stringify({version:1,releases:[{id:release.id,text,recipients}]}));
  const before=fs.readFileSync(f.file,'utf8'),restored=new ReleaseNotifications(f.config),input={id:release.id,text};
  assert.deepEqual(restored.preview(input),{id:release.id,title:null,text,legacy:true});assert.equal(fs.readFileSync(f.file,'utf8'),before);
  await assert.rejects(restored.broadcast({...input,title:'补充标题'}),/不同/);assert.equal(f.sent.length,0);
  const result=await restored.broadcast(input);assert.equal(result.skipped,4);assert.equal(result.sent,1);assert.deepEqual(f.sent.map(({user})=>user.id),['E']);assert.equal(f.sent[0].text,text);assert.equal(f.records[0].entry.text,text);assert.equal(f.records[0].entry.title,undefined);
  const saved=f.state().releases[0];assert.equal(saved.text,text);assert.equal(saved.notice,undefined);assert.deepEqual(saved.recipients.slice(0,4),recipients);
  const again=await new ReleaseNotifications(f.config).broadcast(input);assert.equal(again.skipped,5);assert.equal(again.attempted,0);assert.equal(f.sent.length,1);
});

test('concurrent new releases keep one selected title and reject a queued title conflict',async t=>{
  const gate=deferred(),f=fixture(t,{send:async(user,text)=>{f.sent.push({user,text});if(user.id==='A')await gate.promise;return {id:user.id};}}),input={...release,title:'固定主题'};
  const first=f.notifications.broadcast(input),same=f.notifications.broadcast(release),conflicting=f.notifications.broadcast({...release,title:'冲突主题'});
  const rejected=assert.rejects(conflicting,/不同/);await new Promise(resolve=>setImmediate(resolve));gate.resolve();const [a,b]=await Promise.all([first,same]);await rejected;
  assert.equal(a.sent,2);assert.equal(b.skipped,2);assert.deepEqual(f.sent.map(({user})=>user.id),['A','B']);assert(f.sent.every(({text})=>text===formatReleaseNotice(input)));assert.equal(f.state().releases[0].notice.title,'固定主题');
});

test('corrupt notice metadata fails closed without resetting or rewriting recipient history',t=>{
  const f=fixture(t),notice={version:1,title:'功能更新',text:formatReleaseNotice(release)};
  fs.mkdirSync(path.dirname(f.file),{recursive:true});
  for(const broken of [null,{...notice,version:2},{...notice,title:'多行\n标题'},{...notice,text:notice.text+'篡改'},{...notice,title:' 未规范化 '}]){
    const data=JSON.stringify({version:1,releases:[{...release,notice:broken,recipients:[{userId:'A',status:'unknown'}]}]});fs.writeFileSync(f.file,data);
    assert.throws(()=>new ReleaseNotifications(f.config),/损坏/);assert.equal(fs.readFileSync(f.file,'utf8'),data);assert.equal(f.sent.length,0);
  }
});

test('each currently paired account gets one durable attempt and one history record',async t=>{
  let f;f=fixture(t,{send:async(user,text)=>{const current=f.state().releases[0].recipients.find(entry=>entry.userId===user.id);assert.equal(current.status,'attempted');assert.equal(current.platformMessageId,undefined);f.sent.push({user,text});return {platformMessageId:`msg-${user.id}`};}});
  const counts=await f.notifications.broadcast(release);
  assert.deepEqual(counts,{recipients:2,attempted:2,sent:2,failed:0,unknown:0,skipped:0,storageErrors:0,recordErrors:0});
  assert.equal(f.records.length,2);assert.deepEqual(f.state().releases[0].recipients.map(entry=>[entry.userId,entry.status,entry.platformMessageId]),[['A','sent','msg-A'],['B','sent','msg-B']]);
  assert.equal(JSON.stringify(counts).includes('msg-A'),false);assert.equal(JSON.stringify(counts).includes('"A"'),false);
});

test('restart and repeated release skip previous attempts while newly paired accounts receive once',async t=>{
  const f=fixture(t);await f.notifications.broadcast(release);const restored=new ReleaseNotifications(f.config);
  f.users.push({id:'C'});const counts=await restored.broadcast(release);assert.equal(counts.skipped,2);assert.equal(counts.attempted,1);assert.equal(counts.sent,1);assert.deepEqual(f.sent.map(entry=>entry.user.id),['A','B','C']);
  f.users.splice(0,1);await restored.broadcast({...release,id:'next-release'});assert.deepEqual(f.sent.slice(-2).map(entry=>entry.user.id),['B','C']);
});

test('disabled notifications reject before writing or sending',async t=>{
  const f=fixture(t,{enabled:false});await assert.rejects(f.notifications.broadcast(release),/已禁用/);assert.equal(f.sent.length,0);assert.equal(fs.existsSync(f.file),false);
});

test('reusing a release ID with different text is refused',async t=>{
  const f=fixture(t);await f.notifications.broadcast(release);await assert.rejects(f.notifications.broadcast({...release,text:'different'}),/不同/);assert.equal(f.sent.length,2);assert.equal(f.state().releases[0].text,release.text);
});

test('concurrent same-release broadcasts are serialized without duplicate sends',async t=>{
  const gate=deferred(),sent=[],f=fixture(t,{send:async user=>{sent.push(user.id);if(user.id==='A')await gate.promise;return {id:user.id};}});
  const first=f.notifications.broadcast(release),second=f.notifications.broadcast(release);assert.equal(f.notifications.busy(),true);await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(sent,['A']);gate.resolve();const [a,b]=await Promise.all([first,second]);assert.equal(a.sent,2);assert.equal(b.skipped,2);assert.deepEqual(sent,['A','B']);assert.equal(f.notifications.busy(),false);
});

test('a queued different-text release is still refused after its predecessor finishes',async t=>{
  const gate=deferred(),f=fixture(t,{send:async user=>{await gate.promise;return {id:user.id};}}),first=f.notifications.broadcast(release),second=f.notifications.broadcast({...release,text:'changed'});
  const rejected=assert.rejects(second,/不同/);gate.resolve();await first;await rejected;assert.equal(f.state().releases.length,1);
});

test('only definite platform rejections are failed; uncertain outcomes are never retried',async t=>{
  const cases=[['forbidden',{status:403,code:123},'failed'],['business',{status:200,code:40001},'failed'],['code-only',{code:40001},'failed'],['explicit',{definite:true},'failed'],['timeout',{code:'UND_ERR_CONNECT_TIMEOUT'},'unknown'],['network',{code:'ECONNRESET'},'unknown'],['server',{status:503,code:123},'unknown'],['explicit-unknown',{status:400,definite:false},'unknown']];
  const f=fixture(t,{users:()=>cases.map(([id])=>({id})),send:async user=>{const [,details]=cases.find(([id])=>id===user.id);throw Object.assign(new Error('send failed'),details);}});
  const result=await f.notifications.broadcast(release);assert.equal(result.failed,4);assert.equal(result.unknown,4);assert.deepEqual(f.state().releases[0].recipients.map(entry=>[entry.userId,entry.status]),cases.map(([id,,status])=>[id,status]));
  const next=await new ReleaseNotifications(f.config).broadcast(release);assert.equal(next.attempted,0);assert.equal(next.skipped,8);
});

test('a successful HTTP response without a platform message ID remains unknown',async t=>{
  const f=fixture(t,{send:async()=>({ok:true})});const result=await f.notifications.broadcast(release);assert.equal(result.sent,0);assert.equal(result.unknown,2);assert.equal(f.state().releases[0].recipients[0].error.code,'MISSING_MESSAGE_ID');assert.equal((await f.notifications.broadcast(release)).skipped,2);
});

test('initial ledger persistence failure prevents every send',async t=>{
  const f=fixture(t);t.mock.method(fs,'renameSync',()=>{throw new Error('disk unavailable');});
  await assert.rejects(f.notifications.broadcast(release),err=>err.code==='NOTIFICATION_PERSIST_FAILED'&&err.counts.attempted===0);assert.equal(f.sent.length,0);assert.equal(f.records.length,0);assert.equal(fs.existsSync(f.file),false);
});

test('attempt persistence failure prevents send and preserves previous durable state',async t=>{
  const f=fixture(t),rename=fs.renameSync;let writes=0;
  t.mock.method(fs,'renameSync',(...args)=>{if(++writes===2)throw new Error('attempt save failed');return rename(...args);});
  await assert.rejects(f.notifications.broadcast(release),/无法安全保存/);assert.equal(f.sent.length,0);assert.equal(f.state().releases[0].recipients.length,0);
});

test('failure to persist a sent outcome leaves durable attempted and never resends after restart',async t=>{
  const f=fixture(t,{users:()=>[{id:'A'}]}),rename=fs.renameSync;let writes=0;
  const mock=t.mock.method(fs,'renameSync',(...args)=>{if(++writes===3)throw new Error('final save failed');return rename(...args);});
  const result=await f.notifications.broadcast(release);assert.equal(result.sent,1);assert.equal(result.storageErrors,1);assert.equal(f.sent.length,1);assert.equal(f.state().releases[0].recipients[0].status,'attempted');assert.equal(f.records[0].entry.status,'sent');assert.equal(f.records[0].entry.platformMessageId,'platform-A');
  mock.mock.restore();const restored=new ReleaseNotifications(f.config);assert.equal((await restored.broadcast(release)).skipped,1);assert.equal(f.sent.length,1);
  // The original instance can repair its dirty local outcome without another send.
  assert.equal((await f.notifications.broadcast(release)).skipped,1);assert.equal(f.state().releases[0].recipients[0].status,'sent');assert.equal(f.sent.length,1);
});

test('history failure does not change delivery status or cause another send or history replay',async t=>{
  let records=0;const f=fixture(t,{record:async()=>{records++;throw new Error('history unavailable');}}),result=await f.notifications.broadcast(release);
  assert.equal(result.sent,2);assert.equal(result.recordErrors,2);assert.equal(f.state().releases[0].recipients[0].status,'sent');assert.match(f.state().releases[0].recipients[0].recordError.message,/history/);
  await new ReleaseNotifications(f.config).broadcast(release);assert.equal(f.sent.length,2);assert.equal(records,2);
});

test('combined outcome-storage and history failures still cannot resend after restart',async t=>{
  const f=fixture(t,{users:()=>[{id:'A'}],record:async()=>{throw new Error('history down');}}),rename=fs.renameSync;let writes=0;
  const mock=t.mock.method(fs,'renameSync',(...args)=>{if(++writes>=3)throw new Error('disk down');return rename(...args);});
  const result=await f.notifications.broadcast(release);assert.equal(result.sent,1);assert.equal(result.recordErrors,1);assert.equal(result.storageErrors,2);assert.equal(f.state().releases[0].recipients[0].status,'attempted');
  mock.mock.restore();const restored=new ReleaseNotifications(f.config);assert.equal((await restored.broadcast(release)).skipped,1);assert.equal(f.sent.length,1);
});

test('account removal during a broadcast prevents its later send',async t=>{
  let f;f=fixture(t,{send:async user=>{f.sent.push(user.id);if(user.id==='A')f.users.splice(1,1);return {id:user.id};}});
  const result=await f.notifications.broadcast(release);assert.equal(result.sent,1);assert.equal(result.skipped,1);assert.deepEqual(f.sent,['A']);
});

test('disabling during an active broadcast prevents subsequent recipients',async t=>{
  let f;f=fixture(t,{send:async user=>{f.sent.push(user.id);f.notifications.enabled=false;return {id:user.id};}});
  await assert.rejects(f.notifications.broadcast(release),/已停止后续发送/);assert.deepEqual(f.sent,['A']);assert.equal(f.notifications.busy(),false);
});

test('an existing attempted record is skipped after a crash before final status is saved',async t=>{
  const f=fixture(t);fs.mkdirSync(path.dirname(f.file),{recursive:true});fs.writeFileSync(f.file,JSON.stringify({version:1,releases:[{...release,recipients:[{userId:'A',status:'attempted',attemptedAt:'2026-10-15T00:00:00Z'}]}]}));
  const restored=new ReleaseNotifications(f.config),result=await restored.broadcast(release);assert.equal(result.skipped,1);assert.equal(result.sent,1);assert.deepEqual(f.sent.map(entry=>entry.user.id),['B']);
});

test('empty and duplicate paired lists do not create extra sends',async t=>{
  const f=fixture(t,{users:()=>[]});assert.equal((await f.notifications.broadcast(release)).recipients,0);f.notifications.users=()=>[{id:'A'},{id:'A'}];const result=await f.notifications.broadcast(release);assert.equal(result.recipients,1);assert.equal(result.sent,1);
});

test('corrupt ledger fails closed instead of resetting the delivery history',t=>{
  const f=fixture(t);fs.mkdirSync(path.dirname(f.file),{recursive:true});fs.writeFileSync(f.file,'invalid json');assert.throws(()=>new ReleaseNotifications(f.config));
  fs.writeFileSync(f.file,JSON.stringify({version:1,releases:[{...release,recipients:[{userId:'A',status:'unexpected'}]}]}));assert.throws(()=>new ReleaseNotifications(f.config),/损坏/);assert.equal(f.sent.length,0);
});
