import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { projectRoot, runtimeDir, publicDir, defaultUsersRoot, verificationDir,defaultReactionLibraryDir } from './paths.mjs';
import { execFileSync } from 'node:child_process';
import { CodexRPC } from './core/codex.mjs';
import {logDiagnostic,taskFields} from './core/diagnostics.mjs';
import { prepareRuntimeEnvironment,applyRuntimeEnvironment } from './core/runtime-environment.mjs';
import { Accounts } from './core/accounts.mjs';
import { QQ } from './qq/client.mjs';
import { Memory } from './core/memory.mjs';
import { MemorySleepScheduler } from './core/memory-sleep.mjs';
import { History } from './history/store.mjs';
import { TaskStore } from './history/task-store.mjs';
import { createHistoryRoutes } from './http/history-routes.mjs';
import { readJSONBody as body } from './http/json-body.mjs';
import { createTaskRoutes } from './http/task-routes.mjs';
import { createMemoryRoutes } from './http/memory-routes.mjs';
import { createPersonaRoutes } from './http/persona-routes.mjs';
import { syncCommands, syncQuickMenu } from './qq/commands.mjs';
import { authorizeUI, browserCookie } from './http/auth.mjs';
import { ReleaseNotifications } from './ops/release-notifications.mjs';
import {LOG_RETENTION_DAY_MS,pruneRuntimeLogs} from './ops/log-retention.mjs';
import { ReactionBroker,reactionJSON } from './media/reaction-broker.mjs';
const dir=projectRoot,runtime=runtimeDir;fs.mkdirSync(runtime,{recursive:true,mode:0o700});
const logs=[];
function log(text){const line=`${new Date().toISOString()} ${text}`;logs.push(line);if(logs.length>50)logs.shift();fs.appendFileSync(path.join(runtime,'service.log'),line+'\n');console.log(line);}
let serverBound=false;
process.on('uncaughtExceptionMonitor',(error,origin)=>{
  logDiagnostic(log,'桥接服务诊断',{event:'fatal_error',stage:serverBound?'runtime':'startup',origin,servicePid:process.pid},error);
});
const configFile=path.join(runtime,'config.json');
const defaults={appId:'',clientSecret:'',users:[],pairingCodes:[],usersRoot:defaultUsersRoot,sandbox:false,qqProxy:'',codexBinary:'codex',adminToken:crypto.randomBytes(32).toString('hex'),python:'python',whisperModel:'',ffmpeg:'ffmpeg',ffprobe:'ffprobe',bridgeDir:dir};
const config=fs.existsSync(configFile)?{...defaults,...JSON.parse(fs.readFileSync(configFile,'utf8'))}:defaults;
const host='127.0.0.1',port=Number(process.env.QQ_CODEX_PORT||17329),base=`http://${host}:${port}`;
config.rotationTurns ||= 40;config.idleHours ||= 6;
const runtimeEnvironment=prepareRuntimeEnvironment(config,{runtime});
Object.assign(config,runtimeEnvironment.configuration);applyRuntimeEnvironment(runtimeEnvironment.environment);
function persist(){fs.writeFileSync(configFile+'.tmp',JSON.stringify({...config,...runtimeEnvironment.configuredCommands},null,2),{mode:0o600});fs.renameSync(configFile+'.tmp',configFile);}
persist();
if(process.platform==='win32'){
  const identity=execFileSync('whoami',[],{encoding:'utf8',windowsHide:true}).trim();
  execFileSync('icacls',[runtime,'/inheritance:r','/grant:r',`${identity}:(OI)(CI)F`,'SYSTEM:(OI)(CI)F'],{windowsHide:true,stdio:'ignore'});
}
function sweepServiceLog(){
  const report=pruneRuntimeLogs(runtime,'service',config.logRetentionDays);
  if(report.removedRecords||report.errors.length){
    logDiagnostic(log,'桥接服务诊断',{event:report.errors.length?'log_retention_failed':'log_retention_applied',...report});
  }
  setTimeout(sweepServiceLog,report.errors.length?3600000:LOG_RETENTION_DAY_MS).unref();
}
sweepServiceLog();
for(const [name,tool] of Object.entries(runtimeEnvironment.diagnostics.tools))if(!tool.available)log(`运行环境缺少 ${name}，请运行 node scripts/ops/check-environment.mjs 核对配置与安装`);
if(!runtimeEnvironment.diagnostics.fasterWhisper.available||!runtimeEnvironment.diagnostics.whisperModel.available)log('语音转写依赖未齐，请运行 Check-Environment.ps1 -Media 核对 Python 包和模型');
const qq=new QQ(config,log),history=new History(config,runtime),tasks=new TaskStore(history);
const recoveredTasks=tasks.recoverPending();
if(recoveredTasks)log(`重启后有 ${recoveredTasks} 个任务状态需要核实，未自动重新提交`);
const accounts=new Accounts(config,qq,runtime,persist,log,history,tasks);
accounts.runtimeTools=runtimeEnvironment.diagnostics;
accounts.runtimeEnvironment=runtimeEnvironment.environment;
const reactions=new ReactionBroker({users:()=>config.users,libraryRoot:()=>config.reactionLibraryRoot||defaultReactionLibraryDir,baseUrl:base});
accounts.reactions=reactions;
const releases=new ReleaseNotifications({file:path.join(runtime,'release-notifications.json'),users:()=>config.users,enabled:config.releaseNotificationsEnabled===true,
  send:(user,text)=>qq.sendAnnouncement(user,text),
  record:(user,entry)=>history.record(user.id,{kind:entry.status==='sent'?'outbound':'error',messageId:`release:${entry.releaseId}`,...entry})});
