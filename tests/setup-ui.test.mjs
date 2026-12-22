import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source=fs.readFileSync(new URL('../public/setup.js',import.meta.url),'utf8');
const turn=()=>new Promise(resolve=>setImmediate(resolve));
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
async function browser({savedPanel,failure,users=[],pathname='/',request}={}){
  const elements=new Map(),calls=[],focusCalls=[],scrollCalls=[],storage=new Map(savedPanel===undefined?[]:[['qq-codex-setup-panel',savedPanel]]);
  function element(tag='div'){
    const listeners=new Map();
    return {tag,children:[],dataset:{},value:'',hidden:false,disabled:false,_text:'',attributes:{},
      get textContent(){return this._text+this.children.map(node=>node.textContent).join('');},set textContent(value){this._text=String(value);this.children=[];},
      set id(value){this._id=value;elements.set(value,this);},get id(){return this._id;},
      append(...nodes){for(const node of nodes){node.parent=this;this.children.push(node);}},
      replaceChildren(...nodes){this._text='';this.children=[];this.append(...nodes);},
      remove(){if(this.parent)this.parent.children=this.parent.children.filter(node=>node!==this);},
      setAttribute(name,value){this.attributes[name]=value;},getAttribute(name){return this.attributes[name]??null;},removeAttribute(name){delete this.attributes[name];},
      addEventListener(name,callback){listeners.set(name,callback);},
      focus(options){focusCalls.push({node:this,options});},
      click(){let prevented=false;listeners.get('click')?.({button:0,preventDefault(){prevented=true;}});return prevented;},
    };
  }
  const ids=['overview','bot','accounts','memory','lifecycle','logs-panel','history-panel'];
  const sections=ids.map(id=>{const section=element('section');section.id=id;return section;});
  const links=ids.map(id=>{const link=element('a');link.setAttribute('href','#'+id);return link;});
  const status={users,appId:'test-app',sandbox:false,globalMemory:'shared rules',logs:[],pairingCodes:[],qq:'QQ 在线（READY）',codex:'已登录；每个 QQ 账号独立启动 Codex 进程',multimodal:'图片直接输入'};
  const catalog=[{model:'base',name:'Base',efforts:['high','xhigh'],defaultEffort:'high',inputModalities:['text','image']},{model:'fast',name:'Fast',efforts:['low','medium'],defaultEffort:'medium',inputModalities:['text']}];
  const inherited=()=>({model:'base',effort:'high',inherited:true});
  const location={pathname,hash:'#unchanged-login-token'},historyVisibility=[];
  const context=vm.createContext({document:{hidden:false,createElement:element,getElementById(id){if(!elements.has(id))elements.set(id,element());return elements.get(id);},querySelectorAll(selector){return selector==='[data-panel]'?sections:selector==='[data-panel-link]'?links:[];},addEventListener(){}},location,qqHistory:{setVisible:visible=>historyVisibility.push(visible)},setInterval(){},scrollTo(options){scrollCalls.push(options);},console,qqUI:{
    read:key=>storage.get(key),write:(key,value)=>storage.set(key,value),
    async request(url,body){
      calls.push({url,body});const override=await request?.(url,body,{status,catalog});if(override!==undefined)return override;
      if(url==='/api/status'){if(failure)throw failure;return status;}
      if(url.startsWith('/api/memory/private?'))return {user:new URL(url,'http://localhost').searchParams.get('user'),revision:'demo',entries:[],automatic:{enabled:true,reviewEveryTurns:10}};
      if(url.startsWith('/api/models?')){const user=status.users.find(user=>user.id===new URL(url,'http://localhost').searchParams.get('user'));if(!user)throw new Error('账号不存在');return {current:user.model||inherited(),models:catalog};}
      if(url==='/api/model'){const user=status.users.find(user=>user.id===body.user);if(!user)throw new Error('账号不存在');user.model=body.model==='default'?inherited():{model:body.model,effort:body.effort,inherited:false};return {ok:true,current:user.model};}
      throw new Error('Unexpected request '+url);
    },
  }});
  vm.runInContext(source,context);await turn();
  return {elements,sections,links,calls,focusCalls,scrollCalls,historyVisibility,status,storage,location,account:id=>vm.runInContext('accountCards',context).get(id),refresh:()=>vm.runInContext('refresh()',context),fail(error){failure=error;}};
}
const visiblePanels=b=>b.sections.filter(section=>!section.hidden).map(section=>section.id);
const modelUsers=()=>[{id:'A',label:'账号 A',workspace:'/work/A',sessions:[]},{id:'B',label:'账号 B',workspace:'/work/B',sessions:[]}];
const modelReads=b=>b.calls.filter(call=>call.url.startsWith('/api/models?'));
const modelWrites=b=>b.calls.filter(call=>call.url==='/api/model');
function chooseModel(state,model,effort){state.model.value=model;state.model.onchange();if(effort!==undefined){state.effort.value=effort;state.effort.onchange();}}

