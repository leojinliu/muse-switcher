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
    const captureListeners:Record<string,Function>={};
    const bubbleListeners:Record<string,Function>={};
    const window={open:()=>{},addEventListener:(name:string,fn:Function,capture:boolean)=>{
      if (capture) captureListeners[name]=fn;
      else bubbleListeners[name]=fn;
    }};
    runInNewContext(script,{location,document:{baseURI:'https://muse.ai/spaces/cvm/board/'},top,parent:top,window,URL,setTimeout});
    const dispatch=(url:string,opts:{tab?:boolean;panelDataTab?:boolean;dataset?:Record<string,string>;reactHandles?:boolean}={})=>{
      const anchor={
        matches:(s:string)=>s.includes('a[href]') || (!!opts.tab && (s.includes('[role="tab"]') || s.includes('[data-tab]'))),
        getAttribute:()=>url,
        dataset:opts.dataset||{},
      };
      const panel={matches:(s:string)=>!!opts.panelDataTab && s.includes('[data-tab]')};
      let canceled=false;
      const ev={
        type:'click',
        isTrusted:true,
        get defaultPrevented(){return canceled;},
        composedPath:()=>[{},anchor,panel],
        preventDefault:()=>{canceled=true;},
      };
      captureListeners.click(ev);
      const captureCanceled=canceled;
      if (opts.reactHandles && !canceled) canceled=true;
      bubbleListeners.click?.(ev);
      return {captureCanceled,canceled};
    };
    // External links open in capture phase.
    assert.equal(dispatch('https://x.com/example/status/123').captureCanceled,true);
    // External links inside a [data-tab] tabpanel must still open externally.
    assert.equal(dispatch('https://x.com/example/status/456',{panelDataTab:true}).captureCanceled,true);
    // Links using href="#" with data-url still open externally.
    assert.equal(dispatch('#',{dataset:{url:'https://x.com/example/status/789'}}).captureCanceled,true);
    // Tabs must NOT be preventDefault'd in capture phase so React handlers run normally.
    const hashTab=dispatch('#x',{tab:true});
    assert.equal(hashTab.captureCanceled,false);
    if (href==='about:srcdoc') {
      assert.equal(hashTab.canceled,true);
      assert.equal(location.hash,'#x');
    }
    // If React already handles a hash tab, bubble phase must not clobber location.hash.
    location.hash='';
    const reactTab=dispatch('#reddit',{tab:true,reactHandles:true});
    assert.equal(reactTab.captureCanceled,false);
    assert.equal(location.hash,'');
    // Tab with href never opens as external URL and is not preventDefault'd in capture phase.
    const tabLink=dispatch('https://example.com/not-an-external-link',{tab:true});
    assert.equal(tabLink.captureCanceled,false);
    dispatch('javascript:alert(1)');
    assert.deepEqual(urls,[
      'https://x.com/example/status/123',
      'https://x.com/example/status/456',
      'https://x.com/example/status/789',
    ]);
  });
}

