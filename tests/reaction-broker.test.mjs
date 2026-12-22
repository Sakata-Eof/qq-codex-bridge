import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ReactionBroker,reactionJSON } from '../src/media/reaction-broker.mjs';
import { ReactionLibrary } from '../skills/qq-reactions/scripts/reaction-library.mjs';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jfXcAAAAASUVORK5CYII=','base64');
const noNetwork=()=>{throw new Error('The broker test must not access the network');};
function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'qq-reaction-broker-')),workspace=path.join(root,'A'),other=path.join(root,'B'),libraryRoot=path.join(root,'shared');
  for(const folder of [workspace,other,libraryRoot]){fs.mkdirSync(folder);if(folder!==libraryRoot){fs.mkdirSync(path.join(folder,'project'));fs.writeFileSync(path.join(folder,'happy.png'),png);}}
  t.after(()=>{assert.equal(path.dirname(root),fs.realpathSync(os.tmpdir()));assert(path.basename(root).startsWith('qq-reaction-broker-'));fs.rmSync(root,{recursive:true,force:true});});
  return {root,workspace,other,libraryRoot,users:[{id:'A',workspace,allowedRoots:[workspace]},{id:'B',workspace:other,allowedRoots:[other]}]};
}
function makeBroker(f,{request=noNetwork,decorate=()=>{}}={}){
  return new ReactionBroker({users:()=>f.users,libraryRoot:()=>f.libraryRoot,baseUrl:'http://127.0.0.1:17329',createLibrary:options=>{const library=new ReactionLibrary({...options,request});decorate(library,options);return library;}});
}
async function request(broker,token,input,{method='POST',url='/api/reactions',headers={},readBody=async()=>input}={}){
  const req={method,url,headers:{...(token?{authorization:'Bearer '+token}:{}),...headers}},res={headers:{},setHeader(name,value){this.headers[name]=value;}};let reply;
  const matched=await broker.handle(req,res,{body:readBody,respond:(_res,code,value)=>{assert.equal(reply,undefined);reply={code,value:JSON.parse(JSON.stringify(value))};}});
  return {matched,...reply,headers:res.headers};
}
test('the reaction endpoint accepts only its account capability and is scoped to this broker instance',async t=>{
  const f=fixture(t),broker=makeBroker(f),a=broker.client(f.users[0]),b=broker.client(f.users[1]);
  assert.equal(a.endpoint,'http://127.0.0.1:17329/api/reactions');assert.equal(Buffer.from(a.token,'base64url').length,32);assert.notEqual(a.token,b.token);assert.deepEqual(broker.client({id:'A'}),a);
  assert.throws(()=>broker.client({id:'unpaired'}),/未绑定/);
  const input={action:'status',requestId:'status'};
  for(const headers of [{},{authorization:'Bearer admin-token',cookie:'adminToken=admin-token'},{cookie:'adminToken='+a.token}])assert.equal((await request(broker,null,input,{headers})).code,403);
  assert.equal((await request(makeBroker(f),a.token,input)).code,403);
  const get=await request(broker,a.token,input,{method:'GET'});assert.equal(get.code,405);assert.equal(get.headers.Allow,'POST');
  const unmatched=await request(broker,a.token,input,{url:'/api/reactions?user=B',readBody:()=>{throw new Error('Must not parse an unmatched route');}});assert.equal(unmatched.matched,false);assert.equal(unmatched.code,undefined);
  const response=await request(broker,a.token,input);assert.equal(response.code,200);assert.equal(response.value.status,'ready');assert(!JSON.stringify(response).includes(a.token));
});
test('accounts share approved images but selection output and switches stay inside their own directories',async t=>{
  const f=fixture(t),contexts=[],broker=makeBroker(f,{decorate:(_library,options)=>contexts.push(options)}),a=broker.client(f.users[0]),b=broker.client(f.users[1]);
  const imported=await request(broker,a.token,{action:'import',requestId:'import',file:'happy.png',mood:'joy',query:'庆祝',confirmShared:true});assert.equal(imported.value.status,'imported');
  for(const [client,workspace] of [[a,f.workspace],[b,f.other]]){
    const cwd=path.join(workspace,'project'),selected=await request(broker,client.token,{action:'pick',requestId:'pick',cwd,mood:'joy',query:'庆祝',requested:true});
    assert.equal(selected.code,200);assert.equal(selected.value.status,'selected');assert.equal(selected.value.source,'local');assert.equal(path.dirname(selected.value.path),path.join(cwd,'.qq-outgoing','reactions'));assert(fs.readFileSync(selected.value.path).equals(png));
  }
  assert.equal((await request(broker,b.token,{action:'off',requestId:'off'})).value.enabled,false);
  assert.equal((await request(broker,a.token,{action:'status',requestId:'a-status'})).value.enabled,true);
  assert.equal((await request(broker,b.token,{action:'status',requestId:'b-status'})).value.enabled,false);
  assert.equal((await request(broker,b.token,{action:'on',requestId:'on'})).value.enabled,true);
  for(const options of contexts){assert.deepEqual(Object.keys(options).sort(),['allowedRoots','cwd','libraryRoot','workspace']);assert(options.allowedRoots.includes(options.workspace));assert.equal(options.libraryRoot,f.libraryRoot);}
});
test('input validation rejects account switching, arbitrary capabilities, unsafe directories and unconfirmed sharing',async t=>{
  const f=fixture(t);let creations=0;const broker=makeBroker(f,{decorate:()=>creations++}),a=broker.client(f.users[0]);
  const invalid=[
    {action:'status',user:'B'},{action:'status',libraryRoot:f.other},{action:'status',importRoots:[f.other]},{action:'status',url:'https://example.com/a.png'},
    {action:'status',command:'whoami'},{action:'status',program:process.execPath},{action:'status',cwd:f.other},
    {action:'pick',mood:'joy',query:'x'.repeat(121)},{action:'pick',mood:'joy',requested:'true'},{action:'pick',mood:'constructor'},
    {action:'import',file:path.join(f.workspace,'happy.png'),mood:'joy'},{action:'import',file:path.join(f.workspace,'happy.png'),confirmShared:false},
    {action:'import',file:path.join(f.other,'happy.png'),confirmShared:true},{action:'import',file:'https://example.com/image.png',confirmShared:true},
    {action:'import',file:'happy.png',confirmShared:true,approved:true},{action:'import',file:'happy.png',confirmShared:true,mood:'constructor'},
    {action:'off',requested:true},{action:'unknown'},
  ];
  for(const [index,input] of invalid.entries()){
    const result=await request(broker,a.token,{...input,requestId:'invalid-'+index});assert.equal(result.code,400,JSON.stringify(input));assert(!JSON.stringify(result.value).includes(f.root));
  }
  for(const requestId of [undefined,'','x'.repeat(81)])assert.equal((await request(broker,a.token,{action:'status',requestId})).code,400);
  assert.equal(creations,0);assert.equal(fs.existsSync(path.join(f.libraryRoot,'index.json')),false);assert.equal(fs.existsSync(path.join(f.workspace,'.qq-reactions')),false);
});
test('directory junctions cannot turn an account path into a foreign import or output directory',async t=>{
  const f=fixture(t),broker=makeBroker(f),a=broker.client(f.users[0]),link=path.join(f.workspace,'foreign');fs.symlinkSync(f.other,link,'junction');
  assert.equal((await request(broker,a.token,{action:'status',requestId:'cwd-link',cwd:link})).code,400);
  assert.equal((await request(broker,a.token,{action:'import',requestId:'file-link',file:path.join(link,'happy.png'),mood:'joy',confirmShared:true})).code,400);
  assert.equal(fs.existsSync(path.join(f.libraryRoot,'index.json')),false);
});
test('duplicate import requests share one result and changed parameters cannot repeat an operation',async t=>{
  const f=fixture(t);let imports=0;const broker=makeBroker(f,{decorate:library=>{const original=library.importImage.bind(library);library.importImage=parameters=>{imports++;return original(parameters);};}}),a=broker.client(f.users[0]),b=broker.client(f.users[1]);
  const input={action:'import',requestId:'same',file:'happy.png',mood:'joy',confirmShared:true};
  const results=await Promise.all([request(broker,a.token,input),request(broker,a.token,{...input}),request(broker,a.token,input)]);
  assert.equal(imports,1);assert.equal(results[0].value.status,'imported');assert.deepEqual(results[0],results[1]);assert.deepEqual(results[1],results[2]);
  assert.deepEqual(await request(broker,a.token,input),results[0]);assert.equal(imports,1);
  assert.equal((await request(broker,a.token,{...input,query:'changed'})).code,409);
  assert.equal((await request(broker,a.token,{action:'off',requestId:'same'})).code,409);
  assert.equal((await request(broker,b.token,input)).value.status,'imported');assert.equal(imports,2);assert.equal(broker.busy(),false);
});
test('a pending search stays busy and duplicate requests cannot start another network operation',async t=>{
  const f=fixture(t);let release,entered,calls=0;const started=new Promise(resolve=>entered=resolve),gate=new Promise(resolve=>release=resolve);
  const broker=makeBroker(f,{request:async()=>{calls++;entered();await gate;return {status:429,headers:{},body:Buffer.alloc(0)};}}),a=broker.client(f.users[0]),input={action:'pick',requestId:'pending',mood:'joy'};
  assert.equal(broker.busy(),false);const first=request(broker,a.token,input);await started;assert.equal(broker.busy(),true);
  const duplicate=request(broker,a.token,{...input});assert.equal((await request(broker,a.token,{...input,mood:'shock'})).code,409);
  assert.equal((await request(broker,a.token,{action:'status',requestId:'status'})).value.status,'ready');assert.equal(broker.busy(),true);assert.equal(calls,1);
  release();const results=await Promise.all([first,duplicate]);assert.deepEqual(results[0],results[1]);assert.equal(results[0].value.reason,'search_unavailable');assert.equal(broker.busy(),false);
  assert.deepEqual(await request(broker,a.token,input),results[0]);assert.equal(calls,1);
});
test('workspace, allowed-root and binding changes revoke the old account capability',async t=>{
  const f=fixture(t),broker=makeBroker(f),user=f.users[0],first=broker.client(user),newWorkspace=path.join(f.root,'new-A');fs.mkdirSync(newWorkspace);
  user.workspace=newWorkspace;user.allowedRoots=[newWorkspace];
  assert.equal((await request(broker,first.token,{action:'status',requestId:'old'})).code,403);
  const second=broker.client(user);assert.notEqual(first.token,second.token);assert.equal((await request(broker,second.token,{action:'status',requestId:'new'})).code,200);
  const additional=path.join(f.root,'extra-A');fs.mkdirSync(additional);user.allowedRoots.push(additional);
  assert.equal((await request(broker,second.token,{action:'status',requestId:'changed-roots'})).code,403);
  const third=broker.client(user);assert.notEqual(second.token,third.token);f.users=f.users.filter(candidate=>candidate!==user);
  assert.equal((await request(broker,third.token,{action:'status',requestId:'unbound'})).code,403);assert.throws(()=>broker.client(user),/未绑定/);
  assert.equal(fs.existsSync(path.join(newWorkspace,'.qq-reactions')),false);
});
test('configuration is rechecked after a delayed request body without acting on a newly assigned workspace',async t=>{
  const f=fixture(t);let release,entered,creations=0;const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve),broker=makeBroker(f,{decorate:()=>creations++}),a=broker.client(f.users[0]);
  const operation=request(broker,a.token,null,{readBody:async()=>{entered();await gate;return {action:'off',requestId:'delayed'};}});await started;assert.equal(broker.busy(),true);
  const moved=path.join(f.root,'moved-A');fs.mkdirSync(moved);f.users[0].workspace=moved;f.users[0].allowedRoots=[moved];release();
  assert.equal((await operation).code,403);assert.equal(creations,0);assert.equal(broker.busy(),false);assert.equal(fs.existsSync(path.join(moved,'.qq-reactions')),false);
});
test('status reports host metadata without selecting, searching or modifying account state',async t=>{
  const f=fixture(t),library=new ReactionLibrary({libraryRoot:f.libraryRoot,workspace:f.workspace,allowedRoots:[f.workspace],request:noNetwork});await library.importImage({file:path.join(f.workspace,'happy.png'),mood:'joy'});
  const broker=makeBroker(f),a=broker.client(f.users[0]),indexBefore=fs.readFileSync(library.indexFile,'utf8');assert.equal(fs.existsSync(library.stateFile),false);
  for(let index=0;index<3;index++){
    const result=await request(broker,a.token,{action:'status',requestId:'read-'+index});assert.equal(result.code,200);assert.deepEqual(result.value,{status:'ready',enabled:true,images:1,selectable:1,hostNodeVersion:process.versions.node});
  }
  assert.equal(fs.existsSync(library.stateFile),false);assert.equal(fs.readFileSync(library.indexFile,'utf8'),indexBefore);assert.equal(fs.existsSync(path.join(f.workspace,'.qq-outgoing')),false);
  await request(broker,a.token,{action:'off',requestId:'off'});const stateBefore=fs.readFileSync(library.stateFile,'utf8');await request(broker,a.token,{action:'status',requestId:'read-disabled'});assert.equal(fs.readFileSync(library.stateFile,'utf8'),stateBefore);
});
test('operational and parsing failures return safe errors without private paths or tokens',async t=>{
  const f=fixture(t),broker=new ReactionBroker({users:()=>f.users,libraryRoot:()=>f.libraryRoot,baseUrl:'http://127.0.0.1:17329',createLibrary:()=>{throw new Error('Private path: '+f.other);}}),a=broker.client(f.users[0]);
  const failed=await request(broker,a.token,{action:'off',requestId:'unavailable'});assert.equal(failed.code,200);assert.deepEqual(failed.value,{status:'skipped',reason:'unavailable'});
  const malformed=await request(broker,a.token,null,{readBody:()=>{throw new Error(f.other+' '+a.token);}});assert.equal(malformed.code,400);
  for(const result of [failed,malformed]){assert(!JSON.stringify(result).includes(f.root));assert(!JSON.stringify(result).includes(a.token));}assert.equal(broker.busy(),false);
});
test('a full request cache retains in-flight results and rejects extra work until a slot is available',async t=>{
  const f=fixture(t);let release,entered,calls=0;const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve);
  const broker=makeBroker(f,{decorate:library=>{const original=library.status.bind(library);library.status=async()=>{if(++calls===256)entered();await gate;return original();};}}),a=broker.client(f.users[0]);
  const pending=Array.from({length:256},(_,index)=>request(broker,a.token,{action:'status',requestId:'pending-'+index}));await started;
  const duplicate=request(broker,a.token,{action:'status',requestId:'pending-0'});assert.equal((await request(broker,a.token,{action:'status',requestId:'overflow'})).code,429);assert.equal(calls,256);assert.equal(broker.busy(),true);
  release();const results=await Promise.all(pending),replayed=await duplicate;assert.deepEqual(replayed,results[0]);assert.equal(broker.busy(),false);
  assert.equal((await request(broker,a.token,{action:'status',requestId:'after-completion'})).code,200);assert.equal(calls,257);
});
test('trusted invocation and HTTP share the same duplicate and conflicting request records',async t=>{
  const f=fixture(t);let imports=0,switches=0;const broker=makeBroker(f,{decorate:library=>{
    const importImage=library.importImage.bind(library),setEnabled=library.setEnabled.bind(library);
    library.importImage=parameters=>{imports++;return importImage(parameters);};library.setEnabled=enabled=>{switches++;return setEnabled(enabled);};
  }}),user=f.users[0],a=broker.client(user),input={action:'import',requestId:'tool:import',file:'happy.png',mood:'joy',confirmShared:true};
  const [first,http,duplicate]=await Promise.all([broker.invoke(user,input),request(broker,a.token,{...input}),broker.invoke({id:user.id},{...input})]);
  assert.equal(first.code,200);assert.equal(first.value.status,'imported');assert.deepEqual(first,duplicate);assert.deepEqual(first,{code:http.code,value:http.value});assert.equal(imports,1);
  assert.equal((await broker.invoke(user,{...input,query:'changed'})).code,409);assert.equal((await request(broker,a.token,{...input,mood:'shock'})).code,409);
  const off={action:'off',requestId:'http:first'},httpFirst=await request(broker,a.token,off),hostDuplicate=await broker.invoke(user,{...off});
  assert.deepEqual(hostDuplicate,{code:httpFirst.code,value:httpFirst.value});assert.equal(switches,1);
  assert.equal((await broker.invoke(user,{action:'status',requestId:'cannot-switch',user:'B'})).code,400);
  assert(!JSON.stringify(first).includes(a.token));assert.equal(broker.busy(),false);
});
test('trusted invocation contributes to busy while cross-transport duplicates wait on one search',async t=>{
  const f=fixture(t);let release,entered,calls=0;const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve);
  const broker=makeBroker(f,{request:async()=>{calls++;entered();await gate;return {status:429,headers:{},body:Buffer.alloc(0)};}}),user=f.users[0],a=broker.client(user),input={action:'pick',requestId:'tool:pending',mood:'joy'};
  const first=broker.invoke(user,input);assert.equal(broker.busy(),true);await started;
  const http=request(broker,a.token,{...input}),duplicate=broker.invoke(user,{...input});assert.equal(broker.busy(),true);
  assert.equal((await broker.invoke(user,{...input,requested:true})).code,409);assert.equal(calls,1);
  release();const [result,httpResult,repeated]=await Promise.all([first,http,duplicate]);
  assert.deepEqual(result,repeated);assert.deepEqual(result,{code:httpResult.code,value:httpResult.value});assert.equal(result.value.reason,'search_unavailable');assert.equal(calls,1);assert.equal(broker.busy(),false);
});
test('trusted invocation refreshes directory binding and cannot reuse the old workspace cache or token',async t=>{
  const f=fixture(t);let creations=0;const broker=makeBroker(f,{decorate:()=>creations++}),user=f.users[0],input={action:'off',requestId:'tool:directory'};
  assert.equal((await broker.invoke(user,input)).value.enabled,false);const oldClient=broker.client(user);
  const moved=path.join(f.root,'moved-by-host');fs.mkdirSync(moved);user.workspace=moved;user.allowedRoots=[moved];
  assert.equal((await broker.invoke(user,{...input})).value.enabled,false);assert.equal(creations,2);assert.equal(JSON.parse(fs.readFileSync(path.join(moved,'.qq-reactions','state.json'),'utf8')).enabled,false);
  assert.equal((await request(broker,oldClient.token,input)).code,403);const newClient=broker.client(user);assert.notEqual(newClient.token,oldClient.token);
  assert.equal((await request(broker,newClient.token,{...input})).value.enabled,false);assert.equal(creations,2);
  f.users=f.users.filter(candidate=>candidate!==user);assert.equal((await broker.invoke(user,{action:'status',requestId:'unbound'})).code,403);assert.equal((await broker.invoke({id:'never-bound'},{action:'status',requestId:'never'})).code,403);assert.equal(creations,2);assert.equal(broker.busy(),false);
});
test('reaction HTTP JSON stays ASCII and round-trips Unicode keys, paths, emoji and UTF-16 surrogates',()=>{
  const value={'中文键':'C:\\用户\\表情库\\开心😀.png',description:'café e\u0301\u2028\u2029',surrogates:['\ud800','\udfff','\ud83d\ude42'],ascii:'ASCII "quote" \\ slash\n\t\u007f',nested:{enabled:true,count:12,missing:null}};
  const wire=reactionJSON(value);assert.equal(/[^\x00-\x7f]/.test(wire),false);assert(wire.includes('\\ud83d\\ude00'));assert.deepEqual(JSON.parse(wire),value);assert.deepEqual(JSON.parse(reactionJSON({result:value})),{result:value});
  assert.equal(reactionJSON(undefined),JSON.stringify(undefined));assert.equal(reactionJSON(null),'null');assert.equal(reactionJSON('plain ASCII'),'"plain ASCII"');
});
