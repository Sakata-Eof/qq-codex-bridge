import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pruneRuntimeLogs} from '../src/ops/log-retention.mjs';

const now=Date.parse('2026-11-27T02:00:00.000Z');
const expired='2026-10-28T01:59:59.999Z';
const boundary='2026-10-28T02:00:00.000Z';
const recent='2026-11-26T23:59:59.000Z';

function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'bridge-retention-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  return {
    root,
    write:(name,text)=>fs.writeFileSync(path.join(root,name),text),
    read:name=>fs.readFileSync(path.join(root,name),'utf8'),
  };
}

test('service retention removes complete old records only, including legacy continuations',t=>{
  const f=fixture(t);
  const first='unrecognized header\r\n';
  const kept=`${boundary} at cutoff 中文\r\n  another line\r\n${recent} recent\n2026-02-30T00:00:00.000Z invalid header\n`;
  f.write('service.log',first+`${expired} expired\r\n  stack text\r\n`+kept+`${expired} out of order\n`);
  f.write('history.sqlite','separate database');
  f.write('qa-old.log',`${expired} outside retention scope\n`);
  assert.deepEqual(pruneRuntimeLogs(f.root,'service',undefined,now),{retentionDays:30,removedRecords:2,errors:[]});
  assert.equal(f.read('service.log'),first+kept);
  assert.equal(f.read('history.sqlite'),'separate database');
  assert.equal(f.read('qa-old.log'),`${expired} outside retention scope\n`);
});

test('watchdog retention deletes a fully expired archive but keeps recent and unknown records',t=>{
  const f=fixture(t);
  const old=JSON.stringify({event:'old',time:expired.replace('.999Z','.9999999Z')})+'\r\n';
  const kept=JSON.stringify({time:boundary,event:'boundary'})+'\r\nunknown row\r\n';
  f.write('watchdog.log.1',old);
  f.write('watchdog.log',old+kept);
  f.write('watchdog.log.2',old);
  assert.deepEqual(pruneRuntimeLogs(f.root,'watchdog',30,now),{retentionDays:30,removedRecords:2,errors:[]});
  assert.equal(f.read('watchdog.log'),kept);
  assert(!fs.existsSync(path.join(f.root,'watchdog.log.1')));
  assert.equal(f.read('watchdog.log.2'),old);
});

test('zero disables retention and invalid settings and irregular files fail closed',t=>{
  const f=fixture(t),contents=`${expired} private log\n`;
  f.write('service.log',contents);
  assert.deepEqual(pruneRuntimeLogs(f.root,'service',0,now),{retentionDays:0,removedRecords:0,errors:[]});
  assert.deepEqual(pruneRuntimeLogs(f.root,'service','3',now),{removedRecords:0,errors:[{code:'ERR_LOG_RETENTION_DAYS'}]});
  fs.mkdirSync(path.join(f.root,'watchdog.log'));
  assert.deepEqual(pruneRuntimeLogs(f.root,'watchdog',30,now),{
    retentionDays:30,removedRecords:0,errors:[{log:'watchdog.log',code:'ERR_LOG_NOT_REGULAR'}],
  });
  assert.equal(f.read('service.log'),contents);
});

test('a failed atomic replacement leaves the original log and removes its temporary copy',t=>{
  const f=fixture(t),contents=`${expired} old\n${recent} recent\n`;
  f.write('service.log',contents);
  t.mock.method(fs,'renameSync',()=>{throw Object.assign(new Error('simulated sharing violation'),{code:'EPERM'});});
  assert.deepEqual(pruneRuntimeLogs(f.root,'service',30,now),{
    retentionDays:30,removedRecords:0,errors:[{log:'service.log',code:'EPERM'}],
  });
  assert.equal(f.read('service.log'),contents);
  assert.deepEqual(fs.readdirSync(f.root),['service.log']);
});
