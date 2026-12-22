import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ReactionLibrary,MOODS } from '../../skills/qq-reactions/scripts/reaction-library.mjs';

const CACHE_LIMIT=256;
const commonFields=['action','requestId','cwd'];
const fields={pick:new Set([...commonFields,'mood','query','requested']),status:new Set(commonFields),import:new Set([...commonFields,'file','mood','query','confirmShared']),off:new Set(commonFields),on:new Set(commonFields)};
const contains=(root,file)=>{const relative=path.relative(root,file);return !relative||!path.isAbsolute(relative)&&relative!=='..'&&!relative.startsWith('..'+path.sep);};
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&[Object.prototype,null].includes(Object.getPrototypeOf(value));
const invalid=()=>new Error('表情请求参数或账号目录无效');

/** ASCII-safe HTTP JSON; escaping UTF-16 code units preserves JSON data exactly. */
export function reactionJSON(value){return JSON.stringify(value)?.replace(/[\u0080-\uffff]/g,character=>'\\u'+character.charCodeAt(0).toString(16).padStart(4,'0'));}

/** A data-only capability bound to one currently paired account and its directories. */
export class ReactionBroker {
  constructor({users,libraryRoot,baseUrl,createLibrary=options=>new ReactionLibrary(options)}){
    const base=new URL(baseUrl);
    if(typeof users!=='function'||typeof libraryRoot!=='function'||typeof createLibrary!=='function'||base.protocol!=='http:'||base.hostname!=='127.0.0.1'||base.username||base.password||base.search||base.hash||base.pathname!=='/')throw new Error('表情服务配置无效');
    this.users=users;this.libraryRoot=libraryRoot;this.createLibrary=createLibrary;this.endpoint=base.origin+'/api/reactions';
    this.accounts=new Map();this.tokens=new Map();this.inflight=0;
  }
  busy(){return this.inflight>0;}
  context(id){
    const user=this.users().find(user=>user.id===id);
    if(!user||typeof user.workspace!=='string'||!path.isAbsolute(user.workspace)||!Array.isArray(user.allowedRoots)||!user.allowedRoots.length||user.allowedRoots.some(root=>typeof root!=='string'||!path.isAbsolute(root)))throw invalid();
    const workspace=fs.realpathSync(user.workspace),allowedRoots=user.allowedRoots.map(root=>fs.realpathSync(root)),libraryRoot=this.libraryRoot();
    if(!fs.statSync(workspace).isDirectory()||allowedRoots.some(root=>!fs.statSync(root).isDirectory())||!allowedRoots.some(root=>contains(root,workspace))||typeof libraryRoot!=='string'||!path.isAbsolute(libraryRoot))throw invalid();
    const fingerprint=crypto.createHash('sha256').update(JSON.stringify({workspace:user.workspace,allowedRoots:user.allowedRoots,realWorkspace:workspace,realAllowedRoots:allowedRoots,libraryRoot})).digest('hex');
    return {id,workspace,allowedRoots,libraryRoot,fingerprint};
  }
  revoke(account){this.tokens.delete(account.token);if(this.accounts.get(account.id)===account)this.accounts.delete(account.id);}
  bind(user){
    let context;
    try{if(typeof user?.id!=='string'||!user.id)throw invalid();context=this.context(user.id);}catch{throw new Error('QQ 账号未绑定或目录配置已失效');}
    let account=this.accounts.get(context.id);
    if(account&&account.fingerprint!==context.fingerprint){this.revoke(account);account=null;}
    if(!account){account={id:context.id,fingerprint:context.fingerprint,token:crypto.randomBytes(32).toString('base64url'),requests:new Map()};this.accounts.set(account.id,account);this.tokens.set(account.token,account);}
    return {account,context};
  }
  client(user){const {account}=this.bind(user);return {endpoint:this.endpoint,token:account.token};}
  current(account){
    if(this.accounts.get(account.id)!==account)return null;
    try{const context=this.context(account.id);if(context.fingerprint===account.fingerprint)return {account,context};}catch{}
    this.revoke(account);return null;
  }
  authenticate(req){
    const authorization=req.headers?.authorization;
    if(typeof authorization!=='string')return null;
    const token=/^Bearer ([A-Za-z0-9_-]{43})$/i.exec(authorization)?.[1],account=this.tokens.get(token);
    if(!account)return null;
    return this.current(account);
  }
  validate(input,context){
    if(!Object.hasOwn(fields,input.action)||Object.keys(input).some(key=>!fields[input.action].has(key)))throw invalid();
    const cwd=input.cwd===undefined?context.workspace:input.cwd;
    if(typeof cwd!=='string'||!path.isAbsolute(cwd))throw invalid();
    const realCwd=fs.realpathSync(cwd);
    if(!fs.statSync(realCwd).isDirectory()||!context.allowedRoots.some(root=>contains(root,realCwd)))throw invalid();
    const options={workspace:context.workspace,allowedRoots:context.allowedRoots,cwd:realCwd,libraryRoot:context.libraryRoot};
    if(input.action==='pick'||input.action==='import'){
      const query=input.query===undefined?'':input.query,mood=input.action==='import'&&input.mood===undefined?null:input.mood;
      if(typeof query!=='string'||query.length>120||!(input.action==='import'&&mood===null)&&!Object.hasOwn(MOODS,mood))throw invalid();
      if(input.action==='pick'){
        const requested=input.requested===undefined?false:input.requested;if(typeof requested!=='boolean')throw invalid();
        return {options,parameters:{mood,query,requested}};
      }
      if(input.confirmShared!==true||typeof input.file!=='string'||!input.file||input.file.includes('\0')||/^[a-z][a-z0-9+.-]*:\/\//i.test(input.file))throw invalid();
      const file=fs.realpathSync(path.resolve(realCwd,input.file));
      if(!fs.statSync(file).isFile()||!context.allowedRoots.some(root=>contains(root,file)))throw invalid();
      return {options,parameters:{file,mood,query}};
    }
    return {options,parameters:{}};
  }
  async execute(input,context){
    let validated;
    try{validated=this.validate(input,context);}catch{return {code:400,value:{error:'表情请求参数或账号目录无效'}};}
    try{
      const library=this.createLibrary(validated.options);let value;
      if(input.action==='pick')value=await library.pick(validated.parameters);
      else if(input.action==='import')value=await library.importImage(validated.parameters);
      else if(input.action==='status')value={...await library.status(),hostNodeVersion:process.versions.node};
      else value=await library.setEnabled(input.action==='on');
      return {code:200,value};
    }catch{return {code:200,value:{status:'skipped',reason:'unavailable'}};}
  }
  async invoke(user,input){
    let bound;try{bound=this.bind(user);}catch{return {code:403,value:{error:'表情服务授权已失效'}};}
    return this.runRequest(()=>this.current(bound.account),()=>input);
  }
  async runRequest(authorize,readInput){
    const authenticated=authorize();
    if(!authenticated)return {code:403,value:{error:'表情服务授权已失效'}};
    this.inflight++;
    try{
      let input,fingerprint;
      try{
        input=await readInput();
        if(!plain(input)||typeof input.requestId!=='string'||!input.requestId||input.requestId.length>80)throw invalid();
        fingerprint=JSON.stringify(Object.fromEntries(Object.keys(input).sort().map(key=>[key,input[key]])));
      }catch{return {code:400,value:{error:'表情请求参数无效'}};}
      // Configuration may have changed while the request body was arriving.
      const current=authorize();
      if(!current||current.account!==authenticated.account)return {code:403,value:{error:'表情服务授权已失效'}};
      const {account,context}=current,existing=account.requests.get(input.requestId);
      if(existing&&existing.fingerprint!==fingerprint)return {code:409,value:{error:'该 requestId 已用于不同的表情请求'}};
      let entry=existing;
      if(!entry){
        while(account.requests.size>=CACHE_LIMIT){const removable=[...account.requests].find(([,entry])=>entry.settled);if(!removable)return {code:429,value:{error:'表情请求过多，请稍后重试'}};account.requests.delete(removable[0]);}
        entry={fingerprint,settled:false,promise:null};account.requests.set(input.requestId,entry);
        entry.promise=this.execute(input,context).finally(()=>{entry.settled=true;});
      }
      return await entry.promise;
    }finally{this.inflight--;}
  }
  async handle(req,res,{respond,body}){
    if(req.url!=='/api/reactions')return false;
    if(req.method!=='POST'){res.setHeader?.('Allow','POST');respond(res,405,{error:'表情接口仅接受 POST'});return true;}
    const result=await this.runRequest(()=>this.authenticate(req),()=>body(req));
    respond(res,result.code,result.value);return true;
  }
}
