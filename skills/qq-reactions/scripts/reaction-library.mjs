import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import https from 'node:https';
import dns from 'node:dns/promises';
import net from 'node:net';

export const MOODS={joy:'开心',amused:'绷不住',speechless:'无语',confused:'疑惑',thinking:'思考',encouragement:'加油',shock:'震惊',tired:'累了'};
const contains=(root,file)=>{const rel=path.relative(root,file);return !rel||!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel);};
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
const skip=reason=>({status:'skipped',reason});
export function imageExtension(bytes){
  if(bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')))return '.png';
  if(bytes[0]===255&&bytes[1]===216&&bytes[2]===255)return '.jpg';
  if(/^GIF8[79]a$/.test(bytes.toString('ascii',0,6)))return '.gif';
  if(bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP')return '.webp';
  return null;
}
export function publicAddress(address){
  if(net.isIP(address)===4){const [a,b]=address.split('.').map(Number);return a>0&&a<224&&a!==10&&a!==127&&!(a===169&&b===254)&&!(a===172&&b>=16&&b<=31)&&!(a===192&&(b===168||b===0))&&!(a===100&&b>=64&&b<=127)&&!(a===198&&(b===18||b===19));}
  return net.isIP(address)===6&&/^[23][0-9a-f]{3}:/i.test(address)&&!/^2001:db8:/i.test(address);
}
export function reactionURL(value){
  const url=new URL(value);
  if(url.protocol!=='https:'||url.username||url.password||url.port&&url.port!=='443'||!['memecub.com','gpic.code-nav.cn'].includes(url.hostname))throw new Error('Untrusted reaction URL');
  return url;
}
export async function publicHttpsRequest(value,{maxBytes=262144,timeoutMs=8000}={},redirects=0){
  const url=reactionURL(value),addresses=await dns.lookup(url.hostname,{all:true});
  // Local TUN proxies can map these two fixed providers into RFC2544 fake-IP space.
  // Keep the provider allowlist, pinned lookup and normal HTTPS certificate checks.
  const proxyAddress=item=>item.family===4&&/^198\.(?:18|19)\./.test(item.address);
  if(!addresses.length||addresses.some(item=>!publicAddress(item.address)&&!proxyAddress(item)))throw new Error('Non-public reaction host');
  const chosen=addresses.find(item=>item.family===4)||addresses[0];
  const result=await new Promise((resolve,reject)=>{
    const request=https.get(url,{headers:{'User-Agent':'QQ-Codex-Reactions/1','Accept-Encoding':'identity'},lookup:(_host,options,callback)=>options?.all?callback(null,[chosen]):callback(null,chosen.address,chosen.family)},response=>{
      if(response.statusCode>=300&&response.statusCode<400){response.resume();resolve({status:response.statusCode,headers:response.headers,body:Buffer.alloc(0)});return;}
      const chunks=[];let size=0;
      response.on('data',chunk=>{size+=chunk.length;if(size>maxBytes)request.destroy(new Error('Reaction response too large'));else chunks.push(chunk);});
      response.on('end',()=>resolve({status:response.statusCode,headers:response.headers,body:Buffer.concat(chunks)}));response.on('error',reject);
    });
    const timer=setTimeout(()=>request.destroy(new Error('Reaction request timed out')),timeoutMs);timer.unref?.();request.on('close',()=>clearTimeout(timer));request.on('error',reject);
  });
  if(result.status>=300&&result.status<400){if(redirects>=2||typeof result.headers.location!=='string')throw new Error('Reaction redirect refused');return publicHttpsRequest(new URL(result.headers.location,url).href,{maxBytes,timeoutMs},redirects+1);}
  return result;
}
function writeJSON(file,data){const temporary=file+'.'+crypto.randomBytes(6).toString('hex')+'.tmp';fs.writeFileSync(temporary,JSON.stringify(data,null,2),{mode:0o600});fs.renameSync(temporary,file);}
function json(file,fallback){return fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):fallback;}
export class ReactionLibrary {
  constructor({libraryRoot,workspace,allowedRoots,cwd=workspace,request=publicHttpsRequest,now=Date.now,cooldownMs=0,importRoots=[]}){
    if(!path.isAbsolute(libraryRoot)||!path.isAbsolute(workspace)||!Array.isArray(allowedRoots)||!allowedRoots.length)throw new Error('Invalid reaction context');
    this.libraryRoot=path.resolve(libraryRoot);this.workspace=fs.realpathSync(workspace);this.roots=allowedRoots.map(root=>fs.realpathSync(root));this.cwd=fs.realpathSync(cwd);this.importRoots=importRoots.map(root=>fs.realpathSync(root));
    if(!this.roots.some(root=>contains(root,this.workspace))||!this.roots.some(root=>contains(root,this.cwd)))throw new Error('Reaction workspace is outside account roots');
    Object.assign(this,{request,now,cooldownMs});
    this.stateDir=path.join(this.workspace,'.qq-reactions');this.stateFile=path.join(this.stateDir,'state.json');this.indexFile=path.join(this.libraryRoot,'index.json');
  }
  ensureDirectory(parent,relative){
    const base=fs.realpathSync(parent);let target=base;
    for(const part of relative.split(/[\\/]/u)){if(!part||part==='.'||part==='..')throw new Error('Invalid reaction directory');target=path.join(target,part);if(!fs.existsSync(target))fs.mkdirSync(target);if(!contains(base,fs.realpathSync(target))||!fs.statSync(target).isDirectory())throw new Error('Reaction directory escaped through a link');}
    return target;
  }
  init(){
    fs.mkdirSync(this.libraryRoot,{recursive:true});this.libraryRoot=fs.realpathSync(this.libraryRoot);this.indexFile=path.join(this.libraryRoot,'index.json');
    this.stateDir=this.ensureDirectory(this.workspace,'.qq-reactions');this.stateFile=path.join(this.stateDir,'state.json');
  }
  state(){if(fs.existsSync(this.stateFile)&&!contains(this.stateDir,fs.realpathSync(this.stateFile)))throw new Error('Reaction state escaped');const state=json(this.stateFile,{enabled:true,lastSelectedAt:0,recent:[]});if(typeof state.enabled!=='boolean'||!Array.isArray(state.recent)||!Number.isFinite(state.lastSelectedAt))throw new Error('Invalid reaction state');return state;}
  entries(){if(fs.existsSync(this.indexFile)&&!contains(this.libraryRoot,fs.realpathSync(this.indexFile)))throw new Error('Reaction index escaped');const data=json(this.indexFile,{version:1,entries:[]});if(data.version!==1||!Array.isArray(data.entries))throw new Error('Invalid reaction index');return data.entries;}
  status(){
    try{const entries=this.entries(),state=this.state();return {status:'ready',enabled:state.enabled,images:entries.length,selectable:entries.filter(entry=>entry.approved!==false&&Array.isArray(entry.moods)&&entry.moods.length&&this.localFile(entry)).length};}
    catch{return skip('unavailable');}
  }
  async locked(action){
    this.init();const locks=[path.join(this.libraryRoot,'.write.lock'),path.join(this.stateDir,'.write.lock')],held=[];
    try{
      for(const file of locks){
        let descriptor;
        try{descriptor=fs.openSync(file,'wx',0o600);}
        catch(error){
          if(error.code!=='EEXIST')throw error;
          const old=fs.readFileSync(file,'utf8');let dead=false;
          try{const owner=JSON.parse(old);if(Number.isSafeInteger(owner.pid)&&owner.pid>0)try{process.kill(owner.pid,0);}catch(error){dead=error.code==='ESRCH';}}catch{}
          if(!dead||fs.readFileSync(file,'utf8')!==old)return skip('busy');
          fs.unlinkSync(file);descriptor=fs.openSync(file,'wx',0o600);
        }
        const ownership=JSON.stringify({pid:process.pid,nonce:crypto.randomBytes(8).toString('hex')});fs.writeFileSync(descriptor,ownership);fs.closeSync(descriptor);held.push({file,ownership});
      }
      return await action();
    }finally{for(const {file,ownership} of held)if(fs.existsSync(file)&&fs.readFileSync(file,'utf8')===ownership)fs.unlinkSync(file);}
  }
  localFile(entry){
    if(typeof entry?.file!=='string'||path.isAbsolute(entry.file))return null;
    const candidate=path.resolve(this.libraryRoot,entry.file);if(!contains(this.libraryRoot,candidate)||!fs.existsSync(candidate))return null;
    const real=fs.realpathSync(candidate);return contains(this.libraryRoot,real)&&fs.statSync(real).isFile()?real:null;
  }
  store(bytes,metadata){
    const ext=imageExtension(bytes);if(!ext||metadata.source==='search'&&bytes.length>8*1024*1024)throw new Error('Unsupported reaction image');
    const id=hash(bytes),folder=this.ensureDirectory(this.libraryRoot,'images'),file=path.join(folder,id+ext);
    if(!fs.existsSync(file))fs.writeFileSync(file,bytes,{flag:'wx',mode:0o600});
    const entries=this.entries(),existing=entries.find(entry=>entry.id===id);
    if(existing&&metadata.approved===false)return existing;
    if(existing&&!metadata.description)metadata={...metadata,description:existing.description};
    const entry={...existing,...metadata,moods:[...new Set([...(existing?.moods||[]),...(metadata.moods||[])])],id,file:path.relative(this.libraryRoot,file)};
    if(existing)entries[entries.indexOf(existing)]=entry;else entries.push(entry);
    writeJSON(this.indexFile,{version:1,entries});return entry;
  }
  async setEnabled(enabled){
    try{return await this.locked(()=>{const state=this.state();state.enabled=enabled;writeJSON(this.stateFile,state);return {status:'saved',enabled};});}catch{return skip('unavailable');}
  }
  async importImage({file,mood,query='',approved=true}){
    if(!(mood in MOODS)&&mood!==null)return skip('invalid_mood');
    try{return await this.locked(()=>{
      const real=fs.realpathSync(file);if(![...this.roots,...this.importRoots].some(root=>contains(root,real)))return skip('outside_account');
      if(!fs.statSync(real).isFile())return skip('invalid_image');
      const entry=this.store(fs.readFileSync(real),{moods:mood?[mood]:[],description:String(query).slice(0,120),source:'import',approved});return {status:'imported',id:entry.id};
    });}catch{return skip('unavailable');}
  }
  async pick({mood,query='',requested=false}){
    if(!Object.hasOwn(MOODS,mood)||typeof query!=='string'||query.length>120)return skip('invalid_request');
    try{return await this.locked(async()=>{
      const state=this.state();if(!state.enabled)return skip('disabled');
      if(!requested&&this.cooldownMs>0&&state.lastSelectedAt&&this.now()-state.lastSelectedAt<this.cooldownMs)return skip('cooldown');
      const recent=requested?[]:state.recent.slice(-3),queryWords=query.toLowerCase().split(/\s+/u).filter(Boolean);
      const scored=this.entries().filter(entry=>entry.approved!==false&&Array.isArray(entry.moods)&&entry.moods.includes(mood)).map(entry=>({entry,file:this.localFile(entry),score:queryWords.reduce((score,word)=>score+(String(entry.description||'').toLowerCase().includes(word)?1:0),0)})).filter(item=>item.file).sort((a,b)=>Number(recent.includes(a.entry.id))-Number(recent.includes(b.entry.id))||b.score-a.score||recent.lastIndexOf(a.entry.id)-recent.lastIndexOf(b.entry.id));
      let entry=scored[0]?.entry,source='local';
      if(!entry){
        const url=new URL('https://memecub.com/api/v1/search');url.search=new URLSearchParams({q:MOODS[mood],kind:'meme',limit:'5',min_size:'150'});
        const response=await this.request(url.href,{maxBytes:262144,timeoutMs:8000});if(response.status!==200||response.body.length>262144)return skip('search_unavailable');
        const data=JSON.parse(response.body.toString('utf8'));if(!Array.isArray(data.data))return skip('no_match');
        const candidate=data.data.find(item=>typeof item.url==='string'&&!item.private&&!item.profane&&(!item.license?.attribution_required||typeof item.attribution==='string'&&item.attribution.trim())&&(()=>{try{return reactionURL(item.url).hostname==='gpic.code-nav.cn';}catch{return false;}})());
        if(!candidate)return skip('no_match');
        const image=await this.request(candidate.url,{maxBytes:8*1024*1024,timeoutMs:8000});
        if(image.status!==200||!String(image.headers['content-type']||'').toLowerCase().startsWith('image/')||!imageExtension(image.body)||image.body.length>8*1024*1024)return skip('invalid_image');
        entry=this.store(image.body,{moods:[mood],description:String(candidate.title_zh||candidate.title||MOODS[mood]).slice(0,120),source:'search',sourceUrl:candidate.url,attribution:candidate.license?.attribution_required?candidate.attribution:'',approved:true});source='search';
      }
      const file=this.localFile(entry);if(!file)return skip('missing_image');
      const bytes=fs.readFileSync(file),ext=imageExtension(bytes);if(!ext||hash(bytes)!==entry.id)return skip('invalid_image');
      const folder=this.ensureDirectory(this.cwd,'.qq-outgoing/reactions'),output=path.join(folder,entry.id+ext);
      if(fs.existsSync(output)&&!contains(fs.realpathSync(folder),fs.realpathSync(output)))return skip('outside_account');
      fs.copyFileSync(file,output);state.lastSelectedAt=this.now();state.recent=[...state.recent,entry.id].slice(-12);writeJSON(this.stateFile,state);
      return {status:'selected',path:output,source,...(entry.attribution?{attribution:entry.attribution}:{})};
    });}catch{return skip('unavailable');}
  }
}
