export function isSpaceNoise(title:string) {
  return /^show\s+in\s+library$/i.test(title.trim());
}

// Some task cards flatten the next occurrence into the title or schedule.
const clock = /(?:[01]?\d|2[0-3])[:：][0-5]\d(?:\s*[ap]m)?|(?:1[0-2]|0?[1-9])\s*[ap]m/i;
const date = /today|tomorrow|今天|明天|(?:\d{4}[-/])?\d{1,2}[-/]\d{1,2}|\d{1,2}月\d{1,2}日|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2}/i;
const occurrence = `(?:(?:${date.source})[,，]?\\s*(?:at\\s+)?(?:上午|下午)?)?(?:${clock.source})`;
const separator = /[\s·|,，–—-]+/;
const suffix = new RegExp(`^(.+?)${separator.source}(?:(?:next run|下次运行|下次执行|at)[:：]?\\s*)?(${occurrence})$`, 'i');
const prefix = new RegExp(`^(${occurrence})${separator.source}(.+)$`, 'i');
const standalone = new RegExp(`^${occurrence}$`, 'i');

export function taskFields(title:string, schedule:string, nextRun:string) {
  const end = suffix.exec(title.trim());
  const start = end ? null : prefix.exec(title.trim());
  const time = end?.[2] || start?.[1];
  if (time) {
    title = (end?.[1] || start![2]).trim();
    nextRun ||= time;
  } else if (!nextRun) {
    const text = schedule.trim();
    nextRun = standalone.test(text) ? text : suffix.exec(text)?.[2] || '';
  }
  if (/^task$/i.test(schedule.trim())) schedule = '';
  return {title,schedule,nextRun};
}

const museOrder = ['小咪头', '小小咪头', '咪头子', '阿哒哒', '阿哒'];
export function orderedAccounts<T extends {alias:string}>(accounts:T[]):T[] {
  const rank = (a:T) => {
    const i = museOrder.indexOf(a.alias.trim());
    return i < 0 ? museOrder.length : i;
  };
  return [...accounts].sort((a,b)=>rank(a)-rank(b));
}

// Keep the original timestamp for sorting; the localized display text may not round-trip.
export function orderedTasks<T extends {nextRun?:string; nextStamp?:number; schedule:string}>(rows:T[], now=new Date()) {
  function key(row:T) {
    if (row.nextStamp != null && Number.isFinite(row.nextStamp)) return row.nextStamp;
    const value=(row.nextRun || taskFields('',row.schedule,'').nextRun).trim().replace('：',':');
    if (!value) return Infinity;
    const time=/^(.*?)(上午|下午)?(\d{1,2})(?::(\d{2})(?::(\d{2}))?)?\s*([ap]m)?$/i.exec(value);
    if (!time || !(time[4] || time[6])) return Date.parse(value) || Infinity;
    const [,prefix,cn,h,m,sec,en]=time;
    const meridian=cn || en;
    const hour=meridian ? Number(h)%12 + (/pm|下午/i.test(meridian)?12:0) : Number(h);
    const day=prefix.trim().replace(/(?:[,，]?\s*at|[,，])$/i,'').trim();
    const when=new Date(now);
    if (/^(tomorrow|明天)$/i.test(day)) when.setDate(when.getDate()+1);
    else if (day && !/^(today|今天)$/i.test(day)) {
      const numeric=/^(?:(\d{4})[-/年])?(\d{1,2})[-/月](\d{1,2})日?$/.exec(day);
      if (numeric) when.setFullYear(Number(numeric[1]) || now.getFullYear(),Number(numeric[2])-1,Number(numeric[3]));
      else when.setTime(Date.parse(/\d{4}/.test(day)?day:`${day} ${now.getFullYear()}`));
    }
    return when.setHours(hour,Number(m||0),Number(sec||0),0) || Infinity;
  }
  return rows.map(row=>({row,time:key(row)})).sort((a,b)=>a.time-b.time).map(x=>x.row);
}

// Preserve hyphenated words, dates and any further separators in the detail.
export function taskLabel(title:string, detail='') {
  const parts = /^(.+?)(?:\s+[-–—·|]\s+|[\r\n]+)([\s\S]+)$/.exec(title.trim());
  if (detail.trim()) return {title:parts?.[2]===detail.trim() ? parts[1] : title, detail:detail.trim()};
  return parts ? {title:parts[1].trim(), detail:parts[2].trim()} : {title,detail:''};
}

