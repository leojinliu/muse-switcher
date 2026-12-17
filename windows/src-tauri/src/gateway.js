// Protocol ideas: andrew-babo/muse4ai (MIT, fad7dcb); route names nikships/muse-cli (MIT). Independent WebView2 reader.
// Polled synchronously by eval_with_callback; only projected data survives the closure.
(() => {
  if (location.href !== 'https://muse.ai/robots.txt' || document.readyState === 'loading') return null;
  // spaceExport: manager injects only a validated slug before this script.
  // spaces.export_html route idea: nikships/muse-cli (MIT); own implementation.
  const exportSlug = typeof window.__spaceExportSlug==='string' ? window.__spaceExportSlug : '';
  const proxyReq = window.__spaceProxy && typeof window.__spaceProxy==='object' ? window.__spaceProxy : null;
  const mailboxMode = window.__mailboxProbe===true;
  const emailThreadId = typeof window.__emailThreadId==='string' ? window.__emailThreadId : '';
  const notifyMode = window.__notifyProbe===true;
  const subscribeMode = window.__notifySubscribe===true;
  if (exportSlug) {
    if (window.__spaceExportProbe) return window.__spaceExportProbe;
  } else if (proxyReq) {
    if (window.__spaceProxyProbe) return window.__spaceProxyProbe;
  } else if (emailThreadId) {
    if (window.__emailThreadResult) return window.__emailThreadResult;
  } else if (mailboxMode) {
    if (window.__mailboxResult) return window.__mailboxResult;
  } else if (subscribeMode) {
    if (window.__notifySub) return window.__notifySub;
  } else if (notifyMode) {
    if (window.__notifyResult) return window.__notifyResult;
  } else if (window.__boardProbe) return window.__boardProbe;
  const result = exportSlug
    ? window.__spaceExportProbe = {waiting:true, stage:'session', html:'', bytes:0, notes:[]}
    : proxyReq
    ? window.__spaceProxyProbe = {waiting:true, stage:'session', status:0, text:'', notes:[]}
    : emailThreadId
    ? window.__emailThreadResult = {waiting:true, stage:'session', subject:'', messages:[], notes:[]}
    : mailboxMode
    ? window.__mailboxResult = {waiting:true, stage:'session', mailbox:null, threads:[], notes:[]}
    : subscribeMode
    ? window.__notifySub = {waiting:true, stage:'session', state:'connecting', events:[], notes:[]}
    : notifyMode
    ? window.__notifyResult = {waiting:true, stage:'session', sessions:[], notes:[]}
    : window.__boardProbe = {waiting:true, stage:'session', spaces:[], tasks:[], history:[], notes:[]};
  const pause = ms => new Promise(resolve => setTimeout(resolve,ms));
  const check = ok => { if (!ok) throw Error(); };
  const bytes = s => new TextEncoder().encode(s);
  const empty = bytes('');
  function join(...parts) {
    const out = new Uint8Array(parts.reduce((n,p)=>n+p.length,0));
    let offset=0;
    for (const p of parts) { out.set(p,offset); offset+=p.length; }
    return out;
  }
  function integer(n) {
    const a=[];
    while (n>=128) { a.push(128+n%128); n=Math.floor(n/128); }
    return Uint8Array.of(...a,n);
  }
  function field(k,v) {
    if (typeof v==='number') return join(integer(k*8),integer(v));
    if (typeof v==='string') v=bytes(v);
    return join(integer(k*8+2),integer(v.length),v);
  }
  // Only singular fields are consumed. Preserve 64-bit chunk IDs exactly.
  function unpack(data) {
    check(data instanceof Uint8Array);
    let i=0;
    function read() {
      let n=0n;
      for(let shift=0n;shift<70n;shift+=7n) {
        check(i<data.length);
        const b=data[i++]; n|=BigInt(b&127)<<shift;
        if (b<128) return n>BigInt(Number.MAX_SAFE_INTEGER)?n:Number(n);
      }
      throw Error();
    }
    const obj={};
    while(i<data.length) {
      const key=read(), k=key>>>3, wire=key&7;
      check(k>0);
      if (!wire) obj[k]=read();
      else {
        const len=wire===2?read():wire===1?8:wire===5?4:-1;
        check(len>=0 && i+len<=data.length);
        obj[k]=data.subarray(i,i+len); i+=len;
      }
    }
    return obj;
  }
  const random = n=>crypto.getRandomValues(new Uint8Array(n));
  const app='hatch-web';
  async function api(path,body) {
    result.stage=path.split('?')[0];
    const r=await fetch(path,{method:body?'POST':'GET',body:JSON.stringify(body),cache:'no-store',
      redirect:'error',headers:{'x-app-id':app,'Content-Type':'application/json'}});
    if (!r.ok) { result.stage+=' HTTP '+r.status; throw Error(); }
    return path.endsWith('/wake')?null:r.json();
  }
  let socket;
  async function connect() {
    const session=()=>api('/api/session?vm_state=live');
    let info=await session();
    for(let n=0;info?.status==='unavailable' && n<3;n++) { result.stage='session unavailable 重试'; await pause(2000); info=await session(); }
    check(info?.status!=='unavailable');
    const vmName=info.vm_id||info.vmId||new URL(info.endpoint_url||info.endpointUrl).hostname.split('.')[0];
    check(vmName);
    if (/disabled/i.test(info.vm_state)) { result.stage='VM disabled'; throw Error(); }
    if (/^(sleeping|asleep|stopped|suspended|idle|sleep|paused|hibernated)$/i.test(info.vm_state)) {
      await api('/api/hatch/vm/wake',{vm_id:vmName,retry_count:0});
      for(let n=0;n<4;n++) {
        await pause(1500); info=await session();
        if (/^(running|live|ready|unknown)$/i.test(info.vm_state||'ready')) break;
        result.stage='VM 唤醒超时'; check(n<3);
      }
    }
    const vmAddress=info.endpoint_url||info.endpointUrl;
    check(vmAddress);
    const auth=await api('/api/hatch/token',{vmAddress,vmName});
    check(typeof auth.token==='string' && auth.token);
    let notary=auth.notary_token;
    try { notary=(await api('/api/hatch/noise-notary-token',{vmName})).notaryToken||notary; } catch { /* optional */ }
    const params=new URLSearchParams({vm_id:vmName,auth_token:auth.token,app_id:app,request_id:crypto.randomUUID()});
    if (notary) params.set('notary_token',notary);
    const queue=[];
    let wake,closed=false,buffered=0;
    // VM asleep/restarting: gateway upgrade fails (502) though auth passed. Wake once, retry.
    for(let attempt=0;;attempt++) {
      result.stage='WebSocket'+(attempt?' 重试'+attempt:'');
      socket=new WebSocket('wss://hatch.metaaivm.com/v1/noise?'+params);
      socket.binaryType='arraybuffer';
      socket.onmessage=e=>{
        buffered+=e.data.byteLength;
        if(buffered>10*1024*1024 || queue.length>1024) { socket.close(); closed=true; }
        else queue.push(new Uint8Array(e.data));
        wake?.();
      };
      try {
        await new Promise((resolve,reject)=>{
          socket.onopen=resolve;
          socket.onerror=socket.onclose=()=>{ reject(); wake?.(); };
        });
        break;
      } catch {
        if(attempt>=2) { closed=true; result.stage='WebSocket 升级失败'; throw Error(); }
        if(attempt===0) { try { await api('/api/hatch/vm/wake',{vm_id:vmName,retry_count:0}); } catch { /* retry anyway */ } }
        await pause(2500);
      }
    }
    return async ()=>{
      if(!closed && !queue.length) await new Promise(resolve=>{wake=resolve;});
      const next=queue.shift(); check(next); buffered-=next.length; return next;
    };
  }
  async function noise(receive) {
    result.stage='Noise X25519';
    const c=crypto.subtle;
    const pair=()=>c.generateKey('X25519',false,['deriveBits']);
    const pub=async p=>new Uint8Array(await c.exportKey('raw',p.publicKey));
    const ephemeral=await pair(), identity=await pair();
    let chain=new Uint8Array(32);
    chain.set(bytes('Noise_XX_25519_AESGCM_SHA256'));
    let hash=chain;
    async function mix(data) { hash=new Uint8Array(await c.digest('SHA-256',join(hash,data))); }
    async function derive(material) {
      const key=await c.importKey('raw',material,'HKDF',false,['deriveBits']);
      const output=await c.deriveBits({name:'HKDF',hash:'SHA-256',salt:chain,info:empty},key,512);
      chain=new Uint8Array(output,0,32);
      return new Uint8Array(output,32);
    }
    async function cipher(raw) {
      const key=await c.importKey('raw',raw,'AES-GCM',false,['encrypt','decrypt']);
      let counter=0;
      return async (op,data,additionalData=empty)=>{
        const iv=new Uint8Array(12); new DataView(iv.buffer).setUint32(8,counter++);
        return new Uint8Array(await c[op]({name:'AES-GCM',iv,additionalData},key,data));
      };
    }
    async function exchange(local,remote) {
      const publicKey=await c.importKey('raw',remote,'X25519',false,[]);
      const secret=await c.deriveBits({name:'X25519',public:publicKey},local.privateKey,256);
      const crypt=await cipher(await derive(secret));
      return async (op,input)=>{
        const out=await crypt(op,input,hash);
        await mix(op==='encrypt'?out:input); return out;
      };
    }
    result.stage='Noise XX';
    const first=await pub(ephemeral), hello=field(1,random(32));
    for(const part of [empty,first,hello]) await mix(part);
    socket.send(join(first,hello));
    const reply=await receive(); check(reply.length>=96);
    const remote=reply.slice(0,32); await mix(remote);
    const ee=await exchange(ephemeral,remote);
    const es=await exchange(ephemeral,await ee('decrypt',reply.slice(32,80)));
    const payload=await es('decrypt',reply.slice(80));
    if(payload.length) {
      const f=unpack(payload);
      if(f[1] && [1,2].includes(f[2]) && f[3]?.length===32) { result.stage='Noise challenge'; throw Error(); }
    }
    const encrypted=await es('encrypt',await pub(identity));
    const se=await exchange(identity,remote);
    socket.send(join(encrypted,await se('encrypt',empty)));
    const inbound=await cipher(await derive(empty)), outbound=await cipher(chain);
    return {send:async data=>socket.send(await outbound('encrypt',data)),read:async()=>await inbound('decrypt',await receive())};
  }
  // Existing calls only. Method names/verbs: qybaihe/botark
  // docs/museai/PROTOCOL_FULL.md (MIT; see docs/BotArk-LICENSE.txt).
  function protocolMethod(verb,path,body,proxySlug) {
    check(typeof path==='string' && path.length<=2048 && !/[\s\\#\x00-\x1f\x7f]/.test(path));
    const route=path.split('?')[0];
    check(!/(?:^|\/)\.{1,2}(?:\/|$)|%(?:00|2e|2f|5c|25|0a|0d)/i.test(route));
    if(proxySlug!==undefined) {
      check(/^[\w-]{1,128}$/.test(proxySlug) && /^(GET|POST|PUT|PATCH|DELETE)$/.test(verb));
      check(body==null || (typeof body==='string' && bytes(body).length<=262144 && (verb!=='GET'||!body)));
      const cvm='/spaces/cvm/'+proxySlug;
      if(route===cvm || route.startsWith(cvm+'/')) {
        if(verb==='GET') return route===cvm+'/'?'spaces.cvm.render':'spaces.cvm.get';
        if(verb==='POST') return 'spaces.cvm.post';
      } else {
        check(['/api/spaces/','/api/artifacts/'+proxySlug+'/','/artifacts/'+proxySlug+'/',
          '/spaces/'+proxySlug+'/','/spaces/v2/'+proxySlug+'/','/assets/'].some(prefix=>route.startsWith(prefix)));
      }
      if(verb==='POST' && route==='/spaces/v2/'+proxySlug+'/save') return 'spaces.save';
      return 'local.spaceProxy'; // application assets/actions, not catalog RPCs
    }
    if(verb==='POST' && path==='/fs/list') {
      check(body && Object.keys(body).length===1 && ['','/','home','workspace'].includes(body.path));
      return 'fs.list';
    }
    if(verb==='POST' && path==='/chat/subscribe') {
      check(JSON.stringify(body)==='{"capabilities":["chat_cancel","delta_stream"]}');
      return 'chat.subscribe';
    }
    check(verb==='GET' && body==null);
    const methods=[
      ['spaces.list',/^\/spaces\/v2$/], ['tasks.list',/^\/tasks$/],
      ['sessions.list',/^\/api\/session\/list(?:\?limit=(50|200))?$/],
      ['chat.history',/^\/chat\/history\?session_id=[\w-]{1,128}&limit=60$/],
      ['fs.raw',/^\/fs\/raw\/(?:home\/|workspace\/)?(?:spaces|scheduled_tasks|tasks|cron)\.json$/],
      ['spaces.export_html',/^\/spaces\/[\w-]{1,128}\/export\.html$/],
      ['spaces.cvm.render',/^\/spaces\/cvm\/[\w-]{1,128}\/$/],
      ['local.spaceV2Shell',/^\/spaces\/v2\/[\w-]{1,128}\/$/],
      ['email.mailbox.get',/^\/api\/email\/mailbox$/],
      ['email.threads.list',/^\/api\/email\/threads$/],
      ['email.threads.get',/^\/api\/email\/threads\/[\w-]{1,128}$/],
    ];
    const match=methods.find(([,pattern])=>pattern.test(path));
    check(match);
    return match[0];
  }
  function client(channel) {
    let stream=0;
    return async function request(path,body,opts={}) {
      const verb=opts.method??(body?'POST':'GET');
      result.stage=protocolMethod(verb,path,body,opts.proxySlug);
      if(result.stage==='spaces.export_html') result.stage+=' export.html';
      await pause(550);
      const id=++stream;
      const header=(k,v)=>field(3,join(field(1,k),field(2,v)));
      const uuid=()=>{const b=crypto.getRandomValues(new Uint8Array(16));b[6]=64|(b[6]&15);b[8]=128|(b[8]&63);const h=[...b].map(x=>x.toString(16).padStart(2,'0')).join('');return h.slice(0,8)+'-'+h.slice(8,12)+'-'+h.slice(12,16)+'-'+h.slice(16,20)+'-'+h.slice(20);};
      const heads=opts.cli?header('x-request-id',uuid()):join(header('x-app-id',app),header('accept-encoding','identity'),opts.accept?header('accept',opts.accept):empty);
      const payload = body==null ? '' : typeof body==='string' ? body : JSON.stringify(body);
      const http=join(field(1,verb),field(2,path),heads,
        payload?join(header('content-type',opts.contentType||'application/json'),field(4,payload)):empty,field(5,1));
      const envelope=join(field(1,0),field(2,join(field(1,id),field(2,http))));
      await channel.send(join(field(1,crypto.getRandomValues(new Uint32Array(1))[0]),field(2,0),field(3,1),field(4,envelope)));
      const parts=[],groups=new Map();
      let size=0,status=0;
      for(let count=0;count<(opts.raw?4096:512);count++) {
        const packet=unpack(await channel.read());
        let data=packet[4]; size+=data.length; check(size<=(opts.raw?8*1024*1024:4*1024*1024));
        const total=packet[3]||1,index=packet[2]||0;
        if(total!==1) {
          check(total<=512 && index<total);
          const chunks=groups.get(packet[1])||Array(total).fill(null);
          check(chunks.length===total && !chunks[index]); chunks[index]=data;
          groups.set(packet[1],chunks);
          if(chunks.includes(null)) continue;
          data=join(...chunks); groups.delete(packet[1]);
        }
        const frame=unpack(unpack(data)[1]);
        if(frame[1]!==id) continue;
        check(!frame[5]);
        const head=!!frame[3], msg=unpack(frame[3]||frame[4]);
        if(head) status=msg[1];
        parts.push(msg[head?3:1]||empty);
        if(msg[head?4:2]===1) {
          check(Number.isInteger(status) && status>=100 && status<600);
          if(status!==200) { result.stage+=' HTTP '+status; result.notes.push(result.stage);
            if(opts.wantText) return {status,text:new TextDecoder('utf-8',{fatal:false}).decode(join(...parts)).slice(0,2*1024*1024)};
            if(opts.wantError) return {status,errorBody:'请求失败'};
            return null; }
          const all=join(...parts);
          if(opts.wantText) return {status,text:new TextDecoder('utf-8',{fatal:false}).decode(all)};
          // Binary routes (channel "media") use the same ServiceFrame
          // response/body_chunk stream; only the body is not JSON.
          if(opts.raw) { check(all.length<=8*1024*1024); return all; }
          return JSON.parse(new TextDecoder().decode(all));
        }
      }
      throw Error();
    };
  }
  const text=v=>typeof v==='string'?v.trim().slice(0,300):'';
  const valid=v=>typeof v==='string' && /^[\w-]{1,128}$/.test(v);
  function board(row,kind) {
    const title=text(row?.title)||text(row?.name);
    if(!title) return;
    if(/^spaces?$/i.test(kind)) {
      const slug=valid(row.slug)?row.slug:'';
      const spaceId=[row.space_id,row.id].find(valid)||'';
      const id=spaceId||slug;
      if(!id) return;
      // Only accept a Muse UI route naming this row. CVM is a gateway endpoint.
      const route=[row.path,row.route,row.url,row.href,row.space_url].map(text)
        .map(v=>v.replace(/^https:\/\/muse\.ai\//,'/'))
        .find(v=>{
          const key=/^\/(?:library\/artifacts|spaces?)\/([\w-]{1,128})\/?$/.exec(v)?.[1];
          return key && (key===slug || key===spaceId);
        });
      const path=route||'/library/artifacts/'+(slug||id);
      result.spaces.push({id,title,emoji:text(row.emoji),slug,path});
    } else if(/^(scheduled_tasks?|tasks?|cron|schedule|schedules)$/i.test(kind)) {
      const schedule=[row.schedule_key,row.scheduleKey,row.schedule?.key,row.schedule,row.cron,row.recurrence,row.cadence]
        .map(text).find(v=>v && !/^task$/i.test(v))||'';
      const next=row.next_run_at??row.nextRunAt??row.next_run_at_utc;
      const next_run_at=Number.isFinite(next)?next:text(next);
      const id=row.task_id||row.id;
      if(valid(id)) result.tasks.push({id,title,schedule,next_run_at,status:text(row.status)||(row.enabled===false?'paused':'')});
    }
  }
  async function probe(get) {
    const unwrap=r=>r?.result??r;
    const sp=unwrap(await get('/spaces/v2'));
    if(Array.isArray(sp?.spaces)) { for(const row of sp.spaces.slice(0,200)) board(row,'spaces'); result.notes.push('spaces.list '+result.spaces.length); }
    else result.notes.push('spaces.list 未识别');
    const tk=unwrap(await get('/tasks'));
    if(Array.isArray(tk?.schedules)) { for(const row of tk.schedules.slice(0,200)) board(row,'schedules'); result.notes.push('tasks.list '+result.tasks.length); }
    else result.notes.push('tasks.list 未识别');
    const list=(await get('/api/session/list?limit=200'))?.result?.sessions;
    check(Array.isArray(list));
    const sessions=list.slice(0,200).filter(s=>valid(s?.session_id));
    const types=new Map();
    for(const s of sessions) {
      const type=text(s.session_type||s.type);
      const label=/^(chat|main|side_chat|space|task|scheduled_task|cron|schedule)$/i.test(type)?type:'其他';
      types.set(label,1+(types.get(label)||0));
      board(s,type);
      const title=text(s.title)||text(s.name);
      result.history.push({path:'/session/'+s.session_id,title,body:''});
    }
    result.notes.push(`会话 ${sessions.length} `+[...types].map(([k,n])=>k+':'+n).join(' '));
    async function history(i) {
      const events=(await get('/chat/history?session_id='+sessions[i].session_id+'&limit=60'))?.result?.chat_events;
      if(!Array.isArray(events)) { result.notes.push('history 结构不符'); return false; }
      result.history[i].body=events.filter(e=>/^message\.(user|assistant)$/.test(e?.event_name||e?.event) && typeof e.display_text==='string')
        .map(e=>e.display_text.slice(-16000)).join('\n').slice(-48000);
      return true;
    }
    const more=sessions.length && await history(0);
    // Only inspect fixed metadata filenames, never arbitrary user documents.
    const folders=['','/','home','workspace'];
    let reads=0;
    for(const path of folders) {
      const response=await get('/fs/list',{path});
      const entries=response?.entries??response?.result?.entries;
      if(!Array.isArray(entries)) { result.notes.push((path||'根')+' 未识别'); continue; }
      if(!path||path==='/') result.notes.push('根:'+entries.map(e=>text(e?.name)).filter(Boolean).slice(0,12).join(','));
      const hits=entries.filter(e=>typeof e?.name==='string' && /^(spaces|scheduled_tasks|tasks|cron)(\.json)?$/.test(e.name));
      result.notes.push(path+':'+entries.length+' 匹配 '+(hits.map(e=>e.name).slice(0,6).join(',')||'0'));
      for(const {name} of hits) {
        const file=path && path!=='/' ? path+'/'+name : name;
        if(!name.endsWith('.json')) {
          if(folders.length<4 && !path.includes('/')) folders.push(file);
          continue;
        }
        if(reads++>=3) continue;
        const doc=await get('/fs/raw/'+file);
        const key=name.split('.')[0], rows=Array.isArray(doc)?doc:doc?.[key];
        if(Array.isArray(rows)) for(const row of rows.slice(0,200)) board(row,key);
      }
    }
    if(more) for(let i=1;i<Math.min(5,sessions.length);i++) if(!await history(i)) break;
  }
  async function exportSpace(get) {
    check(/^[\w-]{1,128}$/.test(exportSlug));
    // Static Spaces export standalone; server-backed (dynamic) Spaces
    // return HTTP 400 "can't be exported" — their only render source is
    // the cvm shell, whose bundles/actions then flow through the proxy.
    // Every try is noted (path/status/bytes) so debug.log shows which
    // route served or failed instead of a silent white screen.
    const tries=[
      ['/spaces/'+exportSlug+'/export.html',{raw:true,cli:true,wantError:true},'export'],
      ['/spaces/cvm/'+exportSlug+'/',{raw:true,cli:true,wantError:true},'cvm'],
      ['/spaces/'+exportSlug+'/export.html',{raw:true,accept:'text/html',wantError:true},'export'],
      ['/spaces/v2/'+exportSlug+'/',{raw:true,cli:true,wantError:true},'v2'],
    ];
    for(const [path,opts,kind] of tries) {
      const raw=await get(path,null,opts);
      if(raw && raw.length && !raw.errorBody) {
        const html=new TextDecoder('utf-8',{fatal:false}).decode(raw);
        if(/<(!doctype|html|head|body|script|div)[\s>]/i.test(html)) {
          result.html=html; result.bytes=raw.length;
          result.stage=kind+' shell 完成';
          result.notes.push(path+' OK '+raw.length+'B');
          return;
        }
        result.notes.push(path+' 非HTML '+raw.length+'B');
        continue;
      }
      result.notes.push(path+' HTTP '+(raw?.status??'?')+': '+
        String(raw?.errorBody||'空响应').replace(/\s+/g,' ').slice(0,200));
    }
    result.error='Space 拉取失败（export/cvm 均未返回页面）：'+result.notes.join('；');
    throw Error();
  }
  // Space data channel: only this Space's cvm/api routes may be proxied.
  async function proxySpace(get) {
    const slug=String(proxyReq.slug||''), path=String(proxyReq.path||'');
    const {method,body,contentType}=proxyReq;
    check(typeof contentType==='string' && /^[\x20-\x7e]{1,80}$/.test(contentType));
    const r=await get(path,body,{method,proxySlug:slug,cli:true,wantText:true,raw:true,contentType});
    check(r && Number.isInteger(r.status));
    result.status=r.status; result.text=String(r.text||'').slice(0,2*1024*1024);
    result.stage='spaceProxy 完成';
  }
  // Muse Mail over the gateway (email.* routes, nikships/muse-cli MIT route names).
  async function mailbox(get) {
    const unwrap=r=>r?.result??r;
    const mb=await get('/api/email/mailbox',null,{cli:true,wantError:true});
    if(mb?.errorBody) { result.error='邮箱未开通或不可用 HTTP '+mb.status+': '+mb.errorBody.replace(/\s+/g,' ').slice(0,200); throw Error(); }
    const box=unwrap(mb);
    // v1.8.42: deep-find grabbed the first email-shaped string, which is
    // the verified personal address, not the @muse.ai mailbox. Only an
    // @muse.ai address (or a bare handle field) is trustworthy; anything
    // else shows nothing rather than a wrong address.
    const found=[];
    const collect=(v,d=0)=>{ if(d>5||v==null) return;
      if(typeof v==='string') { const s=v.trim();
        if(/^[\w.+-]+@[\w-]+\.[\w.-]+$/.test(s)) found.push(s.toLowerCase()); return; }
      if(typeof v==='object') for(const x of Object.values(v)) collect(x,d+1); };
    collect(box);
    const museAddr=found.find(a=>a.endsWith('@muse.ai'))||'';
    const handle=text(box?.handle||box?.username||box?.mailbox?.handle||box?.mailbox?.username);
    result.mailbox={address:museAddr||(/^[\w.+-]{2,64}$/.test(handle)?handle.toLowerCase()+'@muse.ai':''),
      enabled:box?.enabled!==false};
    result.notes.push('mailbox addrs '+found.map(a=>a.split('@')[1]).join(',')+(handle?' handle':' nohandle'));
    result.notes.push('mailbox keys '+(box&&typeof box==='object'?Object.keys(box).slice(0,12).join(','):'none'));
    // email.threads.list is GET (nikships/muse-cli routes.json); POST returned empty.
    const th=await get('/api/email/threads',null,{cli:true,wantError:true});
    if(th?.errorBody) { result.notes.push('threads HTTP '+th.status+': '+th.errorBody.replace(/\s+/g,' ').slice(0,160)); return; }
    const tu=unwrap(th);
    const rows=Array.isArray(tu)?tu:(tu?.data??tu?.threads??tu?.items??[]);
    result.notes.push('threads keys '+(tu&&typeof tu==='object'&&!Array.isArray(tu)?Object.keys(tu).slice(0,12).join(','):'array')+' rows '+(Array.isArray(rows)?rows.length:-1));
    if(Array.isArray(rows)) for(const row of rows.slice(0,50)) {
      const last=row?.last_message||{};
      result.threads.push({id:text(row?.id||row?.thread_id),
        subject:text(row?.subject||last.subject)||'(无主题)',
        from:text(last.header_from_name||last.header_from||row?.from),
        date:text(last.date||last.created_at||row?.updated_at||row?.last_message_at),
        count:Number(row?.message_count)||0,
        snippet:text(last.snippet||last.extracted_text).slice(0,160)});
    }
    result.stage='mailbox 完成';
  }
  // One mail thread over the gateway (email.threads.get). The official
  // inbox has no direct web route (/mail 404, /inbox unsupported), so the
  // panel renders the thread itself; Reply/Forward stay in the account page.
  async function emailThread(get) {
    check(/^[\w-]{1,128}$/.test(emailThreadId));
    const unwrap=r=>r?.result??r;
    const th=await get('/api/email/threads/'+emailThreadId,null,{cli:true,wantError:true});
    if(th?.errorBody) { result.error='线程读取失败 HTTP '+th.status+': '+th.errorBody.replace(/\s+/g,' ').slice(0,200); throw Error(); }
    const tu=unwrap(th);
    const rows=Array.isArray(tu)?tu:(tu?.messages??tu?.data??tu?.items??tu?.thread?.messages??[]);
    result.subject=text(tu?.subject||tu?.thread?.subject);
    result.notes.push('thread keys '+(tu&&typeof tu==='object'&&!Array.isArray(tu)?Object.keys(tu).slice(0,12).join(','):'array')+' rows '+(Array.isArray(rows)?rows.length:-1));
    if(Array.isArray(rows)) for(const m of rows.slice(0,50)) {
      result.messages.push({from:text(m?.header_from_name||m?.header_from||m?.from),
        to:text(m?.header_to||m?.to), subject:text(m?.subject),
        date:text(m?.date||m?.created_at||m?.sent_at),
        body:String(m?.extracted_text||m?.text||m?.body_text||m?.body||m?.snippet||'').slice(0,8000)});
    }
    if(!result.subject && result.messages.length) result.subject=result.messages[0].subject;
    result.stage='emailThread 完成';
  }
  // Notification poll: session list only, projected id/updated/unread/title.
  async function notifyProbe(get) {
    const list=(await get('/api/session/list?limit=50'))?.result?.sessions;
    check(Array.isArray(list));
    for(const s of list.slice(0,50)) {
      if(!valid(s?.session_id)) continue;
      const stampRaw=s.updated_at??s.last_message_at??s.last_activity_at??s.modified_at;
      const stamp=Number.isFinite(stampRaw)?stampRaw:(typeof stampRaw==='string'?Date.parse(stampRaw):NaN);
      result.sessions.push({id:s.session_id,
        updated:Number.isFinite(stamp)?stamp:0,
        unread:Math.max(0,Number(s.unread_count??s.unread)||0),
        title:text(s.title||s.name).slice(0,80)});
    }
    result.stage='notify 完成';
  }
  // Realtime notifications: one long-lived chat.subscribe stream per account
  // (ndjson body chunks; sessions.updated covers side chats). Events queue on
  // window.__notifySub.events for the native side to drain; the 30s session
  // poll stays as reconciliation/fallback.
  async function subscribeEvents(channel) {
    const id=1;
    const header=(k,v)=>field(3,join(field(1,k),field(2,v)));
    const sub={capabilities:['chat_cancel','delta_stream']};
    result.stage=protocolMethod('POST','/chat/subscribe',sub);
    const payload=JSON.stringify(sub);
    const http=join(field(1,'POST'),field(2,'/chat/subscribe'),header('x-app-id',app),
      header('accept-encoding','identity'),header('content-type','application/json'),
      field(4,payload),field(5,1));
    const envelope=join(field(1,0),field(2,join(field(1,id),field(2,http))));
    await channel.send(join(field(1,crypto.getRandomValues(new Uint32Array(1))[0]),field(2,0),field(3,1),field(4,envelope)));
    result.state='live'; result.stage='订阅中'; result.waiting=false;
    const groups=new Map(); let buf='';
    const push=rec=>{
      const kind=text(rec?.type||rec?.event||rec?.kind);
      if(!/sessions\.updated|message_done|message\.assistant|delta\.message/.test(kind)) return;
      const sess=rec?.session||rec?.payload?.session||{};
      result.events.push({kind,session:text(sess.session_id||rec?.session_id),
        title:text(sess.title||rec?.title).slice(0,80),at:Date.now()});
      if(result.events.length>100) result.events.splice(0,result.events.length-100);
    };
    for(;;) {
      const packet=unpack(await channel.read());
      let data=packet[4];
      const total=packet[3]||1,index=packet[2]||0;
      if(total!==1) {
        if(total>512||index>=total) continue;
        const chunks=groups.get(packet[1])||Array(total).fill(null);
        chunks[index]=data; groups.set(packet[1],chunks);
        if(chunks.includes(null)) continue;
        data=join(...chunks); groups.delete(packet[1]);
      }
      const frame=unpack(unpack(data)[1]);
      if(frame[1]!==id) continue;
      const head=!!frame[3], msg=unpack(frame[3]||frame[4]);
      const body=msg[head?3:1];
      if(body?.length) {
        buf+=new TextDecoder('utf-8',{fatal:false}).decode(body);
        let nl;
        while((nl=buf.indexOf('\n'))>=0) {
          const line=buf.slice(0,nl).trim(); buf=buf.slice(nl+1);
          if(line) { try { push(JSON.parse(line)); } catch { /* partial record */ } }
        }
        if(buf.length>262144) buf=buf.slice(-65536);
      }
      if(msg[head?4:2]===1) { result.state='ended'; result.stage='订阅结束'; return; }
    }
  }
  (async()=>{
    try {
      const channel=await noise(await connect());
      if(subscribeMode) { await subscribeEvents(channel); return; }
      const get=client(channel);
      if(exportSlug) await exportSpace(get);
      else if(proxyReq) await proxySpace(get);
      else if(emailThreadId) await emailThread(get);
      else if(mailboxMode) await mailbox(get);
      else if(notifyMode) await notifyProbe(get);
      else await probe(get);
    }
    catch { result.error=result.stage+' 失败或协议不匹配'; if(subscribeMode) result.state='error'; }
    finally { if(!subscribeMode||result.state!=='live') socket?.close(); result.waiting=false; }
  })();
  return result;
})()
