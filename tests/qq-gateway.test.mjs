import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {QQ} from '../src/qq/client.mjs';

const flush=async()=>{for(let i=0;i<12;i++)await Promise.resolve();};
const records=(f,event)=>f.logs.filter(line=>line.startsWith(`QQ 网关 ${event} `)).map(line=>JSON.parse(line.slice(line.indexOf('{'))));
function fixture(t){
  t.mock.timers.enable({apis:['setTimeout','setInterval']});
  const sockets=[],logs=[],messages=[];
  class Socket extends EventEmitter{
    constructor(){super();this.readyState=1;this.sent=[];this.terminated=false;sockets.push(this);}
    send(text){this.sent.push(JSON.parse(text));}
    frame(p){this.emit('message',Buffer.from(JSON.stringify(p)));}
    close(){this.readyState=2;}
    finish(code=1006,reason=''){this.readyState=3;this.emit('close',code,Buffer.from(reason));}
    terminate(){this.terminated=true;if(!this.deferClose)this.finish();}
  }
  const qq=new QQ({appId:'app',clientSecret:'secret'},line=>logs.push(line),{WebSocketImpl:Socket});
  qq.token=async()=>'private-token';qq.on('message',e=>messages.push(e));
  t.after(async()=>{await qq.stop();});
  return {qq,sockets,logs,messages};
}
const hello=(socket,interval=60000)=>socket.frame({op:10,s:null,d:{heartbeat_interval:interval}});
const ready=socket=>socket.frame({op:0,s:10,t:'READY',d:{session_id:'private-session'}});
const inbound=(socket,s=11)=>socket.frame({op:0,s,t:'C2C_MESSAGE_CREATE',d:{id:'private-message-id',author:{user_openid:'private-user'},content:'private-message-text'}});

test('4009 preserves the cursor and pairs resume, replay and confirmation with the correct connection',async t=>{
  const f=fixture(t),first=f.qq.connection('wss://gateway'),a=f.sockets[0];hello(a);await flush();ready(a);inbound(a);
  a.frame({op:11,s:null});a.finish(4009,'private-close-reason');assert.equal(await first,true);
  assert.equal(f.qq.session,'private-session');assert.equal(f.qq.seq,11);
  const next=f.qq.connection('wss://gateway'),b=f.sockets[1];hello(b);await flush();
  assert.deepEqual(b.sent,[{op:6,d:{token:'QQBot private-token',session_id:'private-session',seq:11}}]);
  inbound(b,12);b.frame({op:0,s:13,t:'RESUMED',d:''});b.finish();await next;
  assert.equal(f.messages.length,2);assert.equal(f.qq.state,'QQ 连接关闭 (1006)');
  const [expired,closed]=records(f,'disconnected'),[identify,resume]=records(f,'auth_sent');
  const [initial,replay]=records(f,'message_received'),[readyResult,resumed]=records(f,'auth_result');
  assert.equal(expired.connectionId,identify.connectionId);
  assert.equal(readyResult.result,'READY');
  assert.deepEqual([expired.reason,expired.closeCode,expired.seq,expired.canResume],['connection_expired',4009,11,true]);
  assert.notEqual(resume.connectionId,expired.connectionId);
  assert.deepEqual([resume.method,resume.resumeSeq],['RESUME',11]);
  assert.deepEqual(resumed,{...resume,result:'RESUMED',seq:13});
  assert.equal(closed.connectionId,resume.connectionId);
  assert.deepEqual([closed.result,closed.resumeSeq,closed.seq],['RESUMED',11,13]);
  assert.equal(initial.sourceRef,replay.sourceRef);
  assert.match(initial.sourceRef,/^[a-f0-9]{32}$/);
  assert.deepEqual([replay.connectionId,replay.seq,replay.awaitingResume],[resume.connectionId,12,true]);
  assert.equal(initial.awaitingResume,false);
  const diagnostics=f.logs.join('\n');for(const secret of ['private-token','private-session','private-message-id','private-user','private-message-text','private-close-reason','wss://gateway'])assert(!diagnostics.includes(secret));
});

