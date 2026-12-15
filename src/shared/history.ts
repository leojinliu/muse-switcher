export type Entry = {id:string; revision:string; text:string; path:string};
type Loaded = {path:string; title:string; body:string; titleOnly?:boolean};

// A page snapshot is never proof of deletion. Keep previously indexed conversations
// and message lines, including when a virtualised list currently shows titles only.
export function mergeHistory(rows:Loaded[], prior:Entry[]) {
  const entries = new Map(prior.map(e => [e.id,e]));
  let accepted = 0, bodies = 0;
  for (const row of rows) {
    if (row.titleOnly && !row.path && row.title) {
      const id = 'button:'+row.title;
      const lines = new Set([entries.get(id)?.text,row.title,row.body].filter(Boolean).join('\n').split('\n'));
      entries.set(id,{id,revision:'',path:'',text:[...lines].join('\n')});
      if (row.body) bodies++;
      accepted++;
      continue;
    }
    if (!/^\/(?:c|chats?|side-chat|threads?|conversations?|session|tasks?)\/[\w-]+\/?$|^\/$/.test(row.path)) continue;
    if (!row.title && !row.body) continue;
    const lines = new Set([entries.get(row.path)?.text,entries.get('button:'+row.title)?.text,row.title,row.body].filter(Boolean).join('\n').split('\n'));
    entries.delete('button:'+row.title);
    entries.set(row.path,{id:row.path,revision:'',path:row.path,text:[...lines].join('\n')});
    accepted++;
    if (row.body) bodies++;
  }
  if (!accepted) throw new Error('没有可索引的对话或有效链接');
  return {entries:[...entries.values()],accepted,bodies};
}