test('legacy history URL selects the shared history workspace and navigation controls its lifetime',async()=>{
  const b=await browser({pathname:'/history',savedPanel:'memory'});
  assert.deepEqual(visiblePanels(b),['history-panel']);assert.equal(b.elements.get('pageTitle').textContent,'消息历史');assert.deepEqual(b.historyVisibility,[true]);
  b.links[3].click();assert.deepEqual(visiblePanels(b),['memory']);assert.equal(b.historyVisibility.at(-1),false);
  b.elements.get('globalMemory').value='unfinished shared rules';b.links[6].click();
  assert.deepEqual(visiblePanels(b),['history-panel']);assert.equal(b.historyVisibility.at(-1),true);assert.equal(b.elements.get('globalMemory').value,'unfinished shared rules');
});

test('setup moves focus and scrolls to the top only after user navigation',async()=>{
  const b=await browser({savedPanel:'memory'});assert.equal(b.focusCalls.length,0);assert.equal(b.scrollCalls.length,0);
  b.links[1].click();assert.deepEqual(visiblePanels(b),['bot']);assert.equal(b.focusCalls.length,1);assert.equal(b.focusCalls[0].node,b.elements.get('pageTitle'));assert.equal(b.focusCalls[0].options.preventScroll,true);
  assert.equal(b.scrollCalls.length,1);assert.equal(b.scrollCalls[0].top,0);assert.equal(b.scrollCalls[0].behavior,'instant');
  await b.refresh();assert.equal(b.focusCalls.length,1);assert.equal(b.scrollCalls.length,1);
});

test('setup restores the saved panel with one visible section and matching navigation',async()=>{
  const b=await browser({savedPanel:'memory'});
  assert.deepEqual(visiblePanels(b),['memory']);assert.equal(b.elements.get('pageTitle').textContent,'记忆管理');
  assert.equal(b.links[3].getAttribute('aria-current'),'page');assert(b.links.filter((_,index)=>index!==3).every(link=>link.getAttribute('aria-current')===null));
  assert.match(b.elements.get('pageDescription').textContent,/各账号独立/);assert.equal(b.location.hash,'#unchanged-login-token');
});

for(const savedPanel of [undefined,'missing-panel','__proto__'])test(`setup falls back to overview for ${String(savedPanel)} saved navigation`,async()=>{
  const b=await browser({savedPanel});assert.deepEqual(visiblePanels(b),['overview']);assert.equal(b.elements.get('pageTitle').textContent,'运行概览');assert.equal(b.links[0].getAttribute('aria-current'),'page');
});

test('switching setup panels preserves form nodes and drafts without making requests',async()=>{
  const b=await browser(),input=b.elements.get('globalMemory'),appId=b.elements.get('appId'),callCount=b.calls.length;
  input.value='unfinished memory draft';appId.value='unfinished app draft';
  assert.equal(b.links[3].click(),true);assert.deepEqual(visiblePanels(b),['memory']);
  assert.equal(b.links[2].click(),true);assert.deepEqual(visiblePanels(b),['accounts']);assert.equal(b.links[3].getAttribute('aria-current'),null);
  assert.equal(b.storage.get('qq-codex-setup-panel'),'accounts');assert.equal(b.calls.length,callCount);assert.equal(b.location.hash,'#unchanged-login-token');
  await b.refresh();assert.equal(b.elements.get('globalMemory'),input);assert.equal(input.value,'unfinished memory draft');assert.equal(b.elements.get('appId'),appId);assert.equal(appId.value,'unfinished app draft');
});

