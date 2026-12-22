import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Agent, buildConnector } from 'undici';
import { Bridge } from '../src/core/bridge.mjs';
import { QQ } from '../src/qq/client.mjs';

const event=(id,text='',extra={})=>({id,text,user:'owner',chat:'owner',group:false,attachments:[],...extra});
const privateStream='/v2/users/owner/stream_messages';

async function until(condition) {
  for(let i=0;i<200;i++){
    if(condition())return;
    await delay(10);
  }
  assert.fail('Expected event was not observed');
}

async function fixture(t,respond) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'qq-turn-stream-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const rpc=new EventEmitter(),qq=new QQ({},()=>{}),posts=[],replies=[];
  const original=event('origin','执行任务');
  rpc.call=async method=>method==='thread/start'?{thread:{id:'thread'}}:method==='turn/start'?{turn:{id:'turn'}}:{};
  rpc.reply=(id,result)=>replies.push([id,result]);
  qq.api=async(url,body)=>{posts.push({url,body});return respond?respond(url,body):{id:'qq-stream'};};
  const bridge=new Bridge({ownerOpenId:'owner',workspace:root,allowedRoots:[root],allowedGroups:['group']},
    rpc,(e,text,buttons,options)=>buttons?.length?qq.sendButtons(e,text,buttons,options):qq.send(e,text,options),
    ()=>{},path.join(root,'sessions.json'));
  bridge.createReplyStream=e=>qq.createReplyStream(e);
  await bridge.handle(original);
  const s=bridge.session(original);
  const notify=(method,params)=>rpc.emit('notification',{method,params:{threadId:'thread',turnId:'turn',...params}});
  const delta=(itemId,delta)=>notify('item/agentMessage/delta',{itemId,delta});
  const done=(id,text,phase='final_answer')=>notify('item/completed',{item:{type:'agentMessage',id,text,phase}});
  const complete=async()=>{notify('turn/completed',{turn:{id:'turn',status:'completed'}});await s.deliveryPromise;};
  const approve=(params={})=>rpc.emit('request',{method:'item/commandExecution/requestApproval',id:95,
    params:{threadId:'thread',turnId:'turn',command:'echo approve this',reason:'同意单次命令？',...params}});
  return {qq,bridge,original,s,posts,replies,notify,delta,done,complete,approve,root};
}

test('one QQ stream shows commentary and final text deltas in order without an extra final message',async t=>{
  const f=await fixture(t);
  f.notify('item/reasoning/textDelta',{itemId:'reason',delta:'private reasoning'});
  f.notify('item/agentMessage/delta',{turnId:'stale',itemId:'late',delta:'stale text'});
  f.delta('process','我在查');
  assert.equal(f.posts.length,1);
  assert.equal(f.posts[0].url,privateStream);
  assert.equal(f.posts[0].body.content_raw,'我在查');
  await f.s.stream.flight;
  f.done('process','我在查资料。','commentary');
  assert.equal(f.posts[1].body.content_raw,'我在查资料。');
  await f.s.stream.flight;
  f.delta('result','核对');
  assert.equal(f.posts[2].body.content_raw,'我在查资料。\n\n核对');
  await f.s.stream.flight;
  f.delta('result','完毕。');
  assert.equal(f.posts[3].body.content_raw,'我在查资料。\n\n核对完毕。');
  f.done('result','核对完毕。');
  await f.complete();
  assert.deepEqual(f.posts.map(({body:b})=>[b.input_state,b.index,b.stream_msg_id,b.msg_id,b.msg_seq]),[
    [1,0,undefined,'origin',1],[1,1,'qq-stream','origin',1],[1,2,'qq-stream','origin',1],[1,3,'qq-stream','origin',1],[10,4,'qq-stream','origin',1],
  ]);
  assert.equal(f.posts.at(-1).body.content_raw,'我在查资料。\n\n核对完毕。');
  assert.equal(f.s.last,'核对完毕。');
});

