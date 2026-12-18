/// <reference types="vite/client" />
import spaceViewScript from '../../windows/src-tauri/src/space-view.js?raw';
import { profileStore } from './history-store';
import { formatSchedule, orderedAccounts, taskLabel } from '../shared/board-fields';
import { createSearch } from "./universal-search";
import { createFourWay } from "./four-way";
import { probeBoards, cachedBoard, refreshBoard, scanBoard, fetchSpaceHtml, spaceProxy, fetchMailbox, fetchEmailThread, fetchNotifySessions, type BoardItem } from './boards';
import { spaceSlug } from '../shared/board-fields';
import { historyRequest } from './history-store';
import { BUILTIN_SKILL_PRESETS, SAMPLE_CUSTOM_PLUGIN_MANIFEST } from "../shared/skills-plugins";
import type {
  AppSection,
  DownloadItemRecord,
  ExternalAgentKind,
  GroupChatRecord,
  GroupSharedSkill,
  GroupWorkflowMode,
  LanguageMode,
  ManagerSnapshot,
  MemberKey,
  MemberKind,
  CapabilitySyncEffectiveStatus,
  LocalCapabilityPackage,
  MuseAccountRecord,
  SharedCapabilityItem,
  SkillScope,
} from "../shared/types";
import type { MuseDesktopApi } from "./bridge";
import { invoke, createNativeMuseApi } from "./bridge";
import {
  buildAuditCapabilitiesPrompt,
  buildBatchImportCapabilitiesPrompt,
  effectiveCapabilitySyncStatus,
  parseCapabilitiesReply,
  sanitizeAccountColor,
  wrapGroupMemoryIsolationPrompt,
} from "./capability-sync";
import { loadLanguagePref, resolveLang, saveLanguagePref, t } from "./i18n";
import { BRAND_LOGO_SVG, ICO } from "./icons";
import {
  chromeProfilePlaceholder,
  suggestChromeProfile,
  validateChromeProfileName,
} from "../shared/chrome-profile";

function notify(title:string) {
  if (snapshot?.settings.desktopNotifications !== false)
    void invoke('desktopNotice',title).catch(()=>showToast('Windows 通知发送失败',true));
}
// Space in-app data channel: shim injected ahead of export.html.
// - storage polyfill (opaque-origin sandbox throws on localStorage)
// - fetch/XHR to this Space's cvm/api routes proxied via postMessage to
//   the parent, which calls the gateway; no cookie/key enters the frame
// - JS errors surface in-frame instead of a silent white screen
function spaceShim(slug:string) {
  return String.raw`<script>(()=>{
    const slug=${JSON.stringify(slug)};
    // cvm bundle prelude + SDK resolve './actions' against location.href;
    // in srcdoc that is about:srcdoc (cannot-be-base) and new URL throws
    // during module init, before React mounts -> silent white screen.
    // Resolve relative URLs against the Space cvm base instead.
    try{ const NativeURL=window.URL; const cvmBase='https://muse.ai/spaces/cvm/'+slug+'/';
      class ShimURL extends NativeURL{ constructor(u,b){ try{ super(u,b); }catch{ super(u,cvmBase); } } }
      window.URL=ShimURL; globalThis.URL=ShimURL; }catch{}
    // Bundle announces bundle:ready to its official parent origin
    // (muse.ai); in srcdoc that targetOrigin never matches our
    // parent, so the message is dropped by the browser. Forward any
    // parent.postMessage through a fake parent with '*' instead.
    let tunnelSeen=false;
    try{ const realParent=window.parent;
      window.addEventListener('message',e=>{ if(e.data&&e.data.type==='bundle:init-port') tunnelSeen=true; });
      const fakeParent={postMessage:(msg,_origin,transfer)=>{
        try{ realParent.postMessage(msg,'*',transfer||[]); }catch{ try{ realParent.postMessage(msg,'*'); }catch{} } }};
      Object.defineProperty(window,'parent',{value:fakeParent,configurable:true});
    }catch{}
    if(!window.hatchWidget){ let state={};
      window.hatchWidget={getState:d=>({...d,...state}),
        setState:s=>{state={...s};window.dispatchEvent(new CustomEvent('hatch-widget-state',{detail:{state}}));}}; }
    let errTimer=0;
    const showErr=(msg,persist)=>{ try{
      const text=String(msg||'').trim();
      if(!text||/^(?:script error\.?|未知错误)$/i.test(text)) return;
      let el=document.getElementById('__space_err');
      if(!el){ el=document.createElement('div'); el.id='__space_err';
        el.style.cssText='position:fixed;inset:auto 12px 12px 12px;z-index:99999;background:#1a1a1a;color:#f5f5f5;'+
        'border:1px solid #404040;border-radius:8px;padding:10px 12px;font:12px system-ui;white-space:pre-wrap;'+
        'display:flex;align-items:flex-start;gap:10px';
        const body=document.createElement('span'); body.id='__space_err_msg'; body.style.cssText='flex:1;min-width:0';
        const close=document.createElement('button'); close.type='button'; close.textContent='×';
        close.setAttribute('aria-label','关闭');
        close.style.cssText='background:none;border:none;color:#a3a3a3;cursor:pointer;font:16px/1 system-ui;padding:0 2px';
        close.onclick=()=>{ clearTimeout(errTimer); el.remove(); };
        el.appendChild(body); el.appendChild(close);
        (document.body||document.documentElement).appendChild(el); }
      const body=document.getElementById('__space_err_msg')||el;
      body.textContent='Space 运行错误：'+text;
      clearTimeout(errTimer);
      if(!persist) errTimer=setTimeout(()=>{ document.getElementById('__space_err')?.remove(); },6000);
    }catch{} };
    window.addEventListener('error',e=>{
      if(e.target&&e.target!==window){
        if(e.target.tagName==='SCRIPT'&&e.target.src) showErr('脚本加载失败：'+e.target.src);
        return;
      }
      const msg=String(e.error?.message||e.message||'').trim();
      if(msg&&!/^script error\.?$/i.test(msg)) showErr(msg);
    },true);
    window.addEventListener('unhandledrejection',e=>{
      const r=e.reason;
      const msg=String(r?.message||(typeof r==='string'?r:'')).trim();
      if(msg) showErr(msg);
    });
    let seq=0; const pending=new Map();
    window.addEventListener('message',e=>{ const d=e.data;
      if(d&&d.__spaceProxyReply&&pending.has(d.id)){ pending.get(d.id)(d); pending.delete(d.id); } });
    const proxied=u=>{ try{ const url=new URL(u,location.href);
      return url.pathname.startsWith('/spaces/cvm/'+slug+'/')||url.pathname===('/spaces/cvm/'+slug)||
             url.pathname.startsWith('/api/spaces/')||url.pathname.startsWith('/api/artifacts/'+slug+'/')||
             url.pathname.startsWith('/artifacts/'+slug+'/')||
             url.pathname.startsWith('/spaces/'+slug+'/')||url.pathname.startsWith('/spaces/v2/'+slug+'/'); }catch{ return false; } };
    const viaParent=(path,method,body,contentType)=>new Promise(resolve=>{
      const id=++seq; pending.set(id,resolve);
      parent.postMessage({__spaceProxy:true,id,slug,path,method,body:body||'',contentType:contentType||'application/json'},'*');
      setTimeout(()=>{ if(pending.has(id)){ pending.delete(id);
        resolve({status:504,text:JSON.stringify({error:'space proxy timeout'})}); } },60000);
    });
    // Dynamic Spaces call declared actions through the widget bridge;
    // route them over the same gateway proxy as fetch.
    const callAction=async(name,args)=>{
      const safe=String(name||'').replace(/[^\w-]/g,'');
      if(!safe) throw new Error('action name invalid');
      const r=await viaParent('/spaces/cvm/'+slug+'/actions/'+safe,'POST',
        JSON.stringify(args??{}),'application/json');
      let data=null; try{ data=JSON.parse(r.text); }catch{ data=r.text; }
      if((r.status||200)>=400) { showErr('Space action '+safe+' 返回 '+r.status); throw new Error('action '+safe+' HTTP '+r.status); }
      return data?.result??data;
    };
    if(window.hatchWidget){ window.hatchWidget.call=callAction;
      window.hatchWidget.invoke=callAction; window.hatchWidget.action=callAction; }
    if(!window.hatch) window.hatch={call:callAction,invoke:callAction};
    ${spaceViewScript}
    let lastReq='';
    const origFetch=window.fetch.bind(window);
    window.fetch=async(input,init={})=>{
      const url=typeof input==='string'?input:input.url;
      if(!proxied(url)) {
        try { return await origFetch(input,init); }
        catch(err) { showErr('数据请求被挡：'+String(url).slice(0,160)); throw err; }
      }
      const u=new URL(url,location.href);
      const method=(init.method||(typeof input!=='string'&&input.method)||'GET').toUpperCase();
      let body='';
      try{ body=typeof init.body==='string'?init.body:init.body?String(init.body):''; }catch{}
      if(!body && typeof input!=='string' && method!=='GET' && method!=='HEAD') {
        try{ body=await input.clone().text(); }catch{}
      }
      let ct='application/json';
      try{ const h=new Headers(init.headers||(typeof input!=='string'?input.headers:undefined));
        ct=h.get('content-type')||ct; }catch{}
      lastReq=method+' '+u.pathname;
      const r=await viaParent(u.pathname+u.search,method,body,ct);
      lastReq+=' → '+r.status;
      if((r.status||200)>=400) showErr('数据接口 '+method+' '+u.pathname+' 返回 '+r.status+'：'+String(r.text||'').slice(0,160));
      return new Response(r.text,{status:r.status||200,headers:{'Content-Type':'application/json'}});
    };
    // XHR (axios-style bundles) through the same proxy; non-proxied XHR
    // keeps native behaviour.
    const OrigXHR=window.XMLHttpRequest;
    window.XMLHttpRequest=function(){
      const xhr=new OrigXHR(); let method='GET',url='',async_=true,ct='application/json';
      const origOpen=xhr.open.bind(xhr), origSend=xhr.send.bind(xhr),
        origSet=xhr.setRequestHeader.bind(xhr);
      xhr.open=(m,u,a=true,...rest)=>{ method=String(m).toUpperCase(); url=String(u); async_=a!==false;
        if(!proxied(url)) return origOpen(m,u,a,...rest); };
      xhr.setRequestHeader=(k,v)=>{ if(String(k).toLowerCase()==='content-type') ct=String(v);
        if(!proxied(url)) return origSet(k,v); };
      xhr.send=(body)=>{
        if(!proxied(url)) return origSend(body);
        const u=new URL(url,location.href);
        lastReq=method+' '+u.pathname+' (XHR)';
        viaParent(u.pathname+u.search,method,typeof body==='string'?body:body?String(body):'',ct)
          .then(r=>{ lastReq+=' → '+r.status;
            Object.defineProperty(xhr,'readyState',{value:4});
            Object.defineProperty(xhr,'status',{value:r.status||200});
            Object.defineProperty(xhr,'responseText',{value:r.text});
            Object.defineProperty(xhr,'response',{value:r.text});
            xhr.dispatchEvent(new Event('readystatechange'));
            xhr.dispatchEvent(new Event('load')); xhr.dispatchEvent(new Event('loadend'));
            if(typeof xhr.onreadystatechange==='function') xhr.onreadystatechange();
            if(typeof xhr.onload==='function') xhr.onload();
          }).catch(err=>{ showErr('XHR 数据请求失败：'+String(err?.message||err));
            xhr.dispatchEvent(new Event('error'));
            if(typeof xhr.onerror==='function') xhr.onerror(); });
      };
      return xhr;
    };
    // v1.8.38: never silent-black. If nothing visible rendered in 4s, say so in-frame.
    setTimeout(()=>{ try{
      const root=document.querySelector('[data-generated-space-root]');
      const rootKids=root?root.childNodes.length:-1;
      const clone=document.body?document.body.cloneNode(true):null;
      clone?.querySelectorAll('script,style,#__space_err').forEach(n=>n.remove());
      const t=(clone?.textContent||'').trim();
      if(rootKids===0||t.length<2) showErr('Space 未渲染（root 子节点 '+rootKids+'，可见正文 '+t.length+' 字，tunnel '+(tunnelSeen?'已接':'未接')+'，标题「'+document.title+'」）。'+(window.__spaceAssetFails?.length?'子资源失败：'+window.__spaceAssetFails.join('；')+'。':'')+(lastReq?'最后数据请求：'+lastReq+'。':'无数据请求发出。')+'请截图此框。',true);
    }catch{} },6000);
  })();</`+`script>`;
}
const spaceStorageKey = (accId:string, slug:string) => `spaceStorage.v1:${accId}:${slug}`;
function readSpaceStorage(accId:string, slug:string):{ts:number; data:Record<string,string>} {
  try {
    const raw = localStorage.getItem(spaceStorageKey(accId, slug));
    if (!raw) return {ts:0, data:{}};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !parsed.data || typeof parsed.data !== 'object')
      return {ts:0, data:{}};
    const data:Record<string,string> = {};
    for (const [k, v] of Object.entries(parsed.data)) if (typeof v === 'string') data[k] = v;
    return {ts:Number(parsed.ts)||0, data};
  } catch { return {ts:0, data:{}}; }
}
function applySpaceStorageOp(accId:string, slug:string, d:any) {
  const cur = readSpaceStorage(accId, slug);
  const data = cur.data;
  const op = d.op;
  if (op === 'clear') {
    for (const k of Object.keys(data)) delete data[k];
  } else if (op === 'remove') {
    const k = String(d.k ?? '');
    if (!k) return;
    delete data[k];
  } else if (op === 'set') {
    const k = String(d.k ?? ''), v = String(d.v ?? '');
    if (!k || k.length > 512 || v.length > 65536) return;
    const keys = Object.keys(data);
    if (!(k in data) && keys.length >= 128) return;
    let total = k.length + v.length;
    for (const ek of keys) if (ek !== k) total += ek.length + data[ek].length;
    if (total > 131072) return;
    data[k] = v;
  } else {
    return;
  }
  try {
    localStorage.setItem(spaceStorageKey(accId, slug), JSON.stringify({ts:Date.now(), data}));
  } catch { /* storage unavailable */ }
}
function spaceDocument(slug:string, html:string, accId?:string) {
  // v1.8.38: export.html in srcdoc has about:srcdoc base, so relative/absolute
  // asset and data paths resolve nowhere and the page stays black with no JS
  // error. Give it the cvm base on muse.ai and put the shim inside <head>
  // (prepending before <!DOCTYPE> also forced quirks mode).
  const base = `<base href="https://muse.ai/spaces/cvm/${slug}/">`;
  const saved = accId ? readSpaceStorage(accId, slug) : {ts:0, data:{}};
  const seedJson = JSON.stringify({slug, ts:saved.ts, storage:saved.data})
    .replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  const seed = `<script>window.__MUSE_SPACE_SEED__=()=>(${seedJson});</`+`script>`;
  const inject = base + seed + spaceShim(slug);
  if (/<head(?:\s[^>]*)?>/i.test(html)) return html.replace(/<head(?:\s[^>]*)?>/i, (h)=>h+inject);
  if (/<html(?:\s[^>]*)?>/i.test(html)) return html.replace(/<html(?:\s[^>]*)?>/i, (h)=>h+'<head>'+inject+'</head>');
  return inject + html;
}

const SPACE_ZOOM_KEY = 'spaceZoom.v2';
let spaceZoom = [1,1.25,1.5].includes(Number(localStorage.getItem(SPACE_ZOOM_KEY)))
  ? Number(localStorage.getItem(SPACE_ZOOM_KEY)) : 1;
