import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source=fs.readFileSync(new URL('../public/setup.js',import.meta.url),'utf8');
const turn=()=>new Promise(resolve=>setImmediate(resolve));
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
async function browser(intercept=()=>{}){
  const elements=new Map(),calls=[],entries={A:[{id:'a1',text:'ONLY A',created:'2026-10-01'}],B:[{id:'b1',text:'ONLY B',created:'2026-10-02'}]},revisions={A:'a-v1',B:'b-v1'},automatic={A:{enabled:true,reviewEveryTurns:10},B:{enabled:true,reviewEveryTurns:10}};
  const sleeps={A:{enabled:true,time:'03:00',timeZone:'Asia/Hong_Kong'},B:{enabled:true,time:'03:00',timeZone:'Asia/Hong_Kong'}};
  function element(tag='div'){
    return {tag,children:[],dataset:{},value:'',hidden:false,disabled:false,_text:'',attributes:{},
      get textContent(){return this._text+this.children.map(node=>node.textContent).join('');},set textContent(value){this._text=String(value);this.children=[];},
      set id(value){this._id=value;elements.set(value,this);},get id(){return this._id;},
      append(...nodes){for(const node of nodes){node.parent=this;this.children.push(node);}},
      replaceChildren(...nodes){this._text='';this.children=[];this.append(...nodes);},
      remove(){if(this.parent)this.parent.children=this.parent.children.filter(node=>node!==this);},
      focus(){this.focused=true;},
      setAttribute(name,value){this.attributes[name]=value;}};
  }
  const users=['A','B'].map(id=>({id,label:'账号 '+id,workspace:'workspace-'+id,sessions:[]}));
  const status={users,appId:'test',sandbox:false,globalMemory:'SHARED',logs:[],pairingCodes:[],qq:'READY',codex:'test'};
  const context=vm.createContext({document:{hidden:false,createElement:element,getElementById(id){if(!elements.has(id))elements.set(id,element());return elements.get(id);},addEventListener(){}},setInterval(){},console,qqUI:{async request(url,body){
    calls.push({url,body});const result=intercept(url,body);if(result!==undefined)return result;
    if(url==='/api/status')return status;
    const user=body?.user||new URL(url,'http://localhost').searchParams.get('user');
    if(url.startsWith('/api/memory/private')){
      if(body){
        assert.equal(body.revision,revisions[user]);
        if(body.action==='update')entries[user]=entries[user].map(entry=>entry.id===body.id?{...entry,text:body.text.trim()}:entry);
        if(body.action==='add')entries[user].push({id:'new-'+user,text:body.text.trim(),created:'2026-10-26'});
        if(body.action==='remove')entries[user]=entries[user].filter(entry=>entry.id!==body.id);
        if(body.action==='configure')automatic[user]=structuredClone(body.automatic);
        if(body.action==='configure-sleep')sleeps[user]=structuredClone(body.sleep);
        revisions[user]+='-next';
      }
      return structuredClone({user,entries:entries[user],revision:revisions[user],automatic:automatic[user],sleep:sleeps[user]});
    }
    throw new Error('Unexpected request '+url);
  }}});
  vm.runInContext(source,context);await turn();
  return {context,elements,calls,entries,automatic,sleeps,status,state:id=>vm.runInContext(`privateMemoryCards.get('${id}')`,context),refresh:()=>vm.runInContext('refresh()',context)};
}
function editMemory(state,id,text){
  const edit=state.edits.get(id);edit.editButton.onclick();
  if(text!==undefined){edit.input.value=text;edit.input.oninput();}
  return edit;
}
function editSleep(state,enabled,time){state.sleepEnabled.checked=enabled;state.sleepEnabled.onchange();state.sleepTime.value=time;state.sleepTime.oninput();}

