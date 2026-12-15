({action, path, debug = false, snapshotOnly = false}) => {
  const sidebarSelector = 'nav,aside,[role=navigation],[data-testid*=sidebar i],[class*=sidebar i],[id*=sidebar i],[data-sidebar]';
  const taskSelector = '[data-task-id],[data-testid*=task-row],[data-testid*=schedule i],li,article,tr,[role=listitem],[role=row],[class*=task-card i],[class*=task-item i]';
  const messageSelectors = ['[data-message-id]','[data-message-author-role]','[data-testid="message"]','[data-role="user"],[data-role="assistant"]','main article','main .markdown','[data-testid*=message-content i]','[class*=message-content i]'];
  const entries = 'nav button,aside button,[role=navigation] [role=button],[role=tab],[role=menuitem],header button,[data-sidebar] button,[class*=sidebar i] button,[data-testid*=sidebar i] [role=button]';

  // Emit only fixed UI vocabulary, never arbitrary text, IDs or URL parameters.
  function diagnostics() {
    const labels = new Set(['Muse','Muse AI','Spaces','My Spaces','Tasks','Scheduled Tasks','Schedules','Automations','History','Chats','All chats','Conversations','Settings','Log in','Sign in','Loading','Loading...','New chat','空间','我的空间','定时任务','计划任务','历史记录','所有对话','设置','登录','加载中','新对话']);
    for (const label of ['Chat history','All Chats','New Chat','Create space','New space','New task','Create task','Load more','Show more','More','Search','Menu','Close','Open','Back','Next','Save','Cancel','Edit','Delete','Send','Retry','Help','Notifications','定時任務','全部对话','对话历史','对话列表','新建空间','创建空间','新建任务','创建任务','加载更多','显示更多','更多','搜索','菜单','关闭','打开','返回','下一步','保存','取消','编辑','删除','发送','重试','帮助','通知']) labels.add(label);
    const buttons = Array.from(document.querySelectorAll('button,[role="button"],input[type="button"],input[type="submit"],input[type="reset"],input[type="image"]'), el => {
      if (el.closest(messageSelectors.join(','))) return '[omitted]';
      const text = (el.innerText?.trim() || el.textContent?.trim() || el.value || el.getAttribute('aria-label') || el.title || el.alt || '').trim();
      return !text || labels.has(text) ? text : '[redacted]';
    });
    // Never serialize raw innerHTML: text, comments, custom tag names and even
    // class/id values can contain account or message data.
    const tags = new Set('html head title meta base link style script noscript body main header footer aside nav section article address div span p br hr a button input select option optgroup textarea form fieldset legend label output datalist progress meter h1 h2 h3 h4 h5 h6 ul ol li dl dt dd menu table thead tbody tfoot tr th td caption col colgroup details summary dialog template slot iframe img picture source video audio canvas figure figcaption time b i u em strong small code pre blockquote mark sub sup kbd s del ins wbr svg path circle rect line polygon polyline ellipse g use defs symbol mask clippath'.split(' '));
    const tag = el => tags.has(el.localName) ? el.localName : 'other';
    const tagCounts = {};
    for (const el of document.querySelectorAll('*')) {
      const name = tag(el);
      tagCounts[name] = (tagCounts[name] || 0) + 1;
    }
    const empty = new Set('br hr img input meta link base source col wbr'.split(' '));
    let bodyHtml2000 = '';
    let el = document.body?.firstElementChild;
    while (el && bodyHtml2000.length < 2000) {
      bodyHtml2000 += `<${tag(el)}${el.hasAttribute('class')?' class':''}${el.hasAttribute('id')?' id':''}>`;
      if (el.firstElementChild) { el = el.firstElementChild; continue; }
      while (el && el !== document.body && bodyHtml2000.length < 2000) {
        if (!empty.has(tag(el))) bodyHtml2000 += `</${tag(el)}>`;
        if (el.nextElementSibling) { el = el.nextElementSibling; break; }
        el = el.parentElement;
      }
      if (el === document.body) break;
    }
    bodyHtml2000 = bodyHtml2000.slice(0,2000);
    if (snapshotOnly) return {tagCounts,buttons,bodyHtml2000,ready:document.readyState};
    const preview = value => value.slice(0,500).split(/\r?\n/).map(s=>s.trim()).filter(Boolean)
      .map(s=>labels.has(s)?s:'…').join('\n').slice(0,500);
    const routes = new Set('api v1 v2 auth login sign-in settings spaces space schedules scheduled-tasks automations cron-jobs tasks task history chats chat side-chat side-chats threads thread conversations conversation session c messages graphql assets'.split(' '));
    function safeUrl(value) {
      try {
        const u = new URL(value,location.href);
        if (u.protocol !== 'https:') return '[other]';
        const host = ['muse.ai','www.muse.ai','app.muse.ai','api.muse.ai'].includes(u.hostname) ? u.hostname : u.hostname.endsWith('.muse.ai')?'*.muse.ai':'[external]';
        return 'https://'+host+u.pathname.split('/').slice(0,8).map(s=>!s||routes.has(s)?s:':id').join('/');
      } catch { return '[invalid]'; }
    }
    const counts = {};
    for (const selector of new Set(['main','[role=main]','[role=dialog]','[role=heading]','h1','h2','a[href]','button','[role=link]','iframe','[aria-busy=true]',
      ...sidebarSelector.split(','), ...entries.split(','), ...taskSelector.split(','), ...messageSelectors,
      ...['spaces','tasks','scheduled-tasks','history','c','chat','conversation','thread','side-chat'].map(r=>`a[href*="/${r}/"]`)])) {
      counts[selector] = document.querySelectorAll(selector).length;
    }
    const hrefs = [...new Set(Array.from(document.links,a=>safeUrl(a.href)))].slice(0,60);
    const network = ['navigation','resource'].flatMap(type=>performance.getEntriesByType(type).slice(-40)
      .map(e=>({url:safeUrl(e.name),status:Number.isInteger(e.responseStatus) && e.responseStatus>0 ? e.responseStatus : null})));
    return {tagCounts,buttons,bodyHtml2000,before:safeUrl(before),after:safeUrl(location.href),target:safeUrl(target),ready:document.readyState,title:preview(document.title),body500:action==='detail'?'[omitted]':preview(document.body?.innerText||''),counts,hrefs,network};
  }
  const before = location.href;
  let target = path || location.href;
  if (snapshotOnly) return diagnostics();
  if (!debug) return scan();
  let result;
  try { result = scan(); } catch { result = {waiting:true,error:'页面解析异常'}; }
  try {
    const last = window.__museScanSample;
    if (!result.waiting || !last || last.stage !== result.error || Date.now()-last.time >= 5000) {
      result.debug = diagnostics();
      window.__museScanSample = {stage:result.error,time:Date.now()};
    }
  } catch { result.debug = {snapshotFailed:true}; }
  return result;

  function scan() {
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
    if (!document.body || (document.readyState !== 'complete' && (!debug || performance.now()<10000))) return wait('等待页面加载');
    if (/^\/(login|sign-in|auth)(\/|$)/.test(location.pathname)) return {error:'需要重新登录'};
    const visible = el => el.getClientRects().length > 0;
    const text = el => el?.innerText?.trim() || el?.textContent?.trim() || el?.getAttribute('aria-label')?.trim() || el?.title?.trim() || '';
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
      const nodes=messageSelectors.map(s=>all(s).filter(visible)).find(a=>a.length);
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
      spaces:[/^\/spaces\/?$/i,/^(?:spaces|my spaces|空间|我的空间)$/i],
      tasks:[/^\/(?:settings\/)?(?:scheduled-tasks|schedules|automations|cron-jobs|tasks)\/?$/i,/^(?:scheduled tasks|tasks|schedules|automations|定时任务|计划任务|定時任務|任务)$/i],
      history:[/^\/(?:history|chats|conversations|threads|side-chats)\/?$/i,/^(?:all chats|chats|history|conversations|chat history|对话|会话|聊天|所有对话|全部对话|对话历史|历史记录|对话列表)$/i]
    }[action];
    if (!config) return {error:'未知操作'};
    const [route,label]=config;
    const matches=el=>[text(el),el.title,el.getAttribute('aria-label')].some(s=>label.test(s?.trim()));
    const controls='button,[role=button],[role=menuitem],[role=option],[role=link]';
    const buttons=all(controls).filter(el=>visible(el) && !el.closest('a[href],form,[data-message-id],[data-message-author-role],.markdown'));
    const heading=all('main h1,main h2,[role=main] h1,[role=main] h2,[role=dialog] h1,[role=dialog] h2,[role=heading],[role=tab][aria-selected=true]').find(el=>visible(el)&&matches(el));
    let sidebar=false;
    if (!route.test(location.pathname) && !heading) {
      if (state.opened && Date.now()-state.opened<3000) return wait('已点击入口，等待目标页面');
      const link=links.find(a=>route.test(a.pathname) && !a.search)
        || links.find(a=>a.href!==location.href && a.closest(sidebarSelector+",header") && matches(a));
      const button=all(entries).find(el=>visible(el)&&matches(el)) || buttons.find(matches);
      if (!state.opened && (link || button)) {
        state.opened=Date.now();
        if (link) { target=link.href; location.assign(link.href); } else button.click();
        return wait('导航到列表');
      }
      if (action==='spaces' && !state.opened) return wait('未到达 Spaces 页');
      if (action==='tasks' && !state.opened && !buttons.some(el=>el.hasAttribute('data-task-id') || /^(?:scheduled task|task|任务|定时任务|计划任务)[:：\s-]+./i.test(text(el)))) return wait('未找到定时任务入口');
      sidebar=action==='history'; // Some layouts expose conversations only in the home sidebar.
    }
    const root=heading?.closest('[role=dialog],main,[role=main]') || document.querySelector('main,[role=main]') || document.body;
    const scope=sidebar?document:root;
    let last;
    if (action==='tasks') {
      const candidates=Array.from(root.querySelectorAll(taskSelector));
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
        if (sidebar ? !a.closest(sidebarSelector) : !scope.contains(a)) continue;
        const title=text(a).split('\n')[0] || a.title || a.pathname;
        const icon=a.querySelector('img')?.src || title.match(/^\p{Extended_Pictographic}/u)?.[0];
        state.rows.set(a.pathname,{path:a.pathname,title,icon,body:''}); last=a;
      }
    }
    // Read list controls without clicking arbitrary (potentially destructive) buttons.
    const kind={history:/^(?:chat|conversation|thread|对话|会话|聊天)\s*[:：·-]?\s*/i,
      spaces:/^(?:space|空间)\s*[:：·-]?\s*/i,tasks:/^(?:scheduled task|task|定时任务|计划任务|任务)\s*[:：·-]?\s*/i}[action];
    const skip=/^(?:new|create|add|delete|edit|remove|open|close|back|save|next|share|rename|pause|resume|run|retry|more|load more|show more|search|menu|settings|profile|account|home|mail|inbox|send|cancel|help|notifications|log out|sign in|login|upgrade|新建|创建|添加|删除|编辑|保存|分享|暂停|重试|更多|加载更多|显示更多|搜索|菜单|设置|个人资料|首页|邮箱|发送|关闭|返回|帮助|通知|登录|退出)(?:\b|\s|$|对话|会话|聊天|空间|任务|定时任务)/i;
    const titles=new Set([...state.rows.values()].map(r=>r.title));
    for (const el of buttons) {
      const [title,...rest]=text(el).split(/[\n\t]+/).map(s=>s.trim()).filter(Boolean);
      if (!title || title.length>180 || skip.test(title) || /^(?:spaces?|chats?|history|conversations?|tasks?|scheduled tasks|my spaces|all chats|scheduled tasks|schedules|automations|空间|我的空间|对话|聊天|会话|所有对话|全部对话|对话列表|任务|定时任务|计划任务|历史记录)$/i.test(title) || matches(el)) continue;
      const attr=name=>el.getAttribute(name);
      const path=attr('data-href') || attr('data-path') || '';
      const validPath=action==='tasks'?false:action==='spaces'?/^\/spaces?\/[\w-]+\/?$/.test(path):/^\/(?:c|chats?|side-chat|threads?|conversations?|session)\/[\w-]+\/?$/.test(path);
      const id=action==='spaces'?attr('data-space-id'):action==='tasks'?attr('data-task-id'):attr('data-conversation-id')||attr('data-chat-id');
      const marked=id || kind.test(title) || kind.test(attr('aria-label')||'') || kind.test(attr('data-testid')||'');
      if (!marked && !validPath) {
        if (action==='tasks' && !heading && !route.test(location.pathname) && !state.opened) continue;
        if (sidebar ? !el.closest(sidebarSelector) : !scope.contains(el)) continue;
        if (el.closest('header,footer,[role=toolbar]') || /^(?:space|chat|conversation|task)\b|^(?:空间|对话|任务)/i.test(title)) continue;
      }
      if (action==='tasks') {
        if (titles.has(title)) continue;
        const key=id||title;
        state.rows.set(key,{id:key,title,schedule:rest.join(' · ')});
      } else {
        const route=validPath?path:id && /^[\w-]+$/.test(id)?(action==='spaces'?'/spaces/':'/c/')+id:'';
        if (!route && titles.has(title)) continue;
        const key=route||'button:'+title;
        if (route) state.rows.delete('button:'+title);
        state.rows.set(key,{path:route,title,body:'',titleOnly:!route});
      }
      titles.add(title);
      last=el;
    }
    if (!state.rows.size && !sidebar && /^(?:no (?:scheduled tasks|spaces|chats|conversations)(?: yet)?|暂无(?:定时任务|空间|对话))[.!。]?$/im.test(text(root)) && settle([])) return {data:[]};
    if (!state.rows.size) return wait(sidebar?'未找到对话列表或侧栏条目':'目标页无记录或列表结构未识别');
    const more=Array.from((sidebar?last?.closest(sidebarSelector):root)?.querySelectorAll('button')||[])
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
}
