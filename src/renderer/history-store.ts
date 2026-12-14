import { invoke } from './bridge';
import type { Entry } from '../shared/history';

// Runs in the manager, never on the remote Muse origin. A single transaction
// replaces one profile's index after merging a loaded snapshot.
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

type Reply = {error?:string; waiting?:boolean; data?:any; ok?:boolean};
export async function historyRequest(id:string, path:string, jump=false, probe?:'unread'|'spaces'|'tasks'|'mail') {
  const action = jump ? 'jump' : probe ?? 'history';
  const requestId=crypto.randomUUID();
  const deadline = Date.now() + (action==='history'?120000:20000);
  let stage = '打开账号';
  const discoveryDeadline=Date.now()+12000;
  while (Date.now() < deadline) {
    const reply = await invoke<Reply>('museHistory', {id,action,path,requestId});
    if (!reply) throw new Error('WebView 脚本无返回');
    if (reply.ok || reply.data != null) return reply.data;
    stage = reply.error || '页面无数据';
    if (!reply.waiting || (Date.now()>discoveryDeadline && /未发现只读|callServer 未就绪/.test(stage))) throw new Error(stage);
    await new Promise(resolve => setTimeout(resolve, 750));
  }
  throw new Error(stage + ' · 超时');
}