test('management page loads separate account memories without copying shared memory',async()=>{
  const b=await browser(),a=b.state('A'),other=b.state('B');
  assert.equal(a.edits.get('a1').input.value,'ONLY A');assert.equal(other.edits.get('b1').input.value,'ONLY B');assert.equal(a.edits.has('b1'),false);
  assert.equal(b.elements.get('globalMemory').value,'SHARED');assert.equal(a.summary.textContent,'1 / 40 条 · 6 / 8000 字符');
  b.status.users=[];await b.refresh();assert.equal(b.elements.get('privateMemoryEmpty').hidden,false);assert.equal(b.elements.get('privateMemories').children.length,0);
});
test('polling preserves account drafts and saving one entry preserves other drafts',async()=>{
  const b=await browser(),a=b.state('A'),other=b.state('B');
  a.addInput.value='unfinished new memory';editMemory(a,'a1','changed A');editMemory(other,'b1','unfinished B');
  b.status.users[0].workspace='changed-directory';await b.refresh();assert.equal(b.state('A'),a);assert.equal(a.edits.get('a1').input.value,'changed A');
  await a.edits.get('a1').save.onclick();
  assert.equal(b.entries.A[0].text,'changed A');assert.equal(b.entries.B[0].text,'ONLY B');assert.equal(other.edits.get('b1').input.value,'unfinished B');assert.equal(a.addInput.value,'unfinished new memory');
  const write=b.calls.find(call=>call.body?.action==='update');assert.equal(write.body.user,'A');assert.equal(write.body.id,'a1');assert.equal(write.body.revision,'a-v1');
});
test('saved memories are read first and editing can be cancelled or saved explicitly',async()=>{
  const b=await browser(),a=b.state('A');let edit=a.edits.get('a1');
  assert.equal(edit.content.tag,'p');assert.equal(edit.content.textContent,'ONLY A');assert.equal(edit.content.hidden,false);assert.equal(edit.editor.hidden,true);assert.equal(edit.editing,false);
  edit=editMemory(a,'a1','temporary change');
  assert.equal(edit.editor.hidden,false);assert.equal(edit.content.hidden,true);assert.equal(edit.editing,true);assert.equal(edit.input.focused,true);assert.equal(b.calls.filter(call=>call.body).length,0);
  edit.cancelEdit.onclick();
  assert.equal(edit.input.value,'ONLY A');assert.equal(edit.content.textContent,'ONLY A');assert.equal(edit.content.hidden,false);assert.equal(edit.editor.hidden,true);assert.equal(edit.editing,false);assert.equal(b.calls.filter(call=>call.body).length,0);
  await editMemory(a,'a1','saved change').save.onclick();edit=a.edits.get('a1');
  assert.equal(edit.content.textContent,'saved change');assert.equal(edit.content.hidden,false);assert.equal(edit.editor.hidden,true);assert.equal(edit.editing,false);assert.equal(b.entries.A[0].text,'saved change');
});

test('saving another memory preserves open editors and their unsaved text',async()=>{
  const b=await browser(),a=b.state('A');a.addInput.value='second entry';await a.add.onclick();
  editMemory(a,'a1','keep this draft');await editMemory(a,'new-A','saved second entry').save.onclick();
  let first=a.edits.get('a1');assert.equal(first.input.value,'keep this draft');assert.equal(first.content.textContent,'ONLY A');assert.equal(first.editing,true);assert.equal(first.editor.hidden,false);assert.equal(a.edits.get('new-A').editing,false);
  first.cancelEdit.onclick();editMemory(a,'a1');await editMemory(a,'new-A','another second entry').save.onclick();
  first=a.edits.get('a1');assert.equal(first.input.value,'ONLY A');assert.equal(first.editing,true);assert.equal(first.editor.hidden,false);assert.equal(b.entries.A[0].text,'ONLY A');
});

