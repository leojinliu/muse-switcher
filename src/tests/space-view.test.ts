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

test('Shell hides narrow left icon rail precisely while guarding iframe/main containers and stacking contexts',()=>{
  const styles:Array<{textContent:string;isConnected:boolean}>=[];
  const makeEl=(opts:{
    tag?:string; left:number; width:number; height:number;
    hasIframe?:boolean; hasMain?:boolean; inMain?:boolean;
    hasMarker?:boolean; controls?:number; buttons?:number; text?:string;
  })=>{
    const attrs=new Set<string>();
    return {
      isConnected:true,
      innerText:opts.text||'',
      parentElement:null as any,
      matches:(s:string)=>opts.tag ? s===opts.tag : false,
      closest:(s:string)=>!!opts.inMain && s.includes('main') ? {} : null,
      hasAttribute:(k:string)=>attrs.has(k),
      setAttribute:(k:string)=>{attrs.add(k);},
      removeAttribute:(k:string)=>{attrs.delete(k);},
      getBoundingClientRect:()=>({left:opts.left,width:opts.width,height:opts.height}),
      querySelector:(s:string)=>{
        if (s.includes('iframe') && opts.hasIframe) return {};
        if (s.includes('main') && opts.hasMain) return {};
        if (s.includes('data-hatch-avatar-host') && opts.hasMarker) return {};
        return null;
      },
      querySelectorAll:(s:string)=>{
        if (s.includes('svg')) return new Array(opts.controls??0).fill({});
        if (s.includes('button')) return new Array(opts.buttons??0).fill({});
        return [];
      },
    };
  };
  const iconRail=makeEl({left:0,width:56,height:760,hasMarker:true,controls:4,buttons:4});
  const iframeWrapper=makeEl({left:0,width:56,height:760,hasIframe:true,hasMarker:true,controls:4,buttons:4});
  const mainWrapper=makeEl({left:0,width:56,height:760,hasMain:true,hasMarker:true,controls:4,buttons:4});
  const insideMain=makeEl({left:0,width:56,height:760,inMain:true,hasMarker:true,controls:4,buttons:4});
  const widePanel=makeEl({left:0,width:920,height:760,hasMarker:true,controls:6,buttons:6});
  const visibleSpace={
    src:'https://muse.ai/spaces/cvm/roon/',
    isConnected:true, clientWidth:960, clientHeight:700, loading:'eager', contentWindow:{},
    _attrs:new Set<string>(),
    matches:(s:string)=>s==='iframe' || s.includes('/spaces/cvm/'),
    hasAttribute(k:string){return this._attrs.has(k);},
    setAttribute(k:string){this._attrs.add(k);},
    removeAttribute(k:string){this._attrs.delete(k);},
    getAttribute:()=>null,
    getBoundingClientRect:()=>({left:56,width:960,height:700}),
  };
  const divs=[iconRail,iframeWrapper,mainWrapper,insideMain,widePanel];
  const document={
    baseURI:'https://muse.ai/library/artifacts/roon-zheng-zai-bo',
    documentElement:{append:(el:{textContent:string;isConnected:boolean})=>{el.isConnected=true;styles.push(el);}},
    body:{},
    createElement:()=>({textContent:'',isConnected:false}),
    querySelector:(s:string)=>s==='iframe[data-space-content]' && visibleSpace.hasAttribute('data-space-content') ? visibleSpace : null,
    querySelectorAll:(s:string)=>s==='iframe' ? [visibleSpace] : divs,
  };
  const window:Record<string,unknown>={
    innerHeight:800,
    open:()=>{},
    addEventListener:()=>{},
  };
  const location={href:'https://muse.ai/library/artifacts/roon-zheng-zai-bo',hostname:'muse.ai',pathname:'/library/artifacts/roon-zheng-zai-bo'};
  class FakeObserver { observe(){} }
  runInNewContext(script,{
    location,document,top:window,parent:window,window,URL,setTimeout,
    MutationObserver:FakeObserver,
    getComputedStyle:()=>({display:'block',visibility:'visible',opacity:'1'}),
  });
  const css=styles[0].textContent;
  // Guarded narrow icon rail selectors & stacking-context escape present; no wildcard or sibling hiding.
  assert.match(css,/header:not\(:has\(iframe,main,\[role="main"\]\)\)/);
  assert.match(css,/\[data-space-muse-rail\]:not\(:has\(iframe,main,\[role="main"\]\)\)/);
  assert.match(css,/z-index:auto!important/);
  assert.match(css,/isolation:auto!important/);
  assert.match(css,/container-type:normal!important/);
  assert.doesNotMatch(css,/data-testid\*="sidebar"/i);
  assert.doesNotMatch(css,/>\s*:not\([^)]*data-space-content[^)]*\)\s*\{\s*display\s*:\s*none/i);
  // Only the narrow left icon rail is marked; containers holding iframe/main or inside main are never marked.
  assert.equal(iconRail.hasAttribute('data-space-muse-rail'),true);
  assert.equal(iframeWrapper.hasAttribute('data-space-muse-rail'),false);
  assert.equal(mainWrapper.hasAttribute('data-space-muse-rail'),false);
  assert.equal(insideMain.hasAttribute('data-space-muse-rail'),false);
  assert.equal(widePanel.hasAttribute('data-space-muse-rail'),false);
  assert.equal(visibleSpace.hasAttribute('data-space-content'),true);
});

