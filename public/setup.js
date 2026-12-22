const $=id=>document.getElementById(id);
const api=(url,body)=>qqUI.request(url,body,null,url.startsWith('/api/models?')||body?60000:10000,false,{localFeedback:url.startsWith('/api/models?')||url==='/api/model'});
let initial=true,refreshing=false,hasData=false,refreshError='',activePanel='overview';
const accountCards=new Map();
const panels={
  overview:['运行概览','连接状态每 5 秒自动刷新。'],
  'history-panel':['消息历史','按账号与会话回看消息、附件和任务记录。'],
  bot:['机器人连接','配置专用机器人，并管理 QQ 指令面板。'],
  accounts:['账号管理','添加 QQ 账号，分配项目目录与模型。'],
  memory:['记忆管理','管理共同规则与各账号独立的长期记忆。'],
  persona:['人格设置','查看和编辑各账号当前使用的人格 Markdown。'],
  lifecycle:['会话策略','设置会话轮换，让长时间任务保持连贯。'],
  'logs-panel':['服务日志','查看最近的连接和服务事件。'],
};
// Optional visual feedback. All controls and status text work without animation.
function setupMotion(){
  const scene=document.querySelector?.('.scene');
  if(!scene)return;
  const root=document.documentElement,toggle=$('motionToggle');
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  let paused=qqUI.read('qq-codex-motion')==='off',previous,navAnimation;
  const enabled=()=>!paused&&!reduced.matches&&!document.hidden;
  const signals=[scene.querySelector('.incoming'),scene.querySelector('.outgoing')];
  const cancelSignals=()=>signals.forEach(path=>path.getAnimations().forEach(animation=>animation.cancel()));
  function sync(){
    root.dataset.motion=enabled()?'on':'off';
    toggle.textContent=paused?'开启动效':'暂停动效';
    toggle.setAttribute('aria-pressed',String(!paused));
    if(!enabled()){
      previous=undefined;
      navAnimation?.cancel();
      cancelSignals();
      for(const id of ['accountCount','sessionCount'])$(id).getAnimations().forEach(a=>a.cancel());
    }
    const hour=new Date().getHours();
    scene.dataset.phase=hour<5||hour>=20?'night':hour<8?'dawn':hour<17?'day':'dusk';
  }
  toggle.onclick=()=>{
    paused=!paused;
    qqUI.write('qq-codex-motion',paused?'off':'on');
    sync();
  };
  reduced.addEventListener('change',sync);
  document.addEventListener('visibilitychange',sync);
  sync();
  setInterval(sync,60000);
  for(const target of [scene,...document.querySelectorAll('.quick-actions a')]){
    const reset=()=>{
      for(const key of ['far','near','sun-x','sun-y','rx','ry','x','y'])target.style.removeProperty('--'+key);
    };
    target.addEventListener('pointerleave',reset);
    target.addEventListener('pointercancel',reset);
    target.addEventListener('pointermove',event=>{
      if(!enabled()||event.pointerType!=='mouse')return;
      const rect=target.getBoundingClientRect();
      const x=(event.clientX-rect.left)/rect.width-.5,y=(event.clientY-rect.top)/rect.height-.5;
      const values=target===scene
        ?{'--far':(x+.5)*-5+'px','--near':(x+.5)*-10+'px','--sun-x':x*12+'px','--sun-y':y*8+'px'}
        :{'--rx':-y*6+'deg','--ry':x*6+'deg','--x':(x+.5)*100+'%','--y':(y+.5)*100+'%'};
      for(const [name,value] of Object.entries(values))target.style.setProperty(name,value);
    });
  }
  return {
    navigate(id){
      const old=document.querySelector('.nav-link[aria-current=page]');
      const next=document.querySelector('.nav-link[href="#'+id+'"]');
      if(!enabled()||!old||!next||old===next)return;
      navAnimation?.cancel();
      const a=old.getBoundingClientRect(),b=next.getBoundingClientRect();
      navAnimation=next.animate([{transform:'translate('+(a.x-b.x)+'px,'+(a.y-b.y)+'px)'},{transform:'none'}],
        {pseudoElement:'::before',duration:285,easing:'cubic-bezier(.22,.8,.3,1)'});
    },
    count(node){
      if(enabled()&&activePanel==='overview')node.animate([{transform:'translateY(-5px)',opacity:.3},{transform:'none',opacity:1}],{duration:320});
    },
    update(online,users=[],traffic){
      scene.dataset.online=String(online);
      scene.dataset.running=String(users.some(user=>user.sessions?.some(s=>s.running)));
      if(!online||!enabled()||activePanel!=='overview'){
        cancelSignals();
        previous=undefined;
        return;
      }
      if(traffic&&previous){
        for(const [index,key] of ['received','sent'].entries()){
          if(traffic[key]<=previous[key])continue;
          signals[index].animate([{strokeDashoffset:31,opacity:0},{opacity:1,offset:.1},{opacity:1,offset:.88},{strokeDashoffset:-644,opacity:0}],
            {duration:1650,delay:index*450,easing:'ease-in-out'});
        }
      }
      previous=traffic;
    }
  };
}
const motion=setupMotion();
function setupNavigation(){
  if(!document.querySelectorAll)return;
  const sections=[...document.querySelectorAll('[data-panel]')],links=[...document.querySelectorAll('[data-panel-link]')];
  if(!sections.length)return;
  function selectPanel(candidate){
    const id=Object.hasOwn(panels,candidate)?candidate:'overview';
    motion?.navigate(id);
    for(const section of sections)section.hidden=section.id!==id;
    for(const link of links){if(link.getAttribute('href')==='#'+id)link.setAttribute('aria-current','page');else link.removeAttribute('aria-current');}
    if($('pageTitle'))$('pageTitle').textContent=panels[id][0];
    if($('pageDescription'))$('pageDescription').textContent=panels[id][1];
    globalThis.qqHistory?.setVisible(id==='history-panel');
    globalThis.qqPersona?.setVisible(id==='persona');
    activePanel=id;if(id==='accounts')loadVisibleModels();
    return id;
  }
  for(const link of links)link.addEventListener('click',event=>{if(event.button>0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;event.preventDefault();qqUI.write?.('qq-codex-setup-panel',selectPanel(link.getAttribute('href').slice(1)));$('pageTitle')?.focus?.({preventScroll:true});globalThis.scrollTo?.({top:0,behavior:'instant'});});
  selectPanel(globalThis.location?.pathname==='/history'?'history-panel':qqUI.read?.('qq-codex-setup-panel'));
}
function statusSummary(id,text,tone='neutral',detail=''){
  const node=$(id);if(!node)return;
  if((id==='accountCount'||id==='sessionCount')&&node.textContent!==text)motion?.count(node);
  node.textContent=text;node.dataset.tone=tone;if(detail)node.setAttribute('title',detail);
}
let directorySnapshot;
function renderDirectory(users){
  const body=$('accountRows');
  if(!body)return;
  const rows=users.map(({label,model,process,sessions})=>[
    label||'未命名账号',model?.inherited?'Codex 默认':model?.model||'Codex 默认',
    Boolean(sessions?.some(s=>s.running)),process||'按需启动',String(sessions?.length||0)
  ]);
  const snapshot=JSON.stringify(rows);
  if(snapshot===directorySnapshot)return;
  const nodes=rows.map(([name,model,running,process,count])=>{
    const row=memoryNode('tr'),account=memoryNode('td');
    row.dataset.running=String(running);
    const avatar=memoryNode('span',Array.from(name)[0],'avatar');
    avatar.setAttribute('aria-hidden','true');
    account.append(avatar,memoryNode('span',name));
    row.append(account);
    [model,process,count].forEach((value,index)=>{
      const cell=memoryNode('td',value);
      cell.dataset.label=['模型配置','独立进程','会话数'][index];
      row.append(cell);
    });
    return row;
  });
  if(!nodes.length){
    const row=memoryNode('tr'),empty=memoryNode('td','还没有绑定账号，请在「管理账号」中配对。');
    empty.colSpan=4;
    row.append(empty);
    nodes.push(row);
  }
  body.replaceChildren(...nodes);
  directorySnapshot=snapshot;
}
function refreshSummary(s){
  renderDirectory(s.users);
  const qq=String(s.qq||''),codex=String(s.codex||'');
  const qqOnline=/^(?:QQ 在线（(?:READY|RESUMED)）|READY|RESUMED)$/.test(qq);
  const qqPending=qq==='正在连接'||qq==='未配置'||qq==='已停止';
  motion?.update(qqOnline,s.users,s.traffic);
  statusSummary('qqState',qqOnline?'在线':qqPending?qq:'连接异常',qqOnline?'ok':qqPending?'warn':'error',qq);
  const codexReady=/^已登录(?:；|$)/.test(codex),codexPending=codex==='正在检查',codexSignedOut=codex==='Codex 尚未登录';
  statusSummary('codexState',codexReady?'已登录':codexPending?'检查中':codexSignedOut?'未登录':'检查失败',codexReady?'ok':codexPending||codexSignedOut?'warn':'error',codex);
  statusSummary('accountCount',String(s.users.length));
  statusSummary('sessionCount',String(s.users.reduce((sum,user)=>sum+(user.sessions?.length||0),0)));
  if($('accountsEmpty'))$('accountsEmpty').hidden=s.users.length>0;
}
setupNavigation();
const privateMemoryCards=new Map();
function memoryNode(tag,text,className){
  const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(className)node.className=className;return node;
}
function automaticMemoryDirty(state){return state.automaticEnabled.checked!==state.automaticSaved.enabled||Number(state.reviewEveryTurns.value)!==state.automaticSaved.reviewEveryTurns;}
function automaticMemoryDraft(state){state.automaticDraft.hidden=!automaticMemoryDirty(state);}
function validMemorySleep(sleep){return typeof sleep?.enabled==='boolean'&&typeof sleep.time==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(sleep.time)&&sleep.timeZone==='Asia/Hong_Kong';}
function sleepMemoryDirty(state){return state.sleepEnabled.checked!==state.sleepSaved.enabled||state.sleepTime.value!==state.sleepSaved.time;}
function sleepMemoryDraft(state){state.sleepDraft.hidden=!sleepMemoryDirty(state);}
function sleepMemoryStatus(state,status){
  const sleep=state.sleepSaved,lines=[sleep.enabled?`已保存：每天 ${sleep.time}（香港时间）整理前一天 00:00–24:00 的对话。`:'已保存：每日睡眠整理已关闭。'];
  if(status?.unavailable===true)lines.push('整理状态文件不可用，已暂停自动整理。');
  if(sleep.enabled&&!state.automaticSaved.enabled)lines.push('自动记忆总开关已关闭，睡眠整理暂停。');
  if(typeof status?.nextDay==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(status.nextDay))lines.push('待整理日期：'+status.nextDay+'。');
  const attempt=status?.lastAttempt;
  if(attempt&&typeof attempt.day==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(attempt.day)){
    const labels={running:'正在整理',completed:attempt.hasMore?'本批次已完成，仍有后续批次':'已完成',partial:'部分整理失败',failed:'整理失败',interrupted:'已中断',skipped:'已跳过',write_failed:'记忆写入失败',timed_out:'整理超时'};
    let receipt=`上次整理 ${attempt.day} 的对话：${labels[attempt.status]||'状态未知'}`;
    if(['completed','partial'].includes(attempt.status)&&Number.isInteger(attempt.writes)&&attempt.writes>=0)receipt+=attempt.writes?`，新增或更新 ${attempt.writes} 条记忆`:'，未新增或更新记忆';
    lines.push(receipt+'。');
    if(typeof attempt.time==='string'&&Number.isFinite(Date.parse(attempt.time)))lines.push('执行时间：'+new Date(attempt.time).toLocaleString('zh-CN',{timeZone:'Asia/Hong_Kong',hour12:false})+'（香港时间）。');
    if(Number.isInteger(attempt.truncated)&&attempt.truncated>0)lines.push(`有 ${attempt.truncated} 条过长对话仅处理了前段。`);
    else if(attempt.truncated===true)lines.push('有过长对话仅处理了前段。');
  }
  state.sleepStatus.textContent=lines.join('\n');
}
function memoryDrafts(state){return state.addInput.value.trim()||automaticMemoryDirty(state)||sleepMemoryDirty(state)||[...state.edits.values()].some(edit=>edit.input.value!==edit.original);}
function memoryControls(state){
  state.refresh.disabled=state.busy;state.cancelRefresh.disabled=state.busy;
  for(const control of state.controls)control.disabled=state.busy||!state.loaded||state.needsReload;
  for(const edit of state.edits.values())edit.save.disabled=state.busy||state.needsReload||edit.input.value===edit.original;
  state.card.setAttribute('aria-busy',String(state.busy));
}
function memoryEditing(state,edit,editing,{focus=false}={}){
  edit.editing=editing;edit.content.hidden=editing;edit.editor.hidden=!editing;edit.editButton.hidden=editing;edit.row.dataset.editing=String(editing);
  edit.draft.hidden=edit.input.value===edit.original;memoryControls(state);
  if(focus)(editing?edit.input:edit.editButton).focus?.();
}
function acceptMemory(state,data,changedId,{acceptAutomatic=false,acceptSleep=false}={}){
  if(data.user!==state.user.id||!Array.isArray(data.entries)||typeof data.revision!=='string')throw new Error('记忆响应与当前账号不匹配，请重新加载。');
  const automatic=data.automatic??{enabled:true,reviewEveryTurns:10};
  if(typeof automatic.enabled!=='boolean'||!Number.isInteger(automatic.reviewEveryTurns)||automatic.reviewEveryTurns<1||automatic.reviewEveryTurns>200)throw new Error('自动记忆设置无效，请重新加载。');
  const sleep=data.sleep??{enabled:true,time:'03:00',timeZone:'Asia/Hong_Kong'};
  if(!validMemorySleep(sleep))throw new Error('睡眠整理设置无效，请重新加载。');
  const keepAutomaticDraft=state.loaded&&!acceptAutomatic&&automaticMemoryDirty(state);
  const keepSleepDraft=state.loaded&&!acceptSleep&&sleepMemoryDirty(state);
  const openEditors=new Set([...state.edits].filter(([id,edit])=>id!==changedId&&edit.editing).map(([id])=>id));
  const drafts=new Map([...state.edits].filter(([id,edit])=>id!==changedId&&edit.input.value!==edit.original).map(([id,edit])=>[id,edit.input.value]));
  state.automaticSaved={...automatic};
  state.sleepSaved={...sleep};
  if(!keepAutomaticDraft){state.automaticEnabled.checked=automatic.enabled;state.reviewEveryTurns.value=String(automatic.reviewEveryTurns);}
  if(!keepSleepDraft){state.sleepEnabled.checked=sleep.enabled;state.sleepTime.value=sleep.time;}
  state.automaticStatus.textContent=automatic.enabled?`已保存：自动记忆已开启，每完成 ${automatic.reviewEveryTurns} 轮回顾最近对话。`:'已保存：自动记忆已关闭，现有记忆仍会加载，也可以继续手动编辑。';automaticMemoryDraft(state);
  sleepMemoryDraft(state);sleepMemoryStatus(state,data.sleepStatus);
  state.automaticSummary.textContent=automatic.enabled?`自动记忆已开启 · 每 ${automatic.reviewEveryTurns} 轮回顾${sleep.enabled?' · 睡眠整理 '+sleep.time:''}`:'自动记忆已关闭';
  state.revision=data.revision;state.loaded=true;state.needsReload=false;state.confirmRefresh=false;state.refresh.textContent='刷新记忆';state.cancelRefresh.hidden=true;state.list.replaceChildren();state.edits.clear();state.controls=[state.addInput,state.add,state.automaticEnabled,state.reviewEveryTurns,state.saveAutomatic,state.sleepEnabled,state.sleepTime,state.saveSleep];
  state.summary.textContent=`${data.entries.length} / 40 条 · ${data.entries.reduce((sum,entry)=>sum+entry.text.length,0)} / 8000 字符`;
  if(!data.entries.length)state.list.append(memoryNode('p','还没有记忆。可以手动添加，也可以开启自动提炼。','memory-empty'));
  for(const entry of data.entries){
    const category={preference:'长期偏好',profile:'用户信息',project:'项目背景',lesson:'经验与纠正'}[entry.category],origin=entry.origin==='automatic'?'自动提炼':'手动添加';
    const row=memoryNode('article',undefined,'memory-entry'),header=memoryNode('div',undefined,'memory-entry-header'),meta=memoryNode('div',undefined,'memory-meta'),content=memoryNode('p',entry.text,'memory-content'),editor=memoryNode('div',undefined,'memory-editor'),input=memoryNode('textarea'),draft=memoryNode('small','尚未保存','memory-draft');
    if(category)meta.append(memoryNode('span',category,'memory-category'));meta.append(memoryNode('span',origin));if(entry.manualEdited)meta.append(memoryNode('span','已手动编辑'));meta.setAttribute('title','记忆编号：'+entry.id);draft.hidden=true;
    input.rows=3;input.maxLength=2000;input.value=drafts.get(entry.id)??entry.text;input.setAttribute('aria-label',state.user.label+' 的记忆 '+entry.id);
    const editButton=memoryNode('button','编辑','secondary memory-edit'),save=memoryNode('button','保存修改'),cancelEdit=memoryNode('button','取消编辑','secondary'),remove=memoryNode('button','删除','secondary memory-remove'),cancel=memoryNode('button','取消删除','secondary'),actions=memoryNode('div',undefined,'memory-entry-actions'),editorActions=memoryNode('div',undefined,'memory-editor-actions');
    for(const button of [editButton,save,cancelEdit,remove,cancel])button.type='button';cancel.hidden=true;
    let evidence;
    if(typeof entry.evidence==='string'&&entry.evidence){evidence=memoryNode('details',undefined,'memory-evidence');evidence.append(memoryNode('summary','查看记忆依据'),memoryNode('p',entry.evidence));if(typeof entry.source?.messageId==='string')evidence.append(memoryNode('small','来源消息：'+entry.source.messageId));}
    const edit={input,original:entry.text,row,meta,content,editor,draft,editButton,save,cancelEdit,remove,cancel,evidence,editing:false};
    editButton.onclick=()=>{if(state.busy||state.needsReload)return;memoryEditing(state,edit,true,{focus:true});};
    cancelEdit.onclick=()=>{if(state.busy||state.needsReload)return;input.value=edit.original;memoryEditing(state,edit,false,{focus:true});};
    input.oninput=()=>{draft.hidden=input.value===edit.original;memoryControls(state);};
    save.onclick=()=>changeMemory(state,{action:'update',id:entry.id,text:input.value});
    remove.onclick=()=>{if(state.busy||state.needsReload)return;if(cancel.hidden){cancel.hidden=false;remove.textContent='确认删除';}else return changeMemory(state,{action:'remove',id:entry.id});};
    cancel.onclick=()=>{cancel.hidden=true;remove.textContent='删除';};
    state.edits.set(entry.id,edit);state.controls.push(input,editButton,save,cancelEdit,remove,cancel);actions.append(editButton,remove,cancel);header.append(meta,actions);editorActions.append(save,cancelEdit,draft);editor.append(input,editorActions);row.append(header,content,editor);if(evidence)row.append(evidence);
    memoryEditing(state,edit,openEditors.has(entry.id)||drafts.has(entry.id));
    state.list.append(row);
  }
}
async function loadMemory(state,discard=false){
  if(state.busy||privateMemoryCards.get(state.user.id)!==state)return;
  if(state.loaded&&memoryDrafts(state)&&!discard){state.confirmRefresh=true;state.refresh.textContent='确认丢弃草稿并刷新';state.cancelRefresh.hidden=false;state.message.textContent='刷新会丢弃此账号未保存的修改；也可以取消刷新，先复制或保存草稿。';return;}
  state.confirmRefresh=false;state.refresh.textContent='刷新记忆';state.cancelRefresh.hidden=true;state.busy=true;state.message.textContent='正在读取此账号的记忆…';memoryControls(state);
  try{
    const data=await api('/api/memory/private?user='+encodeURIComponent(state.user.id));
    if(privateMemoryCards.get(state.user.id)!==state)return;
    // Explicit reload discards drafts only after the read succeeds.
    const oldEdits=state.edits;state.edits=new Map();
    try{acceptMemory(state,data,undefined,{acceptAutomatic:true,acceptSleep:true});}catch(e){state.edits=oldEdits;throw e;}
    state.addInput.value='';state.message.textContent='已读取。保存后从该账号的下一次任务起加载。';
  }catch(e){state.needsReload=true;state.message.textContent='读取失败：'+e.message+' 已有内容和草稿已保留，请刷新记忆重试。';}
  finally{state.busy=false;memoryControls(state);}
}
async function changeMemory(state,change){
  if(state.busy||!state.loaded||state.needsReload||privateMemoryCards.get(state.user.id)!==state)return;
  if(change.action==='configure'){
    if(typeof change.automatic?.enabled!=='boolean'||!Number.isInteger(change.automatic.reviewEveryTurns)||change.automatic.reviewEveryTurns<1||change.automatic.reviewEveryTurns>200){state.message.textContent='回顾间隔需要为 1–200 的整数轮数。';return;}
  }else if(change.action==='configure-sleep'){
    if(!validMemorySleep(change.sleep)){state.message.textContent='整理时间需要为 00:00–23:59，时区固定为香港时间。';return;}
  }else if(change.action!=='remove'&&(!change.text.trim()||change.text.length>2000)){state.message.textContent='记忆内容需要为 1–2000 字符。';return;}
  state.busy=true;state.message.textContent='正在保存此账号的记忆…';memoryControls(state);
  try{
    const data=await api('/api/memory/private',{user:state.user.id,revision:state.revision,...change});
    if(privateMemoryCards.get(state.user.id)!==state)return;
    acceptMemory(state,data,change.id,{acceptAutomatic:change.action==='configure',acceptSleep:change.action==='configure-sleep'});if(change.action==='add')state.addInput.value='';
    state.message.textContent=change.action==='configure-sleep'?'此账号的每日睡眠整理设置已保存。':change.action==='configure'?'此账号的自动记忆设置已保存。':change.action==='remove'?'已删除此账号的记忆，下一次任务起加载。':'已保存到此账号的独立记忆，下一次任务起加载。';
  }catch(e){
    // A failed/uncertain write must be read back before another write, never replayed.
    state.needsReload=true;state.message.textContent=e.message+' 草稿已保留；请先复制需要的内容，再刷新记忆核对结果。';
  }finally{state.busy=false;memoryControls(state);}
}
function syncPrivateMemories(users){
  const ids=new Set(users.map(user=>user.id));for(const [id,state] of privateMemoryCards)if(!ids.has(id)){state.card.remove();privateMemoryCards.delete(id);}
  $('privateMemoryEmpty').hidden=users.length>0;
  for(const user of users){
    let state=privateMemoryCards.get(user.id);
    if(state){state.user=user;state.title.textContent=user.label;continue;}
    const card=memoryNode('section',undefined,'memory-account'),title=memoryNode('h3',user.label),identity=memoryNode('small','账号标识：'+user.id),summary=memoryNode('p','尚未读取','memory-capacity'),message=memoryNode('p','正在读取…','memory-message'),list=memoryNode('div'),refresh=memoryNode('button','刷新记忆','secondary'),cancelRefresh=memoryNode('button','取消刷新','secondary'),addLabel=memoryNode('label','记忆内容'),addInput=memoryNode('textarea'),add=memoryNode('button','新增记忆');
    const header=memoryNode('div',undefined,'memory-account-header'),accountInfo=memoryNode('div'),refreshActions=memoryNode('div',undefined,'memory-refresh-actions'),body=memoryNode('div',undefined,'memory-body'),collection=memoryNode('div',undefined,'memory-collection'),collectionHeading=memoryNode('div',undefined,'memory-collection-heading'),composer=memoryNode('div',undefined,'memory-composer'),automaticDetails=memoryNode('details',undefined,'memory-settings'),automaticSummary=memoryNode('summary','自动记忆设置');
    const automaticControls=memoryNode('div',undefined,'memory-automatic'),automaticLabel=memoryNode('label',undefined,'memory-toggle'),automaticEnabled=memoryNode('input'),automaticText=memoryNode('span','自动记忆总开关'),reviewLabel=memoryNode('label','每完成多少轮回顾最近对话'),reviewEveryTurns=memoryNode('input'),automaticStatus=memoryNode('p','正在读取自动记忆设置…'),automaticDraft=memoryNode('small','设置修改尚未保存。'),saveAutomatic=memoryNode('button','保存自动记忆设置');
    const sleepControls=memoryNode('section',undefined,'memory-automatic memory-sleep'),sleepLabel=memoryNode('label',undefined,'memory-toggle'),sleepEnabled=memoryNode('input'),sleepTimeLabel=memoryNode('label','整理时间（香港时间）'),sleepTime=memoryNode('input'),sleepStatus=memoryNode('p','正在读取睡眠整理设置…','memory-sleep-status'),sleepDraft=memoryNode('small','睡眠整理设置修改尚未保存。'),saveSleep=memoryNode('button','保存睡眠整理设置');
    automaticEnabled.type='checkbox';automaticEnabled.checked=true;automaticEnabled.setAttribute('aria-label',user.label+' 的自动记忆开关');reviewEveryTurns.type='number';reviewEveryTurns.min='1';reviewEveryTurns.max='200';reviewEveryTurns.step='1';reviewEveryTurns.value='10';reviewEveryTurns.setAttribute('aria-label',user.label+' 的记忆回顾间隔');automaticDraft.hidden=true;automaticStatus.setAttribute('role','status');automaticLabel.append(automaticEnabled,automaticText);reviewLabel.append(reviewEveryTurns);automaticControls.append(automaticLabel,reviewLabel,automaticStatus,automaticDraft,saveAutomatic);
    sleepEnabled.type='checkbox';sleepEnabled.checked=true;sleepEnabled.setAttribute('aria-label',user.label+' 的每日睡眠整理开关');sleepTime.type='time';sleepTime.step='60';sleepTime.value='03:00';sleepTime.setAttribute('aria-label',user.label+' 的睡眠整理时间（香港时间）');sleepDraft.hidden=true;sleepStatus.setAttribute('role','status');sleepStatus.setAttribute('aria-live','polite');sleepLabel.append(sleepEnabled,memoryNode('span','开启每日睡眠整理'));sleepTimeLabel.append(sleepTime);sleepControls.append(memoryNode('h4','每日睡眠整理'),sleepLabel,sleepTimeLabel,memoryNode('p','每天在设定时间整理前一天 00:00–24:00 的对话，账号忙时顺延。关闭自动记忆总开关时暂停。新启用从当天开始收集，次日整理，不回扫启用前的历史。'),sleepStatus,sleepDraft,saveSleep);
    message.setAttribute('role','status');message.setAttribute('aria-live','polite');list.className='memory-list';addInput.rows=5;addInput.maxLength=2000;addInput.value='';addInput.placeholder='例如：回答时先给结论，再说明操作步骤。';addInput.setAttribute('aria-label',user.label+' 的新增记忆');addLabel.append(addInput);cancelRefresh.hidden=true;
    for(const button of [refresh,cancelRefresh,add,saveAutomatic,saveSleep])button.type='button';
    state={user,card,title,summary,message,list,refresh,cancelRefresh,addInput,add,automaticEnabled,reviewEveryTurns,automaticStatus,automaticDraft,automaticSummary,saveAutomatic,automaticSaved:{enabled:true,reviewEveryTurns:10},sleepEnabled,sleepTime,sleepStatus,sleepDraft,saveSleep,sleepSaved:{enabled:true,time:'03:00',timeZone:'Asia/Hong_Kong'},controls:[addInput,add,automaticEnabled,reviewEveryTurns,saveAutomatic,sleepEnabled,sleepTime,saveSleep],edits:new Map(),busy:false,loaded:false,needsReload:false};
    automaticEnabled.onchange=()=>automaticMemoryDraft(state);reviewEveryTurns.oninput=()=>automaticMemoryDraft(state);saveAutomatic.onclick=()=>changeMemory(state,{action:'configure',automatic:{enabled:automaticEnabled.checked,reviewEveryTurns:Number(reviewEveryTurns.value)}});
    sleepEnabled.onchange=()=>sleepMemoryDraft(state);sleepTime.oninput=()=>sleepMemoryDraft(state);saveSleep.onclick=()=>changeMemory(state,{action:'configure-sleep',sleep:{enabled:sleepEnabled.checked,time:sleepTime.value,timeZone:'Asia/Hong_Kong'}});
    refresh.onclick=()=>loadMemory(state,state.confirmRefresh);cancelRefresh.onclick=()=>{state.confirmRefresh=false;refresh.textContent='刷新记忆';cancelRefresh.hidden=true;message.textContent='已取消刷新，草稿已保留。';};add.onclick=()=>changeMemory(state,{action:'add',text:addInput.value});
    accountInfo.append(title,identity);refreshActions.append(refresh,cancelRefresh);header.append(accountInfo,refreshActions);collectionHeading.append(memoryNode('h4','已保存的记忆'),summary);collection.append(collectionHeading,list);composer.append(memoryNode('h4','添加新记忆'),memoryNode('p','只保存到此账号，适合长期偏好、背景和经验。'),addLabel,memoryNode('small','每条最多 2000 字符'),add);body.append(collection,composer);automaticDetails.append(automaticSummary,automaticControls,sleepControls);card.append(header,message,body,automaticDetails);privateMemoryCards.set(user.id,state);$('privateMemories').append(card);void loadMemory(state);
  }
}
function modelDraft(state){return {model:state.model.value,...(state.model.value==='default'?{}:{effort:state.effort.value})};}
function modelDirty(state){return state.loaded&&JSON.stringify(modelDraft(state))!==JSON.stringify(state.saved);}
function describeModel(state,current){
  if(current.inherited||current.model==='default')return '继承 Codex 默认'+(current.model!=='default'&&current.model?`（${current.model}，推理强度 ${current.effort||'默认'}）`:'');
  const name=state.catalog.find(entry=>entry.model===current.model)?.name||current.model;return `${name}，推理强度 ${current.effort||'默认'}`;
}
function modelFeedback(state,kind,title,detail){
  state.feedbackKind=kind;state.message.dataset.state=kind;state.message.setAttribute('role',kind==='error'?'alert':'status');state.message.setAttribute('aria-live',kind==='error'?'assertive':'polite');
  state.feedbackTitle.textContent=title;state.feedbackDetail.textContent=detail;state.feedbackTime.hidden=kind!=='success';
  if(kind==='success'){const now=new Date();state.feedbackTime.dateTime=now.toISOString();state.feedbackTime.textContent=now.toLocaleTimeString('zh-CN',{hour12:false})+' 已确认';}
}
function modelCurrent(state,current){state.current.textContent=`当前已保存：${describeModel(state,current)}`;}
function modelEdited(state){
  modelFeedback(state,modelDirty(state)?'dirty':'idle',modelDirty(state)?'选择尚未保存':'与当前已保存设置一致',modelDirty(state)?describeModel(state,modelDraft(state))+'。点击“保存此账号模型”保存选择。':'此账号的模型设置没有变化。');modelControls(state);
}
function modelControls(state){
  const entry=state.catalog.find(x=>x.model===state.model.value);
  state.model.disabled=state.busy||!state.loaded||state.unconfirmed;
  state.effort.disabled=state.busy||!state.loaded||state.unconfirmed||state.model.value==='default'||!entry;
  state.save.disabled=state.busy||state.unconfirmed||!modelDirty(state)||(state.model.value!=='default'&&!entry?.efforts.includes(state.effort.value));
  state.save.dataset.state=state.pending==='saving'?'saving':state.unconfirmed?'unknown':!modelDirty(state)&&state.feedbackKind==='success'?'success':'idle';
  state.save.textContent=state.pending==='saving'?'正在保存…':state.unconfirmed?'等待核对':state.save.dataset.state==='success'?'已保存':'保存此账号模型';
  state.save.setAttribute('aria-label',state.save.textContent);
  state.reload.disabled=state.busy;state.reload.textContent=state.pending==='loading'?'正在读取…':state.unconfirmed?'核对保存结果':state.loaded?'刷新模型列表':'加载模型列表';
  state.fields.setAttribute('aria-busy',String(state.busy));state.actions.setAttribute('aria-busy',String(state.busy));
}
function fillModelEfforts(state,desired,preserve=false){
  state.effort.replaceChildren();const entry=state.catalog.find(x=>x.model===state.model.value);
  for(const value of entry?.efforts||[state.model.value==='default'?'':desired||'']){const option=memoryNode('option',value||'跟随 Codex 默认');option.value=value;state.effort.append(option);}
  if(preserve&&entry&&desired&&!entry.efforts.includes(desired)){const option=memoryNode('option',desired+'（当前设置，暂不可选）');option.value=desired;option.disabled=true;state.effort.append(option);}
  state.effort.value=entry?(preserve&&desired?desired:entry.efforts.includes(desired)?desired:entry.defaultEffort):state.model.value==='default'?'':desired||'';
}
function acceptModel(state,current,draft){
  state.saved={model:current.inherited?'default':current.model,...(current.inherited?{}:{effort:current.effort})};
  const choice=draft||state.saved;
  state.model.replaceChildren();const inherited=memoryNode('option','继承 Codex 默认');inherited.value='default';state.model.append(inherited);
  for(const entry of state.catalog){const option=memoryNode('option',`${entry.name} · ${entry.inputModalities.includes('image')?'支持图片':'仅文字'}`);option.value=entry.model;state.model.append(option);}
  if(choice.model!=='default'&&!state.catalog.some(x=>x.model===choice.model)){const option=memoryNode('option',choice.model+'（列表暂未返回）');option.value=choice.model;option.disabled=true;state.model.append(option);}
  state.model.value=choice.model;fillModelEfforts(state,choice.effort,true);state.loaded=true;
  state.modelRevision++;state.confirmed=current;modelCurrent(state,current);
}
async function loadAccountModels(state){
  if(state.busy)return;const draft=modelDirty(state)?modelDraft(state):null,checking=state.unconfirmed;state.busy=true;state.pending='loading';state.loadAttempted=true;modelControls(state);
  modelFeedback(state,'loading',checking?'正在核对保存结果…':'正在读取模型列表…',checking?'正在查询此账号当前保存的设置，不会重复提交。':'从此账号读取可用模型与推理强度。');
  try{
    const data=await api('/api/models?user='+encodeURIComponent(state.user.id));state.catalog=data.models;acceptModel(state,data.current,draft);state.unconfirmed=false;
    if(checking&&!modelDirty(state))modelFeedback(state,'success','已核对：模型已保存',describeModel(state,data.current)+'。下一次任务生效，当前会话上下文保留。');
    else if(checking)modelFeedback(state,'dirty','已核对：当前设置与选择不同','当前保存：'+describeModel(state,data.current)+'。未保存的选择已保留，可确认后重新保存。');
    else modelFeedback(state,draft?'dirty':'idle',draft?'模型列表已刷新':'模型列表已加载',draft?'未保存的选择已保留。'+describeModel(state,modelDraft(state))+'。':'选择模型和推理强度后，保存到此账号。');
  }
  catch(error){modelFeedback(state,checking?'unknown':'error',checking?'仍未确认保存结果':'模型列表读取失败',error.message+(checking?' 请点击“核对保存结果”重新读取。':' 请点击“加载模型列表”或“刷新模型列表”重试。'));}
  finally{state.busy=false;state.pending=null;modelControls(state);}
}
function loadVisibleModels(){if(activePanel==='accounts')for(const state of accountCards.values())if(!state.loadAttempted)void loadAccountModels(state);}
function createAccountCard(user){
  const card=memoryNode('div',undefined,'result'),title=memoryNode('h3'),workspaceLabel=memoryNode('label','项目目录'),workspace=memoryNode('input'),assign=memoryNode('button','分配该账号的项目目录','secondary');
  workspaceLabel.append(workspace);assign.type='button';
  const editor=memoryNode('div',undefined,'account-model'),heading=memoryNode('h4','使用模型'),current=memoryNode('p'),fields=memoryNode('div',undefined,'account-model-fields'),modelLabel=memoryNode('label','模型'),model=memoryNode('select'),effortLabel=memoryNode('label','推理强度'),effort=memoryNode('select');
  const placeholder=memoryNode('option','等待读取此账号模型…');placeholder.value='';model.append(placeholder);modelLabel.append(model);effortLabel.append(effort);fields.append(modelLabel,effortLabel);
  const save=memoryNode('button','保存此账号模型','model-save'),reload=memoryNode('button','加载模型列表','secondary'),actions=memoryNode('div',undefined,'model-actions'),message=memoryNode('div',undefined,'model-message'),feedbackMarker=memoryNode('span',undefined,'model-feedback-marker'),feedbackHeading=memoryNode('div',undefined,'model-feedback-heading'),feedbackTitle=memoryNode('strong'),feedbackTime=memoryNode('time'),feedbackDetail=memoryNode('p'),note=memoryNode('small','设置仅影响此账号。任务执行和结果发送期间暂不能切换。'),details=memoryNode('pre');
  save.type=reload.type='button';message.setAttribute('role','status');message.setAttribute('aria-atomic','true');feedbackMarker.setAttribute('aria-hidden','true');feedbackHeading.append(feedbackTitle,feedbackTime);message.append(feedbackMarker,feedbackHeading,feedbackDetail);actions.append(save,reload);editor.append(heading,current,fields,actions,message,note);card.append(title,workspaceLabel,assign,editor,details);
  const state={user,card,title,workspace,assign,editor,fields,actions,current,model,effort,save,reload,message,feedbackTitle,feedbackTime,feedbackDetail,details,catalog:[],loaded:false,busy:false,pending:null,unconfirmed:false,loadAttempted:false,saved:null,modelRevision:0};
  assign.onclick=async()=>{assign.disabled=true;try{await api('/api/user',{id:state.user.id,workspace:workspace.value});await refresh();}catch(error){$('notice').textContent=error.message;}finally{assign.disabled=false;}};
  model.onchange=()=>{fillModelEfforts(state,effort.value||state.saved?.effort);modelEdited(state);};effort.onchange=()=>modelEdited(state);
  reload.onclick=()=>loadAccountModels(state);
  save.onclick=async()=>{
    if(save.disabled)return;const choice=modelDraft(state);let acknowledged=false;state.busy=true;state.pending='saving';modelControls(state);modelFeedback(state,'saving','正在保存此账号模型…',describeModel(state,choice)+'。请稍候，等待服务确认。');
    try{const data=await api('/api/model',{user:state.user.id,...choice});acceptModel(state,data.current);acknowledged=true;modelFeedback(state,'success','模型已保存',describeModel(state,data.current)+'。下一次任务生效，当前会话上下文保留。');}
    catch(error){
      const rejected=error.auth||(error.status>=400&&error.status<500);state.unconfirmed=!rejected;
      modelFeedback(state,rejected?'error':'unknown',rejected?'模型未保存':'保存结果尚未确认',error.message+(rejected?' 你的选择已保留，可在解决原因后重新保存。':' 请点击“核对保存结果”查看当前设置，暂勿重复保存。'));
    }
    finally{state.busy=false;state.pending=null;modelControls(state);}
    if(acknowledged)void refresh();
  };
  modelFeedback(state,'idle','等待加载模型列表','进入账号管理后读取此账号的模型设置。');modelControls(state);return state;
}
function syncAccountCards(users,revisions){
  const ids=new Set(users.map(user=>user.id));for(const [id,state] of accountCards)if(!ids.has(id)){state.card.remove();accountCards.delete(id);}
  for(const user of users){
    let state=accountCards.get(user.id);if(!state){state=createAccountCard(user);accountCards.set(user.id,state);$('results').append(state.card);state.workspace.value=user.workspace;}
    if(state.workspace.value===state.user.workspace)state.workspace.value=user.workspace;state.user=user;state.title.textContent=user.label;
    state.workspace.setAttribute('aria-label',user.label+' 的项目目录');state.model.setAttribute('aria-label',user.label+' 模型');state.effort.setAttribute('aria-label',user.label+' 推理强度');
    const freshModel=!revisions?.has(user.id)||revisions.get(user.id)===state.modelRevision;
    if(freshModel&&!state.busy&&!state.unconfirmed)modelCurrent(state,user.model||{inherited:true});
    const currentChoice=user.model&&{model:user.model.inherited?'default':user.model.model,...(user.model.inherited?{}:{effort:user.model.effort})};
    if(freshModel&&state.loaded&&!state.busy&&!state.unconfirmed&&!modelDirty(state)&&currentChoice&&JSON.stringify(currentChoice)!==JSON.stringify(state.saved)){acceptModel(state,user.model);modelFeedback(state,'idle','模型设置已同步',describeModel(state,user.model)+'。其他页面或 QQ 中的修改已同步到这里。');modelControls(state);}
    state.details.textContent=`独立进程：${user.process||'按需启动'}\n`+user.sessions.map(x=>`${x.status}\n${x.cwd}\n最近执行模型：${x.model||'未知'} · ${x.effort||'默认'}\n${x.last||'尚无结果'}`).join('\n\n');
  }
  loadVisibleModels();
}
async function refresh(){if(refreshing)return;refreshing=true;try{
  const modelRevisions=new Map([...accountCards].map(([id,state])=>[id,state.modelRevision]));
  const s=await api('/api/status');if(initial){$('appId').value=s.appId;$('sandbox').checked=s.sandbox;$('globalMemory').value=s.globalMemory||'';$('rotationTurns').value=s.rotationTurns||40;$('idleHours').value=s.idleHours||6;initial=false;}
  hasData=true;if(refreshError&&$('notice').textContent===refreshError)$('notice').textContent='';refreshError='';statusSummary('connectionState','页面已连接 · '+new Date().toLocaleTimeString('zh-CN'),'ok');refreshSummary(s);$('status').textContent=`QQ：${s.qq}\nCodex：${s.codex}\n授权账号：${s.users.length}\n${s.multimodal}`;
  $('commands').textContent=s.commands?.ok?`已同步 ${s.commands.count} 个指令${s.commands.quickMenu?.ok?'，底部菜单：'+s.commands.quickMenu.groups.join('、'):''}；保留 ${s.commands.preservedPanels} 个其他面板；最近核对 ${new Date(s.commands.time).toLocaleString('zh-CN')}`:(s.commands?.message||'等待同步…');
  $('pair').replaceChildren(...s.pairingCodes.map(p=>{const pre=document.createElement('pre');pre.textContent=`${p.label}\n${p.command}`;return pre;}));
  $('logs').textContent=s.logs.join('\n');syncPrivateMemories(s.users);globalThis.qqPersona?.sync(s.users);
  syncAccountCards(s.users,modelRevisions);
}catch(e){motion?.update(false);statusSummary('connectionState',(e.auth?'页面未登录':'页面连接中断')+(hasData?' · 数据已过期':'，无法读取数据'),'error');for(const id of ['qqState','codexState'])statusSummary(id,hasData?'状态已过期':'尚未读取','warn');if(!hasData){if($('accountRows'))$('accountRows').textContent='暂时无法读取账号';$('status').textContent=e.auth?'未登录，请从本机启动脚本验证后查看':'读取失败，正在重试';$('commands').textContent='暂未获取指令状态';}else if(!$('status').textContent.startsWith('数据已过期'))$('status').textContent='数据已过期，以下为上次读取的状态：\n'+$('status').textContent;refreshError=e.message;$('notice').textContent=e.message;}finally{refreshing=false;}}
$('form').onsubmit=async e=>{e.preventDefault();try{await api('/api/config',{appId:$('appId').value.trim(),clientSecret:$('clientSecret').value.trim(),sandbox:$('sandbox').checked});$('clientSecret').value='';$('notice').textContent='已保存，正在连接 QQ。';await refresh();}catch(e){$('notice').textContent=e.message;}};
$('reconnect').onclick=async()=>{try{await api('/api/reconnect',{});await refresh();}catch(e){$('notice').textContent=e.message;}};
$('pairButton').onclick=async()=>{try{await api('/api/pair',{label:$('userLabel').value});await refresh();}catch(e){$('notice').textContent=e.message;}};
$('saveMemory').onclick=async()=>{try{await api('/api/memory',{text:$('globalMemory').value});$('notice').textContent='全局记忆已保存，下次任务起加载。';}catch(e){$('notice').textContent=e.message;}};
$('saveLifecycle').onclick=async()=>{try{await api('/api/lifecycle',{rotationTurns:Number($('rotationTurns').value),idleHours:Number($('idleHours').value)});$('notice').textContent='会话策略已保存。';}catch(e){$('notice').textContent=e.message;}};
$('syncCommands').onclick=async()=>{const b=$('syncCommands');b.disabled=true;try{const s=await api('/api/commands/sync',{});$('notice').textContent=`QQ 已回读核对 ${s.count} 个指令。`;await refresh();}catch(e){$('notice').textContent=e.message;}finally{b.disabled=false;}};
document.addEventListener('qq-ui-retry',()=>void refresh());document.addEventListener('visibilitychange',()=>{if(!document.hidden)void refresh();});void refresh();setInterval(()=>{if(!document.hidden)void refresh();},5000);
