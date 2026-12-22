import fs from 'node:fs';
import path from 'node:path';
import { runtimeDir } from '../../src/paths.mjs';
import { ReleaseNotifications } from '../../src/ops/release-notifications.mjs';

const [id,file,...flags]=process.argv.slice(2);
let preview=false,title;
for(let index=0;index<flags.length;index++){
  if(flags[index]==='--preview'&&!preview)preview=true;
  else if(flags[index]==='--title'&&title===undefined&&typeof flags[index+1]==='string'&&!flags[index+1].startsWith('--'))title=flags[++index];
  else throw new Error('用法：node notify-release.mjs 发布id 正文.txt [--title "具体更新主题"] [--preview]');
}
if(!id||!file)throw new Error('用法：node notify-release.mjs 发布id 正文.txt [--title "具体更新主题"] [--preview]');
const config=JSON.parse(fs.readFileSync(path.join(runtimeDir,'config.json'),'utf8'));
const text=fs.readFileSync(path.resolve(file),'utf8').trim();
if(!/^[a-zA-Z0-9._-]{1,80}$/.test(id)||!text||text.length>1400)throw new Error('通知需要稳定版本 id 和 1–1400 字的正文');
const payload={id,text,...(title!==undefined?{title}:{})};
if(preview){
  const notices=new ReleaseNotifications({file:path.join(runtimeDir,'release-notifications.json'),users:()=>config.users,send:()=>{throw new Error('预览不发送通知');}});
  console.log(JSON.stringify({...notices.preview(payload),recipients:config.users.length,enabled:config.releaseNotificationsEnabled===true},null,2));
}
else{
  if(config.releaseNotificationsEnabled!==true)throw new Error('发布通知未启用');
  const response=await fetch(`http://127.0.0.1:${Number(process.env.QQ_CODEX_PORT||17329)}/api/releases`,{method:'POST',headers:{Authorization:'Bearer '+config.adminToken,'Content-Type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(600000)});
  const result=await response.json();console.log(JSON.stringify(result));
  if(!response.ok||result.failed||result.unknown||result.storageErrors||result.recordErrors)process.exitCode=1;
}
