import { test } from 'node:test';
import assert from 'node:assert/strict';
import { syncHistory } from '../shared/history';

const noop = () => {};
test('paginate conversations and messages; only read changed bodies; remove deleted rows', async () => {
  const base = '/api/conversations';
  const fixtures:Record<string,any> = {
    [base]:{conversations:[{id:'a',updated_at:1,path:'/c/a'}], next_cursor:'b&2'},
    [base+'?cursor=b%262']:{items:[{id:'b',updated_at:2}]},
    [base+'/a/messages']:{messages:[{content:[{text:'first'}]}],next_cursor:'2'},
    [base+'/a/messages?cursor=2']:{messages:[{content:'last'}]},
    [base+'/b/messages']:[{text:'old'}]
  };
  const get = async (p:string) => fixtures[p];
  const all = await syncHistory(get,[],noop);
  assert.equal(all[0].text,'first\nlast');
  assert.equal(all[0].path,'/c/a');
  delete fixtures[base+'/a/messages'];
  fixtures[base+'?cursor=b%262'].items[0].updated_at = 3;
  fixtures[base+'/b/messages'] = [{text:'new'}];
  const delta = await syncHistory(get,all,noop);
  assert.equal(delta[1].text,'new');
  fixtures[base].next_cursor = null;
  assert.deepEqual(await syncHistory(get,delta,noop),[all[0]]);
});
test('incompatible API, cursor loop and cross-origin permalink fail closed', async () => {
  for (const body of [{error:'expired'}, {items:[{id:1}],has_more:true},
    {items:[{id:1}],next_cursor:'same'}, {items:[{id:1,url:'https://example.org/c/1'}]}]) {
    await assert.rejects(syncHistory(async p => p.endsWith('/messages') ? [] : body, [], noop));
  }
});

test('timeline-only Muse profiles page messages without replacing a directory',async()=>{
  const get=async (path:string)=>{
    if(path==='/api/messages') return {messages:[{body:'one'}],hasMore:true,nextCursor:'n'};
    if(path==='/api/messages?cursor=n') return {messages:[{parts:[{text:'two'}]}]};
    throw Object.assign(new Error('HTTP 404'),{status:404});
  };
  const entries=await syncHistory(get,[],noop);
  assert.equal(entries[0].text,'one\ntwo');
  await assert.rejects(syncHistory(get,[{...entries[0],path:'/c/foo'}],noop));
});

test('auth failure stops fallback and identifies the endpoint',async()=>{
  let calls=0;
  await assert.rejects(syncHistory(async()=>{
    calls++;
    throw Object.assign(new Error('HTTP 401'),{status:401});
  },[],noop),/conversations.*401/);
  assert.equal(calls,1);
});