test('Shell CSS guards sidebar containers, skips hidden iframes, and never hides siblings',()=>{
  const styles:Array<{textContent:string;isConnected:boolean}>=[];
  const makeFrame=(opts:{src:string;w:number;h:number;display?:string;preferred?:boolean})=>{
    const attrs=new Set<string>();
    return {
      src:opts.src,
      isConnected:true,
      clientWidth:opts.w,
      clientHeight:opts.h,
      loading:'lazy',
      contentWindow:{},
      _display:opts.display||'block',
      matches:(s:string)=>s==='iframe' || (!!opts.preferred && s.includes('/spaces/cvm/')),
      hasAttribute:(k:string)=>attrs.has(k),
      setAttribute:(k:string)=>{attrs.add(k);},
      removeAttribute:(k:string)=>{attrs.delete(k);},
      getAttribute:(k:string)=>k==='loading'?'lazy':null,
      getBoundingClientRect:()=>({width:opts.w,height:opts.h}),
    };
  };
  const hiddenPreferred=makeFrame({src:'https://muse.ai/spaces/cvm/roon/',w:0,h:0,display:'none',preferred:true});
  const visibleSpace=makeFrame({src:'https://muse.ai/spaces/cvm/roon/',w:960,h:700,preferred:true});
  const frames=[hiddenPreferred,visibleSpace];
  const document={
    baseURI:'https://muse.ai/library/artifacts/roon-zheng-zai-bo',
    documentElement:{append:(el:{textContent:string;isConnected:boolean})=>{el.isConnected=true;styles.push(el);}},
    createElement:()=>({textContent:'',isConnected:false}),
    querySelector:(s:string)=>s==='iframe[data-space-content]' ? frames.find(f=>f.hasAttribute('data-space-content'))||null : null,
    querySelectorAll:()=>frames,
  };
  const opened:string[]=[];
  let onMessage:Function|undefined;
  const window:Record<string,unknown>={
    open:(u:string)=>opened.push(u),
    addEventListener:(name:string,fn:Function)=>{if (name==='message') onMessage=fn;},
  };
  const location={href:'https://muse.ai/library/artifacts/roon-zheng-zai-bo',hostname:'muse.ai',pathname:'/library/artifacts/roon-zheng-zai-bo'};
  class FakeObserver { observe(){} }
  runInNewContext(script,{
    location,document,top:window,parent:window,window,URL,setTimeout,
    MutationObserver:FakeObserver,
    getComputedStyle:(f:{_display:string})=>({display:f._display,visibility:'visible',opacity:'1'}),
  });
  assert.equal(styles.length,1);
  assert.doesNotMatch(styles[0].textContent,/data-testid\*="sidebar"/i);
  assert.doesNotMatch(styles[0].textContent,/>\s*:not\([^)]*data-space-content[^)]*\)\s*\{\s*display\s*:\s*none/i);
  assert.equal(hiddenPreferred.hasAttribute('data-space-content'),false);
  assert.equal(visibleSpace.hasAttribute('data-space-content'),true);
  // Shell relays external links from child iframe without requiring parent userActivation.
  onMessage?.({data:{__spaceOpenLink:true,url:'https://x.com/test/1'},source:visibleSpace.contentWindow});
  assert.deepEqual(opened,['https://x.com/test/1']);
});

test('Tauri CSP permits inline/data scripts inside sandboxed srcdoc Spaces without hash override',()=>{
  const cfg=JSON.parse(readFileSync('windows/src-tauri/tauri.conf.json','utf8'));
  const csp=String(cfg.app?.security?.csp||'');
  const scriptSrc=csp.split(';').map(s=>s.trim()).find(s=>s.startsWith('script-src '))||'';
  assert.match(scriptSrc,/'unsafe-inline'/);
  assert.match(scriptSrc,/\bdata:/);
  assert.doesNotMatch(scriptSrc,/\bhttps?:/);
  const disabled=cfg.app?.security?.dangerousDisableAssetCspModification;
  assert.ok(disabled===true || (Array.isArray(disabled) && disabled.includes('script-src')));
});