for(const code of [4006,4007,4900,4901,4913])test(`invalid session close ${code} identifies again instead of looping on resume`,async t=>{
  const f=fixture(t),first=f.qq.connection('wss://gateway'),a=f.sockets[0];hello(a);await flush();ready(a);a.finish(code);await first;
  assert.equal(f.qq.session,null);assert.equal(f.qq.seq,null);
  const [closed]=records(f,'disconnected');
  assert.deepEqual([closed.reason,closed.closeCode,closed.seq,closed.canResume],['invalid_session',code,10,false]);
  const next=f.qq.connection('wss://gateway'),b=f.sockets[1];hello(b);await flush();assert.equal(b.sent[0].op,2);b.finish();await next;
});

test('server reconnect terminates promptly while preserving the resume cursor',async t=>{
  const f=fixture(t),p=f.qq.connection('wss://gateway'),s=f.sockets[0];hello(s);await flush();ready(s);s.frame({op:7,s:null});
  assert.equal(s.terminated,true);assert.equal(await p,true);assert.equal(f.qq.session,'private-session');assert.equal(f.qq.seq,10);
  const [closed]=records(f,'disconnected');
  assert.deepEqual([closed.reason,closed.closeCode,closed.canResume],['server_reconnect',1006,true]);
});

test('Invalid Session reports failed resume with the original cursor before clearing it',async t=>{
  const f=fixture(t);f.qq.session='private-session';f.qq.seq=42;
  const p=f.qq.connection('wss://gateway'),s=f.sockets[0];hello(s);await flush();s.frame({op:9,d:false});assert.equal(await p,false);
  const [closed]=records(f,'disconnected');
  assert.deepEqual([closed.method,closed.result,closed.reason,closed.closeCode,closed.resumeSeq,closed.seq,closed.canResume],['RESUME','invalid_session','invalid_session',1006,42,42,false]);
  assert.equal(f.qq.session,null);assert.equal(f.qq.seq,null);
});

test('RESUME without confirmation and RESUME followed by READY have distinct outcomes',async t=>{
  const f=fixture(t);f.qq.session='private-session';f.qq.seq=0;
  const pending=f.qq.connection('wss://gateway'),a=f.sockets[0];hello(a);await flush();
  a.finish();assert.equal(await pending,false);
  const fresh=f.qq.connection('wss://gateway'),b=f.sockets[1];hello(b);await flush();ready(b);b.finish();assert.equal(await fresh,true);
  const [dropped,closed]=records(f,'disconnected'),[fallback]=records(f,'auth_result');
  assert.deepEqual([dropped.result,dropped.resumeSeq,dropped.seq,dropped.canResume],['unconfirmed',0,0,true]);
  assert.deepEqual([fallback.connectionId,fallback.method,fallback.result,fallback.resumeSeq,fallback.seq],[closed.connectionId,'RESUME','READY',0,10]);
});

test('successful connections reset backoff; failures still back off and stop wakes the delay',async t=>{
  const f=fixture(t),outcomes=[false,false,false,true,false,true,true];let calls=0;
  f.qq.api=async()=>({url:'wss://gateway'});f.qq.connection=async()=>{calls++;return outcomes.shift();};
  f.qq.start();await flush();assert.equal(calls,1);
  for(const delay of [2000,4000,8000,2000,2000,2000]){
    const before=calls;t.mock.timers.tick(delay-1);await flush();assert.equal(calls,before);
    t.mock.timers.tick(1);await flush();assert.equal(calls,before+1);
  }
  const backoffs=records(f,'reconnect_scheduled');
  assert.deepEqual(backoffs.map(({reconnectCount})=>reconnectCount),[0,1,2,3,4,5,6]);
  assert.deepEqual(backoffs.map(({delayMs,consecutiveFailures})=>[delayMs,consecutiveFailures]),[[2000,1],[4000,2],[8000,3],[2000,0],[2000,1],[2000,0],[2000,0]]);
  await f.qq.stop();t.mock.timers.tick(60000);await flush();assert.equal(calls,7);
});

