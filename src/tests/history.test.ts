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

test('nested state, split Flight records and schedule filtering without network',()=>{
  const window = {__NEXT_DATA__:{props:{spaces:[{id:'alpha',name:'A'}],tasks:[{title:'not scheduled'},{title:'run',cron:'0 8 * * *'}]}},
    __next_f:[[1,'1:{"chats":[{"path":"/c/a","mess'],[1,'ages":[{"parts":[{"text":"hello"}]}]}]}\n']]};
  assert.equal(scan('spaces',window).data[0].path,'/spaces/alpha');
  assert.equal(scan('tasks',window).data.length,1);
  assert.equal(scan('history',window).data[0].body,'hello');
});

test('DOM fallback, no foreign links or silent empty results',()=>{
  const link = {origin:'https://muse.ai',pathname:'/c/abc',innerText:'chat',querySelector:()=>null};
  assert.equal(scan('history',{},[link]).data[0].title,'chat');
  assert.match(scan('history',{},[{...link,origin:'https://example.org'}]).error,/无可识别/);
  assert.equal(scan('tasks',{},[],s=>s.includes('cron')?[{dataset:{},innerText:'Daily report\n每天 10:00'}]:[]).data[0].schedule,'每天 10:00');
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
