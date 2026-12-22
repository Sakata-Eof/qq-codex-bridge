import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { Accounts } from '../src/core/accounts.mjs';
import { Bridge } from '../src/core/bridge.mjs';
import { defaultPersona,personaLimit } from '../src/core/persona.mjs';
import { installReactionSkill,reactionInstructions } from '../src/core/reaction-skill.mjs';
import { reactionSkillDirectory } from '../src/paths.mjs';
import { createPersonaRoutes } from '../src/http/persona-routes.mjs';
import { authorizeUI } from '../src/http/auth.mjs';
import { readJSONBody as body } from '../src/http/json-body.mjs';

function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'qq-persona-'));
  const config={appId:'persona-test',users:['A','B'].map(id=>({id,workspace:path.join(root,id),allowedRoots:[path.join(root,id)]}))};
  for(const user of config.users)fs.mkdirSync(user.workspace);
  const accounts=new Accounts(config,{},path.join(root,'runtime'),()=>{},()=>{});
  accounts.get=()=>{throw new Error('Persona reads must not start Codex');};
  t.after(()=>{assert.equal(path.dirname(root),fs.realpathSync(os.tmpdir()));assert(path.basename(root).startsWith('qq-persona-'));fs.rmSync(root,{recursive:true,force:true});});
  return {root,config,accounts};
}
async function httpFixture(t){
  const f=fixture(t),secret='synthetic-persona-secret';let base,routes;
  const respond=(res,code,data)=>{res.writeHead(code,{'Content-Type':'application/json'});res.end(JSON.stringify(data));};
  const server=http.createServer(async(req,res)=>{
    if(req.headers.host!==new URL(base).host||req.headers.origin&&req.headers.origin!==base||!authorizeUI(req,secret,base))return respond(res,403,{error:'Denied'});
    if(!await routes(req,res))respond(res,404,{error:'Not found'});
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));base=`http://127.0.0.1:${server.address().port}`;
  routes=createPersonaRoutes({...f,base,respond,body});
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  const request=async(url,input,headers={Authorization:'Bearer '+secret},method=input===undefined?'GET':'POST')=>{
    const response=await fetch(base+url,{method,headers,body:input===undefined?undefined:JSON.stringify(input)});
    return {status:response.status,...await response.json()};
  };
  return {...f,request};
}
test('persona HTTP is authenticated, account-scoped and persists outside generated skills',async t=>{
  const f=await httpFixture(t),a=f.accounts.persona(f.config.users[0]),b=f.accounts.persona(f.config.users[1]);
  const template=fs.readFileSync(path.join(reactionSkillDirectory,'SKILL.md'),'utf8');
  assert.equal((await f.request('/api/persona?user=A',undefined,{})).status,403);
  assert.equal((await f.request('/api/persona',{user:'A',markdown:'denied'},{})).status,403);
  assert.equal((await f.request('/api/persona?user=A',undefined,{Authorization:'Bearer synthetic-persona-secret',Origin:'https://foreign.example'})).status,403);
  assert.equal(fs.existsSync(path.dirname(a.file)),false);
  const initial=await f.request('/api/persona?user=A');
  assert.equal(initial.status,200);assert.equal(initial.custom,false);assert.equal(initial.markdown,defaultPersona());assert.match(initial.markdown,/怎么相处/);assert.doesNotMatch(initial.markdown,/REACTION_EXAMPLES/);
  const markdown='# 温柔的讲解者\n\n按需要详细解释。$& <script>alert(1)</script>\n';
  const saved=await f.request('/api/persona',{user:'A',revision:initial.revision,markdown});
  assert.equal(saved.status,200);assert.equal(saved.ok,true);assert.equal(saved.custom,true);assert.equal(saved.markdown,markdown);
  assert.equal(b.snapshot().markdown,defaultPersona());assert.equal(fs.existsSync(b.file),false);assert.equal(f.accounts.instances.size,0);
  const restarted=new Accounts(f.config,{},f.accounts.runtime,()=>{},()=>{});
  assert.equal(restarted.persona(f.config.users[0]).snapshot().markdown,markdown);
  const options={home:path.join(f.root,'home'),workspace:f.config.users[0].workspace,allowedRoots:f.config.users[0].allowedRoots,libraryRoot:path.join(f.root,'library')};
  const skill=installReactionSkill(options),installed=fs.readFileSync(skill.skillPath,'utf8');
  assert(!installed.includes(markdown));assert(!installed.includes(defaultPersona().trim()));assert.match(installed,/## 本地优先选图/);assert.match(installed,/共享表情不代表聊天/);
  a.change({revision:a.snapshot().revision,markdown:'# 另一个角色\n只说短句。'});installReactionSkill(options);
  assert.equal(fs.readFileSync(skill.skillPath,'utf8'),installed);
  assert.equal(fs.readFileSync(path.join(reactionSkillDirectory,'SKILL.md'),'utf8'),template);
});
test('persona rejects ambiguous accounts, invalid Markdown and stale writes without clobbering data',async t=>{
  const f=await httpFixture(t),initial=await f.request('/api/persona?user=A');
  for(const query of ['','?user=unknown','?user=A&user=B','?user=..%2Fglobal'])assert.equal((await f.request('/api/persona'+query)).status,400);
  for(const input of [null,[],{}, {user:'missing'}, ...[null,5,'','  ','a'.repeat(personaLimit+1),'bad\0text'].map(markdown=>({user:'A',revision:initial.revision,markdown}))])assert.equal((await f.request('/api/persona',input)).status,400);
  assert.equal((await f.request('/api/persona?user=A',undefined,undefined,'PUT')).status,405);
  const large='# 人格\n'+'中'.repeat(personaLimit-5);
  const full=await f.request('/api/persona',{user:'A',revision:initial.revision,markdown:large});
  assert.equal(full.status,200);assert.equal(full.markdown,large);
  const writes=await Promise.all(['# 第一个页面','# 另一个页面'].map(markdown=>f.request('/api/persona',{user:'A',revision:full.revision,markdown})));
  assert.deepEqual(writes.map(result=>result.status).sort(),[200,409]);
  const saved=writes.find(result=>result.status===200);
  assert.equal((await f.request('/api/persona',{user:'A',revision:full.revision,markdown:'stale'})).status,409);
  assert.equal((await f.request('/api/persona?user=A')).markdown,saved.markdown);
});
test('persona changes refresh an existing thread next turn while retaining its ID and other skills',async t=>{
  const f=fixture(t),user=f.config.users[0],store=f.accounts.persona(user),calls=[],rpc=new EventEmitter();
  rpc.reply=()=>{};rpc.call=async(method,params)=>{calls.push({method,params});return method.startsWith('thread/')?{thread:{id:'existing'}}:{turn:{id:'turn-'+calls.length}};};
  const bridge=new Bridge({ownerOpenId:'A',workspace:user.workspace,allowedRoots:user.allowedRoots,reactionSkillPath:'synthetic-companion',humanizerSkillPath:'synthetic-humanizer'},rpc,async()=>{},()=>{},path.join(f.root,'sessions.json'));
  bridge.readPersona=()=>store.snapshot();
  const s={threadId:'existing',cwd:user.workspace,loaded:false,active:false,status:'空闲',turns:0},e={id:'one',user:'A',chat:'A',group:false,text:'你好'};
  await bridge.startInput(e,s,[{type:'text',text:e.text}]);
  const before=calls.filter(call=>call.method==='turn/start')[0];
  const initialInstructions=before.params.additionalContext['qq-persona'].value;
  assert.equal(initialInstructions.split(defaultPersona()).length-1,1);
  assert(!before.params.input.some(item=>item.text?.includes(defaultPersona())));
  assert.equal(calls.find(call=>call.method==='thread/resume').params.threadId,'existing');
  const custom='# 新人格\n逐步详细地解释问题。';store.change({revision:store.snapshot().revision,markdown:custom});
  assert(!before.params.input.some(item=>item.text?.includes(custom)));s.active=false;
  await bridge.startInput({...e,id:'two'},s,[{type:'text',text:'再问一次'}]);
  const after=calls.filter(call=>call.method==='turn/start').at(-1);
  const updatedInstructions=after.params.additionalContext['qq-persona'].value;
  assert.equal(updatedInstructions.split(custom).length-1,1);assert(!updatedInstructions.includes(defaultPersona()));
  assert(!after.params.input.some(item=>item.text?.includes(custom)));
  assert(after.params.input.some(item=>item.type==='skill'&&item.name==='humanizer-zh'));
  assert.equal(calls.filter(call=>call.method==='thread/resume').length,1);assert.equal(s.threadId,'existing');
  s.active=false;await bridge.startInput({...e,id:'three'},s,[{type:'text',text:'不再修改'}]);assert.equal(calls.filter(call=>call.method==='thread/resume').length,1);
  assert.deepEqual(calls.filter(call=>call.method==='turn/start').at(-1).params.additionalContext,after.params.additionalContext);
  assert.doesNotMatch(reactionInstructions,/默认只回复一句/);
});

test('QQ turns use one stable account-scoped application context for persona, never reaction skills or ordinary input',async t=>{
  const f=fixture(t),profiles=['# A\nPERSONA_ALPHA_A_ONLY','PERSONA_BETA_B_ONLY\n详细解释'],calls=[];
  for(const [index,user] of f.config.users.entries()){
    const store=f.accounts.persona(user);store.change({revision:store.snapshot().revision,markdown:profiles[index]});
    const rpc=new EventEmitter();rpc.reply=()=>{};rpc.call=async(method,params)=>{calls.push({account:index,method,params});return method==='thread/start'?{thread:{id:'thread-'+index}}:{turn:{id:'turn-'+index}};};
    const reactions=installReactionSkill({home:path.join(f.root,'home-'+index),workspace:user.workspace,allowedRoots:user.allowedRoots,libraryRoot:path.join(f.root,'library')});
    const bridge=new Bridge({ownerOpenId:user.id,workspace:user.workspace,allowedRoots:user.allowedRoots,reactionSkillPath:reactions.skillPath},rpc,async()=>{},()=>{},path.join(f.root,'session-'+index+'.json'));bridge.readPersona=()=>store.snapshot();
    const session={cwd:user.workspace,loaded:false,active:false,status:'空闲',turns:0};
    await bridge.startInput({id:'one',user:user.id,chat:user.id,group:false,text:'你好'},session,[{type:'text',text:'你好'}]);
    const turn=calls.find(call=>call.account===index&&call.method==='turn/start'),instructions=turn.params.additionalContext['qq-persona'].value;
    assert.equal(instructions.split(profiles[index]).length-1,1);assert(!instructions.includes(profiles[1-index]));
    assert.deepEqual(Object.keys(turn.params.additionalContext),['qq-persona']);assert.equal(turn.params.additionalContext['qq-persona'].kind,'application');
    assert(!JSON.stringify(turn.params.input).includes(profiles[index]));assert(!calls.find(call=>call.account===index&&call.method==='thread/start').params.developerInstructions.includes(profiles[index]));
    assert(!fs.readFileSync(reactions.skillPath,'utf8').includes(profiles[index]));
  }
});

test('reaction skill migration retires only the managed legacy entrypoint and preserves account persona and extra files',t=>{
  const f=fixture(t),user=f.config.users[0],home=path.join(f.root,'home'),legacy=path.join(home,'skills','qq-companion');fs.mkdirSync(legacy,{recursive:true});
  const store=f.accounts.persona(user);store.change({revision:store.snapshot().revision,markdown:'独立人格原样保留'});
  fs.writeFileSync(path.join(legacy,'SKILL.md'),'---\nname: qq-companion\n---\n旧人格');
  fs.writeFileSync(path.join(legacy,'context.json'),JSON.stringify({workspace:fs.realpathSync(user.workspace)}));
  fs.writeFileSync(path.join(legacy,'my-notes.txt'),'unmanaged');
  const options={home,workspace:user.workspace,allowedRoots:user.allowedRoots,libraryRoot:path.join(f.root,'library')},installed=installReactionSkill(options);
  assert.equal(fs.existsSync(path.join(legacy,'SKILL.md')),false);assert.equal(path.basename(path.dirname(installed.skillPath)),'qq-reactions');
  assert.equal(fs.readFileSync(path.join(legacy,'my-notes.txt'),'utf8'),'unmanaged');assert.equal(store.snapshot().markdown,'独立人格原样保留');
  fs.writeFileSync(path.join(legacy,'SKILL.md'),'---\nname: my-own-skill\n---\n私有技能');
  installReactionSkill(options);assert(fs.existsSync(path.join(legacy,'SKILL.md')));
});

test('saving persona during an active turn leaves supplements alone and updates the next new turn',async t=>{
  const f=fixture(t),user=f.config.users[0],store=f.accounts.persona(user),calls=[],rpc=new EventEmitter();rpc.reply=()=>{};
  rpc.call=async(method,params)=>{calls.push({method,params});return method==='thread/start'?{thread:{id:'same-thread'}}:method==='turn/steer'?{turnId:params.expectedTurnId}:{turn:{id:'turn-'+calls.length}};};
  const bridge=new Bridge({ownerOpenId:user.id,workspace:user.workspace,allowedRoots:user.allowedRoots},rpc,async()=>{},()=>{},path.join(f.root,'sessions.json'));bridge.readPersona=()=>store.snapshot();
  store.change({revision:store.snapshot().revision,markdown:'PERSONA_ACTIVE_ALPHA'});
  const event={id:'one',user:user.id,chat:user.id,group:false,text:'开始任务'};await bridge.handle(event);
  store.change({revision:store.snapshot().revision,markdown:'PERSONA_NEXT_BETA'});await bridge.handle({...event,id:'supplement',text:'补充一点'});
  const steer=calls.find(call=>call.method==='turn/steer');assert(steer);assert.equal(steer.params.additionalContext,undefined);assert(!JSON.stringify(steer.params.input).includes('PERSONA_NEXT_BETA'));
  const session=bridge.sessions.get(bridge.key(event));rpc.emit('notification',{method:'turn/completed',params:{threadId:session.threadId,turn:{id:session.turnId,status:'completed'}}});if(session.deliveryPromise)await session.deliveryPromise;
  await bridge.handle({...event,id:'two',text:'下一轮任务'});
  const after=calls.filter(call=>call.method==='turn/start').at(-1);assert(after.params.additionalContext['qq-persona'].value.includes('PERSONA_NEXT_BETA'));
  assert.equal(calls.filter(call=>call.method==='thread/start').length,1);assert.equal(calls.filter(call=>call.method==='thread/resume').length,0);
});

test('legacy reaction migration cannot delete an entrypoint through a directory junction',t=>{
  const f=fixture(t),user=f.config.users[0],home=path.join(f.root,'home'),foreign=path.join(f.root,'foreign-skill');
  fs.mkdirSync(path.join(home,'skills'),{recursive:true});fs.mkdirSync(foreign);
  const content='---\nname: qq-companion\n---\nkeep outside account';fs.writeFileSync(path.join(foreign,'SKILL.md'),content);
  fs.writeFileSync(path.join(foreign,'context.json'),JSON.stringify({workspace:fs.realpathSync(user.workspace)}));
  fs.symlinkSync(foreign,path.join(home,'skills','qq-companion'),process.platform==='win32'?'junction':'dir');
  installReactionSkill({home,workspace:user.workspace,allowedRoots:user.allowedRoots,libraryRoot:path.join(f.root,'library')});
  assert.equal(fs.readFileSync(path.join(foreign,'SKILL.md'),'utf8'),content);
});

test('failed turn submission does not confirm persona revision or replay the task',async t=>{
  const f=fixture(t),user=f.config.users[0],calls=[],rpc=new EventEmitter();rpc.reply=()=>{};
  rpc.call=async(method,params)=>{calls.push({method,params});if(method==='thread/resume')return {thread:{id:'existing'}};const error=new Error('synthetic rejected start');error.definite=true;throw error;};
  const bridge=new Bridge({ownerOpenId:user.id,workspace:user.workspace,allowedRoots:user.allowedRoots},rpc,async()=>{},()=>{},path.join(f.root,'sessions.json'));bridge.readPersona=()=>({markdown:'NEW_PERSONA',revision:'new'});
  const session={threadId:'existing',cwd:user.workspace,loaded:false,active:false,status:'空闲',turns:0,personaRevision:'previous'};
  await bridge.startInput({id:'one',user:user.id,chat:user.id,group:false,text:'任务'},session,[{type:'text',text:'任务'}]);
  assert.equal(session.personaRevision,'previous');assert.equal(calls.filter(call=>call.method==='turn/start').length,1);
});
