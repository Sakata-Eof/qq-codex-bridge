import fs from 'node:fs';
import path from 'node:path';
import { ReactionLibrary } from '../../skills/qq-reactions/scripts/reaction-library.mjs';
import { defaultReactionLibraryDir,verificationDir } from '../../src/paths.mjs';

// Explicit operator import only; never search chat attachments or read QQ databases.
const source=process.argv[2];
if(!source||!path.isAbsolute(source))throw new Error('用法：node scripts/ops/import-qq-reactions.mjs <QQ personal_emoji/Ori 绝对目录>');
const root=fs.realpathSync(source);
if(path.basename(root).toLowerCase()!=='ori'||path.basename(path.dirname(root)).toLowerCase()!=='personal_emoji')throw new Error('只允许导入已明确指定的 QQ 个人表情原图目录');
const workspace=path.join(verificationDir,'reaction-import');fs.mkdirSync(workspace,{recursive:true});
const library=new ReactionLibrary({libraryRoot:defaultReactionLibraryDir,workspace,allowedRoots:[workspace],importRoots:[root]});
const result={source:'QQ personal_emoji original cache',libraryRoot:defaultReactionLibraryDir,imported:0,skipped:0};
for(const name of fs.readdirSync(root)){
  const file=path.join(root,name);if(!fs.lstatSync(file).isFile())continue;
  const outcome=await library.importImage({file,mood:null,query:'QQ 个人表情，待语义标注',approved:false});
  result[outcome.status==='imported'?'imported':'skipped']++;
}
result.uniqueImages=library.entries().length;
fs.writeFileSync(path.join(verificationDir,'qq-reaction-import-2026-11-05.json'),JSON.stringify(result,null,2));
console.log(JSON.stringify(result));