test('account editor adds, validates and explicitly confirms removing a single entry',async()=>{
  const b=await browser(),a=b.state('A');a.addInput.value='   ';await a.add.onclick();assert.equal(b.calls.filter(call=>call.body).length,0);assert.match(a.message.textContent,/1–2000/);
  a.addInput.value='  new private entry  ';await a.add.onclick();assert.equal(a.addInput.value,'');assert.equal(a.edits.get('new-A').input.value,'new private entry');
  const edit=a.edits.get('new-A');edit.remove.onclick();assert.equal(edit.remove.textContent,'确认删除');assert.equal(b.entries.A.length,2);
  edit.cancel.onclick();assert.equal(edit.remove.textContent,'删除');edit.remove.onclick();await edit.remove.onclick();
  assert.equal(b.entries.A.length,1);assert.equal(b.entries.B.length,1);assert.match(a.message.textContent,/已删除/);
});
test('a delayed account read cannot overwrite another account and failed reads recover explicitly',async()=>{
  const pending=deferred();let hold=true;
  const b=await browser(url=>hold&&url.includes('user=A')?pending.promise:undefined);
  assert.equal(b.state('A').busy,true);assert.equal(b.state('B').edits.get('b1').input.value,'ONLY B');
  pending.reject(new Error('账号读取暂不可用'));await turn();assert.equal(b.state('A').loaded,false);assert.equal(b.state('A').add.disabled,true);assert.match(b.state('A').message.textContent,/读取失败/);
  hold=false;await b.state('A').refresh.onclick();assert.equal(b.state('A').edits.get('a1').input.value,'ONLY A');assert.equal(b.state('A').add.disabled,false);
});
test('a stale write keeps drafts, blocks replay and reload discards them only after confirmation',async()=>{
  let rejectWrite=true;
  const b=await browser((url,body)=>body&&rejectWrite?Promise.reject(new Error('记忆已被 QQ 或其他页面修改，请刷新后重试')):undefined),a=b.state('A');
  await editMemory(a,'a1','unsaved draft').save.onclick();
  assert.equal(a.edits.get('a1').input.value,'unsaved draft');assert.equal(a.add.disabled,true);assert.match(a.message.textContent,/草稿已保留/);
  await a.edits.get('a1').save.onclick();await b.refresh();assert.equal(b.calls.filter(call=>call.body).length,1);
  await a.refresh.onclick();assert.match(a.refresh.textContent,/确认丢弃草稿/);assert.equal(a.edits.get('a1').input.value,'unsaved draft');
  a.cancelRefresh.onclick();assert.equal(a.edits.get('a1').input.value,'unsaved draft');
  rejectWrite=false;b.entries.A[0].text='QQ changed this';await a.refresh.onclick();await a.refresh.onclick();
  assert.equal(a.edits.get('a1').input.value,'QQ changed this');assert.equal(a.add.disabled,false);
});
test('uncertain writes lock controls until readback and never submit twice',async()=>{
  const pending=deferred();const b=await browser((url,body)=>body?pending.promise:undefined),a=b.state('A');
  a.addInput.value='new draft';const write=a.add.onclick();assert.equal(a.add.disabled,true);assert.equal(a.refresh.disabled,true);
  await a.add.onclick();await a.refresh.onclick();assert.equal(b.calls.filter(call=>call.body).length,1);
  pending.reject(new Error('操作请求超时，结果尚未确认'));await write;assert.equal(a.addInput.value,'new draft');assert.equal(a.add.disabled,true);assert.equal(a.refresh.disabled,false);
});
test('late responses for removed account cards are ignored after account rebinding',async()=>{
  const pending=deferred();let hold=true;
  const b=await browser(url=>hold&&url.includes('user=A')?pending.promise:undefined),old=b.state('A');
  b.status.users=b.status.users.filter(user=>user.id!=='A');await b.refresh();hold=false;b.status.users.push({id:'A',label:'A rebound',workspace:'new',sessions:[]});await b.refresh();await turn();
  pending.resolve({user:'A',revision:'obsolete',entries:[{id:'old',text:'obsolete'}]});await turn();assert.notEqual(b.state('A'),old);assert.equal(b.state('A').edits.has('old'),false);assert.equal(b.state('A').edits.get('a1').input.value,'ONLY A');
});

