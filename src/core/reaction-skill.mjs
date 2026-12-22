import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { reactionSkillDirectory,defaultReactionLibraryDir } from '../paths.mjs';

export const reactionInstructions='表情开启时，普通闲聊已获授权在最终回复前尝试一次选图，每轮最多一张；失败、没有合适图片或不适合配图时只回文字。有 qq_reaction 工具时调用它，没有该工具的旧会话按 qq-reactions 技能使用限权接口。选图成功后附上返回的真实本地 Markdown 图片链接，emoji 不能代替选图。不要单独报告找图进度。';

/** Only these managed skill files are refreshed; chat histories and memories are separate. */
export function installReactionSkill({home,workspace,allowedRoots,libraryRoot=defaultReactionLibraryDir,nodePath=process.execPath,reactionClient}){
  if(!path.isAbsolute(home)||!path.isAbsolute(workspace)||!path.isAbsolute(libraryRoot)||!Array.isArray(allowedRoots)||!allowedRoots.length)throw new Error('QQ 交流技能的目录配置无效');
  if(typeof nodePath!=='string'||!path.isAbsolute(nodePath)||!fs.statSync(nodePath).isFile())throw new Error('QQ 交流技能需要可用的 Node.js 绝对路径');
  fs.mkdirSync(libraryRoot,{recursive:true});libraryRoot=fs.realpathSync(libraryRoot);
  const target=path.join(home,'skills','qq-reactions');fs.mkdirSync(path.join(target,'scripts'),{recursive:true});
  const write=(file,content)=>{const temporary=file+'.'+crypto.randomBytes(6).toString('hex')+'.tmp';fs.writeFileSync(temporary,content,{flag:'wx',mode:0o600});fs.renameSync(temporary,file);};
  for(const relative of ['scripts/reaction.mjs','scripts/reaction-library.mjs'])write(path.join(target,relative),fs.readFileSync(path.join(reactionSkillDirectory,relative)));
  const quote=value=>"'"+value.replaceAll("'",process.platform==='win32'?"''":"'\\''")+"'";
  const command=(process.platform==='win32'?'& ':'')+quote(nodePath)+' '+quote(path.join(target,'scripts','reaction.mjs'));
  const contextFile=path.join(target,'context.json');
  let examples,reactionClientPath;
  if(reactionClient){
    const endpoint=new URL(reactionClient.endpoint);
    if(endpoint.protocol!=='http:'||endpoint.hostname!=='127.0.0.1'||endpoint.pathname!=='/api/reactions'||endpoint.username||endpoint.password||endpoint.search||endpoint.hash||!/^[A-Za-z0-9_-]{43}$/.test(reactionClient.token))throw new Error('QQ 表情能力入口配置无效');
    // CODEX_HOME is private to the host and may be unreadable in the command sandbox.
    // Publish only this account's narrow capability inside its existing workspace.
    const clientDir=path.join(fs.realpathSync(workspace),'.qq-reactions');
    if(!fs.existsSync(clientDir))fs.mkdirSync(clientDir);
    if(fs.lstatSync(clientDir).isSymbolicLink()||!fs.statSync(clientDir).isDirectory()||fs.realpathSync(clientDir)!==clientDir)throw new Error('QQ 表情客户端目录不能通过链接跳转');
    reactionClientPath=path.join(clientDir,'client.json');
    write(path.join(clientDir,'.gitignore'),'*\n');
    write(reactionClientPath,JSON.stringify({endpoint:reactionClient.endpoint,token:reactionClient.token},null,2));
    examples='旧会话没有 `qq_reaction` 工具时，在当前账号项目目录用 PowerShell 的内置命令调用本机限权接口（不启动 Node）：\n\n```powershell\n'+
      '$c = Get-Content -LiteralPath '+quote(reactionClientPath)+' -Raw | ConvertFrom-Json\n'+
      "$request = @{ action='pick'; requestId=[guid]::NewGuid().ToString(); mood='joy'; query='庆祝任务完成'; requested=$false }\n"+
      "(Invoke-WebRequest -UseBasicParsing -Uri $c.endpoint -Method Post -Headers @{Authorization=('Bearer '+$c.token)} -ContentType 'application/json; charset=utf-8' -Body ($request | ConvertTo-Json -Compress)).Content\n```\n\n"+
      '复用这段调用模板时：`status`、`off`、`on` 的 request 只保留 action/requestId；`import` 使用 action/requestId/file/mood/query/confirmShared，file 使用当前账号内图片的真实绝对路径，且 confirmShared 必须为 true。省略 cwd 时由后端选择本账号项目目录；不要给非 pick 动作遗留 requested 字段。requestId 在一次调用中只生成一次；响应不明确时不换 ID 重发。client.json 内是本账号的限权凭据，禁止打印、转发、提交 Git 或复制到其他文件。HTTP 返回的 JSON 为 ASCII 安全格式，路径中的 Unicode 转义应按 JSON 解码后使用。';
  }else examples='独立本机诊断模式（没有桥接能力客户端时）：\n\n```text\n'+command+' pick --mood joy --query "庆祝任务完成"\n```\n\n这是本机命令诊断方式，不应在已拒绝执行 Node 的沙盒中反复尝试或修改安全策略。';
  let skill=fs.readFileSync(path.join(reactionSkillDirectory,'SKILL.md'),'utf8');
  skill=skill.replace('<!-- REACTION_EXAMPLES -->',()=>examples).replaceAll('node "<本技能目录>/scripts/reaction.mjs"',command);
  write(path.join(target,'SKILL.md'),skill);
  const context={nodePath,libraryRoot,workspace:fs.realpathSync(workspace),allowedRoots:allowedRoots.map(root=>fs.realpathSync(root))};
  write(path.join(target,'context.json'),JSON.stringify(context,null,2));
  // Only retire bridge-managed entrypoints; retain any unrelated files in the old folder.
  const legacyDir=path.join(home,'skills','qq-companion'),legacy=path.join(legacyDir,'SKILL.md');
  if(fs.existsSync(legacy)){
    let managed=false;
    try{
      const skillsRoot=fs.realpathSync(path.join(home,'skills'));
      if(!fs.lstatSync(legacyDir).isSymbolicLink()&&path.dirname(fs.realpathSync(legacyDir))===skillsRoot){
        const previous=JSON.parse(fs.readFileSync(path.join(legacyDir,'context.json'),'utf8'));managed=previous.workspace===context.workspace&&/^---\r?\nname: qq-companion\r?\n/u.test(fs.readFileSync(legacy,'utf8'));
      }
    }catch{}
    if(managed)fs.unlinkSync(legacy);
  }
  return {skillPath:path.join(target,'SKILL.md'),libraryRoot,...(reactionClientPath?{reactionClientPath}:{})};
}
