import { isSpaceNoise, taskFields, orderedTasks } from '../shared/board-fields';
import { historyRequest } from './history-store';
import type { MuseAccountRecord, ScheduledTaskItem } from '../shared/types';

export type BoardItem = ScheduledTaskItem & { detail?:string; path?:string; icon?:string; nextRun?:string; nextStamp?:number };

function taskTime(r:Record<string,any>) {
  const raw = r.schedule ?? r.cron ?? r.recurrence ?? '';
  const schedule = typeof raw==='string' ? raw : JSON.stringify(raw);
  const split = schedule.split(/\s*(?:[·|,–—-]\s*)?(?:\bnext(?:\s+(?:run|execution|scheduled))?\b|下次(?:运行|执行|时间)?|下一次(?:运行|执行)?)\s*[:：]?\s*/i,2);
  const next = r.next_run_at || r.nextRunAt || r.scheduled_at || split[1] || '';
  const stamp = /^\d{10}(?:\d{3})?$/.test(next) ? Number(next)*(String(next).length===10?1000:1) :
    /^\d{4}-\d\d-\d\dT/.test(next) ? Date.parse(next) : NaN;
  return {nextStamp:Number.isFinite(stamp)?stamp:undefined,schedule:split[0].trim(), nextRun:Number.isFinite(stamp)?new Date(stamp).toLocaleString():String(next)};
}

export async function scanBoard(a:MuseAccountRecord, spaces:boolean, partial:(message:string)=>void) {
    const items:BoardItem[] = [];
    let reason = '';
    const rows:Record<string,any>[] = await historyRequest(a.id,'',false,spaces?'spaces':'tasks', message=>{reason=message;});
    const seen = new Set<string>();
    for (const r of rows ?? []) {
      if (!r || typeof r !== 'object') continue;
      const id = String(r.id ?? r.spaceId ?? r.space_id ?? r.slug ?? '');
      const title = String(r.title || r.name || r.label || r.description || id);
      if (spaces && isSpaceNoise(title)) continue;
      const {schedule,nextRun,nextStamp} = taskTime(r);
      let path:string|undefined;
      if (spaces && !r.titleOnly) {
        const link = String(r.path || r.url || r.href || `/spaces/${id}`).replace(/^https:\/\/muse\.ai\//,'/');
        if (!/^\/spaces?\/[\w-]+\/?$/.test(link)) { reason='链接不支持'; continue; }
        path = link;
      }
      const key = path || id || title+JSON.stringify(schedule);
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({id:key, accountId:a.id,accountAlias:a.alias,path,nextStamp,
        ...(spaces ? {title:title||key,schedule,nextRun} : taskFields(title||key,schedule,nextRun)),
        detail:spaces ? undefined : String(r.detail || (r.description !== title && r.description) || ""),
        icon:String(r.icon || r.emoji || r.iconUrl || r.icon_url || '🗂️'),
        status:String(r.status ?? r.state ?? '')});
    }
    if (spaces && !seen.size) throw new Error(reason || '未找到空间');
    if (!spaces && reason) partial(reason);
    return items;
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
    for (const row of spaces ? rows : orderedTasks(rows)) items.push({...row,accountAlias:a.alias});
    if (failures.has(key) && (!spaces || rows.length)) warnings.push(`${a.alias} · ${failures.get(key)}${rows.length?' · 显示上次结果':''}`);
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
    const rows=[...merged.values()];
    memory.set(key,rows);
    failures.delete(key);
    try { localStorage.setItem(key,JSON.stringify(rows)); }
    catch { failures.set(key,'缓存写入失败，仅本次可用'); }
    if (warning) { failures.set(key,warning); return false; }
    return true;
  } catch (e) { failures.set(key,String(e)); return false; }
}
