import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const script=readFileSync('windows/src-tauri/src/space-view.js','utf8');
for (const href of ['about:srcdoc','https://muse.ai/spaces/cvm/board/']) {
  test(`Space links and tabs: ${href}`,()=>{
    const urls:string[]=[];
    const top={postMessage:(msg:{url:string})=>urls.push(msg.url)};
    const location={href,hostname:new URL(href).hostname,hash:''};
    const listeners:Record<string,Function>={};
    const window={open:()=>{},addEventListener:(name:string,fn:Function,capture:boolean)=>{
      assert.equal(capture,true); listeners[name]=fn;
    }};
    runInNewContext(script,{location,document:{baseURI:'https://muse.ai/spaces/cvm/board/'},top,parent:top,window,URL,setTimeout});
    const click=(url:string,tab=false)=>{
      const anchor={matches:(s:string)=>s.includes('a[href]') || tab,getAttribute:()=>url};
      let canceled=false;
      listeners.click({type:'click',composedPath:()=>[{},anchor],preventDefault:()=>{canceled=true;}});
      return canceled;
    };
    assert.equal(click('https://x.com/example/status/123'),true);
    click('#x',true);
    if (href==='about:srcdoc') assert.equal(location.hash,'#x');
    click('https://example.com/not-an-external-link',true);
    click('javascript:alert(1)');
    assert.deepEqual(urls,['https://x.com/example/status/123']);
  });
}