test('spaceShim filters noise/unknown errors, keeps critical script & blank-render diagnostics, and dismisses banner',()=>{
  const mainTs=readFileSync('src/renderer/main.ts','utf8');
  const m=mainTs.match(/function spaceShim\(slug:string\) \{[\s\S]*?^\}/m);
  assert.ok(m,'spaceShim found');
  const buildShim=new Function('spaceViewScript',m[0].replace('function spaceShim(slug:string)','function spaceShim(slug)')+'; return spaceShim("re-tie-kan-ban");');
  const html=buildShim(script) as string;
  const js=html.replace(/^<script>/,'').replace(/<\/script>$/,'');

  const elements=new Map<string,any>();
  const makeEl=(tag:string)=>{
    const el:any={
      tagName:tag.toUpperCase(), _id:'', textContent:'', style:{cssText:''}, children:[] as any[],
      set id(v:string){ this._id=v; elements.set(v,this); },
      get id(){ return this._id; },
      setAttribute(){},
      appendChild(c:any){ this.children.push(c); return c; },
      remove(){ elements.delete(this._id); for (const c of this.children) elements.delete(c._id); },
    };
    return el;
  };
  const listeners:Record<string,Function>={};
  const timers:Array<{id:number;fn:Function;ms:number;cleared:boolean}>=[];
  const fakeBody={
    appendChild:(c:any)=>c,
    cloneNode:()=>({querySelectorAll:()=>[],textContent:''}),
  };
  const ctx:any={
    URL, Headers:globalThis.Headers, Response:globalThis.Response, Event:globalThis.Event, CustomEvent:globalThis.CustomEvent,
    setTimeout:(fn:Function,ms:number)=>{ const t={id:timers.length+1,fn,ms,cleared:false}; timers.push(t); return t.id; },
    clearTimeout:(id:number)=>{ const t=timers.find(x=>x.id===id); if (t) t.cleared=true; },
    fetch:()=>Promise.resolve(),
    XMLHttpRequest:function(){},
    location:{href:'about:srcdoc',hostname:'',pathname:'srcdoc',hash:''},
    document:{
      baseURI:'https://muse.ai/spaces/cvm/re-tie-kan-ban/', title:'热帖看板', body:fakeBody,
      createElement:(tag:string)=>makeEl(tag),
      getElementById:(id:string)=>elements.get(id)||null,
      querySelector:(sel:string)=>sel==='[data-generated-space-root]'?{childNodes:[]}:null,
    },
    addEventListener:(name:string,fn:Function)=>{ listeners[name]=fn; },
    dispatchEvent:()=>{},
    open:()=>null,
    parent:{postMessage:()=>{}},
  };
  ctx.window=ctx; ctx.globalThis=ctx; ctx.top=ctx.parent;
  const vmWin=runInNewContext(js+';window;',ctx);

  // Noise errors must not create the banner.
  listeners.error({target:{tagName:'LINK',href:'https://x.com/favicon.ico'}});
  listeners.error({target:{tagName:'IMG',src:'https://x.com/broken.png'}});
  listeners.error({target:vmWin,message:'Script error.',error:null});
  listeners.error({target:vmWin,message:'',error:null});
  listeners.unhandledrejection({reason:undefined});
  listeners.unhandledrejection({reason:{}});
  assert.equal(elements.has('__space_err'),false);

  // Critical script load failure shows banner, closes on button click, and schedules auto-dismiss.
  listeners.error({target:{tagName:'SCRIPT',src:'https://muse.ai/app.js'}});
  assert.equal(elements.has('__space_err'),true);
  assert.match(elements.get('__space_err_msg').textContent,/脚本加载失败：https:\/\/muse\.ai\/app\.js/);
  const autoTimer=timers[timers.length-1];
  assert.equal(autoTimer.ms,6000);
  // Click close button removes banner.
  const closeBtn=elements.get('__space_err').children.find((c:any)=>c.tagName==='BUTTON');
  closeBtn.onclick();
  assert.equal(elements.has('__space_err'),false);

  // Real JS runtime error shows and auto-dismisses when timer fires.
  listeners.error({target:vmWin,message:'TypeError: boom',error:new Error('boom')});
  assert.match(elements.get('__space_err_msg').textContent,/boom/);
  timers[timers.length-1].fn();
  assert.equal(elements.has('__space_err'),false);

  // Blank render diagnostic (6s timer) still fires and stays persistent (no auto-dismiss timer).
  const countBefore=timers.length;
  timers[0].fn();
  assert.equal(elements.has('__space_err'),true);
  assert.match(elements.get('__space_err_msg').textContent,/Space 未渲染/);
  assert.equal(timers.length,countBefore);
});