test('deltas collected while QQ owes a receipt are sent as soon as it arrives',async t=>{
  let accept;
  const first=new Promise(resolve=>{accept=resolve;});
  const f=await fixture(t,(_url,body)=>body.index===0?first:{id:'qq-stream'});
  f.delta('result','甲');
  const inFlight=f.s.stream.flight;
  f.delta('result','乙');
  f.delta('result','丙');
  assert.equal(f.posts.length,1);
  accept({id:'qq-stream'});
  await inFlight;
  assert.equal(f.posts.length,2);
  assert.equal(f.posts[1].body.content_raw,'甲乙丙');
  f.done('result','甲乙丙');
  await f.complete();
});

test('approval takes priority, /status restores the original request, and the old card cannot approve twice',async t=>{
  const f=await fixture(t,(url,body)=>{
    if(body.keyboard&&body.msg_id==='origin')throw new Error('lost original approval response');
    return {id:'qq-stream'};
  });
  f.approve();
  f.delta('process','等审批后继续。');
  await f.bridge.handle(event('supplement','补充'));
  assert.match(f.s.status,/等待审批 1.*已接收补充/);
  await f.bridge.handle(event('wrong','/status',{chat:'group',group:true}));
  assert(!f.posts.find(x=>x.body.msg_id==='wrong').body.keyboard);
  await f.bridge.handle(event('status','/status'));
  const original=f.posts.find(x=>x.body.msg_id==='origin').body;
  const recovered=f.posts.find(x=>x.body.msg_id==='status').body;
  assert.match(recovered.markdown.content,/echo approve this/);
  assert.equal(recovered.keyboard.content.rows[0].buttons[0].action.data,original.keyboard.content.rows[0].buttons[0].action.data);
  assert(!f.posts.some(x=>x.url===privateStream));
  await f.bridge.handle(event('approve',recovered.keyboard.content.rows[0].buttons[0].action.data));
  await f.bridge.handle(event('old',original.keyboard.content.rows[0].buttons[0].action.data));
  assert.deepEqual(f.replies,[[95,{decision:'accept'}]]);
  await until(()=>f.posts.some(x=>x.url===privateStream));
  await f.complete();
});

test('successive MCP, command and file approvals use the last valid decision without moving the task',async t=>{
  const f=await fixture(t);
  f.original.taskId='12345678-task';
  f.delta('process','处理中');await f.s.stream.flight;
  const sentFiles=[];
  f.bridge.media={prepare:async e=>[{type:'text',text:e.text}],sendFile:async e=>sentFiles.push(e.id)};
  const file=path.join(f.root,'result.pdf');fs.writeFileSync(file,'test');
  let source='origin';
  for(let i=1;i<=7;i++){
    const params={threadId:'thread',turnId:'turn'};
    if(i===4)f.approve({command:'x'.repeat(1800)});
    else if(i===5)f.bridge.rpc.emit('request',{id:i,method:'item/fileChange/requestApproval',params});
    else f.bridge.rpc.emit('request',{id:i,method:'mcpServer/elicitation/request',params:{
      ...params,serverName:'node_repl',mode:'form',requestedSchema:{type:'object',properties:{}},
      _meta:{codex_approval_kind:'mcp_tool_call',tool_name:'js',tool_params:{code:'nodeRepl.write(42)'}},
    }});
    await until(()=>f.posts.filter(x=>x.body.keyboard).length===i);
    const card=f.posts.filter(x=>x.body.keyboard).at(-1).body;
    assert.equal(card.msg_id,source);assert.equal(card.msg_seq,i===4?4:2);
    assert.match(card.markdown.content,/12345678/);
    const [yes,no]=card.keyboard.content.rows[0].buttons;
    const command=i===3?'/approve 3':i===5?no.action.data:yes.action.data;
    source='decision-'+i;
    await f.bridge.handle(event(source,command));
    await f.bridge.handle(event('stale-'+i,yes.action.data));
    assert.equal(f.replies.length,i);
    assert.equal(f.s.event,f.original);
  }
  f.done('result','[结果](<'+file+'>)');await f.complete();
  assert.deepEqual(sentFiles,['origin']);
  assert(f.posts.filter(x=>x.url===privateStream).every(x=>x.body.msg_id==='origin'));
  await f.bridge.handle(event('next','新任务'));
  f.approve();
  await until(()=>f.posts.some(x=>x.body.msg_id==='next'&&x.body.keyboard));
});

