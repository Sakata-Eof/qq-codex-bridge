import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync,spawnSync } from 'node:child_process';
import { buildRuntimeEnvironment,resolveExecutable,prepareRuntimeEnvironment,discoverWhisperModel,formatRuntimeToolInstructions,installRuntimeTools } from '../src/core/runtime-environment.mjs';

function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'qq-runtime-env-'));t.after(()=>{assert.equal(path.dirname(root),fs.realpathSync(os.tmpdir()));assert(path.basename(root).startsWith('qq-runtime-env-'));fs.rmSync(root,{recursive:true,force:true});});
  const install=(relative,content='fixture',mode=0o755)=>{const file=path.join(root,relative);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,content,{mode});return file;};return {root,install};
}
test('Windows child PATH has one spelling, starts with its actual Node and retains per-account overrides',()=>{
  const result=buildRuntimeEnvironment({platform:'win32',nodePath:'C:\\node-24\\node.exe',env:{Path:'C:\\Windows\\System32;C:\\tools',PATH:'c:\\TOOLS;.;relative',CODEX_HOME:'old',TOKEN:'secret'},overrides:{CODEX_HOME:'account-A'},registryPaths:['C:\\new tools;%LOCALAPPDATA%\\bin'],extraPaths:['C:\\media']});
  assert.deepEqual(Object.keys(result).filter(key=>key.toLowerCase()==='path'),['PATH']);assert.equal(result.PATH.split(';')[0],'C:\\node-24');assert.equal(result.PATH.toLowerCase().split('c:\\tools').length,2);assert(result.PATH.includes('C:\\new tools'));assert(!result.PATH.split(';').includes('.'));assert(!result.PATH.includes('relative'));assert.equal(result.CODEX_HOME,'account-A');assert.equal(result.TOKEN,'secret');
});
test('an explicit process PATH override replaces inherited entries while still supplying bridge Node',()=>{
  const result=buildRuntimeEnvironment({platform:'win32',nodePath:'C:\\node\\node.exe',env:{Path:'C:\\old'},overrides:{PATH:'C:\\new'},registryPaths:[]});assert(result.PATH.startsWith('C:\\node;C:\\new'));assert(!result.PATH.includes('C:\\old'));
});
test('environment construction does not alter the caller environment and handles POSIX paths',()=>{
  const env={PATH:'/usr/bin:/usr/bin:.:relative',CODEX_HOME:'/account'},result=buildRuntimeEnvironment({env,nodePath:'/opt/node/bin/node',platform:'linux',extraPaths:['/opt/ffmpeg/bin']});assert.equal(env.PATH,'/usr/bin:/usr/bin:.:relative');assert.equal(result.PATH,'/opt/node/bin:/usr/bin:/opt/ffmpeg/bin');
});
test('tool instructions expose only resolved capabilities and correctly quote a Windows program path',()=>{
  const text=formatRuntimeToolInstructions({node:{available:true,path:"C:\\O'Neil tools\\node.exe"},tools:{python:{available:false,resolvedPath:null}},TOKEN:'DO_NOT_INCLUDE'},{platform:'win32'});
  assert(text.includes("& 'C:\\O''Neil tools\\node.exe'"));assert(!text.includes('DO_NOT_INCLUDE'));assert(text.includes('python: 未发现'));
});
test('executable discovery uses explicit directories, ignores empty aliases and preserves missing explicit paths',t=>{
  const f=fixture(t),name=process.platform==='win32'?'ffmpeg.exe':'ffmpeg',binary=f.install('tools/'+name);f.install('aliases/'+name,'');
  const delimiter=path.delimiter,env={[process.platform==='win32'?'Path':'PATH']:[path.join(f.root,'aliases'),path.join(f.root,'tools')].join(delimiter)};
  assert.equal(resolveExecutable('ffmpeg',{env}),binary);assert.equal(resolveExecutable(path.join(f.root,'missing',name),{env}),null);assert.equal(resolveExecutable('./ffmpeg',{env}),null);
});
test('runtime resolution leaves portable configured commands intact and separates optional media readiness',t=>{
  const f=fixture(t),suffix=process.platform==='win32'?'.exe':'',node=f.install('node/node'+suffix),codex=f.install('tools/codex'+suffix),python=f.install('runtime/asr-venv/'+(process.platform==='win32'?'Scripts/python.exe':'bin/python'));
  f.install('tools/ffmpeg'+suffix);f.install('tools/ffprobe'+suffix);const model=path.join(f.root,'model');f.install('model/model.bin');f.install('model/config.json','{}');
  const original={codexBinary:codex,python:'python',ffmpeg:'ffmpeg',ffprobe:'ffprobe',whisperModel:'',adminToken:'DO_NOT_REPORT'},env={[process.platform==='win32'?'Path':'PATH']:path.join(f.root,'tools')};
  const result=prepareRuntimeEnvironment(original,{env,nodePath:node,nodeVersion:'24.0.0',runtime:path.join(f.root,'runtime'),registryPaths:[],probeWhisper:file=>file===python,discoverModel:()=>model});
  assert.equal(result.configuration.python,python);assert.equal(result.configuredCommands.python,'python');assert.equal(result.configuredCommands.ffmpeg,'ffmpeg');assert.equal(result.configuredCommands.whisperModel,'');assert.equal(original.python,'python');assert.equal(result.diagnostics.coreReady,true);assert.equal(result.diagnostics.mediaReady,true);assert(!JSON.stringify(result.diagnostics).includes('DO_NOT_REPORT'));
});
test('POSIX discovery skips non-executable binaries and uses python3 when python is absent',{skip:process.platform==='win32'},t=>{
  const f=fixture(t);
  const nonExecutable=f.install('downloads/codex','fixture',0o644);
  const codex=f.install('tools/codex'),python=f.install('tools/python3');
  const env={PATH:[path.dirname(nonExecutable),path.dirname(codex)].join(path.delimiter)};
  const options={env,registryPaths:[],probeWhisper:()=>false,discoverModel:()=>''};
  const result=prepareRuntimeEnvironment({python:'python'},options);
  assert.equal(resolveExecutable(nonExecutable,{env}),null);
  assert.equal(result.configuration.codexBinary,codex);
  assert.equal(result.configuration.python,python);
  assert.equal(result.configuredCommands.python,'python');
  const missingPython=path.join(f.root,'missing','python');
  const explicit=prepareRuntimeEnvironment({python:missingPython},options);
  assert.equal(explicit.configuration.python,missingPython);
  assert.equal(explicit.diagnostics.tools.python.available,false);
});
test('missing dependencies and unsupported Node are reported without replacing explicit user paths',t=>{
  const f=fixture(t),node=f.install('node'),python=path.join(f.root,'old-machine','python.exe');
  const result=prepareRuntimeEnvironment({codexBinary:path.join(f.root,'missing-codex'),python,ffmpeg:'missing-ffmpeg',ffprobe:'missing-ffprobe'},{nodePath:node,nodeVersion:'20.1.0',env:{},runtime:f.root,registryPaths:[],probeWhisper:()=>{throw new Error('Must not execute a missing Python');},discoverModel:()=>''});
  assert.equal(result.diagnostics.coreReady,false);assert.equal(result.diagnostics.mediaReady,false);assert.equal(result.diagnostics.node.available,false);assert.equal(result.configuration.python,python);assert.equal(result.diagnostics.tools.python.resolvedPath,null);
});
test('Python packages are part of media readiness even when every executable and model exists',t=>{
  const f=fixture(t),suffix=process.platform==='win32'?'.exe':'',tools={};for(const name of ['node','codex','python','ffmpeg','ffprobe'])tools[name]=f.install('tools/'+name+suffix);f.install('model/model.bin');f.install('model/config.json','{}');
  const result=prepareRuntimeEnvironment({codexBinary:tools.codex,python:tools.python,ffmpeg:tools.ffmpeg,ffprobe:tools.ffprobe,whisperModel:path.join(f.root,'model')},{nodePath:tools.node,nodeVersion:'24.2.0',registryPaths:[],probeWhisper:()=>false,discoverModel:()=>''});assert.equal(result.diagnostics.coreReady,true);assert.equal(result.diagnostics.fasterWhisper.available,false);assert.equal(result.diagnostics.mediaReady,false);
});
test('Whisper model discovery is user-relative and ignores incomplete downloads',t=>{
  const f=fixture(t),base='.cache/huggingface/hub/models--Systran--faster-whisper-small/snapshots';f.install(base+'/incomplete/config.json','{}');f.install(base+'/complete/config.json','{}');f.install(base+'/complete/model.bin');assert.equal(discoverWhisperModel({home:f.root}),path.join(f.root,base,'complete'));
});
test('the real Windows command shell can run bare Node with an otherwise empty application PATH',{skip:process.platform!=='win32'},()=>{
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>key.toLowerCase()!=='path'));env.PATH=path.join(process.env.SystemRoot,'System32');const child=buildRuntimeEnvironment({env});
  const powershell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');const result=execFileSync(powershell,['-NoProfile','-NonInteractive','-Command','node --version'],{env:child,encoding:'utf8',windowsHide:true});assert.equal(result.trim(),process.version);
});
test('the generic tool runner works from an empty PATH without importing host secrets or changing the caller',t=>{
  const f=fixture(t),environment=buildRuntimeEnvironment({env:{PATH:''}}),before=process.env.PATH;
  const installed=installRuntimeTools({home:path.join(f.root,'home'),workspace:f.root,allowedRoots:[f.root],diagnostics:{node:{available:true,path:process.execPath},tools:{}},environment:{...environment,TOKEN:'MUST_NOT_COPY'}});
  assert.equal(installed.runnerPath,path.join(f.root,'.qq-runtime','bridge-run-tool.mjs'));assert(installed.instructions.includes(installed.runnerPath));assert.equal(fs.readFileSync(path.join(f.root,'.qq-runtime','.gitignore'),'utf8'),'*\n');assert.equal(fs.existsSync(path.join(f.root,'home')),false);
  const manifest=fs.readFileSync(path.join(path.dirname(installed.runnerPath),'bridge-runtime-tools.json'),'utf8');assert(!manifest.includes('MUST_NOT_COPY'));assert(!manifest.includes('TOKEN'));
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>key.toLowerCase()!=='path'));env.PATH='';
  const output=execFileSync(process.execPath,[installed.runnerPath,'node','--version'],{cwd:f.root,env,encoding:'utf8',windowsHide:true});assert.equal(output.trim(),process.version);assert.equal(process.env.PATH,before);
  assert.throws(()=>execFileSync(process.execPath,[installed.runnerPath,'node','--version'],{cwd:os.tmpdir(),env,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}),error=>error.status===127);
});
test('workspace runtime tool installation preserves old private-home files and refreshes its managed copies',t=>{
  const f=fixture(t),home=path.join(f.root,'home'),oldRunner=f.install('home/bridge-run-tool.mjs','old private runner'),oldManifest=f.install('home/bridge-runtime-tools.json','old private manifest');
  const options={home,workspace:f.root,allowedRoots:[f.root],diagnostics:{node:{available:true,path:process.execPath},tools:{}},environment:buildRuntimeEnvironment({env:{PATH:''}})};
  const first=installRuntimeTools(options);fs.writeFileSync(first.runnerPath,'stale workspace runner');const second=installRuntimeTools(options);
  assert.equal(second.runnerPath,first.runnerPath);assert(fs.readFileSync(second.runnerPath,'utf8').includes('Bridge tool launcher:'));
  assert.equal(fs.readFileSync(oldRunner,'utf8'),'old private runner');assert.equal(fs.readFileSync(oldManifest,'utf8'),'old private manifest');
});
test('runtime tool installation refuses an unassigned workspace before creating files',t=>{
  const f=fixture(t),workspace=path.join(f.root,'workspace'),other=path.join(f.root,'other');fs.mkdirSync(workspace);fs.mkdirSync(other);
  assert.throws(()=>installRuntimeTools({home:path.join(f.root,'home'),workspace,allowedRoots:[other],diagnostics:{node:{available:true,path:process.execPath},tools:{}},environment:{PATH:''}}),/outside this QQ account/);
  assert.equal(fs.existsSync(path.join(workspace,'.qq-runtime')),false);assert.equal(fs.existsSync(path.join(f.root,'home')),false);
});
test('runtime tool installation rejects a directory junction escaping its account workspace',t=>{
  const f=fixture(t),workspace=path.join(f.root,'workspace'),outside=path.join(f.root,'outside');fs.mkdirSync(workspace);fs.mkdirSync(outside);fs.symlinkSync(outside,path.join(workspace,'.qq-runtime'),'junction');
  assert.throws(()=>installRuntimeTools({home:path.join(f.root,'home'),workspace,allowedRoots:[workspace],diagnostics:{node:{available:true,path:process.execPath},tools:{}},environment:{PATH:''}}),/directory escaped/);
  assert.deepEqual(fs.readdirSync(outside),[]);assert.equal(fs.existsSync(path.join(f.root,'home')),false);
});
test('runtime tool installation rejects linked managed files before updating any managed file',t=>{
  for(const name of ['bridge-run-tool.mjs','bridge-runtime-tools.json','.gitignore']){
    const f=fixture(t),workspace=path.join(f.root,'workspace'),directory=path.join(workspace,'.qq-runtime'),outside=path.join(f.root,'outside');fs.mkdirSync(workspace);fs.mkdirSync(directory);fs.mkdirSync(outside);
    // A junction works without Windows file-symlink privileges and also catches
    // symlinked files on platforms where directory/file symlinks are identical.
    fs.symlinkSync(outside,path.join(directory,name),'junction');
    assert.throws(()=>installRuntimeTools({home:path.join(f.root,'home'),workspace,allowedRoots:[workspace],diagnostics:{node:{available:true,path:process.execPath},tools:{}},environment:{PATH:''}}),/file escaped/);
    assert.deepEqual(fs.readdirSync(outside),[]);assert.deepEqual(fs.readdirSync(directory),[name]);
  }
});
test('explicit npm and npx JavaScript CLIs run the configured script and preserve argument boundaries',t=>{
  const f=fixture(t);
  for(const [name,extension] of [['npm','js'],['npx','mjs'],['npm','cjs']]){
    const marker=`configured-${name}-${extension}`,script=f.install(`custom tools/${name}-cli.${extension}`,`console.log(${JSON.stringify(marker)}+':'+JSON.stringify(process.argv.slice(2)));`);
    const prepared=prepareRuntimeEnvironment({runtimeToolPaths:{[name]:script}},{env:{PATH:''},registryPaths:[],probeWhisper:()=>false,discoverModel:()=>''});
    assert.equal(prepared.diagnostics.tools[name].available,true);
    const installed=installRuntimeTools({home:path.join(f.root,`home-${name}-${extension}`),workspace:f.root,allowedRoots:[f.root],diagnostics:prepared.diagnostics,environment:prepared.environment});
    const args=['space separated','literal&value','quote"value'];
    const output=execFileSync(process.execPath,[installed.runnerPath,name,...args],{cwd:f.root,env:{...process.env,PATH:''},encoding:'utf8',windowsHide:true});
    assert.equal(output.trim(),marker+':'+JSON.stringify(args));
  }
});
test('an explicit native npm executable is not replaced with another npm installation',t=>{
  const f=fixture(t),prepared=prepareRuntimeEnvironment({runtimeToolPaths:{npm:process.execPath}},{env:{PATH:''},registryPaths:[],probeWhisper:()=>false,discoverModel:()=>''});
  const installed=installRuntimeTools({home:path.join(f.root,'home'),workspace:f.root,allowedRoots:[f.root],diagnostics:prepared.diagnostics,environment:prepared.environment});
  const output=execFileSync(process.execPath,[installed.runnerPath,'npm','-e','console.log("configured-native-npm")'],{cwd:f.root,env:{...process.env,PATH:''},encoding:'utf8',windowsHide:true});
  assert.equal(output.trim(),'configured-native-npm');
});
test('standard Windows npm wrappers use their own adjacent CLI instead of the running Node installation',{skip:process.platform!=='win32'},t=>{
  const f=fixture(t),wrapper=f.install('npm installation/npm.cmd','@echo WRAPPER_MUST_NOT_RUN');
  const isolatedNode=f.install('isolated node/node.exe');fs.copyFileSync(process.execPath,isolatedNode);
  f.install('npm installation/node_modules/npm/bin/npm-cli.js','console.log("adjacent-custom-npm");');
  const prepared=prepareRuntimeEnvironment({},{nodePath:isolatedNode,env:{PATH:path.dirname(wrapper)},registryPaths:[],probeWhisper:()=>false,discoverModel:()=>''});
  assert.equal(prepared.diagnostics.tools.npm.available,true);
  const installed=installRuntimeTools({home:path.join(f.root,'home'),workspace:f.root,allowedRoots:[f.root],diagnostics:prepared.diagnostics,environment:prepared.environment});
  const output=execFileSync(process.execPath,[installed.runnerPath,'npm','--version'],{cwd:f.root,env:{...process.env,PATH:''},encoding:'utf8',windowsHide:true});
  assert.equal(output.trim(),'adjacent-custom-npm');
});
test('unsupported Windows wrappers stay unavailable and cannot fall back to another installed npm',{skip:process.platform!=='win32'},t=>{
  const f=fixture(t),runtimeToolPaths={npm:f.install('unsupported/npm.cmd','@echo WRONG_NPM'),npx:f.install('unsupported/npx.bat','@echo WRONG_NPX'),git:f.install('unsupported/git.cmd','@echo WRONG_GIT'),rg:f.install('unsupported/rg.ps1','Write-Output WRONG_RG'),rtk:f.install('unsupported/rtk.bat','@echo WRONG_RTK')};
  const prepared=prepareRuntimeEnvironment({runtimeToolPaths},{registryPaths:[],probeWhisper:()=>false,discoverModel:()=>''});
  for(const name of Object.keys(runtimeToolPaths))assert.equal(prepared.diagnostics.tools[name].available,false,name);
  const home=path.join(f.root,'home'),installed=installRuntimeTools({home,workspace:f.root,allowedRoots:[f.root],diagnostics:prepared.diagnostics,environment:prepared.environment});
  const manifest=JSON.parse(fs.readFileSync(path.join(path.dirname(installed.runnerPath),'bridge-runtime-tools.json'),'utf8'));
  for(const name of Object.keys(runtimeToolPaths)){
    assert.equal(manifest.tools[name].available,false,name);
    const result=spawnSync(process.execPath,[installed.runnerPath,name,'--version'],{cwd:f.root,env:{...process.env,PATH:''},encoding:'utf8',windowsHide:true});
    assert.equal(result.status,127,name);assert(!result.stdout.includes('WRONG_'),name);
  }
});
test('the tool runner preserves a child exit code and reports an unknown native tool as 127',t=>{
  const f=fixture(t),environment=buildRuntimeEnvironment({env:{PATH:''}});
  const installed=installRuntimeTools({home:path.join(f.root,'home'),workspace:f.root,allowedRoots:[f.root],diagnostics:{node:{available:true,path:process.execPath},tools:{}},environment});
  const options={cwd:f.root,env:{...process.env,PATH:''},encoding:'utf8',windowsHide:true};
  const failed=spawnSync(process.execPath,[installed.runnerPath,'node','-e','process.exit(7)'],options);
  assert.equal(failed.status,7);
  const missing=spawnSync(process.execPath,[installed.runnerPath,'qq-bridge-deliberately-missing-tool-284b93a7'],options);
  assert.equal(missing.status,127);assert.match(missing.stderr,/Bridge tool launcher:/);
});
test('Windows launcher PATH refresh is process-local and merges current registry paths',{skip:process.platform!=='win32'},t=>{
  const f=fixture(t),script=path.join(f.root,'verify.ps1'),lifecycle=path.resolve('scripts/ops/WindowsLifecycle.ps1');
  const quote=value=>"'"+value.replaceAll("'","''")+"'";
  fs.writeFileSync(script,`$ErrorActionPreference='Stop'
. ${quote(lifecycle)}
$beforeUser=[Environment]::GetEnvironmentVariable('Path','User')
$beforeMachine=[Environment]::GetEnvironmentVariable('Path','Machine')
$env:Path=''
$env:Path=Get-BridgeRuntimePath -RegistryPaths @(${quote(path.dirname(process.execPath))},'.;relative;C:relative')
$discovered=& node.exe --version
$env:Path=Get-BridgeRuntimePath -NodePath ${quote(process.execPath)} -RegistryPaths @()
$beforeDiscovery=$env:Path
$resolved=Resolve-BridgeNode ${quote(f.root)} -NodePath ${quote(process.execPath)}
[pscustomobject]@{ version=$discovered; first=($env:Path -split ';')[0]; processSame=($beforeDiscovery -eq $env:Path); userSame=($beforeUser -eq [Environment]::GetEnvironmentVariable('Path','User')); machineSame=($beforeMachine -eq [Environment]::GetEnvironmentVariable('Path','Machine')); relativePresent=(($env:Path -split ';') -contains 'relative') } | ConvertTo-Json -Compress
`);
  const powershell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const result=JSON.parse(execFileSync(powershell,['-NoProfile','-NonInteractive','-File',script],{encoding:'utf8',windowsHide:true}));assert.equal(result.version,process.version);assert.equal(result.first,path.dirname(process.execPath));assert.equal(result.processSame,true);assert.equal(result.userSame,true);assert.equal(result.machineSame,true);assert.equal(result.relativePresent,false);
});