// Protocol rows carry slug/path; DOM/cache rows may carry only an icon and a
// different id. Merge same-account rows by slug or normalized title, keeping
// the real icon plus the protocol slug/path.
export type SpaceRow = {id:string; accountId:string; title:string; path?:string; slug?:string; icon?:string;
  schedule?:string; status?:string; nextRun?:string; nextStamp?:number};
export function spaceSlug(row:Partial<SpaceRow>):string {
  if (typeof row.slug==='string' && /^[\w-]{1,128}$/.test(row.slug)) return row.slug;
  const m=/^\/(?:spaces?|library\/artifacts)\/([\w-]{1,128})\/?$/.exec(row.path||'');
  return m ? m[1] : '';
}
export function normalizedSpaceTitle(title:string):string {
  return title.normalize('NFKC').toLowerCase().replace(/[\s\-_·|•:：,，.。!！?？'"“”‘’()（）[\]【】]+/g,'');
}
const realIcon=(icon?:string)=>!!icon && icon!=='🗂️';
export function dedupeSpaces<T extends SpaceRow>(rows:T[]):T[] {
  const out:T[]=[];
  for (const row of rows) {
    const slug=spaceSlug(row), title=normalizedSpaceTitle(row.title||'');
    const i=out.findIndex(old=>old.accountId===row.accountId &&
      ((slug && spaceSlug(old)===slug) || (title && normalizedSpaceTitle(old.title||'')===title)));
    if (i<0) { out.push(slug && !row.slug ? {...row,slug} : row); continue; }
    const old=out[i], oldSlug=spaceSlug(old);
    // An explicit slug (protocol) beats a path-derived one; otherwise the
    // later (fresher) row's path wins.
    const keepSlug = row.slug ? slug : old.slug ? oldSlug : slug || oldSlug;
    const path = (row.slug ? row.path : old.path) || (keepSlug ? '/library/artifacts/'+keepSlug : row.path || old.path);
    out[i]={...old,...row,
      title:old.title || row.title,
      slug:keepSlug || undefined, path,
      id:path || keepSlug || row.id || old.id,
      icon:realIcon(row.icon) ? row.icon : realIcon(old.icon) ? old.icon : row.icon || old.icon,
      schedule:row.schedule || old.schedule, status:row.status || old.status,
      nextRun:row.nextRun || old.nextRun, nextStamp:row.nextRun ? row.nextStamp : old.nextStamp};
  }
  return out;
}

const SCHEDULE_RULES: ReadonlyArray<[RegExp, (...m: string[]) => string]> = [
  [/^interval@(\d+[a-z]+)$/i, (_, v) => `Every ${v}`],
  [/^daily@(\d{1,2}:\d{2})(?::\d{2})?$/i, (_, hm) => `Daily ${hm}`],
  // weekly@Mon,Tue,Thu,Fri-08:40:00 -> Weekly Mon/Tue/Thu/Fri 08:40
  [/^weekly@([a-z]+(?:\s*[,/]\s*[a-z]+)*)[-\s]+(\d{1,2}:\d{2})(?::\d{2})?$/i,
    (_, days, hm) => `Weekly ${days.split(/\s*[,/]\s*/).map((d:string)=>d[0].toUpperCase()+d.slice(1).toLowerCase()).join('/')} ${hm}`],
  [/^runonce@(\d{4}-\d{2}-\d{2})[T\s](\d{1,2}:\d{2})(?::\d{2})?$/i, (_, date, hm) => `Once ${date} ${hm}`],
  [/^monthly@(\d{1,2})[-\s]+(\d{1,2}:\d{2})(?::\d{2})?$/i, (_, day, hm) => `Monthly ${day} ${hm}`],
];

/** Format raw schedule tokens (e.g. `interval@2h`, `daily@00:00:00`) for display. */
export function formatSchedule(raw: string): string {
  const s = raw.trim();
  for (const [re, format] of SCHEDULE_RULES) {
    const m = re.exec(s);
    if (m) return format(...m);
  }
  return raw;
}