test('a rejected last-slot keyboard stays pending for recovery with a fresh status message',async t=>{
  const f=await fixture(t,(_url,body)=>{
    if(body.msg_id==='origin'&&body.keyboard)throw Object.assign(new Error('format rejected'),{code:40034029});
    return {id:'accepted'};
  });
  f.qq.counts.set('origin',3);
  f.approve();
  await until(()=>f.posts.length>0);
  await f.bridge.handle(event('recover','/status'));
  assert.deepEqual(f.posts.map(({body})=>[body.msg_id,body.msg_seq]),[['origin',4],['recover',1]]);
  assert(f.posts[0].body.keyboard);
  assert.deepEqual(f.posts[1].body.keyboard,f.posts[0].body.keyboard);
  assert.equal(f.replies.length,0);
});

test('a definite stream refusal leaves the ordinary final reply slot available',async t=>{
  const f=await fixture(t,url=>{
    if(url===privateStream)throw Object.assign(new Error('stream disabled'),{status:403});
    return {};
  });
  f.delta('result','完整答复');
  await until(()=>f.posts.length===1);
  f.done('result','完整答复');
  await f.complete();
  assert.equal(f.posts.length,2);
  assert.equal(f.posts[1].body.msg_seq,1);
  assert.equal(f.posts[1].body.markdown.content,'完整答复');
  assert.equal(f.qq.createReplyStream(event('g','',{group:true})),null);
});

test('a lost final stream response preserves the result and avoids a duplicate final send',async t=>{
  const f=await fixture(t,(_url,body)=>{
    if(body.input_state===10)throw new Error('lost response');
    return {id:'qq-stream'};
  });
  const observed=[];
  f.bridge.onTaskEvent=(_e,d)=>observed.push(d);
  f.delta('result','前缀');
  await until(()=>f.posts.length===1);
  f.done('result','前缀和结尾');
  await f.complete();
  assert.equal(f.s.last,'前缀和结尾');
  assert.equal(f.posts.length,2);
  assert.equal(observed.at(-1).deliveryStatus,'partial');
  assert.equal(observed.at(-1).code,'reply_uncertain');
  await f.bridge.handle(event('result','/result'));
  assert.equal(f.posts[2].body.markdown.content,'前缀和结尾');
});

test('the platform length limit closes the acknowledged prefix and sends only the remainder',async t=>{
  const f=await fixture(t,(url,body)=>url===privateStream?{id:'qq-stream',remain_msg_len:body.index===0?1:0}:{});
  f.delta('result','预览');
  await f.s.stream.flight;
  f.delta('result','与');
  await f.s.stream.flight;
  f.done('result','预览与完整结果');
  await f.complete();
  assert.deepEqual(f.posts.map(({body:b})=>[b.input_state,b.msg_seq,b.content_raw??b.content]),[
    [1,1,'预览'],[1,1,'预览与'],[10,1,'预览与'],[undefined,2,'完整结果'],
  ]);
});

test('a rejected later frame fills only the missing result, excluding prior commentary',async t=>{
  const f=await fixture(t,(_url,body)=>{
    if(body.input_state===1&&body.index===2)throw Object.assign(new Error('frame rejected'),{status:400});
    return {id:'qq-stream'};
  });
  f.done('progress','正在核对。','commentary');
  await f.s.stream.flight;
  f.delta('result','已确认');
  await f.s.stream.flight;
  f.delta('result','缺失内容');
  await f.s.stream.flight;
  f.done('result','已确认缺失内容。');
  await f.complete();
  assert.deepEqual(f.posts.slice(-2).map(({body:b})=>[b.input_state,b.content_raw??b.content]),[
    [10,'正在核对。\n\n已确认'],[undefined,'缺失内容。'],
  ]);
});

