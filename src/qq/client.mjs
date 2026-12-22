import WebSocket from 'ws';
import { fetch, ProxyAgent } from 'undici';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { EventEmitter } from 'node:events';
import { parseMessage } from './events.mjs';
import { qqSourceRef } from './source-ref.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { channel } from 'node:diagnostics_channel';
import { setTimeout as delay } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';
import { safeMediaURL } from './media-url.mjs';
import { markdownText } from './controls.mjs';
import { splitMarkdown } from './markdown.mjs';

const markdownRejected=err=>!err.qqHttp?.beforeSend&&err.definite!==false&&!(Number(err.status)>=500)&&([22006,304061,40034011,40034029,40034127].includes(Number(err.code))||err.status===403);
const definiteRejection=err=>err.definite===true||(err.definite!==false&&Number(err.status)>=400&&Number(err.status)<500&&Number(err.status)!==408)||markdownRejected(err);
const quotaError=()=>Object.assign(new Error('QQ 当前消息回复次数已用完'),{definite:true});
const dispatchSeq=value=>Number.isSafeInteger(value)&&value>=0?value:null;
const sessionInvalid=code=>code===4006||code===4007||code>=4900&&code<=4913;
const STREAM_MIN_INTERVAL_MS=20; // QQ stream_messages allows 50 requests per second.
const MAX_RETRY_WAIT_MS=5000;
const httpTrace=new AsyncLocalStorage();
const tracedRequests=new WeakMap();
const preSendErrors=new Set(['UND_ERR_CONNECT_TIMEOUT','EAI_AGAIN','ECONNREFUSED','ETIMEDOUT','ENETUNREACH','EHOSTUNREACH']);
const isTransportCode=code=>typeof code==='string'&&/^(?:[A-Z][A-Z0-9_]{1,60}|TimeoutError|AbortError)$/.test(code);
const safeTraceId=value=>typeof value==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(value)?value:undefined;
channel('undici:request:create').subscribe(({request})=>{
  const trace=httpTrace.getStore();
  if(trace&&String(request.origin)===trace.origin&&request.path===trace.path){
    trace.observed=true;
    tracedRequests.set(request,trace);
  }
});
channel('undici:client:sendHeaders').subscribe(({request})=>{
  const trace=tracedRequests.get(request);
  if(trace)trace.wrote=true;
});
function httpDetails(stage,error,trace,elapsedMs){
  const code=error.cause?.code||(!error.status&&error.code)||error.name;
  const transportCode=isTransportCode(code)?code:undefined;
  const transient=preSendErrors.has(transportCode)||['UND_ERR_SOCKET','TimeoutError','AbortError','ECONNRESET'].includes(transportCode)
    ||error.status===408||error.status===429||error.status>=500;
  return {stage,elapsedMs,transportCode,httpStatus:error.status,qqCode:Number.isSafeInteger(Number(error.code))&&error.code!=null?Number(error.code):undefined,traceId:error.traceId,
    beforeSend:stage==='token'||Boolean(trace.observed&&!trace.wrote&&preSendErrors.has(transportCode)),transient};
}
function retryAfterMs(value){
  if(!value)return undefined;
  if(/^\d+(?:\.\d+)?$/.test(value))return Math.ceil(Number(value)*1000);
  const until=Date.parse(value);
  return Number.isFinite(until)?Math.max(0,until-Date.now()):undefined;
}
function streamRejection(error,stage,code){
  return error.definite!==false&&stage==='stream'&&error.status>=200&&error.status<300&&Number(error.code)===code;
}
function closeReason(code){
  if(sessionInvalid(code))return 'invalid_session';
  switch(code){
    case 4009:return 'connection_expired';
    case 4004:return 'authentication_rejected';
    case 4013:case 4014:return 'subscription_rejected';
    case 1000:return 'normal_close';
    case 1001:return 'going_away';
    case 1006:return 'abnormal_close';
    default:return 'websocket_close';
  }
}
function deliveryError(err,report){try{Object.assign(err,report);}catch{}return err;}
async function fileHashes(file,size){
  const md5=crypto.createHash('md5'),sha1=crypto.createHash('sha1'),first=crypto.createHash('md5');let offset=0;
  for await(const chunk of file.createReadStream({autoClose:false})){
    md5.update(chunk);sha1.update(chunk);
    if(offset<10002432)first.update(chunk.subarray(0,10002432-offset));
    offset+=chunk.length;
  }
  if(offset!==size)throw new Error('发送文件在读取时发生变化，请重新请求');
  return {md5:md5.digest('hex'),sha1:sha1.digest('hex'),md5_10m:first.digest('hex')};
}
async function readFilePart(file,start,length){
  const bytes=Buffer.allocUnsafe(length);let offset=0;
  while(offset<length){
    const {bytesRead}=await file.read(bytes,offset,length-offset,start+offset);
    if(!bytesRead)throw new Error('发送文件在读取时发生变化，请重新请求');
    offset+=bytesRead;
  }
  return bytes;
}
function splitPlain(value,limit=1300,preferLineBreaks=true){
  const parts=[];let text=String(value);
  while(text){
    let end=Math.min(limit,text.length);
    if(end<text.length&&/[\uD800-\uDBFF]/.test(text[end-1]))end--;
    if(end<text.length&&preferLineBreaks){const prefix=text.slice(0,end),paragraph=prefix.lastIndexOf('\n\n'),line=prefix.lastIndexOf('\n');if(paragraph>=0)end=paragraph+2;else if(line>=0)end=line+1;}
    const source=text.slice(0,end);parts.push({text:source,markdown:source});text=text.slice(end);
  }
  return parts;
}