test('automatic memory settings save explicitly per account and preserve text drafts',async()=>{
  const pending=deferred();const b=await browser((url,body)=>body?.action==='configure'?pending.promise:undefined),a=b.state('A');
  assert.equal(a.automaticEnabled.checked,true);assert.equal(a.reviewEveryTurns.value,'10');assert.match(a.automaticStatus.textContent,/已开启/);
  editMemory(a,'a1','unsaved entry');a.addInput.value='unfinished new entry';a.automaticEnabled.checked=false;a.automaticEnabled.onchange();a.reviewEveryTurns.value='25';a.reviewEveryTurns.oninput();
  assert.equal(a.automaticDraft.hidden,false);assert.equal(b.calls.filter(call=>call.body).length,0);assert.match(a.automaticStatus.textContent,/已开启/);
  await b.refresh();assert.equal(a.automaticEnabled.checked,false);assert.equal(a.reviewEveryTurns.value,'25');
  const write=a.saveAutomatic.onclick();assert.equal(a.automaticEnabled.disabled,true);assert.equal(a.reviewEveryTurns.disabled,true);assert.equal(a.saveAutomatic.disabled,true);assert.equal(a.add.disabled,true);assert.match(a.automaticStatus.textContent,/已开启/);
  assert.deepEqual(JSON.parse(JSON.stringify(b.calls.at(-1).body)),{user:'A',revision:'a-v1',action:'configure',automatic:{enabled:false,reviewEveryTurns:25}});
  pending.resolve({user:'A',revision:'a-v2',entries:structuredClone(b.entries.A),automatic:{enabled:false,reviewEveryTurns:25}});await write;
  assert.match(a.automaticStatus.textContent,/已关闭/);assert.match(a.automaticStatus.textContent,/现有记忆仍会加载/);assert.equal(a.automaticDraft.hidden,true);assert.equal(a.automaticEnabled.disabled,false);
  assert.equal(a.edits.get('a1').input.value,'unsaved entry');assert.equal(a.edits.get('a1').editing,true);assert.equal(a.edits.get('a1').editor.hidden,false);assert.equal(a.addInput.value,'unfinished new entry');assert.equal(b.state('B').automaticEnabled.checked,true);assert.match(a.message.textContent,/设置已保存/);
});

test('saving an entry retains unsaved automatic settings without applying them',async()=>{
  const b=await browser(),a=b.state('A');a.automaticEnabled.checked=false;a.automaticEnabled.onchange();a.reviewEveryTurns.value='17';a.reviewEveryTurns.oninput();
  await editMemory(a,'a1','edited A').save.onclick();
  assert.equal(a.automaticEnabled.checked,false);assert.equal(a.reviewEveryTurns.value,'17');assert.equal(a.automaticDraft.hidden,false);assert.equal(a.automaticSaved.enabled,true);assert.match(a.automaticStatus.textContent,/已开启/);assert.equal(b.calls.some(call=>call.body?.action==='configure'),false);
  await a.saveAutomatic.onclick();assert.equal(b.automatic.A.enabled,false);assert.equal(b.automatic.A.reviewEveryTurns,17);assert.equal(b.automatic.B.enabled,true);assert.equal(a.edits.get('a1').input.value,'edited A');
});

test('automatic review interval rejects invalid values without sending writes',async()=>{
  const b=await browser(),a=b.state('A');
  for(const value of ['0','201','1.5','not a number']){a.reviewEveryTurns.value=value;await a.saveAutomatic.onclick();assert.match(a.message.textContent,/1–200/);}
  assert.equal(b.calls.filter(call=>call.body).length,0);assert.match(a.automaticStatus.textContent,/已开启/);
});

for(const failure of ['记忆已被其他页面修改，请刷新后重试','操作请求超时，结果尚未确认'])test(`failed automatic settings preserve all drafts and block replay: ${failure}`,async()=>{
  const b=await browser((url,body)=>body?.action==='configure'?Promise.reject(new Error(failure)):undefined),a=b.state('A');
  a.automaticEnabled.checked=false;a.automaticEnabled.onchange();a.reviewEveryTurns.value='14';a.reviewEveryTurns.oninput();editMemory(a,'a1','draft survives');
  await a.saveAutomatic.onclick();assert.equal(a.automaticEnabled.checked,false);assert.equal(a.reviewEveryTurns.value,'14');assert.equal(a.edits.get('a1').input.value,'draft survives');assert.match(a.automaticStatus.textContent,/已开启/);assert.match(a.message.textContent,/草稿已保留/);
  assert.equal(a.automaticEnabled.disabled,true);assert.equal(a.reviewEveryTurns.disabled,true);assert.equal(a.saveAutomatic.disabled,true);await a.saveAutomatic.onclick();await b.refresh();assert.equal(b.calls.filter(call=>call.body).length,1);
});

