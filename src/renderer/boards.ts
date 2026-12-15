import { historyRequest } from './history-store';
import type { MuseAccountRecord, ScheduledTaskItem } from '../shared/types';

export type BoardItem = ScheduledTaskItem & { path?:string; icon?:string };
export async function scanBoard(accounts:MuseAccountRecord[], spaces:boolean, current:()=>boolean, update?:(result:{items:BoardItem[],warnings:string[]})=>void) {
  const items:BoardItem[] = [], warnings:string[] = [];
  await Promise.all(accounts.map(async a => {
    if (!current()) return;
    if (a.authState === 'logged_out') { warnings.push(`${a.alias} · 未登录`); return; }
    let reason = '';
    let rows:Record<string,any>[];
    try {
      rows = await historyRequest(a.id,'',false,spaces?'spaces':'tasks', message=>{reason=message;});
    } catch (e) {
      warnings.push(`${a.alias} · ${e}`);
      return;
    }
    const seen = new Set<string>();
    for (const r of rows ?? []) {
      if (!r || typeof r !== 'object') continue;
      const id = String(r.id ?? r.spaceId ?? r.space_id ?? r.slug ?? '');
      const title = String(r.title || r.name || r.label || r.description || id);
      const schedule = r.schedule ?? r.cron ?? r.recurrence ?? r.scheduled_at ?? r.next_run_at ?? r.nextRunAt ?? '';
      let path:string|undefined;
      if (spaces && !r.titleOnly) {
        const link = String(r.path || r.url || r.href || `/spaces/${id}`).replace(/^https:\/\/muse\.ai\//,'/');
        if (!/^\/spaces?\/[\w-]+\/?$/.test(link)) { reason='链接不支持'; continue; }
        path = link;
      }
      const key = path || id || title+JSON.stringify(schedule);
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({id:key, accountId:a.id,accountAlias:a.alias,title:title||key,path,
        icon:String(r.icon || r.emoji || r.iconUrl || r.icon_url || '🗂️'),
        schedule:typeof schedule==='string'?schedule:JSON.stringify(schedule),status:String(r.status ?? r.state ?? '')});
    }
    if (!seen.size) warnings.push(`${a.alias} · ${reason || (spaces?'未找到空间':'未找到任务')}`);
    if (current()) update?.({items,warnings});
  }));
  return {items,warnings};
}
