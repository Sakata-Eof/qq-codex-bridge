import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { EventEmitter } from 'node:events';
import { resolveCodexBinary } from './codex-binary.mjs';
import { buildRuntimeEnvironment } from './runtime-environment.mjs';
import {logDiagnostic} from './diagnostics.mjs';

export class CodexRPC extends EventEmitter {
  constructor(binary = 'codex', extraEnv = {}, {log=()=>{},scope='local'}={}) { super(); this.binary = binary; this.extraEnv=extraEnv; this.log=log; this.scope=scope; this.pending = new Map(); this.nextId = 1; }
  async start() {
    this.binary = resolveCodexBinary(this.binary);
    this.environment=buildRuntimeEnvironment({overrides:this.extraEnv});
    this.child = spawn(this.binary, ['app-server', '--stdio'], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env:this.environment });
    const child=this.child;
    let invalidLines=0;
    const diagnostic=(event,fields,error)=>logDiagnostic(this.log,'Codex 进程诊断',{event,scope:this.scope,workerPid:child.pid,...fields},error);
    child.on('error',e=>{
      diagnostic('child_error',{pendingCalls:this.pending.size},e);
      this.fail(e);
    });
    child.on('exit',(code,signal)=>{
      if(this.stoppingChild!==child)diagnostic('unexpected_exit',{exitCode:code,signal,pendingCalls:this.pending.size,invalidLines});
      this.fail(new Error(`Codex 已退出 (${code})`));
    });
    this.child.stderr.on('data', () => {}); // Do not forward raw diagnostics or credentials to QQ.
    createInterface({ input: this.child.stdout }).on('line', line => {
      let msg;
      try{msg=JSON.parse(line);}
      catch{if(++invalidLines===1)diagnostic('invalid_rpc_json',{});return;}
      if (msg.method) this.emit(msg.id !== undefined ? 'request' : 'notification', msg);
      else if (this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id); this.pending.delete(msg.id); clearTimeout(p.timer);
        if(msg.error){
          const e=new Error(msg.error.message);
          Object.assign(e,{definite:true,rpcFailure:'rejected',rpcMethod:p.method,rpcCode:msg.error.code});
          p.reject(e);
        }else p.resolve(msg.result);
      }
    });
    await this.call('initialize', { clientInfo: { name: 'qq_codex_local_bridge', version: '1.0.0' }, capabilities: { experimentalApi: true } });
    this.write({ method: 'initialized', params: {} });
    return this;
  }
  write(msg) {
    if (!this.child || this.child.exitCode !== null || this.child.killed) throw new Error('Codex 进程未运行');
    this.child.stdin.write(JSON.stringify(msg) + '\n');
  }
  call(method, params = {}, timeout = 60000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        const error=Object.assign(new Error(`Codex ${method} 请求超时；请查看状态，勿重复提交任务`),{rpcFailure:'timeout',rpcMethod:method});
        logDiagnostic(this.log,'Codex 进程诊断',{event:'rpc_timeout',scope:this.scope,workerPid:this.child?.pid,timeoutMs:timeout},error);
        reject(error);
      }, timeout);
      this.pending.set(id, { resolve, reject, timer, method });
      try { this.write({ id, method, params }); } catch(e) { clearTimeout(timer); this.pending.delete(id); reject(Object.assign(e,{rpcFailure:'write_failed',rpcMethod:method})); }
    });
  }
  reply(id, result) { this.write({ id, result }); }
  fail(e) {
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(e); }
    this.pending.clear(); this.emit('offline', e);
  }
  stop() { if(this.child){this.stoppingChild=this.child;this.child.kill();} }
}