let draining=false,reconnecting=false;
const memorySleep=new MemorySleepScheduler({accounts,history,log,isAvailable:()=>!draining&&!reconnecting});
accounts.sleepStatus=user=>memorySleep.status(user);
for(const user of config.users)history.importCodex(user.id);
let commandsState={ok:false,message:'等待 QQ 连接'},commandsFlight;
async function synchronizeCommands(){
  if(commandsFlight)return commandsFlight;
  commandsFlight=(async()=>{try{const panel=await syncCommands(qq),quickMenu=await syncQuickMenu(qq);commandsState={...panel,quickMenu};fs.mkdirSync(verificationDir,{recursive:true});fs.writeFileSync(path.join(verificationDir,'verification-commands.json'),JSON.stringify(commandsState,null,2));log(`QQ 指令面板和快捷菜单已同步并回读验证：${commandsState.count} 项，${commandsState.action}`);return commandsState;}catch(err){commandsState={ok:false,message:err.message,time:new Date().toISOString()};logDiagnostic(log,'桥接服务诊断',{event:'qq_command_sync_failed'},err);throw err;}})();
  try{return await commandsFlight;}finally{commandsFlight=null;}
}
qq.on('ready',()=>{void synchronizeCommands().catch(()=>{});});
qq.on('announcementSent',({format})=>log(`发布通知已使用 ${format==='markdown'?'Markdown':'纯文本'} 格式发送`));
// Process-local totals for the authenticated console. No message payloads or IDs.
const traffic={received:0,sent:0};
qq.on('message',e=>{if(config.users.some(user=>user.id===e.user))traffic.received++;});
qq.on('sent',({event})=>{if(config.users.some(user=>user.id===event.user))traffic.sent++;});
qq.on('sent',({event,text,file,sequence,keyboard,format,renderedText})=>history.record(event.user,{kind:'outbound',messageId:event.id,threadId:event.historyThreadId,text,sequence,file,format,renderedText,buttons:keyboard?.content.rows.flatMap(row=>row.buttons.map(b=>b.render_data.label))}));
const globalMemory=new Memory(path.join(runtime,'global-memory.json'),path.join(runtime,'unused-private-memory.json'));
let codexState='正在检查';
async function checkCodex(){const rpc=new CodexRPC(config.codexBinary,{},{log,scope:'startup_probe'});try{await rpc.start();const r=await rpc.call('account/read',{refreshToken:false});codexState=r.account?'已登录；每个 QQ 账号独立启动 Codex 进程':'Codex 尚未登录';log(codexState);}catch(e){codexState=e.message;logDiagnostic(log,'桥接服务诊断',{event:'codex_probe_failed',workerPid:rpc.child?.pid},e);}finally{rpc.stop();}}
qq.on('message',e=>{void accounts.handle(e).catch(err=>{logDiagnostic(log,'桥接任务异常',{...taskFields(e),stage:'message_handler',reason:'handler_failed'},err);if(config.users.some(u=>u.id===e.user)){history.record(e.user,{kind:'error',messageId:e.id,threadId:e.historyThreadId,text:err.message});void qq.send(e,`任务处理失败：${err.message}`).catch(()=>{});}});});
const historyPanel=fs.readFileSync(path.join(publicDir,'history.html'),'utf8');
const html=Buffer.from(fs.readFileSync(path.join(publicDir,'setup.html'),'utf8').replace('<!-- HISTORY_WORKSPACE -->',historyPanel)),js=fs.readFileSync(path.join(publicDir,'setup.js'));
const historyJS=fs.readFileSync(path.join(publicDir,'history.js'));
const uiClient=fs.readFileSync(path.join(publicDir,'ui-client.js'));
const personaJS=fs.readFileSync(path.join(publicDir,'persona.js'));
function respond(res,code,data){res.writeHead(code,{'Content-Type':'application/json;charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data));}
function respondReaction(res,code,data){res.writeHead(code,{'Content-Type':'application/json;charset=utf-8','Cache-Control':'no-store'});res.end(reactionJSON(data));}
const historyRoutes=createHistoryRoutes({config,accounts,history,qq,base,respond,body});
const taskRoutes=createTaskRoutes({config,tasks,accounts,qq,base,respond});
const memoryRoutes=createMemoryRoutes({config,accounts,base,respond,body});
const personaRoutes=createPersonaRoutes({config,accounts,base,respond,body});
const server=http.createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  if(req.headers.host!==`${host}:${port}`||(req.headers.origin&&req.headers.origin!==base)){respond(res,403,{error:'仅允许本机访问'});return;}
  res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'unsafe-inline'; img-src 'self' blob:; media-src 'self' blob:; frame-ancestors 'none'; form-action 'self'");
  if(req.method==='GET'&&req.url==='/'){res.setHeader('Content-Type','text/html;charset=utf-8');res.end(html);return;}
  if(req.method==='GET'&&req.url==='/setup.js'){res.setHeader('Content-Type','text/javascript;charset=utf-8');res.end(js);return;}
  if(req.method==='GET'&&req.url==='/history'){res.setHeader('Content-Type','text/html;charset=utf-8');res.end(html);return;}
  if(req.method==='GET'&&req.url==='/history.js'){res.setHeader('Content-Type','text/javascript;charset=utf-8');res.end(historyJS);return;}
  if(req.method==='GET'&&req.url==='/ui-client.js'){res.setHeader('Content-Type','text/javascript;charset=utf-8');res.end(uiClient);return;}
  if(req.method==='GET'&&req.url==='/persona.js'){res.setHeader('Content-Type','text/javascript;charset=utf-8');res.end(personaJS);return;}
  if(req.method==='GET'&&req.url==='/health'){respond(res,200,{ok:true});return;}
  if(req.url==='/api/reactions'){
    if(draining||reconnecting){respondReaction(res,503,{error:'表情服务正在重新加载，请在后续任务使用'});return;}
    try{await reactions.handle(req,res,{respond:respondReaction,body});}catch{respondReaction(res,503,{error:'表情服务暂不可用'});}return;
  }
  if(!authorizeUI(req,config.adminToken,base)){respond(res,403,{error:'本机页面未登录或登录已失效，请打开 runtime/setup-url.txt 中的完整链接'});return;}
  try{
    if(req.url==='/api/session'&&['GET','POST'].includes(req.method)){if(req.method==='POST')res.setHeader('Set-Cookie',browserCookie(config.adminToken));respond(res,200,{ok:true});return;}
    if(req.method==='GET'&&req.url==='/api/environment'){respond(res,200,runtimeEnvironment.diagnostics);return;}
    if(req.method==='POST'&&req.url==='/api/releases'){
      if(draining)throw new Error('服务正在停机，未发送通知');
      const input=await body(req);if(!/^[a-zA-Z0-9._-]{1,80}$/.test(input.id||'')||typeof input.text!=='string'||!input.text.trim()||input.text.length>1400)throw new Error('通知需要稳定版本 id 和 1–1400 字的正文');
      const counts=await releases.broadcast(input);log(`发布通知完成：发送 ${counts.sent}，失败 ${counts.failed}，待核实 ${counts.unknown}，已跳过 ${counts.skipped}`);respond(res,200,{ok:true,...counts});return;
    }
    if(req.method==='GET'&&req.url.startsWith('/api/models?')){
      const user=config.users.find(x=>x.id===new URL(req.url,base).searchParams.get('user'));if(!user)throw new Error('账号不存在');const x=await accounts.get(user);respond(res,200,{current:x.models.current(),models:await x.models.list(true)});return;
    }
    if(req.method==='POST'&&req.url==='/api/model'){
      const input=await body(req),user=config.users.find(x=>x.id===input.user);if(!user)throw new Error('账号不存在');const x=await accounts.get(user);respond(res,200,{ok:true,current:await x.models.change(input.model,input.effort)});return;
    }
    if(req.method==='POST'&&req.url==='/api/commands/sync'){respond(res,200,await synchronizeCommands());return;}
    if(await taskRoutes(req,res))return;
    if(await memoryRoutes(req,res))return;
    if(await personaRoutes(req,res))return;
    if(await historyRoutes(req,res))return;
    if(req.method==='GET'&&req.url==='/api/status'){
      respond(res,200,{appId:config.appId,secretConfigured:Boolean(config.clientSecret),pairingCodes:config.pairingCodes.filter(p=>p.expires>Date.now()).map(p=>({label:p.label,command:`/pair ${p.pin}`})),sandbox:config.sandbox,qq:qq.state,codex:codexState,commands:commandsState,traffic,logs,users:accounts.status(),globalMemory:globalMemory.read(globalMemory.globalFile).map(x=>x.text).join('\n'),rotationTurns:config.rotationTurns,idleHours:config.idleHours,multimodal:'图片直接输入；语音 QQ ASR 或本地 whisper；视频抽样画面与音轨；文件读取与富媒体返回'});return;
    }
    if(req.method==='POST'&&req.url==='/api/config'){
      if(accounts.busy()||releases.busy())throw new Error('任务执行或发布通知中，暂不能更改配置');
      const input=await body(req);
      if(!/^\d+$/.test(input.appId||'')||input.appId==='1903912458')throw new Error('请填写新机器人的 AppID，勿使用 Hermes 现有 AppID');
      if(config.appId&&input.appId!==config.appId&&config.users.length)throw new Error('已有账号绑定，切换 AppID 前需要重建绑定配置');
      if(!input.clientSecret&&!config.clientSecret)throw new Error('需要 AppSecret／ClientSecret');
      await qq.stop();config.appId=input.appId;if(input.clientSecret)config.clientSecret=input.clientSecret;config.sandbox=Boolean(input.sandbox);persist();
      qq.access=null;qq.expires=0;qq.session=null;qq.seq=null;qq.counts.clear();qq.start();respond(res,200,{ok:true});return;
    }
    if(req.method==='POST'&&req.url==='/api/pair'){
      const input=await body(req);if(!config.appId)throw new Error('请先保存机器人凭据');
      config.pairingCodes=config.pairingCodes.filter(p=>p.expires>Date.now());if(config.pairingCodes.length>=20)throw new Error('有效配对码过多');
      config.pairingCodes.push({label:String(input.label||'QQ 账号').slice(0,50),pin:crypto.randomBytes(12).toString('hex'),expires:Date.now()+3600000});persist();respond(res,200,{ok:true});return;
    }
    if(req.method==='POST'&&req.url==='/api/memory'){
      const input=await body(req);if(String(input.text||'').length>4000)throw new Error('全局记忆最多 4000 字符');globalMemory.write(globalMemory.globalFile,input.text?[{id:'global',text:input.text}]:[]);respond(res,200,{ok:true});return;
    }
    if(req.method==='POST'&&req.url==='/api/lifecycle'){
      if(accounts.busy())throw new Error('任务执行中，暂不能调整会话策略');const input=await body(req);
      if(!Number.isInteger(input.rotationTurns)||input.rotationTurns<5||input.rotationTurns>200||input.idleHours<1||input.idleHours>72)throw new Error('轮数范围 5–200，空闲时间范围 1–72 小时');
      config.rotationTurns=input.rotationTurns;config.idleHours=Number(input.idleHours);persist();for(const x of accounts.instances.values()){x.bridge.config.rotationTurns=config.rotationTurns;x.bridge.config.idleHours=config.idleHours;}respond(res,200,{ok:true});return;
    }
    if(req.method==='POST'&&req.url==='/api/shutdown'){if(accounts.busy()||history.exportsActive||releases.busy())throw new Error('任务执行、历史导出或发布通知中，暂不能停止服务');draining=true;respond(res,200,{ok:true});setTimeout(()=>void close('admin_shutdown'),100);return;}
    if(req.method==='POST'&&req.url==='/api/reconnect'){if(accounts.busy())throw new Error('任务执行中，不能重新连接');reconnecting=true;try{accounts.stop();accounts.instances.clear();await checkCodex();respond(res,200,{ok:true});}finally{reconnecting=false;}return;}
    if(req.method==='POST'&&req.url==='/api/user'){
      const input=await body(req),user=config.users.find(x=>x.id===input.id);if(!user)throw new Error('账号不存在');if(accounts.busy())throw new Error('任务执行中不能更改目录');
      const workspace=fs.realpathSync(input.workspace);if(!path.isAbsolute(workspace)||!fs.statSync(workspace).isDirectory())throw new Error('需要现有目录的绝对路径');
      for(const other of config.users.filter(x=>x!==user)){for(const root of other.allowedRoots){const rel=path.relative(root,workspace),inverse=path.relative(workspace,root);if(rel===''||(!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel))||(!inverse.startsWith('..'+path.sep)&&inverse!=='..'&&!path.isAbsolute(inverse)))throw new Error('该目录与其他账号目录重叠，无法分配');}}
      user.workspace=workspace;user.allowedRoots=[workspace];persist();accounts.instances.get(user.id)?.rpc.stop();accounts.instances.delete(user.id);respond(res,200,{ok:true});return;
    }
    respond(res,404,{error:'未找到接口'});
  }catch(e){respond(res,400,{error:e.message});}
});
server.listen(port,host,()=>{fs.writeFileSync(path.join(runtime,'setup-url.txt'),`${base}/#${config.adminToken}`,{mode:0o600});fs.writeFileSync(path.join(runtime,'pid.txt'),String(process.pid));serverBound=true;log(`本机配置服务 ${base}，登录链接见 runtime/setup-url.txt`);logDiagnostic(log,'桥接服务诊断',{event:'listening',servicePid:process.pid});});
await checkCodex();qq.start();
let closing=false;
memorySleep.start();
async function close(reason){
  if(closing)return;
  closing=true;draining=true;
  logDiagnostic(log,'桥接服务诊断',{event:'shutdown_requested',reason,servicePid:process.pid});
  memorySleep.stop();await qq.stop();accounts.stop();history.close();
  server.close(()=>process.exit(0));server.closeAllConnections();setTimeout(()=>process.exit(0),2000).unref();
}
process.on('SIGINT',()=>void close('sigint'));process.on('SIGTERM',()=>void close('sigterm'));