test('a lost response on a partial result frame prevents automatically replaying the complete result',async t=>{
  const f=await fixture(t,(_url,body)=>{
    if(body.index===1)throw new Error('receipt lost');
    return {id:'qq-stream'};
  });
  const observed=[];
  f.bridge.onTaskEvent=(_e,d)=>observed.push(d);
  f.delta('result','开头');
  await f.s.stream.flight;
  f.delta('result','中段');
  await f.s.stream.flight;
  f.done('result','开头中段结尾');
  await f.complete();
  assert.equal(f.posts.length,2);
  assert.equal(observed.at(-1).code,'reply_uncertain');
  assert.equal(f.s.last,'开头中段结尾');
});

test('changed authoritative text is retained for /result without repeating a different visible prefix',async t=>{
  const f=await fixture(t);
  const observed=[];
  f.bridge.onTaskEvent=(_e,d)=>observed.push(d);
  f.delta('result','初稿');
  await f.s.stream.flight;
  f.done('result','改好的完整文本');
  await f.complete();
  assert.deepEqual(f.posts.map(({body:b})=>[b.input_state,b.content_raw]),[[1,'初稿'],[10,'初稿']]);
  assert.equal(observed.at(-1).deliveryStatus,'partial');
  assert.equal(f.s.last,'改好的完整文本');
});

test('approval cards render a literal command, directory and reason in separate sections',async t=>{
  const f=await fixture(t);
  const command='Write-Output "\x60\x60\x60 <value>"';
  f.approve({command,reason:'检查 **原样**',cwd:'C:\\demo_[folder]'});
  await until(()=>f.posts.length===1);
  const body=f.posts[0].body;
  assert.match(body.markdown.content,/\*\*等待审批 1\*\*/);
  assert.match(body.markdown.content,/\*\*工作目录\*\*/);
  assert(body.markdown.content.includes('检查 \\*\\*原样\\*\\*'));
  assert(body.markdown.content.includes('\x60\x60\x60\x60\n'+command+'\n\x60\x60\x60\x60'));
  assert.equal(body.keyboard.content.rows[0].buttons.length,2);
});

test('long approval details precede the card and truncation withholds approve controls and instructions',async t=>{
  const f=await fixture(t);
  f.approve({command:'a'.repeat(1700)});
  await until(()=>f.posts.some(x=>x.body.keyboard));
  assert.equal(f.posts[0].body.msg_type,0);
  assert(!f.posts[0].body.content.includes('/approve'));
  assert(f.posts.at(-1).body.markdown.content.includes('/approve 1'));
  const lastSlot=await fixture(t);
  lastSlot.approve({command:'b'.repeat(3000)});
  await until(()=>lastSlot.posts.length===4);
  assert(lastSlot.posts.slice(0,-1).every(({body:b})=>b.msg_type===0&&!b.content.includes('/approve')));
  assert.match(lastSlot.posts.at(-1).body.markdown.content,/\/approve 1/);
  assert(lastSlot.posts.at(-1).body.keyboard);
  const overlong=await fixture(t);
  overlong.approve({command:'x'.repeat(6000)});
  await until(()=>overlong.posts.length===3);
  assert(overlong.posts.every(({body:b})=>b.msg_type===0&&!b.content.includes('/approve')&&!b.keyboard));
  assert.match(overlong.posts.at(-1).body.content,/详情未完整送达.*\/deny 1/);
});

