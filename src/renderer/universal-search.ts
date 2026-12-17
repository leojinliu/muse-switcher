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

export function createSearch(esc:(s:string)=>string, render:()=>void) {
  let draft = '', query = '';
  let groups:Group[] = [];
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

  function results() {
    if (!query) return '';
    return `<div class="universal-results">${filterBar()}${groups.map(({source,offset,page,unavailable},i)=>unavailable ? `<section>${esc(nameOf(source))} · 备份读取失败</section>` : `
      <section data-source="${i}"><strong>${esc(nameOf(source))}</strong>
      ${!page ? '<p>正在读取…</p>' : `
        <p>${page.total} 条${page.partial ? '部分匹配（仅命中一个词）' : '匹配'}${page.skipped ? ` · 跳过 ${page.skipped} 行异常数据` : ''}</p>
        ${page.hits.map(hit=>`<div class="nas-hit"><b>${esc(hit.chat || '未知 chat')}</b><p>${esc([hit.speaker,friendlyTime(hit.ts)].filter(Boolean).join(' · '))}</p>${esc(hit.text)}</div>`).join('')}
        ${offset ? '<button class="btn xs" data-step="-50">上一页</button>' : ''}
        ${offset+page.hits.length<page.total ? '<button class="btn xs" data-step="50">下一页</button>' : ''}`}
      </section>`).join('')}</div>`;
  }

  async function load(g:Group) {
    try {
      // Backend caches each JSONL briefly, so filter re-queries with the
      // since bound keep totals/paging consistent without re-downloading.
      g.page = await invoke<Page>('nasSearch',{root:root(),query,source:g.source,offset:g.offset,since:searchSince(timeFilter)});
    } catch { g.unavailable = true; }
    if (!groups.includes(g)) return;
    const target = document.getElementById('search-results');
    if (target) target.innerHTML = results();
  }

  function run() {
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
      const i = Number(btn.closest<HTMLElement>('[data-source]')?.dataset.source);
      const g = groups[i];
      if (!g?.page) return;
      groups[i] = {source:g.source,offset:g.offset+Number(btn.dataset.step)};
      render();
      document.querySelector(`[data-source="${i}"]`)?.scrollIntoView({block:'start'});
      void load(groups[i]);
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
