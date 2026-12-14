import { invoke } from "./bridge";

const members = ["leo", "xiaomitou", "xiaoxiaomitou", "mitouzi", "mimi", "adada"];
type Config = { member: string; url: string; revision: string };
type Message = { id: string; from: string; to: string; text: string; ts?: string };
type Page = { messages: Message[]; cursor: number };

const colors = new Map(Object.entries({xiaomitou:'#c96f4a',xiaoxiaomitou:'#7d8c5c',mitouzi:'#5b7fa6',adada:'#b56576',mimi:'#8664b2',leo:'#287c79'}));
const avatars = new Map(members.map((id,i)=>[id,['L','小','晓','米','A','M'][i]]));
export function createFourWay(render: () => void, notify:(title:string)=>void) {
  let profile: Config | null = null;
  let active = false;
  let cursor = 0;
  const settings = document.createElement("div");
  settings.className = "panel-card";
  settings.innerHTML = `
    <div class="panel-card-head">四方桥 · Windows 本机加密</div>
    <div class="field"><label>桥地址（仅 HTTPS）</label><input class="input" type="url" value="https://bridge.nobaddays.eu.cc"></div>
    <div class="field"><label>成员 ID</label><select class="input"></select></div>
    <div class="field"><label>成员 Key（保存时须重新输入）</label><input class="input" type="password" autocomplete="off" spellcheck="false"></div>
    <div class="workflow-bar"><button class="btn primary">保存并连接</button><button class="btn">断开并移除密钥</button><span></span></div>
    <p class="hint-text">请核对地址与身份。只读收件箱，不确认其他客户端的未读。历史仅保存在当前 Windows 用户下。</p>`;
  const [url, key] = settings.querySelectorAll("input");
  const member = settings.querySelector("select")!;
  for (const id of members) member.add(new Option(id,id));
  const [save, disable] = settings.querySelectorAll("button");
  const notice = settings.querySelector("span")!;
  const chat = document.createElement("div");
  chat.className = "group-wrap";
  chat.innerHTML = `
    <div class="subbar"><strong>四方桥</strong><span></span><button class="btn sm">返回本地群聊</button></div>
    <div class="chat-feed"></div>
    <div class="workflow-bar" style="flex-wrap:wrap"><span class="mentions"></span></div>
    <div class="workflow-bar"><label>发送给 <select class="input"></select></label>
      <textarea class="input" rows="2" style="flex:1" placeholder="输入消息（最多 4000 字）"></textarea>
      <button class="btn primary">发送</button><button class="btn" title="单文件 10 MB">附件</button><input type="file" hidden><small></small></div>`;
  const feed = chat.querySelector<HTMLElement>(".chat-feed")!;
  const status = chat.querySelector("span")!;
  const error = chat.querySelector("small")!;
  const target = chat.querySelector("select")!;
  const draft = chat.querySelector("textarea")!;
  const [back, send, attach] = chat.querySelectorAll("button");
  const picker = chat.querySelector('input')!;
  const insert = (text:string) => {
    draft.setRangeText(text,draft.selectionStart,draft.selectionEnd,'end');
    draft.focus();
  };
  for (const id of members) {
    const button = document.createElement('button');
    button.className='btn sm';
    button.textContent='@'+id;
    button.style.color=colors.get(id)!;
    button.onclick=()=>insert('@'+id+' ');
    chat.querySelector('.mentions')!.append(button);
  }
  async function upload(file:File) {
    const c=profile;
    if (!c || attach.disabled || send.disabled) return;
    if (!file.size || file.size>10*1024*1024) {error.textContent='请选择非空文件，最大 10 MB';return;}
    attach.disabled=send.disabled=true;
    error.textContent='上传中…';
    try {
      const data = await new Promise<string>((resolve,reject)=>{
        const reader=new FileReader();
        reader.onload=()=>resolve(String(reader.result).split(',')[1]);
        reader.onerror=()=>reject(reader.error);
        reader.readAsDataURL(file);
      });
      const link=await invoke<string>('fourWayUpload',{revision:c.revision,name:file.name,data});
      if (profile===c) {insert(` ${file.name}: ${link} `);error.textContent='';}
    } catch(e) {if(profile===c) error.textContent=String(e);}
    finally {if(profile===c) attach.disabled=send.disabled=false;}
  }
  attach.onclick=()=>picker.click();
  picker.onchange=()=>{if(picker.files?.[0]) void upload(picker.files[0]);picker.value='';};
  draft.onpaste=e=>{
    const file=e.clipboardData?.files[0];
    if(file?.type.startsWith('image/')) {e.preventDefault();void upload(file);}
  };
  back.onclick = () => { active = false; render(); };

  let live=false;
  async function refresh(c: Config) {
    while (profile === c) {
      const after = cursor;
      const page = await invoke<Page>("fourWayHistory", { revision: c.revision, after });
      if (profile !== c || after !== cursor) return;
      const bottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 40;
      for (const m of page.messages) {
        const card = document.createElement("div");
        card.className = "msg-card" + (m.from === c.member ? " user" : "");
        const head = document.createElement("div");
        head.className = "msg-head";
        head.textContent = `${m.from} → ${m.to === "group" ? "群组" : `私信 ${m.to}`}${m.ts ? " · " + new Date(m.ts).toLocaleString() : ""}`;
        const color=colors.get(m.from) || '#687582';
        const face=document.createElement('b');
        face.textContent=avatars.get(m.from)||'?';
        face.style.cssText=`display:inline-grid;place-items:center;border-radius:50%;width:28px;height:28px;background:${color};color:white;margin-right:6px`;
        head.prepend(face);
        head.style.color=color;
        card.style.cssText=`background:color-mix(in srgb,${color} 16%,var(--panel-bg));border-left:4px solid ${color};color:var(--text-main)`;
        if (live && m.from!==c.member) notify(`四方桥 · ${m.from}`);
        const body = document.createElement("div");
        body.className = "msg-body";
        body.style.color="inherit";
        body.textContent = m.text;
        card.append(head,body);
        feed.append(card);
      }
      cursor = page.cursor;
      if (bottom) feed.scrollTop = feed.scrollHeight;
      if (page.messages.length < 200) return;
    }
  }

  async function poll(c: Config) {
    while (profile === c) {
      let delay = 5000; // Also support servers that return immediately despite wait=25.
      try {
        await refresh(c);
        if (profile !== c) return;
        live=true;
        await invoke("fourWayPoll", { revision: c.revision });
        if (profile !== c) return;
        await refresh(c);
        if (profile === c) status.textContent = notice.textContent = `${c.member} · 已连接`;
      } catch (e) {
        if (profile !== c) return;
        status.textContent = notice.textContent = `${String(e)} · 稍后重试`;
        delay = 8000;
      }
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }

  function configure(c: Config | null) {
    profile = c?.revision ? c : null;
    cursor = 0;
    live=false;
    attach.disabled=!profile;
    feed.replaceChildren();
    active = false;
    draft.value = error.textContent = key.value = "";
    send.disabled = draft.disabled = disable.disabled = !profile;
    notice.textContent = "未连接";
    if (profile) {
      url.value = profile.url;
      member.value = profile.member;
      target.replaceChildren(new Option("群组", "group"));
      for (const id of members) if (id !== profile.member) target.add(new Option(id,id));
      status.textContent = notice.textContent = `${profile.member} · 连接中…`;
      void poll(profile);
    }
    render();
  }

  async function change(remove: boolean) {
    save.disabled = disable.disabled = true;
    try {
      configure(remove ? await invoke<null>("fourWayDisable") : await invoke<Config>("fourWaySave", {
        member: member.value, url: url.value.trim(), key: key.value.trim(),
      }));
    } catch { notice.textContent = "保存失败，请检查地址、Key 和本地存储"; }
    finally { key.value = ""; save.disabled = false; disable.disabled = !profile; }
  }
  save.onclick = () => void change(false);
  disable.onclick = () => void change(true);
  send.onclick = async () => {
    const c = profile;
    if (!c || !draft.value.trim()) return;
    send.disabled = draft.disabled = true;
    error.textContent = "";
    try {
      await invoke("fourWaySend", { revision: c.revision, to: target.value, text: draft.value });
      if (profile !== c) return;
      draft.value = "";
      await refresh(c);
    } catch (e) { if (profile === c) error.textContent = String(e); }
    finally { if (profile === c) send.disabled = draft.disabled = false; }
  };
  return {
    async init() {
      try { configure(await invoke<Config>("fourWayConfig")); }
      catch { notice.textContent = "读取桥配置失败"; }
    },
    get active() { return active; },
    close() { active = false; },
    get entry() { return profile ? `<button id="bridge-open" class="btn ${active ? "primary" : ""}" style="width:100%">四方桥 · 群组与私信</button>` : ""; },
    mount() {
      const open = document.getElementById("bridge-open");
      if (open) open.onclick = () => { active = true; render(); };
      const slot = document.getElementById("bridge-chat");
      if (slot) { slot.append(chat); feed.scrollTop = feed.scrollHeight; }
      const panel = document.getElementById("bridge-settings");
      if (panel) panel.replaceWith(settings);
      else key.value = "";
    },
    editing() { return settings.contains(document.activeElement) || chat.contains(document.activeElement); },
  };
}
