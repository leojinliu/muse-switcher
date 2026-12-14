import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { mergeHistory } from '../shared/history';

const script = readFileSync('windows/src-tauri/src/history.js','utf8');
function scan(action:string, window={},links:object[]=[],querySelectorAll=(_s:string):object[]=>[]) {
  const location = {protocol:'https:',hostname:'muse.ai',origin:'https://muse.ai',pathname:'/'};
  return runInNewContext(`(${script})({action})`,{URL,action,window,location,document:{links,querySelectorAll}});
}

function fixture(names:string[],callServer:Function) {
  const window:any = {__museTp:{c:new Map([[0,{exports:{callServer}}]])}};
  const src=names.map((name,i)=>`(0,e.createServerReference)("${String(i+1).repeat(42)}",a,b,c,"${name}")`).join(';');
  const hooks=readFileSync('windows/src-tauri/src/muse_scripts.rs','utf8');
  runInNewContext(hooks.slice(hooks.indexOf('const readRef ='),hooks.indexOf('};',hooks.indexOf('const readRef ='))),{window,src});
  return window;
}
async function read(action:string,window:object) {
  assert.equal(scan(action,window).waiting,true);
  await new Promise(resolve=>setImmediate(resolve));
  return scan(action,window);
}
test('bundle references only, no DOM or embedded state fallback',async()=>{
  const w=fixture(['deleteSpaceAction','fetchSpacesAction','listScheduledTasksAction'],(id:string)=>
    id.startsWith('2')?{data:{spaces:[{name:'A'}]}}:{scheduledTasks:[{title:'run',cron:'0 8 * * *'}]});
  assert.equal((await read('spaces',w)).data[0].name,'A');
  assert.equal((await read('tasks',w)).data[0].title,'run');
  assert.match(scan('history',w).error,/未发现/);
  assert.equal(w.__museReadRefs.size,2);
});

test('paginated list and detail through callServer, with no duplicate requests',async()=>{
  let n=0;
  const w=fixture(['listConversationsAction','getConversationMessagesAction'],(id:string,[arg]:any[])=>{
    n++;
    if (id.startsWith('2')) return {messages:[{parts:[{text:arg.conversationId}]}]};
    return {conversations:[{id:arg.cursor||'one'}],nextCursor:arg.cursor?null:'two'};
  });
  const reply=await read('history',w);
  assert.equal(reply.data[1].body,'two');
  assert.equal(n,4);
});

test('refuse repeated cursors and unknown replies',async()=>{
  const w=fixture(['getChatsAction','getSpacesAction'],(id:string)=>id.startsWith('1')?{chats:[],nextCursor:'x'}:'<html>');
  assert.match((await read('history',w)).error,/游标/);
  assert.match((await read('spaces',w)).error,/getSpacesAction.*结构/);
});

test('partial snapshots retain cached bodies and unseen conversations, reject external paths',()=>{
  const rows = [{path:'/c/a',title:'a',body:'old'},{path:'/c/b',title:'b',body:'two'}];
  const initial=mergeHistory(rows,[]).entries;
  assert.deepEqual(mergeHistory([{...rows[0],body:''}],initial).entries,initial);
  assert.throws(()=>mergeHistory([{...rows[0],path:'https://example.org/c/a'}],initial));
});

test('mail only clicks a matching navigation control',()=>{
  let count=0;
  const result=scan('mail',{},[],()=>[{innerText:'收件箱',getAttribute:()=>'',click:()=>count++}]);
  assert.equal(result.ok,true);
  assert.equal(count,1);
  assert.match(scan('mail').error,/邮箱/);
});
