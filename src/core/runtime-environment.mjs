import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { resolveCodexBinary } from './codex-binary.mjs';

const pathValues=env=>Object.entries(env).filter(([key])=>key.toLowerCase()==='path').map(([,value])=>String(value||''));
const apiFor=platform=>platform==='win32'?path.win32:path.posix;
const absolute=(value,platform)=>platform==='win32'?/^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/i.test(value):path.posix.isAbsolute(value);

/** Build a process-local PATH; never write user or machine environment settings. */
export function buildRuntimeEnvironment({env=process.env,overrides={},nodePath=process.execPath,extraPaths=[],registryPaths=[],platform=process.platform}={}){
  const api=apiFor(platform),delimiter=platform==='win32'?';':':',merged={...env,...overrides};
  const lookup=new Map(Object.entries(merged).map(([key,value])=>[key.toLowerCase(),String(value)]));
  const expand=value=>platform==='win32'?value.replace(/%([^%]+)%/g,(whole,key)=>lookup.get(key.toLowerCase())??whole):value;
  const overriddenPath=pathValues(overrides);
  const candidates=[api.dirname(nodePath),...(overriddenPath.length?overriddenPath:pathValues(env)),...extraPaths,...registryPaths];
  if(platform==='win32'){
    const windows=lookup.get('systemroot')||'C:\\Windows';
    candidates.push(api.join(windows,'System32'),api.join(windows,'System32','WindowsPowerShell','v1.0'));
  }
  const parts=[],seen=new Set();
  for(const value of candidates.flatMap(value=>String(value||'').split(delimiter))){
    const entry=expand(value.trim().replace(/^"(.*)"$/,'$1'));if(!entry||!absolute(entry,platform))continue;
    const normalized=api.normalize(entry),key=platform==='win32'?normalized.toLowerCase():normalized;
    if(!seen.has(key)){parts.push(normalized);seen.add(key);}
  }
  for(const key of Object.keys(merged))if(key.toLowerCase()==='path')delete merged[key];
  // Use one canonical name across the process and command-executor boundaries.
  merged.PATH=parts.join(delimiter);return merged;
}

