import { isSpaceNoise, taskFields, orderedTasks, dedupeSpaces, spaceSlug } from '../shared/board-fields';
import { invoke } from './bridge';
import { mergeHistory } from '../shared/history';
import { historyRequest, indexStore } from './history-store';
import type { MuseAccountRecord, ScheduledTaskItem } from '../shared/types';

export type BoardItem = ScheduledTaskItem & { detail?:string; spaceId?:string; path?:string; slug?:string; icon?:string; nextRun?:string; nextStamp?:number };

function taskTime(r:Record<string,any>, zone?:string) {
  const raw = r.schedule_key ?? r.schedule ?? r.cron ?? r.recurrence ?? '';
  const schedule = typeof raw==='string' ? raw : JSON.stringify(raw);
  const split = schedule.split(/\s*(?:[·|,–—-]\s*)?(?:\bnext(?:\s+(?:run|execution|scheduled))?\b|下次(?:运行|执行|时间)?|下一次(?:运行|执行)?)\s*[:：]?\s*/i,2);
  const next = r.next_run_at || r.nextRunAt || r.scheduled_at || split[1] || '';
  const stamp = /^\d{10}(?:\d{3})?$/.test(next) ? Number(next)*(String(next).length===10?1000:1) :
    /^\d{4}-\d\d-\d\dT/.test(next) ? Date.parse(next) : NaN;
  return {nextStamp:Number.isFinite(stamp)?stamp:undefined,schedule:split[0].trim(), nextRun:Number.isFinite(stamp)?new Intl.DateTimeFormat('en-NZ',{timeZone:zone||'Pacific/Auckland',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(stamp).replace(',',''):String(next)};
}

type Gateway = {
  spaces?:Record<string,unknown>[]; tasks?:Record<string,unknown>[];
  history?:{path:string;title:string;body:string}[]; notes?:string[]; error?:string;
};
const sources=new Map<string,string>();

// One attempt per profile per startup. A failed attempt never blocks either DOM job.
export async function probeBoards(a:MuseAccountRecord, valid:()=>boolean) {
  let probe:Gateway;
  let timer:ReturnType<typeof setTimeout>|undefined;
  try {
    probe=await Promise.race([
      invoke<Gateway>('museHistory',{id:a.id,action:'gateway'}),
      new Promise<Gateway>(resolve=>{ timer=setTimeout(()=>resolve({error:'网关桥接超时'}),35000); })
    ]);
  } catch { probe={error:'网关视图不可用'}; }
  finally { clearTimeout(timer); }
  const notes=[...(probe?.notes||[])];
  if(probe?.error) notes.push(probe.error);
  const history=probe?.history?.filter(row=>row.title||row.body);
  if(history?.length && valid()) {
    try {
      const key=JSON.stringify(['gateway',a.id,a.email?.toLowerCase()]);
      const merged=mergeHistory(history,await indexStore(key)||[]);
      if(valid()) await indexStore(key,merged.entries);
      notes.push(`协议索引 ${merged.accepted} · 正文 ${merged.bodies}`);
    } catch { notes.push('聊天索引更新失败'); }
  } else notes.push('未更新聊天索引');
  return {probe,info:notes.join(' · ')};
}

type SpaceExport = {html?:string; bytes?:number; stage?:string; error?:string; notes?:string[]};
// In-app Space render source: standalone export.html over the same gateway.
// Throws with the failing stage so the UI can show it and fall back to Open.
export async function fetchSpaceHtml(a:MuseAccountRecord, slug:string):Promise<{html:string;dynamic:boolean}> {
  if (!/^[\w-]{1,128}$/.test(slug)) throw new Error('Space slug 无效');
  let timer:ReturnType<typeof setTimeout>|undefined;
  try {
    const r=await Promise.race([
      invoke<SpaceExport>('museHistory',{id:a.id,action:'spaceExport',slug}),
      new Promise<SpaceExport>(resolve=>{ timer=setTimeout(()=>resolve({error:'export.html 超时（65 秒）'}),65000); })
    ]);
    if (r?.html && r.html.length<=8*1024*1024 && /</.test(r.html))
      // export.html = static Space (srcdoc render works). cvm/v2 shell =
      // server-backed dynamic Space: srcdoc sandbox never rendered it
      // (v1.8.43-45 white screen), so the caller opens it natively.
      return {html:r.html, dynamic:/^(cvm|v2) /.test(r.stage||'')};
    throw new Error(r?.error || (r?.stage ? r.stage+' 未返回 HTML' : 'export.html 未返回 HTML'));
  } finally { clearTimeout(timer); }
}

export async function scanBoard(a:MuseAccountRecord, spaces:boolean, partial:(message:string)=>void, gateway?:Awaited<ReturnType<typeof probeBoards>>) {
    const items:BoardItem[] = [];
    let reason = '';
    const keyName=cacheKey(a,spaces);
    const protocol=gateway?.probe?.[spaces?'spaces':'tasks'];
    const info=gateway?.info||'';
    const normalize=(rows:Record<string,any>[])=>{
      const seen = new Set<string>();
      for (const r of rows ?? []) {
        if (!r || typeof r !== 'object') continue;
        const id = String(r.id ?? r.spaceId ?? r.space_id ?? r.slug ?? '');
        const title = String(r.title || r.name || r.label || r.description || id);
        if (spaces && isSpaceNoise(title)) continue;
        const {schedule,nextRun,nextStamp} = taskTime(r,rows===protocol?'Pacific/Auckland':undefined);
        let path:string|undefined;
        if (spaces && !r.titleOnly) {
          const link = String(r.path || r.url || r.href || (r.slug?`/library/artifacts/${r.slug}`:`/spaces/${id}`)).replace(/^https:\/\/muse\.ai\//,'/');
          if (!/^\/(spaces?|library\/artifacts)\/[\w-]+\/?$/.test(link)) { reason='链接不支持'; continue; }
          path = rows===protocol ? link : link.replace(/^\/spaces?\//,'/library/artifacts/');
        }
        const key = path || id || title+JSON.stringify(schedule);
        if (!spaces && seen.has(key)) continue;
        seen.add(key);
        items.push({id:key, accountId:a.id,accountAlias:a.alias,path,
          ...(spaces && rows===protocol ? {spaceId:id} : {}),
          slug:spaces ? (spaceSlug({slug:String(r.slug||''),path}) || undefined) : undefined,nextStamp,
          ...(spaces ? {title:title||key,schedule,nextRun} : taskFields(title||key,schedule,nextRun)),
          detail:spaces ? undefined : String(r.detail || (r.description !== title && r.description) || ""),
          icon:String(r.icon || r.emoji || r.iconUrl || r.icon_url || '🗂️'),
          status:String(r.status ?? r.state ?? '')});
      }
    };
    if(protocol?.length) normalize(protocol);
    if(items.length) {
      sources.set(keyName,'协议已连接｜'+info);
      return spaces ? dedupeSpaces(items) : items;
    }
    const fallback='协议无可用条目，已用缓存｜'+info;
    sources.set(keyName,fallback);
    normalize(await historyRequest(a.id,'',false,spaces?'spaces':'tasks', message=>{reason=message;}));
    if (spaces && !items.length) throw new Error(reason || '未找到空间');
    if(items.length) sources.set(keyName,'DOM（合并缓存） · '+fallback);
    if (!spaces && reason) partial(reason);
    return spaces ? dedupeSpaces(items) : items;
}

const memory = new Map<string,BoardItem[]>();
const failures = new Map<string,string>();
const cacheKey = (a:MuseAccountRecord, spaces:boolean) =>
  (spaces?'muse.board.v1:':'muse.board.panels.v2:')+JSON.stringify([a.id,a.email?.toLowerCase(),spaces]);

export function cachedBoard(accounts:MuseAccountRecord[], spaces:boolean) {
  const items:BoardItem[]=[], warnings:string[]=[];
  for (const a of accounts) {
    if (a.authState==='logged_out') continue;
    const key=cacheKey(a,spaces);
    if (!memory.has(key)) {
      try {
        const rows=JSON.parse(localStorage.getItem(key)||'[]');
        if (Array.isArray(rows)) memory.set(key,rows
          .filter(r=>r?.accountId===a.id && typeof r.title==='string' && !(spaces && isSpaceNoise(r.title)))
          .map(r=>spaces ? r : {...r,...taskFields(r.title,String(r.schedule || ''),r.nextRun || '')}));
      } catch { /* A corrupt entry must not prevent the other profiles loading. */ }
    }
    const rows=memory.get(key)||[];
    for (const row of spaces ? dedupeSpaces(rows) : orderedTasks(rows)) items.push({...row,accountAlias:a.alias});
    if (spaces) {
      if (failures.has(key)) warnings.push(`${a.alias} · ${failures.get(key)}`);
      continue;
    }
    const source=sources.get(key);
    const cached=rows.length?'缓存':'无缓存';
    if(source || failures.has(key) || rows.length) {
      warnings.push([a.alias,source?.startsWith('协议无')?'':source?'':cached,source,failures.get(key)].filter(Boolean).join(' · '));
    }
  }
  return {items,warnings};
}

export async function refreshBoard(a:MuseAccountRecord, spaces:boolean, load:(partial:(message:string)=>void)=>Promise<BoardItem[]>) {
  const key=cacheKey(a,spaces);
  try {
    let warning='';
    const fresh=await load(message=>{ warning=message; });
    if (!fresh.length) {
      if (spaces) throw new Error('未发现条目');
      failures.delete(key); // An absent task panel is not an error. Keep the last valid rows.
      return true;
    }
    // A refresh may run before the board has ever been opened this session.
    const prior=cachedBoard([a],spaces).items;
    const merged=new Map(prior.map(row=>[row.id,row]));
    for (const row of fresh) {
      const old=merged.get(row.id);
      merged.set(row.id,old ? {...old,...row, schedule:row.schedule || old.schedule,
        status:row.status || old.status, nextStamp:row.nextRun ? row.nextStamp : old.nextStamp, nextRun:row.nextRun || old.nextRun,
        icon:!row.icon || row.icon==='🗂️' ? old.icon || row.icon : row.icon} : row);
    }
    const rows=spaces ? dedupeSpaces([...merged.values()]) : [...merged.values()];
    memory.set(key,rows);
    failures.delete(key);
    try { localStorage.setItem(key,JSON.stringify(rows)); }
    catch { failures.set(key,'缓存写入失败，仅本次可用'); }
    if (warning) { failures.set(key,warning); return false; }
    return true;
  } catch (e) { failures.set(key,String(e)); return false; }
}

export type SpaceProxyResult = {status:number; text:string};
export async function spaceProxy(a:MuseAccountRecord, slug:string, path:string, method:string, body:string, contentType:string):Promise<SpaceProxyResult> {
  const r=await invoke<any>('museHistory',{id:a.id,action:'spaceProxy',slug,path,method,body,contentType});
  if (!r || !Number.isInteger(r.status)) throw new Error(r?.error || r?.stage || 'Space 数据通道无响应');
  return {status:r.status, text:String(r.text||'')};
}
export type MailboxResult = {address:string; threads:{id:string;subject:string;from:string;date:string;count:number;snippet:string}[]};
export type EmailThreadResult = {subject:string; messages:{from:string;to:string;subject:string;date:string;body:string}[]};
export async function fetchMailbox(a:MuseAccountRecord):Promise<MailboxResult> {
  let timer:ReturnType<typeof setTimeout>|undefined;
  try {
    const r=await Promise.race([
      invoke<any>('museHistory',{id:a.id,action:'mailbox'}),
      new Promise<any>(resolve=>{ timer=setTimeout(()=>resolve({error:'邮箱读取超时（40 秒）'}),40000); })
    ]);
    if (r?.error) throw new Error(r.error);
    if (!r?.mailbox && !r?.threads) throw new Error(r?.stage || '邮箱无响应');
    return {address:String(r.mailbox?.address||''), threads:Array.isArray(r.threads)?r.threads:[]};
  } finally { clearTimeout(timer); }
}
export async function fetchEmailThread(a:MuseAccountRecord, threadId:string):Promise<EmailThreadResult> {
  let timer:ReturnType<typeof setTimeout>|undefined;
  try {
    const r=await Promise.race([
      invoke<any>('museHistory',{id:a.id,action:'emailThread',threadId}),
      new Promise<any>(resolve=>{ timer=setTimeout(()=>resolve({error:'线程读取超时（40 秒）'}),40000); })
    ]);
    if (r?.error) throw new Error(r.error);
    if (!Array.isArray(r?.messages)) throw new Error(r?.stage || '线程无响应');
    return {subject:String(r.subject||''), messages:r.messages};
  } finally { clearTimeout(timer); }
}
export type NotifySession = {id:string; updated:number; unread:number; title:string};
export async function fetchNotifySessions(a:MuseAccountRecord):Promise<NotifySession[]> {
  const r=await invoke<any>('museHistory',{id:a.id,action:'notify'});
  if (!Array.isArray(r?.sessions)) throw new Error(r?.error || r?.stage || '通知轮询无响应');
  return r.sessions;
}
