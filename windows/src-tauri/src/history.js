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
  // Each probe runs in a disposable profile view. A full navigation resets this
  // document's accumulator; the native caller retains the conversation list.
  const wait = error => ({waiting:true,error});
  if (document.readyState !== 'complete') return wait('等待页面加载');
  if (/^\/(login|sign-in|auth)(\/|$)/.test(location.pathname)) return {error:'需要重新登录'};
  const visible = el => el.getClientRects().length > 0;
  const text = el => el?.innerText?.trim() || el?.getAttribute('aria-label')?.trim() || '';
  const state = window.__museDomScan ??= {rows:new Map(), stable:0};
  const busy = all('main [aria-busy=true], [role=dialog] [aria-busy=true], [data-testid=loading]').some(visible);
  function settle(value) {
    const key = JSON.stringify(value);
    state.stable = !busy && key===state.last ? state.stable+1 : 0;
    state.last = key;
    return state.stable>=3;
  }
  function scroll(el,up=false) {
    let box=el?.parentElement;
    while (box && box!==document.scrollingElement && !(box.scrollHeight>box.clientHeight+2 && /auto|scroll/.test(getComputedStyle(box).overflowY))) box=box.parentElement;
    box ||= document.scrollingElement;
    if (!box) return false;
    const before=box.scrollTop;
    box.scrollTop += (up?-1:1)*Math.max(1,Math.floor(box.clientHeight*0.85));
    return before!==box.scrollTop;
  }
  if (action==='detail') {
    if (location.pathname!==path) return wait('对话跳转未到达');
    const selectors=['[data-message-id]','[data-message-author-role]','[data-testid="message"]','[data-role="user"],[data-role="assistant"]','main article','main .markdown'];
    const nodes=selectors.map(s=>all(s).filter(visible)).find(a=>a.length);
    if (!nodes) return wait('未识别消息正文');
    const body=nodes.map(text).filter(Boolean).join('\n');
    for (const node of nodes) {
      const line=text(node);
      if (line) state.rows.set(node.getAttribute('data-message-id')||line,line);
    }
    if (scroll(nodes[0],true) || !body || !settle(body)) return wait('等待对话正文及更早消息');
    return {data:[...state.rows.values()].join('\n')};
  }
  const config = {
    spaces:[/^\/spaces\/?$/i,/^(?:spaces|空间|我的空间)$/i],
    tasks:[/^\/(?:settings\/)?(?:scheduled-tasks|schedules|automations|cron-jobs|tasks)\/?$/i,/^(?:scheduled tasks|schedules|automations|定时任务|计划任务|定時任務)$/i],
    history:[/^\/(?:history|chats|conversations|threads|side-chats)\/?$/i,/^(?:all chats|chats|history|conversations|chat history|所有对话|全部对话|对话历史|历史记录|对话列表)$/i]
  }[action];
  if (!config) return {error:'未知操作'};
  const [route,label]=config;
  const matches=el=>[text(el),el.title,el.getAttribute('aria-label')].some(s=>label.test(s?.trim()));
  const heading=all('main h1,main h2,[role=dialog] h1,[role=dialog] h2,[role=heading],[role=tab][aria-selected=true]').find(el=>visible(el)&&matches(el));
  let sidebar=false;
  if (!route.test(location.pathname) && !heading) {
    if (state.opened) return wait('已点击入口，等待目标页面');
    const link=links.find(a=>route.test(a.pathname) && !a.search)
      || links.find(a=>a.href!==location.href && a.closest('nav,aside,header,[role=navigation]') && matches(a));
    const button=all('nav button, aside button, [role=navigation] [role=button], [role=tab], [role=menuitem], header button').find(el=>visible(el)&&matches(el));
    if (link || button) {
      state.opened=true;
      if (link) location.assign(link.href); else button.click();
      return wait('导航到列表');
    }
    if (action!=='history') return wait(action==='spaces'?'未到达 Spaces 页':'未找到定时任务入口');
    sidebar=true; // Some layouts expose conversations only in the home sidebar.
  }
  const root=heading?.closest('[role=dialog],main') || document.querySelector('main,[role=main]') || document.body;
  const scope=sidebar?document:root;
  let last;
  if (action==='tasks') {
    const candidates=Array.from(root.querySelectorAll('[data-task-id],[data-testid*=task-row],li,article,tr,[role=listitem],[role=row],[class*=task-card i]'));
    for (const el of candidates.filter(visible)) {
      const lines=text(el).split(/[\n\t]+/).map(s=>s.trim()).filter(Boolean);
      if (lines.length<2 || lines.length>12 || el.querySelector('th')) continue;
      const [title,...rest]=lines;
      const status=rest.find(s=>/^(active|paused|disabled|enabled|completed|已启用|已暂停|暂停|已完成|运行中)$/i.test(s));
      const schedule=rest.filter(s=>s!==status).join(' · ');
      if (!schedule) continue;
      const id=el.getAttribute('data-task-id')||title+' '+schedule;
      state.rows.set(id,{id,title,status,schedule}); last=el;
    }
  } else {
    const pattern=action==='spaces'?/^\/spaces?\/[\w-]+\/?$/:/^\/(?:c|chats?|side-chat|threads?|conversations?|session|tasks?)\/[\w-]+\/?$/;
    for (const a of links) {
      if (!pattern.test(a.pathname) || !visible(a)) continue;
      if (sidebar ? !a.closest('nav,aside,[role=navigation],[data-testid*=sidebar]') : !scope.contains(a)) continue;
      const title=text(a).split('\n')[0] || a.title || a.pathname;
      const icon=a.querySelector('img')?.src || title.match(/^\p{Extended_Pictographic}/u)?.[0];
      state.rows.set(a.pathname,{path:a.pathname,title,icon,body:''}); last=a;
    }
  }
  if (!state.rows.size && !sidebar && /^(?:no (?:scheduled tasks|spaces|chats|conversations)(?: yet)?|暂无(?:定时任务|空间|对话))[.!。]?$/im.test(text(root)) && settle([])) return {data:[]};
  if (!state.rows.size) return wait(sidebar?'未找到对话列表或侧栏链接':'目标页无记录或列表结构未识别');
  const more=Array.from((sidebar?last?.closest('nav,aside,[role=navigation]'):root)?.querySelectorAll('button')||[])
    .find(el=>visible(el)&&!el.disabled&&/^(load more|show more|加载更多|显示更多)$/i.test(text(el)));
  if (more && !busy && (more!==state.more || state.moreCount!==state.rows.size)) {
    state.more=more;
    state.moreCount=state.rows.size;
    state.stable=0;
    more.click();
    return wait('加载更多');
  }
  const rows=[...state.rows.values()];
  if (scroll(last) || !settle(rows)) return wait(`列表加载中 · ${rows.length}`);
  return {data:rows,warning:sidebar?'仅发现侧栏对话，可能不完整':more?'仍有更多记录，列表可能不完整':''};
}
