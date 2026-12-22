import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ReactionLibrary } from './reaction-library.mjs';

const [action,...args]=process.argv.slice(2),options={};
try{
  for(let index=0;index<args.length;index++){
    const flag=args[index];if(flag==='--requested')options.requested=true;
    else if(['--mood','--query','--file'].includes(flag)&&typeof args[index+1]==='string'&&!args[index+1].startsWith('--'))options[flag.slice(2)]=args[++index];
    else throw new Error('Invalid reaction arguments');
  }
  const context=JSON.parse(fs.readFileSync(fileURLToPath(new URL('../context.json',import.meta.url)),'utf8'));
  const library=new ReactionLibrary({...context,cwd:process.cwd()});
  const result=action==='status'?library.status():action==='pick'?await library.pick(options):action==='import'?await library.importImage(options):action==='off'||action==='on'?await library.setEnabled(action==='on'):{status:'skipped',reason:'invalid_action'};
  console.log(JSON.stringify(result));
}catch{console.log(JSON.stringify({status:'skipped',reason:'unavailable'}));}
