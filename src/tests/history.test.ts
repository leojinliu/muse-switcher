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
test('spaces extract immediately at load, reject external links',()=>{
  const v=view('/spaces',[element('A','/spaces/a'),{...element('X','/spaces/x'),origin:'https://example.org'}]);
  v.document.readyState='interactive';
  assert.equal(v.poll('spaces').waiting,true);
  v.document.readyState='complete';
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
  const v=view('/');
  assert.equal(v.poll('mail').ok,true);
  assert.equal(v.location.pathname,'/mail');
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
  assert.deepEqual([...debug.buttons],['Spaces','[redacted]','Spaces']);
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

test('button-only lists work without body text and do not turn actions into rows',()=>{
  for (const [action,path,title] of [['history','/','对话：设计'],['spaces','/spaces','Space: Design'],['tasks','/tasks','任务：检查']]) {
    const v=view(path);
    const button={...element(''),textContent:title};
    Object.assign(v.document,{querySelectorAll:(s:string)=>s.startsWith('button,')?[button,element('Settings'),element('新建任务')]:[]});
    for(let i=0;i<3;i++) v.poll(action);
    const rows=v.poll(action).data;
    assert.equal(rows.length,1);
    assert.equal(rows[0].title,title);
    if(action==='history') assert.equal(mergeHistory(rows,[]).entries[0].path,'');
    if(action==='spaces') assert.equal(rows[0].titleOnly,true);
  }
});

test('timed snapshot works before hydration without scanning or navigating',()=>{
  const v=view('/');
  v.document.readyState='loading';
  Object.assign(v.document,{querySelectorAll:(s:string)=>s.startsWith('button,')?[element('New chat'),element('产品设计'),element('Cookie: sid=private')]:s.startsWith('a,')?[element('项目资料'),element('API Key: private')]:[]});
  const page=runInNewContext(`(${script})({snapshotOnly:true})`,v);
  assert.equal(page.ready,'loading');
  assert.deepEqual([...page.buttons],['New chat','产品设计','[redacted]']);
  assert.deepEqual([...page.linkTexts],['项目资料','[redacted]']);
  assert.doesNotMatch(JSON.stringify(page),/private/);
});

test('avatar rejects a blank frame, retries once, and allows manual reset',()=>{
  const source=readFileSync('windows/src-tauri/src/muse_scripts.rs','utf8');
  const code=source.slice(source.indexOf('const extractLiveAvatar ='),source.indexOf('// Live Muse bot status'));
  const image={tagName:'IMG',src:'blob:avatar',naturalWidth:100,naturalHeight:100,complete:true,
    closest:()=>null,getBoundingClientRect:()=>({width:100,height:100})};
  let now=5000, draws=0;
  const pixels=new Uint8ClampedArray(72*72*4).fill(255);
  const result='data:image/webp;base64,UklGR'+'A'.repeat(180);
  const ctx={drawImage:()=>draws++,getImageData:()=>({data:pixels})};
  const window:{__museAvatarAttempt?:unknown}={};
  const document={readyState:'complete',querySelectorAll:()=>[image],createElement:()=>({getContext:()=>ctx,toDataURL:()=>result})};
  const capture=()=>runInNewContext(`(() => { ${code} return extractLiveAvatar(); })()`,{document,window,
    getComputedStyle:()=>({visibility:'visible'}),performance:{now:()=>now,getEntriesByType:()=>[{loadEventEnd:10}]}});
  for(let i=0;i<3;i++) { assert.equal(capture(),''); now+=1000; }
  assert.equal(draws,2);
  window.__museAvatarAttempt=null;
  pixels.fill(0,0,pixels.length/2);
  for(let i=3;i<pixels.length;i+=4) pixels[i]=255;
  assert.equal(capture(),result);
});

test('both boards read linked image cards with headings on the first complete probe',()=>{
  for (const action of ['spaces','tasks']) {
    const card={...element('设计\n每天','/custom/design'),querySelector:(s:string)=>s==='img'?{src:'icon'}:element('设计')};
    const rows=view('/'+action,[card]).poll(action).data;
    assert.equal(rows.length,1);
    assert.equal(rows[0].title,'设计');
    assert.equal(rows[0].icon,'icon');
    if(action==='tasks') assert.equal(rows[0].schedule,'每天');
  }
});

test('sidebar detail clicks once per row, rejects stale content and preserves failed titles',()=>{
  const v=view('/');
  let body='旧内容', clicks=0;
  const buttons=['甲','乙'].map(name=>({...element(name),closest:(s:string)=>s.startsWith('nav,')?{}:null,
    getAttribute:(k:string)=>k==='data-testid'?'chat-item':null,matches:()=>false,click:()=>clicks++}));
  Object.assign(v.document,{querySelectorAll:(s:string)=>s.startsWith('button,')?buttons:s==='[data-message-id]'?[element(body)]:[]});
  const rows=buttons.map(({innerText:title})=>({title,path:'',titleOnly:true,body:''}));
  const read=(index:number)=>v.poll('detail',{index,title:rows[index].title,route:''} as any);
  for(let i=0;i<5;i++) assert.equal(read(0).waiting,true);
  assert.equal(read(1).waiting,true);
  body='乙正文';
  for(let i=0;i<3;i++) read(1);
  rows[1].body=read(1).data;
  assert.equal(clicks,2);
  const result=mergeHistory(rows,[]);
  assert.equal(result.bodies,1);
  assert.deepEqual(result.entries.map(e=>e.text),['甲','乙\n乙正文']);
  rows[1].body='';
  assert.deepEqual(mergeHistory(rows,result.entries).entries,result.entries);
});

test('home sidebar scopes image buttons around Create a space and isolates chat names',()=>{
  for (const action of ['spaces','history']) {
    const v=view('/');
    const buttons=['Search','Feed','Ideas','Goals','Library','Design','Settings','Bridge','Create a space','Work','Settings','Main chat','Side chats','Discussion','View scheduled task'].map(name=>({
      ...element(name),parentElement:{contains:()=>true},closest:(s:string)=>s.startsWith('li,')?{}:null,
      querySelector:()=>({src:`https://muse.ai/${name}.png`})
    }));
    Object.assign(v.document,{querySelectorAll:(s:string)=>s.startsWith('button,')?buttons:[]});
    for(let i=0;i<3;i++) v.poll(action);
    const rows=v.poll(action).data;
    if(action==='spaces') {
      assert.deepEqual(Array.from(rows,(r:any)=>r.title),['Design','Bridge']);
      assert.equal(rows[1].icon,'https://muse.ai/Bridge.png');
    } else assert.deepEqual(Array.from(rows,(r:any)=>r.title),['Discussion']);
  }
});

test('View scheduled task opens once and reads task rows from a portal, not chat names',()=>{
  const v=view('/');
  let clicks=0;
  const buttons=[element('Discussion'),{...element('View scheduled task'),click:()=>clicks++}];
  const dialog={...element(''),contains:()=>false,querySelectorAll:()=>[element('Report\nDaily\nActive')]};
  Object.assign(v.document,{querySelectorAll:(s:string)=>s.startsWith('button,')?buttons:s.startsWith('[role=dialog],dialog') && clicks?[dialog]:[]});
  for(let i=0;i<4;i++) assert.equal(v.poll('tasks').waiting,true);
  const rows=v.poll('tasks').data;
  assert.equal(clicks,1);
  assert.equal(rows.length,1);
  assert.equal(rows[0].title,'Report');
  assert.equal(rows[0].schedule,'Daily');
  assert.equal(rows[0].status,'Active');
});

test('detail collects arbitrary main descendants without body text or message selectors',()=>{
  const v=view('/c/1');
  const parts=[element('question'),{...element(''),textContent:'answer'},element('answer'),{...element('sidebar'),closest:()=>({})}];
  Object.assign(v.document,{querySelector:()=>({querySelectorAll:(s:string)=>s==='*'?parts:[]})});
  for(let i=0;i<2;i++) v.poll('detail','/c/1');
  assert.equal(v.poll('detail','/c/1').data,'question\nanswer');
});

test('task buttons exclude counts but keep inline or multiline schedules without a table',()=>{
  const v=view('/');
  const buttons=['6 scheduled tasks','Backup Daily at 09:30','Daily digest\nEvery Monday 8 AM','清理 每周五 12:00','Discussion','Settings'].map(name=>element(name));
  Object.assign(v.document,{querySelectorAll:(s:string)=>s.startsWith('button,')?buttons:[]});
  for(let i=0;i<3;i++) v.poll('tasks');
  const result=v.poll('tasks');
  assert.equal(result.warning,undefined);
  assert.deepEqual(Array.from(result.data,(r:any)=>[r.title,r.schedule]),[
    ['Backup','Daily at 09:30'],['Daily digest','Every Monday 8 AM'],['清理','每周五 12:00']]);
});

test('space sequence accepts icon-only markup and skips navigation and later buttons',()=>{
  const v=view('/');
  const buttons=['Search','Roon','Library','🎵 Bridge','Create a space','Work'].map(name=>({
    ...element(name),querySelector:(s:string)=>s.startsWith('svg')?{textContent:'🎵'}:null
  }));
  Object.assign(v.document,{querySelectorAll:(s:string)=>s.startsWith('button,')?buttons:[]});
  for(let i=0;i<3;i++) v.poll('spaces');
  const rows=v.poll('spaces').data;
  assert.deepEqual(Array.from(rows,(r:any)=>[r.title,r.icon]),[['Roon','🎵'],['Bridge','🎵']]);
});

test('detail combines open shadow and readable frame text; diagnostics expose lengths only',()=>{
  const v=view('/c/x');
  const root=(text:string)=>({querySelector:()=>null,querySelectorAll:(s:string)=>s==='*'?[element(text)]:[]});
  const host={...element(''),localName:'div',getRootNode:()=>v.document};
  const nodes=[{...host,shadowRoot:root('shadow answer')},
    {...host,localName:'iframe',contentDocument:{...root('frame answer'),body:root('frame answer')}},
    {...host,localName:'iframe',get contentDocument(){throw Error('cross origin');}}];
  Object.assign(v.document,{title:'',querySelectorAll:(s:string)=>s==='*'?nodes:[]});
  Object.assign(v.document.body,{localName:'main',classList:['chat-content','private'],closest:()=>null,innerText:'main'});
  const window={};
  const read=()=>runInNewContext(`(${script})({action:'detail',path:'/c/x',debug:true})`,{...v,URL,window,performance:{getEntriesByType:()=>[]}});
  read();read();const {data,debug}=read();
  assert.equal(data,'main\nshadow answer\nframe answer');
  assert.equal(debug.shadowCount,1);
  assert.equal(debug.iframeCount,2);
  assert.equal(debug.readableFrames,1);
  assert.equal(debug.bodyInnerTextLength,4);
  assert.equal(debug.mainElements[0].class,'chat-content');
  assert.doesNotMatch(JSON.stringify(debug),/answer|private/);
});

test('task count opens once and yields a real task with a separate next run',()=>{
  const v=view('/');
  let clicks=0;
  const count={...element('1 scheduled task'),click:()=>clicks++};
  const dialog={...element(''),contains:()=>false,querySelectorAll:()=>[element('Report\nDaily\nTomorrow 09:00')]};
  Object.assign(v.document,{querySelectorAll:(s:string)=>s.startsWith('button,')?[count]:s.startsWith('[role=dialog],dialog') && clicks?[dialog]:[]});
  for(let i=0;i<4;i++) v.poll('tasks');
  const rows=v.poll('tasks').data;
  assert.equal(clicks,1);
  assert.deepEqual(Array.from(rows,(r:any)=>[r.title,r.schedule,r.nextRunAt]),[['Report','Daily','Tomorrow 09:00']]);
});

test('detail recovers a missing sidebar link only for a local conversation route',()=>{
  const v=view('/c/one');
  let target='';
  v.location.assign=(url:string)=>target=url;
  v.poll('detail',{index:'0:1',title:'other',route:'//example.org'} as any);
  assert.equal(target,'');
  v.poll('detail',{index:'1:1',title:'other',route:'/c/two'} as any);
  assert.equal(target,'/c/two');
});

test('plain side chats survive action words; recheck Call before clicking',()=>{
  const v=view('/');
  const clicks:string[]=[];
  const row=(title:string,aria='',id='')=>({...element(title),matches:()=>false,
    getAttribute:(key:string)=>key==='data-testid'?id:key==='aria-label'?aria:null,click:()=>clicks.push(title)});
  const items=[row('Side chats'),row('Call'),row('语音通话'),row('Start','Start voice call'),
    row('Talk','','chatItemCallButton'),row('Discussion'),row('Video call notes'),row('Project settings')];
  Object.assign(v.document,{querySelectorAll:(s:string)=>s.startsWith('button,')?items:[]});
  for(let i=0;i<3;i++) v.poll('history');
  const titles=Array.from(v.poll('history').data,(r:any)=>r.title);
  assert.ok(titles.includes('Discussion') && titles.includes('Video call notes') && titles.includes('Project settings'));
  items[5]=row('Discussion','Call');
  items.slice(1).forEach(({innerText:title},index)=>v.poll('detail',{title,index,route:''} as any));
  assert.deepEqual(clicks,['Video call notes','Project settings']);
});

test('late message text, not a heading or loading placeholder, advances the detail phase',()=>{
  const v=view('/');
  let message='old', clicks=0;
  const item={...element('Conversation: Project'),matches:()=>false,click:()=>clicks++};
  Object.assign(v.document,{querySelectorAll:(s:string)=>s.startsWith('button,')?[item]:s==='[data-message-id]'?[element(message)]:[],
    querySelector:()=>({querySelectorAll:()=>[element('Heading '+clicks)]})});
  const read=()=>v.poll('detail',{index:'0:0',title:item.innerText,route:''} as any);
  for(let i=0;i<30;i++) assert.equal(read().phase,'body');
  message='Loading...';
  for(let i=0;i<4;i++) assert.equal(read().phase,'body');
  message='new';
  assert.equal(read().phase,'settle');
  message='new answer';
  assert.equal(read().phase,'settle');
  assert.equal(read().phase,'settle');
  assert.equal(read().data,message);
  assert.equal(clicks,1);
});

test('detail restores an unmounted side chat and clicks the freshly resolved row',()=>{
  const v=view('/');
  let clicks=0, body='old';
  const box={scrollTop:80,isConnected:true};
  const header=element('Side chats');
  const item={...element('Earlier project'),matches:()=>false,click:()=>{ clicks++; body='new'; }};
  Object.assign(v.document,{scrollingElement:box,querySelectorAll:(s:string)=>s.startsWith('button,')?
    (box.scrollTop===80?[header,item]:[header]):s==='[data-message-id]'?[element(body)]:[]});
  v.poll('history');
  box.scrollTop=600;
  const read=()=>v.poll('detail',{index:'0:0',title:item.innerText,route:''} as any);
  assert.equal(read().waiting,true);
  assert.equal(box.scrollTop,80);
  assert.equal(clicks,0);
  assert.equal(read().phase,'body');
  box.isConnected=false;
  Object.assign(v.document,{scrollingElement:null});
  read(); read();
  assert.equal(read().data,'new');
  assert.equal(clicks,1);
});

test('five independent task probes expand partial previews including Chinese count labels',()=>{
  for(let n=1;n<=5;n++) {
    const v=view('/');
    let clicks=0;
    const count={...element(n===5?'定时任务（2）':'Scheduled tasks (2)'),click:()=>clicks++};
    const buttons=[count,element('Backup Daily 08:00')];
    const dialog={...element(''),contains:()=>false,querySelectorAll:()=>[element('Backup\nDaily 08:00'),element(`Report ${n}\nWeekly`)]};
    Object.assign(v.document,{querySelectorAll:(s:string)=>s.startsWith('button,')?buttons:s.startsWith('[role=dialog],dialog') && clicks?[dialog]:[]});
    for(let i=0;i<4;i++) v.poll('tasks');
    assert.deepEqual(Array.from(v.poll('tasks').data,(r:any)=>r.title),['Backup',`Report ${n}`]);
    assert.equal(clicks,1);
  }
});

test('title-only list rows survive document navigation and a remounted scroll box',()=>{
  const v=view('/history');
  let clicks=0;
  const item={...element('Notes\nYesterday'),matches:()=>false,click:()=>clicks++};
  Object.assign(v.document,{scrollingElement:{get scrollTop(){return 90;},set scrollTop(_v:number){}},querySelectorAll:(s:string)=>s.startsWith('button,')?[item]:[]});
  for(let i=0;i<3;i++) v.poll('history');
  const row=v.poll('history').data[0];
  const target={...row,index:'0:1',route:''};
  assert.equal(row.list,'/history');
  const fresh=view('/c/other');
  const box={scrollTop:0};
  Object.assign(fresh.document,{scrollingElement:box,querySelectorAll:(s:string)=>s.startsWith('button,')?[box.scrollTop===90?item:element('Different')]:[]});
  fresh.location.assign=(href:string)=>fresh.location.pathname=href;
  const read=()=>fresh.poll('detail',target);
  assert.equal(read().waiting,true);
  assert.equal(fresh.location.pathname,'/history');
  assert.equal(read().waiting,true);
  assert.equal(box.scrollTop,90);
  assert.equal(read().phase,'body');
  assert.equal(clicks,1);
});

test('All reminders expands in place on five profiles without a route or dialog',()=>{
  for (let n=1;n<=5;n++) {
    const v=view('/');
    let clicks=0;
    const buttons=[element('Main chat'),element('Side chats'),element('Work'),
      {...element('All reminders (3)'),click:()=>{
        clicks++;
        buttons.push(element(`Report ${n} Weekly 18:00`),element('Dentist Tomorrow 09:00'));
      }},element('Backup Daily 08:00'),element('Questions')];
    Object.assign(v.document,{querySelectorAll:(s:string)=>s.startsWith('button,')?buttons:[]});
    for(let i=0;i<4;i++) v.poll('tasks');
    const reply=v.poll('tasks');
    assert.equal(clicks,1);
    assert.equal(reply.warning,'');
    assert.deepEqual(Array.from(reply.data,(r:any)=>r.title),['Backup',`Report ${n}`,'Dentist Tomorrow 09:00']);
  }
});

test('reopen collapsed Side chats and resolve a remounted row by accessible title on the home route',()=>{
  const v=view('/');
  let expanded=false, clicks=0;
  const section={...element('Side chats'),getAttribute:(k:string)=>k==='aria-expanded'?String(expanded):null,click:()=>{expanded=true;}};
  const message=()=>({...element('same text'),getAttribute:(k:string)=>k==='data-message-id'?String(clicks):null});
  const row=()=>({...element('Work'),matches:()=>false,click:()=>{ clicks++; }});
  const buttons=[element('Main chat'),section,row(),element('All reminders'),element('Questions'),element('Other')];
  Object.assign(v.document,{querySelectorAll:(s:string)=>s.startsWith('button,')?buttons:s==='[data-message-id]'?[message()]:[]});
  for(let i=0;i<4;i++) v.poll('history');
  assert.deepEqual(Array.from(v.poll('history').data,(r:any)=>r.title),['Work']);
  assert.equal(expanded,true);
  buttons[2]={...row(),innerText:'Work · 1',getAttribute:(k:string)=>k==='aria-label'?'Work':null};
  const poll=()=>v.poll('detail',{index:'0:0',title:'Work',route:''} as any);
  assert.equal(poll().phase,'body');
  poll(); poll();
  assert.equal(poll().data,'same text');
  assert.equal(clicks,1);
});

test('task preview and non-overlapping expanded rows are both retained',()=>{
  const v=view('/');
  const buttons=[{...element('All reminders (2)'),click:()=>buttons.splice(1,1)},element('Backup Daily 08:00')];
  const dialog={...element(''),contains:()=>false,querySelectorAll:()=>[element('Report\nWeekly')]};
  Object.assign(v.document,{querySelectorAll:(s:string)=>s.startsWith('button,')?buttons:s.startsWith('[role=dialog],dialog')?[dialog]:[]});
  for(let i=0;i<4;i++) v.poll('tasks');
  assert.deepEqual(Array.from(v.poll('tasks').data,(r:any)=>r.title),['Report','Backup']);
});

test('an initially empty task route waits for late rows',()=>{
  const rows:object[]=[];
  const v=view('/tasks',[],rows);
  for(let i=0;i<6;i++) assert.equal(v.poll('tasks').waiting,true);
  rows.push(element('Report\nWeekly'));
  for(let i=0;i<3;i++) v.poll('tasks');
  assert.equal(v.poll('tasks').data[0].title,'Report');
});

test('task words in a chat title do not end Side chats; sidebar loaders do not block detail',()=>{
  const v=view('/');
  let body='before';
  const items=['Side chats','讨论定时任务','Work','All reminders'].map(title=>({...element(title),matches:()=>false,click:()=>{body='after';}}));
  const loader={...element(''),closest:()=>({})};
  Object.assign(v.document,{querySelectorAll:(s:string)=>s.startsWith('button,')?items:s==='[data-message-id]'?[element(body)]:body==='after' && s.startsWith('main [aria-busy')?[loader]:[]});
  for(let i=0;i<3;i++) v.poll('history');
  assert.deepEqual(Array.from(v.poll('history').data,(r:any)=>r.title),['讨论定时任务','Work']);
  const read=()=>v.poll('detail',{index:'0:0',title:'讨论定时任务',route:''} as any);
  read(); read(); read();
  assert.equal(read().data,'after');
});

test('a busy chat outside the reminders dialog does not block stable tasks',()=>{
  const v=view('/');
  const dialog={...element(''),contains:()=>false,querySelectorAll:()=>[element('Report\nWeekly')]};
  Object.assign(v.document,{querySelectorAll:(s:string)=>s.startsWith('main [aria-busy')?[element('Loading')]:
    s.startsWith('[role=dialog],dialog')?[dialog]:s.startsWith('button,')?[{...element('All reminders'),click(){}}]:[]});
  for(let i=0;i<4;i++) v.poll('tasks');
  assert.equal(v.poll('tasks').data?.[0].title,'Report');
});

test('in-place reminders include a one-off time-only button and structured sidebar rows',()=>{
  const v=view('/');
  const buttons=[{...element('All reminders (2)'),click(){buttons.push({...element('Dentist 09:00'),click(){}});}}];
  const row={...element('Report\nWeekly'),matches:(s:string)=>s.includes('task-item'),closest:(s:string)=>s.startsWith('nav,')?{}:null};
  Object.assign(v.document,{querySelectorAll:(s:string)=>s.startsWith('button,')?buttons:s.startsWith('[data-task-id]') && buttons.length>1?[row]:[]});
  for(let i=0;i<4;i++) v.poll('tasks');
  assert.deepEqual(Array.from(v.poll('tasks').data||[],(r:any)=>r.title).sort(),['Dentist 09:00','Report']);
});

test('detail searches neighboring virtual windows when the saved offset shifted',()=>{
  const v=view('/');
  let clicks=0;
  const box={scrollTop:500,clientHeight:200,scrollHeight:1500};
  const item={...element('Notes'),matches:()=>false,click:()=>clicks++};
  Object.assign(v.document,{scrollingElement:box,querySelectorAll:(s:string)=>s.startsWith('button,')?
    [element('Side chats'),box.scrollTop>=600 && box.scrollTop<800?item:element('Other')]:[]});
  for(let i=0;i<8 && !clicks;i++) v.poll('detail',{index:'0:1',title:'Notes',route:'',top:500} as any);
  assert.equal(clicks,1);
});

test('home sidebar task cards without a dialog retain direct reminder previews',()=>{
  const v=view('/');
  const card={...element('Report\nWeekly'),matches:(s:string)=>s.includes('task-card'),closest:(s:string)=>s.startsWith('nav,')?{}:null};
  Object.assign(v.document,{querySelectorAll:(s:string)=>s.startsWith('button,')?[element('Backup Daily 08:00')]:s.startsWith('[data-task-id]') && s.includes('task-card')?[card]:[]});
  for(let i=0;i<3;i++) v.poll('tasks');
  assert.deepEqual(Array.from(v.poll('tasks').data||[],(r:any)=>r.title).sort(),['Backup','Report']);
});

test('multiline reminder keeps its detail separate from its schedule',()=>{
  const v=view('/tasks',[],[element('Report\nInclude charts\nDaily 09:00')]);
  for(let i=0;i<4;i++) v.poll('tasks');
  const row=v.poll('tasks').data[0];
  assert.deepEqual([row.title,row.detail,row.schedule],['Report','Include charts','Daily 09:00']);
});
