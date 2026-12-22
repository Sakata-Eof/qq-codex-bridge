import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { CodexRPC } from '../../src/core/codex.mjs';
import { resolveCodexBinary } from '../../src/core/codex-binary.mjs';
import { Bridge } from '../../src/core/bridge.mjs';
import { installReactionSkill } from '../../src/core/reaction-skill.mjs';
import { ReactionLibrary } from '../../skills/qq-reactions/scripts/reaction-library.mjs';
import { verificationDir } from '../../src/paths.mjs';

// Real inference with a public reaction fixture and synthetic conversation. No QQ delivery.
const root=fs.mkdtempSync(path.join(os.tmpdir(),'qq-companion-probe-')),workspace=path.join(root,'work'),home=path.join(root,'home'),libraryRoot=path.join(root,'shared');
fs.mkdirSync(workspace,{recursive:true});fs.mkdirSync(home,{recursive:true});
const original=process.env.CODEX_HOME||path.join(os.homedir(),'.codex');
for(const name of ['auth.json','config.toml'])if(fs.existsSync(path.join(original,name)))fs.copyFileSync(path.join(original,name),path.join(home,name));
const installed=installReactionSkill({home,workspace,allowedRoots:[workspace],libraryRoot});
const report={time:new Date().toISOString(),scope:'Real local Codex; public image fixture; synthetic account; no QQ messages',checks:[]};
const rpc=new CodexRPC(resolveCodexBinary('codex'),{CODEX_HOME:home});let timer;
try{
  const library=new ReactionLibrary({libraryRoot,workspace,allowedRoots:[workspace]});
  const fixture=await library.pick({mood:'joy',requested:true});if(fixture.status!=='selected')throw new Error('Public image fixture unavailable');
  const selectedBefore=library.state().recent.length;
  await rpc.start();
  const sent=[],media={sendFile:async(_event,file)=>{sent.push(file);return {acceptedParts:1};}};
  const bridge=new Bridge({ownerOpenId:'synthetic-A',workspace,allowedRoots:[workspace],allowedGroups:[],codexHome:home,reactionSkillPath:installed.skillPath,reactionLibraryRoot:libraryRoot},rpc,async()=>({acceptedParts:1,totalParts:1}),()=>{},path.join(root,'sessions.json'),()=>{},media);
  // No incoming attachments in this probe, so the ordinary text preparation is enough.
  media.prepare=async event=>[{type:'text',text:event.text}];
  const complete=new Promise((resolve,reject)=>{timer=setTimeout(()=>reject(new Error('Companion probe timed out')),120000);rpc.on('notification',message=>{if(message.method==='turn/completed'&&message.params?.threadId===[...bridge.sessions.values()][0]?.threadId)resolve(message.params.turn.status);});});
  await bridge.handle({id:'celebrate',user:'synthetic-A',chat:'synthetic-A',group:false,text:'今天终于把拖了很久的任务搞定了，开心！给我配张庆祝表情，再简短回我一句。',attachments:[]});
  const status=await complete;clearTimeout(timer);const session=[...bridge.sessions.values()][0];if(session.deliveryPromise)await session.deliveryPromise;
  report.checks.push({test:'ordinary QQ turn loads and runs the companion skill',passed:status==='completed'});
  report.checks.push({test:'one real local reaction is selected and handed to the existing delivery pipeline',passed:sent.length===1&&sent.every(file=>{const relative=path.relative(workspace,path.resolve(file));return !path.isAbsolute(relative)&&relative!=='..'&&!relative.startsWith('..'+path.sep)&&fs.existsSync(file);}),attachments:sent.length});
  report.checks.push({test:'shared library selection is recorded without contacting QQ',passed:library.state().recent.length===selectedBefore+1});
}catch(error){report.checks.push({test:'live companion probe',passed:false,error:error.message});}
finally{
  clearTimeout(timer);rpc.stop();const auth=path.join(home,'auth.json');if(fs.existsSync(auth))fs.unlinkSync(auth);
  fs.writeFileSync(path.join(verificationDir,'companion-live-2026-11-05.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
  process.exitCode=report.checks.some(check=>!check.passed)?1:0;
  setTimeout(()=>process.exit(process.exitCode),300);
}
