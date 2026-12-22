/* Account persona editor: Markdown is displayed as text, never inserted as HTML. */
globalThis.qqPersona=(()=>{
  const cards=new Map();let visible=false;
  const $=id=>document.getElementById(id);
  function node(tag,text,className){const item=document.createElement(tag);if(text!==undefined)item.textContent=text;if(className)item.className=className;return item;}
  function current(state){return cards.get(state.user.id)===state;}
  function dirty(state){return state.loaded&&state.input.value!==state.markdown;}
  function controls(state){
    state.card.setAttribute('aria-busy',String(state.busy));
    state.reload.disabled=state.busy;state.edit.disabled=state.busy||!state.loaded;
    state.input.disabled=state.busy||!state.loaded;state.cancel.disabled=state.busy;
    state.save.disabled=state.busy||!state.loaded||state.needsReload||!dirty(state)||!state.input.value.trim();
    state.draft.hidden=!dirty(state);state.preview.hidden=state.editing;state.editor.hidden=!state.editing;
    state.edit.hidden=state.editing;
  }
  function accept(state,data,{saved=false}={}){
    if(data.user!==state.user.id||typeof data.markdown!=='string'||typeof data.revision!=='string'||typeof data.custom!=='boolean')throw new Error('人格响应与当前账号不匹配，请重新加载。');
    const keepDraft=!saved&&dirty(state),draft=state.input.value;
    state.markdown=data.markdown;state.revision=data.revision;state.loaded=true;state.needsReload=false;
    state.input.value=keepDraft?draft:data.markdown;state.preview.textContent=data.markdown;
    state.source.textContent=data.custom?'已保存的自定义人格 · persona.md':'当前使用默认人格';
    return keepDraft;
  }
  async function load(state){
    if(state.busy||!current(state))return;
    state.busy=true;state.message.textContent='正在读取人格…';controls(state);
    try{
      const data=await qqUI.request('/api/persona?user='+encodeURIComponent(state.user.id),undefined,null,10000,false,{localFeedback:true});
      if(!current(state))return;
      const kept=accept(state,data);state.message.textContent=kept?'已重新加载当前人格，编辑草稿已保留；请核对后再保存。':'已读取当前人格。';
    }catch(error){if(current(state)){state.needsReload=true;state.message.textContent=error.message;}}
    finally{state.busy=false;if(current(state))controls(state);}
  }
  async function save(state){
    if(state.busy||!current(state)||!state.loaded||state.needsReload||!dirty(state))return;
    if(!state.input.value.trim()||state.input.value.length>12000){state.message.textContent='人格 Markdown 需要 1–12000 个字符。';return;}
    state.busy=true;state.message.textContent='正在保存人格…';controls(state);
    try{
      const data=await qqUI.request('/api/persona',{user:state.user.id,revision:state.revision,markdown:state.input.value},null,10000,false,{localFeedback:true});
      if(!current(state))return;
      if(data.ok!==true||data.markdown!==state.input.value)throw new Error('保存结果未确认');
      accept(state,data,{saved:true});state.editing=false;state.message.textContent='人格已保存，从此账号下一轮对话起使用。';
    }catch(error){if(current(state)){state.needsReload=true;state.message.textContent=error.message+' 请重新加载核对保存结果；草稿已保留。';}}
    finally{state.busy=false;if(current(state))controls(state);}
  }
  function sync(users){
    const ids=new Set(users.map(user=>user.id));
    for(const [id,state] of cards)if(!ids.has(id)){state.card.remove();cards.delete(id);}
    if($('personaEmpty'))$('personaEmpty').hidden=users.length>0;
    for(const user of users){
      let state=cards.get(user.id);
      if(state){state.user=user;state.title.textContent=user.label;continue;}
      const card=node('article',undefined,'surface card persona-card'),header=node('div',undefined,'section-heading'),title=node('h2',user.label),identity=node('small',user.id),source=node('p','尚未读取人格','card-intro'),preview=node('pre',undefined,'persona-markdown'),editor=node('div'),input=node('textarea'),actions=node('div',undefined,'actions'),editorActions=node('div',undefined,'actions'),message=node('p','进入人格设置后读取。','persona-message'),draft=node('small','尚未保存','memory-draft');
      const edit=node('button','编辑 Markdown'),reload=node('button','重新加载','secondary'),saveButton=node('button','保存人格'),cancel=node('button','取消编辑','secondary');
      for(const button of [edit,reload,saveButton,cancel])button.type='button';
      input.rows=16;input.maxLength=12000;input.spellcheck=false;input.className='persona-input';input.setAttribute('aria-label',user.label+' 的人格 Markdown');message.setAttribute('role','status');
      state={user,card,title,source,preview,editor,input,edit,reload,save:saveButton,cancel,message,draft,busy:false,loaded:false,editing:false,needsReload:false,markdown:'',revision:''};
      edit.onclick=()=>{if(state.busy||!state.loaded)return;state.editing=true;controls(state);input.focus?.();};
      input.oninput=()=>controls(state);
      cancel.onclick=()=>{if(state.busy)return;input.value=state.markdown;state.editing=false;controls(state);};
      reload.onclick=()=>load(state);saveButton.onclick=()=>save(state);
      header.append(title,identity);actions.append(edit,reload);editorActions.append(saveButton,cancel,draft);editor.append(input,editorActions);card.append(header,source,preview,editor,actions,message);cards.set(user.id,state);$('personaCards').append(card);controls(state);
    }
    if(visible)for(const state of cards.values())if(!state.loaded&&!state.busy&&!state.needsReload)void load(state);
  }
  return {sync,setVisible(value){visible=value;if(visible)for(const state of cards.values())if(!state.loaded&&!state.busy&&!state.needsReload)void load(state);}};
})();
