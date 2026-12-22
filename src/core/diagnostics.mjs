import {qqSourceRef} from '../qq/source-ref.mjs';

const safeCode=code=>typeof code==='string'&&/^(?:E[A-Z0-9]{2,24}|(?:ERR|UND_ERR|SQLITE)_[A-Z0-9_]{1,48}|TimeoutError|AbortError)$/.test(code)?code:undefined;
const httpStatus=status=>Number.isInteger(status)&&status>=100&&status<=599?status:undefined;

export function errorFields(error){
  return {
    errorCode:safeCode(error?.cause?.code)||safeCode(error?.code)||safeCode(error?.name),
    httpStatus:httpStatus(error?.status),
    qqCode:httpStatus(error?.status)&&Number.isSafeInteger(error?.code)?error.code:undefined,
    subprocessExitCode:!httpStatus(error?.status)&&Number.isSafeInteger(error?.code)?error.code:undefined,
    rpcCode:Number.isSafeInteger(error?.rpcCode)?error.rpcCode:undefined,
    rpcMethod:typeof error?.rpcMethod==='string'&&/^[a-z][a-zA-Z0-9/]{0,79}$/.test(error.rpcMethod)?error.rpcMethod:undefined,
    rpcFailure:['timeout','rejected','write_failed'].includes(error?.rpcFailure)?error.rpcFailure:undefined,
  };
}

export function taskFields(event){
  return {
    sourceRef:event?.id?qqSourceRef(event):undefined,
    task:typeof event?.taskId==='string'&&/^[0-9a-f-]{8,36}$/i.test(event.taskId)?event.taskId.slice(0,8):undefined,
  };
}

const modelErrorKinds=new Set([
  'contextWindowExceeded','usageLimitExceeded','serverOverloaded','httpConnectionFailed','responseStreamConnectionFailed',
  'internalServerError','unauthorized','badRequest','threadRollbackFailed','sandboxError','responseStreamDisconnected',
  'responseTooManyFailedAttempts','activeTurnNotSteerable',
]);
export function modelErrorFields(error){
  const info=error?.codexErrorInfo;
  const key=typeof info==='string'?info:info&&typeof info==='object'?Object.keys(info)[0]:undefined;
  if(modelErrorKinds.has(key))return {modelErrorKind:key,httpStatus:httpStatus(info?.[key]?.httpStatusCode)};
  // Recognize a known failure without copying model messages or additional details.
  if(typeof error?.message==='string'&&/workspace routing discovery failed/i.test(error.message)){
    return {modelErrorKind:'workspace_routing_discovery_failed'};
  }
  return {};
}

export function logDiagnostic(log,label,fields,error){
  try{log(`${label} ${JSON.stringify({...errorFields(error),...fields})}`);}
  catch{console.error('Bridge diagnostics log could not be written.');}
}
