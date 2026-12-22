import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { defaultPersonaFile } from '../paths.mjs';

export const personaLimit=12000;
export function defaultPersona(){
  return fs.readFileSync(defaultPersonaFile,'utf8');
}
export function personaInstructions(markdown){return '\n当前 QQ 账号的交流风格只按下列人格配置执行，替代旧会话和技能中残留的角色、语气与篇幅偏好；用户当前的明确要求优先。人格不改变账号隔离、工具权限和事实约束。\n<qq_persona>\n'+markdown+'\n</qq_persona>\n';}
export class PersonaError extends Error{
  constructor(message,status=400){super(message);this.status=status;}
}
/** Private owner-managed Markdown, independent of generated skills and memories. */
export class Persona{
  constructor(file){this.file=file;}
  snapshot(){
    let markdown,custom=true;
    try{markdown=fs.readFileSync(this.file,'utf8');}catch(error){if(error.code!=='ENOENT')throw error;markdown=defaultPersona();custom=false;}
    return {markdown,custom,revision:crypto.createHash('sha256').update(markdown).digest('hex')};
  }
  change(input){
    if(typeof input.revision!=='string'||input.revision!==this.snapshot().revision)throw new PersonaError('人格已被其他页面修改，请重新加载后再保存。',409);
    if(typeof input.markdown!=='string'||!input.markdown.trim()||input.markdown.length>personaLimit||input.markdown.includes('\0'))throw new PersonaError(`人格 Markdown 需要 1–${personaLimit} 个字符，且不能包含空字符。`);
    fs.mkdirSync(path.dirname(this.file),{recursive:true});
    const temporary=this.file+'.'+crypto.randomBytes(8).toString('hex')+'.tmp';
    try{fs.writeFileSync(temporary,input.markdown,{flag:'wx',mode:0o600});fs.renameSync(temporary,this.file);}
    finally{if(fs.existsSync(temporary))fs.unlinkSync(temporary);}
    return this.snapshot();
  }
}