test('a quiet turn waits for real text and an initial zero hint allows later text',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const f=await fixture(t,()=>({id:'qq-stream',remain_msg_len:0}));
  t.mock.timers.tick(16000);
  assert.equal(f.posts.length,0);
  f.delta('process','开始核对。');
  assert.equal(f.posts[0].body.content_raw,'开始核对。');
  await f.s.stream.flight;
  f.delta('result','输出');
  await f.s.stream.flight;
  f.done('result','输出完整。');
  await f.complete();
  assert(f.posts.every(x=>x.url===privateStream));
  assert.equal(f.posts.at(-1).body.content_raw,'开始核对。\n\n输出完整。');
});

test('streamed output still sends the actual image separately and hides its local reference',async t=>{
  const f=await fixture(t),file=path.join(f.root,'picture.png'),files=[];
  fs.writeFileSync(file,'fixture');
  f.bridge.media={sendFile:async(e,file)=>files.push([e.id,file])};
  f.delta('result','图片已生成。');
  await until(()=>f.posts.length===1);
  const link=`\n\n![图片](<${file}>)`;
  f.delta('result',link);
  f.done('result','图片已生成。'+link);
  await f.complete();
  assert.equal(f.posts.length,2);
  assert.equal(f.posts[1].body.content_raw,'图片已生成。');
  assert.deepEqual(files,[['origin',file]]);
});

async function messageTransport(t,{failBeforeSend=false,dropResponse=false,replies=[]}={}) {
  const writes=[],logs=[],receivedAt=[];
  const server=http.createServer(async(req,res)=>{
    let body='';for await(const chunk of req)body+=chunk;
    writes.push(JSON.parse(body));
    receivedAt.push(Date.now());
    if(dropResponse){res.destroy();return;}
    const answer=replies[writes.length-1];
    res.statusCode=answer?.status??200;
    if(answer?.retryAfter)res.setHeader('retry-after',answer.retryAfter);
    if(answer?.traceId)res.setHeader('x-tps-trace-id',answer.traceId);
    res.setHeader('content-type','application/json');
    res.end(answer?.rawBody??JSON.stringify(answer?.data??{}));
  }).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const connect=buildConnector({});
  let connects=0;
  const agent=new Agent({connect:(options,callback)=>{
    if(++connects===1&&failBeforeSend){
      queueMicrotask(()=>callback(Object.assign(new Error('test connection timeout'),{code:'UND_ERR_CONNECT_TIMEOUT'})));
    }else{
      connect(options,callback);
    }
  }});
  t.after(()=>agent.destroy());
  const qq=new QQ({qqProxy:'http://127.0.0.1:1'},line=>logs.push(line));
  qq.proxy=agent;
  qq.api=(endpoint,body,method,stage)=>qq.json(`http://127.0.0.1:${server.address().port}${endpoint}`,
    {method,headers:{'content-type':'application/json'},body:JSON.stringify(body)},stage);
  const send=(current=()=>true)=>qq.sendButtons(event('original'),'审批详情',[],{approval:{id:'1',current}});
  return {send,logs,writes,qq,receivedAt};
}

test('a confirmed pre-write connection timeout retries a card with the same reply sequence',async t=>{
  const f=await messageTransport(t,{failBeforeSend:true});
  await f.send();
  assert.equal(f.writes.length,1);
  assert.equal(f.writes[0].msg_seq,1);
  assert(f.logs.some(line=>line.includes('"beforeSend":true')&&line.includes('"retry":true')));
  assert(f.logs.some(line=>line.includes('重试成功')));
});

test('a disconnect after receiving the card body never retries the approval POST',async t=>{
  const f=await messageTransport(t,{dropResponse:true});
  await assert.rejects(f.send(),/fetch failed/);
  assert.equal(f.writes.length,1);
  assert(f.logs.some(line=>line.includes('"beforeSend":false')&&line.includes('"retry":false')));
});

test('an ordinary reply respects Retry-After and retries the same payload once',async t=>{
  const f=await messageTransport(t,{replies:[{status:429,retryAfter:'0.035'}]});
  await f.qq.send(event('original'),'正文');
  assert.equal(f.writes.length,2);
  assert.deepEqual(f.writes[0],f.writes[1]);
  assert(f.receivedAt[1]-f.receivedAt[0]>=35);
});