test('setup summaries distinguish gateway readiness, login state and account sessions',async()=>{
  const b=await browser({users:[{id:'demo',label:'演示账号',workspace:'demo-workspace',sessions:[{status:'idle'},{status:'running'}]}]});
  assert.equal(b.elements.get('qqState').textContent,'在线');assert.equal(b.elements.get('qqState').dataset.tone,'ok');assert.equal(b.elements.get('codexState').dataset.tone,'ok');
  assert.equal(b.elements.get('accountCount').textContent,'1');assert.equal(b.elements.get('sessionCount').textContent,'2');assert.equal(b.elements.get('accountsEmpty').hidden,true);
  const directory=b.elements.get('accountRows');
  assert.deepEqual(directory.children[0].children.slice(1).map(cell=>cell.textContent),['Codex 默认','按需启动','2']);
  assert.equal(directory.children[0].dataset.running,'false');
  b.status.users[0].sessions[0].running=true;
  b.status.users[0].model={model:'demo-model'};
  b.status.users[0].process='演示进程';
  await b.refresh();
  assert.equal(directory.children[0].dataset.running,'true');
  assert.equal(directory.children[0].children[1].textContent,'demo-model');
  assert.equal(directory.children[0].children[2].textContent,'演示进程');
  b.status.qq='QQ 连接关闭 (4009)';b.status.codex='Codex 尚未登录';await b.refresh();
  assert.equal(b.elements.get('qqState').dataset.tone,'error');assert.equal(b.elements.get('qqState').getAttribute('title'),'QQ 连接关闭 (4009)');assert.equal(b.elements.get('codexState').textContent,'未登录');assert.equal(b.elements.get('codexState').dataset.tone,'warn');
  b.status.qq='QQ 在线（RESUMED）';b.status.codex='已登录；每个 QQ 账号独立启动 Codex 进程';b.status.users=[];await b.refresh();
  assert.equal(b.elements.get('qqState').dataset.tone,'ok');assert.equal(b.elements.get('codexState').dataset.tone,'ok');assert.equal(b.elements.get('accountsEmpty').hidden,false);assert.equal(b.elements.get('sessionCount').textContent,'0');
});

for(const auth of [false,true])test(`setup marks loaded data stale after ${auth?'authentication':'connection'} failure and recovers`,async()=>{
  const b=await browser(),error=Object.assign(new Error('read failed'),{auth});
  b.fail(error);await b.refresh();await b.refresh();
  assert.equal(b.elements.get('connectionState').dataset.tone,'error');assert.match(b.elements.get('connectionState').textContent,/数据已过期/);
  for(const id of ['qqState','codexState']){assert.equal(b.elements.get(id).textContent,'状态已过期');assert.notEqual(b.elements.get(id).dataset.tone,'ok');}
  assert.equal(b.elements.get('status').textContent.match(/数据已过期/g).length,1);assert.match(b.elements.get('status').textContent,/QQ 在线/);
  b.fail(null);await b.refresh();assert.equal(b.elements.get('connectionState').dataset.tone,'ok');assert.equal(b.elements.get('qqState').dataset.tone,'ok');assert.doesNotMatch(b.elements.get('status').textContent,/数据已过期/);assert.equal(b.elements.get('notice').textContent,'');
});

test('setup never presents a first authentication failure as empty healthy data',async()=>{
  const b=await browser({failure:Object.assign(new Error('login expired'),{auth:true})});
  assert.match(b.elements.get('connectionState').textContent,/未登录/);assert.match(b.elements.get('status').textContent,/未登录/);assert.equal(b.elements.get('qqState').textContent,'尚未读取');assert.equal(b.elements.get('qqState').dataset.tone,'warn');assert.equal(b.elements.get('commands').textContent,'暂未获取指令状态');
});

