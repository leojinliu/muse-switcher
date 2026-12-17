import { invoke } from './bridge';
import { friendlyTime, searchSince, type TimeFilter } from '../shared/search-time';

const defaultRoot = 'http://192.168.0.2:18081';
const storageKey = 'muse.nas.httpRoot';
const sources = [
  {id:'xiaomitou',name:'小咪头'},{id:'xiaoxiaomitou',name:'小小咪头'},{id:'mitouzi',name:'咪头子'},
  {id:'adada',name:'阿哒哒'},{id:'ada',name:'阿哒'}];
type Hit = {chat:string;speaker:string;ts:number|null;text:string};
type Page = {hits:Hit[]; partial?:boolean; total:number; skipped:number};
type Group = {source:string; offset:number; page?:Page; unavailable?:boolean};

/** Strip `【...†L...】` citation markers (and snippet-truncated partials) while keeping ordinary `【...】` text intact. */
export function cleanCitations(text:string):string {
  const stripped = text
    .replace(/【[^】]*†[ \t]*L\d+(?:[ \t]*-[ \t]*L?\d+)?[ \t]*】/g, '')
    .replace(/[… \t]*\d*[ \t]*†[ \t]*L\d+(?:[ \t]*-[ \t]*L?\d+)?[ \t]*】/g, '')
    .replace(/【[^】\n]*†[ \t]*L[ \t]*(?:\d[\d \t\-L….]*|[….]*)$/, '');
  if (stripped === text) return text;
  return stripped
    .replace(/ {2,}/g, ' ')
    .replace(/ +([,.;:!?，。！？；：、])/g, '$1')
    .replace(/ +\n/g, '\n')
    .trim();
}

export function createSearch(esc:(s:string)=>string, render:()=>void) {
  let draft = '', query = '';
  let groups:Group[] = [];
  const previous:Group[][] = [];
  let since:number|undefined;
  let museFilter = 'all';
  let timeFilter:TimeFilter = 'all';
  const root = () => localStorage.getItem(storageKey) || defaultRoot;
  const nameOf = (id:string) => sources.find(s=>s.id===id)?.name || id;

  function settings() {
    return `<div class="panel-card"><label for="nas-root">NAS 聊天备份 HTTP(S) 地址</label>
      <input class="input" id="nas-root" value="${esc(root())}" placeholder="${esc(defaultRoot)}" />
      <small>回车或离开输入框自动保存，留空恢复默认。填写目录地址，不含文件名。下载五份 JSONL 在本机搜索。</small></div>`;
  }

  function filterBar() {
    const opt=(v:string,label:string,cur:string)=>`<option value="${v}"${v===cur?' selected':''}>${label}</option>`;
    return `<div class="search-filters">
      <select class="input" data-search-filter="muse" aria-label="按 Muse 筛选">
        ${opt('all','全部 Muse',museFilter)}${sources.map(s=>opt(s.id,s.name,museFilter)).join('')}
      </select>
      <select class="input" data-search-filter="time" aria-label="按时间筛选">
        ${opt('all','全部时间',timeFilter)}${opt('today','今天',timeFilter)}${opt('week','本周',timeFilter)}${opt('month','本月',timeFilter)}
      </select></div>`;
  }

  // Each source supplies its next 50 candidates. Only advance by the number
  // actually consumed from that source, including across timestamp ties.
  function merged() {
    return groups.flatMap(group=>(group.page?.hits || []).map(hit=>({group,hit})))
      .sort((a,b)=>(b.hit.ts ?? -Infinity)-(a.hit.ts ?? -Infinity)).slice(0,50);
  }

  function results() {
    if (!query) return '';
    const pending = groups.some(g=>!g.page && !g.unavailable);
    const rows = merged();
    const remaining = groups.reduce((n,g)=>n+(g.page ? g.page.total-g.offset : 0),0);
    return `<div class="universal-results">${filterBar()}
      <section>${rows.map(({group,hit})=>{
        const account = nameOf(group.source);
        const speaker = hit.speaker.trim();
        const meta = [account, speaker && speaker.toLowerCase()!==account.toLowerCase() ? speaker : '', friendlyTime(hit.ts)].filter(Boolean).join(' · ');
        return `<div class="nas-hit"><p>${esc(meta)}</p>${esc(cleanCitations(hit.text))}</div>`;
      }).join('')}
      ${previous.length ? '<button class="btn xs" data-step="-50">上一页</button>' : ''}
      ${!pending && rows.length && remaining>rows.length ? '<button class="btn xs" data-step="50">下一页</button>' : ''}</section></div>`;
  }

  async function load(g:Group) {
    try {
      // Backend caches each JSONL briefly, so filter re-queries with the
      // since bound keep totals/paging consistent without re-downloading.
      g.page = await invoke<Page>('nasSearch',{root:root(),query,source:g.source,offset:g.offset,since});
    } catch { g.unavailable = true; }
    if (!groups.includes(g)) return;
    const target = document.getElementById('search-results');
    if (target) target.innerHTML = results();
  }

  function run() {
    previous.length = 0;
    since = searchSince(timeFilter);
    const picked = museFilter==='all' ? sources : sources.filter(s=>s.id===museFilter);
    groups = query ? picked.map(s=>({source:s.id,offset:0})) : [];
    render();
    groups.forEach(g=>void load(g));
  }

  function bind() {
    const path = document.querySelector<HTMLInputElement>('#nas-root');
    if (path) {
      path.onkeydown = e=>{ if (e.key==='Enter' && !e.isComposing) path.blur(); };
      path.onchange = ()=>{
        path.value = path.value.trim() || defaultRoot;
        localStorage.setItem(storageKey,path.value);
        groups = []; query = '';
      };
    }
    const input = document.querySelector<HTMLInputElement>('#account-search-input');
    if (!input) return;
    input.value = draft;
    const search = ()=>{
      query = draft.trim();
      run();
      document.getElementById(input.id)?.focus();
      document.getElementById('search-results')?.scrollTo(0,0);
    };
    input.oninput = ()=>{ draft=input.value; if (query && !draft.trim()) search(); };
    input.onkeydown = e=>{
      if (e.isComposing) return;
      if (e.key==='Escape') { draft=''; search(); }
      else if (e.key==='Enter') search();
    };
    const box = document.getElementById('search-results');
    box?.addEventListener('click',e=>{
      const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-step]');
      if (!btn) return;
      if (Number(btn.dataset.step)<0) {
        groups = previous.pop() || groups;
      } else {
        const rows = merged();
        previous.push(groups);
        groups = groups.map(g=>{
          const used = rows.filter(r=>r.group===g).length;
          if (!used) return g;
          const offset = g.offset+used;
          return {source:g.source,offset,page:offset===g.page?.total ? {...g.page,hits:[]} : undefined};
        });
        groups.filter(g=>!g.page && !g.unavailable).forEach(g=>void load(g));
      }
      box.innerHTML = results();
      box.parentElement?.scrollTo(0,0);
    });
    box?.addEventListener('change',e=>{
      const sel = (e.target as HTMLElement).closest<HTMLSelectElement>('[data-search-filter]');
      if (!sel || !query) return;
      if (sel.dataset.searchFilter==='muse') museFilter = sel.value;
      else timeFilter = sel.value as TimeFilter;
      run();
      document.getElementById('search-results')?.scrollTo(0,0);
    });
  }
  return {bind,results,settings};
}
