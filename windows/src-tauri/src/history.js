({action, path, requestId}) => {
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
  // WebView2 ExecuteScript returns synchronously. Poll a request-specific job,
  // rather than returning a Promise or starting the same Action repeatedly.
  const kinds = {
    spaces: /^(?:Spaces|SpaceList)$/,
    tasks: /^(?:ScheduledTasks|Schedules|ScheduledJobs|Automations|CronJobs|ScheduledTaskList)$/,
    history: /^(?:(?:Side)?Chats|Conversations|Threads|ChatHistory|ConversationList|ChatList)$/,
    detail: /^(?:Chat|SideChat|Conversation|Thread)(?:Messages|Details|ById)?$|^Messages$/
  };
  if (!Object.hasOwn(kinds,action) || action==='detail') return {error:'未知操作'};
  const jobs = window.__museReadJobs ??= new Map();
  const prior = jobs.get(action);
  if (prior && prior.id===requestId) {
    if (!prior.reply) return {waiting:true,error:prior.stage};
    jobs.delete(action);
    return prior.reply;
  }
  const modules = window.__museTp?.c;
  let call;
  for (const m of modules?.values?.() ?? []) {
    if (typeof m?.exports?.callServer==='function') { call=m.exports.callServer; break; }
  }
  if (!call) return {waiting:true,error:'Next.js callServer 未就绪'};
  const refs = window.__museReadRefs ?? new Map();
  function find(kind) {
    for (const [name,id] of refs) {
      const noun = name.replace(/^(?:fetch|get|list)(?:My|User|All|Hatch|Viewer)?/,'').replace(/Action$/,'');
      if (kinds[kind].test(noun)) return {name,id};
    }
  }
  const list = find(action);
  if (!list || (action==='history' && !find('detail'))) window.__museScanReadRefs?.();
  if (!list) return {waiting:true,error:`${action} 未发现只读列表 Action；bundle 相关名称：${[...refs.keys()].slice(0,12).join(', ')||'无'}`};
  const job = {id:requestId,stage:list.name};
  jobs.set(action,job);
  const fields = {spaces:['spaces'],tasks:['scheduledTasks','scheduled_tasks','schedules','tasks','automations','jobs'],
    history:['conversations','chats','threads','sideChats'],detail:['messages','turns']};
  async function pages(ref,kind,input) {
    const result=[], seen=new Set();
    let cursor;
    do {
      if (jobs.get(action)!==job || Date.now()-job.started>110000) throw Error('读取已中止');
      job.stage=ref.name;
      const res=await call(ref.id,[cursor==null?input:{...input,cursor}]);
      if (!res || res.error || res.success===false || res.ok===false) {
        const code=res?.status ?? res?.error?.code;
        throw Error(`请求失败 ${/^[\w-]{1,40}$/.test(String(code??''))?code:'返回为空或被拒绝'}`);
      }
      let data=res.data ?? res.result ?? res;
      if (kind==='detail') data=data.conversation ?? data.thread ?? data.chat ?? data;
      const key=fields[kind].find(k=>data[k]!=null);
      const group=key?data[key]:data;
      const rows=Array.isArray(group)?group:group.items ?? group.nodes ?? group.edges;
      if (!Array.isArray(rows)) throw Error('未识别列表结构');
      for (const row of rows) result.push(row?.node ?? row);
      const meta=group.pageInfo ?? data.pageInfo ?? data.pagination ?? data;
      const more=meta.hasNextPage ?? meta.hasMore ?? meta.has_more;
      cursor=more===false?null:meta.nextCursor ?? meta.next_cursor ?? (more?meta.endCursor:null);
      if ((more && !cursor) || (cursor && seen.has(cursor))) throw Error('分页游标缺失或重复');
      seen.add(cursor);
    } while(cursor);
    return result;
  }
  function text(v,depth=0) {
    if (depth>10 || !v) return '';
    if (typeof v==='string') return v.trim();
    if (Array.isArray(v)) return v.map(x=>text(x,depth+1)).filter(Boolean).join('\n');
    return text(v.text ?? v.body ?? v.content ?? v.parts ?? v.message ?? v.value,depth+1);
  }
  async function read() {
    job.started=Date.now();
    const rows=await pages(list,action,{});
    const result=[];
    for (const row of rows) {
      if (!row || typeof row!=='object') throw Error('列表记录格式错误');
      if (action!=='history') { result.push(row); continue; }
      const id=row.id ?? row.conversationId ?? row.threadId ?? row.chatId;
      const link=row.path || row.url || row.href || (id?`/c/${id}`:'');
      const u=new URL(link,location.origin);
      if (u.origin!==location.origin || !/^\/(?:c|chats?|side-chat|threads?|conversations?|session|tasks?)\/[\w-]+\/?$/.test(u.pathname)) throw Error('对话链接格式不支持');
      let messages=row.messages ?? row.turns;
      if (!Array.isArray(messages) || !messages.length || row.hasMoreMessages) {
        const detail=find('detail');
        if (!detail || !id) throw Error('缺少正文或未找到对话详情 Action');
        const key=/Thread/.test(detail.name)?'threadId':/Chat/.test(detail.name)?'chatId':'conversationId';
        messages=await pages(detail,'detail',{[key]:id});
      }
      const body=text(messages);
      if (messages.length && !body) throw Error('无法解析正文');
      result.push({path:u.pathname,title:row.title||row.name||'',body});
    }
    return result;
  }
  read().then(data=>{job.reply={data};},e=>{
    job.reply={error:`${job.stage} · ${String(e?.message||'调用失败').slice(0,140)}`};
  });
  return {waiting:true,error:job.stage};
}