test('account models load only on entering account management and stay scoped to each account',async()=>{
  const b=await browser({users:modelUsers()});
  assert.equal(modelReads(b).length,0);assert.equal(b.account('A').model.disabled,true);
  b.links[2].click();await turn();
  assert.deepEqual(modelReads(b).map(call=>call.url),['/api/models?user=A','/api/models?user=B']);
  for(const id of ['A','B']){const state=b.account(id);assert.equal(state.model.value,'default');assert.equal(state.model.disabled,false);assert.equal(state.effort.disabled,true);assert.equal(state.save.disabled,true);assert.equal(state.model.getAttribute('aria-label'),'账号 '+id+' 模型');}
  b.links[0].click();b.links[2].click();await b.refresh();await turn();
  assert.equal(modelReads(b).length,2);assert.equal(modelWrites(b).length,0);
});

test('saving a model targets one account and restoring inherited defaults omits effort',async()=>{
  const b=await browser({users:modelUsers(),savedPanel:'accounts'}),a=b.account('A'),other=b.account('B');
  chooseModel(a,'fast','low');assert.equal(a.save.disabled,false);await a.save.onclick();
  assert.equal(modelWrites(b).length,1);assert.equal(modelWrites(b)[0].body.user,'A');assert.equal(modelWrites(b)[0].body.model,'fast');assert.equal(modelWrites(b)[0].body.effort,'low');
  assert.equal(b.status.users[0].model.model,'fast');assert.equal(other.model.value,'default');assert.equal(b.status.users[1].model,undefined);assert.equal(a.save.disabled,true);assert.match(a.message.textContent,/已保存.*下一次任务/);
  chooseModel(a,'default');assert.equal(a.effort.disabled,true);await a.save.onclick();
  const reset=modelWrites(b)[1].body;assert.equal(reset.user,'A');assert.equal(reset.model,'default');assert.equal(Object.hasOwn(reset,'effort'),false);assert.equal(a.save.disabled,true);assert.equal(a.message.dataset.state,'success');assert.equal(modelWrites(b).length,2);
});

test('changing account models restricts reasoning efforts and replaces incompatible choices',async()=>{
  const users=modelUsers();users[0].model={model:'base',effort:'xhigh',inherited:false};
  const b=await browser({users,savedPanel:'accounts'}),a=b.account('A');
  assert.equal(a.model.value,'base');assert.equal(a.effort.value,'xhigh');assert.equal(a.save.disabled,true);
  chooseModel(a,'fast');assert.deepEqual(a.effort.children.map(option=>option.value),['low','medium']);assert.equal(a.effort.value,'medium');
  chooseModel(a,'base','high');assert.deepEqual(a.effort.children.map(option=>option.value),['high','xhigh']);assert.equal(a.effort.value,'high');
  chooseModel(a,'fast','low');await a.save.onclick();assert.equal(modelWrites(b)[0].body.effort,'low');
  assert.equal(a.model.children.find(option=>option.value==='base').textContent.includes('支持图片'),true);assert.equal(a.model.children.find(option=>option.value==='fast').textContent.includes('仅文字'),true);
});

test('polling and other account directory updates preserve model and workspace drafts',async()=>{
  const users=modelUsers();users[0].model={model:'base',effort:'high',inherited:false};
  const b=await browser({users,savedPanel:'accounts'}),a=b.account('A'),other=b.account('B');
  chooseModel(a,'fast','low');a.workspace.value='/unfinished/A';
  b.status.users=[{...users[0],model:{model:'base',effort:'xhigh',inherited:false}},{...users[1],workspace:'/changed/B'}];
  await b.refresh();
  assert.equal(b.account('A'),a);assert.equal(b.account('B'),other);assert.equal(a.model.value,'fast');assert.equal(a.effort.value,'low');assert.equal(a.workspace.value,'/unfinished/A');assert.equal(other.workspace.value,'/changed/B');assert.equal(a.message.dataset.state,'dirty');
  await a.reload.onclick();assert.equal(a.model.value,'fast');assert.equal(a.effort.value,'low');assert.equal(a.workspace.value,'/unfinished/A');assert.match(a.message.textContent,/未保存的选择已保留/);assert.equal(modelWrites(b).length,0);
});