test('refresh confirms discarding automatic settings and keeps them after read failure',async()=>{
  let fail=false;const b=await browser(url=>fail&&url.includes('user=A')?Promise.reject(new Error('offline')):undefined),a=b.state('A');
  a.automaticEnabled.checked=false;a.automaticEnabled.onchange();a.reviewEveryTurns.value='31';a.reviewEveryTurns.oninput();const reads=b.calls.filter(call=>call.url.includes('user=A')).length;
  await a.refresh.onclick();assert.match(a.refresh.textContent,/确认丢弃草稿/);assert.equal(b.calls.filter(call=>call.url.includes('user=A')).length,reads);a.cancelRefresh.onclick();assert.equal(a.automaticEnabled.checked,false);assert.equal(a.reviewEveryTurns.value,'31');
  fail=true;await a.refresh.onclick();await a.refresh.onclick();assert.match(a.message.textContent,/读取失败/);assert.equal(a.automaticEnabled.checked,false);assert.equal(a.reviewEveryTurns.value,'31');assert.equal(a.automaticDraft.hidden,false);
  fail=false;await a.refresh.onclick();await a.refresh.onclick();assert.equal(a.automaticEnabled.checked,true);assert.equal(a.reviewEveryTurns.value,'10');assert.equal(a.automaticDraft.hidden,true);
});

test('automatic provenance renders category and evidence as literal text and keeps editor actions',async()=>{
  const text='<img src=x onerror="alert(1)"> A durable <plain> preference\nwith a second line',evidence='<img src=x onerror="alert(1)"> user explicitly prefers <plain> text',sourceMessage='<script>message</script>';
  const b=await browser(url=>url.includes('user=A')?{user:'A',revision:'a-v1',automatic:{enabled:false,reviewEveryTurns:12},entries:[{id:'a1',text,origin:'automatic',manualEdited:true,category:'preference',evidence,source:{messageId:sourceMessage,threadId:'t1'}}]}:undefined),a=b.state('A'),edit=a.edits.get('a1');
  assert.match(edit.meta.textContent,/自动提炼/);assert.match(edit.meta.textContent,/已手动编辑/);assert.match(edit.meta.textContent,/长期偏好/);assert.equal(edit.content.textContent,text);assert.equal(edit.content.children.length,0);assert.equal(edit.input.value,text);assert.equal(edit.save.textContent,'保存修改');
  assert.equal(edit.evidence.tag,'details');assert.equal(edit.evidence.children[1].textContent,evidence);assert.equal(edit.evidence.children[1].children.length,0);assert.equal(edit.evidence.children[2].textContent,'来源消息：'+sourceMessage);assert.equal(edit.evidence.children[2].children.length,0);assert.match(a.automaticStatus.textContent,/已关闭/);assert.match(b.state('B').edits.get('b1').meta.textContent,/手动添加/);
});

test('memory snapshots without automatic policy use backward-compatible defaults',async()=>{
  const b=await browser(url=>url.includes('user=A')?{user:'A',revision:'old-api',entries:[]}:undefined),a=b.state('A');
  assert.equal(a.loaded,true);assert.equal(a.automaticEnabled.checked,true);assert.equal(a.reviewEveryTurns.value,'10');assert.equal(a.automaticDraft.hidden,true);
  assert.equal(a.sleepEnabled.checked,true);assert.equal(a.sleepTime.value,'03:00');assert.equal(a.sleepSaved.timeZone,'Asia/Hong_Kong');assert.equal(a.sleepDraft.hidden,true);
});

