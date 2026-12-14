import { invoke } from './bridge';
import { historyRequest } from './history-store';
import { pages } from '../shared/history';
import type { MuseAccountRecord, ScheduledTaskItem } from '../shared/types';

export type BoardItem = ScheduledTaskItem & { path?:string; icon?:string };
export async function scanBoard(accounts:MuseAccountRecord[], spaces:boolean, current:()=>boolean) {
  const items:BoardItem[] = [], warnings:string[] = [];
  const fields = spaces ? ['spaces'] : ['scheduledTasks','scheduled_tasks','schedules','tasks','automations'];
  const paths = spaces ? ['spaces'] : ['scheduled-tasks','schedules','scheduled_tasks','automations','tasks'];
  for (const a of accounts) {
    if (!current()) break;
    if (a.authState === 'logged_out') continue;
    const errors:string[] = [];
    let rows:Record<string,any>[]|undefined;
    for (const path of paths) {
      try {
        rows = await pages(p=>historyRequest(a.id,p), '/api/'+path, fields);
        if (path === 'tasks') rows = rows.filter(r=>r && (r.schedule || r.cron || r.recurrence || r.next_run_at || r.scheduled_at || r.nextRunAt));
        break;
      } catch (e) {
        errors.push(`${path}: ${e}`);
        if (!current() || !/HTTP (404|405|400|200|422)|缺少列表/.test(String(e))) break;
      }
    }
    if (!rows && current()) {
      try {
        rows = spaces ? await historyRequest(a.id,'',false,'spacesDom') :
          (await invoke<{tasks:Record<string,any>[]}>('museHistory',{id:a.id,action:'taskDom'})).tasks;
      } catch (e) { errors.push(String(e)); }
      warnings.push(`${a.alias} · 仅页面扫描，可能不完整 · ${errors.join('; ')}`);
    }
    const seen = new Set<string>();
    for (const r of rows ?? []) {
      if (!r || typeof r !== 'object') continue;
      const id = String(r.id ?? r.spaceId ?? r.space_id ?? r.slug ?? '');
      const title = String(r.title || r.name || r.label || r.description || id);
      const schedule = r.schedule ?? r.cron ?? r.recurrence ?? r.scheduled_at ?? r.next_run_at ?? r.nextRunAt ?? '';
      let path:string|undefined;
      if (spaces) {
        const link = String(r.path || r.url || r.href || `/spaces/${id}`).replace(/^https:\/\/muse\.ai\//,'/');
        if (!/^\/spaces?\/[\w-]+\/?$/.test(link)) { warnings.push(`${a.alias} · ${title} 链接不支持`); continue; }
        path = link;
      }
      const key = path || id || title+JSON.stringify(schedule);
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({id:key, accountId:a.id,accountAlias:a.alias,title:title||key,path,
        icon:String(r.icon || r.emoji || r.iconUrl || r.icon_url || '🗂️'),
        schedule:typeof schedule==='string'?schedule:JSON.stringify(schedule),status:String(r.status ?? r.state ?? '')});
    }
  }
  return {items,warnings};
}
