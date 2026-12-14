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

function view(pathname:string, links:any[]=[], rows:any[]=[]) {
  const window={};
  const location={protocol:'https:',hostname:'muse.ai',origin:'https://muse.ai',pathname,assign:(href:string)=>location.pathname=new URL(href).pathname};
  const root={contains:()=>true,querySelectorAll:(s:string)=>s==='button'?[]:rows};
  const document={readyState:'complete',links,body:root,querySelector:()=>root,querySelectorAll:(s:string)=>s==='[data-message-id]'?rows:[]};
  const poll=(action:string,path='')=>runInNewContext(`(${script})({action,path})`,{window,document,location,action,path});
  return {document,location,poll};
}
function element(innerText:string,pathname='') {
  return {innerText,pathname,origin:'https://muse.ai',href:'https://muse.ai'+pathname,getAttribute:()=>null,
    getClientRects:()=>[{}],querySelector:()=>null,closest:()=>null};
}
test('spaces wait for load and stable DOM, reject external links',()=>{
  const v=view('/spaces',[element('A','/spaces/a'),{...element('X','/spaces/x'),origin:'https://example.org'}]);
  v.document.readyState='interactive';
  assert.equal(v.poll('spaces').waiting,true);
  v.document.readyState='complete';
  for(let i=0;i<3;i++) assert.equal(v.poll('spaces').waiting,true);
  const rows=v.poll('spaces').data;
  assert.equal(rows.length,1);
  assert.equal(rows[0].title,'A');
});
test('tasks navigate before reading the table',()=>{
  const v=view('/',[element('Scheduled Tasks','/scheduled-tasks')],[element('test\nDaily\nActive')]);
  assert.equal(v.poll('tasks').waiting,true);
  assert.equal(v.location.pathname,'/scheduled-tasks');
  for(let i=0;i<3;i++) v.poll('tasks');
  assert.equal(v.poll('tasks').data[0].schedule,'Daily');
});
test('history lists links and waits for the matching conversation body',()=>{
  const v=view('/chats',[element('test','/c/one')]);
  for(let i=0;i<3;i++) v.poll('history');
  const path=v.poll('history').data[0].path;
  assert.equal(v.poll('detail',path).waiting,true);
  const detail=view(path,[],[element('body')]);
  for(let i=0;i<3;i++) detail.poll('detail',path);
  assert.equal(detail.poll('detail',path).data,'body');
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

test('scan diagnostics retain only UI labels, route templates and network status',()=>{
  const href='https://muse.ai/spaces/privateId?token=privateToken#privateFragment';
  const v=view('/spaces',[element('privateName','/spaces/privateId')]);
  Object.assign(v.location,{href});
  Object.assign(v.document,{title:'privateTitle'});
  Object.assign(v.document.body,{innerText:'Spaces\nprivateBody\nkey=privateKey'});
  const performance={getEntriesByType:()=>[{name:href,responseStatus:403}]};
  const {debug}=runInNewContext(`(${script})({action:'spaces',debug:true})`,{...v,URL,window:{},performance});
  assert.equal(debug.network[0].status,403);
  assert.equal(debug.hrefs[0],'https://muse.ai/spaces/:id');
  assert.equal(debug.counts['a[href]'],0);
  assert.match(debug.body500,/Spaces/);
  assert.doesNotMatch(JSON.stringify(debug),/private|token=|key=/);
});

test('structure snapshot preserves only known tags, attribute presence and safe button labels',()=>{
  const v=view('/spaces');
  const button={...element('Spaces'),localName:'button',hasAttribute:(name:string)=>name==='id'};
  const custom={localName:'private-token',hasAttribute:()=>false};
  const root={localName:'div',hasAttribute:(name:string)=>name==='class',firstElementChild:button,parentElement:v.document.body};
  Object.assign(button,{parentElement:root,nextElementSibling:custom});
  Object.assign(custom,{parentElement:root});
  Object.assign(v.document.body,{firstElementChild:root,innerHTML:'<div class="private">secret</div>'});
  Object.assign(v.document,{title:'',querySelectorAll:(s:string)=>s==='*'?[root,button,custom]:s.startsWith('button,')?
    [button,element('token=private'),{...button,closest:()=>root}]:[]});
  const sample=()=>runInNewContext(`(${script})({action:'spaces',debug:true})`,{...v,URL,window:{},performance:{getEntriesByType:()=>[]}}).debug;
  const debug=sample();
  assert.equal(debug.tagCounts.button,1);
  assert.deepEqual([...debug.buttons],['Spaces','[redacted]','[omitted]']);
  assert.equal(debug.bodyHtml2000,'<div class><button id></button><other></other></div>');
  assert.doesNotMatch(JSON.stringify(debug),/private|secret/);
  let tail=custom;
  for(let i=0;i<200;i++) {
    const next={...custom};
    Object.assign(tail,{nextElementSibling:next});
    tail=next;
  }
  assert.equal(sample().bodyHtml2000.length,2000);
});
