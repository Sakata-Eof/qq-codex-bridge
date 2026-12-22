import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { Bridge } from '../src/core/bridge.mjs';
import { Memory } from '../src/core/memory.mjs';
import { memorySkillFile } from '../src/paths.mjs';
import { reactionToolSpec } from '../src/core/reaction-tool.mjs';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}
async function until(predicate,label){for(let i=0;i<30;i++){if(predicate())return;await tick();}assert.fail(label);}

class RPC extends EventEmitter {
  constructor(account){super();this.account=account;this.calls=[];this.replies=[];this.threads=0;this.turns=0;}
  async call(method,params){
    this.calls.push({method,params});
    if(method==='thread/start')return {thread:{id:`thread-${this.account}-${++this.threads}`}};
    if(method==='thread/resume')return {thread:{id:params.threadId}};
    if(method==='turn/start')return {turn:{id:`turn-${this.account}-${++this.turns}`}};
    return {};
  }
  reply(id,result){this.replies.push({id,result});}
  write(message){this.replies.push(message);}
}

function fixture(t,{account='A',handler=true,memory=false}={}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'qq-bridge-reactions-'));
  t.after(()=>{
    assert.equal(path.dirname(root),path.resolve(os.tmpdir()));
    assert(path.basename(root).startsWith('qq-bridge-reactions-'));
    fs.rmSync(root,{recursive:true,force:true});
  });
  const rpc=new RPC(account),sent=[],invocations=[],stateFile=path.join(root,'sessions.json');
  const config={ownerOpenId:account,workspace:root,allowedRoots:[root],allowedGroups:[],...(memory?{memorySkillPath:memorySkillFile}:{})};
  const accountMemory=memory?new Memory(path.join(root,'global.json'),path.join(root,'private.json')):null;
  const send=async(e,text)=>{sent.push({id:e.id,text});};
  const bridge=new Bridge(config,rpc,send,()=>{},stateFile,()=>{},null,accountMemory);
  const reactionTool=async input=>{invocations.push(input);return {code:200,value:{status:'ready',file:path.join(root,'reaction.png')}};};
  if(handler)bridge.reactionTool=reactionTool;
  return {root,rpc,sent,invocations,bridge,config,stateFile,send,accountMemory,reactionTool,serial:0,
    event:(id,text='选一张合适的表情')=>({id,text,user:account,chat:account,group:false})};
}

async function start(f,id='source'){
  f.current=f.event(id);await f.bridge.handle(f.current);
  f.session=f.bridge.sessions.get(f.bridge.key(f.current));return f.session;
}
function emitTool(f,args={action:'status'},extra={}){
  const id=++f.serial,priorSent=f.sent.length,priorQuestions=f.bridge.questions.size;
  f.rpc.emit('request',{id,method:'item/tool/call',params:{threadId:f.session?.threadId,turnId:f.session?.turnId,callId:`call-${id}`,tool:'qq_reaction',arguments:args,...extra}});
  return {id,reply:async()=>{
    await until(()=>f.rpc.replies.some(reply=>reply.id===id),'reaction request should receive one reply');
    assert.equal(f.sent.length,priorSent,'a reaction request must not send a QQ message');
    assert.equal(f.bridge.questions.size,priorQuestions,'a reaction request must not create an approval');
    const replies=f.rpc.replies.filter(reply=>reply.id===id);assert.equal(replies.length,1);
    const result=replies[0].result;return {...result,data:JSON.parse(result.contentItems[0].text)};
  }};
}
async function tool(f,args,extra){return emitTool(f,args,extra).reply();}
async function finish(f,status='completed'){
  f.rpc.emit('notification',{method:'turn/completed',params:{threadId:f.session.threadId,turn:{id:f.session.turnId,status}}});
  await f.session.deliveryPromise;await tick();
}