test('a missing current model stays visible without turning into an unsaved default',async()=>{
  const users=modelUsers();users[0].model={model:'retired',effort:'high',inherited:false};
  const b=await browser({users,savedPanel:'accounts'}),a=b.account('A');
  assert.equal(a.model.value,'retired');assert.equal(a.effort.value,'high');assert.equal(a.effort.disabled,true);assert.equal(a.save.disabled,true);assert.equal(a.message.dataset.state,'idle');
  chooseModel(a,'fast');assert.equal(a.effort.value,'medium');assert.equal(a.save.disabled,false);
});

test('a model catalog failure is retried only on request and recovers without writing',async()=>{
  let unavailable=true;
  const b=await browser({users:modelUsers(),savedPanel:'accounts',request:async url=>{if(url==='/api/models?user=A'&&unavailable)throw new Error('catalog offline');}}),a=b.account('A');
  assert.equal(a.loaded,false);assert.equal(a.model.disabled,true);assert.equal(a.save.disabled,true);assert.match(a.message.textContent,/catalog offline/);assert.equal(b.account('B').loaded,true);
  await b.refresh();b.links[0].click();b.links[2].click();await turn();assert.equal(modelReads(b).length,2);
  unavailable=false;await a.reload.onclick();assert.equal(a.loaded,true);assert.equal(a.model.disabled,false);assert.equal(a.model.value,'default');assert.equal(modelReads(b).length,3);assert.equal(modelWrites(b).length,0);
});

test('an uncertain model save preserves its draft and never replays after reads or navigation',async()=>{
  let rejectSave=true;
  const b=await browser({users:modelUsers(),savedPanel:'accounts',request:async url=>{if(url==='/api/model'&&rejectSave)throw new Error('save outcome unknown');}}),a=b.account('A');
  chooseModel(a,'fast','low');await a.save.onclick();assert.equal(modelWrites(b).length,1);assert.match(a.message.textContent,/save outcome unknown/);assert.equal(a.model.value,'fast');assert.equal(a.effort.value,'low');assert.equal(a.message.dataset.state,'unknown');
  assert.equal(a.save.disabled,true);assert.equal(a.model.disabled,true);assert.equal(a.effort.disabled,true);assert.equal(a.reload.textContent,'核对保存结果');assert.equal(a.reload.disabled,false);
  await a.save.onclick();await b.refresh();b.links[0].click();b.links[2].click();await turn();assert.equal(modelWrites(b).length,1);assert.equal(a.save.disabled,true);
  rejectSave=false;await a.reload.onclick();assert.equal(modelWrites(b).length,1);assert.equal(a.model.value,'fast');assert.equal(a.effort.value,'low');
  assert.equal(a.message.dataset.state,'dirty');assert.equal(a.save.disabled,false);assert.equal(a.model.disabled,false);
  await a.save.onclick();assert.equal(modelWrites(b).length,2);assert.equal(a.save.disabled,true);assert.equal(b.account('B').model.value,'default');assert.match(a.message.textContent,/已保存/);
});

test('reading back an applied model save after a lost response resolves the draft without resubmitting',async()=>{
  const b=await browser({users:modelUsers(),savedPanel:'accounts',request:async(url,body,{status})=>{
    if(url==='/api/model'){status.users.find(user=>user.id===body.user).model={model:body.model,effort:body.effort,inherited:false};throw new Error('response lost');}
  }}),a=b.account('A');
  chooseModel(a,'fast','low');await a.save.onclick();assert.match(a.message.textContent,/response lost/);assert.equal(modelWrites(b).length,1);
  await b.refresh();assert.equal(a.model.value,'fast');assert.equal(a.effort.value,'low');assert.equal(a.message.dataset.state,'unknown');assert.equal(a.save.disabled,true);
  await a.reload.onclick();assert.equal(a.save.disabled,true);assert.equal(a.message.dataset.state,'success');assert.match(a.feedbackTitle.textContent,/已核对.*已保存/);assert.equal(a.model.disabled,false);assert.equal(modelWrites(b).length,1);assert.equal(b.account('B').model.value,'default');
});

