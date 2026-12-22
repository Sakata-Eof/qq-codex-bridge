import fs from 'node:fs';
import path from 'node:path';

const DAY=86400000,HK_OFFSET=8*3600000;
const dayAt=time=>new Date(time+HK_OFFSET).toISOString().slice(0,10);
const validDay=day=>typeof day==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(day)&&Number.isFinite(Date.parse(day+'T00:00:00+08:00'))&&dayAt(Date.parse(day+'T00:00:00+08:00'))===day;
export function sleepWindow(day){
  if(!validDay(day))throw new Error('无效的睡眠整理日期');
  const start=Date.parse(day+'T00:00:00+08:00');
  return {start:new Date(start).toISOString(),end:new Date(start+DAY).toISOString(),nextDay:dayAt(start+DAY)};
}

/** Durable account-owned day/cursor ledger. Dialogue stays in the history database. */
export class MemorySleep {
  constructor({file,memory,readSources,review,isIdle=()=>true,now=Date.now,log=()=>{}}){
    Object.assign(this,{file,memory,readSources,review,isIdle,now,log});this.running=false;this.stopped=false;
    this.state={version:1,nextDay:dayAt(now()),cursor:0};
    try{
      if(fs.existsSync(file)){
        const saved=JSON.parse(fs.readFileSync(file,'utf8'));
        if(saved.version!==1||!validDay(saved.nextDay)||!Number.isSafeInteger(saved.cursor)||saved.cursor<0||saved.progress&&(!validDay(saved.progress.day)||['writes','truncated','failures','parts'].some(key=>!Number.isSafeInteger(saved.progress[key])||saved.progress[key]<0)))throw new Error('Invalid sleep ledger');
        this.state=saved;
        if(saved.lastAttempt?.status==='running'){
          const progress=saved.progress?{...saved.progress,failures:saved.progress.failures+1}:undefined;
          this.persist({...saved,...(progress?{progress}:{}),lastAttempt:{...saved.lastAttempt,status:'interrupted'}});
        }
      }else this.persist(this.state);
    }catch{this.unavailable=true;this.log('每日睡眠整理状态不可用，已暂停，未重放任何整理');}
  }
  persist(next){
    try{fs.mkdirSync(path.dirname(this.file),{recursive:true});fs.writeFileSync(this.file+'.tmp',JSON.stringify(next,null,2),{mode:0o600});fs.renameSync(this.file+'.tmp',this.file);this.state=next;}
    catch(error){this.unavailable=true;throw error;}
  }
  status(){
    return {nextDay:this.state.nextDay,busy:this.running,...(this.state.lastAttempt?{lastAttempt:{...this.state.lastAttempt}}:{}),...(this.unavailable?{unavailable:true}:{})};
  }
  async tick(){
    if(this.stopped||this.unavailable||this.running)return false;
    this.running=true;
    try{
      const settings=this.memory.snapshot(),sleep=settings.sleep;
      if(!settings.automatic.enabled||!sleep?.enabled){
        // Disabled days are not later swept as a backlog. Never rewind on a clock change.
        const today=dayAt(this.now());
        if(this.state.nextDay<today)this.persist({...this.state,nextDay:today,cursor:0,progress:undefined});
        return false;
      }
      const day=this.state.nextDay,window=sleepWindow(day),[hours,minutes]=sleep.time.split(':').map(Number);
      const due=Date.parse(window.end)+(hours*60+minutes)*60000;
      if(this.now()<due||!this.isIdle())return false;
      const page=await this.readSources({...window,after:this.state.cursor,limit:100,maxChars:48000});
      if(this.stopped)return false;
      if(!page||!Array.isArray(page.sources)||!Number.isSafeInteger(page.next)||page.next<this.state.cursor||typeof page.hasMore!=='boolean'||page.hasMore&&page.next===this.state.cursor)throw new Error('Invalid history page');
      const progress=this.state.progress?.day===day?{...this.state.progress}:{day,writes:0,truncated:0,failures:0,parts:0};
      if(!page.sources.length){
        if(page.hasMore)throw new Error('Empty history page cannot continue');
        this.persist({...this.state,nextDay:window.nextDay,cursor:0,progress,lastAttempt:{day,time:new Date(this.now()).toISOString(),status:progress.failures?'partial':progress.parts?'completed':'skipped',writes:progress.writes,truncated:progress.truncated,hasMore:false}});
        return true;
      }
      // An explicit history marker is not presented as an actual Codex turn ID.
      const sources=page.sources.map(source=>({...source,turnId:source.turnId||'history-record:'+source.cursor,validatedOutcome:false}));
      let claimed=false;
      await this.review(sources,{
        context:`这是每日睡眠整理，范围为香港时间 ${day} 00:00 至次日 00:00 的对话${page.hasMore?'中的一批':'的最后一批'}。尤其检查用户明确提供的稳定个人事实和对已有事实的纠正。只提炼有证据的长期记忆，不创建流水账或重复条目。`,
        canWrite:()=>{const current=this.memory.snapshot();return !this.stopped&&current.automatic.enabled&&current.sleep.enabled;},
        beforeStart:()=>{
          progress.parts++;progress.truncated+=sources.filter(source=>source.userTextTruncated||source.assistantTextTruncated).length;
          this.persist({...this.state,nextDay:page.hasMore?day:window.nextDay,cursor:page.hasMore?page.next:0,progress,lastAttempt:{day,time:new Date(this.now()).toISOString(),status:'running',writes:progress.writes,truncated:progress.truncated,hasMore:page.hasMore}});
          claimed=true;
        },
        onFinish:({status,writes})=>{
          if(!claimed)return;
          progress.writes+=writes;
          if(status!=='completed')progress.failures++;
          const finalStatus=progress.failures?(progress.parts>1||progress.writes?'partial':status):'completed';
          this.persist({...this.state,progress,lastAttempt:{...this.state.lastAttempt,status:finalStatus,writes:progress.writes,truncated:progress.truncated}});
        },
      });
      return claimed;
    }catch{this.log('每日睡眠整理暂未完成，将保留已消费记录，未重放写入');return false;}
    finally{this.running=false;}
  }
  stop(){this.stopped=true;}
}

