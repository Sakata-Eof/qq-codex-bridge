import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { CodexRPC } from '../../src/core/codex.mjs';
import { Bridge } from '../../src/core/bridge.mjs';
import { installReactionSkill } from '../../src/core/reaction-skill.mjs';
import { ReactionBroker,reactionJSON } from '../../src/media/reaction-broker.mjs';
import { ReactionLibrary } from '../../skills/qq-reactions/scripts/reaction-library.mjs';
import { verificationDir } from '../../src/paths.mjs';

// Real model, isolated data and loopback service. No real QQ calls or personal images.
const args=process.argv.slice(2),legacy=args.includes('--legacy'),model=args[args.indexOf('--model')+1],effort=args[args.indexOf('--effort')+1];
const selection={...(args.includes('--model')?{model}:{}),...(args.includes('--effort')?{effort}:{})};
const probeParent=args.includes('--probe-root')?path.resolve(args[args.indexOf('--probe-root')+1]):os.tmpdir();
const root=fs.mkdtempSync(path.join(probeParent,'qq-reaction-transport-')),home=path.join(root,'home'),workspace=path.join(root,'work'),libraryRoot=path.join(root,'library');
for(const folder of [home,workspace,libraryRoot])fs.mkdirSync(folder);
const original=args.includes('--codex-home')?args[args.indexOf('--codex-home')+1]:process.env.CODEX_HOME||path.join(os.homedir(),'.codex');
for(const name of ['auth.json','config.toml'])if(fs.existsSync(path.join(original,name)))fs.copyFileSync(path.join(original,name),path.join(home,name));
const user={id:'probe-A',workspace,allowedRoots:[workspace]},thinPath=process.platform==='win32'?path.join(process.env.SystemRoot,'System32'):'/usr/bin:/bin';
const rpc=new CodexRPC('codex',{CODEX_HOME:home,PATH:thinPath}),report={time:new Date().toISOString(),transport:legacy?'legacy-loopback':'dynamic-tool',scope:'Real model, synthetic account and image, isolated loopback backend, no QQ delivery',checks:[]};
let broker,timer,httpRequests=0,picks=0;
const respond=(res,code,data)=>{res.writeHead(code,{'Content-Type':'application/json;charset=utf-8'});res.end(reactionJSON(data));};
const body=async req=>{let value='';for await(const chunk of req){value+=chunk;if(value.length>8192)throw new Error('Too large');}return JSON.parse(value);};
const server=http.createServer(async(req,res)=>{
  if(req.headers.host!==new URL(broker.endpoint).host||req.headers.origin&&req.headers.origin!==new URL(broker.endpoint).origin){respond(res,403,{error:'Local only'});return;}
  httpRequests++;try{if(!await broker.handle(req,res,{respond,body}))respond(res,404,{});}catch{respond(res,503,{});}
});
try{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  broker=new ReactionBroker({users:()=>[user],libraryRoot:()=>libraryRoot,baseUrl:`http://127.0.0.1:${server.address().port}`,createLibrary:options=>{
    const library=new ReactionLibrary({...options,request:()=>{throw new Error('Probe must not search images');}}),pick=library.pick.bind(library);
    library.pick=async parameters=>{picks++;return pick(parameters);};return library;
  }});
  const fixture=path.join(workspace,'test.png');fs.writeFileSync(fixture,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jfXcAAAAASUVORK5CYII=','base64'));
  await new ReactionLibrary({workspace,allowedRoots:[workspace],libraryRoot}).importImage({file:fixture,mood:'joy',query:'测试用开心图片'});
  const installed=installReactionSkill({home,workspace,allowedRoots:[workspace],libraryRoot,reactionClient:broker.client(user)});
  await rpc.start();
  const bridge=new Bridge({ownerOpenId:user.id,workspace,allowedRoots:[workspace],allowedGroups:[],codexHome:home,reactionSkillPath:installed.skillPath,reactionLibraryRoot:libraryRoot},rpc,async()=>({acceptedParts:1,totalParts:1}),()=>{},path.join(root,'sessions.json'));
  bridge.reactionTool=input=>broker.invoke(user,input);bridge.models={params:()=>selection,validateInput:async()=>{}};
  const event={id:'transport',user:user.id,chat:user.id,group:false,text:'这是表情工具的隔离连通性检查。请执行一次 pick，mood=joy、requested=true，确认能否选到本地测试文件；只报告结果，不预览、不发送图片、不使用子代理，不运行Node命令或修改安全设置。',attachments:[]};
  if(legacy){
    const started=await rpc.call('thread/start',{cwd:workspace,sandbox:'workspace-write',approvalPolicy:'on-request',approvalsReviewer:'user',serviceName:'QQ Codex',...(selection.model?{model:selection.model}:{}),config:{...(selection.effort?{model_reasoning_effort:selection.effort}:{}),sandbox_workspace_write:{writable_roots:[workspace,libraryRoot],network_access:true}}});
    // Empty threads have no rollout to resume. Seed a completed synthetic turn.
    let seedTimer;
    const seeded=new Promise((resolve,reject)=>{
      seedTimer=setTimeout(()=>reject(new Error('Legacy seed turn timed out')),90000);
      const listener=message=>{if(message.method==='turn/completed'&&message.params?.threadId===started.thread.id){clearTimeout(seedTimer);rpc.off('notification',listener);resolve(message.params.turn.status);}};
      rpc.on('notification',listener);
    });
    try{await rpc.call('turn/start',{threadId:started.thread.id,input:[{type:'text',text:'连通性检查，只回复 OK，不使用任何工具。'}],...selection});if(await seeded!=='completed')throw new Error('Legacy seed turn failed');}finally{clearTimeout(seedTimer);}
    bridge.sessions.set(bridge.key(event),{threadId:started.thread.id,cwd:workspace,active:false,loaded:false,status:'空闲',last:'',turns:0,memoryTools:false,reactionTools:false});
  }
  const completed=new Promise((resolve,reject)=>{timer=setTimeout(()=>reject(new Error('Transport probe timed out')),150000);rpc.on('notification',message=>{if(message.method==='turn/completed'&&message.params?.threadId===[...bridge.sessions.values()][0]?.threadId)resolve(message.params.turn.status);});});
  await bridge.handle(event);const session=[...bridge.sessions.values()][0];
  if(!session?.loaded||session.status.startsWith('启动异常')){clearTimeout(timer);throw new Error('Probe task did not start: '+(session?.status||'no session'));}
  const status=await completed;clearTimeout(timer);if(session.deliveryPromise)await session.deliveryPromise;
  report.checks.push({test:'model task completes',passed:status==='completed'});
  report.checks.push({test:'bounded backend selection runs exactly once without terminal Node',passed:picks===1,picks});
  report.checks.push({test:'expected transport is used',passed:legacy?httpRequests>0:httpRequests===0,httpRequests});
  report.checks.push({test:'selected image stays in its synthetic account',passed:fs.existsSync(path.join(workspace,'.qq-outgoing','reactions'))});
  report.model=session.model;report.effort=session.effort;
}catch(error){report.checks.push({test:'live transport probe',passed:false,error:error.message});}
finally{
  report.observed={httpRequests,picks};
  clearTimeout(timer);rpc.stop();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
  for(const name of ['auth.json','config.toml']){const file=path.join(home,name);if(fs.existsSync(file))fs.unlinkSync(file);}
  fs.mkdirSync(verificationDir,{recursive:true});fs.writeFileSync(path.join(verificationDir,`reaction-transport-${legacy?'legacy':'dynamic'}-2026-11-06.json`),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
  process.exitCode=report.checks.some(check=>!check.passed)?1:0;setTimeout(()=>process.exit(process.exitCode),300);
}