export class QQ extends EventEmitter {
  constructor(config, log, {WebSocketImpl=WebSocket}={}) { super(); this.config=config; this.log=log; this.WebSocketImpl=WebSocketImpl; this.state='未配置'; this.seq=null; this.session=null; this.counts=new Map(); this.running=false; }
  async json(url, options={}, stage=null) {
    const dispatcher=this.config.qqProxy ? (this.proxy ||= new ProxyAgent(this.config.qqProxy)) : undefined;
    const requestOptions={...options,dispatcher,signal:AbortSignal.timeout(20000)};
    const start=Date.now(), target=stage&&new URL(url);
    const trace=target&&{origin:target.origin,path:target.pathname+target.search};
    try{
      const response=await (trace?httpTrace.run(trace,()=>fetch(url,{...requestOptions,redirect:'error'})):fetch(url,requestOptions));
      const failure={status:response.status,retryAfterMs:retryAfterMs(response.headers.get('retry-after')),
        traceId:safeTraceId(response.headers.get('x-tps-trace-id'))};
      let data; try {data=await response.json();} catch (error) {throw Object.assign(new Error(`QQ HTTP ${response.status} 非 JSON 响应`,{cause:error.cause||error}),failure);}
      const codes=[data?.code,data?.err_code].filter(code=>code!=null&&code!==0&&code!=='0');
      if(!response.ok || codes.length){
        const value=codes.find(code=>(typeof code==='number'||typeof code==='string')&&/^-?\d+$/.test(String(code))&&Number.isSafeInteger(Number(code)));
        const code=value===undefined?undefined:Number(value);
        throw Object.assign(new Error(`QQ HTTP ${response.status} 业务错误 ${code ?? 'unknown'}`),failure,{code});
      }
      const streamId=(data?.data||data)?.id;
      if(stage==='stream'&&(typeof streamId!=='string'||!streamId)){
        throw Object.assign(new Error('QQ 流式回复未返回消息 ID'),failure);
      }
      return data;
    }catch(error){
      if(trace)error.qqHttp=httpDetails(stage,error,trace,Date.now()-start);
      throw error;
    }
  }
  async token() {
    if(this.access && Date.now()<this.expires) return this.access;
    if(this.tokenFlight) return this.tokenFlight;
    this.tokenFlight=(async()=>{
      const data=await this.json('https://api.bot.qq.com/app/getAppAccessToken',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({appId:this.config.appId,clientSecret:this.config.clientSecret})},'token');
      if(!data.access_token) throw new Error('QQ 未返回 access_token');
      this.access=data.access_token; this.expires=Date.now()+Math.max(30,Number(data.expires_in)-60)*1000; return this.access;
    })();
    try{return await this.tokenFlight;}finally{this.tokenFlight=null;}
  }
  async api(endpoint, body, method=body?'POST':'GET', stage=null) {
    const start=Date.now();
    let token;
    try{token=await this.token();}
    catch(error){
      if(stage&&!error.qqHttp)error.qqHttp=httpDetails('token',error,{},Date.now()-start);
      throw error;
    }
    if(stage==='stream')await this.waitForStreamSlot();
    return this.json((this.config.sandbox ? 'https://sandbox.api.sgroup.qq.com' : 'https://api.bot.qq.com')+endpoint,{method,headers:{Authorization:`QQBot ${token}`,'X-Union-Appid':this.config.appId,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})},stage);
  }
  waitForStreamSlot(){
    const slot=(this.streamSlot||Promise.resolve()).then(async()=>{
      const wait=(this.lastStreamPost??-Infinity)+STREAM_MIN_INTERVAL_MS-performance.now();
      if(wait>0)await delay(Math.ceil(wait));
      this.lastStreamPost=performance.now();
    });
    this.streamSlot=slot;
    return slot;
  }
  async postMessage(endpoint,body,{approval,stage=approval?'approval':'message',sourceRef}={}){
    for(let attempt=1;attempt<=2;attempt++){
      if(approval&&!approval.current())throw Object.assign(new Error('审批已处理或过期'),{definite:true});
      const start=Date.now();
      try{
        const result=await this.api(endpoint,body,'POST',stage);
        if(attempt===2)this.log(`QQ 投递重试成功 ${JSON.stringify({stage,sourceRef,request:approval?.id,sequence:body.msg_seq,elapsedMs:Date.now()-start})}`);
        return result;
      }catch(error){
        const details=error.qqHttp||httpDetails(stage,error,{},Date.now()-start);
        const limited=error.definite!==false&&(error.status===429||streamRejection(error,details.stage,50002));
        if(details.beforeSend||limited||streamRejection(error,details.stage,40007))error.definite=true;
        const waitMs=limited?(error.retryAfterMs??1000):details.beforeSend&&details.transient?300:undefined;
        const retry=attempt===1&&waitMs!==undefined&&waitMs<=MAX_RETRY_WAIT_MS&&(!approval||approval.current());
        if(stage!=='stream'||retry)this.log(`QQ 投递异常 ${JSON.stringify({sourceRef,request:approval?.id,sequence:body.msg_seq,...details,attempt,retry,...(retry?{waitMs}:{})})}`);
        if(!retry){
          throw error;
        }
        await delay(waitMs);
      }
    }
  }
  createReplyStream(e){
    if(e.group||!e.id||this.config.qqStreamingEnabled===false)return null;
    const endpoint=`/v2/users/${encodeURIComponent(e.chat)}/stream_messages`;
    const format=this.config.replyFormat==='plain'?'text':'markdown';
    const sourceRef=qqSourceRef(e);
    let sequence, streamId, startedAt, index=0;
    return {write:async(text,done)=>{
      if(index===0){
        sequence=(this.counts.get(e.id)||0)+1;
        if(sequence>=4)throw quotaError();
        this.counts.set(e.id,sequence);
        startedAt=performance.now();
      }
      let data;
      try{
        const result=await this.postMessage(endpoint,{input_mode:'replace',input_state:done?10:1,index,content_type:format,content_raw:text,
          msg_id:e.id,msg_seq:sequence,...(streamId?{stream_msg_id:streamId}:{})},{stage:'stream',sourceRef});
        data=result.data||result;
        if(typeof data.id!=='string'||!data.id)throw new Error('QQ 流式回复未返回消息 ID');
      }catch(error){
        const definite=Boolean(error.qqHttp?.beforeSend||definiteRejection(error));
        if(index===0&&definite&&this.counts.get(e.id)===sequence){
          if(sequence===1)this.counts.delete(e.id);
          else this.counts.set(e.id,sequence-1);
        }
        error.definite=definite;
        this.log(`QQ 流式回复异常 ${JSON.stringify({sourceRef,index,done,definite,...error.qqHttp})}`);
        throw error;
      }
      streamId=data.id;
      index++;
      const metrics={sourceRef,fragments:index,elapsedMs:Math.round(performance.now()-startedAt),chars:text.length,
        remaining:Number.isInteger(data.remain_msg_len)?data.remain_msg_len:undefined};
      if(index===1)this.log(`QQ 流式回复开始 ${JSON.stringify(metrics)}`);
      let auditFailed=false;
      if(done){
        this.log(`QQ 流式回复完成 ${JSON.stringify(metrics)}`);
        try{this.emit('sent',{event:e,text,sequence,format:format==='text'?'plain':'markdown',renderedText:text});}
        catch{auditFailed=true;}
      }
      return {remaining:data.remain_msg_len,auditFailed};
    }};
  }
  start() {
    if(this.running || !this.config.appId || !this.config.clientSecret) return;
    this.running=true; this.loopPromise=this.loop();
  }
  async stop() { this.running=false; this.disconnectGateway?.('local_stop'); this.wake?.(); await this.loopPromise; this.state='已停止'; }
  canResume() {return Boolean(this.session)&&dispatchSeq(this.seq)!==null;}
  gatewayLog(event,attempt,details) {
    this.log(`QQ 网关 ${event} ${JSON.stringify({...attempt,...details})}`);
  }
  async loop() {
    let failures=0,reconnectCount=0;
    while(this.running) {
      const attempt={connectionId:crypto.randomUUID(),reconnectCount};
      let failureReason='gateway_lookup_failed';
      try {
        this.state='正在连接'; const {url}=await this.api('/gateway');
        if(!this.running)break;
        failureReason='invalid_gateway_url';
        if(typeof url!=='string'||!url.startsWith('wss://'))throw new Error('QQ 网关地址无效');
        failureReason='websocket_setup_failed';
        const established=await this.connection(url,attempt);
        failures=established?0:failures+1;
      } catch(e) {
        this.state='QQ 网关连接失败';
        const httpStatus=Number.isInteger(e?.status)&&e.status>=100&&e.status<=599?e.status:null;
        this.gatewayLog('connect_failed',attempt,{reason:failureReason,httpStatus,seq:this.seq});
        failures++;
      }
      if(!this.running) break;
      const delay=Math.min(60000,2000*2**Math.min(Math.max(0,failures-1),5));
      this.gatewayLog('reconnect_scheduled',attempt,{delayMs:delay,consecutiveFailures:failures,nextAuth:this.canResume()?'RESUME':'IDENTIFY',seq:this.seq});
      await new Promise(resolve=>{const t=setTimeout(resolve,delay);this.wake=()=>{clearTimeout(t);resolve();};}); this.wake=null;
      reconnectCount++;
    }
  }
  connection(url,attempt={connectionId:crypto.randomUUID(),reconnectCount:0}) {
    return new Promise(resolve=>{
      const ws=this.ws=new this.WebSocketImpl(url,{handshakeTimeout:20000,...(this.config.qqProxy?{agent:new HttpsProxyAgent(this.config.qqProxy)}:{})});
      let awaitingAck=false,established=false,closed=false,heartbeat;
      let disconnectReason=null,authMethod=null,authResult=null,resumeSeq=null;
      const report=(event,details)=>this.gatewayLog(event,attempt,details);
      const disconnect=this.disconnectGateway=reason=>{
        if(closed||disconnectReason)return;
        disconnectReason=reason;
        ws.terminate();
      };
      const send=frame=>{
        if(closed||disconnectReason||this.ws!==ws||ws.readyState!==WebSocket.OPEN)return false;
        try{ws.send(JSON.stringify(frame));return true;}
        catch{disconnect('socket_error');return false;}
      };
      // HELLO alone does not prove authentication/resumption completed.
      const helloDeadline=setTimeout(()=>disconnect('handshake_or_auth_timeout'),25000);
      ws.on('message', raw=>{
        if(closed||disconnectReason||this.ws!==ws)return;
        let p;try{p=JSON.parse(raw.toString());}catch{report('invalid_frame',{});return;}
        if(!p||typeof p!=='object')return;
        // Control frames can contain s:null; only Dispatch carries a resume cursor.
        const seq=dispatchSeq(p.s);
        if(p.op===0&&seq!==null)this.seq=seq;
        if(p.op===10) {
          clearInterval(heartbeat);
          const interval=Number(p.d?.heartbeat_interval);
          if(!Number.isFinite(interval)||interval<=0){disconnect('invalid_heartbeat_interval');return;}
          void this.token().then(token=>{
            const resume=this.canResume(),cursor=resume?this.seq:null;
            const sent=send(resume?{op:6,d:{token:`QQBot ${token}`,session_id:this.session,seq:cursor}}:{op:2,d:{token:`QQBot ${token}`,intents:1<<25,shard:[0,1],properties:{$os:'windows',$browser:'codex-qq',$device:'codex-qq'}}});
            if(!sent)return;
            authMethod=resume?'RESUME':'IDENTIFY';
            resumeSeq=cursor;
            report('auth_sent',{method:authMethod,resumeSeq});
          },()=>disconnect('token_fetch_failed'));
          heartbeat=setInterval(()=>{
            if(awaitingAck){disconnect('heartbeat_ack_timeout');return;}
            awaitingAck=send({op:1,d:this.seq});
          },Math.max(1000,interval*0.8));
        } else if(p.op===11) awaitingAck=false;
        else if(p.op===1) send({op:1,d:this.seq});
        else if(p.op===7) disconnect('server_reconnect');
        else if(p.op===9) disconnect('invalid_session');
        else if(p.op===0) {
          if(p.t==='READY'||p.t==='RESUMED') {
            if(p.t==='READY')this.session=p.d.session_id;
            established=true;
            clearTimeout(helloDeadline);
            this.state=`QQ 在线（${p.t}）`;
            authResult=p.t;
            report('auth_result',{method:authMethod,result:authResult,resumeSeq,seq});
            if(p.t==='READY')this.emit('ready');
          }
          const e=parseMessage(p.t,p.d);
          if(e){
            report('message_received',{seq,sourceRef:qqSourceRef(e),awaitingResume:authMethod==='RESUME'&&!established});
            this.emit('message',e);
          } else if(['C2C_MESSAGE_CREATE','GROUP_AT_MESSAGE_CREATE'].includes(p.t))report('message_incomplete',{seq,type:p.t});
        }
      });
      // Wait for close after error so an old socket cannot clear the next heartbeat.
      ws.on('error',()=>disconnect('socket_error'));
      ws.once('close',(code)=>{
        closed=true;clearTimeout(helloDeadline);clearInterval(heartbeat);
        if(this.ws===ws){this.ws=null;this.disconnectGateway=null;}
        const seq=this.seq,reason=disconnectReason||closeReason(code);
        const invalid=reason==='invalid_session'||sessionInvalid(code);
        // Tencent's gateway permits RESUME after 4009 (connection expiry).
        if(invalid){this.session=null;this.seq=null;}
        if(code===4004){this.access=null;this.expires=0;}
        this.state=[4004,4013,4014].includes(code)?`QQ 拒绝接入 (${code})，请检查凭据与订阅权限`:`QQ 连接关闭 (${code})`;
        const result=authResult??(authMethod?(invalid?'invalid_session':'unconfirmed'):'not_sent');
        // WebSocket error messages and peer-supplied close text can contain private data.
        report('disconnected',{reason,closeCode:code,seq,canResume:this.canResume(),method:authMethod,result,resumeSeq});
        resolve(established);
      });
    });
  }
  async send(e,text,options={}) {
    let plain=options.format==='plain'||this.config.replyFormat==='plain';
    const parts=plain?splitPlain(text,1300,options.preferLineBreaks):splitMarkdown(String(text),1300),max=(e.group?5:4)-(options.reserve||0);
    const endpoint=`/v2/${e.group?'groups':'users'}/${encodeURIComponent(e.chat)}/messages`;
    const sourceRef=qqSourceRef(e);
    if(!parts.length||max<1||(this.counts.get(e.id)||0)>=max)throw deliveryError(quotaError(),{acceptedParts:0,totalParts:parts.length,uncertain:false});
    let acceptedParts=0,wasTruncated=false;
    try{for(let i=0;i<parts.length;i++){
      let accepted=false;
      const post=async asPlain=>{
        const sequence=(this.counts.get(e.id)||0)+1;if(sequence>max)throw quotaError();
        this.counts.set(e.id,sequence);
        const truncated=sequence===max&&i<parts.length-1,notice=truncated?(options.truncationNotice??'\n（结果较长，完整内容保存在本机配置页。）'):'';
        const source=parts[i].text+notice,rendered=(asPlain?parts[i].text:parts[i].markdown)+notice;
        // A timeout may mean the message arrived. Only a definite rejection permits fallback.
        await this.postMessage(endpoint,{...(asPlain?{msg_type:0,content:rendered}:{msg_type:2,markdown:{content:rendered}}),msg_id:e.id,msg_seq:sequence},{approval:options.approval,sourceRef});
        accepted=true;acceptedParts++;wasTruncated ||= truncated;
        try{this.emit('sent',{event:e,text:source,sequence,format:asPlain?'plain':'markdown',renderedText:rendered});}
        catch(err){throw deliveryError(err,{accepted:true,auditFailed:true,uncertain:false});}
        return truncated;
      };
      let truncated;
      try{truncated=await post(plain);}
      catch(err){
        if(accepted||plain||!markdownRejected(err))throw err;
        this.log(`原生 Markdown 被 QQ 拒绝，改用纯文本：${err.message}`);plain=true;
        const remaining=parts.slice(i).map(part=>part.text).join('');parts.splice(i,parts.length-i,...splitPlain(remaining));
        truncated=await post(true);
      }
      if(truncated)break;
    }}catch(err){throw deliveryError(err,{acceptedParts,totalParts:parts.length,truncated:wasTruncated,uncertain:err.uncertain??(!err.accepted&&!definiteRejection(err))});}
    if(this.counts.size>2000)this.counts.delete(this.counts.keys().next().value);
    return {acceptedParts,totalParts:parts.length,truncated:wasTruncated};
  }
  async sendPlain(e,text,options={}) {return this.send(e,text,{...options,format:'plain'});}
  async sendAnnouncement(user,text) {
    if(typeof user?.id!=='string'||!user.id||typeof text!=='string'||!text.trim()||text.length>1400)throw Object.assign(new Error('主动通知需要接收账号及 1–1400 字的正文'),{definite:true});
    const endpoint=`/v2/users/${encodeURIComponent(user.id)}/messages`;
    const parts=splitMarkdown(text,1500);
    if(parts.length!==1)throw Object.assign(new Error('通知排版后超过单条消息上限'),{definite:true});
    let accepted=false;
    const post=async plain=>{
      const result=await this.api(endpoint,plain?{msg_type:0,content:text}:{msg_type:2,markdown:{content:parts[0].markdown}});
      accepted=true;
      this.emit('announcementSent',{userId:user.id,text,format:plain?'plain':'markdown',renderedText:plain?text:parts[0].markdown});return result;
    };
    if(this.config.replyFormat==='plain')return post(true);
    try{return await post(false);}
    catch(err){if(accepted||!markdownRejected(err))throw err;this.log(`通知 Markdown 被 QQ 拒绝，改用纯文本：${err.message}`);return post(true);}
  }
  async sendButtons(e,text,rows,{approval,card}={}){
    const max=e.group?5:4,n=(this.counts.get(e.id)||0)+1;if(n>max)throw quotaError();
    const endpoint=`/v2/${e.group?'groups':'users'}/${encodeURIComponent(e.chat)}/messages`;
    const keyboard={content:{rows:rows.slice(0,5).map(buttons=>({buttons:buttons.slice(0,5)}))}};
    // Long details are delivered in full as text; the final card carries controls.
    let summary=text,rendered=card?.markdown??markdownText(text),priorParts=0;
    const split=text.length>1200||Boolean(card&&rendered.length>1200);
    if(split){
      const details=card?await this.sendPlain(e,card.details,{reserve:1,approval,preferLineBreaks:false,truncationNotice:card.truncationNotice}):
        await this.send(e,text,{reserve:1,approval});
      if(approval&&details.truncated)return details;
      priorParts=details.acceptedParts;
      summary=card?.followup??'请先阅读以上完整请求，再选择下方按钮。';
      rendered=markdownText(summary);
    }
    const textFallback=async(content)=>{
      try{
        const report=await this.sendPlain(e,content,{approval});
        return {...report,acceptedParts:priorParts+report.acceptedParts,totalParts:priorParts+report.totalParts};
      }catch(error){
        throw deliveryError(error,{acceptedParts:priorParts+(error.acceptedParts||0),totalParts:priorParts+(error.totalParts||1)});
      }
    };
    const sequence=(this.counts.get(e.id)||0)+1;
    if(sequence>max)throw deliveryError(quotaError(),{acceptedParts:priorParts});
    // Complete details permit a keyboard even on the last available reply.
    this.counts.set(e.id,sequence);
    let accepted=false;
    try{
      await this.postMessage(endpoint,{msg_type:2,markdown:{content:rendered},keyboard,msg_id:e.id,msg_seq:sequence},{approval,sourceRef:qqSourceRef(e)});
      accepted=true;
      this.emit('sent',{event:e,text:summary,sequence,keyboard,format:'markdown',renderedText:rendered});
      return {acceptedParts:priorParts+1,totalParts:priorParts+1,truncated:false};
    }catch(err){
      // Only a definite format/permission rejection permits a text fallback.
      if(accepted)throw deliveryError(err,{accepted:true,acceptedParts:priorParts+1,totalParts:priorParts+1,auditFailed:true,uncertain:false});
      if(sequence===max||!markdownRejected(err))throw deliveryError(err,{acceptedParts:priorParts,totalParts:priorParts+1});
      this.log(`原生按钮被 QQ 拒绝，改用文字：${err.message}`);
      return textFallback(split&&!card?'请阅读以上完整请求，并使用其中的文字指令提交选择。':summary);
    }
  }
  logFileFailure(e,stage,error,{elapsedMs,reason,part,partCount,attempts,sequence}={}){
    const {stage:requestStage,httpStatus,qqCode,transportCode,traceId}=error.qqHttp||httpDetails(stage,error,{},elapsedMs);
    const causes=error.cause instanceof AggregateError?error.cause.errors:[];
    const transportCodes=[...new Set(causes.map(cause=>cause?.code).filter(isTransportCode))];
    this.log(`QQ 附件投递异常 ${JSON.stringify({
      sourceRef:qqSourceRef(e),stage,elapsedMs,reason,part,partCount,attempts,sequence,
      requestStage:requestStage!==stage?requestStage:undefined,
      httpStatus,qqCode:error.qqHttp||httpStatus?qqCode:undefined,transportCode,
      transportCodes:transportCodes.length?transportCodes:undefined,traceId:safeTraceId(traceId)
    })}`);
  }
  async sendFile(e,file){
    let messageAttempted=false,accepted=false,handle;
    let stage,stageStart,reason,partNumber,partCount,attempts,sequence;
    const enter=next=>{stage=next;stageStart=Date.now();reason=undefined;};
    const fail=(code,message)=>{reason=code;throw new Error(message);};
    const checkQuota=()=>{
      if((this.counts.get(e.id)||0)>=(e.group?5:4))fail('reply_quota','回复次数已用完，请用 /file 指令重新请求');
    };
    try{
      enter('file_open');
      checkQuota();
      handle=await fs.promises.open(file,'r');
      const {size}=await handle.stat();
      if(!size)fail('empty_file','不能发送空文件');
      enter('file_hash');
      const hashes=await fileHashes(handle,size),ext=path.extname(file).toLowerCase();
      const type=['.png','.jpg','.jpeg','.webp','.gif','.bmp'].includes(ext)?1:ext==='.mp4'?2:['.mp3','.wav','.silk','.ogg'].includes(ext)?3:4;
      const prefix=`/v2/${e.group?'groups':'users'}/${encodeURIComponent(e.chat)}`;
      enter('upload_prepare');
      const raw=await this.api(prefix+'/upload_prepare',{file_type:type,file_size:String(size),file_name:path.basename(file),...hashes},'POST',stage);
      const prep=raw.data||raw;
      if(!prep.upload_id||!Array.isArray(prep.parts))fail('missing_upload_parts','QQ 预上传未返回分片列表');
      let offset=0;
      partCount=prep.parts.length;
      for(const [index,part] of prep.parts.entries()){
        partNumber=index+1;
        attempts=undefined;
        enter('part_read');
        const block=Number(part.block_size||prep.block_size);
        if(!Number.isSafeInteger(block)||block<1||offset>=size)fail('invalid_part_size','QQ 分片大小无效');
        enter('upload_url');
        const url=safeMediaURL(part.presigned_url);
        enter('part_read');
        const bytes=await readFilePart(handle,offset,Math.min(block,size-offset));
        offset+=bytes.length;
        enter('upload_part');
        const response=await fetch(url,{method:'PUT',body:bytes,redirect:'error',signal:AbortSignal.timeout(120000)});
        if(!response.ok){
          void response.body?.cancel().catch(()=>{});
          throw Object.assign(new Error(`QQ 分片上传 HTTP ${response.status}`),{
            status:response.status,traceId:safeTraceId(response.headers.get('x-tps-trace-id'))
          });
        }
        await response.body?.cancel();
        enter('upload_part_finish');
        attempts=0;
        const deadline=Date.now()+Math.min(120000,Number(prep.upload_config?.retry_timeout||120)*1000);
        const body={upload_id:prep.upload_id,part_index:part.index,block_size:String(bytes.length),md5:crypto.createHash('md5').update(bytes).digest('hex')};
        for(;;){
          attempts++;
          try{await this.api(prefix+'/upload_part_finish',body,'POST',stage);break;}
          catch(err){
            if(!err.message.includes('40093001')||Date.now()>deadline)throw err;
            await delay(1000);
          }
        }
      }
      partNumber=attempts=undefined;
      enter('file_close');
      if(offset!==size)fail('incomplete_upload','QQ 分片未覆盖整个文件');
      const uploaded=handle;handle=null;await uploaded.close();
      enter('upload_finalize');
      const result=await this.api(prefix+'/files',{file_type:type,upload_id:prep.upload_id,file_name:path.basename(file),srv_send_msg:false},'POST',stage);
      const info=result.file_info||result.data?.file_info;
      if(!info)fail('missing_file_info','QQ 文件上传未返回 file_info');
      enter('message');
      checkQuota();
      sequence=(this.counts.get(e.id)||0)+1;
      this.counts.set(e.id,sequence);
      messageAttempted=true;
      await this.postMessage(prefix+'/messages',{msg_type:7,media:{file_info:info},msg_id:e.id,msg_seq:sequence},{sourceRef:qqSourceRef(e)});
      accepted=true;
      enter('audit');
      this.emit('sent',{event:e,file,text:path.basename(file),sequence});
      return {acceptedParts:1,totalParts:1,truncated:false};
    }catch(err){
      const elapsedMs=Date.now()-stageStart;
      if(handle)try{await handle.close();}catch{}
      this.logFileFailure(e,stage,err,{elapsedMs,reason,part:partNumber,partCount,attempts,sequence});
      throw deliveryError(err,{accepted,acceptedParts:accepted?1:0,totalParts:1,auditFailed:accepted,uncertain:messageAttempted&&!accepted&&!definiteRejection(err),...(!messageAttempted?{definite:true}:{})});
    }
  }
}
