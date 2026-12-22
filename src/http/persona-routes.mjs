import { PersonaError,personaLimit } from '../core/persona.mjs';

/** Mounted after Host, Origin and administrator authentication checks. */
export function createPersonaRoutes({config,accounts,base,respond,body}){
  return async(req,res)=>{
    const url=new URL(req.url,base);
    if(url.pathname!=='/api/persona')return false;
    if(!['GET','POST'].includes(req.method)){respond(res,405,{error:'不支持的请求方法'});return true;}
    let input,user;
    if(req.method==='POST'){
      try{input=await body(req,131072);}catch{respond(res,400,{error:'无效的人格请求'});return true;}
      if(!input||typeof input!=='object'||Array.isArray(input)){respond(res,400,{error:'无效的人格请求'});return true;}
      user=typeof input.user==='string'?config.users.find(user=>user.id===input.user):null;
    }else{
      const ids=url.searchParams.getAll('user');
      user=ids.length===1?config.users.find(user=>user.id===ids[0]):null;
    }
    if(!user){respond(res,400,{error:'需要指定已绑定账号'});return true;}
    try{
      const persona=accounts.persona(user),snapshot=req.method==='GET'?persona.snapshot():persona.change(input);
      respond(res,200,{user:user.id,...snapshot,limit:personaLimit,...(req.method==='POST'?{ok:true}:{})});
    }catch(error){respond(res,error instanceof PersonaError?error.status:503,{error:error instanceof PersonaError?error.message:'账号人格暂时不可用，请稍后重新加载'});}
    return true;
  };
}
