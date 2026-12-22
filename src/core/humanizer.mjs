import fs from 'node:fs';
import path from 'node:path';
import { humanizerSkillDirectory } from '../paths.mjs';

export const humanizerInstructions='当前 QQ 对话默认启用 humanizer-zh，仅检查最终回复中的空话、重复和模板化措辞，保留事实、确定程度、代码、命令、路径和用户要求的格式。保留当前账号人格的语域、幽默、正式程度及篇幅偏好，不擅自增添角色设定或改变回复长短。继续完成用户当前任务，不把普通聊天或任务要求误当成待润色文章，不额外输出编辑流程、评分或修改说明。';

export function installHumanizerSkill(home){
  if(!path.isAbsolute(home))throw new Error('QQ 中文表达技能需要独立 Codex 主目录的绝对路径');
  const target=path.join(home,'skills','humanizer-zh');
  fs.mkdirSync(target,{recursive:true});
  for(const file of ['SKILL.md','LICENSE','UPSTREAM.md'])fs.copyFileSync(path.join(humanizerSkillDirectory,file),path.join(target,file));
  return path.join(target,'SKILL.md');
}