// Action Spaces (Roon) ship a shell whose JS/CSS bundles live under the cvm
// route; the sandboxed srcdoc frame loads them without the account cookie
// and stays white. Prefetch those subresources through the gateway proxy
// and inline them before render. Caps keep a hostile Space bounded.
async function inlineSpaceAssets(acc:MuseAccountRecord, slug:string, html:string):Promise<string> {
  const budget = {left:24};
  const fetchAsset = async (path:string):Promise<string|null> => {
    if (budget.left-- <= 0) return null;
    try {
      const r = await spaceProxy(acc, slug, path, 'GET', '', 'application/json');
      return r.status===200 && r.text && r.text.length<=2*1024*1024 ? r.text : null;
    } catch { return null; }
  };
  const assetPath = (ref:string, base:string):string|null => {
    try {
      const u = new URL(ref, base);
      if (u.hostname !== 'muse.ai') return null;
      if (!u.pathname.startsWith(`/spaces/cvm/${slug}/`) && !u.pathname.startsWith(`/spaces/${slug}/`)
          && !u.pathname.startsWith(`/spaces/v2/${slug}/`) && !u.pathname.startsWith('/assets/')) return null;
      return u.pathname + u.search;
    } catch { return null; }
  };
  // Module bundles import relative chunks; the sandboxed frame has no
  // cookie/CORS path to them. Rewrite relative specifiers to data: URLs
  // of recursively inlined chunks (bounded depth/count/size).
  const inlineModule = async (code:string, base:string, depth:number):Promise<string> => {
    if (depth > 3) return code;
    const re = /(from\s*|import\s*\(\s*|import\s*)(["'])(\.{1,2}\/[^"']+)\2/g;
    let out = '', last = 0, m:RegExpExecArray|null;
    while ((m = re.exec(code))) {
      const path = assetPath(m[3], base);
      const chunk = path ? await fetchAsset(path) : null;
      if (!chunk) continue;
      const inner = await inlineModule(chunk, `https://muse.ai${path}`, depth+1);
      const bytes = new TextEncoder().encode(inner); let bin = '';
      for (let i=0;i<bytes.length;i+=8192) bin += String.fromCharCode(...bytes.subarray(i,i+8192));
      const b64 = btoa(bin);
      out += code.slice(last, m.index) + m[1] + m[2] + 'data:text/javascript;base64,' + b64 + m[2];
      last = m.index + m[0].length;
    }
    return out + code.slice(last);
  };
  const base = `https://muse.ai/spaces/cvm/${slug}/`;
  const refs = [...html.matchAll(/<(script|link)\b[^>]*\b(?:src|href)=["']([^"']+)["'][^>]*>/gi)].slice(0,16);
  const jobs = refs.map(async ([tag,kind,ref]) => {
    const path = assetPath(ref, base);
    if (!path) return null;
    if (kind.toLowerCase()==='link') {
      if (/rel=["']stylesheet["']/i.test(tag)) {
        const css = await fetchAsset(path);
        return css ? {tag, html:`<style>${css}</style>`} : {tag, fail:`${path} 拉取失败`};
      }
      // modulepreload often carries the real entry bundle; dropping it
      // left dynamic Spaces white. Inline it as a module script.
      if (/rel=["']modulepreload["']/i.test(tag) && /\.m?js(\?|$)/i.test(path)) {
        const code = await fetchAsset(path);
        if (!code) return {tag, fail:`${path} 拉取失败`};
        const body = await inlineModule(code, `https://muse.ai${path}`, 0);
        return {tag, html:`<script type="module">${body.replace(/<\/script/gi,'<\\/script')}</`+'script>'};
      }
      return {tag, html:''};
    }
    const code = await fetchAsset(path);
    if (!code) return {tag, fail:`${path} 拉取失败`};
    const isModule = /type=["']module["']/i.test(tag) || /^\s*(import|export)\s/m.test(code);
    const body = isModule ? await inlineModule(code, `https://muse.ai${path}`, 0) : code;
    const safe = body.replace(/<\/script/gi, '<\\/script');
    return {tag, html: isModule ? `<script type="module">${safe}</`+'script>' : `<script>${safe}</`+'script>'};
  });
  let out = html; const fails:string[] = [];
  for (const r of await Promise.all(jobs)) {
    if (!r) continue;
    if (r.html !== undefined) out = out.replace(r.tag, r.html);
    else if (r.fail) fails.push(r.fail);
  }
  // Inline module scripts importing relative chunks get the same rewrite.
  const inlineMods = [...out.matchAll(/<script\b[^>]*type=["']module["'][^>]*>([\s\S]*?)<\/script>/gi)];
  for (const [tag,code] of inlineMods) {
    if (!/from\s*["']\.|import\s*\(\s*["']\./.test(code)) continue;
    const body = await inlineModule(code, base, 0);
    out = out.replace(tag, `<script type="module">${body.replace(/<\/script/gi,'<\\/script')}</`+'script>');
  }
  if (fails.length) out = out.replace(/<head(?:\s[^>]*)?>/i, h =>
    h + `<script>window.__spaceAssetFails=${JSON.stringify(fails)};</`+'script>');
  return out;
}
// Space cache: last inlined export per account+slug, shown instantly on
// reopen while a fresh copy loads in the background for next time.
const spaceCacheKey = (accId:string, slug:string) => `spaceHtml.v6:${accId}:${slug}`;
async function readSpaceCache(key:string) {
  try {
    const html = await profileStore<string>('muse-exports',key);
    if (typeof html==='string' && html) return html;
  } catch { /* legacy fallback */ }
  try { return localStorage.getItem(key) || ''; } catch { return ''; }
}
async function writeSpaceCache(key:string, html:string) {
  if (html.includes('window.__spaceAssetFails=')) return;
  try {
    await profileStore('muse-exports',key,html);
    localStorage.removeItem(key);
  } catch {
    try { localStorage.setItem(key,html); } catch { /* storage unavailable */ }
  }
}
// Dynamic (server-backed) Spaces never rendered in the srcdoc sandbox
// (v1.8.43-45 white screen, zero data requests). They open in a native
// child WebView sharing the account profile, loading the Space UI route with
// the account login; the account chat view itself is never navigated.
const spaceDynamicKey = (accId:string, slug:string) => `spaceDynamic.v1:${accId}:${slug}`;
const isKnownDynamicSpace = (accId:string, slug:string) => {
  try { return localStorage.getItem(spaceDynamicKey(accId,slug)) === '1'; } catch { return false; }
};
const markDynamicSpace = (accId:string, slug:string) => {
  try { localStorage.setItem(spaceDynamicKey(accId,slug),'1'); } catch {}
};
let lastNativeBounds = '';
function syncSpaceNativeBounds() {
  if (modal?.kind !== 'space_view' || !modal.native) return;
  const slot = document.querySelector<HTMLElement>('.space-native-slot');
  if (!slot) return;
  const r = slot.getBoundingClientRect();
  const bounds = {x:r.x,y:r.y,w:r.width,h:r.height};
  const key = [bounds.x,bounds.y,bounds.w,bounds.h].map(n=>Math.round(n)).join(',');
  if (key === lastNativeBounds || bounds.w < 50 || bounds.h < 50) return;
  lastNativeBounds = key;
  void invoke('spaceViewBounds', bounds).catch(()=>{});
}
async function openNativeSpace(view:any) {
  Object.assign(view,{native:true,html:undefined,loading:false,error:undefined});
  lastNativeBounds = '';
  render();
  // Let the slot lay out, then hand its rect to the native view.
  await new Promise(r=>requestAnimationFrame(()=>r(null)));
  const slot = document.querySelector<HTMLElement>('.space-native-slot');
  const r = slot?.getBoundingClientRect();
  if (modal !== view) return;
  if (!r) throw new Error(`https://muse.ai${view.path}：Space 面板未就绪`);
  lastNativeBounds = [r.x,r.y,r.width,r.height].map(n=>Math.round(n)).join(',');
  try {
    await invoke('openSpaceView',{id:view.accountId,slug:view.slug,path:view.path,spaceId:view.spaceId,
      x:r.x,y:r.y,w:r.width,h:r.height,zoom:spaceZoom});
  } catch (e) {
    throw new Error(`https://muse.ai${view.path}：${e instanceof Error ? e.message : String(e)}`);
  }
  if (modal !== view) { void invoke('closeSpaceView').catch(()=>{}); return; }
  syncSpaceNativeBounds();
  if (spaceZoom !== 1) void invoke('spaceViewZoom', spaceZoom).catch(()=>{});
}
(window as any).__museSpaceViewStatus = (msg:string) => {
  if (modal?.kind !== 'space_view' || !modal.native) return;
  Object.assign(modal,{native:false,error:msg,loading:false});
  lastNativeBounds = '';
  void invoke('closeSpaceView').catch(()=>{});
  render();
};
window.addEventListener('resize', () => syncSpaceNativeBounds());
window.addEventListener('message', async (e:MessageEvent) => {
  const d:any = e.data;
  if (d && d.__spaceStorage === true) {
    if (modal?.kind !== 'space_view' || !modal.html || d.slug !== modal.slug) return;
    applySpaceStorageOp(modal.accountId, modal.slug, d);
    return;
  }
  if (d && d.__spaceOpenLink === true) {
    // Sandboxed srcdoc has an opaque origin; source identity and parent
    // userActivation are unreliable across the sandbox boundary in WebView2,
    // so accept while a static space_view modal is open.
    if (modal?.kind !== 'space_view' || !modal.html) return;
    const url = String(d.url||'');
    if (/^https?:\/\/[^\s]+$/i.test(url) && url.length<=2048)
      void api.openExternalUrl(url).then((ok:any)=>showToast(ok===false?'打开链接失败':'已在浏览器打开链接',ok===false))
        .catch(()=>showToast('打开链接失败',true));
    return;
  }
  // cvm bundle tunnel: dynamic Spaces announce bundle:ready and wait for
  // a MessagePort; http.req over the port is the Space's data channel
  // (./actions etc). Serve it through the same gateway spaceProxy.
  if (d && d.type === 'bundle:ready') {
    if (modal?.kind !== 'space_view') return;
    const frame = document.querySelector<HTMLIFrameElement>('.space-frame');
    // Sandboxed srcdoc source identity differs in WebView2 (same reason
    // the link handler accepts while a space_view modal is open); a
    // strict e.source check silently dropped every bundle:ready.
    if (!frame?.contentWindow) return;
    const slug = modal.slug, accId = (modal as any).accountId;
    const channel = new MessageChannel();
    channel.port1.onmessage = async (pe:MessageEvent) => {
      const m:any = pe.data;
      if (!m || typeof m !== 'object') return;
      if (m.type === 'ws.open') { channel.port1.postMessage({type:'ws.error',id:m.id,error:{message:'ws not supported in Muse Space'}}); return; }
      if (m.type !== 'http.req') return;
      const reply = (status:number,text:string,ct='application/json') => {
        const bytes = new TextEncoder().encode(text); let bin='';
        for (let i=0;i<bytes.length;i+=8192) bin += String.fromCharCode(...bytes.subarray(i,i+8192));
        channel.port1.postMessage({type:'http.res',id:m.id,status,headers:[['content-type',ct]],bodyB64:btoa(bin)});
      };
      try {
        const acc = snapshot?.accounts.find(a=>a.id===accId);
        if (!acc) throw new Error('账号不存在');
        const rel = String(m.path||'').replace(/^\/+/, '');
        if (rel.includes('..') || rel.length>1024) throw new Error('path invalid');
        const headers = Array.isArray(m.headers) ? m.headers : [];
        const ct = String(headers.find((h:any)=>String(h?.[0]).toLowerCase()==='content-type')?.[1]||'application/json');
        let body = '';
        if (m.bodyB64) { const bin = atob(String(m.bodyB64)); const bytes = Uint8Array.from(bin,c=>c.charCodeAt(0)); body = new TextDecoder().decode(bytes); }
        const r = await spaceProxy(acc, slug, '/spaces/cvm/'+slug+'/'+rel,
          String(m.method||'GET').toUpperCase(), body, ct);
        reply(r.status, r.text);
      } catch (err) {
        reply(502, JSON.stringify({error:String(err instanceof Error?err.message:err)}));
      }
    };
    frame.contentWindow.postMessage({type:'bundle:init-port'}, '*', [channel.port2]);
    return;
  }
  if (!d || d.__spaceProxy !== true) return;
  const frame = document.querySelector<HTMLIFrameElement>('.space-frame');
  if (!frame?.contentWindow) return;
  const reply = (status:number,text:string) =>
    frame.contentWindow?.postMessage({__spaceProxyReply:true,id:d.id,status,text},'*');
  try {
    if (modal?.kind !== 'space_view' || d.slug !== modal.slug) throw new Error('slug mismatch');
    const acc = snapshot?.accounts.find(a=>a.id===(modal as any).accountId);
    if (!acc) throw new Error('账号不存在');
    const r = await spaceProxy(acc, d.slug, String(d.path||''), String(d.method||'GET'),
      String(d.body||''), String(d.contentType||'application/json'));
    reply(r.status, r.text);
  } catch (err) {
    reply(502, JSON.stringify({error:String(err instanceof Error?err.message:err)}));
  }
});
const fourWay = createFourWay(render,notify,()=>snapshot?.accounts ?? []);
const unread = new Map<string,number>();
// Protocol notification poll: session-list updated stamps per account.
// First poll is a silent baseline; later bumps on a non-active account
// raise the card badge + Windows notice. Selecting the account clears it.
const notifyBaseline = new Map<string,Map<string,number>>();
function paintUnread(id:string) {
  const n = unread.get(id)||0;
  for (const badge of document.querySelectorAll<HTMLElement>('[data-unread-id]')) {
    if (badge.dataset.unreadId===id) badge.textContent=n?String(n):'';
  }
}
async function checkUnread() {
  const state = snapshot;
  if (state) {
    if (state.activeAccountId && unread.get(state.activeAccountId)) {
      unread.set(state.activeAccountId,0); paintUnread(state.activeAccountId);
    }
    for (const a of state.accounts) {
      if (!state.warmAccountIds.includes(a.id) || a.authState==='logged_out') continue;
      try {
        const sessions = await fetchNotifySessions(a);
        if (!sessions.length) continue;
        const prev = notifyBaseline.get(a.id);
        const next = new Map(sessions.map(s=>[s.id,s.updated]));
        notifyBaseline.set(a.id,next);
        if (!prev) continue; // baseline, never notify for old messages
        const serverUnread = sessions.reduce((sum,s)=>sum+(s.unread||0),0);
        const bumped = sessions.filter(s=>s.updated>0 && s.updated>(prev.get(s.id)??0));
        if (a.id===snapshot?.activeAccountId) { unread.set(a.id,0); paintUnread(a.id); continue; }
        if (serverUnread>(unread.get(a.id)||0) && bumped.length) {
          notify(`Muse · ${a.alias} 有 ${serverUnread} 条未读`);
          unread.set(a.id,serverUnread); paintUnread(a.id);
        } else if (!serverUnread && bumped.length && Date.now()-(lastNotifyAt.get(a.id)||0)>95000) {
          const n=(unread.get(a.id)||0)+bumped.length;
          unread.set(a.id,n); paintUnread(a.id);
          notify(`Muse · ${a.alias} 新消息${bumped[0].title?'：'+bumped[0].title:''}`);
        }
      } catch { /* VM asleep or protocol mismatch; retry next cycle. */ }
    }
  }
  setTimeout(checkUnread,90000);
}
// Realtime drain: local IPC only, events pushed by each account's
// chat.subscribe stream. Badge/notice immediately; checkUnread poll
// remains reconciliation + fallback when a stream is down.
const lastNotifyAt = new Map<string,number>();
async function drainNotify() {
  const state = snapshot;
  if (state) for (const a of state.accounts) {
    if (!state.warmAccountIds.includes(a.id) || a.authState==='logged_out') continue;
    try {
      const r:any = await invoke('museHistory',{id:a.id,action:'notifySubscribe'});
      const events = Array.isArray(r?.events) ? r.events : [];
      if (!events.length || a.id===snapshot?.activeAccountId) continue;
      unread.set(a.id,(unread.get(a.id)||0)+events.length); paintUnread(a.id);
      const now = Date.now();
      if (now-(lastNotifyAt.get(a.id)||0) > 10000) {
        lastNotifyAt.set(a.id,now);
        notify(`Muse · ${a.alias} 新消息${events[events.length-1].title?'：'+events[events.length-1].title:''}`);
      }
    } catch { /* stream down; 90s poll covers it */ }
  }
  setTimeout(drainNotify,8000);
}
// New-mail watch: gateway mailbox poll every 10 minutes per warm account
// sequential. Silent baseline first; a thread key never seen before
// raises the card badge + Windows notice.
// Mailbox cache: panel opens on last known threads instantly, refresh
// in background; no empty-shell flash, no 4s gateway wait.
const mailCacheKey=(id:string)=>'mailbox.v1:'+id;
function readMailCache(id:string){ try{ const r=JSON.parse(localStorage.getItem(mailCacheKey(id))||'null');
  return r&&Array.isArray(r.threads)?r:null; }catch{ return null; } }
function writeMailCache(id:string,box:{address:string;threads:unknown[]}){ try{
  localStorage.setItem(mailCacheKey(id),JSON.stringify({address:box.address,threads:box.threads.slice(0,50)})); }catch{} }
const mailBaseline = new Map<string,Set<string>>();
async function checkMail() {
  const state = snapshot;
  if (state) for (const a of state.accounts) {
    if (!state.warmAccountIds.includes(a.id) || a.authState==='logged_out') continue;
    try {
      const box = await fetchMailbox(a); writeMailCache(a.id,box);
      const keys = new Set(box.threads.map(t=>t.subject+'|'+t.date+'|'+t.count));
      const prev = mailBaseline.get(a.id);
      mailBaseline.set(a.id,keys);
      if (!prev) continue;
      const fresh = box.threads.filter(t=>!prev.has(t.subject+'|'+t.date+'|'+t.count));
      if (fresh.length && a.id!==snapshot?.activeAccountId) {
        unread.set(a.id,(unread.get(a.id)||0)+fresh.length); paintUnread(a.id);
        notify(`Muse 邮箱 · ${a.alias} 新邮件：${fresh[0].subject}`);
      }
    } catch { /* mailbox not set up or VM asleep; retry next cycle */ }
  }
  setTimeout(checkMail,600000);
}
const api: MuseDesktopApi = createNativeMuseApi();
let snapshot: ManagerSnapshot | null = null;
let localToast: { text: string; isError: boolean } | null = null;
let dismissedSnapshotNotice: string | null = null;
let toastTimer: number | null = null;

// Local UI state
let sidebarCollapsed = false;
const universal = createSearch(esc, render);
let accountSearch = "";
let selectedAccountTag = "";
let skillsTab: "skills" | "plugins" | "sync_hub" = "skills";
let skillSearch = "";
let languagePref: LanguageMode = loadLanguagePref();
const CAP_STORAGE_KEY = "muse_shared_capabilities_v1";
let sharedCapabilities: SharedCapabilityItem[] = (() => {
  try {
    const raw = localStorage.getItem(CAP_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // ignore
  }
  return [];
})();
let capSourceAccountId = "";
let capTargetAccountId = "";
let capabilitySourceDirInput: string | null = null;
let localCapBusyKey: string | null = null;
let capPasteOpen = false;
let capPasteText = "";
let miniMode = false;
let groupIsolateMemory = (() => {
  try { return localStorage.getItem("muse_group_isolate_mem_v1") === "1"; } catch { return false; }
})();
let dynamicAvatarAccent = (() => {
  try { return localStorage.getItem("muse_dynamic_accent_v1") === "1"; } catch { return false; }
})();
let privacyPin = (() => {
  try { return localStorage.getItem("muse_privacy_pin_v1") || ""; } catch { return ""; }
})();
let appLocked = Boolean(privacyPin);
let lockError = "";
let lastAccentAvatarKey = "";

function applyDynamicAvatarAccent(): void {
  const root = document.documentElement;
  if (!dynamicAvatarAccent || !snapshot) {
    if (lastAccentAvatarKey) {
      root.style.removeProperty("--primary");
      root.style.removeProperty("--primary-soft");
      lastAccentAvatarKey = "";
    }
    return;
  }
  const acc = snapshot.accounts.find((a) => a.id === snapshot?.activeAccountId);
  const src = acc?.avatarUrl || "";
  if (!src) {
    root.style.removeProperty("--primary");
    root.style.removeProperty("--primary-soft");
    lastAccentAvatarKey = "";
    return;
  }
  if (src === lastAccentAvatarKey) return;
  lastAccentAvatarKey = src;
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.onload = () => {
    try {
      const c = document.createElement("canvas");
      c.width = 16;
      c.height = 16;
      const ctx = c.getContext("2d");
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, 16, 16);
      const data = ctx.getImageData(0, 0, 16, 16).data;
      let rSum = 0, gSum = 0, bSum = 0, count = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 128) continue;
        const r = data[i], g = data[i + 1], b = data[i + 2];
        const max = Math.max(r, g, b), min = Math.min(r, g, b);
        if (max - min < 22 || max < 40 || min > 225) continue;
        rSum += r; gSum += g; bSum += b; count += 1;
      }
      if (count < 4) return;
      const r = Math.max(24, Math.min(205, Math.round(rSum / count)));
      const g = Math.max(24, Math.min(185, Math.round(gSum / count)));
      const b = Math.max(24, Math.min(215, Math.round(bSum / count)));
      root.style.setProperty("--primary", `rgb(${r}, ${g}, ${b})`);
      root.style.setProperty("--primary-soft", `rgba(${r}, ${g}, ${b}, 0.12)`);
    } catch {
      // ignore cross-origin canvas taint
    }
  };
  img.src = src;
}

function bi(zh: string, en: string): string {
  return resolveLang(languagePref) === "en-US" ? en : zh;
}

function saveSharedCapabilities(): void {
  try {
    localStorage.setItem(CAP_STORAGE_KEY, JSON.stringify(sharedCapabilities));
  } catch {
    // ignore
  }
}

function mergeSharedCapabilities(incoming: SharedCapabilityItem[]): number {
  let addedOrUpdated = 0;
  for (const item of incoming) {
    const idx = sharedCapabilities.findIndex(
      (x) => x.kind === item.kind && x.name.toLowerCase() === item.name.toLowerCase()
    );
    if (idx >= 0) {
      const prev = sharedCapabilities[idx];
      const mergedSynced = Array.from(new Set([...prev.syncedAccountIds, ...item.syncedAccountIds]));
      sharedCapabilities[idx] = { ...prev, ...item, id: prev.id, syncedAccountIds: mergedSynced };
    } else {
      sharedCapabilities.unshift(item);
    }
    addedOrUpdated += 1;
  }
  saveSharedCapabilities();
  return addedOrUpdated;
}
let selectedGroupTargets: MemberKey[] = [];
let selectedAutoChannels: MemberKind[] = [];
let groupDraftInput = "";
// Retain the logical request across an IPC failure, not across confirmed sends.
const pendingGroupSends = new Map<string, string>();
let syncPassphrase = "";

const AVATAR_GRADIENTS = [
  "linear-gradient(135deg, #0058d6, #2589ff)",
  "linear-gradient(135deg, #0284c7, #06b6d4)",
  "linear-gradient(135deg, #059669, #10b981)",
  "linear-gradient(135deg, #d97706, #f59e0b)",
  "linear-gradient(135deg, #4f46e5, #6366f1)",
  "linear-gradient(135deg, #0f766e, #0284c7)",
];

function avatarGradientFor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return AVATAR_GRADIENTS[hash % AVATAR_GRADIENTS.length];
}

/** Preset account color (e.g. seeded Muse accounts); null keeps legacy look. */
const ACCOUNT_COLORS: Record<string,string> = {
  小咪头: "#c96f4a", 小小咪头: "#7d8c5c", 咪头子: "#5b7fa6", 阿哒哒: "#b56576", 阿哒: "#7d6ba8",
};
function accountColor(acc: MuseAccountRecord): string | null {
  return sanitizeAccountColor(acc.color) || sanitizeAccountColor(ACCOUNT_COLORS[acc.alias]);
}

function avatarStyleFor(acc: MuseAccountRecord): string {
  const color = accountColor(acc);
  if (acc.avatarUrl) return "";
  if (color && color.length === 7) {
    const [r,g,b] = [1,3,5].map(i => (parseInt(color.slice(i,i+2),16)/255));
    const linear = (v:number) => v <= .04045 ? v/12.92 : ((v+.055)/1.055)**2.4;
    const luminance = .2126*linear(r) + .7152*linear(g) + .0722*linear(b);
    return `background:${color};color:${luminance > .179 ? '#000' : '#fff'}`;
  }
  return `background:${color || avatarGradientFor(acc.id || acc.alias)}`;
}

function resetSuffix(d:MuseAccountRecord['quotaDetail']) {
  const days = Math.ceil(((d?.freeResetMs || 0)-Date.now())/86400000);
  const format = (n:number) => `  Reset in ${n} ${n===1 ? "day" : "days"}`;
  if (days>0) return format(days);
  if (!d || d.freeResetMs || !/\bfree\b|免费/i.test(d.planLabel)) return '';
  const match = d.planSubtext?.match(/(?:resets? in\s*|还有)?(\d+)\s*(?:days?\b|天后重置)/i);
  return match ? format(Number(match[1])) : '';
}

type ModalState =
  | null
  | { kind: "account_type" }
  | { kind: "confirm"; message: string; accept: () => Promise<unknown>; clearContext?: () => Promise<unknown> }
  | {
      kind: "account";
      editingId: string | null;
      color?: string;
      alias: string;
      email: string;
      note: string;
      tags: string;
      proxyUrl: string;
      chromeProfile: string;
      timezone: string;
      cookieText: string;
      proxyTestMsg: string;
    }
  | {
      kind: "group";
      editingId: string | null;
      name: string;
      members: MemberKey[];
    }
  | {
      kind: "external_agents";
      manage: boolean;
      groupDraft?: Extract<ModalState, {kind:"group"}>;
      editingId: string | null;
      agentKind: ExternalAgentKind;
      name: string;
      baseUrl: string;
      model: string;
      command: string;
      args: string;
      workdir: string;
    }
  | {
      kind: "group_knowledge";
      groupId: string;
      tab: "context" | "skills" | "roles";
      sharedContext: string;
      sharedSkills: GroupSharedSkill[];
      memberRoles: Record<string, string>;
    }
  | {
      kind: "skill_editor";
      editingId: string | null;
      name: string;
      slug: string;
      description: string;
      category: string;
      scope: SkillScope;
      content: string;
    }
  | {
      kind: "plugin_install";
      rawJson: string;
    }
  | {
      kind: "plugin_config";
      pluginId: string;
      customCss: string;
      extraDanger: string;
      cooldownMs: number;
      intervalMins: number;
    }
  | {
      kind: "update";
    }
  | {
      kind: "downloads";
    }
  | {
      kind: "tasks";
      items: BoardItem[];
      spaces?:boolean;
      warnings?:string[];
    }
  | {
      kind: "space_view";
      title: string;
      accountId: string;
      path: string;
      slug: string;
      html?: string;
      native?: boolean;
      error?: string;
      loading?: boolean;
    }
  | {
      kind: "mail_view";
      accountId: string;
      alias: string;
      loading?: boolean;
      error?: string;
      address?: string;
      threads?: {id:string;subject:string;from:string;date:string;count:number;snippet:string}[];
      detail?: {subject:string;messages:{from:string;to:string;subject:string;date:string;body:string}[]};
      detailLoading?: boolean;
      detailError?: string;
    }
  | {
      kind: "command_palette";
      query: string;
    }
  | {
      kind: "pin_setup";
      pin1: string;
      pin2: string;
      error: string;
    };


let modal: ModalState = null;
let modalNeedsAnim = false;
const DISMISSED_UPDATE_KEY = "muse_dismissed_update_ver_v1";
let autoPromptedUpdateVer: string | null = null;

function getDismissedUpdateVersion(): string {
  try {
    return localStorage.getItem(DISMISSED_UPDATE_KEY) || "";
  } catch {
    return "";
  }
}

function rememberDismissedUpdateVersion(ver?: string | null): void {
  if (!ver) return;
  try {
    localStorage.setItem(DISMISSED_UPDATE_KEY, ver);
  } catch {
    // ignore
  }
}

function maybeAutoPromptUpdate(snap: ManagerSnapshot | null): void {
  const upd = snap?.updateState;
  if (!upd?.hasUpdate || !upd.latestVersion || upd.status !== "available") return;
  if (modal !== null) return;
  const ver = upd.latestVersion;
  if (autoPromptedUpdateVer === ver || getDismissedUpdateVersion() === ver) return;
  autoPromptedUpdateVer = ver;
  void openModal({ kind: "update" });
}

function esc(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function showToast(text: string, isError = false): void {
  localToast = { text, isError };
  // render() early-returns while a Space frame is live, which hid the
  // link-opened toast; paint a fixed toast directly in that state.
  if (modal?.kind === 'space_view' && document.querySelector('.space-frame')) {
    let el = document.getElementById('space-toast');
    if (!el) { el = document.createElement('div'); el.id = 'space-toast';
      el.style.cssText = 'position:fixed;left:50%;bottom:84px;transform:translateX(-50%);z-index:99999;'+
        'background:#1a1a1a;color:#f5f5f5;border:1px solid #404040;border-radius:8px;padding:10px 14px;font:13px system-ui';
      document.body.appendChild(el); }
    el.textContent = text;
    setTimeout(()=>el?.remove(), 3500);
  }
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    localToast = null;
    render();
  }, 4500);
  render();
}

function applyTheme(): void {
  if (snapshot?.platform) {
    document.documentElement.dataset.platform = snapshot.platform;
  }
  const mode = snapshot?.settings.theme ?? "dark";
  const prefersDark = window.matchMedia?.("(prefers-color-scheme: dark)").matches;
  const resolved = mode === "system" ? (prefersDark ? "dark" : "light") : mode;
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.colorScheme = resolved;
}

async function openModal(next: ModalState): Promise<void> {
  // Hide before changing modal state; only validated native views can park.
  if (modal?.kind === 'space_view' && modal.native && next !== modal) {
    lastNativeBounds = '';
    await invoke('closeSpaceView',{park:true}).catch(()=>{});
  }
  modalNeedsAnim = Boolean(next) && (!modal || modal.kind !== next?.kind);
  modal = next;
  await api.setModalOpen(Boolean(next));
  render();
}

function confirmAction(message: string, accept: () => Promise<unknown>, clearContext?: () => Promise<unknown>): void {
  void openModal({ kind: "confirm", message, accept, clearContext });
}

async function toggleSidebar(): Promise<void> {
  sidebarCollapsed = !sidebarCollapsed;
  await api.setSidebarCollapsed(sidebarCollapsed);
  render();
}

async function runAction<T>(fn: () => Promise<T>, successMsg?: string): Promise<T | null> {
  try {
    const res = await fn();
    if (successMsg) showToast(successMsg, false);
    return res;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    showToast(msg.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, ""), true);
    return null;
  }
}

function memberId(k: MemberKey): string {
  return `${k.kind}:${k.id}`;
}

function resolveMemberName(k: MemberKey): string {
  if (!snapshot) return k.id;
  if (k.kind === "muse") {
    return snapshot.accounts.find((a) => a.id === k.id)?.alias || "已删除 Muse 账号";
  }
  return snapshot.externalAgents.find((e) => e.id === k.id)?.name || "外部 Agent";
}

function getActiveGroup(): GroupChatRecord | null {
  if (!snapshot || !snapshot.activeGroupId) return null;
  return snapshot.groupChats.find((g) => g.id === snapshot!.activeGroupId) || null;
}

function getActiveAccount(): MuseAccountRecord | null {
  if (!snapshot || !snapshot.activeAccountId) return null;
  return snapshot.accounts.find((a) => a.id === snapshot!.activeAccountId) || null;
}

function formatBytes(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return "";
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDownloadSize(bytes?: number | null): string {
  const n = Number(bytes || 0);
  if (!Number.isFinite(n) || n <= 0) return "0 KB";
  if (n >= 1024 * 1024 * 1024) return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

function summarizeDownloads(items: DownloadItemRecord[] | undefined) {
  const list = items || [];
  const active = list.filter((d) => d.status === "downloading");
  const done = list.filter((d) => d.status === "done");
  const received = active.reduce((acc, d) => acc + Math.max(0, d.receivedBytes || 0), 0);
  const total = active.reduce((acc, d) => acc + Math.max(0, d.totalBytes || 0), 0);
  const hasKnownTotal = active.length > 0 && active.every((d) => (d.totalBytes || 0) > 0) && total > 0;
  const pct = hasKnownTotal ? Math.max(2, Math.min(100, (received / total) * 100)) : 0;
  const metaText = hasKnownTotal
    ? `${formatDownloadSize(received)} / ${formatDownloadSize(total)}`
    : received > 0
      ? `${formatDownloadSize(received)}`
      : "准备中…";
  return { list, active, done, received, total, hasKnownTotal, pct, metaText };
}

function renderSidebarDownloadPill(): string {
  const summary = summarizeDownloads(snapshot?.downloads);
  if (summary.active.length > 0) {
    const label = `${summary.active.length} 个文件`;
    return `
      <button class="dl-pill" id="btn-open-downloads-modal" title="查看下载进度与文件">
        <span class="dl-pill-count">${esc(label)}</span>
        <span class="dl-pill-meta" data-dl-pill-meta="1">${esc(summary.metaText)}</span>
        <span class="dl-pill-chev" aria-hidden="true">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
        </span>
        <span class="dl-pill-track">
          <span class="dl-pill-fill ${summary.hasKnownTotal ? "" : "indeterminate"}" data-dl-pill-bar="1" style="width:${summary.hasKnownTotal ? summary.pct.toFixed(1) : "38"}%"></span>
        </span>
      </button>
    `;
  }
  if (summary.done.length > 0) {
    const latest = summary.done[0];
    return `
      <button class="dl-pill done" id="btn-open-downloads-modal" title="查看最近下载的文件">
        <span class="dl-pill-dot"></span>
        <span class="dl-pill-count">已保存 ${summary.done.length} 个</span>
        <span class="dl-pill-meta">${esc(latest.filename)}</span>
        <span class="dl-pill-chev" aria-hidden="true">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
        </span>
        <span class="dl-pill-track">
          <span class="dl-pill-fill done" style="width:100%"></span>
        </span>
      </button>
    `;
  }
  return "";
}

function sectionHasSidebar(sec: AppSection): boolean {
  return sec === "accounts" || sec === "groups" || sec === "skills_plugins";
}

// ------------------------------------------------------------------ Unified Top Bar

function renderTopBar(): string {
  if (!snapshot) return "";
  if (miniMode) {
    const chips = snapshot.accounts
      .map((acc) => {
        const active = acc.id === snapshot?.activeAccountId;
        const avHtml = acc.avatarUrl
          ? `<img src="${esc(acc.avatarUrl)}" alt="" />`
          : esc((acc.alias || "M").slice(0, 1).toUpperCase());
        return `
          <button class="mini-acc-chip ${active ? "active" : ""}" data-mini-select-acc="${esc(acc.id)}" data-no-drag="1" title="${esc(acc.alias)}">
            <span class="mini-acc-av" style="${avatarStyleFor(acc)}">${avHtml}</span>
            <span>${esc(acc.alias.slice(0, 10))}</span>
          </button>
        `;
      })
      .join("");
    return `
      <header class="topbar mini-topbar" data-window-drag="1">
        <div class="topbar-left" style="gap:6px;flex:1;min-width:0">
          <div class="mini-acc-rail" data-no-drag="1">${chips}</div>
        </div>
        <div class="topbar-right" style="gap:4px">
          <button class="top-icon-btn" id="btn-toggle-mini-mode" data-no-drag="1" title="${t("miniExpand", languagePref)} (⌘M)">${ICO.layout}</button>
        </div>
      </header>
    `;
  }
  const sec = snapshot.activeSection;
  const isDark = document.documentElement.dataset.theme === "dark";
  const hasSidebar = sectionHasSidebar(sec);
  const upd = snapshot.updateState;

  let updateBtnHtml = "";
  if (upd?.status === "downloading" || upd?.status === "installing") {
    const pct = Math.round((upd.progress || 0) * 100);
    updateBtnHtml = `<button class="update-pill" id="btn-open-update-modal" data-no-drag="1">${ICO.download} ${t("updating", languagePref)} ${pct}%</button>`;
  } else if (upd?.hasUpdate && upd.latestVersion) {
    updateBtnHtml = `<button class="update-pill pulse" id="btn-open-update-modal" data-no-drag="1" title="${bi("发现新版本，点击查看并自动更新", "New version available")}">${ICO.sparkles} ${t("updatePrefix", languagePref)} v${esc(upd.latestVersion)}</button>`;
  }

  let primaryCta = `<button class="btn sm primary" id="btn-top-primary-cta" data-no-drag="1">${ICO.plus} ${t("addAccount", languagePref)}</button>`;
  if (sec === "groups") {
    primaryCta = `<button class="btn sm primary" id="btn-top-primary-cta" data-no-drag="1">${ICO.plus} ${t("newGroup", languagePref)}</button>`;
  } else if (sec === "skills_plugins") {
    primaryCta =
      skillsTab === "skills"
        ? `<button class="btn sm primary" id="btn-top-primary-cta" data-no-drag="1">${ICO.plus} ${t("newSkill", languagePref)}</button>`
        : skillsTab === "plugins"
          ? `<button class="btn sm primary" id="btn-top-primary-cta" data-no-drag="1">${ICO.plus} ${t("installPlugin", languagePref)}</button>`
          : `<button class="btn sm primary" id="btn-top-primary-cta" data-no-drag="1">${ICO.refresh} ${bi("盘点当前账号", "Audit Active Account")}</button>`;
  } else if (sec === "sync" || sec === "settings") {
    primaryCta = `<button class="btn sm" id="btn-back-workspace" data-no-drag="1">${t("backWorkspace", languagePref)}</button>`;
  }

  const pendingAuthIds = new Set(
    (snapshot.accountBotStates || []).filter((b) => b.status === "needs_auth").map((b) => b.accountId)
  );
  const pendingAuthCount = snapshot.accounts.filter((a) => pendingAuthIds.has(a.id)).length;

  return `
    <header class="topbar" data-window-drag="1">
      <div class="topbar-left">
        ${
          hasSidebar
            ? `<button class="top-icon-btn ${sidebarCollapsed ? "" : "active"} ${sidebarCollapsed && pendingAuthCount > 0 ? "has-alert-dot" : ""}" id="btn-toggle-sidebar" data-no-drag="1" title="${pendingAuthCount > 0 ? `有 ${pendingAuthCount} 个账号等待确认，展开侧栏查看` : "展开 / 收起侧栏 (⌘\\)"}">${ICO.sidebar}</button>`
            : ""
        }
        <div class="brand-pill">
          <div class="brand-mark">${BRAND_LOGO_SVG}</div>
          <span class="brand-name">Muse Space</span>
        </div>
      </div>

      <nav class="topbar-nav" data-no-drag="1">
        <button class="nav-pill ${sec === "accounts" ? "active" : ""}" data-nav="accounts">
          ${ICO.layers}
          <span>${t("navAccounts", languagePref)}</span>
          ${
            pendingAuthCount > 0
              ? `<span class="nav-alert-pill" title="${bi(`${pendingAuthCount} 个账号等待确认/批准`, `${pendingAuthCount} account(s) awaiting approval`)}">${t("pendingApprovalCount", languagePref)} ${pendingAuthCount}</span>`
              : snapshot.accounts.length > 0
                ? `<span class="nav-count">${snapshot.accounts.length}</span>`
                : ""
          }
        </button>
        <button class="nav-pill ${sec === "groups" ? "active" : ""}" data-nav="groups">
          ${ICO.groups}
          <span>${t("navGroups", languagePref)}</span>
          ${snapshot.groupChats.length > 0 ? `<span class="nav-count">${snapshot.groupChats.length}</span>` : ""}
        </button>
        <button class="nav-pill ${sec === "skills_plugins" ? "active" : ""}" data-nav="skills_plugins">
          ${ICO.puzzle}
          <span>${t("navSkills", languagePref)}</span>
        </button>
        ${isWinPlatform()?`<button class="nav-pill" id="btn-spaces">${ICO.layers}<span>Spaces</span></button>`:''}
        <button class="nav-pill" id="btn-open-tasks-modal" title="${t("tasksTitle", languagePref)}">${ICO.calendar}<span>${t("tasksTitle", languagePref)}</span></button>
      </nav>

      <div class="topbar-right">
        ${updateBtnHtml}
        <button class="top-icon-btn" id="btn-toggle-mini-mode" data-no-drag="1" title="${t("miniModeTitle", languagePref)}">${ICO.miniWin}</button>
        ${privacyPin ? `<button class="top-icon-btn" id="btn-lock-now" data-no-drag="1" title="${t("settingsPinLockNow", languagePref)}">${ICO.lock}</button>` : ""}
        <button class="top-icon-btn ${sec === "sync" ? "active" : ""}" data-nav="sync" data-no-drag="1" title="加密备份与 WebDAV 同步">${ICO.sync}</button>
        <button class="top-icon-btn ${sec === "settings" ? "active" : ""}" data-nav="settings" data-no-drag="1" title="偏好设置与检查更新">${ICO.settings}</button>
        <button class="top-icon-btn" id="btn-toggle-theme" data-no-drag="1" title="切换深浅色主题">${isDark ? ICO.sun : ICO.moon}</button>
        <div class="top-divider"></div>
        ${primaryCta}
      </div>
    </header>
  `;
}

// ------------------------------------------------------------------ Sidebar

// Defer snapshot redraws between press and click (replacing the card loses click).
let pressingCard = false;
let pendingCardRender = false;
function releaseCard() {
  pressingCard = false;
  if (pendingCardRender) {
    pendingCardRender = false;
    setTimeout(render,0);
  }
}
window.addEventListener('pointerup',releaseCard,true);
window.addEventListener('pointercancel',releaseCard,true);
window.addEventListener('blur',releaseCard);
let draggedAccountId: string | null = null;

function renderAccountCard(acc: MuseAccountRecord, idx: number): string {
  if (!snapshot) return "";
  const isActive = snapshot.activeAccountId === acc.id;
  const isWarm = snapshot.warmAccountIds.includes(acc.id);
  const isSyncing = (snapshot.syncingAccountIds || []).includes(acc.id);
  const pageErr = snapshot.accountErrors.find((e) => e.accountId === acc.id);
  const botState = (snapshot.accountBotStates || []).find((b) => b.accountId === acc.id)?.status || "idle";
  const badge = `<b class="unread-count" data-unread-id="${esc(acc.id)}">${unread.get(acc.id)||""}</b>`;
  const initial = (acc.alias || "M").slice(0, 1).toUpperCase();
  const splitPaneCount = snapshot.splitPaneCount === 3 ? 3 : 2;
  const isSplitSecond = Boolean(
    snapshot.splitViewEnabled && snapshot.splitSecondAccountId === acc.id && !isActive
  );
  const isSplitThird = Boolean(
    snapshot.splitViewEnabled &&
      splitPaneCount === 3 &&
      snapshot.splitThirdAccountId === acc.id &&
      !isActive &&
      !isSplitSecond
  );
  const splitBadgeText = !snapshot.splitViewEnabled
    ? ""
    : isActive
      ? t("splitLeftBadge", languagePref)
      : isSplitThird
        ? t("splitRightBadge", languagePref)
        : isSplitSecond
          ? splitPaneCount === 3
            ? t("splitMiddleBadge", languagePref)
            : t("splitRightBadge", languagePref)
          : "";
  const splitBadge = splitBadgeText
    ? `<span class="badge split-second-badge">${ICO.splitView} ${splitBadgeText}</span>`
    : "";

  let quotaHtml = "";
  if (acc.quotaDetail) {
    const d = acc.quotaDetail;
    const pct = d.planUsedPercent ?? 0;
    const fillCls = pct >= 95 ? "danger" : pct >= 80 ? "warn" : "";
    const extraPct = typeof d.extraUsedPercent === "number" ? d.extraUsedPercent : null;
    const extraFillCls = extraPct !== null ? (extraPct >= 95 ? "danger" : extraPct >= 80 ? "warn" : "") : "";
    quotaHtml = `
      <div class="quota-box">
        <div class="quota-row plan-quota">
          <span>${esc(d.planLabel)}</span>
          <strong>${esc(d.planValue + (d.planValue.includes('%') ? resetSuffix(d) : ''))}</strong>
        </div>
        ${
          typeof d.planUsedPercent === "number"
            ? `<div class="quota-bar"><div class="quota-fill ${fillCls}" style="width:${pct}%"></div></div>`
            : ""
        }
        ${d.planSubtext ? `<div class="quota-row"><span style="color:var(--text-muted)">${esc(d.planSubtext)}</span></div>` : ""}
        ${
          d.extraLabel
            ? `<div class="quota-row" style="margin-top:2px;padding-top:4px;border-top:1px dashed var(--border)">
                <span>${esc(d.extraLabel)}</span>
                <strong>${esc(d.extraValue || "")}</strong>
              </div>
              ${extraPct !== null ? `<div class="quota-bar"><div class="quota-fill ${extraFillCls}" style="width:${extraPct}%"></div></div>` : ""}`
            : ""
        }
      </div>
    `;
  } else if (acc.quotaText && acc.quotaText !== "正在同步额度…") {
    quotaHtml = `<div class="quota-box"><div class="quota-row"><span>额度</span><strong>${esc(acc.quotaText)}</strong></div></div>`;
  } else if (isSyncing && acc.authState !== "logged_out") {
    quotaHtml = `<div class="quota-box"><div class="quota-row"><span style="color:var(--text-muted)">正在同步额度与状态…</span></div><div class="quota-bar"><div class="quota-fill syncing" style="width:45%"></div></div></div>`;
  }

  // Active and split-view pane accounts are expanded so every pane exposes the same actions;
  // other prewarmed background accounts stay cleanly collapsed.
  const isExpanded = isActive || isSplitSecond || isSplitThird;
  const subText =
    acc.email ||
    acc.note ||
    (acc.authState === "authenticated"
      ? isSyncing
        ? "已登录 · 正在同步邮箱与额度…"
        : "已登录（点邮箱图标识别）"
      : "待登录");

  if (!isExpanded) {
    let compactBarPct: number | null = null;
    let compactBarCls = "";
    let compactQuotaLabel = "";
    if (acc.authState === "logged_out") {
      compactQuotaLabel = "未登录";
    } else if (pageErr) {
      compactQuotaLabel = "状态异常";
    } else if (acc.quotaDetail) {
      const d = acc.quotaDetail;
      const pPct = typeof d.planUsedPercent === "number" ? d.planUsedPercent : null;
      const ePct = typeof d.extraUsedPercent === "number" ? d.extraUsedPercent : null;
      if (pPct !== null && pPct >= 100 && ePct !== null) {
        compactBarPct = ePct;
        compactBarCls = ePct >= 95 ? "danger" : ePct >= 80 ? "warn" : "";
        compactQuotaLabel = `基础已满  额外 ${ePct}%`;
      } else if (pPct !== null) {
        compactBarPct = pPct;
        compactBarCls = pPct >= 95 ? "danger" : pPct >= 80 ? "warn" : "";
        compactQuotaLabel = `${d.planLabel} ${pPct}%${resetSuffix(d)}`;
      } else {
        compactQuotaLabel = d.planValue || d.planLabel;
      }
    } else if (isSyncing) {
      compactQuotaLabel = "同步额度中…";
    } else if (acc.quotaText && acc.quotaText !== "正在同步额度…") {
      compactQuotaLabel = acc.quotaText;
    } else {
      compactQuotaLabel = acc.email || "点击切换";
    }

    const needsAuth = botState === "needs_auth";
    const compactTitle = `${acc.email || acc.alias}${needsAuth ? " · 等待确认 / 批准，点击前往" : isWarm ? " · 已后台预热，点击秒切" : ""}`;
    const warmPill =
      needsAuth
        ? `<span class="compact-warm-pill warn pulse-badge">待确认</span>`
        : botState === "working"
          ? `<span class="compact-warm-pill working">工作中</span>`
          : "";
    const pinBadge = acc.pinned ? `<span class="acc-pin-badge" title="已置顶">${ICO.pin}</span>` : "";
    const displayAccountTag = (tag: string) => (tag === "External" ? "External Agents" : tag);
    const tagPills =
      acc.tags && acc.tags.length > 0
        ? `<div class="acc-tag-row compact">${acc.tags.slice(0, 3).map((t) => `<span class="acc-tag-pill">${esc(displayAccountTag(t))}</span>`).join("")}</div>`
        : "";

    return `
      <div class="acc-card compact ${isWarm ? "warm-ready" : ""} ${acc.pinned ? "pinned" : ""} ${needsAuth ? "needs-auth" : ""} ${isSplitSecond || isSplitThird ? "split-second" : ""}" data-select-account="${esc(acc.id)}" title="${esc(compactTitle)}">
        <div class="acc-head">
          <div class="acc-avatar-wrap" draggable="true" style="cursor:grab">${badge}
            <div class="acc-avatar compact ${acc.avatarUrl ? "has-photo" : ""}" style="${avatarStyleFor(acc)}">
              ${acc.avatarUrl ? `<img src="${esc(acc.avatarUrl)}" alt="" draggable="false" />` : esc(initial)}
            </div>
          </div>
          <div class="acc-main">
            <div class="acc-name-row">
              ${pinBadge}

              <span class="acc-name">${esc(acc.alias)}</span>
              ${splitBadge}
              ${warmPill}
              ${idx < 9 ? `<span class="kbd">⌘${idx + 1}</span>` : ""}
            </div>
            ${
              needsAuth
                ? `<div class="compact-auth-hint">等待确认 / 批准 · 点击前往处理</div>`
                : `<div class="compact-quota-row">
                    ${
                      isSyncing && compactBarPct === null
                        ? `<div class="quota-bar compact"><div class="quota-fill syncing" style="width:45%"></div></div>`
                        : compactBarPct !== null
                          ? `<div class="quota-bar compact"><div class="quota-fill ${compactBarCls}" style="width:${compactBarPct}%"></div></div>`
                          : ""
                    }
                    <span title="${esc(compactQuotaLabel)}" class="compact-quota-text ${pageErr || acc.authState === "logged_out" ? "danger" : ""}">${esc(compactQuotaLabel)}</span>
                  </div>`
            }
            ${tagPills}
          </div>
        </div>
      </div>
    `;
  }

  return `
    <div class="acc-card ${isActive ? "active" : ""} ${acc.pinned ? "pinned" : ""} ${botState === "needs_auth" ? "needs-auth" : ""} ${isSplitSecond || isSplitThird ? "split-second" : ""}" data-select-account="${esc(acc.id)}">
      <div class="acc-head">
        <div class="acc-avatar-wrap" draggable="true" style="cursor:grab">${badge}
          <div class="acc-avatar ${acc.avatarUrl ? "has-photo" : ""}" style="${avatarStyleFor(acc)}">
            ${acc.avatarUrl ? `<img src="${esc(acc.avatarUrl)}" alt="" draggable="false" />` : esc(initial)}
          </div>
        </div>
        <div class="acc-main">
          <div class="acc-name-row">
            ${acc.pinned ? `<span class="acc-pin-badge" title="已置顶">${ICO.pin}</span>` : ""}

            <span class="acc-name">${esc(acc.alias)}</span>
            ${splitBadge}
            ${idx < 9 ? `<span class="kbd">⌘${idx + 1}</span>` : ""}
          </div>
          <div class="acc-sub">${esc(subText)}</div>
        </div>
      </div>

      ${pageErr ? `<div class="msg-err">${esc(pageErr.message)}</div>` : ""}
      ${quotaHtml}

      ${(acc.tags||[]).length ? `<div class="acc-tag-row">${acc.tags!.map(t=>`<span class="acc-tag-pill">${esc(t === "External" ? "External Agents" : t)}</span>`).join('')}</div>` : ''}

      <div class="acc-ops" data-stop-prop="1">
        <button class="btn xs ghost" data-edit-account="${esc(acc.id)}" title="账号设置 / 标签 / 代理 / Cookie">${ICO.sliders} 配置</button>
        <div class="spacer"></div>
        <button class="icon-op ${acc.pinned ? "active" : ""}" data-pin-account="${esc(acc.id)}" title="${acc.pinned ? "取消置顶" : "置顶账号"}">${ICO.pin}</button>
        <button class="icon-op" data-copy-cookie="${esc(acc.id)}" title="复制 Cookie (Netscape)">${ICO.cookie}</button>
        <button class="icon-op" data-muse-mail="${esc(acc.id)}" title="打开此账号的 Muse 个人邮箱 (@muse.ai)">${ICO.mail}</button>
        <button class="icon-op" data-open-chrome="${esc(acc.id)}" title="打开 Chrome（Muse for Chrome）">${ICO.globe}</button>
        <button class="icon-op" data-clear-account="${esc(acc.id)}" title="清理容器并重新登录">${ICO.logout}</button>
        <button class="icon-op danger" data-delete-account="${esc(acc.id)}" title="删除账号">${ICO.trash}</button>
      </div>
    </div>
  `;
}

function isWinPlatform(): boolean {
  return snapshot?.platform === "win32";
}

function modKeyLabel(): string {
  return isWinPlatform() ? "Ctrl+" : "⌘";
}

function revealInFolderLabel(): string {
  return isWinPlatform() ? "在资源管理器中显示" : "在访达中显示";
}

function renderSplitViewPanel(): string {
  if (!snapshot) return "";
  const enabled = Boolean(snapshot.splitViewEnabled);
  const paneCount = snapshot.splitPaneCount === 3 ? 3 : 2;
  const candidates = snapshot.accounts.filter((a) => a.id !== snapshot!.activeAccountId);
  const secondId =
    snapshot.splitSecondAccountId && candidates.some((a) => a.id === snapshot!.splitSecondAccountId)
      ? snapshot.splitSecondAccountId
      : candidates[0]?.id || "";
  const thirdCandidates = candidates.filter((a) => a.id !== secondId);
  const thirdId =
    snapshot.splitThirdAccountId && thirdCandidates.some((a) => a.id === snapshot!.splitThirdAccountId)
      ? snapshot.splitThirdAccountId
      : thirdCandidates[0]?.id || "";
  const optsFor = (list: typeof candidates, selectedId: string, pane:string) =>
    list
      .map(
        (a) =>
          `<option value="${esc(a.id)}" ${a.id === selectedId ? "selected" : ""}>${pane} · ${esc(a.alias)}</option>`
      )
      .join("");
  const canThree = candidates.length >= 2;
  const left = snapshot.accounts.find(a=>a.id===snapshot!.activeAccountId)?.alias || '';
  return `
    <div class="split-controls" title="${candidates.length ? t("splitHint", languagePref) : t("splitNeedTwo", languagePref)}">
      <label for="split-view-toggle">${ICO.splitView}<span>${t("splitView", languagePref)}</span><b>${enabled?bi("开","On"):bi("关","Off")}</b></label>
      <input type="checkbox" class="switch" id="split-view-toggle" aria-label="${t("splitView", languagePref)}" ${enabled ? "checked" : ""} ${candidates.length ? "" : "disabled"} />
      ${
        !enabled || candidates.length === 0
          ? ""
          : `<div class="seg-group split-pane-seg" role="group" aria-label="${t("splitView", languagePref)}">
               <button class="seg-btn ${paneCount === 2 ? "active" : ""}" data-split-panes="2">2</button>
               <button class="seg-btn ${paneCount === 3 ? "active" : ""}" data-split-panes="3" ${canThree ? "" : "disabled"}>3</button>
             </div>
             <span class="pane-left" title="${esc(left)}">${bi("左","L")} · ${esc(left)}</span>
             <select class="select" id="split-second-select" title="${esc(candidates.find((a) => a.id === secondId)?.alias || "")}" aria-label="${t("splitSecondAccount", languagePref)}">${optsFor(candidates, secondId, paneCount===3?bi("中","M"):bi("右","R"))}</select>
             ${
               paneCount === 3
                 ? `<select class="select" id="split-third-select" title="${esc(candidates.find((a) => a.id === thirdId)?.alias || "")}" aria-label="${t("splitThirdAccount", languagePref)}">${optsFor(thirdCandidates, thirdId, bi("右","R"))}</select>`
                 : ""
             }`
      }
    </div>
  `;
}

function renderSidebar(): string {
  if (!snapshot || !sectionHasSidebar(snapshot.activeSection)) return "";

  const showSnapshotNotice = snapshot.notice && snapshot.notice !== dismissedSnapshotNotice;
  const noticeHtml = localToast
    ? `<div class="notice-bar ${localToast.isError ? "error" : ""}">
        <span class="notice-bar-text">${esc(localToast.text)}</span>
        <button class="notice-bar-close" id="btn-dismiss-notice" title="关闭提示">${ICO.close}</button>
      </div>`
    : showSnapshotNotice
      ? `<div class="notice-bar">
          <span class="notice-bar-text">${esc(snapshot.notice!)}</span>
          <button class="notice-bar-close" id="btn-dismiss-notice" title="关闭提示">${ICO.close}</button>
        </div>`
      : "";

  const collapsedCls = sidebarCollapsed ? "collapsed" : "";

  if (snapshot.activeSection === "accounts") {
    const q = accountSearch.trim().toLowerCase();
    const allTags = Array.from(
      new Set(snapshot.accounts.flatMap((a) => a.tags || []).map((t) => t.trim()).filter(Boolean))
    );
    if (selectedAccountTag && !allTags.includes(selectedAccountTag)) {
      selectedAccountTag = "";
    }
    const filtered = snapshot.accounts
      .map((acc, idx) => ({ acc, idx }))
      .filter(({ acc }) => {
        if (selectedAccountTag && !(acc.tags || []).includes(selectedAccountTag)) return false;
        if (!q) return true;
        return (
          acc.alias.toLowerCase().includes(q) ||
          (acc.email || "").toLowerCase().includes(q) ||
          (acc.note || "").toLowerCase().includes(q) ||
          (acc.tags || []).some((t) => t.toLowerCase().includes(q))
        );
      });

    const tagBarHtml =
      allTags.length > 0
        ? `<div class="tag-filter-row">
            <button class="tag-chip ${selectedAccountTag === "" ? "active" : ""}" data-filter-tag="">全部</button>
            ${allTags.map((t) => `<button class="tag-chip ${selectedAccountTag === t ? "active" : ""}" data-filter-tag="${esc(t)}">${esc(t === "External" ? "External Agents" : t)}</button>`).join("")}
          </div>`
        : "";

    const agents = snapshot.externalAgents.filter(e => !selectedAccountTag && (!q || e.name.toLowerCase().includes(q)));
    const cards = filtered.map(({ acc, idx }) => renderAccountCard(acc, idx)).join("") + agents.map(e => `
      <div class="acc-card ${snapshot!.activeExternalWebId === e.id ? 'active' : ''}">
        <div class="acc-head">
          <button class="acc-main btn ghost" data-agent="${esc(e.id)}">
            <span class="acc-name">${esc(e.name)}</span><small>${e.kind === 'web' ? 'Web' : e.kind === 'local_cli' ? 'CLI' : 'API'}</small>
          </button>
          <button class="icon-op" data-agent-edit="${esc(e.id)}" title="Edit">${ICO.edit}</button>
          <button class="icon-op danger" data-agent-delete="${esc(e.id)}" title="Delete">${ICO.trash}</button>
        </div>
      </div>`).join("") || `<div class="hint-text">${q || selectedAccountTag ? '未找到匹配的账号' : '点击 Add Account 添加账号'}</div>`;

    const bgPendingAuth = snapshot.accounts.filter(
      (a) =>
        a.id !== snapshot!.activeAccountId &&
        (snapshot!.accountBotStates || []).some((b) => b.accountId === a.id && b.status === "needs_auth")
    );
    const pendingAuthBanner =
      bgPendingAuth.length > 0
        ? `<button class="auth-alert-banner" data-select-account="${esc(bgPendingAuth[0].id)}" title="点击立即切换到该账号处理确认">
            <span class="auth-alert-dot"></span>
            <span class="auth-alert-text">${
              bgPendingAuth.length === 1
                ? `「${esc(bgPendingAuth[0].alias)}」等待确认 / 批准`
                : `${bgPendingAuth.length} 个账号等待确认：${bgPendingAuth.slice(0, 2).map((a) => esc(a.alias)).join("、")}`
            }</span>
            <span class="auth-alert-go">前往 →</span>
          </button>`
        : "";

    return `
      <aside class="sidebar ${collapsedCls}">
        <div class="sidebar-top">
          <div class="search-box">
            <span class="search-box-ico">${ICO.search}</span>
            <input class="search-input" id="account-search-input" ${isWinPlatform() ? 'type="search" placeholder="Universal Search ↵" title="回车搜索 NAS 聊天备份 · Esc 清除"' : 'placeholder="筛选账号 / 邮箱 / 标签…"'} value="${esc(accountSearch)}" />
          </div>
          <button class="icon-op" id="btn-refresh-all" title="刷新所有账号额度">${ICO.refresh}</button>
        </div>
        ${tagBarHtml}
        ${pendingAuthBanner}
        ${noticeHtml}
        <div class="sidebar-body account-list">${isWinPlatform() && universal.results() ? `<div id="search-results">${universal.results()}</div>` : cards}</div>
        ${renderSidebarDownloadPill()}
        <div class="sidebar-foot">
          <span>${snapshot.accounts.length + snapshot.externalAgents.length} 账号 · ${snapshot.warmAccountIds.length} 已预热</span>
          <button class="btn xs" id="more-accounts" hidden>↓ 更多账号</button>
          <span class="kbd">${modKeyLabel()}1-9 切号</span>
        </div>
      </aside>
    `;
  }

  if (snapshot.activeSection === "groups") {
    const groupCards =
      snapshot.groupChats.length === 0
        ? `<div class="hint-text" style="padding:18px 8px;text-align:center">暂无群聊。<br/>将多个 Muse 账号或外部 Agent 拉入同一群聊协作。</div>`
        : snapshot.groupChats
            .map((g) => {
              const active = !fourWay.active && snapshot!.activeGroupId === g.id;
              const modeLabel =
                g.workflowMode === "review"
                  ? "评审流"
                  : g.workflowMode === "a2a_relay"
                    ? "A2A接力"
                    : "并行";
              return `
                <div class="acc-card ${active ? "active" : ""}" data-select-group="${esc(g.id)}">
                  <div class="acc-name-row">
                    <span class="acc-name">${esc(g.name)}</span>
                    <span class="badge">${modeLabel}</span>
                    <span class="badge muted">${g.members.length}人</span>
                  </div>
                  <div class="acc-sub">${g.messages.length} 条消息 · ${g.sharedSkills.filter((s) => s.enabled).length} 技能已启用</div>
                  <div class="acc-ops" data-stop-prop="1">
                    <button class="btn xs ghost" data-edit-group="${esc(g.id)}">${ICO.edit} 成员</button>
                    <div class="spacer"></div>
                    <button class="icon-op danger" data-delete-group="${esc(g.id)}" title="删除群聊">${ICO.trash}</button>
                  </div>
                </div>
              `;
            })
            .join("");

    return `
      <aside class="sidebar ${collapsedCls}">
        <div class="sidebar-section-head">
          <span class="sidebar-section-title">群聊列表</span>
        </div>
        ${noticeHtml}
        <div class="sidebar-body">${fourWay.entry}${groupCards}</div>
        ${renderSidebarDownloadPill()}
        <div class="sidebar-foot">
          <span>${snapshot.groupChats.length} 群聊 · ${snapshot.externalAgents.filter(e => e.kind !== "web").length} 外部成员</span>
        </div>
      </aside>
    `;
  }

  // skills_plugins
  const enabledSkills = snapshot.skills.filter((s) => s.enabled).length;
  const enabledPlugins = snapshot.plugins.filter((p) => p.enabled).length;
  return `
    <aside class="sidebar ${collapsedCls}">
      <div class="sidebar-section-head">
        <span class="sidebar-section-title">${bi("扩展分类", "Extensions")}</span>
      </div>
      ${noticeHtml}
      <div class="sidebar-body">
        <button class="sidebar-nav-item ${skillsTab === "skills" ? "active" : ""}" data-sp-tab="skills">
          <span class="sidebar-nav-left">${ICO.book}<span>${bi("Skill 技能库", "Skills Library")}</span></span>
          <span class="badge muted">${enabledSkills}/${snapshot.skills.length}</span>
        </button>
        <button class="sidebar-nav-item ${skillsTab === "sync_hub" ? "active" : ""}" data-sp-tab="sync_hub">
          <span class="sidebar-nav-left">${ICO.sync}<span>${bi("跨号能力同步", "Skill & MCP Sync")}</span></span>
          <span class="badge muted">${sharedCapabilities.length + (snapshot.scannedCapabilities?.length || 0)}</span>
        </button>
        <button class="sidebar-nav-item ${skillsTab === "plugins" ? "active" : ""}" data-sp-tab="plugins">
          <span class="sidebar-nav-left">${ICO.puzzle}<span>${bi("Muse 插件管理", "Plugins")}</span></span>
          <span class="badge muted">${enabledPlugins}/${snapshot.plugins.length}</span>
        </button>
        <div class="divider-h"></div>
        <span class="sidebar-section-title" style="padding:2px 4px">${bi("快捷操作", "Quick Actions")}</span>
        <button class="btn sm" id="btn-new-skill" style="justify-content:flex-start">${ICO.plus} ${bi("新建自定义 Skill", "New Custom Skill")}</button>
        <button class="btn sm" id="btn-import-skill-md" style="justify-content:flex-start">${ICO.fileText} ${bi("导入 SKILL.md 文件", "Import SKILL.md")}</button>
        <button class="btn sm" id="btn-scan-skill-dir" style="justify-content:flex-start">${ICO.folder} ${bi("扫描本地 Skills 目录", "Scan Local Folder")}</button>
        <button class="btn sm" id="btn-import-plugin-file" style="justify-content:flex-start">${ICO.upload} ${bi("从文件导入插件", "Import Plugin File")}</button>

      </div>
    </aside>
  `;
}

// ------------------------------------------------------------------ Stages

function renderAccountsStage(): string {
  const web = snapshot?.externalAgents.find(e=>e.id===snapshot?.activeExternalWebId && e.kind==='web');
  if (web) return `<main class="stage"><div class="subbar"><span class="subbar-title">${esc(web.name)}</span>
    <button class="btn sm" id="close-agent">${bi("返回 Muse","Back to Muse")}</button></div></main>`;
  const acc = getActiveAccount();
  if (!acc || !snapshot) {
    return `
      <main class="stage dotted">
        <div class="atelier-empty">
          <div class="atelier-card">
            <div class="atelier-left">
              <div class="atelier-emblem">${BRAND_LOGO_SVG}</div>
              <div class="atelier-kicker">MUSE SWITCHER · MACOS NATIVE</div>
              <h2>在一个桌面里，<br/>并行驾驭多个 Muse</h2>
              <p>告别浏览器反复扫码与 Cookie 串号。为每个 Meta Muse 账号分配独立 WebKit 容器、独立代理与额度探测，同时支持多号群聊与 SKILL.md 扩展。</p>
              <div class="atelier-actions">
                <button class="btn primary" id="btn-empty-add">${ICO.plus} 登录或导入 Muse 账号</button>
                <button class="btn" id="btn-empty-legacy">${ICO.upload} 迁移旧版扩展备份</button>
              </div>
              <div class="hint-text" style="margin-top:4px;display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                <span>当前版本 v${esc(snapshot?.appVersion || "2.0.0")}</span>
                <span>·</span>
                <button class="btn xs ghost" id="btn-empty-check-update" style="padding:1px 6px">检查更新</button>
              </div>
            </div>
            <div class="atelier-right">
              <div class="atelier-steps">
                <div class="atelier-step">
                  <div class="step-num">01</div>
                  <div>
                    <strong>原生容器隔离</strong>
                    <span>每个账号独占独立 WKWebsiteDataStore、Cookie、代理与时区，无刷新秒切不串号。</span>
                  </div>
                </div>
                <div class="atelier-step">
                  <div class="step-num">02</div>
                  <div>
                    <strong>多号协同群聊</strong>
                    <span>将多个 Muse 与外部 API/CLI 拉入同一群聊，支持并行讨论、评审流与按额度智能选号。</span>
                  </div>
                </div>
                <div class="atelier-step">
                  <div class="step-num">03</div>
                  <div>
                    <strong>技能与插件工作流</strong>
                    <span>兼容标准 SKILL.md、页内 /slash 技能补全、工具权限自动审批与对话一键导出。</span>
                  </div>
                </div>
              </div>
              <div class="atelier-shortcuts">
                <span>快捷键：</span>
                <span class="kbd" style="margin-left:0">⌘1–9 切号</span>
                <span class="kbd" style="margin-left:0">⌘[ / ] 上下号</span>
                <span class="kbd" style="margin-left:0">⌘\\ 侧栏</span>
              </div>
            </div>
          </div>
        </div>
      </main>
    `;
  }

  const initial = (acc.alias || "M").slice(0, 1).toUpperCase();

  return `
    <main class="stage account-stage">
      <div class="subbar">
        <div class="account-tools">
        <div class="nav-icon-group">
          <button class="icon-op" id="btn-muse-back" title="后退">${ICO.arrowLeft}</button>
          <button class="icon-op" id="btn-muse-forward" title="前进">${ICO.arrowRight}</button>
          <button class="icon-op" id="btn-muse-home" title="新建对话 / 回到 Muse 首页">${ICO.home}</button>
        </div>
        <button class="icon-op" id="btn-muse-copy-url" title="复制当前页面链接">${ICO.link}</button>
        <button class="icon-op" id="btn-reload-muse" title="刷新当前页面">${ICO.refresh}</button>
        </div>
        <div class="account-center">
        <div class="account-label" ${snapshot.splitViewEnabled ? "hidden" : ""}>
        <div class="acc-avatar ${acc.avatarUrl ? "has-photo" : ""}" style="width:22px;height:22px;border-radius:6px;font-size:10.5px;${avatarStyleFor(acc)}">
          ${acc.avatarUrl ? `<img src="${esc(acc.avatarUrl)}" alt="" draggable="false" />` : esc(initial)}
        </div>
        <span class="subbar-title" title="${esc(acc.alias)}">${esc(acc.alias)}</span>
        </div>
        ${renderSplitViewPanel()}
        </div>
        ${acc.proxyUrl ? `<span class="badge muted proxy-badge" title="${esc(acc.proxyUrl)}">${esc(acc.proxyUrl)}</span>` : ""}
      </div>
      ${snapshot.splitViewEnabled
        ? `<div class="split-backdrop" aria-hidden="true"></div>`
        : `<div class="stage-empty-simple" style="opacity:0.42;pointer-events:none">
        <p>正在呈现「${esc(acc.alias)}」的独立 Muse 会话容器…</p>
      </div>`}
    </main>
  `;
}

function renderGroupStage(): string {
  if (fourWay.active) return `<main class="stage" id="bridge-chat"></main>`;
  const g = getActiveGroup();
  if (!g || !snapshot) {
    return `
      <main class="stage dotted">
        <div class="stage-empty-simple">
          <div style="width:54px;height:54px;border-radius:16px;background:var(--primary-soft);color:var(--primary);display:flex;align-items:center;justify-content:center">${ICO.groups}</div>
          <h2 style="font-size:19px;font-weight:750;color:var(--text-main)">创建一个 Muse 多号协作群聊</h2>
          <p style="max-width:440px;line-height:1.6">将多个独立隔离的 Muse 账号与 OpenAI 兼容 API / 本地 CLI Agent 拉入群聊，支持并行讨论、评审流水线、A2A 接力与按额度自动选号。</p>
          <button class="btn primary" id="btn-empty-group">${ICO.plus} 创建群聊</button>
        </div>
      </main>
    `;
  }

  const membersList = g.members.map((m) => ({ key: m, name: resolveMemberName(m) }));
  const isAllSelected = selectedGroupTargets.length === 0 && selectedAutoChannels.length === 0;
  const hasMuseMember = g.members.some((m) => m.kind === "muse");

  const messagesHtml =
    g.messages.length === 0
      ? `<div class="stage-empty-simple"><p>在下方输入问题，可点名特定成员、使用「@Muse 自动选号」按剩余额度智能路由，或直接发给全体成员。</p></div>`
      : g.messages
          .map((msg) => {
            const statusText =
              msg.status === "queued"
                ? "排队中…"
                : msg.status === "sending"
                  ? "发送中…"
                  : msg.status === "streaming"
                    ? "生成中…"
                    : msg.status === "needs_auth"
                      ? "待授权"
                      : msg.status === "error"
                        ? msg.delivery === "accepted" ? "已提交，回复异常" : msg.delivery === "sending" ? "投递结果未知，请核对" : "失败"
                        : "";
            return `
              <div class="msg-card ${msg.role}">
                <div class="msg-head">
                  <span>${esc(msg.senderName)}</span>
                  ${msg.stageLabel ? `<span class="badge">${esc(msg.stageLabel)}</span>` : ""}
                  ${msg.autoRoutedChannel ? `<span class="badge ok">自动选号:${esc(msg.autoRoutedChannel)}</span>` : ""}
                  ${statusText ? `<span class="badge ${msg.status === "error" || msg.status === "needs_auth" ? "danger" : "warn"}">${statusText}</span>` : ""}
                </div>
                <div class="msg-body">${esc(msg.content || (msg.status === "streaming" ? "正在等待回复…" : ""))}</div>
                ${msg.error ? `<div class="msg-err">${esc(msg.error)}</div>` : ""}
                ${
                  msg.role === "assistant"
                    ? `<div class="msg-foot">
                        ${msg.content ? `<button class="btn xs ghost" data-pin-msg="${esc(msg.id)}">${ICO.pin} 沉淀上下文</button>` : ""}
                        ${
                          msg.delivery === "failed"
                            ? `<button class="btn xs" data-retry-msg="${esc(msg.id)}">${ICO.refresh} 重试</button>`
                            : ""
                        }
                      </div>`
                    : ""
                }
              </div>
            `;
          })
          .join("");

  return `
    <main class="stage">
      <div class="group-wrap">
        <div class="subbar">
          <span class="subbar-title">${esc(g.name)}</span>
          <span class="badge muted">${g.members.length} 成员</span>
          <div class="spacer"></div>
          <button class="btn sm" id="btn-group-knowledge">${ICO.book} 知识与技能 (${g.sharedSkills.filter((s) => s.enabled).length})</button>
          <button class="btn sm" id="btn-group-pin-round">${ICO.pin} 沉淀本轮</button>
          <button class="btn sm" id="btn-group-new-topic">${ICO.sparkles} 新话题</button>
        </div>

        <div class="workflow-bar">
          <span style="color:var(--text-sub);font-weight:550">协作模式</span>
          <div class="seg-group">
            <button class="seg-btn ${g.workflowMode === "parallel" ? "active" : ""}" data-wf-mode="parallel">并行</button>
            <button class="seg-btn ${g.workflowMode === "review" ? "active" : ""}" data-wf-mode="review">评审流</button>
            <button class="seg-btn ${g.workflowMode === "a2a_relay" ? "active" : ""}" data-wf-mode="a2a_relay">A2A接力</button>
          </div>
          ${
            g.workflowMode === "a2a_relay"
              ? `<span style="color:var(--text-sub)">接力上限</span>
                 <div class="seg-group">
                   ${[1, 2, 3]
                     .map(
                       (h) =>
                         `<button class="seg-btn ${g.maxRelayHops === h ? "active" : ""}" data-wf-hops="${h}">${h}跳</button>`
                     )
                     .join("")}
                 </div>`
              : ""
          }
          <span class="hint-text">
            ${
              g.workflowMode === "review"
                ? bi("第1位出初稿 → 中间成员交叉评审 → 末位综合定稿", "1st drafts → middle review → last synthesizes")
                : g.workflowMode === "a2a_relay"
                  ? bi("成员可在回复中 @其他成员 自动接力", "Members can @mention each other to relay")
                  : bi("所有目标成员并行响应", "All target members reply in parallel")
            }
          </span>
          <div class="spacer"></div>
          <button class="btn xs ${groupIsolateMemory ? "primary" : ""}" id="btn-toggle-group-isolate" title="${t("groupIsolateMemTip", languagePref)}">
            ${ICO.shield} ${t("groupIsolateMem", languagePref)}
          </button>
        </div>

        <div class="chat-feed" id="chat-feed">${messagesHtml}</div>

        <div class="chat-composer">
          <div class="chip-row">
            <button class="chip ${isAllSelected ? "active" : ""}" id="chip-target-all">@全体成员</button>
            ${
              hasMuseMember
                ? `<button class="chip ${selectedAutoChannels.includes("muse") ? "active" : ""}" data-auto-channel="muse">${ICO.zap} @Muse 自动选号</button>`
                : ""
            }
            ${membersList
              .map((m) => {
                const active = selectedGroupTargets.some((t) => memberId(t) === memberId(m.key));
                return `<button class="chip ${active ? "active" : ""}" data-toggle-target="${esc(memberId(m.key))}">@${esc(m.name)}</button>`;
              })
              .join("")}
          </div>
          <div class="composer-box">
            <textarea id="group-input" rows="2" placeholder="输入群聊问题（⌘/Ctrl + Enter 发送，支持 @成员名 或 @Muse）…">${esc(groupDraftInput)}</textarea>
            <button class="btn primary" id="btn-group-send" style="height:36px;padding:0 16px">${ICO.send} 发送</button>
          </div>
        </div>
      </div>
    </main>
  `;
}

function localCapStatusBadge(status: CapabilitySyncEffectiveStatus): string {
  const map: Record<CapabilitySyncEffectiveStatus, { cls: string; label: string }> = {
    unsynced: { cls: "muted", label: t("capStatusUnsynced", languagePref) },
    sent_pending: { cls: "warn", label: t("capStatusSentPending", languagePref) },
    confirmed: { cls: "ok", label: t("capStatusConfirmed", languagePref) },
    update_available: { cls: "danger", label: t("capStatusUpdate", languagePref) },
  };
  const item = map[status];
  return `<span class="badge ${item.cls}">${item.label}</span>`;
}

function renderLocalCapabilityCard(pkg: LocalCapabilityPackage): string {
  if (!snapshot) return "";
  const records = snapshot.capabilitySyncRecords?.[pkg.id] || {};
  const excludedCount = pkg.excludedFiles?.length || 0;
  const accountRows = snapshot.accounts
    .map((acc) => {
      const record = records[acc.id];
      const status = effectiveCapabilitySyncStatus(pkg, record);
      const busy = localCapBusyKey === `${pkg.id}:${acc.id}`;
      const anyBusy = localCapBusyKey !== null;
      return `
        <div class="local-cap-account-row">
          <span class="local-cap-account-name">${esc(acc.alias)}</span>
          ${localCapStatusBadge(status)}
          <span class="spacer"></span>
          <button class="btn xs primary" data-local-cap-send="1" data-pkg-id="${esc(pkg.id)}" data-acc-id="${esc(acc.id)}" ${anyBusy ? "disabled" : ""}>
            ${ICO.send} ${status === "unsynced" ? t("capSendToAccount", languagePref) : t("capResendToAccount", languagePref)}
          </button>
          <button class="btn xs" data-local-cap-confirm="1" data-pkg-id="${esc(pkg.id)}" data-acc-id="${esc(acc.id)}" ${anyBusy || record?.status !== "sent_pending" ? "disabled" : ""} title="${bi("在该 Muse 里确认装好后再标记", "Mark only after confirming inside that Muse")}">
            ${t("capMarkConfirmed", languagePref)}
          </button>
          <button class="btn xs ghost" data-local-cap-reset="1" data-pkg-id="${esc(pkg.id)}" data-acc-id="${esc(acc.id)}" ${anyBusy || status === "unsynced" ? "disabled" : ""}>
            ${busy ? "…" : t("capResetSync", languagePref)}
          </button>
        </div>`;
    })
    .join("");
  return `
    <div class="panel-card local-cap-card">
      <div class="panel-card-head">
        <div>
          <div class="panel-card-title">
            <span class="badge ${pkg.kind === "connector" ? "ok" : ""}">${pkg.kind === "connector" ? t("capKindConnector", languagePref) : t("capKindSkill", languagePref)}</span>
            <span>${esc(pkg.name || pkg.folderName)}</span>
            <span class="badge muted">${esc(pkg.folderName)}</span>
            ${
              excludedCount > 0
                ? `<span class="badge warn" title="${esc((pkg.excludedFiles || []).join("\n"))}">${t("capExcludedSecrets", languagePref)} ${excludedCount}</span>`
                : ""
            }
            ${pkg.scripts?.length ? `<span class="badge muted">${bi(`脚本 ${pkg.scripts.length}`, `${pkg.scripts.length} scripts`)}</span>` : ""}
          </div>
          <div class="panel-card-desc">${esc(pkg.description || bi("无说明", "No description"))}</div>
        </div>
      </div>
      <div class="local-cap-account-list">
        ${accountRows || `<div class="hint-text">${bi("暂无账号", "No accounts")}</div>`}
      </div>
    </div>
  `;
}

function renderLocalCapabilityPanel(): string {
  if (!snapshot) return "";
  const dirValue = capabilitySourceDirInput ?? snapshot.settings.capabilitySourceDir ?? "";
  const packages = snapshot.scannedCapabilities || [];
  const scanning = localCapBusyKey === "scan";
  return `
    <div class="panel-card local-cap-panel" style="margin-bottom:14px;padding:14px 16px">
      <div class="panel-card-title">${ICO.folder} ${t("localCapTitle", languagePref)}
        <span class="badge muted">${packages.length}</span>
      </div>
      <div class="panel-card-desc">
        ${bi(
          "从本地目录扫描技能 / 连接器包并发送到各 Muse 账号。注入成功只是「已发送待确认」，需在该 Muse 里确认装好后手动标「已确认」；连接器密钥不进同步内容，需在该账号填一次安全表单。",
          "Scan skill / connector packages from a local folder and send them to each Muse account. A successful injection only means 'sent, awaiting confirmation' — confirm inside that Muse, then mark it confirmed manually. Connector secrets are never included; fill the secure form once in that account."
        )}
      </div>
      <div class="field-row" style="flex-wrap:wrap;gap:8px">
        <input class="input mono" id="local-cap-dir" style="flex:1;min-width:260px;padding:6px 10px;font-size:12px" placeholder="${t("localCapSourcePlaceholder", languagePref)}" value="${esc(dirValue)}" />
        <button class="btn sm primary" id="btn-local-cap-scan" ${localCapBusyKey !== null ? "disabled" : ""}>
          ${ICO.search} ${scanning ? bi("扫描中…", "Scanning…") : t("localCapScan", languagePref)}
        </button>
      </div>
      ${
        packages.length === 0
          ? `<div class="hint-text">${t("localCapEmpty", languagePref)}</div>`
          : `<div class="section-grid local-cap-grid">${packages.map((pkg) => renderLocalCapabilityCard(pkg)).join("")}</div>`
      }
    </div>
  `;
}

function renderSkillsPluginsStage(): string {
  if (!snapshot) return `<main class="stage"></main>`;

  if (skillsTab === "skills") {
    const q = skillSearch.trim().toLowerCase();
    const filtered = snapshot.skills.filter(
      (s) =>
        !q ||
        s.name.toLowerCase().includes(q) ||
        s.slug.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        s.category.toLowerCase().includes(q)
    );

    const presetChips = BUILTIN_SKILL_PRESETS.map((p, idx) => {
      const exists = snapshot!.skills.some((s) => s.slug === p.slug);
      return `<button class="btn xs" data-add-preset-skill="${idx}" ${exists ? "disabled" : ""}>${exists ? "✓" : "+"} ${esc(p.name)}</button>`;
    }).join("");

    const groupOpts = snapshot.groupChats
      .map((g) => `<option value="${esc(g.id)}">${esc(g.name)}</option>`)
      .join("");

    const cards = filtered
      .map(
        (sk) => `
          <div class="panel-card ${sk.enabled ? "" : "disabled-card"}">
            <div class="panel-card-head">
              <div>
                <div class="panel-card-title">
                  <span>${esc(sk.name)}</span>
                  <span class="badge">/${esc(sk.slug)}</span>
                  <span class="badge muted">${esc(sk.category)}</span>
                  ${sk.pluginId ? `<span class="badge ok">插件附带</span>` : ""}
                </div>
                <div class="panel-card-desc">${esc(sk.description || "无说明")}</div>
              </div>
              <input type="checkbox" class="switch" data-toggle-skill="${esc(sk.id)}" ${sk.enabled ? "checked" : ""} />
            </div>
            <div class="skill-preview">${esc(sk.content)}</div>
            <div class="card-actions">
              <button class="btn xs primary" data-inject-skill="${esc(sk.id)}" title="填入当前 Muse 对话框">${ICO.send} 发给 Muse</button>
              ${
                snapshot!.groupChats.length > 0
                  ? `<button class="btn xs" data-attach-skill-group="${esc(sk.id)}">${ICO.plus} 挂到群聊</button>`
                  : ""
              }
              <div class="spacer"></div>
              <button class="icon-op" data-export-skill="${esc(sk.id)}" title="导出 SKILL.md">${ICO.download}</button>
              <button class="icon-op" data-edit-skill="${esc(sk.id)}" title="编辑">${ICO.edit}</button>
              <button class="icon-op danger" data-delete-skill="${esc(sk.id)}" title="删除">${ICO.trash}</button>
            </div>
          </div>
        `
      )
      .join("");

    return `
      <main class="stage">
        <div class="subbar">
          <span class="subbar-title">${ICO.book} Skill 技能库（兼容 SKILL.md）</span>
          <div class="spacer"></div>
          <input class="input" id="skill-search-input" style="width:220px;padding:5px 10px;font-size:12px" placeholder="搜索技能名 / slug / 分类…" value="${esc(skillSearch)}" />
          ${
            snapshot.groupChats.length > 0
              ? `<select class="select" id="attach-target-group" style="width:155px;padding:5px 9px;font-size:12px">${groupOpts}</select>`
              : ""
          }
        </div>
        <div class="stage-body">
          <div class="panel-card" style="margin-bottom:14px;padding:12px 14px">
            <div class="field-row" style="flex-wrap:wrap">
              <span style="font-weight:600;font-size:12.5px">内置预设：</span>
              ${presetChips}
              <div class="spacer"></div>
              <span class="hint-text skills-path">目录：<code>${esc(snapshot.settings.skillsWatchDir || snapshot.skillsDir)}</code></span>
            </div>
          </div>
          <div class="section-grid">${cards || `<div class="hint-text">没有匹配的技能。</div>`}</div>
        </div>
      </main>
    `;
  }

  if (skillsTab === "sync_hub") {
    const accounts = snapshot.accounts;
    const defaultSource =
      (capSourceAccountId && accounts.some((a) => a.id === capSourceAccountId)
        ? capSourceAccountId
        : snapshot.activeAccountId || accounts[0]?.id) || "";
    const defaultTarget =
      (capTargetAccountId && accounts.some((a) => a.id === capTargetAccountId)
        ? capTargetAccountId
        : accounts.find((a) => a.id !== defaultSource)?.id || accounts[0]?.id) || "";
    const sourceOpts = accounts
      .map((a) => `<option value="${esc(a.id)}" ${a.id === defaultSource ? "selected" : ""}>${esc(a.alias)}</option>`)
      .join("");
    const targetOpts = accounts
      .map((a) => {
        const unsynced = sharedCapabilities.filter((c) => !c.syncedAccountIds.includes(a.id)).length;
        const suffix = sharedCapabilities.length > 0 ? ` (${bi(`待同步 ${unsynced}`, `${unsynced} pending`)})` : "";
        return `<option value="${esc(a.id)}" ${a.id === defaultTarget ? "selected" : ""}>${esc(a.alias)}${suffix}</option>`;
      })
      .join("");

    const unsyncedForTarget = sharedCapabilities.filter((c) => defaultTarget && !c.syncedAccountIds.includes(defaultTarget));

    const capCards = sharedCapabilities
      .map((c) => {
        const isSyncedToTarget = Boolean(defaultTarget && c.syncedAccountIds.includes(defaultTarget));
        const detailLine =
          c.kind === "mcp"
            ? [c.mcpTransport, c.mcpUrl, c.mcpCommand].filter(Boolean).join(" · ")
            : (c.content || "").slice(0, 220);
        return `
          <div class="panel-card">
            <div class="panel-card-head">
              <div>
                <div class="panel-card-title">
                  <span class="badge ${c.kind === "mcp" ? "ok" : ""}">${c.kind === "mcp" ? "MCP" : "Skill"}</span>
                  <span>${esc(c.name)}</span>
                  <span class="badge muted">${bi("来源", "From")}: ${esc(c.sourceAccountAlias)}</span>
                  ${isSyncedToTarget ? `<span class="badge ok">${t("capSyncedTag", languagePref)}</span>` : ""}
                </div>
                <div class="panel-card-desc">${esc(c.description || bi("无说明", "No description"))}</div>
              </div>
              <button class="icon-op danger" data-delete-cap="${esc(c.id)}" title="${t("capDelete", languagePref)}">${ICO.trash}</button>
            </div>
            ${detailLine ? `<div class="skill-preview">${esc(detailLine)}</div>` : ""}
            <div class="card-actions">
              <button class="btn xs primary" data-sync-one-cap="${esc(c.id)}" ${!defaultTarget ? "disabled" : ""}>${ICO.send} ${bi("同步到目标账号", "Sync to Target")}</button>
              <div class="spacer"></div>
              <span class="hint-text">${bi(`已同步 ${c.syncedAccountIds.length} 个号`, `Synced to ${c.syncedAccountIds.length}`)}</span>
            </div>
          </div>
        `;
      })
      .join("");

    return `
      <main class="stage">
        <div class="subbar">
          <span class="subbar-title">${ICO.sync} ${t("capHubTitle", languagePref)}</span>
          <div class="spacer"></div>
          ${
            accounts.length > 0 && sharedCapabilities.length > 0
              ? `<span class="hint-text">${t("capSyncSelected", languagePref)}</span>
                 <select class="select" id="cap-target-select" style="width:185px;padding:5px 9px;font-size:12px">${targetOpts}</select>
                 <button class="btn sm primary" id="btn-cap-batch-sync" ${unsyncedForTarget.length === 0 ? "disabled" : ""}>${ICO.zap} ${t("capBatchSync", languagePref)} (${unsyncedForTarget.length})</button>`
              : ""
          }
        </div>
        <div class="stage-body">
          ${renderLocalCapabilityPanel()}
          <div class="panel-card" style="margin-bottom:14px;padding:14px 16px">
            <div class="panel-card-desc" style="margin-bottom:10px">${t("capHubDesc", languagePref)}</div>
            <div class="field-row" style="flex-wrap:wrap;gap:8px">
              ${
                accounts.length > 0
                  ? `<select class="select" id="cap-source-select" style="width:160px;padding:5px 9px;font-size:12px">${sourceOpts}</select>`
                  : ""
              }
              <button class="btn sm primary" id="btn-cap-send-audit" ${accounts.length === 0 ? "disabled" : ""}>${ICO.send} ${t("capStepAudit", languagePref)}</button>
              <button class="btn sm" id="btn-cap-read-reply" ${accounts.length === 0 ? "disabled" : ""}>${ICO.download} ${t("capStepRead", languagePref)}</button>
              <button class="btn sm" id="btn-cap-toggle-paste">${ICO.fileText} ${t("capStepPaste", languagePref)}</button>
            </div>
            ${
              capPasteOpen
                ? `<div style="margin-top:10px;display:flex;flex-direction:column;gap:8px">
                    <textarea id="cap-paste-textarea" class="textarea mono" rows="5" placeholder="${bi("粘贴 Muse 返回的 JSON 代码块…", "Paste JSON code block returned by Muse…")}">${esc(capPasteText)}</textarea>
                    <div class="field-row">
                      <button class="btn sm primary" id="btn-cap-import-pasted">${ICO.plus} ${bi("解析并入库", "Parse & Import")}</button>
                    </div>
                  </div>`
                : ""
            }
          </div>
          <div class="section-grid">${capCards || `<div class="hint-text">${t("capEmpty", languagePref)}</div>`}</div>
        </div>
      </main>
    `;
  }

  const pluginCards = snapshot.plugins
    .map((pl) => {
      const featureBadges = [
        pl.builtin ? `<span class="badge">内置</span>` : `<span class="badge ok">自定义</span>`,
        `<span class="badge muted">v${esc(pl.version)}</span>`,
        pl.customCss ? `<span class="badge muted">CSS</span>` : "",
        pl.slashCommands?.length ? `<span class="badge muted">${pl.slashCommands.length} Slash</span>` : "",
        pl.webhooks?.length ? `<span class="badge muted">${pl.webhooks.length} Webhook</span>` : "",
        pl.bundledSkills?.length ? `<span class="badge muted">${pl.bundledSkills.length} 技能</span>` : "",
      ]
        .filter(Boolean)
        .join("");

      const webhooksHtml =
        pl.enabled && pl.webhooks?.length
          ? `<div style="display:flex;flex-direction:column;gap:6px;padding-top:8px;border-top:1px dashed var(--border)">
              ${pl.webhooks
                .map(
                  (wh) => `
                <div class="field-row">
                  <input class="input" data-wh-input="${esc(pl.id)}:${esc(wh.id)}" placeholder="输入参数传递给 ${esc(wh.name)}…" style="padding:5px 9px;font-size:12px" />
                  <button class="btn xs primary" data-run-wh="${esc(pl.id)}:${esc(wh.id)}">${ICO.play} ${esc(wh.name)}</button>
                </div>`
                )
                .join("")}
            </div>`
          : "";

      return `
        <div class="panel-card ${pl.enabled ? "" : "disabled-card"}">
          <div class="panel-card-head">
            <div>
              <div class="panel-card-title">
                <span>${esc(pl.name)}</span>
                ${featureBadges}
              </div>
              <div class="panel-card-desc">${esc(pl.description)}</div>
            </div>
            <input type="checkbox" class="switch" data-toggle-plugin="${esc(pl.id)}" ${pl.enabled ? "checked" : ""} />
          </div>
          ${webhooksHtml}
          <div class="card-actions">
            ${
              pl.id === "builtin-auto-approve" ||
              pl.id === "builtin-custom-theme-css" ||
              pl.id === "builtin-quota-keepalive" ||
              !pl.builtin
                ? `<button class="btn xs" data-config-plugin="${esc(pl.id)}">${ICO.sliders} 配置</button>`
                : ""
            }
            <div class="spacer"></div>
            <button class="icon-op" data-export-plugin="${esc(pl.id)}" title="导出插件 JSON">${ICO.download}</button>
            ${!pl.builtin ? `<button class="icon-op danger" data-delete-plugin="${esc(pl.id)}" title="卸载插件">${ICO.trash}</button>` : ""}
          </div>
        </div>
      `;
    })
    .join("");

  return `
    <main class="stage">
      <div class="subbar">
        <span class="subbar-title">${ICO.puzzle} Muse 插件管理</span>
        <div class="spacer"></div>
      </div>
      <div class="stage-body">
        <div class="section-grid">${pluginCards}</div>
      </div>
    </main>
  `;
}

function renderSyncStage(): string {
  if (!snapshot) return `<main class="stage"></main>`;
  const wd = snapshot.settings.webdav;
  const noticeHtml = localToast
    ? `<div class="notice-bar ${localToast.isError ? "error" : ""}" style="margin:0">${esc(localToast.text)}</div>`
    : snapshot.notice
      ? `<div class="notice-bar" style="margin:0">${esc(snapshot.notice)}</div>`
      : "";

  return `
    <main class="stage">
      <div class="stage-body">
        <div class="centered-canvas">
          <div class="canvas-header">
            <div>
              <h1>加密备份与云同步</h1>
              <p>所有账号 Cookie、代理配置、群聊记录与 Skill/插件均采用本地 AES-256-GCM 端到端加密。</p>
            </div>
          </div>
          ${noticeHtml}

          <div class="panel-card">
            <div class="panel-card-title">${ICO.lock} 本地加密备份文件（.musebackup）</div>
            <div class="panel-card-desc">口令仅在本地用于 PBKDF2-SHA256 密钥派生与加解密，绝不上传。导入采用增量合并，不会覆盖本地已有数据。</div>
            <div class="field">
              <label>加密 / 解密口令（至少 4 位）</label>
              <input id="sync-passphrase" class="input" type="password" placeholder="输入自定义口令…" value="${esc(syncPassphrase)}" />
            </div>
            <div class="field-row">
              <button class="btn primary" id="btn-export-backup">${ICO.download} 导出加密备份</button>
              <button class="btn" id="btn-import-backup">${ICO.upload} 导入并增量合并</button>
            </div>
          </div>

          <div class="panel-card">
            <div class="panel-card-title">${ICO.sync} WebDAV 端到端加密云同步</div>
            <div class="panel-card-desc">兼容坚果云、Nextcloud、AList / OpenList、NAS 等标准 WebDAV 服务（公网强制 HTTPS，局域网支持 HTTP）。</div>
            <div class="field">
              <label>WebDAV 目录地址</label>
              <input id="wd-url" class="input" placeholder="例如 https://dav.jianguoyun.com/dav/muse-switcher/" value="${esc(wd.url)}" />
            </div>
            <div class="field-row">
              <div class="field" style="flex:1">
                <label>用户名</label>
                <input id="wd-user" class="input" value="${esc(wd.username)}" />
              </div>
              <div class="field" style="flex:1">
                <label>应用密码</label>
                <label><input id="wd-pass" type="checkbox" /> 在 Windows 安全窗口输入或更换密码（同地址和用户默认保留）</label>
              </div>
              <div class="field" style="flex:1">
                <label>同步文件名</label>
                <input id="wd-file" class="input" value="${esc(wd.filename)}" />
              </div>
            </div>
            <div class="field-row">
              <button class="btn" id="btn-wd-test">测试连接</button>
              <button class="btn primary" id="btn-wd-push">${ICO.upload} 加密上传</button>
              <button class="btn" id="btn-wd-pull">${ICO.download} 拉取合并</button>
            </div>
          </div>

          <div class="panel-card">
            <div class="panel-card-title">${ICO.puzzle} 从旧版 Chrome 扩展迁移</div>
            <div class="panel-card-desc">选择旧版扩展导出的 <code>muse-accounts-YYYY-MM-DD.json</code>，一键迁移全部账号与登录态到独立桌面容器。</div>
            <div><button class="btn" id="btn-import-legacy-chrome">${ICO.upload} 导入旧版扩展 JSON</button></div>
          </div>
        </div>
      </div>
    </main>
  `;
}

function renderSettingsStage(): string {
  if (!snapshot) return `<main class="stage"></main>`;
  const st = snapshot.settings;
  const upd = snapshot.updateState;
  const isChecking = upd?.status === "checking";
  const isUpdating = upd?.status === "downloading" || upd?.status === "installing";
  const pct = Math.round((upd?.progress || 0) * 100);

  const noticeHtml = localToast
    ? `<div class="notice-bar ${localToast.isError ? "error" : ""}" style="margin:0">${esc(localToast.text)}</div>`
    : snapshot.notice
      ? `<div class="notice-bar" style="margin:0">${esc(snapshot.notice)}</div>`
      : "";

  return `
    <main class="stage">
      <div class="stage-body">
        <div class="centered-canvas">
          <div class="canvas-header">
            <div>
              <h1>${t("settingsTitle", languagePref)}</h1>
              <p>Muse Space v${esc(snapshot.appVersion)} · ${isWinPlatform() ? "Native Windows Tauri + WebView2" : "Native macOS AppKit + WKWebView"}</p>
            </div>
          </div>
          ${isWinPlatform() ? '<div id="bridge-settings"></div>' : ''}
          ${isWinPlatform() ? universal.settings() : ""}
          ${noticeHtml}

          <div class="panel-card">
            <div class="panel-card-head">
              <div>
                <div class="panel-card-title">
                  ${ICO.sparkles} 软件更新与自动升级
                  <span class="badge muted">当前 v${esc(snapshot.appVersion)}</span>
                  ${
                    upd?.hasUpdate && upd.latestVersion
                      ? `<span class="badge">新版本 v${esc(upd.latestVersion)}</span>`
                      : upd?.status === "up_to_date"
                        ? `<span class="badge ok">已是最新</span>`
                        : ""
                  }
                </div>
                <div class="panel-card-desc">${esc(upd?.message || "从 GitHub Releases 检查新版本，并支持一键下载、自动替换与重启。")}</div>
              </div>
              <div class="field-row">
                <button class="btn sm" id="btn-check-updates" ${isChecking || isUpdating ? "disabled" : ""}>${ICO.refresh} ${isChecking ? "检查中…" : "检查更新"}</button>
                ${
                  upd?.hasUpdate
                    ? `<button class="btn sm primary" id="btn-open-update-modal-settings" ${isUpdating ? "disabled" : ""}>${ICO.download} ${isUpdating ? `更新中 ${pct}%` : "立即自动更新"}</button>`
                    : ""
                }
              </div>
            </div>
            ${
              isUpdating
                ? `<div class="update-banner">
                    <div class="quota-row"><strong data-upd-progress-msg="1">${esc(upd?.message || "正在更新…")}</strong><span data-upd-progress-pct="1">${pct}%</span></div>
                    <div class="quota-bar"><div class="quota-fill" data-upd-progress-bar="1" style="width:${pct}%"></div></div>
                  </div>`
                : ""
            }
            <div class="toggle-row" style="border-top:1px solid var(--border);padding-top:10px">
              <div>
                <strong>启动时自动检查更新</strong>
                <small>后台静默检测 GitHub Releases 新版本，有更新时在顶部栏轻提示。</small>
              </div>
              <input type="checkbox" class="switch" id="set-auto-updates" ${st.autoCheckUpdates !== false ? "checked" : ""} />
            </div>
          </div>

          <div class="panel-card">
            <div class="panel-card-title">常规与保活</div>
            <div class="toggle-row">
              <div>
                <strong>工具权限自动审批（Muse 前台与后台保活账号）</strong>
                <small>自动点击单次授权按钮（「允许一次」「允许」等），严格拦截删除、退出、支付、改密等高危操作。</small>
              </div>
              <input type="checkbox" class="switch" id="set-auto-approve" ${st.autoApprove ? "checked" : ""} />
            </div>
            <div class="toggle-row">
              <div>
                <strong>同网络最大预热账号数</strong>
                <small>未单独配置代理的账号共用同一网络出口；默认最多预热 2 个最近使用的账号，兼顾秒切与账号安全。配置了独立代理的账号不受此上限限制。</small>
              </div>
              <select id="set-same-proxy-limit" class="select" style="width:168px">
                ${[
                  { v: 1, label: "仅当前 1 个（最稳妥）" },
                  { v: 2, label: "最多 2 个（推荐）" },
                  { v: 3, label: "最多 3 个（更流畅）" },
                  { v: 8, label: "最多 8 个（全预热）" },
                ]
                  .map((opt) => {
                    const cur = st.isolateSameProxyKeepAlive ? 1 : (st.sameProxyWarmLimit ?? 2);
                    const matched = cur === opt.v || (opt.v === 8 && cur > 3);
                    return `<option value="${opt.v}" ${matched ? "selected" : ""}>${opt.label}</option>`;
                  })
                  .join("")}
              </select>
            </div>
            <div class="toggle-row">
              <div>
                <strong>后台账号静默休眠（降低同 IP 风控）</strong>
                <small>切走后自动暂停隐藏账号的后台长连接与心跳请求，减少同网络下的并发活动并节省内存与电量；切回时自动无感恢复。</small>
              </div>
              <input type="checkbox" class="switch" id="set-pause-bg-conns" ${st.pauseBackgroundConnections !== false ? "checked" : ""} />
            </div>
            <div class="toggle-row">
              <div>
                <strong>后台任务完成与授权提醒（macOS 系统通知）</strong>
                <small>当后台或最小化的 Muse 账号完成回复，或等待授权确认时，发送系统通知，点击直达对应账号。</small>
              </div>
              <input type="checkbox" class="switch" id="set-desktop-notify" ${st.desktopNotifications !== false ? "checked" : ""} />
            </div>
            <div class="toggle-row">
              <div>
                <strong>关闭窗口时最小化到系统托盘</strong>
                <small>保留菜单栏快捷入口与后台保活状态。</small>
              </div>
              <input type="checkbox" class="switch" id="set-tray" ${st.minimizeToTray ? "checked" : ""} />
            </div>
            <div class="toggle-row">
              <div>
                <strong>后台静默保活 / 额度巡检间隔</strong>
                <small>设为 0 表示仅手动刷新。</small>
              </div>
              <select id="set-sync-interval" class="select" style="width:140px">
                ${[0, 5, 15, 30, 60]
                  .map(
                    (m) =>
                      `<option value="${m}" ${st.silentSyncIntervalMins === m ? "selected" : ""}>${m === 0 ? "仅手动 (0)" : `每 ${m} 分钟`}</option>`
                  )
                  .join("")}
              </select>
            </div>
            <div class="toggle-row">
              <div>
                <strong>${t("settingsLangTitle", languagePref)}</strong>
                <small>${t("settingsLangDesc", languagePref)}</small>
              </div>
              <select id="set-language" class="select" style="width:140px">
                <option value="auto" ${languagePref === "auto" ? "selected" : ""}>${t("settingsLangAuto", languagePref)}</option>
                <option value="zh-CN" ${languagePref === "zh-CN" ? "selected" : ""}>简体中文</option>
                <option value="en-US" ${languagePref === "en-US" ? "selected" : ""}>English</option>
              </select>
            </div>
            <div class="toggle-row">
              <div>
                <strong>${t("settingsThemeTitle", languagePref)}</strong>
                <small>${t("settingsThemeDesc", languagePref)}</small>
              </div>
              <select id="set-theme" class="select" style="width:140px">
                <option value="system" ${st.theme === "system" ? "selected" : ""}>${t("settingsThemeAuto", languagePref)}</option>
                <option value="light" ${st.theme === "light" ? "selected" : ""}>${t("settingsThemeLight", languagePref)}</option>
                <option value="dark" ${st.theme === "dark" ? "selected" : ""}>${t("settingsThemeDark", languagePref)}</option>
              </select>
            </div>
            <div class="toggle-row">
              <div>
                <strong>${bi("随头像动态强调色（可选）", "Dynamic Avatar Accent (Optional)")}</strong>
                <small>${bi("开启后自动提取当前 Muse 头像主色调微调界面强调色；关闭则保持默认主题色。", "Subtly adapts accent color from active Muse avatar; off keeps default accent.")}</small>
              </div>
              <input type="checkbox" class="switch" id="set-dynamic-accent" ${dynamicAvatarAccent ? "checked" : ""} />
            </div>
            <div class="toggle-row">
              <div>
                <strong>${t("settingsPinTitle", languagePref)}</strong>
                <small>${t("settingsPinDesc", languagePref)}</small>
              </div>
              <div class="field-row" style="gap:6px">
                <button class="btn sm" id="btn-open-pin-setup">${ICO.lock} ${privacyPin ? t("settingsPinChange", languagePref) : t("settingsPinSet", languagePref)}</button>
                ${privacyPin ? `<button class="btn sm" id="btn-settings-lock-now">${t("settingsPinLockNow", languagePref)}</button>` : ""}
                ${privacyPin ? `<button class="btn sm danger" id="btn-clear-pin">${t("settingsPinClear", languagePref)}</button>` : ""}
              </div>
            </div>
          </div>

          <div class="panel-card">
            <div class="panel-card-title">Muse 站点选择器适配器覆盖（高级）</div>
            <div class="panel-card-desc">当 muse.ai 前端 DOM 更新导致群聊无法定位输入框或回复区域时，可在此覆盖选择器配置（JSON 数组）。</div>
            <textarea id="site-adapters-json" class="textarea mono" rows="8" placeholder="留空表示使用内置 Muse 适配规则…">${esc(snapshot.siteAdapters.overrideJson || JSON.stringify(snapshot.siteAdapters.adapters[0], null, 2))}</textarea>
            <div class="field-row">
              <button class="btn primary" id="btn-save-adapters">保存适配覆盖</button>
              <button class="btn" id="btn-reset-adapters">恢复默认</button>
            </div>
          </div>

          <div class="panel-card">
            <div class="panel-card-title">本地数据目录</div>
            ${isWinPlatform() ? '<button class="btn" id="btn-export-debug">导出调试日志</button> <span class="hint-text">复制 debug.log 路径（首次抓取后生成）</span>' : ''}
            <div class="hint-text skills-path">数据目录：<code>${esc(snapshot.userDataDir)}</code><br/>Skills 目录：<code>${esc(snapshot.skillsDir)}</code></div>
          </div>
        </div>
      </div>
    </main>
  `;
}

// ------------------------------------------------------------------ Modals

function renderModal(): string {
  if (!modal || !snapshot) return "";

  const modalBoxCls = modalNeedsAnim ? "modal-box animate-in" : "modal-box";

  if (modal.kind === "confirm") {
    return `
      <dialog class="confirm-box" aria-labelledby="confirm-message">
        <div id="confirm-message">${esc(modal.message)}</div>
        <div class="modal-foot">
          <button class="btn" id="btn-cancel-modal">取消</button>
          ${modal.clearContext ? '<button class="btn" id="btn-clear-context">清空</button>' : ""}
          <button class="btn" id="btn-accept" autofocus>${modal.clearContext ? "保留" : "确定"}</button>
        </div>
      </dialog>`;
  }

  if (modal.kind === "downloads") {
    const items = snapshot.downloads || [];
    const hasFinished = items.some((d) => d.status !== "downloading");
    const rowsHtml =
      items.length === 0
        ? `<div class="hint-text" style="padding:20px 0;text-align:center">当前没有下载记录</div>`
        : items
            .map((d) => {
              const isDl = d.status === "downloading";
              const isDone = d.status === "done";
              const isErr = d.status === "error";
              const hasTot = (d.totalBytes || 0) > 0;
              const pct = hasTot ? Math.min(100, Math.round((d.receivedBytes / d.totalBytes) * 100)) : 0;
              const meta = isDl
                ? hasTot
                  ? `${formatDownloadSize(d.receivedBytes)} / ${formatDownloadSize(d.totalBytes)} (${pct}%)`
                  : `${formatDownloadSize(d.receivedBytes)} · 下载中…`
                : isDone
                  ? `已保存 · ${formatDownloadSize(d.totalBytes || d.receivedBytes)}`
                  : isErr
                    ? `下载失败：${d.error || "未知错误"}`
                    : "已取消";
              return `
                <div class="dl-modal-item" data-dl-item-id="${esc(d.id)}">
                  <div class="dl-modal-item-top">
                    <div class="dl-modal-item-info">
                      <div class="dl-modal-item-name" title="${esc(d.filename)}">${esc(d.filename)}</div>
                      <div class="dl-modal-item-meta ${isErr ? "danger" : ""}" data-dl-item-meta="${esc(d.id)}">${esc(meta)}</div>
                    </div>
                    <div class="dl-modal-item-ops">
                      ${
                        isDl
                          ? `<button class="btn xs" data-cancel-download="${esc(d.id)}">取消</button>`
                          : isDone
                            ? `<button class="btn xs primary" data-reveal-download="${esc(d.path)}">${revealInFolderLabel()}</button>`
                            : ""
                      }
                    </div>
                  </div>
                  ${
                    isDl
                      ? `<div class="quota-bar"><div class="quota-fill ${hasTot ? "" : "syncing"}" data-dl-item-bar="${esc(d.id)}" style="width:${hasTot ? pct : 36}%"></div></div>`
                      : ""
                  }
                </div>
              `;
            })
            .join("");

    return `
      <div class="modal-backdrop" id="modal-backdrop">
        <div class="${modalBoxCls}">
          <div class="modal-head">
            <span>下载管理 · 保存至「下载」文件夹</span>
            <button class="icon-op" id="btn-close-modal">${ICO.close}</button>
          </div>
          <div class="modal-body">
            <div class="dl-modal-list">${rowsHtml}</div>
          </div>
          <div class="modal-foot">
            ${hasFinished ? `<button class="btn" id="btn-clear-downloads">清空已完成</button>` : ""}
            <button class="btn" id="btn-open-downloads-dir">打开下载文件夹</button>
            <button class="btn primary" id="btn-cancel-modal">关闭</button>
          </div>
        </div>
      </div>
    `;
  }

  if (modal.kind === "update") {
    const upd = snapshot.updateState;
    const isBusy = upd?.status === "downloading" || upd?.status === "installing" || upd?.status === "checking";
    const pct = Math.round((upd?.progress || 0) * 100);
    return `
      <div class="modal-backdrop" id="modal-backdrop">
        <div class="${modalBoxCls}">
          <div class="modal-head">
            <span>软件更新 · Muse Space</span>
            <button class="icon-op" id="btn-close-modal">${ICO.close}</button>
          </div>
          <div class="modal-body">
            <div class="field-row" style="flex-wrap:wrap">
              <span class="badge muted">当前 v${esc(snapshot.appVersion)}</span>
              ${
                upd?.latestVersion
                  ? `${ICO.arrowRight}<span class="badge ${upd.hasUpdate ? "" : "ok"}">最新 v${esc(upd.latestVersion)}</span>`
                  : ""
              }
              ${upd?.assetSize ? `<span class="hint-text">安装包约 ${esc(formatBytes(upd.assetSize))}</span>` : ""}
            </div>
            ${upd?.releaseTitle ? `<div style="font-weight:700;font-size:14px">${esc(upd.releaseTitle)}</div>` : ""}
            ${
              upd?.status === "downloading" || upd?.status === "installing"
                ? `<div class="update-banner">
                    <div class="quota-row"><strong data-upd-progress-msg="1">${esc(upd.message || "正在自动更新…")}</strong><span data-upd-progress-pct="1">${pct}%</span></div>
                    <div class="quota-bar"><div class="quota-fill" data-upd-progress-bar="1" style="width:${pct}%"></div></div>
                  </div>`
                : upd?.status === "error"
                  ? `<div class="update-error-banner">
                      <strong>⚠️ 自动更新失败（未重启）</strong>
                      <div>${esc(upd.message || "网络连接中断，下载未完成")}</div>
                      <div class="err-tip">点击下方「重试自动更新」将自动启用兼容通道重试；若网络仍受限，可点「前往 GitHub」手动下载安装包覆盖安装。</div>
                    </div>`
                  : `<div class="hint-text">${esc(upd?.message || "")}</div>`
            }
            ${
              upd?.releaseNotes
                ? `<div class="release-notes-box">${esc(upd.releaseNotes)}</div>`
                : ""
            }
          </div>
          <div class="modal-foot">
            ${
              upd?.releaseUrl
                ? `<button class="btn" id="btn-open-release-url">前往 GitHub</button>`
                : ""
            }
            ${
              upd?.hasUpdate && upd.downloadUrl
                ? `<button class="btn" id="btn-dismiss-update-later" ${isBusy ? "disabled" : ""}>稍后再说</button>
                   <button class="btn primary" id="btn-install-update-now" ${isBusy ? "disabled" : ""}>${ICO.download} ${isBusy ? "正在更新…" : upd.status === "error" ? "重试自动更新" : "立即自动更新并重启"}</button>`
                : `<button class="btn" id="btn-modal-recheck" ${isBusy ? "disabled" : ""}>${ICO.refresh} 重新检查</button>
                   <button class="btn primary" id="btn-cancel-modal">知道了</button>`
            }
          </div>
        </div>
      </div>
    `;
  }

  if (modal.kind === "account_type") {
    return `<div class="modal-backdrop" id="modal-backdrop"><div class="modal-box" style="width:min(380px,94vw)">
      <div class="modal-head">${t("addAccount", languagePref)}<button class="icon-op" id="btn-close-modal">${ICO.close}</button></div>
      <div class="modal-body"><button class="btn" id="add-muse">Muse account</button>
        <button class="btn" id="add-agent">External account</button></div></div></div>`;
  }

  if (modal.kind === "account") {
    const suggestedChrome = suggestChromeProfile(modal.alias);
    const modalToastHtml = localToast
      ? `<div class="notice-bar ${localToast.isError ? "error" : ""}" style="margin:0">${esc(localToast.text)}</div>`
      : "";
    return `
      <div class="modal-backdrop" id="modal-backdrop">
        <div class="modal-box">
          <div class="modal-head">
            <span>${modal.editingId ? "账号设置与 Cookie 导入" : "新增 Muse 账号"}</span>
            <button class="icon-op" id="btn-close-modal">${ICO.close}</button>
          </div>
          <div class="modal-body">
            ${modalToastHtml}
            ${modal.editingId && isWinPlatform() ? `<button class="btn sm" id="refresh-avatar" data-id="${esc(modal.editingId)}">重新获取头像</button>` : ""}
            <div class="field">
              <label>账号名称 / 备注名（留空则自动识别邮箱）</label>
              <input id="m-acc-alias" class="input" placeholder="例如 Muse 主号 / work@gmail.com" value="${esc(modal.alias)}" />
            </div>
            <div class="field">
              <label for="m-acc-color">账号颜色（头像与账号标识）</label>
              <input id="m-acc-color" type="color" list="acc-palette" value="${modal.color || '#c96f4a'}" />
              <datalist id="acc-palette">${Object.entries(ACCOUNT_COLORS).map(([name,color]) => `<option value="${color}">${name}</option>`).join("")}</datalist>
            </div>
            ${modal.editingId ? `
            <div class="field">
              <label>登录关联邮箱（修改后自动锁定，不会被 Muse 内绑定的收发信邮箱覆盖）</label>
              <input id="m-acc-email" class="input" placeholder="留空则重新从 Meta 账户中心自动识别" value="${esc(modal.email)}" />
            </div>` : ""}
            <div class="field">
              <label>备注说明（选填）</label>
              <input id="m-acc-note" class="input" placeholder="如：Plus 订阅 / 备用号" value="${esc(modal.note)}" />
            </div>
            <div class="field">
              <label>分组标签（选填，多个标签用逗号分隔）</label>
              <input id="m-acc-tags" class="input" placeholder="例如：主力, 调研, 免费备用" value="${esc(modal.tags)}" />
            </div>
            <div class="field">
              <label>独立代理（选填，支持 HTTP / SOCKS5，如 http://127.0.0.1:7890）</label>
              <div class="field-row">
                <input id="m-acc-proxy" class="input" placeholder="留空则跟随系统代理" value="${esc(modal.proxyUrl)}" />
                <button class="btn sm" id="btn-test-proxy">测试连接</button>
              </div>
              ${modal.proxyTestMsg ? `<div class="hint-text">${esc(modal.proxyTestMsg)}</div>` : ""}
            </div>
            <div class="field">
              <label for="m-acc-chrome-profile">Chrome Profile（Muse for Chrome）</label>
              <div class="field-row">
                <input id="m-acc-chrome-profile" class="input" placeholder="${esc(chromeProfilePlaceholder(modal.alias))}" value="${esc(modal.chromeProfile)}" />
                ${suggestedChrome && !modal.chromeProfile.trim() ? `<button type="button" class="btn sm" id="btn-fill-chrome-profile">填入 ${esc(suggestedChrome)}</button>` : ""}
                ${modal.editingId ? `<button type="button" class="btn sm" id="btn-open-chrome-profile">${ICO.globe} 打开 Chrome（Muse for Chrome）</button>` : ""}
              </div>
              ${suggestedChrome && !modal.chromeProfile.trim() ? `<div class="hint-text">按名称建议：${esc(suggestedChrome)}（留空不自动覆盖，可点右侧填入）</div>` : ""}
            </div>
            <div class="field">
              <label>自定义时区（选填，如 America/Los_Angeles、Asia/Shanghai）</label>
              <input id="m-acc-tz" class="input" placeholder="留空跟随系统时区" value="${esc(modal.timezone)}" />
            </div>
            <div class="field">
              <label>导入 Cookie（可选，支持 JSON 数组 / Netscape cookies.txt / HTTP Cookie 请求头）</label>
              <textarea id="m-acc-cookie" class="textarea mono" rows="4" placeholder="粘贴 muse.ai（及可选 meta.com）Cookie，系统自动过滤其他域名…">${esc(modal.cookieText)}</textarea>
              <div class="hint-text">提示：同时包含 .muse.ai 与 .meta.com Cookie 时，可自动识别真实邮箱。</div>
            </div>
          </div>
          <div class="modal-foot">
            <button class="btn" id="btn-cancel-modal">取消</button>
            <button class="btn primary" id="btn-submit-account">${modal.editingId ? "保存修改" : "创建并打开"}</button>
          </div>
        </div>
      </div>
    `;
  }

  if (modal.kind === "group") {
    const allCandidates: Array<{ key: MemberKey; label: string; tag: string }> = [
      ...snapshot.accounts.map((a) => ({
        key: { kind: "muse" as const, id: a.id },
        label: a.alias,
        tag: "Muse",
      })),
      ...snapshot.externalAgents
        .filter((e) => e.kind !== "web")
        .map((e) => ({
          key: { kind: (e.kind === "openai_api" ? "api" : "cli") as MemberKind, id: e.id },
          label: e.name,
          tag: e.kind === "openai_api" ? "API" : "CLI",
        })),
    ];

    return `
      <div class="modal-backdrop" id="modal-backdrop">
        <div class="modal-box">
          <div class="modal-head">
            <span>${modal.editingId ? "编辑群聊" : "新建群聊"}</span>
            <button class="icon-op" id="btn-close-modal">${ICO.close}</button>
          </div>
          <div class="modal-body">
            <div class="field">
              <label>群聊名称</label>
              <input id="m-grp-name" class="input" placeholder="例如：架构评审组 / Muse 讨论群" value="${esc(modal.name)}" />
            </div>
            <div class="field">
              <button class="btn xs" id="btn-manage-ext">${ICO.terminal} ${bi("外部 Agent", "External Agents")}</button>
              <label>选择群成员（可多选 Muse 账号与外部 API/CLI Agent）</label>
              <div class="member-check-list">
                ${
                  allCandidates.length === 0
                    ? `<div class="hint-text">暂无可选账号或外部 Agent，请先添加。</div>`
                    : allCandidates
                        .map((c) => {
                          const mid = memberId(c.key);
                          const checked = modal!.kind === "group" && modal!.members.some((m) => memberId(m) === mid);
                          return `
                            <label class="member-check-item">
                              <input type="checkbox" data-grp-member="${esc(mid)}" ${checked ? "checked" : ""} />
                              <span>${esc(c.label)}</span>
                              <span class="badge muted">${c.tag}</span>
                            </label>
                          `;
                        })
                        .join("")
                }
              </div>
            </div>
          </div>
          <div class="modal-foot">
            <button class="btn" id="btn-cancel-modal">取消</button>
            <button class="btn primary" id="btn-submit-group">保存群聊</button>
          </div>
        </div>
      </div>
    `;
  }

  if (modal.kind === "external_agents") {
    const existingHtml =
      snapshot.externalAgents.filter(e => e.kind !== "web").length === 0
        ? `<div class="hint-text">${bi("尚未添加外部 Agent。", "No external agents yet.")}</div>`
        : snapshot.externalAgents.filter(e => e.kind !== "web")
            .map(
              (e) => `
            <div class="field-row" style="padding:7px 10px;border:1px solid var(--border);border-radius:9px;background:var(--panel-subtle)">
              <span class="badge">${e.kind === "openai_api" ? "API" : "CLI"}</span>
              <strong style="flex:1">${esc(e.name)}</strong>
              <span class="hint-text" style="max-width:230px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(e.kind === "openai_api" ? e.model : `${e.command} ${e.args.join(" ")}`)}</span>
              <button class="icon-op" data-edit-ext="${esc(e.id)}" title="${bi("编辑", "Edit")}">${ICO.edit}</button>
              <button class="icon-op danger" data-del-ext="${esc(e.id)}" title="删除">${ICO.trash}</button>
            </div>
          `
            )
            .join("");

    return `
      <div class="modal-backdrop" id="modal-backdrop">
        <div class="modal-box">
          <div class="modal-head">
            <span>${bi("外部 Agent 管理", "External Agents")}</span>
            <button class="icon-op" id="btn-close-modal">${ICO.close}</button>
          </div>
          <div class="modal-body">
            ${modal.manage ? `<div style="display:flex;flex-direction:column;gap:6px">${existingHtml}</div><div class="divider-h"></div>` : ""}
            <div class="field-row" style="flex-wrap:wrap">
              <span style="font-size:12px;font-weight:600">快速填充：</span>
              <button class="btn xs" data-ext-preset="openai">OpenAI</button>
              <button class="btn xs" data-ext-preset="deepseek">DeepSeek</button>
              <button class="btn xs" data-ext-preset="ollama">Ollama 本地</button>
              <button class="btn xs" data-ext-preset="claude">Claude CLI</button>
              <button class="btn xs" data-ext-preset="codex">Codex CLI</button>
            </div>
            <div class="field-row">
              <div class="field" style="flex:1">
                <label>类型</label>
                <select id="m-ext-kind" class="select">
                  <option value="openai_api" ${modal.agentKind === "openai_api" ? "selected" : ""}>OpenAI 兼容 API</option>
                  <option value="web" ${modal.agentKind === "web" ? "selected" : ""}>Web</option>
                  <option value="local_cli" ${modal.agentKind === "local_cli" ? "selected" : ""}>本地 CLI 工具</option>
                </select>
              </div>
              <div class="field" style="flex:1">
                <label>成员名称</label>
                <input id="m-ext-name" class="input" value="${esc(modal.name)}" placeholder="如 DeepSeek / Claude-Code" />
              </div>
            </div>
            ${
              modal.agentKind === "web" ? `<div class="field"><label>Web URL</label><input id="m-ext-url" class="input" type="url" value="${esc(modal.baseUrl)}" placeholder="https://" /></div>` : modal.agentKind === "openai_api"
                  ? `
              <div class="field">
                <label>API Base URL</label>
                <input id="m-ext-url" class="input" value="${esc(modal.baseUrl)}" placeholder="https://api.openai.com/v1" />
              </div>
              <div class="field-row">
                <div class="field" style="flex:1">
                  <label>Model</label>
                  <input id="m-ext-model" class="input" value="${esc(modal.model)}" placeholder="gpt-4o / deepseek-chat" />
                </div>
                <div class="field" style="flex:1">
                  <label>API Key</label>
                  <label><input id="m-ext-key" type="checkbox" ${modal.editingId ? "" : "checked"} /> 在 Windows 密码栏输入或更换 Key（同地址默认保留）</label>
                </div>
              </div>
            `
                : `
              <div class="field-row">
                <div class="field" style="flex:1">
                  <label>CLI 命令</label>
                  <input id="m-ext-cmd" class="input" value="${esc(modal.command)}" placeholder="claude / codex" />
                </div>
                <div class="field" style="flex:1">
                  <label>参数（空格分隔，可用 {prompt}）</label>
                  <input id="m-ext-args" class="input" value="${esc(modal.args)}" placeholder="-p 或 exec {prompt}" />
                </div>
              </div>
              <div class="field">
                <label>工作目录（选填）</label>
                <input id="m-ext-workdir" class="input" value="${esc(modal.workdir)}" placeholder="/path/to/project" />
              </div>
            `
            }
          </div>
          <div class="modal-foot">
            <button class="btn" id="btn-cancel-modal">关闭</button>
            <button class="btn primary" id="btn-submit-ext">${ICO.plus} ${modal.editingId ? bi("保存修改", "Save changes") : bi("添加成员", "Add")}</button>
          </div>
        </div>
      </div>
    `;
  }

  if (modal.kind === "group_knowledge") {
    const gkModal = modal;
    const g = snapshot.groupChats.find((x) => x.id === gkModal.groupId) || getActiveGroup();
    const tabContent =
      gkModal.tab === "context"
        ? `
          <div class="field">
            <label>共享背景上下文（自动同步给所有群成员）</label>
            <textarea id="m-gk-ctx" class="textarea" rows="8" placeholder="输入项目背景、目标约束或已沉淀的讨论结论…">${esc(gkModal.sharedContext)}</textarea>
          </div>
        `
        : gkModal.tab === "skills"
          ? `
            <div class="field-row" style="flex-wrap:wrap">
              <span style="font-size:12px;font-weight:600">从全局 Skill 库一键引入：</span>
              ${snapshot.skills
                .map((sk) => {
                  const added = gkModal.sharedSkills.some((s) => s.name === sk.name);
                  return `<button class="btn xs" data-gk-import-skill="${esc(sk.id)}" ${added ? "disabled" : ""}>${added ? "✓" : "+"} ${esc(sk.name)}</button>`;
                })
                .join("")}
            </div>
            <div style="display:flex;flex-direction:column;gap:8px">
              ${
                gkModal.sharedSkills.length === 0
                  ? `<div class="hint-text">当前群聊暂未挂载技能，点击上方按钮从 Skill 库引入。</div>`
                  : gkModal.sharedSkills
                      .map(
                        (s, idx) => `
                      <div class="panel-card" style="padding:11px">
                        <div class="panel-card-head">
                          <label class="field-row">
                            <input type="checkbox" class="switch" data-gk-toggle-skill="${idx}" ${s.enabled ? "checked" : ""} />
                            <strong>${esc(s.name)}</strong>
                          </label>
                          <button class="icon-op danger" data-gk-del-skill="${idx}" title="移除">${ICO.trash}</button>
                        </div>
                        <div class="hint-text">${esc(s.content.slice(0, 140))}</div>
                      </div>
                    `
                      )
                      .join("")
              }
            </div>
          `
          : `
            <div style="display:flex;flex-direction:column;gap:8px">
              ${(g?.members || [])
                .map((m) => {
                  const mid = memberId(m);
                  return `
                    <div class="field">
                      <label>${esc(resolveMemberName(m))}</label>
                      <input class="input" data-gk-role="${esc(mid)}" placeholder="例如：资深架构师 / 安全审计官 / 产品经理" value="${esc(gkModal.memberRoles[mid] || "")}" />
                    </div>
                  `;
                })
                .join("")}
            </div>
          `;

    return `
      <div class="modal-backdrop" id="modal-backdrop">
        <div class="modal-box">
          <div class="modal-head">
            <span>群聊知识库、技能与角色</span>
            <button class="icon-op" id="btn-close-modal">${ICO.close}</button>
          </div>
          <div class="modal-body">
            <div class="tabs-row">
              <button class="btn sm ${gkModal.tab === "context" ? "primary" : ""}" data-gk-tab="context">共享上下文</button>
              <button class="btn sm ${gkModal.tab === "skills" ? "primary" : ""}" data-gk-tab="skills">群聊技能 (${gkModal.sharedSkills.filter((s) => s.enabled).length})</button>
              <button class="btn sm ${gkModal.tab === "roles" ? "primary" : ""}" data-gk-tab="roles">成员角色</button>
            </div>
            ${tabContent}
          </div>
          <div class="modal-foot">
            <button class="btn" id="btn-cancel-modal">取消</button>
            <button class="btn primary" id="btn-submit-gk">保存配置</button>
          </div>
        </div>
      </div>
    `;
  }

  if (modal.kind === "skill_editor") {
    return `
      <div class="modal-backdrop" id="modal-backdrop">
        <div class="modal-box">
          <div class="modal-head">
            <span>${modal.editingId ? "编辑 Skill" : "新建自定义 Skill"}</span>
            <button class="icon-op" id="btn-close-modal">${ICO.close}</button>
          </div>
          <div class="modal-body">
            <div class="field-row">
              <div class="field" style="flex:1">
                <label>技能名称</label>
                <input id="m-sk-name" class="input" placeholder="如：代码安全审查" value="${esc(modal.name)}" />
              </div>
              <div class="field" style="flex:1">
                <label>Slash 触发词 (/slug)</label>
                <input id="m-sk-slug" class="input" placeholder="如：sec-review" value="${esc(modal.slug)}" />
              </div>
            </div>
            <div class="field-row">
              <div class="field" style="flex:1">
                <label>分类</label>
                <input id="m-sk-cat" class="input" placeholder="工程 / 调研 / 写作" value="${esc(modal.category)}" />
              </div>
              <div class="field" style="flex:1">
                <label>生效范围</label>
                <select id="m-sk-scope" class="select">
                  <option value="global" ${modal.scope === "global" ? "selected" : ""}>全局（Muse 对话 + 群聊）</option>
                  <option value="muse_chat" ${modal.scope === "muse_chat" ? "selected" : ""}>仅 Muse 对话</option>
                  <option value="group_chat" ${modal.scope === "group_chat" ? "selected" : ""}>仅群聊</option>
                </select>
              </div>
            </div>
            <div class="field">
              <label>简短描述</label>
              <input id="m-sk-desc" class="input" value="${esc(modal.description)}" placeholder="一句话说明这个技能做什么" />
            </div>
            <div class="field">
              <label>技能指令正文（支持 {{input}} 占位符）</label>
              <textarea id="m-sk-content" class="textarea" rows="6" placeholder="输入详细的提示词或工作流指令…">${esc(modal.content)}</textarea>
            </div>
          </div>
          <div class="modal-foot">
            <button class="btn" id="btn-cancel-modal">取消</button>
            <button class="btn primary" id="btn-submit-skill">保存 Skill</button>
          </div>
        </div>
      </div>
    `;
  }

  if (modal.kind === "plugin_install") {
    return `
      <div class="modal-backdrop" id="modal-backdrop">
        <div class="modal-box">
          <div class="modal-head">
            <span>安装自定义 Muse 插件（JSON 清单）</span>
            <button class="icon-op" id="btn-close-modal">${ICO.close}</button>
          </div>
          <div class="modal-body">
            <div class="field-row">
              <span class="hint-text" style="flex:1">支持声明 <code>customCss</code>、<code>slashCommands</code>、<code>webhooks</code> 与 <code>bundledSkills</code>。</span>
              <button class="btn xs" id="btn-fill-sample-plugin">填入示例插件</button>
            </div>
            <textarea id="m-pl-json" class="textarea mono" rows="13" placeholder="粘贴插件清单 JSON…">${esc(modal.rawJson)}</textarea>
          </div>
          <div class="modal-foot">
            <button class="btn" id="btn-cancel-modal">取消</button>
            <button class="btn primary" id="btn-submit-plugin">验证并安装</button>
          </div>
        </div>
      </div>
    `;
  }

  if (modal.kind === "plugin_config") {
    const pcModal = modal;
    const pl = snapshot.plugins.find((p) => p.id === pcModal.pluginId);
    return `
      <div class="modal-backdrop" id="modal-backdrop">
        <div class="modal-box">
          <div class="modal-head">
            <span>配置插件：${esc(pl?.name || pcModal.pluginId)}</span>
            <button class="icon-op" id="btn-close-modal">${ICO.close}</button>
          </div>
          <div class="modal-body">
            ${
              pcModal.pluginId === "builtin-auto-approve"
                ? `
              <div class="field">
                <label>点击冷却时间（毫秒）</label>
                <input id="m-pc-cooldown" class="input" type="number" value="${pcModal.cooldownMs}" />
              </div>
              <div class="field">
                <label>额外拦截高危关键词（逗号分隔，命中则绝不自动点击）</label>
                <input id="m-pc-danger" class="input" value="${esc(pcModal.extraDanger)}" placeholder="例如：drop table, 生产环境, 格式化" />
              </div>
            `
                : pcModal.pluginId === "builtin-quota-keepalive"
                  ? `
              <div class="field">
                <label>后台巡检间隔（分钟，0 为仅手动）</label>
                <input id="m-pc-interval" class="input" type="number" min="0" max="120" value="${pcModal.intervalMins}" />
              </div>
            `
                  : `
              <div class="field">
                <label>注入到 Muse 页面的自定义 CSS</label>
                <textarea id="m-pc-css" class="textarea mono" rows="8">${esc(pcModal.customCss)}</textarea>
              </div>
            `
            }
          </div>
          <div class="modal-foot">
            <button class="btn" id="btn-cancel-modal">取消</button>
            <button class="btn primary" id="btn-submit-plugin-cfg">保存配置</button>
          </div>
        </div>
      </div>
    `;
  }

  if (modal.kind === "space_view") {
    const m = modal;
    return `
      <div class="modal-backdrop space-backdrop" id="modal-backdrop">
        <div class="modal-box space-view-box">
          <div class="modal-head">
            <span>${ICO.layers} ${esc(m.title)}</span>
            <button class="icon-op" id="btn-close-modal">${ICO.close}</button>
          </div>
          <div class="modal-body space-view-body">
            ${m.loading ? `<div class="hint-text" style="padding:28px 0;text-align:center">Loading space…</div>` : ""}
            ${m.error ? `<p class="hint-text">Space 内嵌打开失败：${esc(m.error)}</p>` : ""}
            ${m.native ? `<div class="space-frame space-native-slot"><div class="hint-text" style="padding:28px 0;text-align:center">Loading space…</div></div>` : ""}
            ${m.html ? `<iframe class="space-frame" title="${esc(m.title)}" sandbox="allow-scripts" referrerpolicy="no-referrer" style="zoom:${spaceZoom}" srcdoc="${esc(spaceDocument(m.slug,m.html,m.accountId))}"></iframe><div class="space-frame-mask" id="space-frame-mask"><div class="hint-text" style="padding:28px 0;text-align:center">Loading space…</div></div>` : ""}
          </div>
          <div class="modal-foot">
            ${[1,1.25,1.5].map(z=>`<button class="btn ${spaceZoom===z?'primary':''}" data-space-zoom="${z}">${Math.round(z*100)}%</button>`).join('')}
            <button class="btn" data-space-back="1">返回 Spaces</button>
            <button class="btn primary" id="btn-cancel-modal">${bi("关闭", "Close")}</button>
          </div>
        </div>
      </div>
    `;
  }

  if (modal.kind === "mail_view") {
    const m = modal;
    const rows = (m.threads||[]).map(t=>`<div class="panel-card" ${t.id?`data-mail-thread="${esc(t.id)}"`:''} style="padding:10px 12px;${t.id?'cursor:pointer':''}" title="查看线程">
      <div style="font-weight:600">${esc(t.subject)}</div>
      <div class="hint-text">${esc(t.from)}${t.date?' · '+esc(t.date):''}${t.count?' · '+t.count+' 封':''}</div>
      ${t.snippet?`<div class="hint-text">${esc(t.snippet)}</div>`:''}</div>`).join('');
    const detail = m.detail ? `<div style="font-weight:600;margin-bottom:8px">${esc(m.detail.subject||'')}</div>` +
      m.detail.messages.map(msg=>`<div class="panel-card" style="padding:10px 12px;margin-bottom:8px">
        <div class="hint-text">${esc(msg.from)}${msg.to?' → '+esc(msg.to):''}${msg.date?' · '+esc(msg.date):''}</div>
        ${msg.subject?`<div style="font-weight:600">${esc(msg.subject)}</div>`:''}
        <div style="white-space:pre-wrap;word-break:break-word;margin-top:6px">${esc(msg.body)}</div></div>`).join('') : '';
    return `
      <div class="modal-backdrop" id="modal-backdrop">
        <div class="modal-box" style="width:min(760px,96vw)">
          <div class="modal-head"><span>${ICO.mail} ${esc(m.alias)} · Muse 邮箱${m.address?' · '+esc(m.address):''}</span>
            <button class="icon-op" id="btn-close-modal">${ICO.close}</button></div>
          <div class="modal-body board-scroll" style="max-height:62vh;overflow-y:auto">
            ${m.loading?'<div class="hint-text" style="padding:28px 0;text-align:center">正在通过网关读取邮箱…</div>':''}
            ${m.error?`<p class="hint-text">邮箱读取失败：${esc(m.error)}</p>`:''}
            ${m.detailLoading?'<div class="hint-text" style="padding:28px 0;text-align:center">正在读取线程…</div>'
              : m.detailError?`<p class="hint-text">线程读取失败：${esc(m.detailError)}</p>`
              : m.detail?detail
              : !m.loading && !m.error && !rows?'<p class="hint-text">收件箱是空的。</p>':rows}
          </div>
          <div class="modal-foot">${m.detail||m.detailLoading||m.detailError?'<button class="btn" data-mail-back="1">返回列表</button>':''}<button class="btn primary" id="btn-cancel-modal">${bi("关闭","Close")}</button></div>
        </div>
      </div>`;
  }

  if (modal.kind === "tasks") {
    const spaces = modal.spaces;
    const items = modal.items;
    const taskName = (it:BoardItem) => {
      const {title,detail} = taskLabel(it.title,it.detail);
      return esc(title) + (detail ? ` - <small class="task-detail">${esc(detail)}</small>` : '');
    };
    const startsGroup = (i:number) => i > 0 && items[i-1].accountId !== items[i].accountId;
    const rows = !spaces && modal.items.length ? `<table class="task-table">
      <thead><tr><th>${bi('账号','Account')}</th><th>${bi('任务名','Task')}</th><th>${bi('周期','Schedule')}</th><th>${bi('下次时间','Next run')}</th></tr></thead>
      <tbody>${items.map((it,i)=>`<tr class="${startsGroup(i)?'group-start':''}"><td><button class="btn xs" data-task-open-acc="${esc(it.accountId)}">${esc(it.accountAlias)}</button></td>
        <td>${taskName(it)}</td><td>${esc(it.schedule ? formatSchedule(it.schedule) : '—')}</td><td>${esc(it.nextRun||'Paused')}</td></tr>`).join('')}</tbody></table>` : modal.items
      .map(
        (it,i) => `
          ${startsGroup(i)?'<hr class="muse-divider">':''}
          <div class="panel-card" style="padding:10px 12px">
            <div class="panel-card-head" style="margin-bottom:0">
              <div style="min-width:0">
                <div class="panel-card-title" style="font-size:13px">
                  <span class="badge">${esc(it.accountAlias)}</span>
                  ${spaces ? (/^(?:https:\/\/(?:[\w-]+\.)*muse\.ai\/|data:image\/(?:png|webp|jpeg);base64,)/i.test(it.icon||'') ? `<img width="24" height="24" alt="🗂️" src="${esc(it.icon)}">` : esc((it.icon?.length||0)<12?it.icon:'🗂️')) : ''}
                  <span>${esc(it.title)}</span>
                </div>
              </div>
              <button class="btn xs" data-path="${esc(it.path||'')}" ${spaces?`data-space-slug="${esc(spaceSlug(it))}" data-space-id="${esc(it.spaceId||'')}" data-space-title="${esc(it.title)}"`:''} data-task-open-acc="${esc(it.accountId)}">${spaces && it.path?"Open":t("tasksOpenAccount", languagePref)}</button>
            </div>
          </div>
        `
      )
      .join("");
    return `
      <div class="modal-backdrop" id="modal-backdrop">
        <div class="modal-box" style="width:min(96vw,${spaces?620:860}px)">
          <div class="modal-head">
            <span>${spaces?ICO.layers:ICO.calendar} ${spaces?"Spaces":t("tasksTitle", languagePref)}</span>
            <button class="icon-op" id="btn-close-modal">${ICO.close}</button>
          </div>
          <div class="modal-body board-scroll" style="max-height:420px;overflow-y:auto">
            ${rows || (spaces ? `<div class="hint-text" style="padding:20px 0;text-align:center">${bi('暂无缓存','No cached entries')}</div>` : "")}
            ${(modal.warnings||[]).map(w=>{const [head,...rest]=String(w).split('｜');return rest.length?`<details class="board-diag"><summary>${esc(head)}</summary><p>${esc(rest.join('｜'))}</p></details>`:`<p class="hint-text">${esc(w)}</p>`;}).join('')}
          </div>
          <div class="modal-foot">
            <button class="btn primary" id="btn-cancel-modal">${bi("关闭", "Close")}</button>
          </div>
        </div>
      </div>
    `;
  }

  if (modal.kind === "command_palette") {
    const q = modal.query.trim().toLowerCase();
    const accHits = snapshot.accounts.filter(
      (a) => !q || a.alias.toLowerCase().includes(q) || (a.email || "").toLowerCase().includes(q)
    );
    const actions: Array<{ id: string; label: string; hint: string }> = [
      { id: "mini", label: t("cmdMiniToggle", languagePref), hint: "⌘M" },
      { id: "tasks", label: t("cmdTasksOpen", languagePref), hint: "" },
      { id: "best", label: t("cmdBestQuota", languagePref), hint: "" },
      { id: "handoff", label: t("cmdHandoff", languagePref), hint: "" },
      { id: "zoom_in", label: t("cmdZoomIn", languagePref), hint: "⌘+" },
      { id: "zoom_out", label: t("cmdZoomOut", languagePref), hint: "⌘-" },
      { id: "zoom_reset", label: t("cmdZoomReset", languagePref), hint: "⌘0" },
      { id: "theme", label: t("cmdTheme", languagePref), hint: "" },
      { id: "lang", label: t("cmdLang", languagePref), hint: "" },
      ...(privacyPin ? [{ id: "lock", label: t("cmdLock", languagePref), hint: "" }] : []),
    ].filter((a) => !q || a.label.toLowerCase().includes(q) || a.id.includes(q));
    const hasAny = accHits.length > 0 || actions.length > 0;
    return `
      <div class="modal-backdrop" id="modal-backdrop">
        <div class="modal-box" style="max-width:520px">
          <div class="modal-head">
            <span>${ICO.search} ${t("cmdTitle", languagePref)}</span>
            <button class="icon-op" id="btn-close-modal">${ICO.close}</button>
          </div>
          <div class="modal-body">
            <input id="cmd-palette-input" class="input" placeholder="${t("cmdPlaceholder", languagePref)}" value="${esc(modal.query)}" autofocus />
            <div class="cmd-list">
              ${
                !hasAny
                  ? `<div class="hint-text" style="padding:18px 8px;text-align:center">${t("cmdEmpty", languagePref)}</div>`
                  : `
                ${
                  accHits.length > 0
                    ? `<div class="cmd-section-label">${t("cmdSectionAccounts", languagePref)}</div>` +
                      accHits
                        .map(
                          (a, i) => `
                        <button class="cmd-item ${i === 0 ? "active" : ""}" data-cmd-acc="${esc(a.id)}">
                          <span>${esc(a.alias)}</span>
                          <span class="cmd-item-sub">${esc(a.email || a.quotaText || "")}</span>
                        </button>
                      `
                        )
                        .join("")
                    : ""
                }
                ${
                  actions.length > 0
                    ? `<div class="cmd-section-label">${t("cmdSectionActions", languagePref)}</div>` +
                      actions
                        .map(
                          (act) => `
                        <button class="cmd-item" data-cmd-action="${esc(act.id)}">
                          <span>${esc(act.label)}</span>
                          <span class="cmd-item-sub">${esc(act.hint)}</span>
                        </button>
                      `
                        )
                        .join("")
                    : ""
                }
              `
              }
            </div>
          </div>
        </div>
      </div>
    `;
  }

  if (modal.kind === "pin_setup") {
    return `
      <div class="modal-backdrop" id="modal-backdrop">
        <div class="modal-box" style="max-width:380px">
          <div class="modal-head">
            <span>${ICO.lock} ${t("settingsPinTitle", languagePref)}</span>
            <button class="icon-op" id="btn-close-modal">${ICO.close}</button>
          </div>
          <div class="modal-body">
            <div class="field">
              <label>${bi("输入 4–8 位数字 PIN 码", "Enter 4–8 digit PIN")}</label>
              <input id="m-pin-1" class="input" type="password" inputmode="numeric" maxlength="8" value="${esc(modal.pin1)}" placeholder="••••" />
            </div>
            <div class="field">
              <label>${bi("再次确认 PIN 码", "Confirm PIN")}</label>
              <input id="m-pin-2" class="input" type="password" inputmode="numeric" maxlength="8" value="${esc(modal.pin2)}" placeholder="••••" />
            </div>
            ${modal.error ? `<div class="notice-bar error" style="margin:0">${esc(modal.error)}</div>` : ""}
          </div>
          <div class="modal-foot">
            <button class="btn" id="btn-cancel-modal">${bi("取消", "Cancel")}</button>
            <button class="btn primary" id="btn-submit-pin">${bi("保存 PIN", "Save PIN")}</button>
          </div>
        </div>
      </div>
    `;
  }

  return "";
}

function renderLockScreen(): string {
  if (!appLocked || !privacyPin) return "";
  return `
    <div class="lock-overlay">
      <div class="lock-card">
        <div class="lock-icon">${ICO.lock}</div>
        <h2 style="font-size:17px;font-weight:750;margin:0">${t("lockHeading", languagePref)}</h2>
        <p class="hint-text" style="margin:0">${t("lockSub", languagePref)}</p>
        <input id="lock-pin-input" class="input" type="password" inputmode="numeric" maxlength="8" placeholder="${t("lockPlaceholder", languagePref)}" style="text-align:center;letter-spacing:0.25em;font-size:16px" autofocus />
        ${lockError ? `<div class="notice-bar error" style="width:100%;margin:0">${esc(lockError)}</div>` : ""}
        <button class="btn primary" id="btn-unlock-pin" style="width:100%;justify-content:center">${t("lockUnlock", languagePref)}</button>
      </div>
    </div>
  `;
}

let renderedBoard = '';
function render(): void {
  applyTheme();
  applyDynamicAvatarAccent();
  const root = document.getElementById("app");
  if (!root || !snapshot) return;

  if (appLocked && privacyPin) {
    void api.setModalOpen(true);
    root.innerHTML = renderLockScreen();
    const inp = document.getElementById("lock-pin-input") as HTMLInputElement | null;
    const tryUnlock = () => {
      if ((inp?.value || "").trim() === privacyPin) {
        appLocked = false;
        lockError = "";
        void api.setModalOpen(Boolean(modal));
        render();
      } else {
        lockError = t("lockWrong", languagePref);
        render();
      }
    };
    document.getElementById("btn-unlock-pin")?.addEventListener("click", tryUnlock);
    inp?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") tryUnlock();
    });
    inp?.focus();
    return;
  }

  if (snapshot.readOnly) {
    const rows = snapshot.accounts.map(a => `<li style="padding:10px">${esc(a.alias)}</li>`).join("");
    root.innerHTML = `<main style="height:100%;overflow:auto;padding:24px;box-sizing:border-box">
      <h2 data-window-drag>Muse Space · 只读账号列表（${snapshot.accounts.length}）</h2>
      <p>${esc(snapshot.notice)}</p>
      ${rows ? `<ol>${rows}</ol>` : "<p>暂时无法读取账号或本地档案。请使用原 Windows 用户重新打开。</p>"}
    </main>`;
    return;
  }

  // Native status events and index progress need not replace a live board.
  // Re-read local rows on profile changes (including sign-out), never scan here.
  const board = root.querySelector<HTMLElement>('.board-scroll');
  const boardTop = board?.scrollTop ?? 0;
  if (modal?.kind === 'tasks') {
    Object.assign(modal, cachedBoard(snapshot.accounts, !!modal.spaces));
    const key = JSON.stringify([languagePref, modal.spaces, modal.items, modal.warnings]);
    if (board && renderedBoard === key) return;
    renderedBoard = key;
  } else renderedBoard = '';
  // A live Space view (srcdoc iframe or native child WebView) must not rebuild DOM on native snapshot events.
  if (modal?.kind === 'space_view' && (modal.html || modal.native) && root.querySelector('.space-frame')) return;

  const searchCursor = document.activeElement?.id === 'account-search-input'
    ? (document.activeElement as HTMLInputElement).selectionStart : null;
  const focusedChoice = document.querySelector(".confirm-box button:focus")?.id;
  const prevSidebarScroll = document.querySelector(".sidebar-body")?.scrollTop ?? 0;
  const prevStageScroll = document.querySelector(".stage-body")?.scrollTop ?? 0;

  let stageHtml = "";
  if (miniMode) stageHtml = `<main class="stage"></main>`;
  else if (snapshot.activeSection === "accounts") stageHtml = renderAccountsStage();
  else if (snapshot.activeSection === "groups") stageHtml = renderGroupStage();
  else if (snapshot.activeSection === "skills_plugins") stageHtml = renderSkillsPluginsStage();
  else if (snapshot.activeSection === "sync") stageHtml = renderSyncStage();
  else stageHtml = renderSettingsStage();

  root.innerHTML = `
    <div class="app-frame">
      ${renderTopBar()}
      <div class="workspace">
        ${miniMode ? "" : renderSidebar()}
        ${stageHtml}
      </div>
    </div>
    ${renderModal()}
  `;
  modalNeedsAnim = false;

  fourWay.mount();
  bindEvents();
  syncSpaceNativeBounds();
  if (searchCursor !== null && !modal) {
    const input = document.querySelector<HTMLInputElement>('#account-search-input');
    input?.focus();
    input?.setSelectionRange(searchCursor, searchCursor);
  }
  if (focusedChoice) document.querySelector<HTMLElement>(`.confirm-box #${focusedChoice}`)?.focus();

  const nextBoard = root.querySelector<HTMLElement>('.board-scroll');
  if (nextBoard) nextBoard.scrollTop = boardTop;
  const nextSidebar = document.querySelector(".sidebar-body");
  if (nextSidebar && prevSidebarScroll > 0) nextSidebar.scrollTop = prevSidebarScroll;
  const more = document.querySelector<HTMLButtonElement>('#more-accounts');
  if (more && nextSidebar && !nextSidebar.querySelector('#search-results')) {
    const update = () => { more.hidden = nextSidebar.scrollHeight <= nextSidebar.clientHeight + nextSidebar.scrollTop + 2; };
    more.onclick = () => nextSidebar.scrollBy({top: nextSidebar.clientHeight * .8, behavior:'smooth'});
    nextSidebar.addEventListener('scroll', update, {passive:true});
    update();
  }
  const nextStage = document.querySelector(".stage-body");
  if (nextStage && prevStageScroll > 0) nextStage.scrollTop = prevStageScroll;
  const feed = document.getElementById("chat-feed");
  if (feed) feed.scrollTop = feed.scrollHeight;
}

// ------------------------------------------------------------------ Event Binding

function openAddAccountModal(): Promise<void> {
  return openModal({kind: "account_type"});
}

function openMuseAccountModal(): Promise<void> {
  return openModal({
    kind: "account",
    editingId: null,
    alias: "",
    email: "",
    note: "",
    tags: "",
    proxyUrl: "",
    chromeProfile: "",
    timezone: "",
    cookieText: "",
    proxyTestMsg: "",
  });
}

function openCreateGroupModal(): Promise<void> {
  return openModal({
    kind: "group",
    editingId: null,
    name: "",
    members: snapshot?.accounts.slice(0, 2).map((a) => ({ kind: "muse", id: a.id })) || [],
  });
}

function openNewSkillModal(): Promise<void> {
  return openModal({
    kind: "skill_editor",
    editingId: null,
    name: "",
    slug: "",
    description: "",
    category: "自定义",
    scope: "global",
    content: "",
  });
}

function bindEvents(): void {
  document.querySelectorAll<HTMLElement>("[data-nav]").forEach((el) => {
    el.onclick = () => {
      const sec = el.dataset.nav as AppSection;
      void runAction(() => api.setSection(sec));
    };
  });

  document.getElementById("btn-back-workspace")?.addEventListener("click", () => {
    void runAction(() => api.setSection("accounts"));
  });

  document.getElementById("btn-toggle-sidebar")?.addEventListener("click", () => {
    void toggleSidebar();
  });

  document.getElementById("btn-toggle-theme")?.addEventListener("click", () => {
    const isDark = document.documentElement.dataset.theme === "dark";
    void runAction(() => api.updateSettings({ theme: isDark ? "light" : "dark" }));
  });

  const splitSelection = (paneCount: number) => {
    const secondAccountId =
      (document.getElementById("split-second-select") as HTMLSelectElement | null)?.value ||
      snapshot?.splitSecondAccountId ||
      snapshot?.accounts.find((a) => a.id !== snapshot?.activeAccountId)?.id ||
      null;
    let thirdAccountId =
      (document.getElementById("split-third-select") as HTMLSelectElement | null)?.value ||
      snapshot?.splitThirdAccountId ||
      null;
    if (!thirdAccountId || thirdAccountId === secondAccountId) {
      thirdAccountId =
        snapshot?.accounts.find(
          (a) => a.id !== snapshot?.activeAccountId && a.id !== secondAccountId
        )?.id || null;
    }
    return { secondAccountId, thirdAccountId, paneCount };
  };
  document.getElementById("split-view-toggle")?.addEventListener("change", (e) => {
    const enabled = (e.target as HTMLInputElement).checked;
    void runAction(() =>
      api.setSplitView({ enabled, ...splitSelection(snapshot?.splitPaneCount === 3 ? 3 : 2) })
    );
  });
  document.getElementById("split-second-select")?.addEventListener("change", () => {
    void runAction(() =>
      api.setSplitView({
        enabled: Boolean(snapshot?.splitViewEnabled),
        ...splitSelection(snapshot?.splitPaneCount === 3 ? 3 : 2),
      })
    );
  });
  document.getElementById("split-third-select")?.addEventListener("change", () => {
    void runAction(() =>
      api.setSplitView({ enabled: Boolean(snapshot?.splitViewEnabled), ...splitSelection(3) })
    );
  });
  document.querySelectorAll<HTMLElement>("[data-split-panes]").forEach((el) => {
    el.onclick = () => {
      if (!snapshot?.splitViewEnabled) return;
      const paneCount = el.dataset.splitPanes === "3" ? 3 : 2;
      if ((snapshot?.splitPaneCount === 3 ? 3 : 2) === paneCount) return;
      void runAction(() =>
        api.setSplitView({ enabled: Boolean(snapshot?.splitViewEnabled), ...splitSelection(paneCount) })
      );
    };
  });


  const openTasksModal = (spaces=false) => {
    return openModal({kind:'tasks', spaces, ...cachedBoard(snapshot?.accounts||[], spaces)});
  };
  document.getElementById('btn-spaces')?.addEventListener('click',()=>void openTasksModal(true));
  const toggleMiniCompanion = async () => {
    const next = !miniMode;
    try {
      if (next && snapshot && snapshot.activeSection !== "accounts") {
        await api.setSection("accounts");
      }
      if (modal) await openModal(null);
      const res = await api.setMiniMode(next);
      miniMode = Boolean(res?.mini);
      render();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), true);
    }
  };
  const lockAppNow = () => {
    if (!privacyPin) return;
    appLocked = true;
    lockError = "";
    void api.setModalOpen(true);
    render();
  };

  document.getElementById("btn-open-tasks-modal")?.addEventListener("click", () => {
    void openTasksModal();
  });
  document.getElementById("btn-toggle-mini-mode")?.addEventListener("click", () => {
    void toggleMiniCompanion();
  });
  document.getElementById("btn-lock-now")?.addEventListener("click", lockAppNow);
  document.getElementById("btn-settings-lock-now")?.addEventListener("click", lockAppNow);

  document.querySelectorAll<HTMLElement>("[data-mini-select-acc]").forEach((el) => {
    el.onclick = () => {
      void runAction(() => api.selectAccount(el.dataset.miniSelectAcc!));
    };
  });

  document.querySelectorAll<HTMLElement>("[data-task-open-acc]").forEach((el) => {
    el.onclick = () => {
      const accId = el.dataset.taskOpenAcc!;
      const slug = el.dataset.spaceSlug;
      if (slug !== undefined) {
        // Static Spaces render in-app via export.html; dynamic
        // (server-backed) ones open in a native child WebView on the
        // Space UI route. Never navigate the account chat view itself.
        const view:any = {kind:'space_view' as const,title:el.dataset.spaceTitle||'Space',accountId:accId,
          path:el.dataset.path||'',spaceId:el.dataset.spaceId,slug,loading:true};
        void (async () => {
          const acc = snapshot?.accounts.find(a=>a.id===accId);
          if (isKnownDynamicSpace(accId,slug)) {
            await openModal(view);
            try { await openNativeSpace(view); }
            catch (e) { if (modal === view) { Object.assign(view,{native:false,error:e instanceof Error?e.message:String(e)}); render(); } }
            return;
          }
          const key = spaceCacheKey(accId,slug);
          const owner = modal;
          const cached = await readSpaceCache(key);
          if (owner !== modal) return;
          if (cached) Object.assign(view,{html:cached,loading:false});
          await openModal(view);
          try {
            if (!acc) throw new Error('账号不存在');
            const fetched = await fetchSpaceHtml(acc,slug);
            if (fetched.dynamic) {
              markDynamicSpace(accId,slug);
              if (modal !== view || cached) return;
              await openNativeSpace(view);
              return;
            }
            const html = await inlineSpaceAssets(acc,slug,fetched.html);
            void writeSpaceCache(key,html);
            // Never replace a live iframe: edits and scroll position belong to the user.
            if (modal === view && !cached) {
              Object.assign(view,{html,loading:false});
              render();
            }
          } catch (e) {
            if (modal === view && (!cached || view.native)) { Object.assign(view,{native:false,error:e instanceof Error?e.message:String(e),loading:false}); render(); }
          }
        })();
        return;
      }
      void (async () => {
        await openModal(null);
        await runAction(async () => {
          await api.selectAccount(accId);
          if (el.dataset.path) await historyRequest(accId,el.dataset.path,true);
        });
      })();
    };
  });
  const spaceMask = document.getElementById('space-frame-mask');
  const spaceFrame = document.querySelector<HTMLIFrameElement>('iframe.space-frame');
  if (spaceMask && spaceFrame) {
    let dismissed = false;
    let loadTimer: number | null = null;
    const dismissMask = () => {
      if (dismissed) return;
      dismissed = true;
      if (loadTimer !== null) window.clearTimeout(loadTimer);
      window.clearTimeout(fallbackTimer);
      spaceMask.classList.add('fade-out');
      window.setTimeout(() => spaceMask.remove(), 220);
    };
    const fallbackTimer = window.setTimeout(dismissMask, 4000);
    spaceFrame.addEventListener('load', () => {
      if (dismissed || loadTimer !== null) return;
      loadTimer = window.setTimeout(dismissMask, 380);
    }, { once: true });
  }
  document.querySelectorAll<HTMLElement>("[data-space-zoom]").forEach((el) => {
    el.onclick = () => { spaceZoom = Number(el.dataset.spaceZoom)||1;
      localStorage.setItem(SPACE_ZOOM_KEY,String(spaceZoom));
      // render() early-returns while a Space frame is live (never reload it),
      // so apply zoom to the frame and button states in place. No refetch.
      const frame = document.querySelector<HTMLIFrameElement>('.space-frame');
      if (frame) frame.style.zoom = String(spaceZoom);
      if (modal?.kind === 'space_view' && modal.native)
        void invoke('spaceViewZoom', spaceZoom).catch(()=>{});
      document.querySelectorAll<HTMLElement>("[data-space-zoom]").forEach(b =>
        b.classList.toggle('primary', Number(b.dataset.spaceZoom) === spaceZoom));
    };
  });
  document.querySelectorAll<HTMLElement>("[data-space-back]").forEach((el) => {
    el.onclick = () => void openTasksModal(true);
  });
  const cmdInp = document.getElementById("cmd-palette-input") as HTMLInputElement | null;
  if (cmdInp && modal?.kind === "command_palette") {
    cmdInp.focus();
    cmdInp.setSelectionRange(cmdInp.value.length, cmdInp.value.length);
    cmdInp.addEventListener("input", () => {
      if (modal?.kind === "command_palette") {
        modal.query = cmdInp.value;
        render();
      }
    });
    cmdInp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        document.querySelector<HTMLElement>(".cmd-list .cmd-item")?.click();
      }
    });
  }
  document.querySelectorAll<HTMLElement>("[data-cmd-acc]").forEach((el) => {
    el.onclick = () => {
      const id = el.dataset.cmdAcc!;
      void (async () => {
        await openModal(null);
        await runAction(() => api.selectAccount(id));
      })();
    };
  });
  document.querySelectorAll<HTMLElement>("[data-cmd-action]").forEach((el) => {
    el.onclick = () => {
      const act = el.dataset.cmdAction!;
      void (async () => {
        await openModal(null);
        if (act === "mini") await toggleMiniCompanion();
        else if (act === "tasks") await openTasksModal();
        else if (act === "best") await runAction(() => api.switchToBestQuotaAccount());
        else if (act === "handoff") await runAction(() => api.continueConversationOnBestAccount());
        else if (act === "zoom_in") {
          const r = await api.setActiveMuseZoom(0.1);
          showToast(`${bi("页面缩放", "Zoom")}: ${r.zoomPercent}%`);
        } else if (act === "zoom_out") {
          const r = await api.setActiveMuseZoom(-0.1);
          showToast(`${bi("页面缩放", "Zoom")}: ${r.zoomPercent}%`);
        } else if (act === "zoom_reset") {
          const r = await api.setActiveMuseZoom(0);
          showToast(`${bi("页面缩放", "Zoom")}: ${r.zoomPercent}%`);
        } else if (act === "theme") {
          const isDark = document.documentElement.dataset.theme === "dark";
          await runAction(() => api.updateSettings({ theme: isDark ? "light" : "dark" }));
        } else if (act === "lang") {
          languagePref = resolveLang(languagePref) === "zh-CN" ? "en-US" : "zh-CN";
          saveLanguagePref(languagePref);
          render();
        } else if (act === "lock") {
          lockAppNow();
        }
      })();
    };
  });

  document.getElementById("btn-open-pin-setup")?.addEventListener("click", () => {
    void openModal({ kind: "pin_setup", pin1: "", pin2: "", error: "" });
  });
  document.getElementById("btn-clear-pin")?.addEventListener("click", () => {
    privacyPin = "";
    try { localStorage.removeItem("muse_privacy_pin_v1"); } catch {}
    showToast(bi("已关闭应用隐私锁", "Privacy PIN lock disabled"));
    render();
  });
  document.getElementById("btn-submit-pin")?.addEventListener("click", () => {
    if (modal?.kind !== "pin_setup") return;
    const p1 = ((document.getElementById("m-pin-1") as HTMLInputElement | null)?.value || "").trim();
    const p2 = ((document.getElementById("m-pin-2") as HTMLInputElement | null)?.value || "").trim();
    if (!/^\d{4,8}$/.test(p1)) {
      modal.pin1 = p1; modal.pin2 = p2;
      modal.error = bi("请输入 4–8 位纯数字 PIN 码", "Enter a 4–8 digit numeric PIN");
      render();
      return;
    }
    if (p1 !== p2) {
      modal.pin1 = p1; modal.pin2 = p2;
      modal.error = bi("两次输入的 PIN 码不一致", "PIN codes do not match");
      render();
      return;
    }
    privacyPin = p1;
    try { localStorage.setItem("muse_privacy_pin_v1", p1); } catch {}
    void openModal(null);
    showToast(bi("隐私 PIN 码已保存", "Privacy PIN saved"));
  });

  document.getElementById("set-dynamic-accent")?.addEventListener("change", (e) => {
    dynamicAvatarAccent = (e.target as HTMLInputElement).checked;
    try { localStorage.setItem("muse_dynamic_accent_v1", dynamicAvatarAccent ? "1" : "0"); } catch {}
    applyDynamicAvatarAccent();
    render();
  });

  document.getElementById("btn-toggle-group-isolate")?.addEventListener("click", () => {
    groupIsolateMemory = !groupIsolateMemory;
    try { localStorage.setItem("muse_group_isolate_mem_v1", groupIsolateMemory ? "1" : "0"); } catch {}
    render();
  });

  document.getElementById("btn-top-primary-cta")?.addEventListener("click", () => {
    const sec = snapshot?.activeSection ?? "accounts";
    if (sec === "accounts") void openAddAccountModal();
    else if (sec === "groups") void openCreateGroupModal();
    else if (sec === "skills_plugins") {
      if (skillsTab === "skills") void openNewSkillModal();
      else if (skillsTab === "sync_hub") document.getElementById("btn-cap-send-audit")?.click();
      else void openModal({ kind: "plugin_install", rawJson: "" });
    }
  });

  document.getElementById("btn-open-update-modal")?.addEventListener("click", () => {
    void openModal({ kind: "update" });
  });
  document.getElementById("btn-export-debug")?.addEventListener("click", () => {
    if (!snapshot) return;
    const path = snapshot.userDataDir + "\\debug.log";
    void runAction(async () => { await navigator.clipboard.writeText(path); }, "已复制调试日志路径");
  });
  document.getElementById("btn-open-update-modal-settings")?.addEventListener("click", () => {
    void openModal({ kind: "update" });
  });
  document.getElementById("btn-empty-check-update")?.addEventListener("click", () => {
    void runAction(async () => {
      await api.checkForUpdates(false);
      await openModal({ kind: "update" });
    });
  });
  document.getElementById("btn-check-updates")?.addEventListener("click", () => {
    void runAction(() => api.checkForUpdates(false));
  });

  if (snapshot && isWinPlatform()) universal.bind();
  else document.getElementById("account-search-input")?.addEventListener("input", (e) => {
    accountSearch = (e.target as HTMLInputElement).value;
    render();
    const inp = document.getElementById("account-search-input") as HTMLInputElement | null;
    if (inp) {
      inp.focus();
      inp.setSelectionRange(accountSearch.length, accountSearch.length);
    }
  });

  document.getElementById("btn-empty-add")?.addEventListener("click", () => void openAddAccountModal());
  document.getElementById("btn-empty-legacy")?.addEventListener("click", () => {
    void runAction(() => api.importLegacyChromeExport());
  });
  document.getElementById("btn-open-downloads-modal")?.addEventListener("click", () => {
    void openModal({ kind: "downloads" });
  });

  document.getElementById("btn-dismiss-notice")?.addEventListener("click", () => {
    if (localToast) {
      localToast = null;
    } else if (snapshot?.notice) {
      dismissedSnapshotNotice = snapshot.notice;
    }
    render();
  });

  document.getElementById("btn-refresh-all")?.addEventListener("click", () => {
    void runAction(() => api.refreshAccountQuota());
  });

  document.querySelectorAll<HTMLElement>("[data-stop-prop]").forEach((el) => {
    el.addEventListener("click", (e) => e.stopPropagation());
  });

  document.querySelectorAll<HTMLElement>("[data-select-account]").forEach((el) => {
    const accId = el.dataset.selectAccount!;
    el.onpointerdown = e => { if (e.button===0) pressingCard=true; };
    el.onclick = () => {
      if (unread.get(accId)) { unread.set(accId,0); paintUnread(accId); }
      void runAction(() => api.selectAccount(accId));
    };
    el.addEventListener("dragstart", (e) => {
      draggedAccountId = accId;
      el.classList.add("dragging");
      e.dataTransfer?.setData("text/plain", accId);
    });
    el.addEventListener("dragend", () => {
      draggedAccountId = null;
      el.classList.remove("dragging");
      document.querySelectorAll(".acc-card.drag-over").forEach((c) => c.classList.remove("drag-over"));
    });
    el.addEventListener("dragover", (e) => {
      if (!draggedAccountId || draggedAccountId === accId) return;
      e.preventDefault();
      el.classList.add("drag-over");
    });
    el.addEventListener("dragleave", () => {
      el.classList.remove("drag-over");
    });
    el.addEventListener("drop", (e) => {
      e.preventDefault();
      el.classList.remove("drag-over");
      if (!draggedAccountId || draggedAccountId === accId || !snapshot) return;
      const ids = snapshot.accounts.map((a) => a.id);
      const fromIdx = ids.indexOf(draggedAccountId);
      const toIdx = ids.indexOf(accId);
      if (fromIdx < 0 || toIdx < 0) return;
      ids.splice(fromIdx, 1);
      ids.splice(toIdx, 0, draggedAccountId);
      draggedAccountId = null;
      void runAction(() => api.reorderAccounts(ids));
    });
  });

  document.querySelectorAll<HTMLElement>("[data-filter-tag]").forEach((el) => {
    el.onclick = () => {
      selectedAccountTag = el.dataset.filterTag || "";
      render();
    };
  });

  document.querySelectorAll<HTMLElement>("[data-pin-account]").forEach((el) => {
    el.onclick = () => {
      void runAction(() => api.togglePinAccount(el.dataset.pinAccount!));
    };
  });

  const refreshAvatar = document.querySelector<HTMLButtonElement>("#refresh-avatar");
  if (refreshAvatar) refreshAvatar.onclick = async () => {
    refreshAvatar.disabled = true;
    await runAction(() => invoke("refreshAvatar", refreshAvatar.dataset.id), "头像已重新获取");
    refreshAvatar.disabled = false;
  };
  document.querySelectorAll<HTMLElement>("[data-edit-account]").forEach((el) => {
    el.onclick = () => {
      const acc = snapshot?.accounts.find((a) => a.id === el.dataset.editAccount);
      if (!acc) return;
      void openModal({
        kind: "account",
        editingId: acc.id,
        alias: acc.alias,
        color: accountColor(acc) || undefined,
        email: acc.email || "",
        note: acc.note,
        tags: (acc.tags || []).join(", "),
        proxyUrl: acc.proxyUrl || "",
        chromeProfile: acc.chromeProfile || "",
        timezone: acc.timezone || "",
        cookieText: "",
        proxyTestMsg: "",
      });
    };
  });

  document.querySelectorAll<HTMLElement>("[data-copy-cookie]").forEach((el) => {
    el.onclick = () => {
      void runAction(() => api.copyAccountCookies(el.dataset.copyCookie!, "netscape"));
    };
  });

  document.querySelectorAll<HTMLElement>("[data-open-chrome]").forEach((el) => {
    el.onclick = () => {
      const id = el.dataset.openChrome!;
      void runAction(() => api.openChromeProfile(id), "已启动 Chrome（Muse for Chrome）");
    };
  });

  document.querySelectorAll<HTMLElement>("[data-muse-mail]").forEach((el) => {
    el.onclick = () => {
      const id = el.dataset.museMail!;
      const acc = snapshot?.accounts.find(a=>a.id===id);
      const cached = readMailCache(id);
      const view = {kind:'mail_view' as const,accountId:id,alias:acc?.alias||'Muse',
        loading:!cached,address:cached?.address,threads:cached?.threads};
      void (async () => {
        await openModal(view);
        try {
          if (!acc) throw new Error('账号不存在');
          const box = await fetchMailbox(acc); writeMailCache(id,box);
          if (modal === view) { Object.assign(view,{loading:false,error:undefined,address:box.address,threads:box.threads}); render(); }
        } catch (e) {
          if (modal === view && !cached) { Object.assign(view,{loading:false,error:e instanceof Error?e.message:String(e)}); render(); }
        }
      })();
    };
  });

  document.querySelectorAll<HTMLElement>("[data-mail-thread]").forEach((el) => {
    el.onclick = () => {
      if (modal?.kind !== 'mail_view') return;
      const view = modal, threadId = el.dataset.mailThread!;
      const acc = snapshot?.accounts.find(a=>a.id===view.accountId);
      view.detailLoading = true; view.detailError = undefined; view.detail = undefined; render();
      void (async () => {
        try {
          if (!acc) throw new Error('账号不存在');
          const detail = await fetchEmailThread(acc, threadId);
          if (modal === view) { view.detailLoading=false; view.detail=detail; render(); }
        } catch (e) {
          if (modal === view) { view.detailLoading=false;
            view.detailError=e instanceof Error?e.message:String(e); render(); }
        }
      })();
    };
  });
  document.querySelectorAll<HTMLElement>("[data-mail-back]").forEach((el) => {
    el.onclick = () => {
      if (modal?.kind !== 'mail_view') return;
      modal.detail = undefined; modal.detailError = undefined; modal.detailLoading = false; render();
    };
  });
  document.querySelectorAll<HTMLElement>("[data-clear-account]").forEach((el) => {
    el.onclick = () => {
      confirmAction("确定清理该账号隔离容器内的所有登录态并重新登录？", () => api.clearAccountSession(el.dataset.clearAccount!));
    };
  });

  document.querySelectorAll<HTMLElement>("[data-delete-account]").forEach((el) => {
    el.onclick = () => {
      confirmAction("确定删除该账号及其隔离容器数据？", () => api.deleteAccount(el.dataset.deleteAccount!));
    };
  });

  document.getElementById("btn-reload-muse")?.addEventListener("click", () => {
    void runAction(() => api.reloadActiveMuse());
  });
  document.getElementById("btn-muse-back")?.addEventListener("click", () => {
    void runAction(() => api.navigateActiveMuse("back"));
  });
  document.getElementById("btn-muse-forward")?.addEventListener("click", () => {
    void runAction(() => api.navigateActiveMuse("forward"));
  });
  document.getElementById("btn-muse-home")?.addEventListener("click", () => {
    void runAction(() => api.navigateActiveMuse("home"));
  });
  document.getElementById("btn-muse-copy-url")?.addEventListener("click", () => {
    void runAction(() => api.copyActiveMuseUrl());
  });
  document.getElementById("btn-empty-group")?.addEventListener("click", () => void openCreateGroupModal());

  function openAgent(id?:string, manage=false) {
    const agent = snapshot?.externalAgents.find(e=>e.id===id);
    const groupDraft = modal?.kind === "group" ? modal : undefined;
    void openModal({kind:"external_agents", manage, groupDraft, editingId:agent?.id ?? null,
      agentKind:agent?.kind ?? "openai_api", name:agent?.name ?? "",
      baseUrl:agent?.baseUrl ?? "https://api.openai.com/v1",
      model:agent?.model ?? "gpt-4o", command:agent?.command ?? "claude",
      args:agent?.args?.join(" ") ?? "-p", workdir:agent?.workdir ?? ""});
  }
  document.getElementById("add-muse")?.addEventListener("click", openMuseAccountModal);
  document.getElementById("add-agent")?.addEventListener("click", ()=>openAgent());
  document.getElementById("btn-manage-ext")?.addEventListener("click", ()=>openAgent(undefined,true));
  document.querySelectorAll<HTMLElement>("[data-agent]").forEach(el=>el.onclick=()=>{
    const agent=snapshot?.externalAgents.find(e=>e.id===el.dataset.agent);
    if (agent?.kind==='web') void runAction(()=>api.openExternalWeb({id:agent.id}));
    else openAgent(el.dataset.agent);
  });
  document.querySelectorAll<HTMLElement>("[data-agent-edit]").forEach(el=>el.onclick=()=>openAgent(el.dataset.agentEdit));
  document.querySelectorAll<HTMLElement>("[data-agent-delete]").forEach(el=>el.onclick=()=>{
    confirmAction(bi("删除此外援账号？","Delete this external account?"),()=>api.deleteExternalAgent(el.dataset.agentDelete!));
  });
  document.getElementById("close-agent")?.addEventListener("click",()=>void runAction(()=>api.closeExternalWeb({})));

  document.querySelectorAll<HTMLElement>("[data-select-group]").forEach((el) => {
    el.onclick = () => {
      selectedGroupTargets = [];
      selectedAutoChannels = [];
      fourWay.close();
      void runAction(() => api.selectGroupChat(el.dataset.selectGroup!));
    };
  });

  document.querySelectorAll<HTMLElement>("[data-edit-group]").forEach((el) => {
    el.onclick = () => {
      const g = snapshot?.groupChats.find((x) => x.id === el.dataset.editGroup);
      if (!g) return;
      void openModal({
        kind: "group",
        editingId: g.id,
        name: g.name,
        members: [...g.members],
      });
    };
  });

  document.querySelectorAll<HTMLElement>("[data-delete-group]").forEach((el) => {
    el.onclick = () => {
      confirmAction("确定删除该群聊？", () => api.deleteGroupChat(el.dataset.deleteGroup!));
    };
  });

  document.getElementById("btn-group-knowledge")?.addEventListener("click", () => {
    const g = getActiveGroup();
    if (!g) return;
    const roles: Record<string, string> = {};
    for (const r of g.memberRoles) roles[memberId(r.member)] = r.role;
    void openModal({
      kind: "group_knowledge",
      groupId: g.id,
      tab: "context",
      sharedContext: g.sharedContext,
      sharedSkills: g.sharedSkills.map((s) => ({ ...s })),
      memberRoles: roles,
    });
  });

  document.getElementById("btn-group-pin-round")?.addEventListener("click", () => {
    const g = getActiveGroup();
    if (g) void runAction(() => api.pinLatestRoundConclusion(g.id));
  });

  document.getElementById("btn-group-new-topic")?.addEventListener("click", () => {
    const g = getActiveGroup();
    if (!g) return;
    confirmAction(
      "开启新话题时，是否保留共享上下文？",
      () => api.startGroupNewTopic(g.id, true),
      () => api.startGroupNewTopic(g.id, false)
    );
  });

  document.querySelectorAll<HTMLElement>("[data-wf-mode]").forEach((el) => {
    el.onclick = () => {
      const g = getActiveGroup();
      if (!g) return;
      void runAction(() =>
        api.updateGroupWorkflow(g.id, el.dataset.wfMode as GroupWorkflowMode, g.maxRelayHops)
      );
    };
  });

  document.querySelectorAll<HTMLElement>("[data-wf-hops]").forEach((el) => {
    el.onclick = () => {
      const g = getActiveGroup();
      if (!g) return;
      void runAction(() =>
        api.updateGroupWorkflow(g.id, g.workflowMode, Number(el.dataset.wfHops))
      );
    };
  });

  document.getElementById("chip-target-all")?.addEventListener("click", () => {
    selectedGroupTargets = [];
    selectedAutoChannels = [];
    render();
  });

  document.querySelectorAll<HTMLElement>("[data-auto-channel]").forEach((el) => {
    el.onclick = () => {
      const ch = el.dataset.autoChannel as MemberKind;
      selectedAutoChannels = selectedAutoChannels.includes(ch)
        ? selectedAutoChannels.filter((x) => x !== ch)
        : [...selectedAutoChannels, ch];
      render();
    };
  });

  document.querySelectorAll<HTMLElement>("[data-toggle-target]").forEach((el) => {
    el.onclick = () => {
      const [kind, id] = el.dataset.toggleTarget!.split(":") as [MemberKind, string];
      const key: MemberKey = { kind, id };
      const exists = selectedGroupTargets.some((t) => memberId(t) === memberId(key));
      selectedGroupTargets = exists
        ? selectedGroupTargets.filter((t) => memberId(t) !== memberId(key))
        : [...selectedGroupTargets, key];
      render();
    };
  });

  const groupInput = document.getElementById("group-input") as HTMLTextAreaElement | null;
  if (groupInput) {
    groupInput.addEventListener("input", () => {
      groupDraftInput = groupInput.value;
    });
    groupInput.addEventListener("keydown", (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        document.getElementById("btn-group-send")?.click();
      }
    });
  }

  document.getElementById("btn-group-send")?.addEventListener("click", () => {
    const g = getActiveGroup();
    if (!g) return;
    const rawText = groupDraftInput.trim();
    if (!rawText) return;
    const text = groupIsolateMemory
      ? wrapGroupMemoryIsolationPrompt(rawText, resolveLang(languagePref))
      : rawText;
    const payload = {
      groupId: g.id,
      content: text,
      targetMembers: selectedGroupTargets.length ? selectedGroupTargets : undefined,
      autoChannels: selectedAutoChannels.length ? selectedAutoChannels : undefined,
    };
    const key = JSON.stringify(payload);
    const requestId = pendingGroupSends.get(key) ?? crypto.randomUUID();
    pendingGroupSends.set(key, requestId);
    groupDraftInput = "";
    void runAction(async () => {
      try {
        const result = await api.sendGroupMessage({ ...payload, requestId });
        pendingGroupSends.delete(key);
        return result;
      } catch (err) {
        if (!groupDraftInput && getActiveGroup()?.id === g.id) {
          groupDraftInput = rawText;
          render();
        }
        throw err;
      }
    });
  });

  document.querySelectorAll<HTMLElement>("[data-pin-msg]").forEach((el) => {
    el.onclick = () => {
      const g = getActiveGroup();
      const msg = g?.messages.find((m) => m.id === el.dataset.pinMsg);
      if (!g || !msg) return;
      void runAction(() =>
        api.appendGroupSharedContext(g.id, `[${msg.senderName}] ${msg.content.slice(0, 600)}`)
      );
    };
  });

  document.querySelectorAll<HTMLElement>("[data-retry-msg]").forEach((el) => {
    el.onclick = () => {
      const g = getActiveGroup();
      if (g) void runAction(() => api.retryGroupMessage(g.id, el.dataset.retryMsg!));
    };
  });

  document.querySelectorAll<HTMLElement>("[data-sp-tab]").forEach((el) => {
    el.onclick = () => {
      skillsTab = el.dataset.spTab as "skills" | "plugins" | "sync_hub";
      render();
    };
  });

  document.getElementById("cap-source-select")?.addEventListener("change", (e) => {
    capSourceAccountId = (e.target as HTMLSelectElement).value;
    render();
  });
  document.getElementById("cap-target-select")?.addEventListener("change", (e) => {
    capTargetAccountId = (e.target as HTMLSelectElement).value;
    render();
  });
  document.getElementById("btn-cap-toggle-paste")?.addEventListener("click", () => {
    capPasteOpen = !capPasteOpen;
    render();
  });
  document.getElementById("cap-paste-textarea")?.addEventListener("input", (e) => {
    capPasteText = (e.target as HTMLTextAreaElement).value;
  });
  document.getElementById("btn-cap-send-audit")?.addEventListener("click", () => {
    const srcId =
      (document.getElementById("cap-source-select") as HTMLSelectElement | null)?.value ||
      snapshot?.activeAccountId ||
      snapshot?.accounts[0]?.id;
    if (!srcId) return;
    capSourceAccountId = srcId;
    const prompt = buildAuditCapabilitiesPrompt(resolveLang(languagePref));
    void runAction(async () => {
      await api.selectAccount(srcId);
      const res = await api.injectTextToActiveMuse(prompt, true);
      if (!res.ok) throw new Error(res.error || bi("发送盘点指令失败，请先打开该账号", "Failed to send audit prompt"));
    }, bi("已发送能力盘点指令，等 Muse 回复后回到「跨号能力同步」点击「读取回复并入库」", "Audit prompt sent. Click 'Import Latest Reply' once Muse finishes."));
  });
  document.getElementById("btn-cap-read-reply")?.addEventListener("click", () => {
    const srcId =
      (document.getElementById("cap-source-select") as HTMLSelectElement | null)?.value ||
      snapshot?.activeAccountId ||
      snapshot?.accounts[0]?.id;
    if (!srcId) return;
    const srcAcc = snapshot?.accounts.find((a) => a.id === srcId);
    void runAction(async () => {
      if (snapshot?.activeAccountId !== srcId) {
        await api.selectAccount(srcId);
      }
      const res = await api.readActiveMuseLatestReply();
      if (!res.ok || !res.text) {
        throw new Error(bi("未读取到回复内容，可展开「手动粘贴 JSON」导入", "Could not read latest reply. You can paste JSON manually."));
      }
      const items = parseCapabilitiesReply(res.text, srcId, srcAcc?.alias || "Muse");
      if (items.length === 0) {
        throw new Error(bi("回复中未解析到有效 JSON 能力列表，请确认 Muse 已回复完毕", "No valid Skill/MCP JSON array found in latest reply."));
      }
      const n = mergeSharedCapabilities(items);
      showToast(bi(`已从「${srcAcc?.alias || "Muse"}」收录 ${n} 项能力`, `Imported ${n} capabilities from ${srcAcc?.alias || "Muse"}`));
      render();
    });
  });
  document.getElementById("btn-cap-import-pasted")?.addEventListener("click", () => {
    const srcId =
      (document.getElementById("cap-source-select") as HTMLSelectElement | null)?.value ||
      snapshot?.activeAccountId ||
      snapshot?.accounts[0]?.id ||
      "manual";
    const srcAcc = snapshot?.accounts.find((a) => a.id === srcId);
    const items = parseCapabilitiesReply(capPasteText, srcId, srcAcc?.alias || "Muse");
    if (items.length === 0) {
      showToast(bi("未解析到有效 JSON 数组，请检查格式", "No valid JSON array found"), true);
      return;
    }
    const n = mergeSharedCapabilities(items);
    capPasteText = "";
    capPasteOpen = false;
    showToast(bi(`已收录 ${n} 项共享能力`, `Imported ${n} shared capabilities`));
    render();
  });
  document.getElementById("btn-cap-batch-sync")?.addEventListener("click", () => {
    const targetId =
      (document.getElementById("cap-target-select") as HTMLSelectElement | null)?.value ||
      capTargetAccountId;
    if (!targetId) return;
    const unsynced = sharedCapabilities.filter((c) => !c.syncedAccountIds.includes(targetId));
    if (unsynced.length === 0) return;
    const prompt = buildBatchImportCapabilitiesPrompt(unsynced, resolveLang(languagePref));
    void runAction(async () => {
      await api.selectAccount(targetId);
      const res = await api.injectTextToActiveMuse(prompt, false);
      if (!res.ok) throw new Error(res.error || bi("填入同步指令失败", "Failed to fill sync prompt"));
      for (const item of unsynced) {
        if (!item.syncedAccountIds.includes(targetId)) item.syncedAccountIds.push(targetId);
      }
      saveSharedCapabilities();
    }, bi(`已将 ${unsynced.length} 项能力同步指令填入目标账号输入框，确认后发送即可`, `Filled ${unsynced.length} capabilities into target account composer`));
  });
  document.querySelectorAll<HTMLElement>("[data-sync-one-cap]").forEach((el) => {
    el.onclick = () => {
      const cap = sharedCapabilities.find((c) => c.id === el.dataset.syncOneCap);
      const targetId =
        (document.getElementById("cap-target-select") as HTMLSelectElement | null)?.value ||
        capTargetAccountId ||
        snapshot?.accounts.find((a) => a.id !== cap?.sourceAccountId)?.id;
      if (!cap || !targetId) return;
      const prompt = buildBatchImportCapabilitiesPrompt([cap], resolveLang(languagePref));
      void runAction(async () => {
        await api.selectAccount(targetId);
        const res = await api.injectTextToActiveMuse(prompt, false);
        if (!res.ok) throw new Error(res.error || bi("填入同步指令失败", "Failed to fill sync prompt"));
        if (!cap.syncedAccountIds.includes(targetId)) cap.syncedAccountIds.push(targetId);
        saveSharedCapabilities();
      }, bi(`已将「${cap.name}」同步指令填入目标账号输入框`, `Filled '${cap.name}' sync prompt into target account`));
    };
  });
  document.querySelectorAll<HTMLElement>("[data-delete-cap]").forEach((el) => {
    el.onclick = () => {
      sharedCapabilities = sharedCapabilities.filter((c) => c.id !== el.dataset.deleteCap);
      saveSharedCapabilities();
      render();
    };
  });

  const runLocalCapAction = async (
    key: string,
    fn: () => Promise<ManagerSnapshot>,
    successMsg?: string
  ): Promise<ManagerSnapshot | null> => {
    if (localCapBusyKey !== null) return null;
    localCapBusyKey = key;
    render();
    try {
      const res = await runAction(fn, successMsg);
      return res;
    } finally {
      localCapBusyKey = null;
      render();
    }
  };
  document.getElementById("local-cap-dir")?.addEventListener("input", (e) => {
    capabilitySourceDirInput = (e.target as HTMLInputElement).value;
  });
  document.getElementById("local-cap-dir")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      document.getElementById("btn-local-cap-scan")?.click();
    }
  });
  document.getElementById("btn-local-cap-scan")?.addEventListener("click", () => {
    const dir = (
      (document.getElementById("local-cap-dir") as HTMLInputElement | null)?.value ??
      capabilitySourceDirInput ??
      snapshot?.settings.capabilitySourceDir ??
      ""
    ).trim();
    if (!dir) {
      showToast(bi("请先填写本地能力包源目录", "Enter a local capability source folder first"), true);
      return;
    }
    capabilitySourceDirInput = dir;
    void (async () => {
      const res = await runLocalCapAction("scan", () => api.scanCapabilitySource({ dir }));
      if (res) {
        const count = res.scannedCapabilities?.length ?? 0;
        showToast(
          bi(`扫描完成：${count} 个本地能力包`, `Scan complete: ${count} local capability package(s)`)
        );
      }
    })();
  });
  document.querySelectorAll<HTMLElement>("[data-local-cap-send]").forEach((el) => {
    el.onclick = () => {
      const packageId = el.dataset.pkgId!;
      const accountId = el.dataset.accId!;
      const pkg = snapshot?.scannedCapabilities?.find((x) => x.id === packageId);
      const acc = snapshot?.accounts.find((x) => x.id === accountId);
      void runLocalCapAction(
        `${packageId}:${accountId}`,
        () => api.sendCapabilityToAccount({ packageId, accountId }),
        bi(
          `已发送「${pkg?.name || packageId}」到「${acc?.alias || accountId}」，状态为已发送待确认，请在该 Muse 里确认装好后标记已确认`,
          `Sent '${pkg?.name || packageId}' to '${acc?.alias || accountId}' — awaiting confirmation inside that Muse`
        )
      );
    };
  });
  document.querySelectorAll<HTMLElement>("[data-local-cap-confirm]").forEach((el) => {
    el.onclick = () => {
      const packageId = el.dataset.pkgId!;
      const accountId = el.dataset.accId!;
      void runLocalCapAction(`${packageId}:${accountId}`, () =>
        api.markCapabilitySync({ packageId, accountId, status: "confirmed" })
      );
    };
  });
  document.querySelectorAll<HTMLElement>("[data-local-cap-reset]").forEach((el) => {
    el.onclick = () => {
      const packageId = el.dataset.pkgId!;
      const accountId = el.dataset.accId!;
      void runLocalCapAction(`${packageId}:${accountId}`, () =>
        api.markCapabilitySync({ packageId, accountId, status: "unsynced" })
      );
    };
  });

  document.getElementById("skill-search-input")?.addEventListener("input", (e) => {
    skillSearch = (e.target as HTMLInputElement).value;
    render();
    const inp = document.getElementById("skill-search-input") as HTMLInputElement | null;
    if (inp) {
      inp.focus();
      inp.setSelectionRange(skillSearch.length, skillSearch.length);
    }
  });

  document.getElementById("btn-new-skill")?.addEventListener("click", () => void openNewSkillModal());
  document.getElementById("btn-import-skill-md")?.addEventListener("click", () => {
    void runAction(() => api.importSkillMarkdownFiles());
  });
  document.getElementById("btn-scan-skill-dir")?.addEventListener("click", () => {
    void runAction(() => api.scanLocalSkillsFolder());
  });

  document.getElementById("btn-import-plugin-file")?.addEventListener("click", () => {
    void runAction(() => api.importPluginJsonFile());
  });

  document.querySelectorAll<HTMLElement>("[data-add-preset-skill]").forEach((el) => {
    el.onclick = () => {
      const preset = BUILTIN_SKILL_PRESETS[Number(el.dataset.addPresetSkill)];
      if (!preset) return;
      void runAction(() => api.upsertSkill(preset), `已添加预设技能「${preset.name}」`);
    };
  });

  document.querySelectorAll<HTMLInputElement>("[data-toggle-skill]").forEach((el) => {
    el.onchange = () => {
      void runAction(() => api.toggleSkill(el.dataset.toggleSkill!, el.checked));
    };
  });

  document.querySelectorAll<HTMLElement>("[data-inject-skill]").forEach((el) => {
    el.onclick = () => {
      const sk = snapshot?.skills.find((s) => s.id === el.dataset.injectSkill);
      if (!sk) return;
      void runAction(async () => {
        await api.setSection("accounts");
        const res = await api.injectTextToActiveMuse(sk.content, false);
        if (!res.ok) throw new Error(res.error || "请先选中并打开一个 Muse 账号");
      }, `已将「${sk.name}」填入 Muse 输入框`);
    };
  });

  document.querySelectorAll<HTMLElement>("[data-attach-skill-group]").forEach((el) => {
    el.onclick = () => {
      const sel = document.getElementById("attach-target-group") as HTMLSelectElement | null;
      const gid = sel?.value || snapshot?.groupChats[0]?.id;
      if (!gid) return;
      void runAction(() => api.attachSkillToGroup(el.dataset.attachSkillGroup!, gid));
    };
  });

  document.querySelectorAll<HTMLElement>("[data-export-skill]").forEach((el) => {
    el.onclick = () => {
      void runAction(() => api.exportSkillMarkdown(el.dataset.exportSkill!));
    };
  });

  document.querySelectorAll<HTMLElement>("[data-edit-skill]").forEach((el) => {
    el.onclick = () => {
      const sk = snapshot?.skills.find((s) => s.id === el.dataset.editSkill);
      if (!sk) return;
      void openModal({
        kind: "skill_editor",
        editingId: sk.id,
        name: sk.name,
        slug: sk.slug,
        description: sk.description,
        category: sk.category,
        scope: sk.scope,
        content: sk.content,
      });
    };
  });

  document.querySelectorAll<HTMLElement>("[data-delete-skill]").forEach((el) => {
    el.onclick = () => {
      confirmAction("确定删除该 Skill？", () => api.deleteSkill(el.dataset.deleteSkill!));
    };
  });

  document.querySelectorAll<HTMLInputElement>("[data-toggle-plugin]").forEach((el) => {
    el.onchange = () => {
      void runAction(() => api.togglePlugin(el.dataset.togglePlugin!, el.checked));
    };
  });

  document.querySelectorAll<HTMLElement>("[data-config-plugin]").forEach((el) => {
    el.onclick = () => {
      const pl = snapshot?.plugins.find((p) => p.id === el.dataset.configPlugin);
      if (!pl) return;
      void openModal({
        kind: "plugin_config",
        pluginId: pl.id,
        customCss: pl.customCss || "",
        extraDanger: String(pl.config?.extraDangerKeywords ?? ""),
        cooldownMs: Number(pl.config?.cooldownMs ?? 4000),
        intervalMins: Number(pl.config?.intervalMins ?? snapshot?.settings.silentSyncIntervalMins ?? 15),
      });
    };
  });

  document.querySelectorAll<HTMLElement>("[data-export-plugin]").forEach((el) => {
    el.onclick = () => {
      void runAction(() => api.exportPluginJson(el.dataset.exportPlugin!));
    };
  });

  document.querySelectorAll<HTMLElement>("[data-delete-plugin]").forEach((el) => {
    el.onclick = () => {
      confirmAction("确定卸载该自定义插件及其附带技能？", () => api.deletePlugin(el.dataset.deletePlugin!));
    };
  });

  document.querySelectorAll<HTMLElement>("[data-run-wh]").forEach((el) => {
    el.onclick = () => {
      const [pid, wid] = el.dataset.runWh!.split(":");
      const inp = document.querySelector<HTMLInputElement>(`[data-wh-input="${pid}:${wid}"]`);
      void runAction(() => api.runPluginWebhook(pid, wid, inp?.value || ""));
    };
  });

  const syncPassInp = document.getElementById("sync-passphrase") as HTMLInputElement | null;
  if (syncPassInp) {
    syncPassInp.addEventListener("input", () => {
      syncPassphrase = syncPassInp.value;
    });
  }
  const readWebDavForm = () => ({
    url: (document.getElementById("wd-url") as HTMLInputElement)?.value || "",
    username: (document.getElementById("wd-user") as HTMLInputElement)?.value || "",
    replacePassword: !!(document.getElementById("wd-pass") as HTMLInputElement)?.checked,
    filename: (document.getElementById("wd-file") as HTMLInputElement)?.value || "muse-switcher-sync.musebackup",
  });

  document.getElementById("btn-export-backup")?.addEventListener("click", () => {
    void runAction(() => api.exportEncryptedBackup(syncPassphrase));
  });
  document.getElementById("btn-import-backup")?.addEventListener("click", () => {
    void runAction(() => api.importEncryptedBackup(syncPassphrase));
  });
  document.getElementById("btn-wd-test")?.addEventListener("click", () => {
    void runAction(async () => {
      const res = await api.testWebDav(readWebDavForm());
      showToast(res.message, !res.ok);
    });
  });
  document.getElementById("btn-wd-push")?.addEventListener("click", () => {
    void runAction(() => api.pushWebDav(readWebDavForm(), syncPassphrase));
  });
  document.getElementById("btn-wd-pull")?.addEventListener("click", () => {
    void runAction(() => api.pullWebDav(readWebDavForm(), syncPassphrase));
  });
  document.getElementById("btn-import-legacy-chrome")?.addEventListener("click", () => {
    void runAction(() => api.importLegacyChromeExport());
  });

  document.getElementById("set-auto-updates")?.addEventListener("change", (e) => {
    void runAction(() => api.updateSettings({ autoCheckUpdates: (e.target as HTMLInputElement).checked }));
  });
  document.getElementById("set-auto-approve")?.addEventListener("change", (e) => {
    void runAction(() => api.updateSettings({ autoApprove: (e.target as HTMLInputElement).checked }));
  });
  document.getElementById("set-same-proxy-limit")?.addEventListener("change", (e) => {
    const val = Number((e.target as HTMLSelectElement).value);
    void runAction(() =>
      api.updateSettings({
        sameProxyWarmLimit: val,
        isolateSameProxyKeepAlive: val <= 1,
      })
    );
  });
  document.getElementById("set-pause-bg-conns")?.addEventListener("change", (e) => {
    void runAction(() =>
      api.updateSettings({ pauseBackgroundConnections: (e.target as HTMLInputElement).checked })
    );
  });
  document.getElementById("set-desktop-notify")?.addEventListener("change", (e) => {
    void runAction(() =>
      api.updateSettings({ desktopNotifications: (e.target as HTMLInputElement).checked })
    );
  });
  document.getElementById("set-tray")?.addEventListener("change", (e) => {
    void runAction(() => api.updateSettings({ minimizeToTray: (e.target as HTMLInputElement).checked }));
  });
  document.getElementById("set-sync-interval")?.addEventListener("change", (e) => {
    void runAction(() =>
      api.updateSettings({ silentSyncIntervalMins: Number((e.target as HTMLSelectElement).value) })
    );
  });
  document.getElementById("set-language")?.addEventListener("change", (e) => {
    const next = (e.target as HTMLSelectElement).value as LanguageMode;
    languagePref = next;
    saveLanguagePref(next);
    render();
  });
  document.getElementById("set-theme")?.addEventListener("change", (e) => {
    void runAction(() =>
      api.updateSettings({ theme: (e.target as HTMLSelectElement).value as "system" | "light" | "dark" })
    );
  });
  document.getElementById("btn-save-adapters")?.addEventListener("click", () => {
    const raw = (document.getElementById("site-adapters-json") as HTMLTextAreaElement)?.value || "";
    void runAction(() => api.saveSiteAdapterOverrides(raw));
  });
  document.getElementById("btn-reset-adapters")?.addEventListener("click", () => {
    void runAction(() => api.resetSiteAdapterOverrides());
  });

  if (modal?.kind === "confirm") {
    const current = modal;
    const choose = (action: () => Promise<unknown>) => {
      if (modal !== current) return;
      void openModal(null);
      void runAction(action);
    };
    document.getElementById("btn-accept")!.onclick = () => choose(current.accept);
    const clear = current.clearContext;
    if (clear) document.getElementById("btn-clear-context")!.onclick = () => choose(clear);
    const dialog = document.querySelector<HTMLDialogElement>(".confirm-box")!;
    dialog.oncancel = () => void openModal(null);
    dialog.showModal();
  }

  const closeCurrentModal = () => {
    if (modal?.kind === "update" && snapshot?.updateState?.hasUpdate && snapshot.updateState.latestVersion) {
      rememberDismissedUpdateVersion(snapshot.updateState.latestVersion);
    }
    void openModal(modal?.kind === "external_agents" ? modal.groupDraft ?? null : null);
  };
  document.getElementById("btn-close-modal")?.addEventListener("click", closeCurrentModal);
  document.getElementById("btn-cancel-modal")?.addEventListener("click", closeCurrentModal);
  document.getElementById("modal-backdrop")?.addEventListener("click", (e) => {
    if (e.target === e.currentTarget) closeCurrentModal();
  });

  if (modal?.kind === "downloads") {
    document.querySelectorAll<HTMLElement>("[data-cancel-download]").forEach((el) => {
      el.onclick = () => void runAction(() => api.cancelDownload(el.dataset.cancelDownload!));
    });
    document.querySelectorAll<HTMLElement>("[data-reveal-download]").forEach((el) => {
      el.onclick = () => void runAction(() => api.revealDownload(el.dataset.revealDownload!));
    });
    document.getElementById("btn-open-downloads-dir")?.addEventListener("click", () => {
      void runAction(() => api.revealDownload(""));
    });
    document.getElementById("btn-clear-downloads")?.addEventListener("click", () => {
      void runAction(async () => {
        await api.clearFinishedDownloads();
        if ((snapshot?.downloads || []).length === 0) await openModal(null);
      });
    });
  }

  if (modal?.kind === "update") {
    document.getElementById("btn-dismiss-update-later")?.addEventListener("click", closeCurrentModal);
    document.getElementById("btn-modal-recheck")?.addEventListener("click", () => {
      void runAction(() => api.checkForUpdates(false));
    });
    document.getElementById("btn-install-update-now")?.addEventListener("click", () => {
      void runAction(() => api.installUpdate());
    });
    document.getElementById("btn-open-release-url")?.addEventListener("click", () => {
      const url = snapshot?.updateState?.releaseUrl;
      if (url) void runAction(() => api.openExternalUrl(url));
    });
  }

  if (modal?.kind === "account") {
    const m = modal;
    const picker = document.getElementById("m-acc-color") as HTMLInputElement;
    picker.oninput = () => { m.color = picker.value; };
    const syncAccountDraft = () => {
      m.alias = (document.getElementById("m-acc-alias") as HTMLInputElement)?.value || "";
      m.email = (document.getElementById("m-acc-email") as HTMLInputElement)?.value || m.email || "";
      m.note = (document.getElementById("m-acc-note") as HTMLInputElement)?.value || "";
      m.tags = (document.getElementById("m-acc-tags") as HTMLInputElement)?.value || "";
      m.proxyUrl = (document.getElementById("m-acc-proxy") as HTMLInputElement)?.value || "";
      m.chromeProfile = (document.getElementById("m-acc-chrome-profile") as HTMLInputElement)?.value || "";
      m.timezone = (document.getElementById("m-acc-tz") as HTMLInputElement)?.value || "";
      m.cookieText = (document.getElementById("m-acc-cookie") as HTMLTextAreaElement)?.value || "";
    };
    document.getElementById("m-acc-alias")?.addEventListener("input", e => {
      const aliasVal = (e.target as HTMLInputElement).value;
      if (!m.color) picker.value = sanitizeAccountColor(ACCOUNT_COLORS[aliasVal.trim()]) || "#c96f4a";
      const cpInput = document.getElementById("m-acc-chrome-profile") as HTMLInputElement | null;
      if (cpInput) cpInput.placeholder = chromeProfilePlaceholder(aliasVal);
    });
    document.getElementById("btn-fill-chrome-profile")?.addEventListener("click", () => {
      syncAccountDraft();
      const suggested = suggestChromeProfile(m.alias);
      if (suggested) {
        m.chromeProfile = suggested;
        render();
      }
    });
    document.getElementById("btn-open-chrome-profile")?.addEventListener("click", () => {
      if (!m.editingId) return;
      syncAccountDraft();
      void runAction(() => api.openChromeProfile(m.editingId!), "已启动 Chrome（Muse for Chrome）");
    });
    document.getElementById("btn-test-proxy")?.addEventListener("click", () => {
      syncAccountDraft();
      const proxy = m.proxyUrl;
      m.proxyTestMsg = "正在测速…";
      render();
      void runAction(async () => {
        const res = await api.testProxy(proxy);
        m.proxyTestMsg = res.message;
        render();
      });
    });

    document.getElementById("btn-submit-account")?.addEventListener("click", () => {
      const alias = (document.getElementById("m-acc-alias") as HTMLInputElement)?.value || "";
      const emailEl = document.getElementById("m-acc-email") as HTMLInputElement | null;
      const email = emailEl ? emailEl.value.trim() : undefined;
      const note = (document.getElementById("m-acc-note") as HTMLInputElement)?.value || "";
      const tagsRaw = (document.getElementById("m-acc-tags") as HTMLInputElement)?.value || "";
      const tags = tagsRaw
        .split(/[,，、;；]+/)
        .map((t) => t.trim())
        .filter(Boolean);
      const proxyUrl = (document.getElementById("m-acc-proxy") as HTMLInputElement)?.value || "";
      const chromeProfileRaw = (document.getElementById("m-acc-chrome-profile") as HTMLInputElement)?.value || "";
      const cpCheck = validateChromeProfileName(chromeProfileRaw);
      if (!cpCheck.ok) {
        showToast(cpCheck.error, true);
        return;
      }
      const timezone = (document.getElementById("m-acc-tz") as HTMLInputElement)?.value || "";
      const cookieText = (document.getElementById("m-acc-cookie") as HTMLTextAreaElement)?.value || "";
      void runAction(async () => {
        if (m.editingId) {
          await api.updateAccount({
            accountId: m.editingId,
            color: m.color,
            alias,
            email: emailEl ? (email || null) : undefined,
            note,
            tags,
            proxyUrl: proxyUrl || null,
            chromeProfile: cpCheck.value,
            timezone: timezone || null,
            cookieText: cookieText || undefined,
          });
        } else {
          await api.createAccount({ alias, color: picker.value, note, tags, proxyUrl, chromeProfile: cpCheck.value, timezone, cookieText });
        }
        await openModal(null);
      });
    });
  }

  if (modal?.kind === "group") {
    const m = modal;
    const readDraft = () => {
      const name = (document.getElementById("m-grp-name") as HTMLInputElement)?.value || "";
      const members: MemberKey[] = [];
      document.querySelectorAll<HTMLInputElement>("[data-grp-member]:checked").forEach((cb) => {
        const [kind, id] = cb.dataset.grpMember!.split(":") as [MemberKind, string];
        members.push({ kind, id });
      });
      Object.assign(m,{name,members});
    };
    document.getElementById("m-grp-name")?.addEventListener("input",readDraft);
    document.querySelectorAll("[data-grp-member]").forEach(el=>el.addEventListener("change",readDraft));
    document.getElementById("btn-submit-group")?.addEventListener("click", () => {
      readDraft();
      const {name,members} = m;
      void runAction(async () => {
        if (m.editingId) await api.updateGroupChat(m.editingId, name, members);
        else await api.createGroupChat(name, members);
        await openModal(null);
      });
    });
  }

  if (modal?.kind === "external_agents") {
    const m = modal;
    document.getElementById("m-ext-kind")?.addEventListener("change", (e) => {
      m.agentKind = (e.target as HTMLSelectElement).value as ExternalAgentKind;
      if (m.agentKind === "web") m.baseUrl = "";
      if (m.agentKind === "openai_api" && !m.baseUrl) m.baseUrl = "https://api.openai.com/v1";
      render();
    });
    document.querySelectorAll<HTMLElement>("[data-edit-ext]").forEach((el) => {
      el.onclick = () => {
        const agent = snapshot?.externalAgents.find((e) => e.id === el.dataset.editExt);
        if (!agent) return;
        Object.assign(m, {
          editingId: agent.id,
          agentKind: agent.kind,
          name: agent.name,
          baseUrl: agent.baseUrl || "",
          model: agent.model || "",
          command: agent.command || "",
          args: (agent.args || []).join(" "),
          workdir: agent.workdir || "",
        });
        render();
      };
    });
    document.querySelectorAll<HTMLElement>("[data-ext-preset]").forEach((el) => {
      el.onclick = () => {
        const p = el.dataset.extPreset;
        if (p === "openai") Object.assign(m, { agentKind: "openai_api", name: "GPT-4o", baseUrl: "https://api.openai.com/v1", model: "gpt-4o" });
        if (p === "deepseek") Object.assign(m, { agentKind: "openai_api", name: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" });
        if (p === "ollama") Object.assign(m, { agentKind: "openai_api", name: "Ollama-Qwen", baseUrl: "http://127.0.0.1:11434/v1", model: "qwen2.5:14b" });
        if (p === "claude") Object.assign(m, { agentKind: "local_cli", name: "Claude-Code", command: "claude", args: "-p" });
        if (p === "codex") Object.assign(m, { agentKind: "local_cli", name: "Codex-CLI", command: "codex", args: "exec {prompt}" });
        render();
      };
    });
    document.querySelectorAll<HTMLElement>("[data-del-ext]").forEach((el) => {
      el.onclick = () => {
        void runAction(() => api.deleteExternalAgent(el.dataset.delExt!));
      };
    });
    document.getElementById("btn-submit-ext")?.addEventListener("click", () => {
      const name = (document.getElementById("m-ext-name") as HTMLInputElement)?.value || "";
      const baseUrl = (document.getElementById("m-ext-url") as HTMLInputElement)?.value || "";
      const model = (document.getElementById("m-ext-model") as HTMLInputElement)?.value || "";
      const replaceKey = !!(document.getElementById("m-ext-key") as HTMLInputElement)?.checked;
      const command = (document.getElementById("m-ext-cmd") as HTMLInputElement)?.value || "";
      const argsRaw = (document.getElementById("m-ext-args") as HTMLInputElement)?.value || "";
      const workdir = (document.getElementById("m-ext-workdir") as HTMLInputElement)?.value || "";
      const wasEditing = Boolean(m.editingId);
      void runAction(async () => {
        if (m.agentKind === 'web' && !/^https?:$/.test(new URL(baseUrl).protocol)) throw new Error('请输入 HTTP(S) 地址');
        await api.upsertExternalAgent({
          id: m.editingId || undefined,
          kind: m.agentKind,
          name,
          baseUrl: baseUrl.trim(),
          replaceKey,
          model,
          command,
          args: argsRaw.split(/\s+/).filter(Boolean),
          workdir: workdir || null,
        });
        if (!m.manage) return openModal(null);
        m.editingId = null;
        m.name = "";
        render();
      }, wasEditing ? bi("已保存修改", "Saved") : bi("已添加外部 Agent", "External agent added"));
    });
  }

  if (modal?.kind === "group_knowledge") {
    const m = modal;
    const syncDrafts = () => {
      const ctxEl = document.getElementById("m-gk-ctx") as HTMLTextAreaElement | null;
      if (ctxEl) m.sharedContext = ctxEl.value;
      document.querySelectorAll<HTMLInputElement>("[data-gk-role]").forEach((inp) => {
        m.memberRoles[inp.dataset.gkRole!] = inp.value;
      });
    };
    document.querySelectorAll<HTMLElement>("[data-gk-tab]").forEach((el) => {
      el.onclick = () => {
        syncDrafts();
        m.tab = el.dataset.gkTab as "context" | "skills" | "roles";
        render();
      };
    });
    document.querySelectorAll<HTMLElement>("[data-gk-import-skill]").forEach((el) => {
      el.onclick = () => {
        const sk = snapshot?.skills.find((s) => s.id === el.dataset.gkImportSkill);
        if (!sk) return;
        m.sharedSkills.push({
          id: crypto.randomUUID(),
          name: sk.name,
          description: sk.description,
          content: sk.content,
          enabled: true,
          globalSkillId: sk.id,
        });
        render();
      };
    });
    document.querySelectorAll<HTMLInputElement>("[data-gk-toggle-skill]").forEach((el) => {
      el.onchange = () => {
        const idx = Number(el.dataset.gkToggleSkill);
        if (m.sharedSkills[idx]) m.sharedSkills[idx].enabled = el.checked;
      };
    });
    document.querySelectorAll<HTMLElement>("[data-gk-del-skill]").forEach((el) => {
      el.onclick = () => {
        m.sharedSkills.splice(Number(el.dataset.gkDelSkill), 1);
        render();
      };
    });
    document.getElementById("btn-submit-gk")?.addEventListener("click", () => {
      syncDrafts();
      const memberRoles = Object.entries(m.memberRoles)
        .filter(([, role]) => role.trim())
        .map(([keyStr, role]) => {
          const [kind, id] = keyStr.split(":") as [MemberKind, string];
          return { member: { kind, id }, role };
        });
      void runAction(async () => {
        await api.updateGroupKnowledge({
          groupId: m.groupId,
          sharedContext: m.sharedContext,
          sharedSkills: m.sharedSkills,
          memberRoles,
        });
        await openModal(null);
      }, "已保存群聊知识与技能");
    });
  }

  if (modal?.kind === "skill_editor") {
    const m = modal;
    document.getElementById("btn-submit-skill")?.addEventListener("click", () => {
      void runAction(async () => {
        await api.upsertSkill({
          id: m.editingId || undefined,
          name: (document.getElementById("m-sk-name") as HTMLInputElement).value,
          slug: (document.getElementById("m-sk-slug") as HTMLInputElement).value,
          category: (document.getElementById("m-sk-cat") as HTMLInputElement).value,
          scope: (document.getElementById("m-sk-scope") as HTMLSelectElement).value as SkillScope,
          description: (document.getElementById("m-sk-desc") as HTMLInputElement).value,
          content: (document.getElementById("m-sk-content") as HTMLTextAreaElement).value,
        });
        await openModal(null);
      }, "已保存 Skill");
    });
  }

  if (modal?.kind === "plugin_install") {
    const m = modal;
    document.getElementById("btn-fill-sample-plugin")?.addEventListener("click", () => {
      m.rawJson = SAMPLE_CUSTOM_PLUGIN_MANIFEST;
      render();
    });
    document.getElementById("btn-submit-plugin")?.addEventListener("click", () => {
      const raw = (document.getElementById("m-pl-json") as HTMLTextAreaElement).value;
      void runAction(async () => {
        await api.installCustomPlugin(raw);
        await openModal(null);
      });
    });
  }

  if (modal?.kind === "plugin_config") {
    const m = modal;
    document.getElementById("btn-submit-plugin-cfg")?.addEventListener("click", () => {
      void runAction(async () => {
        if (m.pluginId === "builtin-auto-approve") {
          const cooldownMs = Number((document.getElementById("m-pc-cooldown") as HTMLInputElement).value || 4000);
          const extraDangerKeywords = (document.getElementById("m-pc-danger") as HTMLInputElement).value || "";
          await api.updatePluginConfig(m.pluginId, { cooldownMs, extraDangerKeywords });
        } else if (m.pluginId === "builtin-quota-keepalive") {
          const intervalMins = Number((document.getElementById("m-pc-interval") as HTMLInputElement).value || 15);
          await api.updatePluginConfig(m.pluginId, { intervalMins });
        } else {
          const css = (document.getElementById("m-pc-css") as HTMLTextAreaElement).value || "";
          await api.updatePluginConfig(m.pluginId, {}, css);
        }
        await openModal(null);
      });
    });
  }
}

// Global Native macOS Titlebar Drag, Double-Click Zoom & ⌘\ Sidebar Toggle
function setupNativeWindowInteractions(): void {
  const isInteractiveTarget = (target: EventTarget | null): boolean => {
    const el = target instanceof HTMLElement ? target : null;
    if (!el) return true;
    return Boolean(el.closest("button, a, input, select, textarea, [data-no-drag]"));
  };

  document.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || e.detail > 1) return;
    const el = e.target instanceof HTMLElement ? e.target : null;
    if (!el?.closest("[data-window-drag]")) return;
    if (isInteractiveTarget(el)) return;
    e.preventDefault();
    void api.startWindowDrag();
  });

  document.addEventListener("dblclick", (e) => {
    const el = e.target instanceof HTMLElement ? e.target : null;
    if (!el?.closest("[data-window-drag]")) return;
    if (isInteractiveTarget(el)) return;
    void api.toggleWindowZoom();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && modal && !appLocked) {
      e.preventDefault();
      void openModal(null);
      return;
    }
    if (modal?.kind === "confirm") return;
    const mod = e.metaKey || e.ctrlKey;
    if (!mod || e.altKey || appLocked) return;
    const k = e.key.toLowerCase();
    if (k === "k") {
      e.preventDefault();
      if (modal?.kind === "command_palette") void openModal(null);
      else void openModal({ kind: "command_palette", query: "" });
      return;
    }
    if (k === "m") {
      e.preventDefault();
      document.getElementById("btn-toggle-mini-mode")?.click();
      return;
    }
    if (e.key === "=" || e.key === "+") {
      e.preventDefault();
      void api.setActiveMuseZoom(0.1).then((r) => showToast(`${bi("页面缩放", "Zoom")}: ${r.zoomPercent}%`));
      return;
    }
    if (e.key === "-") {
      e.preventDefault();
      void api.setActiveMuseZoom(-0.1).then((r) => showToast(`${bi("页面缩放", "Zoom")}: ${r.zoomPercent}%`));
      return;
    }
    if (e.key === "0") {
      e.preventDefault();
      void api.setActiveMuseZoom(0).then((r) => showToast(`${bi("页面缩放", "Zoom")}: ${r.zoomPercent}%`));
      return;
    }
    if (e.key === "\\") {
      e.preventDefault();
      void toggleSidebar();
      return;
    }
    if (isWinPlatform() && snapshot && snapshot.accounts.length > 0 && !modal) {
      if (e.key >= "1" && e.key <= "9") {
        const idx = Number(e.key) - 1;
        if (idx < snapshot.accounts.length) {
          e.preventDefault();
          void runAction(() => api.selectAccount(snapshot!.accounts[idx].id));
        }
      } else if (e.key === "[" || e.key === "]") {
        const cur = snapshot.accounts.findIndex((a) => a.id === snapshot!.activeAccountId);
        const len = snapshot.accounts.length;
        const nextIdx = e.key === "[" ? (cur <= 0 ? len - 1 : cur - 1) : (cur < 0 ? 0 : (cur + 1) % len);
        e.preventDefault();
        void runAction(() => api.selectAccount(snapshot!.accounts[nextIdx].id));
      }
    }
  });
}