test('Dynamic Space localStorage persists across opaque sandbox reopen/restart and isolates third-party iframes',()=>{
  // 1) Run top-level Muse shell with empty initial seed.
  const shellLSData:Record<string,string>={};
  const shellLS={
    getItem:(k:string)=>Object.prototype.hasOwnProperty.call(shellLSData,k)?shellLSData[k]:null,
    setItem:(k:string,v:string)=>{shellLSData[k]=String(v);},
    removeItem:(k:string)=>{delete shellLSData[k];},
  };
  let shellOnMessage:Function|undefined;
  const shellWin:Record<string,any>={
    localStorage:shellLS,
    __MUSE_SPACE_SEED__:()=>({slug:'bridge-cmd',ts:0,storage:{}}),
    open:()=>{},
    addEventListener:(name:string,fn:Function)=>{if (name==='message') shellOnMessage=fn;},
  };
  const shellDoc={
    baseURI:'https://muse.ai/library/artifacts/bridge-cmd',
    documentElement:{append:(el:any)=>{el.isConnected=true;}},
    body:{},
    createElement:()=>({textContent:'',isConnected:false}),
    querySelector:()=>({isConnected:true,clientWidth:800,clientHeight:600,hasAttribute:()=>true,removeAttribute:()=>{}}),
    querySelectorAll:()=>[],
  };
  class FakeObserver { observe(){} }
  runInNewContext(script,{
    location:{href:'https://muse.ai/library/artifacts/bridge-cmd',hostname:'muse.ai',pathname:'/library/artifacts/bridge-cmd'},
    document:shellDoc,top:shellWin,parent:shellWin,window:shellWin,URL,setTimeout,MutationObserver:FakeObserver,
  });
  assert.equal('__MUSE_SPACE_SEED__' in shellWin,false);
  assert.equal(shellWin.__museSpaceStorage.rev,0);

  // 2) Run opaque-origin sandboxed Space iframe where native localStorage throws SecurityError.
  const makeChildCtx=(href:string,seedObj:any)=>{
    const posted:any[]=[];
    let childOnMessage:Function|undefined;
    const childWin:Record<string,any>={
      __MUSE_SPACE_SEED__:()=>seedObj,
      open:()=>{},
      addEventListener:(name:string,fn:Function)=>{if (name==='message') childOnMessage=fn;},
    };
    Object.defineProperty(childWin,'localStorage',{
      configurable:true,
      get(){throw new Error('SecurityError: sandboxed');},
    });
    Object.defineProperty(childWin,'sessionStorage',{
      configurable:true,
      get(){throw new Error('SecurityError: sandboxed');},
    });
    const host={
      postMessage:(msg:any)=>{
        posted.push(msg);
        shellOnMessage?.({data:msg,source:{postMessage:(reply:any)=>childOnMessage?.({data:reply})}});
      },
    };
    runInNewContext(script,{
      location:{href,hostname:href.startsWith('http')?new URL(href).hostname:'',hash:''},
      document:{baseURI:'https://muse.ai/spaces/cvm/bridge-cmd/'},
      top:host,parent:host,window:childWin,URL,setTimeout,
    });
    return {childWin,posted};
  };

  const first=makeChildCtx('about:srcdoc',{slug:'bridge-cmd',ts:0,storage:{}});
  assert.equal('__MUSE_SPACE_SEED__' in first.childWin,false);
  first.childWin.localStorage.setItem('bridge_key','secret-entered-by-user');
  first.childWin.localStorage.bridge_url='https://bridge.example';
  assert.equal(first.childWin.localStorage.getItem('bridge_key'),'secret-entered-by-user');
  assert.equal(first.childWin.localStorage.bridge_url,'https://bridge.example');
  assert.ok(shellWin.__museSpaceStorage.rev>=2);
  assert.equal(shellWin.__museSpaceStorage.data.bridge_key,'secret-entered-by-user');
  assert.equal(shellWin.__museSpaceStorage.data.bridge_url,'https://bridge.example');
  // Top-level https://muse.ai localStorage also received immediate crash-safe backup.
  assert.ok(shellLSData['__muse_space_ls_v1:bridge-cmd']);

  // 3) Simulate close + full app restart: manager.rs reloads persisted snapshot and seeds new iframe.
  const persisted={slug:'bridge-cmd',ts:shellWin.__museSpaceStorage.ts,storage:{...shellWin.__museSpaceStorage.data}};
  const reopened=makeChildCtx('about:srcdoc',persisted);
  assert.equal(reopened.childWin.localStorage.getItem('bridge_key'),'secret-entered-by-user');
  assert.equal(reopened.childWin.localStorage.bridge_url,'https://bridge.example');

  // 4) Removal persists across reopen too.
  reopened.childWin.localStorage.removeItem('bridge_url');
  assert.equal(shellWin.__museSpaceStorage.data.bridge_url,undefined);
  const afterRemove=makeChildCtx('about:srcdoc',{slug:'bridge-cmd',ts:shellWin.__museSpaceStorage.ts,storage:{...shellWin.__museSpaceStorage.data}});
  assert.equal(afterRemove.childWin.localStorage.getItem('bridge_key'),'secret-entered-by-user');
  assert.equal(afterRemove.childWin.localStorage.getItem('bridge_url'),null);

  // 5) Third-party iframe inside Space never receives seeded keys and deletes the seed function.
  const thirdParty=makeChildCtx('https://example.com/embed/video',persisted);
  assert.equal('__MUSE_SPACE_SEED__' in thirdParty.childWin,false);
  assert.throws(()=>thirdParty.childWin.localStorage,/SecurityError/);
});