test('sleep settings save only for their account and preserve every other draft',async()=>{
  const b=await browser(),a=b.state('A');editSleep(a,false,'04:30');editMemory(a,'a1','unfinished entry');a.addInput.value='unfinished addition';a.automaticEnabled.checked=false;a.automaticEnabled.onchange();
  assert.equal(a.sleepDraft.hidden,false);assert.equal(b.calls.filter(call=>call.body).length,0);assert.match(a.sleepStatus.textContent,/03:00/);
  await b.refresh();assert.equal(a.sleepTime.value,'04:30');await a.saveSleep.onclick();
  assert.deepEqual(JSON.parse(JSON.stringify(b.calls.at(-1).body)),{user:'A',revision:'a-v1',action:'configure-sleep',sleep:{enabled:false,time:'04:30',timeZone:'Asia/Hong_Kong'}});
  assert.equal(b.sleeps.A.enabled,false);assert.equal(b.sleeps.A.time,'04:30');assert.equal(b.sleeps.B.time,'03:00');assert.equal(b.state('B').sleepEnabled.checked,true);assert.equal(a.sleepDraft.hidden,true);assert.match(a.sleepStatus.textContent,/已关闭/);assert.match(a.message.textContent,/睡眠整理设置已保存/);
  assert.equal(a.automaticEnabled.checked,false);assert.equal(a.automaticSaved.enabled,true);assert.equal(a.automaticDraft.hidden,false);assert.equal(a.edits.get('a1').input.value,'unfinished entry');assert.equal(a.edits.get('a1').editing,true);assert.equal(a.addInput.value,'unfinished addition');
});

test('saving memories and automatic settings preserves independent sleep drafts',async()=>{
  const b=await browser(),a=b.state('A');editSleep(a,true,'05:15');await editMemory(a,'a1','edited A').save.onclick();
  assert.equal(a.sleepTime.value,'05:15');assert.equal(a.sleepSaved.time,'03:00');assert.equal(a.sleepDraft.hidden,false);assert.match(a.sleepStatus.textContent,/03:00/);
  a.automaticEnabled.checked=false;a.automaticEnabled.onchange();await a.saveAutomatic.onclick();
  assert.equal(a.sleepTime.value,'05:15');assert.equal(a.sleepSaved.time,'03:00');assert.equal(a.sleepDraft.hidden,false);assert.match(a.sleepStatus.textContent,/总开关已关闭.*暂停/);assert.equal(b.calls.some(call=>call.body?.action==='configure-sleep'),false);
});

test('sleep time validation rejects invalid values before writing and accepts day boundaries',async()=>{
  const b=await browser(),a=b.state('A');
  for(const value of ['','3:00','24:00','23:60','03:00:00','not a time']){editSleep(a,true,value);await a.saveSleep.onclick();assert.match(a.message.textContent,/00:00–23:59/);}
  assert.equal(b.calls.filter(call=>call.body).length,0);
  for(const value of ['00:00','23:59']){editSleep(a,true,value);await a.saveSleep.onclick();assert.equal(a.sleepSaved.time,value);assert.equal(a.sleepDraft.hidden,true);}
});

for(const failure of ['记忆已被其他页面修改，请刷新后重试','操作请求超时，结果尚未确认'])test(`failed sleep settings preserve drafts and never replay: ${failure}`,async()=>{
  const b=await browser((url,body)=>body?.action==='configure-sleep'?Promise.reject(new Error(failure)):undefined),a=b.state('A');editSleep(a,false,'06:00');editMemory(a,'a1','keep entry');a.addInput.value='keep addition';
  await a.saveSleep.onclick();assert.equal(a.sleepEnabled.checked,false);assert.equal(a.sleepTime.value,'06:00');assert.equal(a.sleepSaved.time,'03:00');assert.equal(a.sleepDraft.hidden,false);assert.equal(a.edits.get('a1').input.value,'keep entry');assert.equal(a.addInput.value,'keep addition');assert.match(a.message.textContent,/草稿已保留/);
  assert.equal(a.sleepEnabled.disabled,true);assert.equal(a.sleepTime.disabled,true);assert.equal(a.saveSleep.disabled,true);assert.equal(a.saveAutomatic.disabled,true);await a.saveSleep.onclick();await b.refresh();assert.equal(b.calls.filter(call=>call.body).length,1);
});

