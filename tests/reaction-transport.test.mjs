import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { installReactionSkill } from '../src/core/reaction-skill.mjs';
import { ReactionBroker,reactionJSON } from '../src/media/reaction-broker.mjs';

const execute=promisify(execFile);

function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'qq-reaction-transport-'));
  const workspace=path.join(root,"账号 A 'quoted' 空格"),other=path.join(root,'账号 B'),libraryRoot=path.join(root,'共享表情');
  for(const folder of [workspace,other,libraryRoot])fs.mkdirSync(folder);
  t.after(()=>{
    assert.equal(path.dirname(root),path.resolve(os.tmpdir()));assert(path.basename(root).startsWith('qq-reaction-transport-'));
    fs.rmSync(root,{recursive:true,force:true});
  });
  return {root,workspace,other,libraryRoot,users:[{id:'A',workspace,allowedRoots:[workspace]},{id:'B',workspace:other,allowedRoots:[other]}]};
}

test('installed HTTP fallback keeps only its account capability in the workspace and refreshes old runtime context',t=>{
  const f=fixture(t),home=path.join(f.root,'home A'),create=()=>new ReactionBroker({users:()=>f.users,libraryRoot:()=>f.libraryRoot,baseUrl:'http://127.0.0.1:17329'});
  const first=create(),a=first.client(f.users[0]),b=first.client(f.users[1]);
  const stateDir=path.join(f.workspace,'.qq-reactions'),stateFile=path.join(stateDir,'state.json'),state='{"enabled":false,"lastSelectedAt":1,"recent":["previous"]}';
  fs.mkdirSync(stateDir);fs.writeFileSync(stateFile,state);
  const options={home,workspace:f.workspace,allowedRoots:[f.workspace],libraryRoot:f.libraryRoot,reactionClient:a};
  const installed=installReactionSkill(options),skill=fs.readFileSync(installed.skillPath,'utf8');
  const contextFile=path.join(path.dirname(installed.skillPath),'context.json'),initialText=fs.readFileSync(contextFile,'utf8'),initial=JSON.parse(initialText);
  const clientFile=path.join(f.workspace,'.qq-reactions','client.json');
  assert.deepEqual(JSON.parse(fs.readFileSync(clientFile,'utf8')),a);assert.deepEqual(initial.allowedRoots,[f.workspace]);
  assert.equal(fs.readFileSync(path.join(stateDir,'.gitignore'),'utf8'),'*\n');assert.equal(fs.readFileSync(stateFile,'utf8'),state);
  assert.equal(Object.hasOwn(initial,'reactionClient'),false);assert(!initialText.includes(a.token));assert(!initialText.includes(b.token));
  if(installed.reactionClientPath!==undefined)assert.equal(installed.reactionClientPath,clientFile);
  assert(!skill.includes(a.token));assert(!skill.includes(b.token));assert(!skill.includes(f.other));assert(!skill.includes('<!-- REACTION_EXAMPLES -->'));
  assert(skill.includes(clientFile.replaceAll("'",process.platform==='win32'?"''":"'\\''")));
  // Refreshing an older installation must remove the former runtime-held token too.
  fs.writeFileSync(contextFile,JSON.stringify({...initial,reactionClient:a}));
  const restarted=create(),fresh=restarted.client(f.users[0]);assert.notEqual(fresh.token,a.token);
  installReactionSkill({...options,reactionClient:fresh});
  const refreshedText=fs.readFileSync(contextFile,'utf8'),refreshed=JSON.parse(refreshedText);
  assert.deepEqual(JSON.parse(fs.readFileSync(clientFile,'utf8')),fresh);
  assert.equal(fs.readFileSync(stateFile,'utf8'),state);
  assert.equal(Object.hasOwn(refreshed,'reactionClient'),false);assert(!refreshedText.includes(a.token));assert(!refreshedText.includes(fresh.token));
  assert(!fs.readFileSync(installed.skillPath,'utf8').includes(fresh.token));
  assert.equal(restarted.authenticate({headers:{authorization:'Bearer '+a.token}}),null);
});