test('Native localStorage in Space iframe hydrates seeded keys and mirrors mutations to host',()=>{
  class FakeStorage {
    _m=new Map<string,string>();
    get length(){return this._m.size;}
    key(i:number){return [...this._m.keys()][i]??null;}
    getItem(k:string){return this._m.has(k)?this._m.get(k)!:null;}
    setItem(k:string,v:string){this._m.set(String(k),String(v));}
    removeItem(k:string){this._m.delete(String(k));}
    clear(){this._m.clear();}
  }
  const ls=new FakeStorage();
  const ss=new FakeStorage();
  const posted:any[]=[];
  const childWin:Record<string,any>={
    localStorage:ls,
    sessionStorage:ss,
    __MUSE_SPACE_SEED__:()=>({slug:'bridge-cmd',ts:100,storage:{bridge_key:'persisted-key'}}),
    open:()=>{},
    addEventListener:()=>{},
  };
  const host={postMessage:(msg:any)=>posted.push(msg)};
  runInNewContext(script,{
    location:{href:'https://muse.ai/spaces/cvm/bridge-cmd/',hostname:'muse.ai',hash:''},
    document:{baseURI:'https://muse.ai/spaces/cvm/bridge-cmd/'},
    top:host,parent:host,window:childWin,URL,setTimeout,
  });
  assert.equal(ls.getItem('bridge_key'),'persisted-key');
  ls.setItem('bridge_key','updated-key');
  ss.setItem('ephemeral','1'); // sessionStorage must NOT be relayed
  assert.equal(posted.some(m=>m.__spaceStorage && m.op==='set' && m.k==='bridge_key' && m.v==='updated-key'),true);
  assert.equal(posted.some(m=>m.__spaceStorage && m.k==='ephemeral'),false);
});