function patchUpdateProgressInPlace(next: ManagerSnapshot): boolean {
  const prevUpd = snapshot?.updateState;
  const nextUpd = next.updateState;
  if (!prevUpd || !nextUpd) return false;
  const bothUpdating =
    (prevUpd.status === "downloading" || prevUpd.status === "installing") &&
    (nextUpd.status === "downloading" || nextUpd.status === "installing");
  if (!bothUpdating) return false;
  if (snapshot?.activeSection !== next.activeSection) return false;
  if (snapshot?.notice !== next.notice) return false;

  const pct = Math.round((nextUpd.progress || 0) * 100);
  const bars = document.querySelectorAll<HTMLElement>("[data-upd-progress-bar]");
  if (bars.length === 0) return false;

  bars.forEach((bar) => {
    bar.style.width = `${pct}%`;
  });
  document.querySelectorAll<HTMLElement>("[data-upd-progress-pct]").forEach((el) => {
    el.textContent = `${pct}%`;
  });
  document.querySelectorAll<HTMLElement>("[data-upd-progress-msg]").forEach((el) => {
    el.textContent = nextUpd.message || "正在自动更新…";
  });
  const topPill = document.getElementById("btn-open-update-modal");
  if (topPill) topPill.innerHTML = `${ICO.download} 更新中 ${pct}%`;
  const setBtn = document.getElementById("btn-open-update-modal-settings");
  if (setBtn) setBtn.innerHTML = `${ICO.download} 更新中 ${pct}%`;
  return true;
}