test('saving an account model disables its controls and ignores duplicate clicks',async()=>{
  let finish;
  const b=await browser({users:modelUsers(),savedPanel:'accounts',request:(url,body,{status})=>url==='/api/model'?new Promise(resolve=>{finish=()=>{const current={model:body.model,effort:body.effort,inherited:false};status.users.find(user=>user.id===body.user).model=current;resolve({ok:true,current});};}):undefined}),a=b.account('A');
  chooseModel(a,'fast','low');const pending=a.save.onclick();await turn();
  assert.equal(a.model.disabled,true);assert.equal(a.effort.disabled,true);assert.equal(a.save.disabled,true);assert.equal(a.reload.disabled,true);assert.equal(b.account('B').model.disabled,false);
  assert.equal(a.save.textContent,'正在保存…');assert.equal(a.message.dataset.state,'saving');assert.match(a.feedbackTitle.textContent,/正在保存/);assert.match(a.feedbackDetail.textContent,/Fast.*low.*等待服务确认/);assert.equal(a.actions.getAttribute('aria-busy'),'true');assert.equal(a.message.getAttribute('role'),'status');
  await a.save.onclick();assert.equal(modelWrites(b).length,1);finish();await pending;assert.equal(a.model.disabled,false);assert.equal(a.reload.disabled,false);assert.equal(a.save.textContent,'已保存');assert.equal(a.message.dataset.state,'success');assert.equal(a.actions.getAttribute('aria-busy'),'false');
});

test('a model save keeps its specific receipt through polling until a new edit',async()=>{
  const b=await browser({users:modelUsers(),savedPanel:'accounts'}),a=b.account('A');
  chooseModel(a,'fast','low');await a.save.onclick();await turn();
  const receipt=a.message.textContent,time=a.feedbackTime.dateTime;
  assert.equal(a.feedbackTitle.textContent,'模型已保存');assert.match(a.feedbackDetail.textContent,/Fast.*low.*下一次任务生效/);assert.match(a.feedbackTime.textContent,/已确认/);assert.equal(a.feedbackTime.hidden,false);assert.match(a.current.textContent,/当前已保存.*Fast.*low/);
  assert.equal(a.message.getAttribute('aria-atomic'),'true');assert.equal(a.message.getAttribute('aria-live'),'polite');
  await b.refresh();b.links[0].click();b.links[2].click();await turn();
  assert.equal(a.message.textContent,receipt);assert.equal(a.feedbackTime.dateTime,time);assert.equal(a.save.textContent,'已保存');
  a.effort.value='medium';a.effort.onchange();
  assert.equal(a.message.dataset.state,'dirty');assert.equal(a.feedbackTitle.textContent,'选择尚未保存');assert.match(a.feedbackDetail.textContent,/Fast.*medium/);assert.equal(a.feedbackTime.hidden,true);assert.equal(a.save.textContent,'保存此账号模型');assert.equal(a.save.disabled,false);assert.match(a.current.textContent,/Fast.*low/);
});

for(const rejection of [{status:400},{auth:true}])test(`a rejected model save keeps its draft and allows correction for ${rejection.auth?'authentication':'HTTP 400'}`,async()=>{
  const b=await browser({users:modelUsers(),savedPanel:'accounts',request:async url=>{if(url==='/api/model')throw Object.assign(new Error('account busy'),rejection);}}),a=b.account('A');
  chooseModel(a,'fast','low');await a.save.onclick();
  assert.equal(a.message.dataset.state,'error');assert.equal(a.feedbackTitle.textContent,'模型未保存');assert.match(a.feedbackDetail.textContent,/account busy.*选择已保留/);assert.equal(a.message.getAttribute('role'),'alert');
  assert.equal(a.model.value,'fast');assert.equal(a.effort.value,'low');assert.equal(a.save.disabled,false);assert.equal(a.model.disabled,false);assert.equal(a.reload.textContent,'刷新模型列表');assert.equal(a.feedbackTime.hidden,true);
  await b.refresh();await turn();assert.equal(modelWrites(b).length,1);assert.equal(a.message.dataset.state,'error');
});

