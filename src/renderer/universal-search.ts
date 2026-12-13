import { invoke, type MuseDesktopApi } from './bridge';
import type { ManagerSnapshot } from '../shared/types';

type Row = { text: string; path: string };
type Group = { id: string; web: boolean; name: string; status: string; hits: Row[] };
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export function createSearch(api: MuseDesktopApi, esc: (s: string) => string, render: () => void) {
  let groups: Group[] = [];
  let term = '';
  let draft = '';
  const current = (g: Group) => groups.includes(g);
  const request = <T>(g: Group, action: string, extra = {}) =>
    invoke<T>('pageSearch', {id: g.id, web: g.web, action, ...extra});

  function results() {
    if (!term) return '';
    return `<div class="universal-results"><p>已加载页面 · 每组最多 25 条。站内搜会将关键词交给所选网站。</p>${groups.map((g, i) => `
      <section data-source="${i}"><strong>${esc(g.name)}</strong>
        <div><button class="btn xs" data-search-action="open">打开</button>
        <button class="btn xs" data-search-action="site">站内搜</button></div>
        <p>${esc(g.status)}</p>
        ${g.hits.map((r, j) => {
          const start = Math.max(0, r.text.toLowerCase().indexOf(term.toLowerCase()) - 32);
          return `<button class="page-hit" data-search-action="${j}">${r.path ? '↗ ' : ''}${start ? '…' : ''}${esc(r.text.slice(start, start + 112))}</button>`;
        }).join('')}
      </section>`).join('')}</div>`;
  }

  function update() {
    const container = document.getElementById('search-results');
    if (container) container.innerHTML = results();
  }

  async function scan(g: Group) {
    try {
      const rows = await request<Row[] | null>(g, 'scan');
      if (!current(g)) return;
      const q = term.toLowerCase();
      g.hits = rows?.filter(r => r.text.toLowerCase().includes(q)).slice(0, 25) ?? [];
      g.status = !rows ? '未打开或已跳转 · 打开后回车重搜' : !rows.length ? '暂无可读内容' :
        g.hits.length ? `页面匹配 ${g.hits.length} 条` : '已加载内容中无匹配';
    } catch { g.status = '读取失败 · 请重试'; }
    if (current(g)) update();
  }

  async function activate(g: Group, action: string) {
    try {
      if (g.web) await api.openExternalWeb({id:g.id});
      else await api.selectAccount(g.id);
      if (!current(g) || action === 'open') return;
      if (action === 'site') {
        g.status = '正在查找站内搜索框…';
        update();
        let result = await request<string>(g, 'site', {query: term});
        if (result === 'opened') {
          await delay(650);
          if (!current(g)) return;
          result = await request<string>(g, 'site', {query: term, retry:true});
        }
        if (result !== 'filled') g.status = '未识别站内搜索框 · 请手动搜索后回车重搜';
        else {
          await delay(1500);
          if (!current(g)) return;
          await scan(g);
          g.status += ' · 已填词，必要时请在站内确认';
        }
      } else {
        const target = g.hits[Number(action)];
        if (!target || !await request<boolean>(g, 'jump', {target})) g.status = '页面已变化 · 请回车重搜';
      }
    } catch { g.status = '打开或定位失败'; }
    if (current(g)) update();
  }

  function bind(snapshot: ManagerSnapshot) {
    const input = document.querySelector<HTMLInputElement>('#account-search-input');
    if (!input) return;
    input.value = draft;
    const clear = () => { groups = []; term = ''; render(); document.getElementById(input.id)?.focus(); };
    input.oninput = () => {
      draft = input.value;
      if (term && !draft.trim()) clear();
    };
    input.onkeydown = e => {
      if (e.isComposing) return;
      if (e.key === 'Escape') { draft = ''; clear(); return; }
      if (e.key !== 'Enter' || !draft.trim()) return;
      term = draft.trim();
      groups = [
        ...snapshot.accounts.map(a => ({id:a.id, web:false, name:`Muse · ${a.alias}`})),
        ...snapshot.externalAgents.filter(a => a.kind === 'web').map(a => ({id:a.id, web:true, name:a.name}))
      ].map(source => ({...source, status:'正在读取…', hits:[]}));
      render();
      document.getElementById(input.id)?.focus();
      document.querySelector('.sidebar-body')?.scrollTo(0,0);
      for (const group of groups) void scan(group);
    };
    document.getElementById('search-results')?.addEventListener('click', e => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-search-action]');
      if (!btn) return;
      const g = groups[Number(btn.closest<HTMLElement>('[data-source]')?.dataset.source)];
      if (g) void activate(g, btn.dataset.searchAction!);
    });
  }
  return {bind, results};
}
