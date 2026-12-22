import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { CodexRPC } from './codex.mjs';
import { Bridge } from './bridge.mjs';
import { Media } from '../media/processor.mjs';
import { Memory } from './memory.mjs';
import { Models } from './models.mjs';
import { MessageBatches } from './message-batches.mjs';
import { memorySkillFile } from '../paths.mjs';
import { MemoryReview } from './memory-review.mjs';
import { installReactionSkill } from './reaction-skill.mjs';
import { installHumanizerSkill } from './humanizer.mjs';
import { installRuntimeTools } from './runtime-environment.mjs';
import { Persona } from './persona.mjs';
import {logDiagnostic,taskFields} from './diagnostics.mjs';
export class Accounts {
  constructor(config,qq,runtime,persist,log,history=null,tasks=null){this.config=config;this.qq=qq;this.runtime=runtime;this.persist=persist;this.log=log;this.history=history;this.tasks=tasks;this.taskTrackingError=new Map();this.instances=new Map();this.starting=new Map();}
  taskEvent(user,e,details){
    if(!this.tasks)return;
    try{const task=this.tasks.ensure(user.id,e);const id=typeof task==='string'?task:task.id;this.tasks.record(user.id,id,details);return id;}
    catch(error){
      if(!this.taskTrackingError.has(user.id))logDiagnostic(this.log,'桥接任务异常',{...taskFields(e),stage:'task_tracking',reason:'task_event_write_failed'},error);
      this.taskTrackingError.set(user.id,true);
    }
  }
  taskSummary(user,e){try{const summary=this.tasks?.summary(user.id,{chat:e.chat,group:e.group})||'';return summary+(this.taskTrackingError.has(user.id)?'\n任务阶段记录不完整；执行未受影响。':'');}catch{this.taskTrackingError.set(user.id,true);return '任务诊断暂不可用';}}
  userKey(id){return crypto.createHash('sha256').update(this.config.appId+':'+id).digest('hex').slice(0,24);}
  memory(user){return new Memory(path.join(this.runtime,'global-memory.json'),path.join(this.runtime,'users',this.userKey(user.id),'private-memory.json'));}
  persona(user){return new Persona(path.join(this.runtime,'users',this.userKey(user.id),'persona.md'));}
  async get(user){
    if(this.instances.has(user.id)){const existing=this.instances.get(user.id);if(existing.rpc.child?.exitCode===null&&!existing.rpc.child.killed)return existing;existing.memoryReview?.stop();this.instances.delete(user.id);}
    if(this.starting.has(user.id))return this.starting.get(user.id);
    const promise=(async()=>{
      const stateDir=path.join(this.runtime,'users',this.userKey(user.id));fs.mkdirSync(stateDir,{recursive:true});
      const home=path.join(stateDir,'codex-home');fs.mkdirSync(home,{recursive:true});
      const original=process.env.CODEX_HOME||path.join(os.homedir(),'.codex');
      for(const file of ['auth.json','config.toml','AGENTS.md']){const source=path.join(original,file),target=path.join(home,file);if(fs.existsSync(source)&&(!fs.existsSync(target)||file==='auth.json'))fs.copyFileSync(source,target);}
      const memorySkillPath=path.join(home,'skills','qq-memory-learning','SKILL.md');fs.mkdirSync(path.dirname(memorySkillPath),{recursive:true});fs.copyFileSync(memorySkillFile,memorySkillPath);
      const reactions=installReactionSkill({home,workspace:user.workspace,allowedRoots:user.allowedRoots,libraryRoot:this.config.reactionLibraryRoot,reactionClient:this.reactions?.client(user)});
      const humanizerSkillPath=installHumanizerSkill(home);
      const runtimeTooling=this.runtimeTools&&this.runtimeEnvironment?installRuntimeTools({home,workspace:user.workspace,allowedRoots:user.allowedRoots,diagnostics:this.runtimeTools,environment:this.runtimeEnvironment}):null;
      // Migrate only this account's already-recorded thread, never other desktop or QQ histories.
      const sessionFile=path.join(stateDir,'sessions.json'),legacy=path.join(original,'sessions');
      if(fs.existsSync(sessionFile)&&fs.existsSync(legacy)){
        const ids=Object.values(JSON.parse(fs.readFileSync(sessionFile,'utf8'))).map(s=>s.threadId).filter(Boolean);
        for(const relative of fs.readdirSync(legacy,{recursive:true})){if(!ids.some(id=>relative.endsWith(id+'.jsonl')))continue;const target=path.join(home,'sessions',relative);if(!fs.existsSync(target)){fs.mkdirSync(path.dirname(target),{recursive:true});fs.copyFileSync(path.join(legacy,relative),target);}}
      }
      const rpc=new CodexRPC(this.config.codexBinary,{CODEX_HOME:home},{log:this.log,scope:'account'});await rpc.start();
      const userConfig={...this.config,ownerOpenId:user.id,codexHome:home,memorySkillPath,reactionSkillPath:reactions.skillPath,humanizerSkillPath,reactionLibraryRoot:reactions.libraryRoot,runtimeTools:this.runtimeTools,runtimeInstructions:runtimeTooling?.instructions,workspace:user.workspace,allowedRoots:user.allowedRoots,allowedGroups:user.allowedGroups||[]};
      this.history?.importCodex(user.id);
      const media=new Media(this.config,this.qq);media.onMedia=(e,files,text)=>this.history?.record(user.id,{kind:'assets',messageId:e.id,threadId:e.historyThreadId,files,text});
      const bridge=new Bridge(userConfig,rpc,(e,text,buttons,options)=>buttons?.length?this.qq.sendButtons(e,text,buttons,options):this.qq.send(e,text,options),this.persist,path.join(stateDir,'sessions.json'),this.log,media,this.memory(user));
      bridge.createReplyStream=e=>this.qq.createReplyStream?.(e);
      bridge.readPersona=()=>this.persona(user).snapshot();
      if(this.reactions)bridge.reactionTool=input=>this.reactions.invoke(user,input);
      bridge.onTaskEvent=(e,details)=>this.taskEvent(user,e,details);bridge.taskSummary=e=>this.taskSummary(user,e);
      const batches=new MessageBatches({delayMs:this.config.messageMergeMs??3000,maxWaitMs:10000,handle:async e=>{try{return await bridge.handle(e);}finally{setImmediate(()=>bridge.flushMemoryReview());}},onError:async(e,err)=>{
        logDiagnostic(this.log,'桥接任务异常',{...taskFields(e),stage:'batch_handler',reason:'handler_failed'},err);
        this.history?.record(user.id,{kind:'error',messageId:e.id,threadId:e.historyThreadId,text:err.message});
        await bridge.say(e,`消息处理失败：${err.message}`);
      },observer:bridge.onTaskEvent});
      bridge.pendingFor=e=>batches.pendingFor(e);bridge.cancelPending=e=>batches.cancel(e);
      rpc.on('offline',()=>batches.cancelAll());
      bridge.onResult=(e,result)=>this.history?.record(user.id,{kind:result.status==='failed'?'error':'result',messageId:e.id,...result});
      const models=new Models(rpc,user,this.persist,()=>bridge.memoryReview?.busy||batches.busy()||bridge.inputTasks>0||bridge.mediaTransfers>0||[...bridge.sessions.values()].some(s=>s.active||s.busy||s.delivering));
      try{await models.init();}catch(err){rpc.stop();throw err;}bridge.models=models;
      const memoryReview=new MemoryReview({rpc,memory:bridge.memory,cwd:user.workspace,skillPath:memorySkillPath,modelParams:()=>models.params(),isIdle:()=>this.idle(user),log:this.log});bridge.memoryReview=memoryReview;
      bridge.onSession=(e,s)=>{for(const source of e.sourceEvents||[e]){source.historyThreadId=s.threadId;this.history?.bindMessage(user.id,source.id,s.threadId,e.text.replace(/^\/codex\s+/,'')||e.attachments?.[0]?.filename||'多模态对话');}};
      const seenFile=path.join(stateDir,'seen.json');if(fs.existsSync(seenFile))bridge.seen=new Map(JSON.parse(fs.readFileSync(seenFile,'utf8')));
      bridge.persistSeen=seen=>{fs.writeFileSync(seenFile+'.tmp',JSON.stringify([...seen]),{mode:0o600});fs.renameSync(seenFile+'.tmp',seenFile);};
      const instance={rpc,bridge,user,models,batches,memoryReview};this.instances.set(user.id,instance);return instance;
    })();
    this.starting.set(user.id,promise);try{return await promise;}finally{this.starting.delete(user.id);}
  }
  async handle(e){
    let user=this.config.users.find(u=>u.id===e.user);
    if(!user){
      if(e.group||!e.text.startsWith('/pair '))return;
      const pin=e.text.slice(6).trim();
      const code=this.config.pairingCodes.find(p=>{const a=Buffer.from(pin),b=Buffer.from(p.pin);return p.expires>Date.now()&&a.length===b.length&&crypto.timingSafeEqual(a,b);});
      if(!code)return;if(this.config.users.length>=20)throw new Error('授权账号上限为 20');
      const workspace=path.join(this.config.usersRoot,this.userKey(e.user));fs.mkdirSync(workspace,{recursive:true,mode:0o700});
      user={id:e.user,label:code.label,workspace,allowedRoots:[workspace],allowedGroups:[]};this.config.users.push(user);this.config.pairingCodes=this.config.pairingCodes.filter(p=>p!==code);this.persist();
      await this.qq.send(e,'已绑定独立账号。直接发送文字、图片、语音、视频或文件即可使用。/help 查看指令。');return;
    }
    if(e.group&&!(user.allowedGroups||[]).includes(e.chat))return;
    e.receivedAt=Date.now();
    if(this.history&&!this.history.hasInbound(user.id,e.id))this.history.record(user.id,{kind:'inbound',messageId:e.id,text:e.text,chat:e.chat,group:e.group,attachments:(e.attachments||[]).map(a=>({filename:a.filename||'',type:a.content_type||'',size:a.size||0,host:a.url?new URL(a.url.startsWith('//')?'https:'+a.url:a.url).hostname:''}))});
    let instance;
    try{instance=await this.get(user);}
    catch(err){
      if(!e.text.startsWith('/')||e.text.startsWith('/codex ')){
        this.taskEvent(user,e,{stage:'received'});
        e.taskId=this.taskEvent(user,e,{stage:'failed',code:'initialization_failed',executionStatus:'failed',deliveryStatus:'not_required'});
      }
      logDiagnostic(this.log,'桥接任务异常',{...taskFields(e),stage:'account_init',reason:'initialization_failed'},err);
      throw err;
    }
    const {bridge,batches}=instance;e.historyThreadId=bridge.sessions.get(bridge.key(e))?.threadId;
    if(e.historyThreadId)this.history?.bindMessage(user.id,e.id,e.historyThreadId);
    if(bridge.hasSeen(e))return;
    if(batches&&(!e.text.startsWith('/')||e.text.startsWith('/codex ')))await batches.push(e);
    else await bridge.handle(e);
  }
  busy(){return Boolean(this.reactions?.busy())||this.starting.size>0||[...this.instances.values()].some(x=>x.memoryReview?.busy||x.batches?.busy()||x.models?.changing||x.bridge.inputTasks>0||x.bridge.mediaTransfers>0||[...x.bridge.sessions.values()].some(s=>s.active||s.busy||s.delivering));}
  idle(user){const instance=this.instances.get(user.id);return !this.starting.has(user.id)&&(!instance||!instance.models?.changing&&!instance.batches?.busy()&&instance.bridge.inputTasks===0&&instance.bridge.mediaTransfers===0&&![...instance.bridge.sessions.values()].some(s=>s.active||s.busy||s.delivering));}
  status(){return this.config.users.map(user=>{const instance=this.instances.get(user.id);return {id:user.id,label:user.label,workspace:user.workspace,model:instance?.models.current()||{model:user.model||null,effort:user.reasoningEffort||null,inherited:!user.model},process:instance?.rpc.child?.pid||null,sessions:instance?[...instance.bridge.sessions.values()].map(s=>({cwd:s.cwd,threadId:s.threadId,status:s.status,running:Boolean(s.active&&!s.waiting),last:s.last,model:s.model,effort:s.effort})):[]};});}
  stop(){for(const x of this.instances.values()){x.batches?.cancelAll();x.memoryReview?.stop();x.rpc.stop();}}
}
