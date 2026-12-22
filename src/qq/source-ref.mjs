import {createHash} from 'node:crypto';

// Use the same scope as task_sources. The shared gateway log only receives the digest.
export function qqSourceRef({user,chat,group,id}) {
  return createHash('sha256').update(JSON.stringify([user,chat,Boolean(group),id])).digest('hex').slice(0,32);
}