/** One service timer; accounts retain separate data, models, workers and ledgers. */
export class MemorySleepScheduler {
  constructor({accounts,history,log=()=>{},now=Date.now,isAvailable=()=>true,intervalMs=60000}){
    Object.assign(this,{accounts,history,log,now,isAvailable,intervalMs});this.workers=new Map();this.stopped=true;this.running=false;
  }
  worker(user){
    let worker=this.workers.get(user.id);if(worker)return worker;
    const memory=this.accounts.memory(user);
    worker=new MemorySleep({file:path.join(path.dirname(memory.privateFile),'memory-sleep-state.json'),memory,now:this.now,log:this.log,
      readSources:options=>this.history.memorySources(user.id,options),
      isIdle:()=>!this.stopped&&this.isAvailable()&&this.accounts.idle(user),
      review:async(sources,options)=>{
        if(this.stopped||!this.isAvailable())return false;
        const instance=await this.accounts.get(user);
        if(this.stopped||!this.isAvailable())return false;
        return instance.memoryReview.reviewSources(sources,options);
      },
    });this.workers.set(user.id,worker);return worker;
  }
  status(user){return this.workers.get(user.id)?.status();}
  start(){
    if(this.timer)return;this.stopped=false;for(const worker of this.workers.values())worker.stopped=false;
    this.timer=setInterval(()=>void this.tick(),this.intervalMs);this.timer.unref?.();void this.tick();
  }
  async tick(){
    if(this.stopped||this.running||!this.isAvailable())return false;this.running=true;
    try{
      for(const user of [...this.accounts.config.users]){
        if(this.stopped||!this.isAvailable())break;
        try{await this.worker(user).tick();}catch{this.log('账号每日睡眠整理暂不可用，其他账号保持独立');}
      }
      return true;
    }finally{this.running=false;}
  }
  stop(){this.stopped=true;clearInterval(this.timer);this.timer=null;for(const worker of this.workers.values())worker.stop();}
}
