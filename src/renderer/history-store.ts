import { invoke } from './bridge';
import type { Entry } from '../shared/history';

// Runs in the manager, never on the remote Muse origin. A single transaction
// replaces one profile's index after merging a loaded snapshot.
export async function indexStore(key:string, entries?:Entry[]):Promise<Entry[]|undefined> {
  return profileStore<Entry[]>('muse-history',key,entries);
}

export async function profileStore<T>(name:string,key:string, entries?:T):Promise<T|undefined> {
  return new Promise((resolve,reject) => {
    const open = indexedDB.open(name, 1);
    open.onupgradeneeded = () => open.result.createObjectStore('profiles');
    open.onerror = () => reject(open.error);
    open.onblocked = () => reject(new Error("storage blocked"));
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('profiles', entries !== undefined ? 'readwrite' : 'readonly');
      const store = tx.objectStore('profiles');
      const request = entries !== undefined ? store.put(entries,key) : store.get(key);
      tx.oncomplete = () => resolve(entries ?? request.result);
      tx.onabort = () => reject(tx.error);
      db.close();
    };
  });
}

type Reply = {warning?:string;error?:string; waiting?:boolean; data?:any; ok?:boolean};
export async function historyRequest(id:string, path:string, jump=false, probe?:'unread'|'spaces'|'tasks'|'mail', warn?:(message:string)=>void, priority?:{covered:string[];attempt:number}) {
  const action = jump ? 'jump' : probe ?? 'history';
  const scanning = ['history','spaces','tasks'].includes(action);
  const deadline = Date.now() + (action === "history" ? 365000 : scanning ? 35000 : 20000);
  let stage = '打开账号';

  while (Date.now() < deadline) {
    // The native bridge may never settle. Bound the call itself, not just retries.
    let timer: ReturnType<typeof setTimeout> | undefined;
    let reply: Reply;
    try {
      reply = await Promise.race([
        invoke<Reply>('museHistory', {id,action,path,...priority}),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`${action} · ${stage} · 超时`)), deadline - Date.now());
        })
      ]);
    } finally { clearTimeout(timer); }
    if (!reply) throw new Error('WebView 脚本无返回');
    if (reply.warning) warn?.(reply.warning);
    if (reply.ok || reply.data != null) return reply.data;
    stage = reply.error || '页面无数据';
    if (!reply.waiting) throw new Error(stage);
    await new Promise(resolve => setTimeout(resolve, Math.min(750, deadline - Date.now())));
  }
  throw new Error(stage + ' · 超时');
}

export function backgroundFirst<T extends {id:string}>(accounts:T[], active?:string|null) {
  return [...accounts].sort((a,b)=>Number(a.id===active)-Number(b.id===active));
}

// Keep retries independent and back off to avoid spinning on empty profiles.
export const retryDelay = (attempt:number) => Math.min(300000, 3000 * 2 ** Math.min(attempt, 7));
