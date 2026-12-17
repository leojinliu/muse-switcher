// Shared by the Windows child WebView (including its sandboxed bundle) and
// the export.html shim. Only the official top-level shell has a Muse rail.
(() => {
  const seed = typeof window.__MUSE_SPACE_SEED__ === 'function' ? window.__MUSE_SPACE_SEED__() : null;
  try { delete window.__MUSE_SPACE_SEED__; } catch {}
  const shell = window === top;
  const official = ['muse.ai','www.muse.ai','app.muse.ai'].includes(location.hostname);
  if (shell && (!official || !/^\/(?:library\/artifacts|spaces?)\/[\w-]+\/?$/.test(location.pathname))) return;
  const isSpaceFrameHref = () => {
    const h = String(location.href || '');
    if (h.startsWith('about:srcdoc') || h === 'about:blank') return true;
    if (h.startsWith('blob:')) {
      const rest = h.slice(5);
      if (rest.startsWith('null/')) return true;
      try { return /(^|\.)muse\.ai$/i.test(new URL(rest).hostname); } catch { return false; }
    }
    try {
      const u = new URL(h);
      return /^https?:$/.test(u.protocol) && /(^|\.)muse\.ai$/i.test(u.hostname);
    } catch { return false; }
  };
  const external = value => {
    if (!value) return;
    try {
      const u = new URL(String(value), document.baseURI);
      if (/^https?:$/.test(u.protocol) && u.href.length <= 2048 && !/(^|\.)muse\.ai$/i.test(u.hostname)) return u.href;
    } catch {}
  };
  if (shell) {
    // Keep the original frame and its MessagePort alive. Hide only the Muse
    // rail (never any wrapper containing an iframe or main), and stretch a
    // verified visible Space iframe over the viewport without hiding siblings.
    const frameCss = `
      iframe[data-space-content] {
        position:fixed!important; inset:0!important; width:100%!important; height:100%!important;
        max-width:none!important; max-height:none!important; margin:0!important; padding:0!important;
        border:none!important; z-index:2147483646!important;
        display:block!important; visibility:visible!important; opacity:1!important;
        background:#0d0d0d!important;
      }
    `;
    const style = document.createElement('style');
    style.textContent = `
      html, body, [data-slot="sidebar-inset"], [data-slot="sidebar-gap"] {
        background:#0d0d0d!important;
      }
      [data-slot="sidebar"]:not(:has(iframe,main,[role="main"])),
      [data-slot="sidebar-gap"]:not(:has(iframe,main,[role="main"])),
      [data-slot="sidebar-container"]:not(:has(iframe,main,[role="main"])),
      [data-slot="sidebar-rail"]:not(:has(iframe,main,[role="main"])),
      [data-sidebar="sidebar"]:not(:has(iframe,main,[role="main"])),
      [data-sidebar="rail"]:not(:has(iframe,main,[role="main"])),
      [data-testid="sidebar"]:not(:has(iframe,main,[role="main"])),
      [data-testid="left-rail"]:not(:has(iframe,main,[role="main"])),
      [data-testid="icon-rail"]:not(:has(iframe,main,[role="main"])),
      [data-testid="nav-rail"]:not(:has(iframe,main,[role="main"])),
      aside:not(:has(iframe,main,[role="main"])),
      nav:not(:has(iframe,main,[role="main"])),
      header:not(:has(iframe,main,[role="main"])):not(main *):not([role="main"] *),
      [role="navigation"]:not(:has(iframe,main,[role="main"])),
      [role="banner"]:not(:has(iframe,main,[role="main"])):not(main *):not([role="main"] *),
      [role="complementary"]:not(:has(iframe,main,[role="main"])):not(main *):not([role="main"] *),
      [data-space-muse-rail]:not(:has(iframe,main,[role="main"])) { display:none!important }
      [data-slot="sidebar-inset"] { margin-inline-start:0!important; margin-left:0!important }
      html:has(iframe[data-space-content],[data-space-shadow-host]),
      body:has(iframe[data-space-content],[data-space-shadow-host]) {
        overflow:hidden!important;
      }
      body:has(iframe[data-space-content],[data-space-shadow-host]),
      body *:has(iframe[data-space-content],[data-space-shadow-host]),
      [data-space-shadow-host] {
        transform:none!important; filter:none!important; backdrop-filter:none!important;
        perspective:none!important; contain:none!important; container-type:normal!important;
        isolation:auto!important; z-index:auto!important; will-change:auto!important;
      }
      ${frameCss}
    `;
    const railMarkers = 'a[href="/"],a[href="/library"],a[href="/spaces"],a[href="/mail"],a[href^="/c/"],'
      + '[data-hatch-avatar-host],[data-avatar-parity-side],[data-testid="profile-avatar" i],'
      + 'button[aria-label*="Search" i],button[aria-label*="Profile" i],button[aria-label*="Account" i],'
      + 'button[aria-label*="Music" i],button[aria-label*="Audio" i],button[aria-label*="Sound" i],'
      + 'button[aria-label*="搜索"],button[aria-label*="音乐"],button[aria-label*="个人资料"]';
    const observedRoots = new WeakSet();
    let onMutations = () => {};
    const observeRoot = root => {
      if (!root || observedRoots.has(root) || typeof MutationObserver !== 'function') return;
      observedRoots.add(root);
      try { new MutationObserver(onMutations).observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['src', 'srcdoc'] }); } catch {}
    };
    const collectRoots = () => {
      const seen = new Set();
      const out = [];
      const visit = root => {
        if (!root || seen.has(root)) return;
        seen.add(root);
        out.push(root);
        observeRoot(root);
        if (typeof root.querySelectorAll !== 'function') return;
        for (const el of root.querySelectorAll('*')) {
          if (el && el.shadowRoot) visit(el.shadowRoot);
        }
      };
      visit(document);
      return out;
    };
    const queryAll = (sel, roots = collectRoots()) => {
      const seen = new Set();
      const out = [];
      for (const root of roots) {
        if (typeof root.querySelectorAll !== 'function') continue;
        for (const el of root.querySelectorAll(sel)) {
          if (el && !seen.has(el)) { seen.add(el); out.push(el); }
        }
      }
      return out;
    };
    const findMarked = (roots = collectRoots()) => {
      for (const root of roots) {
        const hit = root.querySelector?.('iframe[data-space-content]');
        if (hit) return hit;
      }
      return null;
    };
    const isNarrowLeftRail = el => {
      if (!el || el === document.documentElement || el === document.body) return false;
      if (el.matches?.('iframe') || el.matches?.('main') || el.matches?.('[role="main"]')) return false;
      if (el.closest?.('main,[role="main"]')) return false;
      if (el.querySelector?.('iframe,main,[role="main"]')) return false;
      if (typeof el.getBoundingClientRect !== 'function') return false;
      const vh = typeof window.innerHeight === 'number' && window.innerHeight > 0 ? window.innerHeight : 0;
      const r = el.getBoundingClientRect();
      if (!vh || typeof r.left !== 'number' || typeof r.width !== 'number' || typeof r.height !== 'number') return false;
      if (r.left > 12 || r.width < 32 || r.width > 112 || r.height < Math.max(240, vh * 0.55)) return false;
      const controls = el.querySelectorAll?.('a,button,[role="button"],img,svg')?.length || 0;
      if (controls < 2) return false;
      if (el.querySelector?.(railMarkers)) return true;
      const buttons = el.querySelectorAll?.('a,button,[role="button"]')?.length || 0;
      const textLen = (el.innerText || '').trim().length;
      return buttons >= 3 && textLen <= 80;
    };
    const markRail = roots => {
      const candidates = queryAll('body > div, #__next > div, #root > div, div, section', roots)
        .filter(el => !el.hasAttribute?.('data-space-muse-rail') && isNarrowLeftRail(el));
      for (const el of candidates) {
        if (el.parentElement && candidates.includes(el.parentElement)) continue;
        el.setAttribute('data-space-muse-rail', '');
      }
    };
    const frameArea = f => {
      const r = typeof f.getBoundingClientRect === 'function' ? f.getBoundingClientRect() : {width: f.clientWidth || 0, height: f.clientHeight || 0};
      return Math.max(0, r.width || 0) * Math.max(0, r.height || 0);
    };
    const visible = f => {
      if (!f || !f.isConnected) return false;
      const cs = typeof getComputedStyle === 'function' ? getComputedStyle(f) : null;
      if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0)) return false;
      const r = typeof f.getBoundingClientRect === 'function' ? f.getBoundingClientRect() : {width: f.clientWidth || 0, height: f.clientHeight || 0};
      return r.width > 180 && r.height > 120;
    };
    const isPreferred = f => !!f.matches?.('iframe[src*="/spaces/cvm/"],iframe[src*="/spaces/v2/"],iframe[title*="space" i]');
    const isBlankFrame = f => !f?.hasAttribute?.('srcdoc') && (!f?.src || /^about:/i.test(f.src));
    const isSpaceFrame = f =>
      !isBlankFrame(f) && (f.hasAttribute?.('srcdoc') || /^(?:blob:|https:\/\/(?:[\w-]+\.)*muse\.ai\/)/i.test(f.src));
    const frameKind = f => !f ? 'none'
      : f.hasAttribute?.('srcdoc') ? 'srcdoc'
      : /\/spaces\/(cvm|v2)\//.test(f.src || '') ? 'cvm'
      : /^blob:/i.test(f.src || '') ? 'blob'
      : /^about:/i.test(f.src || '') ? 'about'
      : f.src ? 'other' : 'none';
    const FRAME_STYLE_PROPS = [
      ['position', 'fixed'],
      ['inset', '0'],
      ['width', '100%'],
      ['height', '100%'],
      ['max-width', 'none'],
      ['max-height', 'none'],
      ['margin', '0'],
      ['padding', '0'],
      ['border', 'none'],
      ['z-index', '2147483646'],
      ['display', 'block'],
      ['visibility', 'visible'],
      ['opacity', '1'],
      ['background', '#0d0d0d'],
    ];
    const clearFrameStyle = f => {
      const s = f?.style;
      if (!s) return;
      if (typeof s.removeProperty === 'function') {
        for (const [k] of FRAME_STYLE_PROPS) s.removeProperty(k);
      } else if (typeof s.setProperty === 'function') {
        for (const [k] of FRAME_STYLE_PROPS) s.setProperty(k, '');
      }
    };
    const applyFrameStyle = f => {
      const s = f.style;
      if (s && typeof s.setProperty === 'function') {
        for (const [k, v] of FRAME_STYLE_PROPS) s.setProperty(k, v, 'important');
      }
      let root = typeof f.getRootNode === 'function' ? f.getRootNode() : null;
      while (root && root !== document) {
        if (typeof root.querySelector === 'function' && !root.querySelector('style[data-space-shadow-style]') && typeof root.append === 'function') {
          const ss = document.createElement('style');
          ss.setAttribute?.('data-space-shadow-style', '');
          ss.textContent = frameCss;
          root.append(ss);
        }
        const host = root.host;
        if (host && typeof host.setAttribute === 'function') host.setAttribute('data-space-shadow-host', '');
        root = host && typeof host.getRootNode === 'function' ? host.getRootNode() : null;
      }
    };
    const pick = allFrames => {
      const nonBlank = allFrames.filter(f => f && !isBlankFrame(f));
      const vis = nonBlank.filter(visible);
      const preferred = vis.find(isPreferred);
      if (preferred) return preferred;
      const visSpace = vis.filter(isSpaceFrame).sort((a, b) => frameArea(b) - frameArea(a))[0];
      if (visSpace) return visSpace;
      // Fallback only to a real Space frame (preferred src or srcdoc), never
      // an about:blank/no-src preload iframe: marking that early stretched a
      // blank frame over the real Space (v1.8.57 self-test black screen).
      const connected = nonBlank.filter(f => f.isConnected !== false
        && (isPreferred(f) || f.hasAttribute?.('srcdoc')));
      if (!connected.length) return null;
      return connected.sort((a, b) => (Number(isPreferred(b)) - Number(isPreferred(a))) || (frameArea(b) - frameArea(a)))[0] || null;
    };
    const markFrame = f => {
      f.setAttribute('data-space-content', '');
      applyFrameStyle(f);
      if (f.getAttribute?.('loading') === 'lazy') f.loading = 'eager';
    };
    const unmarkFrame = f => {
      if (!f) return;
      f.removeAttribute?.('data-space-content');
      clearFrameStyle(f);
    };
    const mount = (fromInterval = false) => {
      if (!style.isConnected && document.documentElement) document.documentElement.append(style);
      const roots = collectRoots();
      const current = findMarked(roots);
      if (fromInterval && current && current.isConnected && !isBlankFrame(current) && visible(current)) {
        applyFrameStyle(current);
        return;
      }
      markRail(roots);
      const allFrames = queryAll('iframe', roots);
      if (current && current.isConnected && isBlankFrame(current)) {
        const fromKind = frameKind(current);
        unmarkFrame(current);
        const visNonBlank = allFrames.filter(f => f !== current && !isBlankFrame(f) && visible(f));
        const replacement = visNonBlank.filter(isPreferred).sort((a, b) => frameArea(b) - frameArea(a))[0]
          || visNonBlank.filter(isSpaceFrame).sort((a, b) => frameArea(b) - frameArea(a))[0]
          || null;
        if (replacement) markFrame(replacement);
        window.__museSpaceLastSwitch = {
          reason: 'marked-blank',
          at: Date.now(),
          from: fromKind,
          to: replacement ? frameKind(replacement) : null,
        };
        return;
      }
      if (current && current.isConnected) {
        const visOther = allFrames.filter(f => f !== current && !isBlankFrame(f) && visible(f));
        const betterPreferred = visOther.filter(isPreferred).sort((a, b) => frameArea(b) - frameArea(a))[0];
        const betterSpace = !visible(current)
          ? visOther.filter(isSpaceFrame).sort((a, b) => frameArea(b) - frameArea(a))[0]
          : null;
        const replacement = (betterPreferred && (!isPreferred(current) || !visible(current)))
          ? betterPreferred
          : betterSpace;
        if (replacement) {
          const fromKind = frameKind(current);
          unmarkFrame(current);
          markFrame(replacement);
          window.__museSpaceLastSwitch = {
            reason: 'replacement',
            at: Date.now(),
            from: fromKind,
            to: frameKind(replacement),
          };
        } else {
          applyFrameStyle(current);
        }
        return;
      }
      if (current) unmarkFrame(current);
      const frame = pick(allFrames);
      if (frame) markFrame(frame);
    };
    window.__museSpaceRemount = () => mount();
    // Ignore board content churn; only inspect added frame trees or rail mounts.
    onMutations = records => {
      if (!style.isConnected || records.some(r =>
        (r.type === 'attributes' && r.target?.matches?.('iframe'))
        || [...(r.addedNodes || [])].some(n =>
          n.matches?.('iframe') || n.querySelector?.('iframe') || n.shadowRoot || isNarrowLeftRail(n)
        )
      )) {
        mount();
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => mount());
      }
    };
    observeRoot(document);
    let retries = 0;
    const schedule = () => {
      if (findMarked() || retries >= 6) return;
      retries++;
      setTimeout(() => { mount(); if (!findMarked()) schedule(); }, 400);
    };
    mount();
    schedule();
    if (typeof setInterval === 'function') setInterval(() => mount(true), 1000);
    window.addEventListener('load', e => { if (e.target === document || e.target?.matches?.('iframe')) mount(); }, true);

    // Persistent per-Space storage host for sandboxed/ephemeral Space iframes.
    // Mirrors mutations into top-level https://muse.ai localStorage immediately
    // and exposes a versioned snapshot for manager.rs DPAPI disk persistence.
    const MAX_KEYS = 128, MAX_VAL = 65536, MAX_TOTAL = 131072;
    const slug = (seed && typeof seed.slug === 'string' && /^[\w-]{1,128}$/.test(seed.slug))
      ? seed.slug
      : (String(location.pathname || '').replace(/\/+$/, '').split('/').pop() || 'space');
    const lsBackupKey = '__muse_space_ls_v1:' + slug;
    const store = Object.create(null);
    let storeTs = Number(seed?.ts) || 0;
    let storeRev = 0;
    if (seed?.storage && typeof seed.storage === 'object') {
      for (const [k, v] of Object.entries(seed.storage)) {
        if (typeof v === 'string') store[k] = v;
      }
    }
    try {
      const raw = window.localStorage?.getItem(lsBackupKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && parsed.data && typeof parsed.data === 'object'
          && Number(parsed.ts || 0) > storeTs) {
          for (const k of Object.keys(store)) delete store[k];
          for (const [k, v] of Object.entries(parsed.data)) {
            if (typeof v === 'string') store[k] = v;
          }
          storeTs = Number(parsed.ts) || Date.now();
          storeRev = 1;
        }
      }
    } catch {}
    const snapshotStore = () => {
      const data = {};
      for (const k of Object.keys(store)) data[k] = store[k];
      return { rev: storeRev, ts: storeTs, data };
    };
    const commitStore = () => {
      storeTs = Math.max(Date.now(), storeTs + 1);
      storeRev++;
      const snap = snapshotStore();
      window.__museSpaceStorage = snap;
      try {
        window.localStorage?.setItem(lsBackupKey, JSON.stringify({ ts: storeTs, data: snap.data }));
      } catch {}
    };
    window.__museSpaceStorage = snapshotStore();
    const applyStorageOp = msg => {
      const op = msg.op;
      if (op === 'clear') {
        for (const k of Object.keys(store)) delete store[k];
        commitStore();
        return;
      }
      if (op === 'remove') {
        const k = String(msg.k ?? '');
        if (k && Object.prototype.hasOwnProperty.call(store, k)) { delete store[k]; commitStore(); }
        return;
      }
      if (op === 'set') {
        const k = String(msg.k ?? ''), v = String(msg.v ?? '');
        if (!k || k.length > 512 || v.length > MAX_VAL || k.startsWith('__muse_space_ls_v1:')) return;
        const keys = Object.keys(store);
        if (!Object.prototype.hasOwnProperty.call(store, k) && keys.length >= MAX_KEYS) return;
        let total = k.length + v.length;
        for (const ek of keys) if (ek !== k) total += ek.length + store[ek].length;
        if (total > MAX_TOTAL) return;
        if (store[k] === v) return;
        store[k] = v;
        commitStore();
      }
    };
    window.addEventListener('message',e=>{
      if (e.data?.__spaceStorage === true) {
        if (!e.source || e.source === window) return;
        applyStorageOp(e.data);
        return;
      }
      if (e.data?.__spaceStoragePull === true) {
        if (!e.source || e.source === window) return;
        if (storeTs > Number(e.data.ts || 0)) {
          try { e.source.postMessage({ __spaceStorageSnap: true, ts: storeTs, data: snapshotStore().data }, '*'); } catch {}
        }
        return;
      }
      if (!e.data?.__spaceOpenLink) return;
      if (!queryAll('iframe').some(f=>f.contentWindow===e.source)) return;
      const url = external(e.data.url);
      if (url) window.open(url,'_blank','noopener'); // handled by on_new_window
    });
    return;
  }

  // Child Space frame: provide synchronous persistent localStorage even inside
  // opaque-origin sandboxed iframes (about:srcdoc / sandbox without allow-same-origin)
  // and mirror native localStorage writes so keys survive ephemeral origins/restarts.
  if (isSpaceFrameHref() && !window.__museSpaceStorageReady) {
    window.__museSpaceStorageReady = true;
    const slug = (seed && typeof seed.slug === 'string') ? seed.slug : '';
    const postHost = msg => {
      try { top.postMessage(msg, '*'); return; } catch {}
      try { parent.postMessage(msg, '*'); } catch {}
    };
    const makeMemStorage = (initial, relay) => {
      const mem = Object.create(null);
      if (initial && typeof initial === 'object') {
        for (const [k, v] of Object.entries(initial)) {
          if (typeof v === 'string') mem[k] = v;
        }
      }
      const api = {
        getItem(k) { const key = String(k); return Object.prototype.hasOwnProperty.call(mem, key) ? mem[key] : null; },
        setItem(k, v) {
          const key = String(k), val = String(v);
          mem[key] = val;
          if (relay) postHost({ __spaceStorage: true, slug, op: 'set', k: key, v: val });
        },
        removeItem(k) {
          const key = String(k);
          delete mem[key];
          if (relay) postHost({ __spaceStorage: true, slug, op: 'remove', k: key });
        },
        clear() {
          for (const k of Object.keys(mem)) delete mem[k];
          if (relay) postHost({ __spaceStorage: true, slug, op: 'clear' });
        },
        key(i) { const keys = Object.keys(mem); return i >= 0 && i < keys.length ? keys[i] : null; },
        get length() { return Object.keys(mem).length; },
      };
      const proxy = typeof Proxy === 'function' ? new Proxy(api, {
        get(target, prop) {
          if (prop in target || typeof prop === 'symbol') {
            const val = Reflect.get(target, prop, target);
            return typeof val === 'function' ? val.bind(target) : val;
          }
          return Object.prototype.hasOwnProperty.call(mem, prop) ? mem[prop] : undefined;
        },
        set(target, prop, value) {
          if (typeof prop === 'symbol' || prop in target) return false;
          target.setItem(prop, value);
          return true;
        },
        deleteProperty(target, prop) {
          if (typeof prop === 'symbol' || prop in target) return false;
          target.removeItem(prop);
          return true;
        },
        has(target, prop) {
          return prop in target || (typeof prop === 'string' && Object.prototype.hasOwnProperty.call(mem, prop));
        },
        ownKeys() { return Object.keys(mem); },
        getOwnPropertyDescriptor(target, prop) {
          if (typeof prop === 'string' && Object.prototype.hasOwnProperty.call(mem, prop)) {
            return { enumerable: true, configurable: true, writable: true, value: mem[prop] };
          }
          return undefined;
        },
      }) : api;
      return { proxy, mem };
    };

    let nativeLS = null;
    try {
      const s = window.localStorage;
      if (s && typeof s.setItem === 'function') {
        s.setItem('__muse_ls_probe__', '1');
        s.removeItem('__muse_ls_probe__');
        nativeLS = s;
      }
    } catch {}

    if (!nativeLS) {
      const { proxy, mem } = makeMemStorage(seed?.storage, true);
      try { Object.defineProperty(window, 'localStorage', { value: proxy, configurable: true }); } catch {}
      window.addEventListener('message', e => {
        if (e.data?.__spaceStorageSnap === true && e.data.data && typeof e.data.data === 'object') {
          for (const k of Object.keys(mem)) delete mem[k];
          for (const [k, v] of Object.entries(e.data.data)) {
            if (typeof v === 'string') mem[k] = v;
          }
        }
      });
      if (seed) postHost({ __spaceStoragePull: true, ts: Number(seed.ts) || 0 });
    } else {
      const proto = Object.getPrototypeOf(nativeLS);
      const canPatchProto = proto && proto !== Object.prototype
        && typeof proto.setItem === 'function'
        && typeof proto.removeItem === 'function'
        && typeof proto.clear === 'function';
      const origSet = canPatchProto ? proto.setItem : nativeLS.setItem;
      const origRemove = canPatchProto ? proto.removeItem : nativeLS.removeItem;
      const origClear = canPatchProto ? proto.clear : nativeLS.clear;
      if (seed?.storage && typeof seed.storage === 'object') {
        for (const [k, v] of Object.entries(seed.storage)) {
          if (typeof v === 'string' && !k.startsWith('__muse_space_ls_v1:')) {
            try { origSet.call(nativeLS, k, v); } catch {}
          }
        }
      }
      const baseline = Object.create(null);
      try {
        for (let i = 0; i < nativeLS.length; i++) {
          const k = nativeLS.key(i);
          if (k != null) baseline[k] = nativeLS.getItem(k);
        }
      } catch {}
      if (canPatchProto) {
        proto.setItem = function(k, v) {
          const res = origSet.call(this, k, v);
          if (this === nativeLS) {
            const key = String(k), val = String(v);
            if (!key.startsWith('__muse_space_ls_v1:')) {
              baseline[key] = val;
              postHost({ __spaceStorage: true, slug, op: 'set', k: key, v: val });
            }
          }
          return res;
        };
        proto.removeItem = function(k) {
          const res = origRemove.call(this, k);
          if (this === nativeLS) {
            const key = String(k);
            if (!key.startsWith('__muse_space_ls_v1:')) {
              delete baseline[key];
              postHost({ __spaceStorage: true, slug, op: 'remove', k: key });
            }
          }
          return res;
        };
        proto.clear = function() {
          const res = origClear.call(this);
          if (this === nativeLS) {
            for (const k of Object.keys(baseline)) delete baseline[k];
            postHost({ __spaceStorage: true, slug, op: 'clear' });
          }
          return res;
        };
      }
      const flushPropWrites = () => {
        try {
          for (let i = 0; i < nativeLS.length; i++) {
            const k = nativeLS.key(i);
            if (!k || k.startsWith('__muse_space_ls_v1:') || k.startsWith('__muse_cached_quota')) continue;
            const v = nativeLS.getItem(k);
            if (typeof v === 'string' && baseline[k] !== v) {
              baseline[k] = v;
              postHost({ __spaceStorage: true, slug, op: 'set', k, v });
            }
          }
        } catch {}
      };
      window.addEventListener('pagehide', flushPropWrites);
      window.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushPropWrites(); });
      window.addEventListener('message', e => {
        if (e.data?.__spaceStorageSnap === true && e.data.data && typeof e.data.data === 'object') {
          for (const [k, v] of Object.entries(e.data.data)) {
            if (typeof v === 'string' && !k.startsWith('__muse_space_ls_v1:')) {
              try { origSet.call(nativeLS, k, v); baseline[k] = v; } catch {}
            }
          }
        }
      });
      if (seed) postHost({ __spaceStoragePull: true, ts: Number(seed.ts) || 0 });
    }
    try {
      const ss = window.sessionStorage;
      if (ss && typeof ss.setItem === 'function') {
        ss.setItem('__muse_ss_probe__', '1');
        ss.removeItem('__muse_ss_probe__');
      }
    } catch {
      const { proxy } = makeMemStorage(null, false);
      try { Object.defineProperty(window, 'sessionStorage', { value: proxy, configurable: true }); } catch {}
    }
  }

  if (parent !== top && !location.href.startsWith('about:srcdoc')) return;
  // Sandboxed frames cannot create popup windows themselves. Relay only
  // external destinations, never turn an internal tab into a browser link.
  let last = '';
  const send = value => {
    const url = external(value);
    if (!url || last === url) return;
    last = url;
    setTimeout(()=>{last='';},0);
    parent.postMessage({__spaceOpenLink:true,url},'*');
  };
  const resolveLink = e => {
    const path = e.composedPath();
    const link = path.find(n=>n.matches?.('a[href],[data-href],[data-url]'));
    if (!link) return null;
    const rawHref = (link.getAttribute('href') || '').trim();
    const dataUrl = (link.dataset?.href || link.dataset?.url || '').trim();
    const href = rawHref && rawHref !== '#' ? rawHref : (dataUrl || rawHref);
    // Only treat the tab control itself (or elements inside an ARIA role="tab")
    // as a tab, never an external link nested inside a [data-tab] tabpanel.
    const isTab = link.matches?.('[role="tab"],[data-tab]') || path.some(n=>n.matches?.('[role="tab"]'));
    return {link, rawHref, href, isTab};
  };
  const onCapture = e => {
    if (e.isTrusted === false) return;
    if (e.type==='auxclick' && e.button!==1) return;
    const hit = resolveLink(e);
    if (!hit || hit.isTab || hit.href.startsWith('#')) return;
    if (!/^(?:https?:)?\/\//i.test(hit.href) || !external(hit.href)) return;
    e.preventDefault();
    send(hit.href);
  };
  // Bubble phase: let React/JS tab handlers run first with defaultPrevented=false.
  // Only prevent <base> from navigating away from about:srcdoc when still unhandled.
  const onBubble = e => {
    if (e.defaultPrevented || !location.href.startsWith('about:srcdoc')) return;
    const hit = resolveLink(e);
    if (!hit || !hit.link.matches?.('a[href]')) return;
    if (hit.rawHref.startsWith('#')) {
      e.preventDefault();
      if (hit.rawHref.length>1) location.hash=hit.rawHref;
      return;
    }
    if (hit.isTab && hit.rawHref && !/^javascript:/i.test(hit.rawHref)) {
      e.preventDefault();
    }
  };
  window.addEventListener('click',onCapture,true);
  window.addEventListener('auxclick',onCapture,true);
  window.addEventListener('click',onBubble,false);
  const open = window.open.bind(window);
  window.open = (url,...args) => {
    if (!external(url)) return open(url,...args);
    send(url); return null;
  };
  if (window.hatchWidget) window.hatchWidget.openUrl=send;
})();