function patchDownloadProgressInPlace(next: ManagerSnapshot): boolean {
  const prevDls = snapshot?.downloads || [];
  const nextDls = next.downloads || [];
  if (prevDls.length === 0 || prevDls.length !== nextDls.length) return false;
  if (snapshot?.activeSection !== next.activeSection) return false;
  if (snapshot?.notice !== next.notice) return false;
  if (snapshot?.activeAccountId !== next.activeAccountId) return false;
  const sameShape = prevDls.every((d, i) => d.id === nextDls[i].id && d.status === nextDls[i].status);
  if (!sameShape) return false;
  const hasActive = nextDls.some((d) => d.status === "downloading");
  if (!hasActive) return false;

  const summary = summarizeDownloads(nextDls);
  const metaEl = document.querySelector<HTMLElement>("[data-dl-pill-meta]");
  const barEl = document.querySelector<HTMLElement>("[data-dl-pill-bar]");
  if (metaEl) metaEl.textContent = summary.metaText;
  if (barEl) {
    barEl.classList.toggle("indeterminate", !summary.hasKnownTotal);
    barEl.style.width = `${summary.hasKnownTotal ? summary.pct.toFixed(1) : "38"}%`;
  }

  for (const d of nextDls) {
    if (d.status !== "downloading") continue;
    const hasTot = (d.totalBytes || 0) > 0;
    const pct = hasTot ? Math.min(100, Math.round((d.receivedBytes / d.totalBytes) * 100)) : 0;
    const itemMeta = document.querySelector<HTMLElement>(`[data-dl-item-meta="${d.id}"]`);
    if (itemMeta) {
      itemMeta.textContent = hasTot
        ? `${formatDownloadSize(d.receivedBytes)} / ${formatDownloadSize(d.totalBytes)} (${pct}%)`
        : `${formatDownloadSize(d.receivedBytes)} · 下载中…`;
    }
    const itemBar = document.querySelector<HTMLElement>(`[data-dl-item-bar="${d.id}"]`);
    if (itemBar) {
      itemBar.classList.toggle("syncing", !hasTot);
      itemBar.style.width = `${hasTot ? pct : 36}%`;
    }
  }
  return Boolean(metaEl || modal?.kind === "downloads");
}