test('socket error waits for close before reconnecting and old timers are cleaned',async t=>{
  const f=fixture(t);f.qq.api=async()=>({url:'wss://gateway'});f.qq.start();await flush();
  const old=f.sockets[0];hello(old);await flush();ready(old);old.deferClose=true;old.emit('error',new Error('private-network-details'));
  await flush();t.mock.timers.tick(2000);await flush();assert.equal(f.sockets.length,1);
  old.finish();await flush();t.mock.timers.tick(2000);await flush();assert.equal(f.sockets.length,2);
  const current=f.sockets[1];hello(current,1250);await flush();ready(current);
  t.mock.timers.tick(1000);assert.equal(current.sent.at(-1).op,1);assert.equal(current.sent.at(-1).d,10);
  current.frame({op:11});t.mock.timers.tick(1000);assert.equal(current.terminated,false);
  const [closed]=records(f,'disconnected'),[retry]=records(f,'reconnect_scheduled'),[,resume]=records(f,'auth_sent');
  assert.deepEqual([closed.reason,closed.closeCode,closed.reconnectCount],['socket_error',1006,0]);
  assert.deepEqual([retry.connectionId,retry.nextAuth,retry.delayMs],[closed.connectionId,'RESUME',2000]);
  assert.equal(resume.reconnectCount,1);
  await f.qq.stop();
  assert.equal(records(f,'disconnected').at(-1).reason,'local_stop');
  assert.equal(records(f,'reconnect_scheduled').length,1);
  assert(!f.logs.join('\n').includes('private-network-details'));
});

test('heartbeat ACK timeout reconnects with session retained',async t=>{
  const f=fixture(t),p=f.qq.connection('wss://gateway'),s=f.sockets[0];hello(s,1250);await flush();ready(s);
  t.mock.timers.tick(1000);assert.equal(s.sent.at(-1).op,1);s.frame({op:11,s:null});
  t.mock.timers.tick(1000);assert.equal(s.terminated,false);t.mock.timers.tick(1000);await p;
  assert.equal(s.terminated,true);assert.equal(f.qq.seq,10);assert.equal(f.qq.session,'private-session');assert.equal(records(f,'disconnected')[0].reason,'heartbeat_ack_timeout');
});

test('HELLO without authentication response cannot hang the connection forever',async t=>{
  const f=fixture(t),p=f.qq.connection('wss://gateway'),s=f.sockets[0];hello(s);await flush();
  t.mock.timers.tick(25000);assert.equal(await p,false);assert.equal(s.terminated,true);
  assert.equal(records(f,'disconnected')[0].reason,'handshake_or_auth_timeout');
});

test('gateway lookup failures preserve a safe reason and HTTP status without leaking the error',async t=>{
  const f=fixture(t);
  f.qq.api=async()=>{throw Object.assign(new Error('private-gateway-url-and-token'),{status:502});};
  f.qq.start();await flush();
  const [failure]=records(f,'connect_failed'),[retry]=records(f,'reconnect_scheduled');
  assert.deepEqual([failure.reason,failure.httpStatus],['gateway_lookup_failed',502]);
  assert.deepEqual([retry.connectionId,retry.nextAuth,retry.reconnectCount],[failure.connectionId,'IDENTIFY',0]);
  assert(![...f.logs,f.qq.state].join('\n').includes('private-gateway-url-and-token'));
});

test('malformed frames and missing message fields do not inherit an earlier dispatch sequence',async t=>{
  const f=fixture(t),p=f.qq.connection('wss://gateway'),s=f.sockets[0];
  s.emit('message',Buffer.from('private malformed JSON'));s.frame(null);s.frame({op:0,s:9,t:'C2C_MESSAGE_CREATE',d:null});
  s.frame({op:0,s:null,t:'C2C_MESSAGE_CREATE',d:null});inbound(s,null);
  assert.equal(f.messages.length,1);
  assert.equal(records(f,'invalid_frame').length,1);
  assert.deepEqual(records(f,'message_incomplete').map(({seq})=>seq),[9,null]);
  assert.equal(records(f,'message_received')[0].seq,null);assert.equal(f.qq.seq,9);
  assert(!f.logs.join('\n').includes('private malformed JSON'));
  s.finish();await p;
});
