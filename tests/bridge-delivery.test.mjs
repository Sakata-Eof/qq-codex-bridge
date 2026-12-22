import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { Bridge } from '../src/core/bridge.mjs';

function fixture(t,{media=true}={}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'qq-bridge-delivery-')),workspace=path.join(root,'account'),other=path.join(root,'other');
  fs.mkdirSync(workspace);fs.mkdirSync(other);
  t.after(()=>{assert.equal(path.dirname(root),path.resolve(os.tmpdir()));assert(path.basename(root).startsWith('qq-bridge-delivery-'));fs.rmSync(root,{recursive:true,force:true});});
  const sent=[],files=[],observed=[],event={id:'source',user:'A',chat:'A',group:false};
  const transport={sendFile:async(e,file)=>{assert.equal(e,event);files.push(file);return {acceptedParts:1,totalParts:1,truncated:false};}};
  const bridge=new Bridge({ownerOpenId:'A',workspace,allowedRoots:[workspace],allowedGroups:[]},new EventEmitter(),async(e,text)=>{
    assert.equal(e,event);sent.push(text);return {acceptedParts:1,totalParts:1,truncated:false};
  },()=>{},path.join(root,'sessions.json'),()=>{},media?transport:null);
  bridge.onTaskEvent=(e,details)=>{assert.equal(e,event);observed.push(details);};
  const file=(name,folder=workspace)=>{const target=path.join(folder,name);fs.writeFileSync(target,'synthetic attachment');return target;};
  const deliver=async(last,extra={})=>{
    const state={event,last,threadId:'thread',turnId:'turn',...extra},original=state.last;
    const result=await bridge.deliver(state);assert.equal(state.last,original,'delivery must preserve the stored model result');return result;
  };
  return {root,workspace,other,bridge,sent,files,observed,event,transport,file,deliver};
}

test('sent image Markdown references disappear while explanatory text, normal files and web links remain',async t=>{
  const f=fixture(t),gif=f.file('开心 图.GIF'),png=f.file('preview.png'),report=f.file('report.txt');
  const result=await f.deliver(`已完成，结果见下方。\n![表情](<${gif}>)\n[预览](${png}:42)\n[报告](${report})\n[网页](https://example.com/image.png)`);
  assert.equal(f.sent.length,1);assert(f.sent[0].includes('已完成，结果见下方。'));
  assert(!f.sent[0].includes(gif));assert(!f.sent[0].includes(png));assert(!f.sent[0].includes('![表情]'));assert(!f.sent[0].includes('[预览]'));
  assert(f.sent[0].includes(`[报告](${report})`));assert(f.sent[0].includes('[网页](https://example.com/image.png)'));
  assert.deepEqual(f.files,[gif,png,report]);assert.equal(result.status,'sent');assert.equal(result.acceptedParts,4);assert.equal(result.truncated,false);
});

test('an image-only result sends the image once without creating an empty text message',async t=>{
  const f=fixture(t),image=f.file('reaction.gif'),result=await f.deliver(`  ![开心](<${image}>)\n  `);
  assert.deepEqual(f.sent,[]);assert.deepEqual(f.files,[image]);
  assert.deepEqual(result,{status:'sent',acceptedParts:1,truncated:false,uncertain:false,code:undefined});
  assert.equal(f.observed[0].deliveryStatus,'delivering');assert.equal(f.observed.at(-1).stage,'completed');assert.equal(f.observed.at(-1).deliveryStatus,'sent');
});

test('invalid and foreign image references remain visible and are never attached',async t=>{
  const f=fixture(t),image=f.file('selected.png'),missing=path.join(f.workspace,'missing.gif'),foreign=f.file('private.gif',f.other);
  const directory=path.join(f.workspace,'folder.gif');fs.mkdirSync(directory);
  const references=`![缺失](<${missing}>)\n![越界](<${foreign}>)\n[目录](<${directory}>)\n![网页](https://example.com/image.gif)`;
  const result=await f.deliver(`![已选](<${image}>)\n${references}`);
  assert.equal(f.sent.length,1);assert.equal(f.sent[0],references);assert.deepEqual(f.files,[image]);assert.equal(result.status,'sent');
});

test('without media delivery support the original local image reference remains text',async t=>{
  const f=fixture(t,{media:false}),image=f.file('image.png'),text=`说明\n![图](<${image}>)`,result=await f.deliver(text);
  assert.deepEqual(f.sent,[text]);assert.deepEqual(f.files,[]);assert.equal(result.status,'sent');assert.equal(result.acceptedParts,1);
});

