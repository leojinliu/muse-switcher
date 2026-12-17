import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

// Exercise just the WebView's validator, without starting a session or socket.
const source=readFileSync('windows/src-tauri/src/gateway.js','utf8');
const method=runInNewContext('('+source.slice(source.indexOf('function protocolMethod('),source.indexOf('function client(channel)'))+')', {
  check: assert.ok, bytes: (s:string)=>Buffer.from(s),
});
test('catalog names and current bounded gateway parameters',()=>{
  assert.equal(method('GET','/api/session/list?limit=50'),'sessions.list');
  assert.equal(method('GET','/chat/history?session_id=a-1&limit=60'),'chat.history');
  assert.equal(method('GET','/api/email/threads/t_2'),'email.threads.get');
  assert.equal(method('POST','/fs/list',{path:'/'}),'fs.list');
  assert.equal(method('GET','/fs/raw/workspace/tasks.json'),'fs.raw');
  assert.equal(method('POST','/spaces/cvm/demo/actions','{}','demo'),'spaces.cvm.post');
  assert.equal(method('POST','/chat/subscribe',{capabilities:['chat_cancel','delta_stream']}),'chat.subscribe');
});
test('invalid gateway inputs fail before transport',()=>{
  for(const path of ['/api/session/list?limit=999','/chat/history?session_id=x&limit=60&limit=1',
      '/fs/raw/private.json','/api/email/threads/a/b','/spaces/../export.html','/unknown']) {
    assert.throws(()=>method('GET',path));
  }
  assert.throws(()=>method('POST','/fs/list',{path:'..'}));
  assert.throws(()=>method('POST','/chat/subscribe',{}));
  assert.throws(()=>method('POST','/tasks',{}));
  assert.throws(()=>method('GET','/spaces/cvm/demo/%2e%2e/file','','demo'));
  assert.throws(()=>method('PATCH','/spaces/cvm/other/actions','{}','demo'));
  assert.throws(()=>method('POST','/spaces/cvm/demo/actions','文'.repeat(90000),'demo'));
});
