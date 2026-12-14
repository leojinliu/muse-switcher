import { invoke } from './bridge';
import type { Entry } from '../shared/history';

// Runs in the manager, never on the remote Muse origin. A single transaction
// replaces one profile's index only after every page has been collected.
export async function indexStore(key:string, entries?:Entry[]):Promise<Entry[]|undefined> {
  return new Promise((resolve,reject) => {
    const open = indexedDB.open('muse-history', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('profiles');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('profiles', entries ? 'readwrite' : 'readonly');
      const store = tx.objectStore('profiles');
      const request = entries ? store.put(entries,key) : store.get(key);
      tx.oncomplete = () => resolve(entries ?? request.result);
      tx.onabort = () => reject(tx.error);
      db.close();
    };
  });
}

type Reply = {error?:string; waiting?:boolean; pending?:boolean; data?:any; ok?:boolean; status?:number};
export async function historyRequest(id:string, path:string, jump=false, probe?:'unread'|'spacesDom') {
  let action = jump ? 'jump' : probe ?? 'get';
  const key = crypto.randomUUID();
  const deadline = Date.now() + 30000;
  let stage = '打开账号';
  while (Date.now() < deadline) {
    const reply = await invoke<Reply>('museHistory', {id,action,key,path});
    if (!reply) throw new Error('WebView 脚本无返回');
    stage = reply.waiting ? reply.error ?? '等待页面' : '等待接口响应';
    if (reply.pending) action = 'poll';
    else if (!reply.waiting) {
      if (reply.ok || reply.data != null) return reply.data;
      throw Object.assign(new Error(reply.error || '接口返回空值'), {status:reply.status});
    }
    await new Promise(resolve => setTimeout(resolve, reply.waiting ? 500 : 120));
  }
  throw new Error(stage + '超时 (30s)');
}