test('new main threads register the data-only reaction tool alongside account memory',async t=>{
  const f=fixture(t,{memory:true});await start(f);
  const params=f.rpc.calls.find(call=>call.method==='thread/start').params;
  assert.deepEqual(params.dynamicTools.map(spec=>spec.name),['qq_memory','qq_reaction']);
  assert.deepEqual(params.dynamicTools.find(spec=>spec.name==='qq_reaction'),reactionToolSpec);
  assert.equal(reactionToolSpec.inputSchema.additionalProperties,false);
  assert.deepEqual(reactionToolSpec.inputSchema.properties.action.enum,['pick','status','import','off','on']);
  for(const key of ['user','cwd','requestId','command','shell'])assert(!Object.hasOwn(reactionToolSpec.inputSchema.properties,key));
  assert.equal(f.session.reactionTools,true);
  assert.equal(JSON.parse(fs.readFileSync(f.stateFile,'utf8'))[f.bridge.key(f.current)].reactionTools,true);
  const result=await tool(f,{action:'pick',mood:'joy',requested:true});
  assert.equal(result.success,true);assert.equal(result.data.file,path.join(f.root,'reaction.png'));
  assert.equal(f.invocations.length,1);
});

test('reaction arguments cannot select an account, directory or id; the server binds cwd and requestId',async t=>{
  const f=fixture(t);await start(f);
  const project=path.join(f.root,'project');fs.mkdirSync(project);f.session.cwd=project;
  for(const key of ['user','account','cwd','requestId','command','shell']){
    const result=await tool(f,{action:'status',[key]:'model-supplied'});
    assert.equal(result.success,false,key);assert.equal(f.invocations.length,0,key);
  }
  for(const args of [null,[],'status']){
    assert.equal((await tool(f,args)).success,false);assert.equal(f.invocations.length,0);
  }
  const args={action:'pick',mood:'amused',query:'开心',requested:true},callId='stable';
  const result=await tool(f,args,{callId,namespace:''});assert.equal(result.success,true);
  const requestId='tool:'+crypto.createHash('sha256').update(JSON.stringify([f.session.threadId,f.session.turnId,callId])).digest('hex');
  assert.deepEqual(f.invocations,[{...args,requestId,cwd:project}]);
  assert.deepEqual(args,{action:'pick',mood:'amused',query:'开心',requested:true});
});

test('broker-backed reactions keep the shared library outside model writable roots',async t=>{
  const f=fixture(t);f.config.reactionSkillPath=path.join(f.root,'qq-reactions','SKILL.md');
  f.config.reactionLibraryRoot=path.join(f.root,'shared-library');fs.mkdirSync(f.config.reactionLibraryRoot);
  await start(f);
  const configuration=f.rpc.calls.find(call=>call.method==='thread/start').params.config;
  assert.deepEqual(configuration.sandbox_workspace_write.writable_roots,[f.root]);
  assert.equal((await tool(f,{action:'status'})).success,true);
});

test('foreign threads, stale turns, namespaces and invalid call ids never invoke the handler',async t=>{
  const f=fixture(t);await start(f);
  const invalid=[{threadId:'foreign-thread'},{threadId:''},{turnId:'old-turn'},{turnId:''},{turnId:undefined},{namespace:'other'},
    {callId:''},{callId:undefined},{callId:42},{callId:'x'.repeat(201)}];
  for(const extra of invalid)assert.equal((await tool(f,{action:'status'},extra)).success,false,JSON.stringify(extra));
  assert.equal(f.invocations.length,0);
  assert.equal((await tool(f,{action:'status'},{callId:'x'.repeat(200)})).success,true);
  assert.equal(f.invocations.length,1);
  await finish(f);
  assert.equal((await tool(f,{action:'status'})).success,false);assert.equal(f.invocations.length,1);
});

test('account-local handlers reject another account thread and cannot be reached by an unpaired event',async t=>{
  const a=fixture(t,{account:'A'}),b=fixture(t,{account:'B'});await start(a);await start(b);
  assert.equal((await tool(b,{action:'status'},{threadId:a.session.threadId,turnId:a.session.turnId})).success,false);
  assert.equal(a.invocations.length,0);assert.equal(b.invocations.length,0);
  await b.bridge.handle({...b.event('foreign'),user:'A',chat:'A'});
  assert.equal(b.rpc.calls.filter(call=>call.method==='turn/start').length,1);
  assert.equal((await tool(a,{action:'status'})).success,true);
  assert.equal(a.invocations.length,1);assert.equal(b.invocations.length,0);
});

