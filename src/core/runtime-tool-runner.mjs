import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// Installed beside bridge-runtime-tools.json. Only PATH is supplied by the host;
// all other variables remain those admitted by the executor's environment policy.
try{
  const manifest=JSON.parse(fs.readFileSync(new URL('./bridge-runtime-tools.json',import.meta.url),'utf8'));
  const [name,...args]=process.argv.slice(2);
  if(manifest.version!==1||!/^[a-zA-Z0-9_.+-]+$/.test(name||'')||!Array.isArray(manifest.allowedRoots))throw new Error('Invalid bridge tool invocation');
  const cwd=fs.realpathSync(process.cwd()),within=root=>{const relative=path.relative(fs.realpathSync(root),cwd);return !relative||!path.isAbsolute(relative)&&relative!=='..'&&!relative.startsWith('..'+path.sep);};
  if(!manifest.allowedRoots.some(within))throw new Error('Tool working directory is outside this QQ account');
  const env={...process.env};for(const key of Object.keys(env))if(key.toLowerCase()==='path')delete env[key];env.PATH=manifest.path;
  const declared=manifest.tools[name];if(declared?.available===false)throw new Error('Configured tool is unavailable: '+name);
  let executable=typeof declared==='string'?declared:declared?.executable,prefix=typeof declared==='object'&&Array.isArray(declared.arguments)?declared.arguments:[];
  if(prefix.some(value=>typeof value!=='string'))throw new Error('Invalid tool launcher arguments');
  if(!executable){
    const suffix=process.platform==='win32'&&!path.extname(name)?['.exe','.com']:[''];
    for(const directory of String(manifest.path||'').split(path.delimiter)){
      if(!path.isAbsolute(directory))continue;
      const candidate=suffix.map(ext=>path.join(directory,name+ext)).find(file=>{try{return fs.statSync(file).isFile();}catch{return false;}});
      if(candidate){executable=candidate;break;}
    }
  }
  if(!executable||!path.isAbsolute(executable)||!fs.existsSync(executable)||process.platform==='win32'&&/\.(?:cmd|bat|ps1)$/i.test(executable))throw new Error('Tool is not available as a native executable: '+name);
  const result=spawnSync(executable,[...prefix,...args],{cwd,env,windowsHide:true,stdio:'inherit'});
  if(result.error)throw result.error;process.exitCode=result.status??1;
}catch(error){console.error('Bridge tool launcher: '+error.message);process.exitCode=127;}