test('stream business rate limiting retries the same index and tolerates a string zero success code',async t=>{
  const f=await messageTransport(t,{replies:[{data:{id:'stream'}},{data:{code:0,err_code:'50002'},retryAfter:'0',traceId:'tps.rejected-1:abc'},
    {data:{id:'stream',err_code:'0'}}]});
  const stream=f.qq.createReplyStream(event('original'));
  await stream.write('开头',false);
  await stream.write('开头和结尾',true);
  assert.equal(f.writes.length,3);
  assert.deepEqual(f.writes[1],f.writes[2]);
  assert.deepEqual(f.writes.map(x=>[x.msg_seq,x.index]),[[1,0],[1,1],[1,1]]);
  assert(f.logs.some(line=>line.includes('"qqCode":50002')&&line.includes('"traceId":"tps.rejected-1:abc"')&&line.includes('"retry":true')));
});

test('final QQ HTTP failures include the business code and trace ID without response or message content',async t=>{
  const f=await messageTransport(t,{replies:[
    {status:400,data:{err_code:'40034005',message:'private upstream detail'},traceId:'tps-message-01'},
    {status:400,data:{code:40034005},traceId:'tps-approval-02'},
  ]});
  await assert.rejects(f.qq.send(event('private-inbound-id'),'private reply content'),error=>error.code===40034005);
  await assert.rejects(f.send(),error=>error.code===40034005);
  const records=f.logs.filter(line=>line.startsWith('QQ 投递异常 ')).map(line=>JSON.parse(line.slice('QQ 投递异常 '.length)));
  assert.deepEqual(records.map(r=>[r.stage,r.qqCode,r.traceId,r.sequence,r.retry]),[
    ['message',40034005,'tps-message-01',1,false],['approval',40034005,'tps-approval-02',1,false],
  ]);
  assert(records.every(r=>/^[a-f0-9]{32}$/.test(r.sourceRef)));
  assert.doesNotMatch(f.logs.join('\n'),/private upstream detail|private-inbound-id|private reply content/);
});

test('a non-JSON failure or a missing stream receipt keeps a valid trace ID and drops arbitrary header text',async t=>{
  const f=await messageTransport(t,{replies:[
    {status:502,rawBody:'<html>private error page</html>',traceId:'tps-edge-502'},
    {status:502,rawBody:'<html>private error page</html>',traceId:'invalid / header value'},
    {data:{},traceId:'tps-stream-no-id'},
  ]});
  await assert.rejects(f.qq.send(event('one'),'正文'),error=>error.status===502&&error.traceId==='tps-edge-502');
  await assert.rejects(f.qq.send(event('two'),'正文'),error=>error.status===502&&error.traceId===undefined);
  await assert.rejects(f.qq.createReplyStream(event('three')).write('正文',false),/未返回消息 ID/);
  assert(f.logs.some(line=>line.startsWith('QQ 流式回复异常 ')&&line.includes('"traceId":"tps-stream-no-id"')));
  assert.doesNotMatch(f.logs.join('\n'),/invalid \/ header value|private error page/);
});

test('a long Retry-After and a server error both stop without replay',async t=>{
  for(const status of [429,503]){
    const f=await messageTransport(t,{replies:[{status,retryAfter:status===429?'10':'0'}]});
    await assert.rejects(f.qq.send(event('original'),'正文'),error=>error.status===status);
    assert.equal(f.writes.length,1);
  }
});

test('a pending request resolved during a rate wait does not send a stale card',async t=>{
  const f=await messageTransport(t,{replies:[{status:429,retryAfter:'0.08'}]});
  let current=true;
  const sending=f.send(()=>current);
  await until(()=>f.logs.some(line=>line.includes('"retry":true')));
  current=false;
  await assert.rejects(sending,/审批已处理或过期/);
  assert.equal(f.writes.length,1);
});