test('concurrent identical call ids share one promise and changed arguments are rejected',async t=>{
  const f=fixture(t),gate=deferred(),invocations=[];
  f.bridge.reactionTool=async input=>{invocations.push(input);return gate.promise;};await start(f);
  const args={action:'pick',mood:'thinking'},first=emitTool(f,args,{callId:'once'}),second=emitTool(f,args,{callId:'once'});
  await until(()=>invocations.length===1,'one broker request should be pending');
  assert.equal(f.rpc.replies.length,0);
  const changed=await tool(f,{...args,mood:'joy'},{callId:'once'});assert.equal(changed.success,false);assert.equal(invocations.length,1);
  gate.resolve({code:200,value:{status:'ready',file:path.join(f.root,'once.png')}});
  const [one,two]=await Promise.all([first.reply(),second.reply()]);assert.deepEqual(two,one);
  assert.deepEqual(await tool(f,args,{callId:'once'}),one);assert.equal(invocations.length,1);
});

test('handler errors and broker rejections return failures without replaying requests',async t=>{
  const f=fixture(t);let count=0;
  f.bridge.reactionTool=async()=>{count++;throw new Error('private diagnostic');};await start(f);
  const first=await tool(f,{action:'status'},{callId:'error'}),repeat=await tool(f,{action:'status'},{callId:'error'});
  assert.equal(first.success,false);assert.deepEqual(repeat,first);assert.equal(count,1);
  assert(!JSON.stringify(first).includes('private diagnostic'));
  f.bridge.reactionTool=async()=>({code:403,value:{error:'account authorization expired'}});
  const rejected=await tool(f,{action:'status'});assert.equal(rejected.success,false);assert.equal(rejected.data.error,'account authorization expired');
});

test('late replies after completion expire and the next turn never replays the old request',async t=>{
  const f=fixture(t),gate=deferred(),invocations=[];
  f.bridge.reactionTool=async input=>{invocations.push(input);return gate.promise;};await start(f);
  const oldTurn=f.session.turnId,pending=emitTool(f,{action:'pick',mood:'joy'},{callId:'reused'});
  await until(()=>invocations.length===1,'the first request should start');
  await finish(f);await start(f,'next');const sentAfterCompletion=f.sent.length;
  gate.resolve({code:200,value:{status:'ready',file:path.join(f.root,'late.png')}});
  // Completion sends the ordinary task result; the delayed tool adds no QQ delivery.
  await until(()=>f.rpc.replies.some(reply=>reply.id===pending.id),'late request should be rejected');
  const late=f.rpc.replies.find(reply=>reply.id===pending.id).result;
  assert.equal(late.success,false);assert.match(JSON.parse(late.contentItems[0].text).error,/过期/);
  assert.equal(f.sent.length,sentAfterCompletion);assert.equal(f.bridge.questions.size,0);assert.equal(invocations.length,1);
  assert.equal((await tool(f,{action:'pick',mood:'joy'},{callId:'reused',turnId:oldTurn})).success,false);
  assert.equal(invocations.length,1);
  f.bridge.reactionTool=async input=>{invocations.push(input);return {code:200,value:{status:'ready'}};};
  assert.equal((await tool(f,{action:'pick',mood:'joy'},{callId:'reused'})).success,true);
  assert.equal(invocations.length,2);assert.notEqual(invocations[0].requestId,invocations[1].requestId);
});

test('missing handlers do not register tools and reject persisted capabilities',async t=>{
  const f=fixture(t,{handler:false});await start(f);
  assert.equal(f.rpc.calls.find(call=>call.method==='thread/start').params.dynamicTools,undefined);
  assert.equal(f.session.reactionTools,false);
  f.session.reactionTools=true;
  assert.equal((await tool(f,{action:'status'})).success,false);assert.equal(f.invocations.length,0);
});

