import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const script=readFileSync('windows/src-tauri/src/gateway.js','utf8');
function page() {
  return {location:{href:'https://muse.ai/robots.txt'},document:{readyState:'complete'},window:{},
    URL,URLSearchParams,TextEncoder,TextDecoder,Uint8Array,crypto,setTimeout:(fn:()=>void)=>fn()};
}
function helpers() {
  return runInNewContext(script.slice(0,script.lastIndexOf('  (async()=>'))+
    'return {field,join,unpack,probe,result,client}; })()',page());
}
test('gateway only runs on the isolated exact URL and never returns credentials on socket failure',async()=>{
  const context=page();
  assert.equal(runInNewContext(script,{...context,location:{href:'https://muse.ai/'}}),null);
  let count=0;
  const env={...context,fetch:async()=>({ok:true,json:async()=>({vm_id:'machine',endpoint_url:'https://example.org',token:'SENSITIVE'})}),
    WebSocket:class {constructor(url:string){count++;throw Error(url);}}};
  const state=runInNewContext(script,env);
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(state.error,/WebSocket/);
  assert.doesNotMatch(JSON.stringify(state),/SENSITIVE/);
  runInNewContext(script,env);
  assert.equal(count,1);
});
test('gateway reassembles out-of-order chunks and rejects truncated protobuf',async()=>{
  const {client,join,field:f,unpack}=helpers();
  assert.throws(()=>unpack(Uint8Array.of(10,2,1)));
  const head=join(f(1,200),f(3,'{"ok":true}'),f(4,1));
  const response=f(1,join(f(1,1),f(3,head)));
  const chunks=[1,0].map(i=>join(f(1,42),f(2,i),f(3,2),f(4,i?response.slice(3):response.slice(0,3))));
  const get=client({send:(data:Uint8Array)=>assert.match(new TextDecoder().decode(data),/GET.*session/),read:()=>chunks.shift()});
  assert.equal((await get('/api/session/list')).ok,true);
});
test('session/history projections and manifest allowlist, no synthetic task from chat status',async()=>{
  const {probe,result}=helpers();
  await probe(async(path:string,body:any)=>{
    if(path==='/spaces/v2') return {spaces:[{slug:'bridge-x',space_id:'uuid-1',name:'Bridge'}]};
    if(path==='/tasks') return {schedules:[{id:'job1',title:'Daily',cadence:'daily 07:30',next_run_at_utc:1797399000,enabled:true}]};
    if(path.startsWith('/api/session/list')) return {result:{sessions:[{session_id:'abc',type:'chat',title:'Test',status:'running',token:'secret'}]}};
    if(path.startsWith('/chat/history')) return {result:{chat_events:[{event_name:'message.user',display_text:'hello'}]}};
    if(path==='/fs/list') return {entries:body.path==='home'?[{name:'spaces.json'},{name:'secret.json'},{name:'tasks.json'}]:[]};
    if(path==='/fs/raw/home/spaces.json') return {spaces:[{id:'one',title:'Work'}]};
    if(path==='/fs/raw/home/tasks.json') return [{id:'t',title:'Report',cron:'0 9 * * *'}];
    throw Error(path);
  });
  assert.equal(result.tasks.length,2);
  assert.equal(result.spaces[0].path,'/library/artifacts/bridge-x');
  assert.equal(result.spaces[1].title,'Work');
  assert.equal(result.history[0].body,'hello');
  assert.doesNotMatch(JSON.stringify(result),/secret/);
});