test('installing a capability refuses a workspace reaction directory linked into another account',t=>{
  const f=fixture(t),home=path.join(f.root,'home A'),broker=new ReactionBroker({users:()=>f.users,libraryRoot:()=>f.libraryRoot,baseUrl:'http://127.0.0.1:17329'});
  const client=broker.client(f.users[0]),foreign=path.join(f.other,'client.json');fs.writeFileSync(foreign,'foreign account sentinel');
  const link=path.join(f.workspace,'.qq-reactions');fs.symlinkSync(f.other,link,'junction');
  assert.throws(()=>installReactionSkill({home,workspace:f.workspace,allowedRoots:[f.workspace],libraryRoot:f.libraryRoot,reactionClient:client}));
  assert.equal(fs.readFileSync(foreign,'utf8'),'foreign account sentinel');assert.deepEqual(fs.readdirSync(f.other),['client.json']);
  const context=path.join(home,'skills','qq-reactions','context.json');
  if(fs.existsSync(context))assert(!fs.readFileSync(context,'utf8').includes(client.token));
});

test('refreshing a linked client file replaces it without overwriting the other account file',t=>{
  const f=fixture(t),broker=new ReactionBroker({users:()=>f.users,libraryRoot:()=>f.libraryRoot,baseUrl:'http://127.0.0.1:17329'}),client=broker.client(f.users[0]);
  const clientDir=path.join(f.workspace,'.qq-reactions'),clientFile=path.join(clientDir,'client.json'),foreign=path.join(f.other,'client.json');
  fs.mkdirSync(clientDir);fs.writeFileSync(foreign,'foreign account sentinel');fs.linkSync(foreign,clientFile);
  const installed=installReactionSkill({home:path.join(f.root,'home A'),workspace:f.workspace,allowedRoots:[f.workspace],libraryRoot:f.libraryRoot,reactionClient:client});
  assert.equal(installed.reactionClientPath,clientFile);assert.deepEqual(JSON.parse(fs.readFileSync(clientFile,'utf8')),client);
  assert.equal(fs.readFileSync(foreign,'utf8'),'foreign account sentinel');
});

test('the generated legacy HTTP call works in constrained PowerShell without Node and preserves Unicode',{skip:process.platform!=='win32',timeout:15000},async t=>{
  const f=fixture(t),calls=[],image=path.join(f.workspace,'庆祝😀.png');fs.writeFileSync(image,Buffer.from('synthetic reaction'));
  const server=http.createServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  const broker=new ReactionBroker({users:()=>f.users,libraryRoot:()=>f.libraryRoot,baseUrl:`http://127.0.0.1:${server.address().port}`,createLibrary:options=>({
    pick:async parameters=>{calls.push({options,parameters});return {status:'selected',path:image,source:'local'};}
  })});
  server.on('request',async(req,res)=>{
    const body=async request=>{let input='';for await(const chunk of request)input+=chunk;return JSON.parse(input);};
    const respond=(response,code,value)=>{response.writeHead(code,{'Content-Type':'application/json;charset=utf-8'});response.end(reactionJSON(value));};
    try{if(!await broker.handle(req,res,{body,respond}))respond(res,404,{error:'unmatched'});}
    catch{respond(res,500,{error:'synthetic endpoint failed'});}
  });
  const client=broker.client(f.users[0]),installed=installReactionSkill({home:path.join(f.root,"home A 'quoted'"),workspace:f.workspace,allowedRoots:[f.workspace],libraryRoot:f.libraryRoot,reactionClient:client});
  const skill=fs.readFileSync(installed.skillPath,'utf8'),command=skill.match(/```powershell\r?\n([\s\S]*?)\r?\n```/u)?.[1];assert(command);
  const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>name.toLowerCase()!=='path'));env.PATH=path.join(process.env.SystemRoot,'System32');
  const shell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const {stdout,stderr}=await execute(shell,['-NoProfile','-NonInteractive','-Command',"$ErrorActionPreference='Stop'; $ExecutionContext.SessionState.LanguageMode='ConstrainedLanguage'; if (Get-Command node -ErrorAction SilentlyContinue) { throw 'Node unexpectedly available' }; "+command],{cwd:f.workspace,env,encoding:'utf8',windowsHide:true,timeout:10000});
  assert.equal(stderr,'');assert.deepEqual(JSON.parse(stdout.trim()),{status:'selected',path:image,source:'local'});
  assert.equal(calls.length,1);assert.equal(calls[0].options.workspace,f.workspace);assert.equal(calls[0].options.cwd,f.workspace);
  assert.deepEqual(calls[0].options.allowedRoots,[f.workspace]);assert.deepEqual(calls[0].parameters,{mood:'joy',query:'庆祝任务完成',requested:false});
  assert(!stdout.includes(client.token));assert(!stderr.includes(client.token));assert(!stdout.includes(f.other));assert.equal(broker.busy(),false);
});
