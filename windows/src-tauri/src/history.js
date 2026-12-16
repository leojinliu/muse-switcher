({action, path, debug = false, snapshotOnly = false}) => {
  const sidebarSelector = 'nav,aside,[role=navigation],[data-testid*=sidebar i],[class*=sidebar i],[id*=sidebar i],[data-sidebar]';
  const taskSelector = '[data-task-id],[data-testid*=task-row],[data-testid*=schedule i],li,article,tr,[role=listitem],[role=row],[class*=task-card i],[class*=task-item i]';
  const messageSelectors = ['[data-message-id]','[data-message-author-role]','[data-testid="message"]','[data-role="user"],[data-role="assistant"]','main article','main .markdown','[data-testid*=message-content i]','[class*=message-content i]'];
  const entries = 'nav button,aside button,[role=navigation] [role=button],[role=tab],[role=menuitem],header button,[data-sidebar] button,[class*=sidebar i] button,[data-testid*=sidebar i] [role=button]';

  // Discover open roots and readable frames without crossing the browser's origin boundary.
  let tree;
  function inspectTree() {
    if (tree) return tree;
    const roots=[{root:document,host:null}];
    let shadowCount=0, iframeCount=0, readableFrames=0;
    for (const {root} of roots) {
      for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) { shadowCount++; roots.push({root:el.shadowRoot,host:el}); }
        if (el.localName!=='iframe') continue;
        iframeCount++;
        try {
          const frame=el.contentDocument;
          if (frame?.body) { readableFrames++; roots.push({root:frame,host:el}); }
        } catch { /* inaccessible frame */ }
      }
    }
    return tree={roots,shadowCount,iframeCount,readableFrames};
  }
  const mainSelector='main,[role=main],[data-testid=chat-content],[class*=conversation-content i],[class*=chat-content i]';

  // Only control labels are free text. Keep body previews and URLs restricted.
  function diagnostics() {
    const labels = new Set(['Muse','Muse AI','Spaces','My Spaces','Tasks','Scheduled Tasks','Schedules','Automations','History','Chats','All chats','Conversations','Settings','Log in','Sign in','Loading','Loading...','New chat','空间','我的空间','定时任务','计划任务','历史记录','所有对话','设置','登录','加载中','新对话']);
    for (const label of ['Chat history','All Chats','New Chat','Create space','New space','New task','Create task','Load more','Show more','More','Search','Menu','Close','Open','Back','Next','Save','Cancel','Edit','Delete','Send','Retry','Help','Notifications','定時任務','全部对话','对话历史','对话列表','新建空间','创建空间','新建任务','创建任务','加载更多','显示更多','更多','搜索','菜单','关闭','打开','返回','下一步','保存','取消','编辑','删除','发送','重试','帮助','通知']) labels.add(label);
    function controlLabel(el) {
      const value = (el.innerText?.trim() || el.textContent?.trim() || el.getAttribute('aria-label') || el.title || el.alt || (el.localName==='input' && el.value) || '').trim();
      // Check the entire label before clipping, including pasted headers and signed URLs.
      if (/cookie|token|bearer|authorization|password|secret|(?:api|access|private|public|auth|signing)[-_ ]?key|\bkey\b|密钥|令牌|密码|凭证|[?&#=]|(?:sk|pk|ghp|github_pat)[-_]|[\w+/.-]{28,}/i.test(value)) return '[redacted]';
      return value.slice(0,240);
    }
    const buttons = Array.from(document.querySelectorAll('button,[role="button"],input[type="button"],input[type="submit"],input[type="reset"],input[type="image"]'),controlLabel);
    const linkTexts = Array.from(document.querySelectorAll('a,[role=link]'),controlLabel);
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
    const {roots,shadowCount,iframeCount,readableFrames}=inspectTree();
    const mainElements=[];
    for (const {root} of roots) {
      const main=root.querySelector(mainSelector) || root.body || root;
      for (const el of [main,...main.querySelectorAll('*')]) {
        if (!el.localName || el.closest(sidebarSelector)) continue;
        // Keep only structural class tokens, not user-defined IDs or message text.
        const classes=Array.from(el.classList||[]).filter(c=>/^(?:main|chat|conversation|message|content|thread|scroll|flex|markdown|prose|container|layout|body|wrapper)(?:[-_](?:area|list|item|view|body|pane|col|row|container|wrapper|content|root|main|scroll|text))*$/i.test(c));
        mainElements.push({tag:tag(el),class:classes.slice(0,5).join(' '),textLength:(el.innerText||el.textContent||'').length});
        if (mainElements.length>=12) break;
      }
      if (mainElements.length>=12) break;
    }
    const structure={bodyInnerTextLength:(document.body?.innerText||'').length,mainElements,shadowCount,iframeCount,readableFrames};
    if (snapshotOnly) return {...structure,tagCounts,buttons,linkTexts,bodyHtml2000,ready:document.readyState};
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
    return {...structure,tagCounts,buttons,linkTexts,bodyHtml2000,before:safeUrl(before),after:safeUrl(location.href),target:safeUrl(target),ready:document.readyState,title:preview(document.title),body500:action==='detail'?'[omitted]':preview(document.body?.innerText||''),counts,hrefs,network};
  }
  const before = location.href;
  let target = (typeof path==='string'?path:path?.route) || location.href;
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
    // Check the live control at click time, not keywords in conversation titles.
    function isCall(el) {
      const label=/^(?:(?:start|make|join) (?:a )?)?(?:(?:voice|audio|video) )?call(?: muse)?(?: button)?$|^(?:发起|开始)?(?:语音|视频)?(?:通话|呼叫)$/i;
      if ([el.innerText,el.textContent,el.title,el.getAttribute('aria-label'),el.getAttribute('data-tooltip')]
          .some(v=>label.test(v?.trim()))) return true;
      return ['data-testid','data-action','data-icon','name','id'].some(k=>{
        const id=(el.getAttribute(k)||'').replace(/([a-z])([A-Z])/g,'$1-$2');
        return /(?:^|[-_])call(?:[-_](?:btn|button|action|icon))?$/i.test(id);
      });
    }
    if (action === 'mail') {
      const mail = links.find(a => /^\/(?:mail|email|inbox|mailbox)(?:\/inbox)?\/?$/i.test(a.pathname));
      const button = all('nav button, aside button, [role="navigation"] [role="button"], [role="tab"]').find(el =>
        [el.innerText,el.title,el.getAttribute('aria-label')].some(s => /^(?:Muse\s*)?(?:Mail|Email|Inbox|邮箱|邮件|收件箱|个人邮箱)$/i.test(s?.trim())));
      if (mail) location.assign(mail.href);
      else if (button && !isCall(button)) button.click();
      else location.assign('https://muse.ai/mail');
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
    const board=action==='tasks'||action==='spaces';
    const loaders = all('main [aria-busy=true], [role=dialog] [aria-busy=true], [data-testid=loading]').filter(visible);
    const busy = loaders.some(el=>action!=='detail' || !el.closest(sidebarSelector+', [role=dialog], [role=toolbar]'));
    function settle(value) {
      const key = JSON.stringify(value);
      state.stable = (board || !busy) && key===state.last ? state.stable+1 : 0;
      state.last = key;
      return state.stable>=(action==='detail'?2:3);
    }
    function scrollBox(el) {
      let box=el?.parentElement;
      while (box && box!==document.scrollingElement && !(box.scrollHeight>box.clientHeight+2 && /auto|scroll/.test(getComputedStyle(box).overflowY))) box=box.parentElement;
      return box || document.scrollingElement;
    }
    function scroll(el,up=false) {
      const box=scrollBox(el);
      if (!box) return false;
      const before=box.scrollTop;
      box.scrollTop += (up?-1:1)*Math.max(1,Math.floor(box.clientHeight*0.85));
      return before!==box.scrollTop;
    }
    const controls='button,[role=button],[role=menuitem],[role=option],[role=link]';
    const buttons=all(controls).filter(el=>visible(el) && !el.closest('a[href],form,[data-message-id],[data-message-author-role],.markdown'));
    const createSpace=/^(?:create a space|create space|新建空间|创建空间)$/i;
    const viewTasks=/^(?:all reminders(?:\s*\(?\d+\)?)?|(?:view|show) (?:all )?scheduled tasks?|查看(?:全部|所有)?(?:定时|计划|预定)任务)$/i;
    const boundary=/^(?:all reminders(?:\s*\(?\d+\)?)?|questions|search|feed|ideas|goals|library|settings|main chat|side chats?|view scheduled tasks?|create a space|create space|搜索|设置|新建空间|创建空间|查看定时任务)$/i;
    const named=(el,re)=>[text(el),el.title,el.getAttribute('aria-label')].some(v=>re.test(v?.trim()));
    const sequence=board ? all(controls+',input[type=button],input[type=image]').filter(el=>!el.closest('[data-message-id],[data-message-author-role],.markdown')) : [];
    const caption=el=>text(el) || el.value?.trim() || el.alt?.trim() || '';
    const create=sequence.findIndex(el=>named(el,createSpace) || createSpace.test(caption(el)));
    const scheduled=/^(?:scheduled tasks?|定时任务|计划任务)$/i;
    const taskCount=/^(?:\d+\s*(?:scheduled tasks?|个?(?:定时|预定|计划)任务)|(?:scheduled tasks?|(?:定时|预定|计划)任务)\s*[(（]?\d+[)）]?)$/i;
    const listRoute=/^\/(?:history|chats|conversations|threads|side-chats)\/?$/i;
    const rowTitle=el=>text(el).split(/[\n\t]+/).map(s=>s.trim()).find(Boolean);
    const chatRoute=/^\/(?:c|chats?|side-chat|threads?|conversations?|session|tasks?)\/[\w-]+\/?$/;
    const sideChats=buttons.findIndex(el=>named(el,/^(?:side chats|侧边聊天|侧边对话)(?:\s*\(?\d+\)?)?$/i));
    const section=buttons[sideChats];
    if ((action==='history' || (action==='detail' && !path?.route && state.index!==path?.index)) &&
        section?.getAttribute('aria-expanded')==='false' && typeof section.click==='function' && !section.disabled && state.expanding!==section && !isCall(section)) {
      state.expanding=section;
      section.click();
      return {...wait('展开侧栏对话'),phase:'restore'};
    }
    if (section?.getAttribute('aria-expanded')==='true') state.expanding=null;
    const chatButtons=new Set();
    if (sideChats>=0) {
      for (const el of buttons.slice(sideChats+1)) {
        if (named(el,boundary) || named(el,viewTasks) || taskCount.test(text(el)) || scheduled.test(text(el))) break;
        chatButtons.add(el);
      }
    }
    if (action==='detail') {
      // Some builds expose text only on individual descendants, not the body or message wrappers.
      const exclude=sidebarSelector+', [role=toolbar],[role=menu],[role=dialog],[data-testid*=composer i],[class*=composer i],header,footer,h1,h2,[role=heading],form,script,style,noscript,template,[hidden],[aria-hidden=true],[contenteditable=true],textarea';
      const fallback=new Map(), messages=new Map();
      const content=el=>el.innerText?.trim() || el.textContent?.trim();
      const blocked=new Set();
      for (const {root,host} of inspectTree().roots) {
        if (host && (blocked.has(host.getRootNode()) || host.closest(exclude) || host.closest(controls))) {
          blocked.add(root); continue;
        }
        const main=root.querySelector(mainSelector) || root.body || root;
        for (const selector of messageSelectors) {
          const before=messages.size;
          for (const el of root.querySelectorAll(selector)) {
            if (visible(el) && !el.closest(exclude) && !el.closest(controls) && content(el)) messages.set(el,content(el));
          }
          if (messages.size>before) break;
        }
        if (messages.size) continue;
        for (const el of [main,...main.querySelectorAll('*')]) {
          if (el.closest?.(exclude) || el.closest?.(controls)) continue;
          if (el.getClientRects && !visible(el) && !el.childElementCount && el.localName!=='slot') continue;
          const value=el.childElementCount
            ? Array.from(el.childNodes).filter(n=>n.nodeType===3).map(n=>n.textContent.trim()).filter(Boolean).join(' ')
            : content(el);
          if (value) fallback.set(el,value);
        }
      }
      // Prefer message text: a changed page heading is not a new conversation body.
      const parts=messages.size?messages:fallback;
      const messageIds=JSON.stringify([...messages.keys()].map(el=>el.getAttribute('data-message-id')).filter(Boolean));
      const body=[...parts.values()].join('\n');
      if (typeof path==='string') {
        if (location.pathname!==path) return wait('对话跳转未到达');
      } else if (state.index!==path.index) {
        // Re-resolve controls after every SPA render. Never click toolbar/menu actions.
        const route=path.route;
        if (route && !chatRoute.test(route)) return {error:'不支持的对话路径'};
        const anchor=route && links.find(a=>a.pathname===route && visible(a) && !a.closest('form,.markdown,[data-message-id]'));
        const list=!route && listRoute.test(path.list) ? path.list : '';
        const listRoot=list && location.pathname===list && document.querySelector('main,[role=main]');
        const saved=!route && state.viewports?.get(path.title);
        const candidates=buttons.filter(el=>{
          if (el.disabled || el.closest('header,footer,[role=toolbar],[role=menu],[aria-haspopup]:not([aria-haspopup=false])') || named(el,boundary) || el===section) return false;
          // Keep the pre-1.8.22 destructive-control check separate from title discovery.
          const actionLabels=[rowTitle(el),el.getAttribute('aria-label'),el.title,el.getAttribute('data-testid'),el.getAttribute('data-action')];
          if (actionLabels.some(label=>/^(?:delete|remove|rename|archive|logout|sign.out|clear|confirm|删除|清空|移除|归档|退出|确认|注销)(?:$|[\s_-]|对话|会话)/i.test(label?.trim()))) return false;
          const normalize=s=>s?.replace(/\s+/g,' ').trim();
          if (![rowTitle(el),el.getAttribute('aria-label'),el.title].some(s=>normalize(s)===normalize(path.title))) return false;
          const id=el.getAttribute('data-conversation-id')||el.getAttribute('data-chat-id');
          if (route) return route===el.getAttribute('data-href') || route===el.getAttribute('data-path') || (id && route==='/c/'+id);
          return chatButtons.has(el) || el.closest(sidebarSelector) ||
            (listRoot && listRoot.contains(el)) || saved?.el===el ||
            named(el,/^(?:chat|conversation|thread|对话|会话|聊天)\s*[:：]/i) ||
            /^(?:chat|conversation|thread)[_-](?:row|item)/i.test(el.getAttribute('data-testid')||'');
        });
        const scoped=candidates.filter(el=>chatButtons.has(el));
        const item=anchor || (candidates.includes(saved?.el) && saved.el) ||
          (scoped.length===1 && scoped[0]) || (candidates.length===1 && candidates[0]);
        if (item && isCall(item) && !anchor && !route) return {error:'跳过 Call 按钮'};
        if (!item && (!route || location.pathname!==route)) {
          // After leaving a list page its links may no longer be mounted.
          if (route && state.navigating!==path.index) {
            state.navigating=path.index;
            location.assign(route);
            return {...wait('跳转到对话'),phase:'body'};
          }
          // The list probe ends at the bottom. A virtualized button may
          // have unmounted; restore its viewport and re-resolve it next poll.
          if (list && location.pathname!==list && state.returning!==path.index) {
            state.returning=path.index;
            location.assign(list);
            return {...wait('返回对话列表'),phase:'restore'};
          }
          // A remounted sidebar has a different scroll container. Keep the
          // offset in the native row as well, across full document changes.
          const peer=chatButtons.values().next().value || section || buttons.find(el=>el.closest(sidebarSelector));
          const seed=listRoot ? buttons.find(el=>listRoot.contains(el)) : peer;
          const box=saved?.box?.isConnected ? saved.box : seed && scrollBox(seed);
          const top=saved?.top ?? path.top;
          if (box && Number.isFinite(top)) {
            // Reordering on selection and variable row heights shift virtual windows.
            // Search near the original offset, never select by position alone.
            if (state.restore?.index!==path.index || state.restore.box!==box) {
              state.restore={index:path.index,box,step:0};
            }
            const stride=Math.floor(box.clientHeight*0.75);
            const limit=Math.max(0,box.scrollHeight-box.clientHeight);
            while (state.restore.step<=8) {
              const n=state.restore.step++;
              const offset=n ? top+(n%2?1:-1)*Math.ceil(n/2)*stride : top;
              if (n && (!stride || offset<0 || offset>limit)) continue;
              if (box.scrollTop===offset) continue;
              box.scrollTop=offset;
              return {...wait('恢复侧栏对话位置'),phase:'restore'};
            }
          }
          return wait(`未定位侧栏对话 · 侧栏 ${chatButtons.size} · 匹配 ${candidates.length} · 可恢复 ${Number(!!box && Number.isFinite(top))}`);
        }
        state.index=path.index; state.scrolled=false;
        state.rows=new Map(); state.stable=0; state.last=null;
        const active=route ? location.pathname===route : item.matches('[aria-current=page],[aria-selected=true],[data-active=true]');
        // Preserve the baseline on a retry if the selection changed before the text.
        const retry=active && state.pendingTitle===path.title && state.pendingRoute===route;
        if (!retry) { state.previous=active?'':body; state.previousIds=messageIds; }
        state.pendingTitle=path.title; state.pendingRoute=route;
        state.hadMessages=retry?state.hadMessages:messages.size>0;
        state.anchor=!!anchor;
        if (!active) {
          if (isCall(item)) { location.assign(route); return {...wait('跳转到对话'),phase:'body'}; }
          item.click(); return {...wait('已点击侧栏对话'),phase:'body'}; }
      }
      if (!body || (body===state.previous && (messageIds==='[]' || state.previousIds==='[]' || messageIds===state.previousIds)) || (state.hadMessages && !messages.size) || busy ||
          /^(?:loading|please wait|加载中|正在加载|请稍候)[.。…\s]*$/i.test(body) ||
          (typeof path!=='string' && state.anchor && location.pathname!==path.route)) {
        state.last=null; state.stable=0;
        return {...wait('等待新对话正文'),phase:'body'};
      }
      if (!settle([messageIds,body])) return {...wait('等待正文稳定'),phase:'settle'};
      state.pendingTitle=null;
      for (const value of parts.values()) state.rows.set(value,value);
      if (!state.scrolled && scroll(parts.keys().next().value,true)) {
        state.scrolled=true;
        return wait('等待对话正文及更早消息');
      }
      return {data:[...state.rows.values()].join('\n')};
    }
    const config = {
      spaces:[/^\/spaces\/?$/i,/^(?:spaces|my spaces|空间|我的空间)$/i],
      tasks:[/^\/(?:settings\/)?(?:scheduled-tasks|schedules|automations|cron-jobs|tasks)\/?$/i,/^(?:all reminders|reminders|scheduled tasks|tasks|schedules|automations|定时任务|计划任务|定時任務|任务)$/i],
      history:[/^\/(?:history|chats|conversations|threads|side-chats)\/?$/i,/^(?:all chats|chats|history|conversations|chat history|对话|会话|聊天|所有对话|全部对话|对话历史|历史记录|对话列表)$/i]
    }[action];
    if (!config) return {error:'未知操作'};
    const [route,label]=config;
    const matches=el=>[text(el),el.title,el.getAttribute('aria-label')].some(s=>label.test(s?.trim()));
    const heading=all('main h1,main h2,[role=main] h1,[role=main] h2,[role=dialog] h1,[role=dialog] h2,[role=heading],[role=tab][aria-selected=true]').find(el=>visible(el)&&matches(el));
    let sidebar=false;
    if (action==='spaces' && create>=0) {
      const rows=new Map();
      const navigation=/^(?:search|feed|ideas|goals|library|settings|main chat|side chats?|spaces?|my spaces|home|new chat|profile|notifications|help|menu|history|搜索|设置|首页|主聊天|侧边聊天|新建对话|空间|我的空间)(?:$|\s*\d+$|\n|\s+(?:⌘|Ctrl))/i;
      for (const el of sequence.slice(0,create)) {
        const raw=caption(el);
        if (named(el,boundary) || named(el,navigation) || scheduled.test(raw)) continue;
        const img=el.querySelector('img');
        const glyph=el.querySelector('svg,[role=img],i,[data-icon],[class*=icon i],[class*=avatar i],[style*=background-image]');
        const emoji=raw.match(/^\p{Extended_Pictographic}\uFE0F?/u)?.[0];
        if (!img && !glyph && !emoji) continue;
        const title=raw.slice(emoji?.length||0).trim().split('\n')[0] || img?.alt?.trim() || el.title;
        if (!title || navigation.test(title) || createSpace.test(title)) continue;
        let icon=img?.currentSrc || img?.src || emoji || glyph?.textContent?.trim() || glyph?.getAttribute?.('aria-label');
        if (!icon && glyph) icon=glyph.style?.backgroundImage?.match(/^url\(["']?([^"')]+)/)?.[1];
        // Rasterize simple SVG icons locally; never inject page markup into the manager.
        if (!icon && glyph?.localName==='svg') {
          try {
            const canvas=document.createElement('canvas');
            canvas.width=canvas.height=48;
            const ctx=canvas.getContext('2d');
            const box=glyph.viewBox.baseVal;
            ctx.scale(48/(box.width||24),48/(box.height||24));
            ctx.translate(-box.x,-box.y);
            const paths=glyph.querySelectorAll('path[d]');
            for (const node of paths) {
              const style=getComputedStyle(node);
              const path=new Path2D(node.getAttribute('d'));
              if (style.fill!=='none') { ctx.fillStyle=style.fill; ctx.fill(path); }
              if (style.stroke!=='none') { ctx.strokeStyle=style.stroke; ctx.lineWidth=parseFloat(style.strokeWidth); ctx.stroke(path); }
            }
            if (paths.length) icon=canvas.toDataURL('image/png');
          } catch { /* Unsupported vector icon: use the board default. */ }
        }
        if (img?.naturalWidth) {
          try {
            const canvas=document.createElement('canvas');
            canvas.width=canvas.height=48;
            canvas.getContext('2d').drawImage(img,0,0,48,48);
            icon=canvas.toDataURL('image/png');
          } catch { /* Cross-origin image: retain its URL. */ }
        }
        const path=el.getAttribute('data-path') || el.getAttribute('data-href') || el.getAttribute('href') || '';
        const valid=/^\/spaces?\/[\w-]+\/?$/.test(path);
        rows.set(valid?path:title,{title,icon,path:valid?path:'',titleOnly:!valid});
      }
      if (!settle([...rows.values()])) return wait('等待侧栏空间加载');
      return {data:[...rows.values()],warning:rows.size?'':'未找到空间按钮'};
    }
    const nextTime=el=>el.getAttribute('data-next-run-at') || el.getAttribute('data-next-run') ||
      el.querySelector('[data-next-run-at]')?.getAttribute('data-next-run-at') ||
      el.querySelector('time[datetime]')?.getAttribute('datetime') || '';
    const taskCards='[data-task-id],[data-testid*=task-row],[class*=task-item i],[class*=task-card i]';
    const parsedButtons=new Set();
    function taskRows() {
      const rows=new Map(state.rows);
      // Expanded cards may have a different key from a preview button.
      const titles=new Set([...rows.values()].map(r=>r.title));
      for (const [id,row] of state.preview || []) {
        if (!rows.has(id) && !titles.has(row.title)) rows.set(id,row);
      }
      return [...rows.values()];
    }
    const period=/\b(?:daily|every|weekly|monthly|yearly|hourly|weekdays?|weekends?|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\b|每(?:天|日|周|星期|月|年|小时|隔)|工作日|周期/i;
    const time=/\d{1,2}(?:[:：]\d{2}|\s*(?:am|pm)\b|点|時|时)/i;
    if (action==='tasks') {
      // Keep a bounded partial result if scrolling or a busy marker never settles.
      state.taskStart ??= Date.now();
      if (Date.now()-state.taskStart >= 20000) {
        const data=taskRows();
        if (data.length) return {data,warning:'任务列表未稳定，保留已读取条目'};
      }
      const direct=new Map();
      let lastDirect;
      let countButton;
      for (const el of sequence) {
        const raw=(caption(el)||el.getAttribute('aria-label')||el.title||'').replace(/\s+/g,' ').trim();
        if (!raw || viewTasks.test(raw) || label.test(raw)) continue;
        // A title can itself start with Daily (e.g. Daily digest · Every Monday 09:00).
        const offset=raw.search(period)===0 ? 1 : 0;
        const match=raw.slice(offset).search(period);
        const start=match<0 ? -1 : match+offset;
        if (taskCount.test(raw)) {
          if (visible(el) && !el.disabled) countButton=el;
          continue;
        }
        const once=state.originalButtons && !state.originalButtons.has(text(el)) && !chatButtons.has(el) &&
          (nextTime(el) || /\S+\s+\d{1,2}[:：]\d{2}(?:\s*[ap]m)?$/i.test(raw) || (time.test(raw) && /\b(?:today|tomorrow|next run)\b|今天|明天|下次运行/i.test(raw)));
        if (!once && (!period.test(raw) || (!time.test(raw) && !nextTime(el) && !/\n/.test(caption(el))))) continue;
        const split=start>0 ? start : period.test(raw) ? raw.search(time) : -1;
        const title=split<0 ? raw : raw.slice(0,split).replace(/[\s·|,–—-]+$/,'');
        const schedule=split<0 ? '' : raw.slice(split);
        const id=el.getAttribute('data-task-id') || raw;
        if (state.opened && !visible(el)) continue;
        const lines=caption(el).split(/\n+/).map(s=>s.trim()).filter(Boolean);
        const first=lines[0];
        const detail=lines.length>1 && title.startsWith(first+' ') ? title.slice(first.length).trim().replace(/^[-–—·|]\s*/, '') : '';
        direct.set(id,{id,title:detail?first:title||raw,detail,schedule,nextRunAt:nextTime(el)});
        parsedButtons.add(el);
        lastDirect=el;
      }
      const entry=buttons.find(el=>named(el,viewTasks) && !el.disabled) || countButton;
      const expected=Number((text(countButton)||text(entry)).match(/\d+/)?.[0]);
      const partial=!direct.size || expected>direct.size || (entry && entry!==countButton);
      if (!state.opened && partial && entry && !heading && !route.test(location.pathname) &&
          typeof entry.click==='function' && !isCall(entry)) {
        state.opened=Date.now();
        state.originalButtons=new Set(buttons.map(text));
        state.preview=direct;
        state.expected=expected;
        entry.click();
        return wait('打开定时任务');
      }
      // A reminder panel can update in place without a route, dialog or heading.
      // Keep the preview separate until the expanded content actually changes.
      if (state.preview && ([...direct.keys()].some(id=>!state.preview.has(id)) ||
          (direct.size && (heading || route.test(location.pathname))))) state.expanded=true;
      if (state.expanded || heading || route.test(location.pathname)) {
        for (const [id,row] of direct) state.rows.set(id,row);
        if (lastDirect && !(state.expected && taskRows().length>=state.expected) && scroll(lastDirect)) { state.stable=0; return wait('加载更多提醒'); }
      }
      if (!state.opened && !heading && !route.test(location.pathname) && direct.size) {
        if (all(taskCards).some(visible)) state.preview=direct;
        else {
          const rows=[...direct.values()];
          if (!settle(rows)) return wait('等待任务按钮');
          return {data:rows};
        }
      }
    }
    if (!route.test(location.pathname) && !heading && !(board && state.opened)) {
      if (state.opened && Date.now()-state.opened<3000) return wait('已点击入口，等待目标页面');
      const link=links.find(a=>route.test(a.pathname) && !a.search)
        || links.find(a=>a.href!==location.href && a.closest(sidebarSelector+",header") && matches(a));
      const button=all(entries).find(el=>visible(el)&&matches(el)) || buttons.find(matches);
      if (!state.opened && (link || button)) {
        state.opened=Date.now();
        if (link) { target=link.href; location.assign(link.href); } else if (!isCall(button)) button.click();
        return wait('导航到列表');
      }
      sidebar=action==='history'; // Some layouts expose conversations only in the home sidebar.
    }
    const dialog=action==='tasks' && all('[role=dialog],dialog,[role=menu]').find(visible);
    const root=dialog || heading?.closest('[role=dialog],main,[role=main]') || document.querySelector('main,[role=main]') || document.body;
    const scope=sidebar?document:root;
    let last;
    if (board) {
      const headingSelector='h1,h2,h3,h4,[role=heading]';
      const cards=new Set(links);
      for (const h of all(headingSelector)) {
        let card=h.closest('a[href],article,li,[role=listitem],[role=link],button,[class*=card i]');
        for (let p=h.parentElement; !card && p && p!==root; p=p.parentElement) {
          if (p.querySelectorAll(headingSelector).length>1) break;
          if (p.querySelector('img,a[href]')) card=p;
        }
        if (card) cards.add(card);
      }
      for (const card of cards) {
        if (!visible(card) || card.closest(sidebarSelector+',header,footer,form') || !root.contains(card)) continue;
        const a=card.href?card:card.querySelector('a[href]');
        if (a && a.origin!==location.origin) continue;
        const href=a?.pathname||'';
        const known=action==='spaces'?/^\/spaces?\/[\w-]+\/?$/.test(href):/^\/(?:scheduled-tasks|tasks?|schedules|automations|cron-jobs)\/[\w-]+\/?$/.test(href);
        const img=card.querySelector('img');
        const h=card.querySelector(headingSelector);
        if (!known && !(img && (h || a)) && !(h && a)) continue;
        if (action==='tasks' && !known && !route.test(location.pathname) && !heading && !state.opened && !/task|schedul|cron|任务|每天|每周|daily|weekly/i.test(href+' '+text(card))) continue;
        const lines=text(card).split(/[\n\t]+/).map(s=>s.trim()).filter(Boolean);
        const title=text(h)||lines[0]||img?.alt;
        if (!title || label.test(title) || /^(?:new |create |add |新建|创建|添加)/i.test(title)) continue;
        const id=href||title;
        if (action==='spaces') state.rows.set(id,{title,icon:img?.src,path:known?href:'',titleOnly:!known});
        else state.rows.set(id,{id,title,nextRunAt:nextTime(card),schedule:lines.filter(s=>s!==title).join(' · '),icon:img?.src});
      }
    }
    if (action==='tasks') {
      const candidates=new Set([...root.querySelectorAll(taskSelector),...all(taskCards)]);
      for (const el of candidates) {
        if (!visible(el) || el.closest('header,footer,form,[data-message-id],.markdown')) continue;
        const taskId=el.getAttribute('data-task-id');
        if (!taskId && !dialog && el.closest(sidebarSelector) && !el.matches(taskCards)) continue;
        if (!taskId && !heading && !route.test(location.pathname) && !state.opened && !el.matches(taskCards+',[data-testid*=schedule i]')) continue;
        const lines=text(el).split(/[\n\t]+/).map(s=>s.trim()).filter(Boolean);
        if (!lines.length || lines.length>12 || el.querySelector('th')) continue;
        const [title,...rest]=lines;
        if (taskCount.test(title) || viewTasks.test(title) || label.test(title)) continue;
        const status=rest.find(s=>/^(active|paused|disabled|enabled|completed|已启用|已暂停|暂停|已完成|运行中)$/i.test(s));
        const fields=rest.filter(s=>s!==status);
        const nextRunAt=nextTime(el) || (fields.length===2 && /^(?:today|tomorrow|in \d+|今天|明天|\d{4}[-/年]|\d{1,2}月)/i.test(fields[1]) ? fields.pop() : '');
        const periodIndex=fields.findIndex(s=>period.test(s) || time.test(s));
        const detail=periodIndex>0 ? fields.splice(0,periodIndex).join(' · ') : '';
        const schedule=fields.join(' · ');
        if (!schedule && !taskId) continue;
        const id=taskId || [...state.rows.values()].find(r=>r.title===title)?.id || title+' '+schedule;
        state.rows.set(id,{id,title,detail,status,schedule,nextRunAt}); last=el;
      }
    } else if (!board) {
      for (const a of links) {
        if (!chatRoute.test(a.pathname) || !visible(a)) continue;
        if (sidebar ? !a.closest(sidebarSelector) : !scope.contains(a)) continue;
        const title=text(a).split('\n')[0] || a.title || a.pathname;
        const icon=a.querySelector('img')?.src || title.match(/^\p{Extended_Pictographic}/u)?.[0];
        state.rows.set(a.pathname,{path:a.pathname,title,icon,body:''}); last=a;
      }
    }
    // Collect titles independently of whether a corresponding control is safe to open.
    const kind={history:/^(?:chat|conversation|thread|对话|会话|聊天)\s*[:：·-]?\s*/i,
      spaces:/^(?:space|空间)\s*[:：·-]?\s*/i,tasks:/^(?:scheduled task|task|定时任务|计划任务|任务)\s*[:：·-]?\s*/i}[action];
    const skip=/^(?:new|create|add|delete|edit|remove|open|close|back|save|next|share|rename|pause|resume|run|retry|more|load more|show more|search|menu|settings|profile|account|home|mail|inbox|send|cancel|help|notifications|log out|sign in|login|upgrade|新建|创建|添加|删除|编辑|保存|分享|暂停|重试|更多|加载更多|显示更多|搜索|菜单|设置|个人资料|首页|邮箱|发送|关闭|返回|帮助|通知|登录|退出)(?:\b|\s|$|对话|会话|聊天|空间|任务|定时任务)/i;
    const titles=new Set([...state.rows.values()].map(r=>r.title));
    for (const el of buttons) {
      const [title,...rest]=text(el).split(/[\n\t]+/).map(s=>s.trim()).filter(Boolean);
      if (el===section || !title || taskCount.test(title) || named(el,boundary) || named(el,viewTasks) || title.length>180 || skip.test(title) || /^(?:spaces?|chats?|history|conversations?|tasks?|scheduled tasks|my spaces|all chats|scheduled tasks|schedules|automations|空间|我的空间|对话|聊天|会话|所有对话|全部对话|对话列表|任务|定时任务|计划任务|历史记录)$/i.test(title) || matches(el)) continue;
      const attr=name=>el.getAttribute(name);
      const path=attr('data-href') || attr('data-path') || '';
      const validPath=action==='tasks'?false:action==='spaces'?/^\/spaces?\/[\w-]+\/?$/.test(path):/^\/(?:c|chats?|side-chat|threads?|conversations?|session)\/[\w-]+\/?$/.test(path);
      const id=action==='spaces'?attr('data-space-id'):action==='tasks'?attr('data-task-id'):attr('data-conversation-id')||attr('data-chat-id');
      const marked=id || kind.test(title) || kind.test(attr('aria-label')||'') || kind.test(attr('data-testid')||'');
      if (action==='spaces' && !route.test(location.pathname) && !heading && !marked && !validPath) continue;
      if (action==='tasks' && parsedButtons.has(el) && (state.expanded || heading || route.test(location.pathname))) continue;
      if (action==='tasks' && !id && state.originalButtons?.has(text(el)) && !(dialog && dialog.contains(el))) continue;
      if (action==='tasks' && dialog && !dialog.contains(el)) continue;
      if (action==='tasks' && !id && !dialog && el.closest(sidebarSelector) && !marked && !rest.length) continue;
      if (action==='history' && (scheduled.test(text(el)) || (!validPath && !id && isCall(el)))) continue;
      if (action==='history' && sidebar && sideChats>=0 && !chatButtons.has(el) && !validPath && !id) continue;
      if (!marked && !validPath) {
        if (action==='tasks' && !heading && !route.test(location.pathname) && (!state.opened || (!dialog && !rest.length && !nextTime(el)))) continue;
        if (sidebar ? !el.closest(sidebarSelector) && !chatButtons.has(el) : !scope.contains(el)) continue;
        if (el.closest('header,footer,[role=toolbar]') || /^(?:space|chat|conversation|task)\b|^(?:空间|对话|任务)/i.test(title)) continue;
      }
      if (board && titles.has(title)) continue;
      if (action==='tasks') {
        const key=id||title;
        state.rows.set(key,{id:key,title,nextRunAt:nextTime(el),schedule:rest.join(' · ')});
      } else {
        const route=validPath?path:id && /^[\w-]+$/.test(id)?(action==='spaces'?'/spaces/':'/c/')+id:'';
        if (!route && titles.has(title)) continue;
        if (!route && action==='history') {
          const box=scrollBox(el);
          (state.viewports ??= new Map()).set(title,{box,top:box?.scrollTop,el,inList:!sidebar && scope.contains(el)});
        }
        const key=route||'button:'+title;
        if (route) state.rows.delete('button:'+title);
        const row={path:route,title,body:'',titleOnly:!route};
        if (!route && action==='history') {
          row.top=state.viewports.get(title).top;
          if (!sidebar && listRoute.test(location.pathname)) row.list=location.pathname;
        }
        state.rows.set(key,row);
      }
      titles.add(title);
      last=el;
    }
    if (board && !state.rows.size && !route.test(location.pathname) && !heading && !dialog && (action!=='spaces' || create<0) && !state.opened) {
      state.homeSince ??= Date.now();
      if (Date.now()-state.homeSince<8000) return wait('等待侧栏入口');
      if (action==='spaces') { location.assign('/spaces'); return wait('尝试空间列表页'); }
    }
    if (state.originalButtons && !state.rows.size && Date.now()-state.opened<6000) return wait('等待任务条目');
    if (action==='tasks') {
      // Accumulate virtualized rows before settling; keep a partial preview
      // only when the expanded list yielded nothing.
      const complete=state.expected && taskRows().length>=state.expected;
      if (!complete && last && (dialog || heading || state.opened || route.test(location.pathname)) && scroll(last)) {
        state.stable=0;
        return wait('加载更多任务');
      }
      if (state.expected>taskRows().length && Date.now()-state.opened<10000) return wait('等待剩余任务');
      if (!state.rows.size && state.preview?.size) return {data:[...state.preview.values()],warning:'仅发现任务预览'};
      // A streaming chat behind a reminder panel is not a task loader.
      const taskScope=dialog || (heading || route.test(location.pathname) ? root : last?.parentElement);
      const taskBusy=loaders.some(loader=>taskScope?.contains(loader));
      if (taskBusy) return wait('任务区域仍在加载');
      if ((last || state.opened || !state.rows.size) && !settle([...state.rows.values()])) return wait('等待任务列表稳定');
    }
    if (action==='tasks') {
      const data=taskRows();
      if (!data.length && Date.now()-state.taskStart<20000) return wait(`等待任务条目 · 已打开 ${Number(!!state.opened)} · 弹窗 ${Number(!!dialog)} · 任务卡 ${all(taskCards).length}`);
      const warning = !data.length ? '未找到任务条目' : state.expected>data.length ? `任务 ${data.length}/${state.expected}` : '';
      return {data,warning};
    }
    if (action==='spaces' && (!state.rows.size || state.originalButtons) && !settle([...state.rows.values()])) return wait('等待列表渲染');
    if (board) return {data:[...state.rows.values()],warning:state.rows.size?'':'未找到空间按钮'};
    if (!state.rows.size && !sidebar && /^(?:no (?:scheduled tasks|spaces|chats|conversations)(?: yet)?|暂无(?:定时任务|空间|对话))[.!。]?$/im.test(text(root)) && settle([])) return {data:[]};
    state.emptySince ??= Date.now();
    if (!state.rows.size && Date.now()-state.emptySince>20000) return {error:'未找到对话列表'};
    if (!state.rows.size) return wait(sidebar?'未找到对话列表或侧栏条目':'目标页无记录或列表结构未识别');
    // An endlessly scrolling or busy feed must not consume the entire detail budget.
    state.listSince ??= Date.now();
    if (Date.now()-state.listSince>=20000) return {data:[...state.rows.values()]};
    const more=Array.from((sidebar?last?.closest(sidebarSelector):root)?.querySelectorAll('button')||[])
      .find(el=>visible(el)&&!el.disabled&&/^(load more|show more|加载更多|显示更多)$/i.test(text(el)));
    if (more && !busy && (more!==state.more || state.moreCount!==state.rows.size)) {
      state.more=more;
      state.moreCount=state.rows.size;
      state.stable=0;
      if (!isCall(more)) more.click();
      return wait('加载更多');
    }
    const rows=[...state.rows.values()];
    if (scroll(last) || !settle(rows)) return wait(`列表加载中 · ${rows.length}`);
    return {data:rows,warning:sidebar?'仅发现侧栏对话，可能不完整':more?'仍有更多记录，列表可能不完整':''};
  }
}
