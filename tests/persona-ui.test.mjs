import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source=fs.readFileSync(new URL('../public/persona.js',import.meta.url),'utf8');
const turn=()=>new Promise(resolve=>setImmediate(resolve));
const deferred=()=>{let resolve;const promise=new Promise(done=>resolve=done);return {resolve,promise};};
function browser(intercept=()=>{}){
  const elements=new Map(),calls=[],data={A:{user:'A',markdown:'# 账号 A\n\n<script>hello</script>',revision:'a1',custom:false},B:{user:'B',markdown:'# 账号 B',revision:'b1',custom:false}};
  function element(tag='div'){
    return {tag,children:[],hidden:false,disabled:false,value:'',attributes:{},_text:'',
      get textContent(){return this._text+this.children.map(child=>child.textContent).join('');},set textContent(value){this._text=String(value);this.children=[];},
      append(...items){for(const item of items){item.parent=this;this.children.push(item);}},
      remove(){this.parent.children=this.parent.children.filter(item=>item!==this);},setAttribute(key,value){this.attributes[key]=value;},focus(){this.focused=true;}};
  }
  const users=['A','B'].map(id=>({id,label:'账号 '+id}));
  const context=vm.createContext({document:{createElement:element,getElementById(id){if(!elements.has(id))elements.set(id,element());return elements.get(id);}},qqUI:{async request(url,body){
    calls.push({url,body});const custom=intercept(url,body,data);if(custom!==undefined)return custom;
    const user=body?.user||new URL(url,'http://localhost').searchParams.get('user');
    if(body){assert.equal(body.revision,data[user].revision);data[user]={user,markdown:body.markdown,revision:data[user].revision+'-next',custom:true};}
    return structuredClone({...data[user],...(body?{ok:true}:{})});
  }}});
  vm.runInContext(source,context);const api=context.qqPersona;api.sync(users);
  const card=index=>{
    const card=elements.get('personaCards').children[index],[header,source,preview,editor,actions,message]=card.children,[input,editorActions]=editor.children,[save,cancel,draft]=editorActions.children,[edit,reload]=actions.children;
    return {card,header,source,preview,editor,input,save,cancel,draft,edit,reload,message};
  };
  return {api,users,calls,data,elements,card,async open(){api.setVisible(true);await turn();}};
}
const writes=b=>b.calls.filter(call=>call.body);
function draft(card,text){card.edit.onclick();card.input.value=text;card.input.oninput();}

test('persona reads lazily, displays safe Markdown, saves only its account and preserves other drafts',async()=>{
  const b=browser();assert.equal(b.calls.length,0);await b.open();const a=b.card(0),other=b.card(1);
  assert.equal(a.preview.tag,'pre');assert.equal(a.preview.textContent,b.data.A.markdown);assert.equal(a.preview.children.length,0);assert.equal(a.editor.hidden,true);assert.equal(a.save.disabled,true);
  draft(a,'# 自定义 A');draft(other,'# B 的草稿');b.api.setVisible(false);b.api.sync(b.users);b.api.setVisible(true);
  assert.equal(b.card(0).input,a.input);assert.equal(a.input.value,'# 自定义 A');assert.equal(writes(b).length,0);
  await a.save.onclick();assert.equal(writes(b).length,1);assert.equal(writes(b)[0].body.user,'A');assert.equal(b.data.A.markdown,'# 自定义 A');assert.equal(b.data.B.markdown,'# 账号 B');assert.equal(other.input.value,'# B 的草稿');assert.equal(a.editor.hidden,true);assert.match(a.message.textContent,/已保存.*下一轮/);assert.equal(a.preview.textContent,'# 自定义 A');
  draft(a,'cancel me');a.cancel.onclick();assert.equal(a.input.value,'# 自定义 A');assert.equal(writes(b).length,1);
});
test('persona reload preserves a draft while advancing the revision after a concurrent edit',async()=>{
  const b=browser();await b.open();const a=b.card(0);draft(a,'# 草稿');b.data.A={...b.data.A,markdown:'# 其他页面',revision:'changed',custom:true};
  await a.reload.onclick();assert.equal(a.input.value,'# 草稿');assert.equal(a.preview.textContent,'# 其他页面');assert.match(a.message.textContent,/草稿已保留/);assert.equal(a.save.disabled,false);
  await a.save.onclick();assert.equal(writes(b)[0].body.revision,'changed');assert.equal(b.data.A.markdown,'# 草稿');
});
test('persona failed reads recover explicitly and an uncertain applied save is never replayed',async()=>{
  let failRead=true,loseSave=true;
  const b=browser((url,body,data)=>{
    if(url.includes('user=A')&&failRead)return Promise.reject(new Error('读取失败'));
    if(body?.user==='A'&&loseSave){data.A={user:'A',markdown:body.markdown,revision:'applied',custom:true};return Promise.reject(new Error('响应丢失'));}
  });
  await b.open();const a=b.card(0);assert.match(a.message.textContent,/读取失败/);assert.equal(a.edit.disabled,true);assert.equal(a.reload.disabled,false);
  failRead=false;await a.reload.onclick();draft(a,'# 已保存但响应丢失');await a.save.onclick();assert.equal(a.save.disabled,true);assert.equal(a.input.value,'# 已保存但响应丢失');assert.match(a.message.textContent,/重新加载.*草稿已保留/);
  b.api.sync(b.users);b.api.setVisible(false);b.api.setVisible(true);await a.save.onclick();assert.equal(writes(b).length,1);
  loseSave=false;await a.reload.onclick();assert.equal(a.save.disabled,true);assert.equal(a.preview.textContent,'# 已保存但响应丢失');assert.equal(writes(b).length,1);
});
test('persona ignores removed account responses and locks duplicate submissions',async()=>{
  const gate=deferred();let slow=false;
  const b=browser((url,body)=>body&&slow?gate.promise:undefined);await b.open();const a=b.card(0);draft(a,'# 新人格');slow=true;
  const pending=a.save.onclick();assert.equal(a.input.disabled,true);assert.equal(a.reload.disabled,true);await a.save.onclick();assert.equal(writes(b).length,1);
  b.api.sync([b.users[1]]);gate.resolve({user:'A',markdown:'# 新人格',revision:'saved',custom:true,ok:true});await pending;
  assert.equal(b.elements.get('personaCards').children.length,1);assert.equal(b.card(0).header.children[0].textContent,'账号 B');
  b.api.sync([]);assert.equal(b.elements.get('personaEmpty').hidden,false);
});
test('persona save failures and mismatched responses retain drafts and require a reload',async()=>{
  for(const failure of ['conflict','wrong-account']){
    let saving=false;
    const b=browser((url,body)=>body&&saving?failure==='conflict'?Promise.reject(new Error('人格已被其他页面修改')):{ok:true,user:'B',markdown:body.markdown,revision:'invalid',custom:true}:undefined);
    await b.open();const a=b.card(0);draft(a,'# 留住我');saving=true;await a.save.onclick();
    assert.equal(a.input.value,'# 留住我');assert.equal(a.save.disabled,true);assert.equal(a.input.disabled,false);assert.match(a.message.textContent,/重新加载/);
    assert.equal(writes(b).length,1);await a.reload.onclick();assert.equal(a.input.value,'# 留住我');assert.equal(a.save.disabled,false);
  }
});