test('refresh confirms sleep drafts and discards them only after a successful read',async()=>{
  let fail=false;const b=await browser(url=>fail&&url.includes('user=A')?Promise.reject(new Error('offline')):undefined),a=b.state('A');editSleep(a,false,'07:00');const reads=b.calls.filter(call=>call.url.includes('user=A')).length;
  await a.refresh.onclick();assert.match(a.refresh.textContent,/确认丢弃草稿/);assert.equal(b.calls.filter(call=>call.url.includes('user=A')).length,reads);a.cancelRefresh.onclick();assert.equal(a.sleepTime.value,'07:00');
  fail=true;await a.refresh.onclick();await a.refresh.onclick();assert.match(a.message.textContent,/读取失败/);assert.equal(a.sleepEnabled.checked,false);assert.equal(a.sleepTime.value,'07:00');assert.equal(a.sleepDraft.hidden,false);assert.equal(a.saveSleep.disabled,true);
  fail=false;await a.refresh.onclick();await a.refresh.onclick();assert.equal(a.sleepEnabled.checked,true);assert.equal(a.sleepTime.value,'03:00');assert.equal(a.sleepDraft.hidden,true);assert.equal(a.saveSleep.disabled,false);
});

test('sleep execution receipts show dates and distinguish completion from partial processing',async()=>{
  const labels={running:'正在整理',completed:'已完成',partial:'部分整理失败',failed:'整理失败',interrupted:'已中断',skipped:'已跳过',write_failed:'记忆写入失败',timed_out:'整理超时',future_status:'状态未知'};
  for(const [status,label] of Object.entries(labels)){
    const b=await browser(url=>url.includes('user=A')?{user:'A',revision:'a-v1',entries:[],sleepStatus:{nextDay:'2026-11-05',lastAttempt:{day:'2026-11-04',status,time:'2026-11-04T19:00:00Z',writes:0}}}:undefined),a=b.state('A');
    assert.match(a.sleepStatus.textContent,/待整理日期：2026-11-05/);assert.match(a.sleepStatus.textContent,/上次整理 2026-11-04 的对话/);assert(a.sleepStatus.textContent.includes(label));assert.match(a.sleepStatus.textContent,/执行时间：2026\/11\/5 03:00:00/);
    if(status==='completed')assert.match(a.sleepStatus.textContent,/未新增或更新记忆/);
  }
  const b=await browser(url=>url.includes('user=A')?{user:'A',revision:'a-v1',entries:[],sleepStatus:{lastAttempt:{day:'2026-11-04',status:'completed',writes:2,truncated:true,hasMore:true}}}:undefined),a=b.state('A');
  assert.match(a.sleepStatus.textContent,/本批次已完成，仍有后续批次/);assert.match(a.sleepStatus.textContent,/新增或更新 2 条记忆/);assert.match(a.sleepStatus.textContent,/有过长对话仅处理了前段/);
});

test('sleep receipts report truncated source counts and unavailable state explicitly',async()=>{
  const b=await browser(url=>url.includes('user=A')?{user:'A',revision:'a-v1',entries:[],sleepStatus:{unavailable:true,lastAttempt:{day:'2026-11-04',status:'completed',writes:0,truncated:3}}}:undefined),a=b.state('A');
  assert.match(a.sleepStatus.textContent,/整理状态文件不可用，已暂停自动整理/);assert.match(a.sleepStatus.textContent,/有 3 条过长对话仅处理了前段/);assert.doesNotMatch(a.sleepStatus.textContent,/当日对话较长/);
  const normal=await browser(url=>url.includes('user=A')?{user:'A',revision:'a-v1',entries:[],sleepStatus:{lastAttempt:{day:'2026-11-04',status:'completed',truncated:0}}}:undefined);
  assert.doesNotMatch(normal.state('A').sleepStatus.textContent,/仅处理了前段|状态文件不可用/);
});

test('invalid sleep settings in a response keep the account locked until corrected',async()=>{
  let invalid=true;const b=await browser(url=>invalid&&url.includes('user=A')?{user:'A',revision:'a-v1',entries:[],sleep:{enabled:true,time:'25:00',timeZone:'Asia/Hong_Kong'}}:undefined),a=b.state('A');
  assert.equal(a.loaded,false);assert.equal(a.saveSleep.disabled,true);assert.match(a.message.textContent,/睡眠整理设置无效/);invalid=false;await a.refresh.onclick();assert.equal(a.loaded,true);assert.equal(a.sleepTime.value,'03:00');assert.equal(a.saveSleep.disabled,false);
});
