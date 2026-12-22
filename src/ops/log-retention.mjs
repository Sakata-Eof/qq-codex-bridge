import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {fileURLToPath,pathToFileURL} from 'node:url';

export const LOG_RETENTION_DAY_MS=86400000;
const defaultDays=30;
const fileGroups=new Map([['service',['service.log']],['watchdog',['watchdog.log.1','watchdog.log']]]);
const timestampPattern=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3,7}Z$/;
const safeErrorCode=error=>typeof error?.code==='string'&&/^[A-Z][A-Z0-9_]{1,64}$/.test(error.code)?error.code:'UNKNOWN';

function parseTimestamp(value){
  if(typeof value!=='string'||!timestampPattern.test(value))return undefined;
  const time=Date.parse(value);
  if(Number.isFinite(time)&&new Date(time).toISOString().slice(0,19)===value.slice(0,19))return time;
}

function watchdogTimestamp(line){
  try{return parseTimestamp(JSON.parse(line).time);}catch{return undefined;}
}

function sameFile(before,after){
  return before.dev===after.dev&&before.ino===after.ino&&before.size===after.size&&before.mtimeMs===after.mtimeMs&&before.ctimeMs===after.ctimeMs;
}

function removeExpired(file,kind,cutoff,removeEmpty){
  const stat=fs.lstatSync(file,{throwIfNoEntry:false});
  if(!stat)return 0;
  if(!stat.isFile())throw Object.assign(new Error('Expected a regular log file'),{code:'ERR_LOG_NOT_REGULAR'});
  const input=fs.readFileSync(file);
  let removed=0,discard=false,copyStart=0;
  const retained=[];
  for(let start=0;start<input.length;){
    const newline=input.indexOf(0x0a,start);
    const end=newline<0?input.length:newline+1;
    const line=input.toString('utf8',start,end).replace(/^\uFEFF/,'');
    let drop;
    if(kind==='service'){
      const header=/^(\S+) /.exec(line);
      const timestamp=parseTimestamp(header?.[1]);
      if(timestamp!==undefined){
        drop=timestamp<cutoff;
        if(drop)removed++;
      }else{
        // Service messages can continue on more than one line. An invalid date-looking header starts an unknown record.
        drop=discard&&!/^\d{4}-\d{2}-\d{2}T/.test(line);
      }
    }else{
      const timestamp=watchdogTimestamp(line);
      drop=timestamp!==undefined&&timestamp<cutoff;
      if(drop)removed++;
    }
    if(drop&&!discard&&start>copyStart)retained.push(input.subarray(copyStart,start));
    if(!drop&&discard)copyStart=start;
    discard=drop;
    start=end;
  }
  if(!removed)return 0;
  if(!discard)retained.push(input.subarray(copyStart));

  // Only the owning writer runs this sweep. Publish an atomic replacement and leave the old file on a sharing error.
  const ensureUnchanged=()=>{
    if(!sameFile(stat,fs.lstatSync(file)))throw Object.assign(new Error('Log changed during cleanup'),{code:'ERR_LOG_CHANGED'});
  };
  if(removeEmpty&&!retained.length){
    ensureUnchanged();
    fs.unlinkSync(file);
    return removed;
  }
  const temporary=`${file}.${randomUUID()}.tmp`;
  let fd;
  try{
    fd=fs.openSync(temporary,'wx',stat.mode&0o777);
    try{for(const bytes of retained)fs.writeFileSync(fd,bytes);}
    finally{fs.closeSync(fd);}
    ensureUnchanged();
    fs.renameSync(temporary,file);
  }finally{
    if(fd!==undefined)fs.rmSync(temporary,{force:true});
  }
  return removed;
}

export function pruneRuntimeLogs(runtime,kind,configuredDays=defaultDays,now=Date.now()){
  const files=fileGroups.get(kind);
  if(!files)throw new RangeError('Unknown log owner');
  const days=configuredDays;
  if(!Number.isInteger(days)||days<0||days>3650){
    return {removedRecords:0,errors:[{code:'ERR_LOG_RETENTION_DAYS'}]};
  }
  const report={retentionDays:days,removedRecords:0,errors:[]};
  if(!days)return report;
  const cutoff=now-days*LOG_RETENTION_DAY_MS;
  for(const name of files){
    try{report.removedRecords+=removeExpired(path.join(runtime,name),kind,cutoff,name==='watchdog.log.1');}
    catch(error){report.errors.push({log:name,code:safeErrorCode(error)});}
  }
  return report;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href&&process.argv[2]==='--watchdog'){
  const runtime=fileURLToPath(new URL('../../runtime/',import.meta.url));
  let report;
  try{
    const config=JSON.parse(fs.readFileSync(path.join(runtime,'config.json'),'utf8').replace(/^\uFEFF/,''));
    report=pruneRuntimeLogs(runtime,'watchdog',config.logRetentionDays);
  }catch(error){
    report=error?.code==='ENOENT'?pruneRuntimeLogs(runtime,'watchdog'):
      {removedRecords:0,errors:[{code:error instanceof SyntaxError?'ERR_LOG_CONFIG_JSON':safeErrorCode(error)}]};
  }
  console.log(JSON.stringify(report));
}
