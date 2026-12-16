import { invoke } from './bridge';

const defaultRoot = 'http://192.168.0.2:18081';
const storageKey = 'muse.nas.httpRoot';
const sources = ['xiaomitou','xiaoxiaomitou','mitouzi','adada','ada'];
type Page = {hits:{chat:string;meta:string;text:string}[]; total:number; skipped:number};
type Group = {source:string; offset:number; page?:Page; unavailable?:boolean};

export function createSearch(esc:(s:string)=>string, render:()=>void) {
  let draft = '', query = '';
  let groups:Group[] = [];
  const root = () => localStorage.getItem(storageKey) || defaultRoot;

  function settings() {
    return `<div class="panel-card"><label for="nas-root">NAS 聊天备份 HTTP(S) 地址</label>
      <input class="input" id="nas-root" value="${esc(root())}" placeholder="${esc(defaultRoot)}" />
      <small>回车或离开输入框自动保存，留空恢复默认。填写目录地址，不含文件名。下载五份 JSONL 在本机搜索。</small></div>`;
  }

  function results() {
    if (!query) return '';
    return `<div class="universal-results">${groups.map(({source,offset,page,unavailable},i)=>unavailable ? '' : `
      <section data-source="${i}"><strong>${source}</strong>
      ${!page ? '<p>正在读取…</p>' : `
        <p>${page.total} 条匹配${page.skipped ? ` · 跳过 ${page.skipped} 行异常数据` : ''}</p>
        ${page.hits.map(hit=>`<div class="nas-hit"><b>${esc(hit.chat || '未知 chat')}</b><p>${esc(hit.meta)}</p>${esc(hit.text)}</div>`).join('')}
        ${offset ? '<button class="btn xs" data-step="-50">上一页</button>' : ''}
        ${offset+page.hits.length<page.total ? '<button class="btn xs" data-step="50">下一页</button>' : ''}`}
      </section>`).join('')}</div>`;
  }

  async function load(g:Group) {
    try {
      g.page = await invoke<Page>('nasSearch',{root:root(),query,source:g.source,offset:g.offset});
    } catch { g.unavailable = true; }
    if (!groups.includes(g)) return;
    const target = document.getElementById('search-results');
    if (target) target.innerHTML = results();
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
      groups = query ? sources.map(source=>({source,offset:0})) : [];
      render();
      document.getElementById(input.id)?.focus();
      document.querySelector('.sidebar-body')?.scrollTo(0,0);
      groups.forEach(g=>void load(g));
    };
    input.oninput = ()=>{ draft=input.value; if (query && !draft.trim()) search(); };
    input.onkeydown = e=>{
      if (e.isComposing) return;
      if (e.key==='Escape') { draft=''; search(); }
      else if (e.key==='Enter') search();
    };
    document.getElementById('search-results')?.addEventListener('click',e=>{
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
  }
  return {bind,results,settings};
}