/** Registry refresh is read-only and excludes every value except PATH. */
export function readWindowsEnvironmentPaths({env=process.env,platform=process.platform}={}){
  if(platform!=='win32')return [];
  const powershell=path.win32.join(env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  const command="[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); @([Environment]::GetEnvironmentVariable('Path','User'),[Environment]::GetEnvironmentVariable('Path','Machine')) | ConvertTo-Json -Compress";
  try{const values=JSON.parse(execFileSync(powershell,['-NoProfile','-NonInteractive','-Command',command],{env,windowsHide:true,timeout:5000,encoding:'utf8',stdio:['ignore','pipe','ignore']}));return Array.isArray(values)?values.filter(value=>typeof value==='string'):[];}catch{return [];}
}

export function resolveExecutable(command,{env=process.env,platform=process.platform,allowWrappers=false}={}){
  if(typeof command!=='string'||!command.trim())return null;
  const api=apiFor(platform),value=command.trim();
  const exists=file=>{
    try{
      const stat=fs.statSync(file);
      if(!stat.isFile()||stat.size===0)return false;
      if(platform!=='win32'&&!(allowWrappers&&/\.(?:js|mjs|cjs)$/i.test(file)))fs.accessSync(file,fs.constants.X_OK);
      return true;
    }catch{return false;}
  };
  if(absolute(value,platform))return exists(value)?api.normalize(value):null;
  // Relative paths are explicit configuration, not invitations to search another program.
  if(/[\\/]/.test(value))return null;
  const suffixes=platform==='win32'&&!api.extname(value)?(allowWrappers?['.exe','.com','.cmd','.bat']:['.exe','.com']):[''];
  for(const directory of pathValues(env).flatMap(value=>value.split(platform==='win32'?';':':'))){
    if(!absolute(directory,platform))continue;
    for(const suffix of suffixes){const file=api.join(directory,value+suffix);if(exists(file))return file;}
  }
  return null;
}

export function discoverWhisperModel({home=os.homedir()}={}){
  const root=path.join(home,'.cache','huggingface','hub','models--Systran--faster-whisper-small','snapshots');
  try{return fs.readdirSync(root,{withFileTypes:true}).filter(item=>item.isDirectory()).map(item=>path.join(root,item.name)).filter(folder=>fs.existsSync(path.join(folder,'model.bin'))&&fs.existsSync(path.join(folder,'config.json'))).sort((a,b)=>fs.statSync(b).mtimeMs-fs.statSync(a).mtimeMs)[0]||'';}catch{return '';}
}

export function hasWhisperModule(python){
  if(!python)return false;
  try{return execFileSync(python,['-c','import importlib.util; print("yes" if importlib.util.find_spec("faster_whisper") else "no")'],{windowsHide:true,timeout:5000,encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim()==='yes';}catch{return false;}
}

/** Resolve bridge-owned tools once at startup and expose only non-secret diagnostics. */
export function prepareRuntimeEnvironment(config,{env=process.env,runtime='',platform=process.platform,nodePath=process.execPath,nodeVersion=process.versions.node,registryPaths=readWindowsEnvironmentPaths({env,platform}),probeWhisper=hasWhisperModule,discoverModel=discoverWhisperModel}={}){
  const api=apiFor(platform),configuration={...config};
  const configuredCommands=Object.fromEntries(['codexBinary','python','ffmpeg','ffprobe','whisperModel'].filter(key=>config[key]!==undefined).map(key=>[key,config[key]]));
  let environment=buildRuntimeEnvironment({env,nodePath,registryPaths,platform});
  const venv=runtime?api.join(runtime,'asr-venv',platform==='win32'?'Scripts':'bin',platform==='win32'?'python.exe':'python'):'';
  const defaultPython=configuration.python??'python';
  if(['python','python.exe','python3','python3.exe',''].includes(defaultPython)&&venv&&fs.existsSync(venv))configuration.python=venv;
  else configuration.python=defaultPython;
  configuration.codexBinary=resolveCodexBinary(configuration.codexBinary||'codex',{env:environment,platform});
  const tools={};
  for(const [name,key,fallback,required] of [['codex','codexBinary','codex',true],['python','python','python',false],['ffmpeg','ffmpeg','ffmpeg',false],['ffprobe','ffprobe','ffprobe',false]]){
    const command=configuration[key]||fallback;
    let resolvedPath=resolveExecutable(command,{env:environment,platform});
    if(!resolvedPath&&platform!=='win32'&&name==='python'&&command==='python')resolvedPath=resolveExecutable('python3',{env:environment,platform});
    const native=resolvedPath&&(platform!=='win32'||/\.(?:exe|com)$/i.test(resolvedPath));
    tools[name]={available:Boolean(native),required,command,resolvedPath:native?resolvedPath:null,...(resolvedPath&&!native?{reason:'native_executable_required'}:{})};
    if(native)configuration[key]=resolvedPath;
  }
  for(const name of ['git','rg','rtk','npm','npx']){
    const isNpmTool=name==='npm'||name==='npx';
    const command=config.runtimeToolPaths?.[name]||name,resolvedPath=resolveExecutable(command,{env:environment,platform,allowWrappers:platform==='win32'||isNpmTool});
    const tool={available:Boolean(resolvedPath),required:false,command,resolvedPath};
    if(resolvedPath&&isNpmTool&&/\.(?:js|mjs|cjs)$/i.test(resolvedPath))tool.launcher={executable:nodePath,arguments:[resolvedPath]};
    else if(resolvedPath&&platform==='win32'&&!/\.(?:exe|com)$/i.test(resolvedPath)){
      let script;
      if(isNpmTool){
        if(/\.(?:js|mjs|cjs)$/i.test(resolvedPath))script=resolvedPath;
        else if(!config.runtimeToolPaths?.[name]&&api.basename(resolvedPath).toLowerCase()===name+'.cmd'){
          const candidate=api.join(api.dirname(resolvedPath),'node_modules','npm','bin',name==='npm'?'npm-cli.js':'npx-cli.js');if(fs.existsSync(candidate))script=candidate;
        }
      }
      if(script)tool.launcher={executable:nodePath,arguments:[script]};
      else{tool.available=false;tool.reason='wrapper_not_supported';}
    }
    tools[name]=tool;
  }
  environment=buildRuntimeEnvironment({env:environment,nodePath,extraPaths:Object.values(tools).filter(tool=>tool.resolvedPath).map(tool=>api.dirname(tool.resolvedPath)),platform});
  const model=configuration.whisperModel||discoverModel();configuration.whisperModel=model;
  const whisperModel={available:Boolean(model&&fs.existsSync(api.join(model,'model.bin'))&&fs.existsSync(api.join(model,'config.json'))),configuredPath:model||null};
  const fasterWhisper={available:tools.python.available&&probeWhisper(tools.python.resolvedPath)};
  const node={available:Boolean(resolveExecutable(nodePath,{env:environment,platform}))&&Number(nodeVersion.split('.')[0])>=24,path:nodePath,version:nodeVersion,required:true};
  const diagnostics={node,tools,whisperModel,fasterWhisper,coreReady:node.available&&tools.codex.available,mediaReady:tools.python.available&&tools.ffmpeg.available&&tools.ffprobe.available&&whisperModel.available&&fasterWhisper.available};
  return {configuration,configuredCommands,environment,diagnostics};
}

export function applyRuntimeEnvironment(environment){
  const entries=pathValues(environment);for(const key of Object.keys(process.env))if(key.toLowerCase()==='path')delete process.env[key];
  process.env.PATH=entries[0]||'';
}

/** Describe capabilities without depending on the command executor's inherited PATH. */
export function formatRuntimeToolInstructions(diagnostics,{platform=process.platform,runnerPath}={}){
  if(!diagnostics)return '';
  const quote=value=>"'"+value.replaceAll("'",platform==='win32'?"''":"'\\''")+"'";
  const commands=[['node',diagnostics.node?.available?diagnostics.node.path:null],...Object.entries(diagnostics.tools||{}).map(([name,tool])=>[name,tool.available?tool.resolvedPath:null])];
  const lines=commands.map(([name,file])=>file?`${name}: ${diagnostics.tools?.[name]?.launcher?'通过统一工具入口调用':(platform==='win32'?'& ':'')+quote(file)}`:`${name}: 未发现可调用程序，不能假设可用`);
  const runner=runnerPath&&diagnostics.node?.available?'\n当前沙盒允许运行 Node 时，可以使用统一工具入口为包装器及其子进程提供工具目录：\n'+(platform==='win32'?'& ':'')+quote(diagnostics.node.path)+' '+quote(runnerPath)+' <工具名> [参数]\n例如把 <工具名> [参数] 替换为 node --version 或 rtk git status --short。\n':'';
  return '\n宿主运行工具清单（仅表示本机已定位，不等于沙盒已授予执行权限；不是聊天内容）：\n'+lines.join('\n')+runner+'\n沙盒的 PATH 可能不同，单个原生工具可使用清单中的绝对调用；不要因裸命令失败就判断软件不存在。工具入口只给该命令进程补齐工具目录，不修改沙盒、变量过滤或系统 PATH。程序被拒绝访问时应按实际权限/沙盒限制报告，不改 ACL 或安全策略，也不反复更换环境尝试。桥接内置表情等能力使用其专用工具或限权接口，不要求终端能运行 Node。缺少的工具应说明实际缺项，不擅自安装。清单只用于本地执行，不向 QQ 主动粘贴环境路径或调试输出。\n';
}

export function installRuntimeTools({home,workspace,allowedRoots,diagnostics,environment}){
  if(!path.isAbsolute(home)||!path.isAbsolute(workspace)||!Array.isArray(allowedRoots)||!allowedRoots.length||allowedRoots.some(root=>typeof root!=='string'||!path.isAbsolute(root)))throw new Error('Invalid runtime tool context');
  const realWorkspace=fs.realpathSync(workspace),roots=allowedRoots.map(root=>fs.realpathSync(root));
  const contains=(root,file)=>{const relative=path.relative(root,file);return !relative||!path.isAbsolute(relative)&&relative!=='..'&&!relative.startsWith('..'+path.sep);};
  if(!fs.statSync(realWorkspace).isDirectory()||roots.some(root=>!fs.statSync(root).isDirectory())||!roots.some(root=>contains(root,realWorkspace)))throw new Error('Runtime tool workspace is outside this QQ account');
  // Private CODEX_HOME ACLs need not be readable by the sandbox identity.
  const directory=path.join(realWorkspace,'.qq-runtime');
  const stat=file=>{try{return fs.lstatSync(file);}catch(error){if(error.code==='ENOENT')return null;throw error;}};
  const checkDirectory=()=>{const info=stat(directory);if(!info||info.isSymbolicLink()||!info.isDirectory()||!contains(realWorkspace,fs.realpathSync(directory)))throw new Error('Runtime tool directory escaped the account workspace');};
  const checkFile=file=>{const info=stat(file);if(info&&(info.isSymbolicLink()||!info.isFile()||!contains(directory,fs.realpathSync(file))))throw new Error('Runtime tool file escaped the account workspace');};
  if(!stat(directory))fs.mkdirSync(directory);checkDirectory();
  const runnerPath=path.join(directory,'bridge-run-tool.mjs'),manifestPath=path.join(directory,'bridge-runtime-tools.json'),ignorePath=path.join(directory,'.gitignore');
  for(const file of [runnerPath,manifestPath,ignorePath])checkFile(file);
  const tools=Object.fromEntries(Object.entries(diagnostics.tools||{}).map(([name,tool])=>[name,tool.available?(tool.launcher||tool.resolvedPath):{available:false}]));
  tools.node=diagnostics.node?.available?diagnostics.node.path:{available:false};
  const manifest={version:1,workspace:realWorkspace,allowedRoots:roots,path:pathValues(environment)[0]||'',tools};
  const write=(file,data)=>{checkDirectory();checkFile(file);const temporary=file+'.'+crypto.randomBytes(6).toString('hex')+'.tmp';fs.writeFileSync(temporary,data,{mode:0o600,flag:'wx'});checkDirectory();checkFile(file);fs.renameSync(temporary,file);};
  write(ignorePath,'*\n');write(manifestPath,JSON.stringify(manifest,null,2));write(runnerPath,fs.readFileSync(new URL('./runtime-tool-runner.mjs',import.meta.url)));
  return {runnerPath,instructions:formatRuntimeToolInstructions(diagnostics,{runnerPath})};
}