test('Shell keeps data-space-content across transient invisibility and falls back to hidden Space frame',()=>{
  const styles:Array<{textContent:string;isConnected:boolean}>=[];
  const makeFrame=(opts:{src:string;w:number;h:number;display?:string;preferred?:boolean;srcdoc?:boolean})=>{
    const attrs=new Set<string>(opts.srcdoc?['srcdoc']:[]);
    const inlineStyle:Record<string,string>={};
    return {
      src:opts.src,
      isConnected:true,
      clientWidth:opts.w,
      clientHeight:opts.h,
      loading:'lazy',
      contentWindow:{},
      _display:opts.display||'block',
      _w:opts.w,
      _h:opts.h,
      style:{
        _props:inlineStyle,
        setProperty:(k:string,v:string)=>{inlineStyle[k]=v;},
      },
      matches:(s:string)=>s==='iframe' || (!!opts.preferred && s.includes('/spaces/cvm/')),
      hasAttribute:(k:string)=>attrs.has(k),
      setAttribute:(k:string)=>{attrs.add(k);},
      removeAttribute:(k:string)=>{attrs.delete(k);},
      getAttribute:(k:string)=>k==='loading'?'lazy':null,
      getBoundingClientRect:function(){return {width:this._w,height:this._h};},
    };
  };

  // 1) Hidden space frame fallback when no visible candidate exists.
  const hiddenThirdParty=makeFrame({src:'https://example.com/embed',w:500,h:500,display:'none'});
  const hiddenSmallSpace=makeFrame({src:'about:blank',w:10,h:10,display:'none',srcdoc:true});
  const hiddenLargeSpace=makeFrame({src:'https://muse.ai/spaces/cvm/roon/',w:0,h:0,display:'none',preferred:true});
  let frames=[hiddenThirdParty,hiddenSmallSpace,hiddenLargeSpace];
  const intervals:Function[]=[];
  const doc={
    baseURI:'https://muse.ai/library/artifacts/roon-zheng-zai-bo',
    documentElement:{append:(el:{textContent:string;isConnected:boolean})=>{el.isConnected=true;styles.push(el);}},
    createElement:()=>({textContent:'',isConnected:false,setAttribute:()=>{}}),
    querySelector:(s:string)=>s==='iframe[data-space-content]' ? frames.find(f=>f.hasAttribute('data-space-content'))||null : null,
    querySelectorAll:(s:string)=>s==='iframe' ? frames : [],
  };
  const win:Record<string,unknown>={open:()=>{},addEventListener:()=>{}};
  class FakeObserver { observe(){} }
  runInNewContext(script,{
    location:{href:'https://muse.ai/library/artifacts/roon-zheng-zai-bo',hostname:'muse.ai',pathname:'/library/artifacts/roon-zheng-zai-bo'},
    document:doc,top:win,parent:win,window:win,URL,setTimeout,
    setInterval:(fn:Function)=>{intervals.push(fn);return intervals.length;},
    MutationObserver:FakeObserver,
    getComputedStyle:(f:{_display:string})=>({display:f._display,visibility:'visible',opacity:'1'}),
  });
  assert.equal(hiddenThirdParty.hasAttribute('data-space-content'),false);
  assert.equal(hiddenLargeSpace.hasAttribute('data-space-content'),true);
  assert.equal(hiddenLargeSpace.style._props.position,'fixed');
  assert.equal(hiddenLargeSpace.style._props.background,'#0d0d0d');
  assert.match(styles[0].textContent,/background:#0d0d0d!important/);

  // 2) Transient invisibility must NOT unmark current frame on periodic remount.
  hiddenLargeSpace._display='block';
  hiddenLargeSpace._w=960;
  hiddenLargeSpace._h=700;
  intervals[0]();
  assert.equal(hiddenLargeSpace.hasAttribute('data-space-content'),true);
  hiddenLargeSpace._display='none';
  hiddenLargeSpace._w=0;
  hiddenLargeSpace._h=0;
  intervals[0]();
  assert.equal(hiddenLargeSpace.hasAttribute('data-space-content'),true);

  // 3) Only switch when a different visible preferred frame appears.
  const replacement=makeFrame({src:'https://muse.ai/spaces/cvm/roon-v2/',w:960,h:700,preferred:true});
  frames=[hiddenLargeSpace,replacement];
  intervals[0]();
  assert.equal(hiddenLargeSpace.hasAttribute('data-space-content'),false);
  assert.equal(replacement.hasAttribute('data-space-content'),true);
});

test('Shell discovers and styles Space iframe inside open shadow roots',()=>{
  const docStyles:Array<{textContent:string;isConnected:boolean}>=[];
  const shadowStyles:Array<{textContent:string;isConnected:boolean;_attrs:Set<string>}>=[];
  const frameAttrs=new Set<string>();
  const inlineStyle:Record<string,string>={};
  const hostAttrs=new Set<string>();

  const shadowRoot:any={
    host:null as any,
    append:(el:any)=>{el.isConnected=true;shadowStyles.push(el);},
    querySelector:(s:string)=>{
      if (s==='iframe[data-space-content]') return frameAttrs.has('data-space-content') ? shadowFrame : null;
      if (s==='style[data-space-shadow-style]') return shadowStyles.find(x=>x._attrs.has('data-space-shadow-style'))||null;
      return null;
    },
    querySelectorAll:(s:string)=>s==='iframe' ? [shadowFrame] : [],
  };
  const shadowHost={
    shadowRoot,
    setAttribute:(k:string)=>{hostAttrs.add(k);},
    hasAttribute:(k:string)=>hostAttrs.has(k),
    getRootNode:()=>doc,
  };
  shadowRoot.host=shadowHost;
  const shadowFrame={
    src:'https://muse.ai/spaces/cvm/roon/',
    isConnected:true,
    clientWidth:960,
    clientHeight:700,
    loading:'lazy',
    contentWindow:{},
    style:{setProperty:(k:string,v:string)=>{inlineStyle[k]=v;}},
    getRootNode:()=>shadowRoot,
    matches:(s:string)=>s==='iframe' || s.includes('/spaces/cvm/'),
    hasAttribute:(k:string)=>frameAttrs.has(k),
    setAttribute:(k:string)=>{frameAttrs.add(k);},
    removeAttribute:(k:string)=>{frameAttrs.delete(k);},
    getAttribute:(k:string)=>k==='loading'?'lazy':null,
    getBoundingClientRect:()=>({width:960,height:700}),
  };

  const doc:any={
    baseURI:'https://muse.ai/library/artifacts/roon-zheng-zai-bo',
    documentElement:{append:(el:any)=>{el.isConnected=true;docStyles.push(el);}},
    createElement:()=>{
      const attrs=new Set<string>();
      return {textContent:'',isConnected:false,_attrs:attrs,setAttribute:(k:string)=>{attrs.add(k);}};
    },
    querySelector:()=>null,
    querySelectorAll:(s:string)=>s==='*' ? [shadowHost] : [],
  };
  const opened:string[]=[];
  let onMessage:Function|undefined;
  const win:Record<string,unknown>={
    open:(u:string)=>opened.push(u),
    addEventListener:(name:string,fn:Function)=>{if (name==='message') onMessage=fn;},
  };
  const observed:any[]=[];
  class FakeObserver { observe(target:any){observed.push(target);} }
  runInNewContext(script,{
    location:{href:'https://muse.ai/library/artifacts/roon-zheng-zai-bo',hostname:'muse.ai',pathname:'/library/artifacts/roon-zheng-zai-bo'},
    document:doc,top:win,parent:win,window:win,URL,setTimeout,
    MutationObserver:FakeObserver,
    getComputedStyle:()=>({display:'block',visibility:'visible',opacity:'1'}),
  });

  assert.equal(shadowFrame.hasAttribute('data-space-content'),true);
  assert.equal(shadowFrame.loading,'eager');
  assert.equal(inlineStyle.position,'fixed');
  assert.equal(inlineStyle.inset,'0');
  assert.equal(inlineStyle.width,'100%');
  assert.equal(inlineStyle.height,'100%');
  assert.equal(inlineStyle['z-index'],'2147483646');
  assert.equal(inlineStyle.background,'#0d0d0d');
  assert.equal(shadowStyles.length,1);
  assert.match(shadowStyles[0].textContent,/iframe\[data-space-content\]/);
  assert.equal(hostAttrs.has('data-space-shadow-host'),true);
  assert.ok(observed.includes(shadowRoot));
  // External link relay works for shadow-root iframe too.
  onMessage?.({data:{__spaceOpenLink:true,url:'https://x.com/shadow/1'},source:shadowFrame.contentWindow});
  assert.deepEqual(opened,['https://x.com/shadow/1']);
});

test('Shell switches data-space-content to largest visible non-preferred Space frame when marked frame becomes invisible',()=>{
  const makeFrame=(opts:{src:string;w:number;h:number;display?:string;preferred?:boolean;srcdoc?:boolean})=>{
    const attrs=new Set<string>(opts.srcdoc?['srcdoc']:[]);
    const inlineStyle:Record<string,string>={};
    return {
      src:opts.src,
      isConnected:true,
      clientWidth:opts.w,
      clientHeight:opts.h,
      loading:'lazy',
      contentWindow:{},
      _display:opts.display||'block',
      _w:opts.w,
      _h:opts.h,
      style:{
        _props:inlineStyle,
        setProperty:(k:string,v:string)=>{inlineStyle[k]=v;},
      },
      matches:(s:string)=>s==='iframe' || (!!opts.preferred && s.includes('/spaces/cvm/')),
      hasAttribute:(k:string)=>attrs.has(k),
      setAttribute:(k:string)=>{attrs.add(k);},
      removeAttribute:(k:string)=>{attrs.delete(k);},
      getAttribute:(k:string)=>k==='loading'?'lazy':null,
      getBoundingClientRect:function(){return {width:this._w,height:this._h};},
    };
  };

  const initialFrame=makeFrame({src:'https://muse.ai/spaces/cvm/roon/',w:960,h:700,preferred:true});
  let frames=[initialFrame];
  const intervals:Function[]=[];
  const doc={
    baseURI:'https://muse.ai/library/artifacts/roon-zheng-zai-bo',
    documentElement:{append:(el:{isConnected:boolean})=>{el.isConnected=true;}},
    createElement:()=>({textContent:'',isConnected:false,setAttribute:()=>{}}),
    querySelector:(s:string)=>s==='iframe[data-space-content]' ? frames.find(f=>f.hasAttribute('data-space-content'))||null : null,
    querySelectorAll:(s:string)=>s==='iframe' ? frames : [],
  };
  const win:Record<string,any>={open:()=>{},addEventListener:()=>{}};
  class FakeObserver { observe(){} }
  runInNewContext(script,{
    location:{href:'https://muse.ai/library/artifacts/roon-zheng-zai-bo',hostname:'muse.ai',pathname:'/library/artifacts/roon-zheng-zai-bo'},
    document:doc,top:win,parent:win,window:win,URL,setTimeout,
    setInterval:(fn:Function)=>{intervals.push(fn);return intervals.length;},
    MutationObserver:FakeObserver,
    getComputedStyle:(f:{_display:string})=>({display:f._display,visibility:'visible',opacity:'1'}),
  });

  assert.equal(initialFrame.hasAttribute('data-space-content'),true);
  assert.equal(typeof win.__museSpaceRemount,'function');

  // Simulate Roon data refresh: original marked frame stays connected but becomes invisible,
  // while non-preferred visible Space frames (plus a large third-party iframe and hidden preload) exist.
  initialFrame._display='none';
  initialFrame._w=0;
  initialFrame._h=0;
  const thirdPartyVisible=makeFrame({src:'https://example.com/embed',w:1200,h:900});
  const hiddenPreload=makeFrame({src:'about:blank',w:0,h:0,display:'none'});
  const smallSrcdoc=makeFrame({src:'about:srcdoc',w:320,h:240,srcdoc:true});
  const largeBlobSpace=makeFrame({src:'blob:https://muse.ai/1111-2222',w:960,h:700});
  frames=[initialFrame,thirdPartyVisible,hiddenPreload,smallSrcdoc,largeBlobSpace];

  // Periodic interval mount(true) must recover and pick largest visible Space frame.
  intervals[0]();
  assert.equal(initialFrame.hasAttribute('data-space-content'),false);
  assert.equal(thirdPartyVisible.hasAttribute('data-space-content'),false);
  assert.equal(hiddenPreload.hasAttribute('data-space-content'),false);
  assert.equal(smallSrcdoc.hasAttribute('data-space-content'),false);
  assert.equal(largeBlobSpace.hasAttribute('data-space-content'),true);
  assert.equal(largeBlobSpace.loading,'eager');
  assert.equal(largeBlobSpace.style._props.position,'fixed');
  assert.equal(largeBlobSpace.style._props['z-index'],'2147483646');
  assert.equal(largeBlobSpace.style._props.background,'#0d0d0d');

  // Explicit remount trigger (used by watchdog recovery) also switches when marked frame goes invisible.
  largeBlobSpace._display='none';
  largeBlobSpace._w=0;
  largeBlobSpace._h=0;
  win.__museSpaceRemount();
  assert.equal(largeBlobSpace.hasAttribute('data-space-content'),false);
  assert.equal(smallSrcdoc.hasAttribute('data-space-content'),true);
});

const createTestFrame=(opts:{src:string;w:number;h:number;display?:string;preferredTitle?:boolean;srcdoc?:boolean})=>{
  const attrs=new Set<string>(opts.srcdoc?['srcdoc']:[]);
  const inlineStyle:Record<string,string>={};
  return {
    src:opts.src,
    isConnected:true,
    clientWidth:opts.w,
    clientHeight:opts.h,
    loading:'lazy',
    contentWindow:{},
    _display:opts.display||'block',
    _w:opts.w,
    _h:opts.h,
    style:{
      _props:inlineStyle,
      setProperty:(k:string,v:string)=>{inlineStyle[k]=v;},
      removeProperty:(k:string)=>{delete inlineStyle[k];},
    },
    matches(s:string){
      if (s==='iframe') return true;
      if (s.includes('/spaces/cvm/') && /\/spaces\/cvm\//.test(this.src)) return true;
      if (s.includes('/spaces/v2/') && /\/spaces\/v2\//.test(this.src)) return true;
      if (s.includes('title*="space"') && !!opts.preferredTitle) return true;
      return false;
    },
    hasAttribute:(k:string)=>attrs.has(k),
    setAttribute:(k:string)=>{attrs.add(k);},
    removeAttribute:(k:string)=>{attrs.delete(k);},
    getAttribute:(k:string)=>k==='loading'?'lazy':null,
    getBoundingClientRect:function(){return {width:this._w,height:this._h};},
  };
};

const runShellWithFrames=(getFrames:()=>any[])=>{
  const intervals:Function[]=[];
  const doc={
    baseURI:'https://muse.ai/library/artifacts/roon-zheng-zai-bo',
    documentElement:{append:(el:{isConnected:boolean})=>{el.isConnected=true;}},
    createElement:()=>({textContent:'',isConnected:false,setAttribute:()=>{}}),
    querySelector:(s:string)=>s==='iframe[data-space-content]' ? getFrames().find(f=>f.hasAttribute('data-space-content'))||null : null,
    querySelectorAll:(s:string)=>s==='iframe' ? getFrames() : [],
  };
  const win:Record<string,any>={open:()=>{},addEventListener:()=>{}};
  class FakeObserver { observe(){} }
  runInNewContext(script,{
    location:{href:'https://muse.ai/library/artifacts/roon-zheng-zai-bo',hostname:'muse.ai',pathname:'/library/artifacts/roon-zheng-zai-bo'},
    document:doc,top:win,parent:win,window:win,URL,setTimeout,
    setInterval:(fn:Function)=>{intervals.push(fn);return intervals.length;},
    MutationObserver:FakeObserver,
    getComputedStyle:(f:{_display:string})=>({display:f._display,visibility:'visible',opacity:'1'}),
  });
  return {win,interval:intervals[0]};
};

test('Shell switches away when marked frame src becomes about:blank, clears inline styles, and records switch evidence',()=>{
  const marked=createTestFrame({src:'https://muse.ai/spaces/cvm/roon/',w:1328,h:606});
  const recycledReplacement=createTestFrame({src:'about:blank',w:1256,h:546});
  const frames=[marked,recycledReplacement];
  const {win,interval}=runShellWithFrames(()=>frames);

  assert.equal(marked.hasAttribute('data-space-content'),true);
  assert.equal(marked.style._props.position,'fixed');
  assert.equal(marked.style._props.inset,'0');
  assert.equal(marked.style._props['z-index'],'2147483646');

  // Roon shell data refresh recycles the marked iframe to about:blank and mounts content in the other iframe.
  marked.src='about:blank';
  recycledReplacement.src='https://muse.ai/embed/roon-live';
  interval();

  assert.equal(marked.hasAttribute('data-space-content'),false);
  assert.deepEqual(Object.keys(marked.style._props),[]);
  assert.equal(recycledReplacement.hasAttribute('data-space-content'),true);
  assert.equal(recycledReplacement.style._props.position,'fixed');
  assert.equal(win.__museSpaceLastSwitch.reason,'marked-blank');
  assert.equal(win.__museSpaceLastSwitch.from,'about');
  assert.equal(win.__museSpaceLastSwitch.to,'other');
  assert.equal(typeof win.__museSpaceLastSwitch.at,'number');
});

test('pick and mount never mark an about:blank or no-src frame even if largest visible',()=>{
  const largestAbout=createTestFrame({src:'about:blank',w:1400,h:900,preferredTitle:true});
  const largestNoSrc=createTestFrame({src:'',w:1400,h:900,preferredTitle:true});
  const frames=[largestAbout,largestNoSrc];
  const {interval}=runShellWithFrames(()=>frames);

  assert.equal(largestAbout.hasAttribute('data-space-content'),false);
  assert.equal(largestNoSrc.hasAttribute('data-space-content'),false);

  const smallerContent=createTestFrame({src:'blob:https://muse.ai/abc-123',w:400,h:300});
  frames.push(smallerContent);
  interval();

  assert.equal(largestAbout.hasAttribute('data-space-content'),false);
  assert.equal(largestNoSrc.hasAttribute('data-space-content'),false);
  assert.equal(smallerContent.hasAttribute('data-space-content'),true);
});

test('Shell unmarks blanked frame and clears inline styles when no replacement exists',()=>{
  const marked=createTestFrame({src:'https://muse.ai/spaces/cvm/roon/',w:1328,h:606});
  const thirdParty=createTestFrame({src:'https://example.com/embed',w:800,h:600});
  const otherBlank=createTestFrame({src:'about:blank',w:900,h:700});
  const frames=[marked,thirdParty,otherBlank];
  const {win,interval}=runShellWithFrames(()=>frames);

  assert.equal(marked.hasAttribute('data-space-content'),true);
  assert.equal(marked.style._props.position,'fixed');

  marked.src='about:blank';
  interval();

  assert.equal(marked.hasAttribute('data-space-content'),false);
  assert.deepEqual(Object.keys(marked.style._props),[]);
  assert.equal(thirdParty.hasAttribute('data-space-content'),false);
  assert.equal(otherBlank.hasAttribute('data-space-content'),false);
  assert.equal(win.__museSpaceLastSwitch.reason,'marked-blank');
  assert.equal(win.__museSpaceLastSwitch.from,'about');
  assert.equal(win.__museSpaceLastSwitch.to,null);
});
