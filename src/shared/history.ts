// Read-only REST adapters. Never commit a partial refresh (including an
// unfamiliar pagination envelope) over the previous complete snapshot.
type Json = Record<string, any>;
export type Entry = {id:string; revision:string; text:string; path:string};
type Get = (path:string) => Promise<Json>;
const roots = ['conversations', 'chats', 'threads'];
const malformed = () => new Error('无法识别历史响应');

export async function pages(get:Get, path:string, fields:string[]) {
  const rows: Json[] = [];
  let query = '';
  const seen = new Set<string>();
  for (;;) {
    if (seen.has(query)) throw malformed();
    seen.add(query);
    const raw = await get(path + (path.includes('?') ? query.replace('?', '&') : query));
    const body = raw.data ?? raw;
    const list = Array.isArray(body) ? body : [...fields, 'items', 'results'].map(k => body[k]).find(Array.isArray);
    if (!list) throw new Error('响应缺少列表，字段：' + Object.keys(body).slice(0,8).join(','));
    if (raw.error || body.error) throw new Error("接口返回错误");
    rows.push(...list);
    const meta = body.pagination ?? raw.pagination ?? body.pageInfo ?? raw.meta ?? body;
    const more = meta.has_more ?? meta.hasMore ?? meta.hasNextPage ?? raw.has_more ?? raw.hasMore;
    const cursor = meta.next_cursor ?? meta.nextCursor ?? raw.next_cursor ?? raw.nextCursor ?? (more && (meta.endCursor ?? meta.cursor));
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
  return item && typeof item === 'object' ? textOf(item.text ?? item.body ?? item.content ?? item.parts ?? item.message ?? item.value) : '';
}

async function read(get:Get, paths:string[], fields:string[]) {
  const errors:string[] = [];
  for (const path of paths) {
    try { return {path, rows:await pages(get, path, fields)}; }
    catch (error) {
      errors.push(`${path}: ${String(error)}`);
      const code = (error as {status?:number}).status;
      if (![200,400,404,405,422].includes(code ?? 0)) throw new Error(errors.join('; '));
    }
  }
  throw Object.assign(new Error(errors.join('; ')), {unsupported:true});
}

export async function syncHistory(get:Get, prior:Entry[], progress:(n:number,total:number)=>void) {
  // Some Muse profiles expose a single timeline, not a conversation directory.
  let directory: {path:string;rows:Json[]};
  try { directory = await read(get, roots.map(r => '/api/' + r), roots); }
  catch (error) {
    if (!(error as {unsupported?:boolean}).unsupported) throw error;
    try {
      const messages = await pages(get, '/api/messages', ['messages','turns']);
      const content = textOf(messages);
      if (!content || prior.some(e=>e.id!=='main' || e.path!=='/')) throw new Error('无法用主聊天覆盖已有目录或内容为空');
      progress(1,1);
      return [{id:'main',revision:'',text:content,path:'/'}];
    } catch (e) { throw new Error(`${error}; /api/messages: ${e}`); }
  }
  const {path, rows} = directory;
  const old = new Map(prior.map(entry => [entry.id, entry]));
  const next = new Map<string,Entry>();
  for (const row of rows) {
    const id = String(row.id ?? row.conversation_id ?? row.conversationId ?? row.chatId ?? row.chat_id ?? row.threadId ?? row.thread_id ?? '');
    if (!/^[\w-]+$/.test(id) || next.has(id)) throw new Error(`对话 ${next.size+1} 缺少有效 ID 或重复`);
    const revision = String(row.updated_at ?? row.updatedAt ?? row.last_message_id ?? '');
    const cached = old.get(id);
    if (revision && cached?.revision === revision) next.set(id, cached);
    else {
      const base = `${path}/${id}`;
      const messages = (await read(get, [base+'/messages',base,`/api/messages?${path.slice(5,-1)}Id=${id}`], ['messages','turns'])).rows;
      const content = textOf(messages);
      if (messages.length && !content) throw new Error(`对话 ${id} 消息正文无法解析`);
      const link = new URL(row.path ?? row.url ?? row.permalink ?? `${path.slice(4)}/${id}`, 'https://muse.ai');
      if (link.origin !== 'https://muse.ai' || !/^\/(?:c|chats?|side-chat|threads?|conversations?|session|tasks?)\/[\w-]+\/?$/.test(link.pathname)) throw new Error(`对话 ${id} 链接不支持`);
      next.set(id, {id,revision,text:[row.title,content].filter(Boolean).join('\n'),path:link.pathname});
    }
    progress(next.size, rows.length);
  }
  return [...next.values()];
}