test('a completed turn cannot deliver a late tool reply while the next turn start is pending',async t=>{
  const f=fixture(t),reaction=deferred(),nextTurn=deferred();let invoked=0,starting=false;
  f.bridge.reactionTool=async()=>{invoked++;return reaction.promise;};await start(f);
  const pending=emitTool(f,{action:'pick',mood:'joy'});
  await until(()=>invoked===1,'the old reaction request should start');await finish(f);
  const original=f.rpc.call.bind(f.rpc);
  f.rpc.call=async(method,params)=>{if(method==='turn/start'){starting=true;await nextTurn.promise;}return original(method,params);};
  const next=start(f,'next');await until(()=>starting,'the next turn should be awaiting its start response');
  assert.equal(f.session.active,true);assert.equal(f.session.turnId,undefined);
  const sentAfterCompletion=f.sent.length;
  reaction.resolve({code:200,value:{status:'ready',file:path.join(f.root,'late.png')}});
  await until(()=>f.rpc.replies.some(reply=>reply.id===pending.id),'the old tool should receive an expired reply');
  const result=f.rpc.replies.find(reply=>reply.id===pending.id).result;
  nextTurn.resolve();await next;
  assert.equal(result.success,false);assert.match(JSON.parse(result.contentItems[0].text).error,/过期/);
  assert.equal(invoked,1);assert.equal(f.sent.length,sentAfterCompletion);assert.equal(f.bridge.questions.size,0);
});

test('legacy threads retain their context and never retrofit unavailable reaction tools',async t=>{
  for(const persisted of [undefined,false,'true']){
    const f=fixture(t),event=f.event('legacy'),key=f.bridge.key(event);
    fs.writeFileSync(f.stateFile,JSON.stringify({[key]:{cwd:f.root,threadId:'legacy-thread',turns:3,recent:[{prompt:'existing context',result:'saved'}],...(persisted===undefined?{}:{reactionTools:persisted})}}));
    f.bridge=new Bridge(f.config,f.rpc=new RPC('legacy'),f.send,()=>{},f.stateFile);
    f.bridge.reactionTool=f.reactionTool;await start(f);
    const resumed=f.rpc.calls.find(call=>call.method==='thread/resume');assert.equal(resumed.params.threadId,'legacy-thread');
    assert.equal(resumed.params.dynamicTools,undefined);assert(!f.rpc.calls.some(call=>call.method==='thread/start'));
    assert.deepEqual(f.session.recent,[{prompt:'existing context',result:'saved'}]);assert.equal(f.session.reactionTools,false);
    assert.equal((await tool(f,{action:'status'})).success,false);assert.equal(f.invocations.length,0);
  }
});

test('a persisted enabled tool resumes without re-registering and remains account bound after reload',async t=>{
  const f=fixture(t);await start(f);const threadId=f.session.threadId;await finish(f);
  const before=JSON.parse(fs.readFileSync(f.stateFile,'utf8'))[f.bridge.key(f.current)];assert.equal(before.reactionTools,true);
  f.rpc=new RPC('reload');f.bridge=new Bridge(f.config,f.rpc,f.send,()=>{},f.stateFile);f.bridge.reactionTool=f.reactionTool;
  await start(f,'after-reload');assert.equal(f.session.threadId,threadId);assert.equal(f.session.reactionTools,true);
  const resumed=f.rpc.calls.find(call=>call.method==='thread/resume');assert.equal(resumed.params.dynamicTools,undefined);
  assert(!f.rpc.calls.some(call=>call.method==='thread/start'));
  assert.equal((await tool(f,{action:'status'})).success,true);assert.equal(f.invocations.length,1);assert.equal(f.invocations[0].cwd,f.root);
});

test('review-owned requests route once before the main reaction handler without QQ approvals',async t=>{
  const f=fixture(t);await start(f);let owned=0,checked=0;
  f.bridge.memoryReview={handleRequest:message=>{
    checked++;if(message.params?.threadId!=='review-thread')return false;
    owned++;f.rpc.reply(message.id,{success:false,contentItems:[{type:'inputText',text:JSON.stringify({error:'review-owned'})}]});return true;
  }};
  const review=await tool(f,{action:'status'},{threadId:'review-thread',turnId:'review-turn'});
  assert.equal(review.success,false);assert.equal(review.data.error,'review-owned');assert.equal(owned,1);assert.equal(checked,1);assert.equal(f.invocations.length,0);
  assert.equal((await tool(f,{action:'status'})).success,true);assert.equal(checked,2);assert.equal(owned,1);assert.equal(f.invocations.length,1);
});
