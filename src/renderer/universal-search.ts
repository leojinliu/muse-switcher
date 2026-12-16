import { invoke, type MuseDesktopApi } from './bridge';
import { mergeHistory } from '../shared/history';
import { backgroundFirst, historyRequest, indexStore, retryDelay } from './history-store';
import type { ManagerSnapshot, MuseAccountRecord } from '../shared/types';

type Row = { text: string; path: string };
type Group = { id: string; key: string; indexed?: boolean; name: string; status: string; hits: Row[] };
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export function createSearch(api: MuseDesktopApi, esc: (s: string) => string, render: () => void) {
  let groups: Group[] = [];
  let term = '';
  let draft = '';
  const current = (g: Group) => groups.includes(g);
  const request = <T>(g: Group, action: string, extra = {}) =>
    invoke<T>('pageSearch', {id: g.id, action, ...extra});

  let building = false;
  let summary = '';
  let latest: ManagerSnapshot;
  const diagnostics:string[] = [];
  let stopRetries = false;
  const profile = (a:MuseAccountRecord) => JSON.stringify([a.id, a.email?.toLowerCase()]);
  const valid = (key:string) => latest.accounts.some(a => profile(a) === key && a.authState !== 'logged_out');

  function controls() {
    return `<div class="index-controls"><button class="btn xs" id="build-history"
      title="并行读取历史，明文保存在本机，不发送聊天指令">${building ? (stopRetries ? '正在停止' : '停止重试') : '建立索引'}</button><button class="btn xs" id="clear-history" title="清除本机所有历史索引" ${building ? 'disabled' : ''}>清除</button><span id="index-progress">${esc(summary)}</span></div><div id="index-errors">${diagnostics.map(d=>`<div>${esc(d)}</div>`).join('')}</div>`;
  }
  function progress(message:string) {
    summary = message;
    const el = document.getElementById('index-progress');
    if (el) el.textContent = message;
  }
  async function build(accounts:MuseAccountRecord[]) {
    if (building) { stopRetries=true; render(); return; }
    building = true;
    stopRetries = false;
    diagnostics.length = 0;
    const issues=new Map<string,string>();
    let completed = 0;
    progress(`正在并行读取 ${accounts.length} 个账号`);
    render();
    await Promise.all(backgroundFirst(accounts,latest.activeAccountId).map(async a => {
      const key = profile(a);
      for (let attempt=0; valid(key) && !stopRetries; attempt++) {
        let stage = '读取本地索引';
        let success=false;
        try {
          const prior = await indexStore(key) ?? [];
          stage = '读取 Muse 历史';
          let warning = '';
          const rows=await historyRequest(a.id,'',false,undefined, message=>{warning=message;}, {
            covered: prior.filter(e=>e.text.includes('\n')).map(e=>e.id), attempt
          });
          const {entries} = mergeHistory(rows,prior);
          if (!valid(key)) return;
          stage = '保存索引';
          await indexStore(key, entries);
          // Different passes may retrieve different bodies. Check the merged snapshot.
          stage = '读取正文';
          const covered=new Set(entries.filter(e=>e.text.includes('\n')).map(e=>e.id));
          if (warning && rows.some((r:{body:string;path:string;title:string})=>
            !r.body && !covered.has(r.path || 'button:'+r.title))) throw new Error(warning);
          issues.delete(key);
          success=true;
          completed++;
        } catch (e) {
          issues.set(key,`${a.alias} · ${stage}: ${e} · 等待重试`);
        }
        diagnostics.splice(0,diagnostics.length,...accounts.flatMap(account=>issues.get(profile(account)) ?? []));
        progress(`已完成 ${completed}/${accounts.length}`);
        const errors = document.getElementById('index-errors');
        if (errors) errors.replaceChildren(...diagnostics.map(d=>{ const el=document.createElement('div'); el.textContent=d; return el; }));
        if (success) return;
        const until=Date.now()+retryDelay(attempt);
        while (!stopRetries && valid(key) && Date.now()<until) await delay(500);
      }
    }));
    building = false;
    if (stopRetries) diagnostics.length=0;
    progress(stopRetries ? '已停止重试' : '');
    if (term) search(latest);
    else render();
  }

  function results() {
    if (!term) return '';
    return `<div class="universal-results"><p>历史按对话匹配 · 页面降级最多 25 条。站内搜会将关键词交给 Muse。</p>${groups.map((g, i) => `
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

  async function scan(g: Group, pageOnly = false) {
    try {
      let reason = '未建立索引';
      if (pageOnly) reason = '站内搜索';
      else if (!valid(g.key)) reason = '页面、登录或索引异常';
      else {
        const entries = await indexStore(g.key).catch(() => undefined);
        if (!current(g)) return;
        if (entries) {
          const q = term.toLowerCase();
          g.hits = entries.filter(r => r.text.toLowerCase().includes(q));
          g.indexed = true;
          g.status = `本地历史 · ${g.hits.length}/${entries.length} 个对话`;
          update();
          return;
        }
      }
      g.indexed = false;
      g.status = pageOnly ? '站内搜索 · ' : `${reason} · 降级为页面搜索 · `;
      const rows = await request<Row[] | null>(g, 'scan');
      if (!current(g)) return;
      const q = term.toLowerCase();
      g.hits = rows?.filter(r => r.text.toLowerCase().includes(q)).slice(0, 25) ?? [];
      g.status += !rows ? '未打开或已跳转 · 打开后回车重搜' : !rows.length ? '暂无可读内容' :
        g.hits.length ? `页面匹配 ${g.hits.length} 条` : '已加载内容中无匹配';
    } catch { g.status += '读取失败 · 请重试'; }
    if (current(g)) update();
  }

  async function activate(g: Group, action: string) {
    try {
      await api.selectAccount(g.id);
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
          await scan(g, true);
          g.status += ' · 已填词，必要时请在站内确认';
        }
      } else {
        const target = g.hits[Number(action)];
        if (target && g.indexed && valid(g.key)) {
          if (target.path) await historyRequest(g.id, target.path, true);
          else g.status = '仅获取到标题，请在账号侧栏中打开';
        }
        else if (!target || !await request<boolean>(g, 'jump', {target})) g.status = '页面已变化 · 请回车重搜';
      }
    } catch { g.status = '打开或定位失败'; }
    if (current(g)) update();
  }

  function search(snapshot:ManagerSnapshot) {
    groups = snapshot.accounts.map(a => ({id:a.id,key:profile(a),name:`Muse · ${a.alias}`,status:'正在读取…',hits:[]}));
    render();
    document.getElementById('account-search-input')?.focus();
    document.querySelector('.sidebar-body')?.scrollTo(0,0);
    for (const group of groups) void scan(group);
  }

  function bind(snapshot: ManagerSnapshot) {
    latest = snapshot;
    if (groups.some(g => !snapshot.accounts.some(a => profile(a) === g.key) || (g.indexed && !valid(g.key)))) {
      groups = [];
      term = '';
      update();
    }
    document.getElementById('clear-history')?.addEventListener('click', () => {
      if (building || !window.confirm('清除本机所有账号的历史索引？不影响 Muse 中的对话。')) return;
      const req = indexedDB.deleteDatabase('muse-history');
      req.onerror = () => progress('清除失败');
      req.onsuccess = () => {
        groups = [];
        term = '';
        diagnostics.length=0;
        progress('已清除本机索引');
        render();
      };
    });
    document.getElementById('build-history')?.addEventListener('click', () => void build(snapshot.accounts));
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
      search(latest);
    };
    document.getElementById('search-results')?.addEventListener('click', e => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-search-action]');
      if (!btn) return;
      const g = groups[Number(btn.closest<HTMLElement>('[data-source]')?.dataset.source)];
      if (g) void activate(g, btn.dataset.searchAction!);
    });
  }
  return {bind, results, controls};
}