test('a failed readback leaves an uncertain model save locked without replaying it',async()=>{
  let readingFails=false;
  const b=await browser({users:modelUsers(),savedPanel:'accounts',request:async url=>{
    if(url==='/api/model')throw Object.assign(new Error('upstream unavailable'),{status:500});
    if(url==='/api/models?user=A'&&readingFails)throw new Error('readback unavailable');
  }}),a=b.account('A');
  chooseModel(a,'fast','low');await a.save.onclick();readingFails=true;await a.reload.onclick();
  assert.equal(a.message.dataset.state,'unknown');assert.match(a.feedbackTitle.textContent,/仍未确认/);assert.match(a.feedbackDetail.textContent,/readback unavailable.*核对保存结果/);assert.equal(a.model.disabled,true);assert.equal(a.save.disabled,true);assert.equal(a.reload.disabled,false);
  await a.save.onclick();await b.refresh();assert.equal(modelWrites(b).length,1);
  readingFails=false;await a.reload.onclick();assert.equal(a.message.dataset.state,'dirty');assert.equal(a.model.disabled,false);assert.equal(a.save.disabled,false);assert.equal(modelWrites(b).length,1);
});

test('an acknowledged model save finishes before a pending status refresh',async t=>{
  const statusGate=deferred();let holdStatus=false;
  const b=await browser({users:modelUsers(),savedPanel:'accounts',request:url=>url==='/api/status'&&holdStatus?statusGate.promise:undefined}),a=b.account('A');
  t.after(()=>statusGate.resolve(structuredClone(b.status)));
  chooseModel(a,'fast','low');holdStatus=true;const saving=a.save.onclick();await turn();
  assert.equal(a.busy,false);assert.equal(a.save.textContent,'已保存');assert.equal(a.message.dataset.state,'success');assert.equal(a.model.disabled,false);assert.match(a.current.textContent,/Fast.*low/);assert.equal(modelWrites(b).length,1);
  statusGate.resolve(structuredClone(b.status));await saving;await turn();assert.equal(a.message.dataset.state,'success');
});

test('an acknowledged model save stays successful when its status refresh fails',async()=>{
  const b=await browser({users:modelUsers(),savedPanel:'accounts'}),a=b.account('A');
  chooseModel(a,'fast','low');b.fail(new Error('status offline'));await a.save.onclick();await turn();
  assert.match(b.elements.get('notice').textContent,/status offline/);assert.equal(a.message.dataset.state,'success');assert.equal(a.feedbackTitle.textContent,'模型已保存');assert.equal(a.save.textContent,'已保存');assert.equal(a.busy,false);assert.match(a.current.textContent,/Fast.*low/);assert.equal(modelWrites(b).length,1);
});

test('a status snapshot requested before a model save cannot overwrite its receipt or current setting',async()=>{
  const statusGate=deferred();let holdStatus=false;
  const b=await browser({users:modelUsers(),savedPanel:'accounts',request:url=>url==='/api/status'&&holdStatus?statusGate.promise:undefined}),a=b.account('A');
  const oldSnapshot=structuredClone(b.status);holdStatus=true;const polling=b.refresh();await turn();
  chooseModel(a,'fast','low');await a.save.onclick();assert.equal(a.message.dataset.state,'success');
  statusGate.resolve(oldSnapshot);await polling;await turn();
  assert.equal(a.model.value,'fast');assert.equal(a.effort.value,'low');assert.equal(a.confirmed.model,'fast');assert.match(a.current.textContent,/Fast.*low/);assert.equal(a.message.dataset.state,'success');assert.equal(a.save.textContent,'已保存');assert.equal(modelWrites(b).length,1);
});
