({action, path}) => {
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
  const all = selector => Array.from(document.querySelectorAll(selector));
  const links = Array.from(document.links).filter(a => a.origin === location.origin);
  if (action === 'mail') {
    const mail = links.find(a => /^\/(?:mail|email|inbox|mailbox)(?:\/inbox)?\/?$/i.test(a.pathname));
    const button = all('nav button, aside button, [role="navigation"] [role="button"], [role="tab"]').find(el =>
      [el.innerText,el.title,el.getAttribute('aria-label')].some(s => /^(?:Muse\s*)?(?:Mail|Email|Inbox|邮箱|邮件|收件箱|个人邮箱)$/i.test(s?.trim())));
    if (mail) location.assign(mail.href);
    else if (button) button.click();
    else return {waiting:true,error:'未找到 Muse 个人邮箱入口，请先打开账号侧栏'};
    return {ok:true};
  }
  const rows = new Map();
  const space = /^\/spaces?\/[\w-]+\/?$/;
  const chat = /^\/(?:c|chats?|side-chat|threads?|conversations?|session|tasks?)\/[\w-]+\/?$/;
  const clean = s => typeof s === 'string' ? s.trim() : '';
  const current = chat.test(location.pathname) ? location.pathname : location.pathname === '/' ? '/' : '';
  function text(v, depth=0) {
    if (!v || depth>8) return '';
    if (Array.isArray(v)) return v.map(x=>text(x,depth+1)).filter(Boolean).join('\n');
    if (typeof v !== 'object') return clean(v);
    return text(v.text ?? v.body ?? v.content ?? v.parts ?? v.message ?? v.value,depth+1);
  }
  function add(r,field) {
    if (!r || typeof r!=='object') return;
    const id = r.id ?? r.spaceId ?? r.space_id ?? r.slug ?? r.conversationId ?? r.conversation_id ?? r.threadId ?? r.chatId;
    const title = clean(r.title) || clean(r.name) || clean(r.label);
    if (action==='tasks') {
      const schedule = r.schedule ?? r.cron ?? r.recurrence ?? r.scheduled_at ?? r.next_run_at ?? r.nextRunAt ?? r.frequency;
      if (!title || (!schedule && !/scheduledtasks|scheduled_tasks|schedules/i.test(field))) return;
      const key = String(id ?? title+JSON.stringify(schedule));
      rows.set(key,{id:key,title,schedule:typeof schedule==='object'?JSON.stringify(schedule):String(schedule??''),status:clean(r.status)||clean(r.state)});
      return;
    }
    const fallback = id != null && /^[\w-]+$/.test(id) ? `${action==='spaces'?'/spaces':'/c'}/${id}` : '';
    const link = r.path || r.url || r.permalink || r.href || fallback;
    if (!link) return;
    let u;
    try { u = new URL(link, location.origin); } catch { return; }
    if (u.origin!==location.origin) return;
    const path = u.pathname.replace(/\/$/,'') || '/';
    const prev = rows.get(path);
    if (action==='spaces' && space.test(path)) {
      rows.set(path,{path,title:title||prev?.title||path,icon:clean(r.emoji)||clean(r.icon)||clean(r.iconUrl)||prev?.icon});
    } else if (action==='history' && (chat.test(path)||path==='/')) {
      const body = text(r.messages ?? r.turns);
      if (!body && !title) return;
      rows.set(path,{path,title:title||prev?.title||'',body:body.length>(prev?.body.length||0)?body:prev?.body||''});
    }
  }
  const fields = {spaces:/^(?:spaces|mySpaces|userSpaces)$/i,tasks:/^(?:scheduled_?tasks|schedules|tasks|automations|cronJobs)$/i,
    history:/^(?:conversations?|chats?|threads?|sideChats|messages|turns)$/i}[action];
  if (!fields) return {error:'未知页面操作'};
  const seen = new WeakSet();
  let budget = 40000;
  function walk(v, depth=0, parent='') {
    if (!v || typeof v!=='object' || seen.has(v) || depth>24 || --budget<0) return;
    seen.add(v);
    if (Array.isArray(v)) {
      for (const item of v) { if (budget<0) break; walk(item,depth+1,parent); }
      return;
    }
    for (const [k,x] of Object.entries(v)) {
      if (fields.test(k) && x && typeof x==='object') {
        const list = Array.isArray(x) ? x : x.items ?? x.nodes ?? x.edges ?? x.results ?? x.data ?? [x];
        if (Array.isArray(list)) {
          if (/^(messages|turns)$/i.test(k)) {
            if (current && !/^(conversations?|chats?|threads?)$/i.test(parent)) add({path:current,messages:list},k);
          } else for (const item of list) add(item?.node ?? item,k);
        }
      }
      if (!/^(messages|turns|content|body|parts)$/i.test(k)) walk(x,depth+1,k);
    }
  }
  try {
    for (const state of [window.__NEXT_DATA__,window.__INITIAL_STATE__,window.__PRELOADED_STATE__,window.__APOLLO_STATE__]) walk(state);
    const parse = raw => { try { walk(JSON.parse(raw)); } catch {} };
    for (const el of all('script[type="application/json"]')) parse(el.textContent);
    // Flight records can span chunks; parse JSON only, never execute page scripts.
    if (Array.isArray(window.__next_f)) {
      const stream = window.__next_f.filter(x=>x?.[0]===1).map(x=>x[1]).join('');
      for (const line of stream.split('\n')) parse(line.replace(/^[\da-f]+:[IJ]?/i,''));
    }
    if (action==='tasks') {
      for (const el of all('[data-schedule], [data-cron], [data-testid*="scheduled-task" i], [class*="schedule" i] li, [data-testid*="schedule" i] [role="listitem"]')) {
        const lines = clean(el.innerText).split('\n').map(clean).filter(Boolean);
        const schedule = el.dataset.schedule || el.dataset.cron || lines.slice(1).find(s=>/每天|每日|每周|每月|每隔|每小时|定时|daily|weekly|monthly|hourly|cron|every\s|\d+:\d+/i.test(s));
        if (lines.length<=8 && schedule) add({id:el.dataset.taskId,title:lines[0],schedule,status:lines.find(s=>/暂停|启用|active|paused|disabled/i.test(s))},'tasks');
      }
    } else {
      for (const a of links) if ((action==='spaces'?space:chat).test(a.pathname)) add({path:a.pathname,title:a.innerText||a.title,icon:a.querySelector('img')?.src});
      if (action==='history' && current) add({path:current,messages:all('[data-message-id], [data-message-author-role], user-query, model-response').map(el=>el.innerText)});
    }
  } catch (e) { return {error:`读取页面状态失败: ${e.message}`}; }
  if (!rows.size) return {waiting:true,error:`${({spaces:'Spaces',tasks:'定时任务',history:'对话'})[action]}：页面状态和 DOM 均无可识别记录（为空或尚未加载）`};
  return {data:[...rows.values()]};
}