// One bounded startup sweep. Opening a board only reads the cache.
async function refreshBoards() {
  const accounts = (snapshot?.accounts || []).filter(a=>a.authState !== 'logged_out');
  if (!accounts.length) return;
  const native = isWinPlatform() ? null : api.scanScheduledTasks();
  const queue = [...accounts];
  async function worker() {
    while (queue.length) {
      const a=queue.shift()!;
      const valid = () => !!snapshot?.accounts.some(x=>x.id===a.id && x.email?.toLowerCase()===a.email?.toLowerCase() && x.authState!=='logged_out');
      if (!valid()) continue;
      const gateway = native ? undefined : await probeBoards(a,valid);
      for (const spaces of native ? [false] : [false,true]) {
        if (!valid()) break;
        await refreshBoard(a,spaces,async partial=>{
          const rows = native ? (await native).filter(row=>row.accountId===a.id) : await scanBoard(a,spaces,partial,gateway);
          return valid() ? rows : [];
        });
        if (modal?.kind==='tasks' && !!modal.spaces===spaces) render();
      }
    }
  }
  await Promise.all([worker(),worker()]);
}

async function init(): Promise<void> {
  setupNativeWindowInteractions();
  api.onSnapshot((next) => {
    next = {...next, accounts:orderedAccounts(next.accounts)};
    document.documentElement.dataset.platform = next.platform || "darwin";
    if (patchUpdateProgressInPlace(next) || patchDownloadProgressInPlace(next)) {
      snapshot = next;
      return;
    }
    const editingBridge = fourWay.editing() && snapshot?.activeSection === next.activeSection;
    snapshot = next;
    if (editingBridge) return;
    if (pressingCard && !appLocked) { pendingCardRender=true; return; }
    render();
    maybeAutoPromptUpdate(next);
  });
  snapshot = await api.getSnapshot();
  document.documentElement.dataset.platform = snapshot.platform || "darwin";
  if (snapshot.readOnly) { render(); return; }
  // Default to the dark theme once; afterwards the user's own choice wins.
  try {
    if (!localStorage.getItem("muse_theme_default_dark_v1")) {
      localStorage.setItem("muse_theme_default_dark_v1", "1");
      if (snapshot.settings.theme === "system") {
        snapshot = await api.updateSettings({ theme: "dark" });
      }
    }
  } catch {
    // ignore storage / bridge errors; applyTheme still falls back to dark
  }
  snapshot.accounts = orderedAccounts(snapshot.accounts);
  render();
  if (isWinPlatform()) { void fourWay.init(); void checkUnread(); void drainNotify(); void checkMail(); }
  void refreshBoards();
  maybeAutoPromptUpdate(snapshot);
}

void init();