test('only the first three attachments lose image references and overflow keeps a partial result',async t=>{
  const f=fixture(t),images=Array.from({length:4},(_,index)=>f.file(`image-${index}.png`));
  const result=await f.deliver(images.map((image,index)=>`![图${index}](<${image}>)`).join('\n'));
  assert.deepEqual(f.files,images.slice(0,3));assert.deepEqual(f.sent,[`![图3](<${images[3]}>)`]);
  assert.equal(result.status,'partial');assert.equal(result.truncated,true);assert.equal(result.code,'reply_truncated');assert.equal(result.acceptedParts,4);
});

test('generated files share the three-attachment limit before Markdown image references',async t=>{
  const f=fixture(t),generated=Array.from({length:3},(_,index)=>f.file(`generated-${index}.png`)),image=f.file('not-sent.gif'),text=`![未发送](<${image}>)`;
  const result=await f.deliver(text,{generated});
  assert.deepEqual(f.files,generated);assert.deepEqual(f.sent,[text]);assert.equal(result.status,'partial');assert.equal(result.truncated,true);
});

for(const [label,failure,status,uncertain] of [
  ['definite rejection',Object.assign(new Error('upload rejected'),{definite:true,status:400,acceptedParts:0,uncertain:false}),'failed',false],
  ['uncertain timeout',new Error('upload timed out'),'unknown',true]
])test(`image-only ${label} preserves a retrievable failure without counting the explanation as result delivery`,async t=>{
  const f=fixture(t),image=f.file('failed.gif');let attempts=0;
  f.transport.sendFile=async()=>{attempts++;throw failure;};
  const result=await f.deliver(`![表情](<${image}>)`);
  assert.equal(attempts,1);assert.equal(f.sent.length,1);assert(f.sent[0].includes(`/file ${image}`));assert(f.sent[0].includes('发送失败'));
  assert.equal(result.status,status);assert.equal(result.acceptedParts,0);assert.equal(result.uncertain,uncertain);
  assert.equal(result.code,uncertain?'attachment_uncertain':'attachment_failed');
  assert.equal(f.observed.at(-1).deliveryStatus,status);assert.equal(f.observed.at(-1).stage,uncertain?'uncertain':'completed');
});

test('an image upload failure keeps successful explanatory text partial and provides the recovery path',async t=>{
  const f=fixture(t),image=f.file('failed.png');let attempts=0;
  f.transport.sendFile=async()=>{attempts++;throw Object.assign(new Error('upload rejected'),{definite:true});};
  const result=await f.deliver(`这段文字仍需发送。\n![表情](<${image}>)`);
  assert.equal(attempts,1);assert.equal(f.sent.length,2);assert.equal(f.sent[0],'这段文字仍需发送。');assert(f.sent[1].includes(`/file ${image}`));
  assert.equal(result.status,'partial');assert.equal(result.acceptedParts,1);assert.equal(result.code,'attachment_failed');
});

test('removing repeated image references prevents false text truncation and duplicate uploads',async t=>{
  const f=fixture(t),image=f.file('one-image.gif'),text='已完成。\n'+Array.from({length:30},()=>`![图](<${image}>)`).join('\n');assert(text.length>1400);
  const result=await f.deliver(text);
  assert.deepEqual(f.sent,['已完成。']);assert.deepEqual(f.files,[image]);assert.equal(result.status,'sent');assert.equal(result.truncated,false);assert.equal(result.acceptedParts,2);
});

test('visible text still observes the attachment text limit after image links are hidden',async t=>{
  const f=fixture(t),image=f.file('image.png'),text='文'.repeat(1450),result=await f.deliver(`${text}\n![图](<${image}>)`);
  assert.deepEqual(f.sent,['文'.repeat(1400)]);assert.deepEqual(f.files,[image]);
  assert.equal(result.status,'partial');assert.equal(result.truncated,true);assert.equal(result.code,'reply_truncated');assert.equal(result.acceptedParts,2);
});

test('QQ text truncation remains partial after hiding image references',async t=>{
  const f=fixture(t),image=f.file('image.png');
  f.bridge.send=async(e,text)=>{assert.equal(e,f.event);f.sent.push(text);return {acceptedParts:2,totalParts:3,truncated:true};};
  const result=await f.deliver(`正文\n![图](<${image}>)`);
  assert.deepEqual(f.sent,['正文']);assert.deepEqual(f.files,[image]);assert.equal(result.status,'partial');assert.equal(result.truncated,true);assert.equal(result.acceptedParts,3);
});

test('an accepted image with an audit error keeps its successful delivery and is never retried',async t=>{
  const f=fixture(t),image=f.file('image.png');let attempts=0;
  f.transport.sendFile=async()=>{attempts++;throw Object.assign(new Error('audit unavailable'),{accepted:true,acceptedParts:1,totalParts:1,auditFailed:true,uncertain:false});};
  const result=await f.deliver(`![图](<${image}>)`);
  assert.equal(attempts,1);assert.equal(result.status,'sent');assert.equal(result.acceptedParts,1);assert.equal(result.uncertain,false);assert.equal(result.code,'reply_audit_failed');
});
