import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import { ReactionLibrary,MOODS,reactionURL,publicAddress } from '../skills/qq-reactions/scripts/reaction-library.mjs';
import { installReactionSkill } from '../src/core/reaction-skill.mjs';
import { Bridge } from '../src/core/bridge.mjs';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jfXcAAAAASUVORK5CYII=','base64');
function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'qq-companion-')),workspace=path.join(root,'A'),other=path.join(root,'B'),libraryRoot=path.join(root,'shared');
  for(const folder of [workspace,other,libraryRoot])fs.mkdirSync(folder);fs.writeFileSync(path.join(workspace,'happy.png'),png);
  t.after(()=>{assert.equal(path.dirname(root),fs.realpathSync(os.tmpdir()));assert(path.basename(root).startsWith('qq-companion-'));fs.rmSync(root,{recursive:true,force:true});});
  return {root,workspace,other,libraryRoot,make:options=>new ReactionLibrary({libraryRoot,workspace,allowedRoots:[workspace],...options})};
}
test('local reactions are selected without a network call and shared images have separate account settings',async t=>{
  const f=fixture(t),a=f.make({cooldownMs:300000,request:()=>{throw new Error('Must not use network');}});
  assert.equal((await a.importImage({file:path.join(f.workspace,'happy.png'),mood:'joy',query:'庆祝'})).status,'imported');
  const first=await a.pick({mood:'joy',query:'庆祝'});assert.equal(first.source,'local');assert(fs.existsSync(first.path));assert(first.path.startsWith(f.workspace));
  assert.equal((await a.pick({mood:'joy'})).reason,'cooldown');assert.equal((await a.pick({mood:'joy',requested:true})).source,'local');
  await a.setEnabled(false);assert.equal((await a.pick({mood:'joy',requested:true})).reason,'disabled');
  const b=new ReactionLibrary({libraryRoot:f.libraryRoot,workspace:f.other,allowedRoots:[f.other],request:()=>{throw new Error('Must not use network');}});
  const result=await b.pick({mood:'joy'});assert.equal(result.source,'local');assert(result.path.startsWith(f.other));assert.equal(b.state().enabled,true);
});
test('default automatic reactions can be selected on consecutive turns, prefer variety and reuse a small local library',async t=>{
  const f=fixture(t),a=f.make({now:()=>1000,request:()=>{throw new Error('Must reuse local images');}});
  const first=await a.importImage({file:path.join(f.workspace,'happy.png'),mood:'joy',query:'开心'});
  const secondFile=path.join(f.workspace,'happy-two.gif');fs.writeFileSync(secondFile,Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7','base64'));
  const second=await a.importImage({file:secondFile,mood:'joy',query:'开心'});
  const selected=[];
  for(let turn=0;turn<4;turn++){
    const result=await a.pick({mood:'joy',requested:false});assert.equal(result.status,'selected');assert.equal(result.source,'local');
    selected.push(path.parse(result.path).name);
  }
  assert.deepEqual(selected,[first.id,second.id,first.id,second.id]);
  await a.setEnabled(false);assert.equal((await a.pick({mood:'joy'})).reason,'disabled');
});

test('fallback searches only a fixed emotion and caches the resulting image for later local reuse',async t=>{
  const f=fixture(t),calls=[];let now=1000;
  const a=f.make({now:()=>now,request:async(url,options)=>{calls.push({url,options});return url.includes('/search?')?{status:200,headers:{},body:Buffer.from(JSON.stringify({data:[{url:'https://gpic.code-nav.cn/demo.png',title:'开心',license:{attribution_required:true},attribution:'作者署名'}]}))}:{status:200,headers:{'content-type':'image/png'},body:png};}});
  const result=await a.pick({mood:'joy',query:'private account story'});assert.equal(result.source,'search');assert.equal(result.attribution,'作者署名');assert.equal(calls.length,2);
  assert.equal(new URL(calls[0].url).searchParams.get('q'),MOODS.joy);assert(!calls[0].url.includes('private'));assert.equal(new URL(calls[0].url).searchParams.get('min_size'),'150');
  now+=600000;assert.equal((await a.pick({mood:'joy',requested:true})).source,'local');assert.equal(calls.length,2);
});
test('wrong mood, disabled state and unreviewed images cannot trigger an automatic attachment',async t=>{
  const f=fixture(t),calls=[],a=f.make({request:async url=>{calls.push(url);return {status:429,headers:{},body:Buffer.alloc(0)};}});
  await a.importImage({file:path.join(f.workspace,'happy.png'),mood:'joy',approved:false});
  assert.equal((await a.pick({mood:'joy'})).status,'skipped');assert.equal(calls.length,1);
  assert.equal((await a.pick({mood:'not-a-mood'})).reason,'invalid_request');assert.equal(calls.length,1);
  await a.setEnabled(false);assert.equal((await a.pick({mood:'joy'})).reason,'disabled');assert.equal(calls.length,1);
});
test('a failed or malformed search never creates an index or repeatedly downloads candidates',async t=>{
  for(const response of [{status:503,headers:{},body:Buffer.alloc(0)},{status:200,headers:{},body:Buffer.from('{bad')},{status:200,headers:{},body:Buffer.from('{"data":[{"url":"http://127.0.0.1/private"}]}')}]){
    const f=fixture(t);let calls=0;const a=f.make({request:async()=>{calls++;return response;}});assert.equal((await a.pick({mood:'shock'})).status,'skipped');assert.equal(calls,1);assert.equal(fs.existsSync(path.join(f.libraryRoot,'index.json')),false);
  }
});
test('untrusted media, invalid image bodies and missing attribution are refused',async t=>{
  for(const [candidate,body] of [[{url:'https://gpic.code-nav.cn/image.png'},Buffer.from('not an image')],[{url:'https://gpic.code-nav.cn/image.png',license:{attribution_required:true}},png],[{url:'https://example.com/image.png'},png]]){
    const f=fixture(t),a=f.make({request:async url=>url.includes('/search?')?{status:200,headers:{},body:Buffer.from(JSON.stringify({data:[candidate]}))}:{status:200,headers:{'content-type':'image/png'},body}});
    assert.equal((await a.pick({mood:'joy'})).status,'skipped');assert.equal(fs.existsSync(path.join(f.libraryRoot,'index.json')),false);
  }
});
test('account import and output reject foreign files and directory junction escapes before writing outside',async t=>{
  const f=fixture(t),foreign=path.join(f.other,'foreign.png');fs.writeFileSync(foreign,png);const a=f.make();assert.equal((await a.importImage({file:foreign,mood:'joy'})).reason,'outside_account');
  await a.importImage({file:path.join(f.workspace,'happy.png'),mood:'joy'});
  fs.symlinkSync(f.other,path.join(f.workspace,'.qq-outgoing'),'junction');
  assert.equal((await a.pick({mood:'joy'})).status,'skipped');assert.equal(fs.existsSync(path.join(f.other,'reactions')),false);
  assert.throws(()=>f.make({cwd:f.other}),/outside/);
});
test('the global index cannot use an arbitrary file outside its library as a reaction',async t=>{
  const f=fixture(t),a=f.make({request:async()=>({status:429,headers:{},body:Buffer.alloc(0)})});a.init();
  fs.writeFileSync(a.indexFile,JSON.stringify({version:1,entries:[{id:'foreign',file:'../B/secret.png',moods:['joy'],approved:true}]}));
  assert.equal((await a.pick({mood:'joy'})).status,'skipped');
});
test('one global lock serializes cache writes and a busy helper cannot start a second search',async t=>{
  const f=fixture(t);let release,entered;const started=new Promise(resolve=>{entered=resolve;});
  const a=f.make({request:()=>{entered();return new Promise(resolve=>{release=resolve;});}}),b=f.make({request:()=>{throw new Error('Must not search');}});
  const first=a.pick({mood:'joy'});await started;assert.equal((await b.pick({mood:'joy'})).reason,'busy');release({status:429,headers:{},body:Buffer.alloc(0)});await first;
  assert.equal(fs.existsSync(path.join(f.libraryRoot,'.write.lock')),false);
});
test('HTTPS reaction URLs and addresses exclude local hosts and unexpected providers',()=>{
  for(const value of ['http://memecub.com/','https://localhost/','https://gpic.code-nav.cn.evil.example/a','https://u:p@gpic.code-nav.cn/a','https://gpic.code-nav.cn:444/a'])assert.throws(()=>reactionURL(value));
  assert.equal(reactionURL('https://gpic.code-nav.cn/a.png').hostname,'gpic.code-nav.cn');
  for(const address of ['127.0.0.1','10.0.0.1','172.16.0.1','192.168.1.1','169.254.169.254','100.64.0.1','::1','fc00::1','::ffff:127.0.0.1'])assert.equal(publicAddress(address),false,address);
  assert.equal(publicAddress('8.8.8.8'),true);assert.equal(publicAddress('2606:4700:4700::1111'),true);
});
test('reimporting a cached QQ image preserves its reviewed labels and selection approval',async t=>{
  const f=fixture(t),a=f.make();await a.importImage({file:path.join(f.workspace,'happy.png'),mood:'joy',query:'已审看，庆祝'});
  await a.importImage({file:path.join(f.workspace,'happy.png'),mood:null,query:'待标注',approved:false});
  const [entry]=a.entries();assert.equal(entry.approved,true);assert.equal(entry.description,'已审看，庆祝');assert.deepEqual(entry.moods,['joy']);
});
test('a lock belonging to a confirmed exited process can recover without clearing the image library',async t=>{
  const f=fixture(t),a=f.make();a.init();fs.writeFileSync(path.join(f.libraryRoot,'.write.lock'),JSON.stringify({pid:2147483647}));
  assert.equal((await a.setEnabled(false)).status,'saved');assert.equal(fs.existsSync(path.join(f.libraryRoot,'.write.lock')),false);
});
test('installed helpers share only the image library and work without project dependencies',async t=>{
  const f=fixture(t),a=installReactionSkill({home:path.join(f.root,'homeA'),workspace:f.workspace,allowedRoots:[f.workspace],libraryRoot:f.libraryRoot}),b=installReactionSkill({home:path.join(f.root,'homeB'),workspace:f.other,allowedRoots:[f.other],libraryRoot:f.libraryRoot});
  const context=JSON.parse(fs.readFileSync(path.join(path.dirname(a.skillPath),'context.json'),'utf8'));assert.deepEqual(context.allowedRoots,[f.workspace]);assert.equal(context.libraryRoot,b.libraryRoot);assert(!JSON.stringify(context).includes(f.other));
  const output=execFileSync(process.execPath,[path.join(path.dirname(a.skillPath),'scripts','reaction.mjs'),'off'],{cwd:f.workspace,encoding:'utf8',windowsHide:true});assert.equal(JSON.parse(output).enabled,false);
  assert.equal(fs.existsSync(path.join(f.other,'.qq-reactions')),false);
});
test('reaction status is read-only and never consumes a selection or contacts search',async t=>{
  const f=fixture(t),a=f.make({request:()=>{throw new Error('Status must not search');}});await a.importImage({file:path.join(f.workspace,'happy.png'),mood:'joy'});
  const before=fs.readFileSync(a.indexFile,'utf8');assert.equal(fs.existsSync(a.stateFile),false);
  assert.deepEqual(a.status(),{status:'ready',enabled:true,images:1,selectable:1});assert.equal(fs.existsSync(a.stateFile),false);assert.equal(fs.readFileSync(a.indexFile,'utf8'),before);
});
test('the installed skill command runs when Windows PATH contains no Node command',{skip:process.platform!=='win32'},async t=>{
  const f=fixture(t),a=f.make();await a.importImage({file:path.join(f.workspace,'happy.png'),mood:'joy',query:'开心庆祝'});
  const installed=installReactionSkill({home:path.join(f.root,'home with spaces'),workspace:f.workspace,allowedRoots:[f.workspace],libraryRoot:f.libraryRoot});
  const content=fs.readFileSync(installed.skillPath,'utf8'),command=content.match(/```text\r?\n([^\r\n]+)\r?\n```/u)?.[1];assert(command);
  const context=JSON.parse(fs.readFileSync(path.join(path.dirname(installed.skillPath),'context.json'),'utf8'));assert.equal(context.nodePath,process.execPath);
  const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>name.toLowerCase()!=='path'));env.PATH=path.join(process.env.SystemRoot,'System32');
  const powershell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const result=execFileSync(powershell,['-NoProfile','-NonInteractive','-Command',"if (Get-Command node -ErrorAction SilentlyContinue) { throw 'Node unexpectedly exists in test PATH' }; "+command],{cwd:f.workspace,env,encoding:'utf8',windowsHide:true});
  const selected=JSON.parse(result.trim());assert.equal(selected.status,'selected');assert.equal(selected.source,'local');assert(fs.existsSync(selected.path));
});
test('the companion skill is injected into an existing QQ conversation on each new turn',async t=>{
  const f=fixture(t),calls=[],rpc=new EventEmitter();rpc.reply=()=>{};rpc.call=async(method,params)=>{calls.push({method,params});return method.startsWith('thread/')?{thread:{id:'existing'}}:{turn:{id:'turn-'+calls.length}};};
  const skill=installReactionSkill({home:path.join(f.root,'home'),workspace:f.workspace,allowedRoots:[f.workspace],libraryRoot:f.libraryRoot});
  const config={ownerOpenId:'A',workspace:f.workspace,allowedRoots:[f.workspace],allowedGroups:[],reactionSkillPath:skill.skillPath,reactionLibraryRoot:skill.libraryRoot};
  const bridge=new Bridge(config,rpc,async()=>{},()=>{},path.join(f.workspace,'sessions.json'));
  const event={id:'one',user:'A',chat:'A',group:false,text:'今天终于搞定了，开心'};
  bridge.sessions.set(bridge.key(event),{threadId:'existing',cwd:f.workspace,active:false,loaded:false,status:'空闲',last:'',turns:0});await bridge.handle(event);
  const turn=calls.find(call=>call.method==='turn/start');assert(turn.params.input.some(item=>item.type==='skill'&&item.name==='qq-reactions'&&item.path===skill.skillPath));
  const thread=calls.find(call=>call.method==='thread/resume'||call.method==='thread/start');assert.deepEqual(thread.params.config.sandbox_workspace_write.writable_roots,[f.workspace,f.libraryRoot]);
  assert.equal(thread.method,'thread/resume');
});
