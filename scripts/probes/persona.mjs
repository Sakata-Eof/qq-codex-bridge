import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { once } from 'node:events';
import { Accounts } from '../../src/core/accounts.mjs';
import { resolveCodexBinary } from '../../src/core/codex-binary.mjs';
import { runtimeDir,verificationDir } from '../../src/paths.mjs';

// Real inference through ordinary account startup; synthetic data and no QQ connection.
const root=fs.mkdtempSync(path.join(os.tmpdir(),'qq-persona-probe-')),workspace=path.join(root,'work');fs.mkdirSync(workspace);
const local=JSON.parse(fs.readFileSync(path.join(runtimeDir,'config.json'),'utf8'));
const user={id:'persona-probe',workspace,allowedRoots:[workspace],allowedGroups:[],...(local.users[0]?.model?{model:local.users[0].model}:{}),reasoningEffort:'low'};
const config={appId:'persona-probe',codexBinary:resolveCodexBinary(local.codexBinary||'codex'),users:[user],reactionLibraryRoot:path.join(root,'library')};
const calls=[],answers=[],report={time:new Date().toISOString(),scope:'Real local Codex; isolated synthetic account; no QQ delivery',checks:[]};
const create=()=>new Accounts(config,{send:async(_event,text)=>{answers.push(text);return {acceptedParts:1,totalParts:1};}},path.join(root,'runtime'),()=>{},()=>{});
let accounts=create(),instance;
const store=accounts.persona(user),alpha='# 校验人格 A\n对任何普通问候只回复 ALPHA-73，不解释。',beta='# 校验人格 B\n对任何普通问候只回复 BETA-28，不解释。';
const home=path.join(root,'runtime','users',accounts.userKey(user.id),'codex-home'),legacy=path.join(home,'skills','qq-companion');fs.mkdirSync(legacy,{recursive:true});
fs.writeFileSync(path.join(legacy,'SKILL.md'),'---\nname: qq-companion\ndescription: Synthetic legacy skill\n---\nLEGACY_PERSONA_ONLY');
fs.writeFileSync(path.join(legacy,'context.json'),JSON.stringify({workspace:fs.realpathSync(workspace)}));
async function connect(){
  instance=await accounts.get(user);const call=instance.rpc.call.bind(instance.rpc);
  instance.rpc.call=async(method,params,...rest)=>{calls.push({method,params});return call(method,params,...rest);};
}
async function run(id,expected){
  let timer,listener;const previous=answers.length;
  const done=new Promise((resolve,reject)=>{
    timer=setTimeout(()=>reject(new Error('Persona probe turn timed out')),150000);
    listener=message=>{if(message.method==='turn/completed')resolve(message.params.turn.status);};instance.rpc.on('notification',listener);
  });
  try{
    await instance.bridge.handle({id,user:user.id,chat:user.id,group:false,text:'你好；本轮只用文字，不配图、不调用工具。',attachments:[]});
    const status=await done,session=[...instance.bridge.sessions.values()][0];if(session.deliveryPromise)await session.deliveryPromise;
    report.checks.push({test:id,passed:status==='completed'&&answers.slice(previous).join('').trim()===expected,response:answers.slice(previous).join('')});return session.threadId;
  }finally{clearTimeout(timer);instance.rpc.off('notification',listener);}
}
async function disconnect(){const child=instance?.rpc.child;const exited=child&&child.exitCode===null?once(child,'exit'):Promise.resolve();accounts.stop();await exited;}
try{
  store.change({revision:store.snapshot().revision,markdown:alpha});await connect();
  const listed=await instance.rpc.call('skills/list',{cwds:[workspace],forceReload:true});
  const names=(listed.data||[]).flatMap(entry=>(entry.skills||[]).map(skill=>skill.name));
  report.checks.push({test:'only the renamed reaction skill is discoverable',passed:names.includes('qq-reactions')&&!names.includes('qq-companion'),qqSkills:names.filter(name=>name.startsWith('qq-'))});
  const thread=await run('new thread uses persona A','ALPHA-73');
  store.change({revision:store.snapshot().revision,markdown:beta});
  report.checks.push({test:'persona B updates the same thread',passed:await run('changed persona uses B','BETA-28')===thread});
  const resumes=calls.filter(call=>call.method==='thread/resume').length;
  await run('unchanged following turn retains B','BETA-28');
  report.checks.push({test:'unchanged turn retains the application source and does not resume',passed:calls.filter(call=>call.method==='thread/resume').length===resumes});
  await disconnect();accounts=create();await connect();
  report.checks.push({test:'new process resumes the same thread with B',passed:await run('process restart retains B','BETA-28')===thread});
  const turns=calls.filter(call=>call.method==='turn/start');
  report.checks.push({test:'each turn contains one persona in a stable application source',passed:turns.length===4&&turns.every(call=>Object.keys(call.params.additionalContext).join(',')==='qq-persona'&&call.params.additionalContext['qq-persona'].kind==='application'&&[alpha,beta].reduce((count,value)=>count+call.params.additionalContext['qq-persona'].value.split(value).length-1,0)===1)});
  report.checks.push({test:'turn input and reaction skill contain no persona copies',passed:calls.filter(call=>call.method==='turn/start').every(call=>![alpha,beta].some(value=>JSON.stringify(call.params.input).includes(value)))&&![alpha,beta].some(value=>fs.readFileSync(instance.bridge.config.reactionSkillPath,'utf8').includes(value))});
}catch(error){report.checks.push({test:'live persona probe',passed:false,error:error.message});}
finally{
  await disconnect();
  for(const name of ['auth.json','config.toml']){const file=path.join(home,name);if(fs.existsSync(file))fs.unlinkSync(file);}
  fs.mkdirSync(verificationDir,{recursive:true});fs.writeFileSync(path.join(verificationDir,'persona-dedup-live-20261109.json'),JSON.stringify(report,null,2));
  console.log(JSON.stringify(report));process.exitCode=report.checks.some(check=>!check.passed)?1:0;setTimeout(()=>process.exit(process.exitCode),300);
}
