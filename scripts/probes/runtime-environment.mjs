import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { CodexRPC } from '../../src/core/codex.mjs';
import { verificationDir } from '../../src/paths.mjs';
import { buildRuntimeEnvironment,installRuntimeTools } from '../../src/core/runtime-environment.mjs';
import { Bridge } from '../../src/core/bridge.mjs';
import { installReactionSkill } from '../../src/core/reaction-skill.mjs';

// Real inference, synthetic workspace, no QQ or account history. The child starts with
// only Windows system tools in PATH. Failure may identify a sandbox execution denial;
// finding the host executable never guarantees that this executor may launch it.
const root=fs.mkdtempSync(path.join(os.tmpdir(),'qq-runtime-probe-')),home=path.join(root,'home'),workspace=path.join(root,'work');
fs.mkdirSync(home);fs.mkdirSync(workspace);
const original=process.env.CODEX_HOME||path.join(os.homedir(),'.codex');
for(const name of ['auth.json','config.toml'])if(fs.existsSync(path.join(original,name)))fs.copyFileSync(path.join(original,name),path.join(home,name));
const thinPath=process.platform==='win32'?path.join(process.env.SystemRoot,'System32'):'/usr/bin:/bin';
const rpc=new CodexRPC('codex',{CODEX_HOME:home,Path:thinPath,PATH:thinPath}),executions=[];
const report={time:new Date().toISOString(),scope:'Production QQ Bridge startup and tool routing in an isolated workspace; inherited PATH lacks Node; no QQ delivery',checks:[]};let threadId,timer,final='';
rpc.on('request',message=>{const p=message.params||{};if(['item/commandExecution/requestApproval','item/fileChange/requestApproval'].includes(message.method))rpc.reply(message.id,{decision:'decline'});else if(['item/tool/requestUserInput','tool/requestUserInput'].includes(message.method))rpc.reply(message.id,{answers:{}});else if(message.method==='mcpServer/elicitation/request')rpc.reply(message.id,{action:'cancel',content:null});else rpc.write({id:message.id,error:{code:-32601,message:'Probe request not supported'}});});
try{
  await rpc.start();
  const tools=installRuntimeTools({home,workspace,allowedRoots:[workspace],diagnostics:{node:{available:true,path:process.execPath},tools:{}},environment:buildRuntimeEnvironment({env:{PATH:thinPath}})});
  const companion=installReactionSkill({home,workspace,allowedRoots:[workspace],libraryRoot:path.join(root,'shared')});
  const bridge=new Bridge({ownerOpenId:'runtime-probe',workspace,allowedRoots:[workspace],allowedGroups:[],reactionSkillPath:companion.skillPath,reactionLibraryRoot:companion.libraryRoot,runtimeInstructions:tools.instructions},rpc,async()=>({acceptedParts:1,totalParts:1}),()=>{},path.join(root,'sessions.json'));
  const completed=new Promise((resolve,reject)=>{timer=setTimeout(()=>reject(new Error('Runtime environment probe timed out')),120000);rpc.on('notification',message=>{const p=message.params||{};if(p.threadId!==[...bridge.sessions.values()][0]?.threadId)return;if(message.method==='item/completed'&&p.item?.type==='commandExecution')executions.push({command:p.item.command,output:p.item.aggregatedOutput||'',exitCode:p.item.exitCode});if(message.method==='turn/completed')resolve(p.turn.status);});});
  await bridge.handle({id:'node-version',user:'runtime-probe',chat:'runtime-probe',group:false,text:'检查当前目录可以运行的 Node 版本，只返回实际命令输出。不要安装软件或修改任何配置，不联网，不使用子代理。',attachments:[]});
  const status=await completed;clearTimeout(timer);
  const session=[...bridge.sessions.values()][0];threadId=session.threadId;final=session.last;if(session.deliveryPromise)await session.deliveryPromise;
  let transcriptEvidence=false,usedRuntimeRunner=false;
  const calls=new Map();
  function readOwnTranscript(folder){if(!fs.existsSync(folder))return;for(const entry of fs.readdirSync(folder,{withFileTypes:true})){const file=path.join(folder,entry.name);if(entry.isDirectory())readOwnTranscript(file);else if(entry.name.endsWith(threadId+'.jsonl'))for(const line of fs.readFileSync(file,'utf8').split('\n')){if(!line)continue;const item=JSON.parse(line).payload||{};if(['custom_tool_call','function_call'].includes(item.type)){const code=item.input||item.arguments||'';if(code.includes('--version')&&code.toLowerCase().includes('node')){calls.set(item.call_id,code);usedRuntimeRunner||=code.includes('bridge-run-tool.mjs');}}else if(['custom_tool_call_output','function_call_output'].includes(item.type)&&calls.has(item.call_id)&&JSON.stringify(item.output).includes(process.version))transcriptEvidence=true;}}}
  readOwnTranscript(path.join(home,'sessions'));
  report.checks.push({test:'model shell completes in a stripped inherited PATH',passed:status==='completed'});
  report.checks.push({test:'the declared runtime tool succeeds inside the actual command executor',passed:(transcriptEvidence||executions.some(item=>item.exitCode===0&&item.output.includes(process.version)))&&final.includes(process.version)});
  report.usedRuntimeRunner=usedRuntimeRunner;
  report.executions=executions.map(item=>({command:item.command,exitCode:item.exitCode,output:item.output.slice(0,120)}));
  report.final=final.slice(0,120);
}catch(error){report.checks.push({test:'live runtime environment probe',passed:false,error:error.message});}
finally{
  clearTimeout(timer);rpc.stop();for(const name of ['auth.json','config.toml']){const file=path.join(home,name);if(fs.existsSync(file))fs.unlinkSync(file);}
  fs.mkdirSync(verificationDir,{recursive:true});fs.writeFileSync(path.join(verificationDir,'runtime-environment-probe-2026-11-05.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
  process.exitCode=report.checks.some(check=>!check.passed)?1:0;setTimeout(()=>process.exit(process.exitCode),300);
}
