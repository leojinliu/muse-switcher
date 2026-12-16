// Pacific/Auckland wall-clock windows for NAS search filters.
const zone='Pacific/Auckland';
function parts(epoch:number) {
  const p=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',weekday:'short'}).formatToParts(epoch);
  const get=(t:string)=>p.find(x=>x.type===t)?.value||'';
  return {y:+get('year'),m:+get('month'),d:+get('day'),hh:+get('hour')%24,mm:+get('minute'),ss:+get('second'),wd:get('weekday')};
}
function midnight(y:number,m:number,d:number):number {
  let guess=Date.UTC(y,m-1,d);
  for (let i=0;i<3;i++) {
    const p=parts(guess);
    const offset=Date.UTC(p.y,p.m-1,p.d,p.hh,p.mm,p.ss)-Math.floor(guess/1000)*1000;
    const next=Date.UTC(y,m-1,d)-offset;
    if (next===guess) break;
    guess=next;
  }
  return guess;
}
export type TimeFilter='all'|'today'|'week'|'month';
export function searchSince(filter:TimeFilter,now=Date.now()):number|undefined {
  if (filter==='all') return undefined;
  const p=parts(now);
  if (filter==='today') return midnight(p.y,p.m,p.d);
  if (filter==='month') return midnight(p.y,p.m,1);
  const back=['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].indexOf(p.wd);
  const monday=new Date(Date.UTC(p.y,p.m-1,p.d-Math.max(back,0)));
  return midnight(monday.getUTCFullYear(),monday.getUTCMonth()+1,monday.getUTCDate());
}
export function friendlyTime(ts:number|undefined|null,now=Date.now()):string {
  if (!ts || !Number.isFinite(ts)) return '时间未知';
  const diff=now-ts, abs=Math.abs(diff);
  const rel = abs<60_000 ? '刚刚' : abs<3600_000 ? `${Math.floor(abs/60_000)} 分钟${diff>=0?'前':'后'}`
    : abs<86400_000 ? `${Math.floor(abs/3600_000)} 小时${diff>=0?'前':'后'}`
    : abs<30*86400_000 ? `${Math.floor(abs/86400_000)} 天${diff>=0?'前':'后'}` : '';
  const p=parts(ts), cur=parts(now);
  const date=`${p.y===cur.y?'':p.y+'年'}${p.m}月${p.d}日 ${String(p.hh).padStart(2,'0')}:${String(p.mm).padStart(2,'0')}`;
  return rel ? `${rel} · ${date}` : date;
}
