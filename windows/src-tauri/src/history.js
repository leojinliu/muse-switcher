// WebView2 eval doesn't await promises. Keep independent slots for concurrent scans.
({action, key, path}) => {
  if (location.protocol !== 'https:' || !/(^|\.)muse\.ai$/.test(location.hostname)) return {waiting:true, error:'未进入 Muse'};
  if (document.readyState === 'loading') return {waiting:true,error:'文档加载中'};
  if (action === 'jump') {
    if (!/^\/(?:c|chats?|side-chat|threads?|conversations?|session|tasks?|spaces?)\/[\w-]+\/?$|^\/$/.test(path)) return {error:'不支持的路径'};
    location.assign(path);
    return {ok:true};
  }
  if (action === 'unread') {
    const n = Number(document.title.match(/^\s*[（(\[](\d+)[）)\]]/)?.[1]);
    const dots = document.querySelectorAll('nav [data-unread="true"],aside [data-unread="true"], [data-testid="unread-badge"], [data-testid="unread-indicator"]');
    return {data:n || Array.from(dots).reduce((sum,d)=>sum+(Number(d.textContent)||1),0)};
  }
  if (action === 'spacesDom') return {data:Array.from(document.links)
    .filter(a=>a.origin===location.origin && /^\/spaces?\/[\w-]+\/?$/.test(a.pathname))
    .map(a=>({path:a.pathname,name:a.innerText||a.title,icon:a.querySelector('img')?.src}))};
  const slots = window.__switcherRequests ||= new Map();
  if (action === 'poll') {
    const slot = slots.get(key);
    if (!slot) return {error:'页面已重载，请重试'};
    if (!slot.result) return {pending:true};
    slots.delete(key);
    return slot.result;
  }
  if (action !== 'get' || !/^\/api\/(?:conversations|chats|threads|messages|spaces|scheduled-tasks|scheduled_tasks|schedules|tasks|automations)(?:\/[\w-]+(?:\/messages)?)?(?:\?[^#]*)?$/.test(path)) return {error:'不支持的接口'};
  const slot = {start:Date.now()};
  for (const [id,v] of slots) if (Date.now()-v.start>60000) slots.delete(id);
  slots.set(key,slot);
  fetch(path,{method:'GET',credentials:'same-origin',mode:'same-origin',redirect:'error',cache:'no-store',
    headers:{Accept:'application/json'},signal:AbortSignal.timeout(15000)})
    .then(async r=>{
      const type = r.headers.get('content-type')?.split(';')[0];
      if (!r.ok) slot.result={status:r.status,error:`HTTP ${r.status} ${r.statusText}`};
      else {
        try { slot.result={data:await r.json()}; }
        catch { slot.result={status:r.status,error:`HTTP ${r.status} 非 JSON (${type})`}; }
      }
    }).catch(e=>{slot.result={error:e.name+' '+e.message};});
  return {pending:true};
}
