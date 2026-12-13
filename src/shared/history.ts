// Read-only REST adapters. Never commit a partial refresh (including an
// unfamiliar pagination envelope) over the previous complete snapshot.
type Json = Record<string, any>;
export type Entry = {id:string; revision:string; text:string; path:string};
type Get = (path:string) => Promise<Json>;
const roots = ['conversations', 'chats', 'threads'];
const malformed = () => new Error('无法识别历史响应');

async function pages(get:Get, path:string, fields:string[]) {
  const rows: Json[] = [];
  let query = '';
  const seen = new Set<string>();
  for (;;) {
    if (seen.has(query)) throw malformed();
    seen.add(query);
    const raw = await get(path + query);
    const body = raw.data ?? raw;
    const list = Array.isArray(body) ? body : [...fields, 'items', 'results'].map(k => body[k]).find(Array.isArray);
    if (!list) throw malformed();
    rows.push(...list);
    const meta = body.pagination ?? raw.pagination ?? body.pageInfo ?? raw.meta ?? body;
    const more = meta.has_more ?? meta.hasMore ?? meta.hasNextPage ?? raw.has_more;
    const cursor = meta.next_cursor ?? meta.nextCursor ?? raw.next_cursor ?? (more && meta.endCursor);
    if (cursor && more !== false) query = '?cursor=' + encodeURIComponent(cursor);
    else if (meta.next_page != null) query = '?page=' + encodeURIComponent(meta.next_page);
    else if (meta.next_offset != null) query = '?offset=' + encodeURIComponent(meta.next_offset);
    else if (more || meta.next || Number(meta.total) > rows.length) throw malformed();
    else return rows;
    if (!list.length) throw malformed();
  }
}

function textOf(item:any):string {
  if (typeof item === 'string') return item;
  if (Array.isArray(item)) return item.map(textOf).filter(Boolean).join('\n');
  return item && typeof item === 'object' ? textOf(item.text ?? item.content ?? item.parts ?? item.message ?? item.value) : '';
}

async function read(get:Get, paths:string[], fields:string[]) {
  for (const path of paths) {
    try { return {path, rows:await pages(get, path, fields)}; }
    catch (error) {
      if (![404,405].includes((error as {status?:number}).status ?? 0)) throw error;
    }
  }
  throw malformed();
}

export async function syncHistory(get:Get, prior:Entry[], progress:(n:number,total:number)=>void) {
  const {path, rows} = await read(get, roots.map(r => '/api/' + r), roots);
  const old = new Map(prior.map(entry => [entry.id, entry]));
  const next = new Map<string,Entry>();
  for (const row of rows) {
    const id = String(row.id ?? row.conversation_id ?? row.thread_id ?? '');
    if (!/^[\w-]+$/.test(id) || next.has(id)) throw malformed();
    const revision = String(row.updated_at ?? row.updatedAt ?? row.last_message_id ?? '');
    const cached = old.get(id);
    if (revision && cached?.revision === revision) next.set(id, cached);
    else {
      const base = `${path}/${id}`;
      const messages = (await read(get, [base+'/messages',base], ['messages','turns'])).rows;
      const content = textOf(messages);
      if (messages.length && !content) throw malformed();
      const link = new URL(row.path ?? row.url ?? row.permalink ?? `${path.slice(4)}/${id}`, 'https://muse.ai');
      if (link.origin !== 'https://muse.ai' || !/^\/(?:c|chats?|threads?|conversations?|session|tasks?)\/[\w-]+\/?$/.test(link.pathname)) throw malformed();
      next.set(id, {id,revision,text:[row.title,content].filter(Boolean).join('\n'),path:link.pathname});
    }
    progress(next.size, rows.length);
  }
  return [...next.values()];
}
