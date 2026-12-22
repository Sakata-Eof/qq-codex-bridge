import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { installHumanizerSkill,humanizerInstructions } from '../src/core/humanizer.mjs';
import { humanizerSkillDirectory } from '../src/paths.mjs';
import { Bridge } from '../src/core/bridge.mjs';
import { Accounts } from '../src/core/accounts.mjs';
import { CodexRPC } from '../src/core/codex.mjs';

function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'qq-humanizer-'));
  t.after(()=>{assert.equal(path.dirname(root),fs.realpathSync(os.tmpdir()));assert(path.basename(root).startsWith('qq-humanizer-'));fs.rmSync(root,{recursive:true,force:true});});
  return root;
}

test('humanizer installs separate account copies, retains license and refreshes only managed files',t=>{
  const root=fixture(t),homeA=path.join(root,'A'),homeB=path.join(root,'B');
  const a=installHumanizerSkill(homeA),b=installHumanizerSkill(homeB);
  const source=fs.readFileSync(path.join(humanizerSkillDirectory,'SKILL.md'),'utf8');
  assert.notEqual(a,b);assert.equal(fs.readFileSync(a,'utf8'),source);assert.equal(fs.readFileSync(b,'utf8'),source);
  assert.match(fs.readFileSync(path.join(path.dirname(a),'LICENSE'),'utf8'),/MIT License/);
  assert.match(fs.readFileSync(path.join(path.dirname(a),'UPSTREAM.md'),'utf8'),/f4518a8eab97b8bfebc66a89d34320a89bef6930/);
  fs.writeFileSync(a,'stale');fs.writeFileSync(path.join(homeA,'private-memory.json'),'keep');
  installHumanizerSkill(homeA);
  assert.equal(fs.readFileSync(a,'utf8'),source);assert.equal(fs.readFileSync(path.join(homeA,'private-memory.json'),'utf8'),'keep');
  assert.equal(fs.readFileSync(b,'utf8'),source);
});

test('Accounts installs humanizer by default and passes the account-local path to Bridge',async t=>{
  const root=fixture(t),original=path.join(root,'desktop');fs.mkdirSync(original);
  t.mock.method(CodexRPC.prototype,'start',async function(){this.child={exitCode:null,killed:false};return this;});
  t.mock.method(CodexRPC.prototype,'call',async()=>({config:{}}));
  t.mock.method(CodexRPC.prototype,'stop',()=>{});
  const previous=process.env.CODEX_HOME;process.env.CODEX_HOME=original;
  t.after(()=>{if(previous===undefined)delete process.env.CODEX_HOME;else process.env.CODEX_HOME=previous;});
  const users=['A','B'].map(id=>{const workspace=path.join(root,id);fs.mkdirSync(workspace);return {id,workspace,allowedRoots:[workspace]};});
  const accounts=new Accounts({appId:'synthetic',users,reactionLibraryRoot:path.join(root,'library')},{},path.join(root,'runtime'),()=>{},()=>{});
  t.after(()=>accounts.stop());
  const a=await accounts.get(users[0]),b=await accounts.get(users[1]);
  assert.notEqual(a.bridge.config.humanizerSkillPath,b.bridge.config.humanizerSkillPath);
  for(const instance of [a,b]){
    assert.equal(instance.bridge.config.humanizerSkillPath,path.join(instance.rpc.extraEnv.CODEX_HOME,'skills','humanizer-zh','SKILL.md'));
    assert(fs.existsSync(instance.bridge.config.humanizerSkillPath));
    assert.equal(instance.memoryReview.skillPath.includes('humanizer-zh'),false);
  }
  assert.equal(fs.existsSync(path.join(original,'skills','humanizer-zh')),false);
});

for(const resumed of [false,true])test(`humanizer is explicitly loaded on every QQ turn (${resumed?'resumed':'new'} conversation)`,async t=>{
  const root=fixture(t),calls=[],rpc=new EventEmitter();rpc.reply=()=>{};
  rpc.call=async(method,params)=>{calls.push({method,params});return method.startsWith('thread/')?{thread:{id:'thread-A'}}:{turn:{id:'turn-'+calls.length}};};
  const skillPath=installHumanizerSkill(path.join(root,'home'));
  const bridge=new Bridge({ownerOpenId:'A',workspace:root,allowedRoots:[root],allowedGroups:[],humanizerSkillPath:skillPath},rpc,async()=>{},()=>{},path.join(root,'sessions.json'));
  const event={id:'one',user:'A',chat:'A',group:false,text:'帮我算一下 37 加 58'};
  if(resumed)bridge.sessions.set(bridge.key(event),{threadId:'thread-A',cwd:root,active:false,loaded:false,status:'空闲',last:'',turns:0});
  await bridge.handle(event);
  const thread=calls.find(call=>call.method.startsWith('thread/'));assert.equal(thread.method,resumed?'thread/resume':'thread/start');
  assert(thread.params.developerInstructions.includes(humanizerInstructions));
  const session=bridge.sessions.get(bridge.key(event));
  rpc.emit('notification',{method:'turn/completed',params:{threadId:session.threadId,turn:{id:session.turnId,status:'completed'}}});
  if(session.deliveryPromise)await session.deliveryPromise;
  await bridge.handle({...event,id:'two',text:'那再加 5 呢'});
  const turns=calls.filter(call=>call.method==='turn/start');assert.equal(turns.length,2);
  for(const turn of turns)assert.deepEqual(turn.params.input.filter(item=>item.type==='skill'),[{type:'skill',name:'humanizer-zh',path:skillPath}]);
});
