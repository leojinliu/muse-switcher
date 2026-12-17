// Shared by the Windows child WebView (including its sandboxed bundle) and
// the export.html shim. Only the official top-level shell has a Muse rail.
(() => {
  const shell = window === top;
  const official = ['muse.ai','www.muse.ai','app.muse.ai'].includes(location.hostname);
  if (shell && (!official || !/^\/(?:library\/artifacts|spaces?)\/[\w-]+\/?$/.test(location.pathname))) return;
  const external = value => {
    if (!value) return;
    try {
      const u = new URL(String(value), document.baseURI);
      if (/^https?:$/.test(u.protocol) && u.href.length <= 2048 && !/(^|\.)muse\.ai$/i.test(u.hostname)) return u.href;
    } catch {}
  };
  if (shell) {
    // Keep the original frame and its MessagePort alive. Stretch its entire
    // ancestor chain, so even a div-only rail cannot reserve a grid column.
    const style = document.createElement('style');
    style.textContent = `
      [data-slot="sidebar"], [data-slot="sidebar-gap"], [data-slot="sidebar-container"],
      [data-testid*="sidebar" i], [data-sidebar="sidebar"], aside:not(:has(iframe)),
      nav:not(:has(iframe)), [role="navigation"]:not(:has(iframe)) { display:none!important }
      [data-slot="sidebar-inset"] { margin-inline-start:0!important }
      body:has(iframe[data-space-content]), body *:has(iframe[data-space-content]), iframe[data-space-content] {
        position:fixed!important; inset:0!important; width:100vw!important; height:100vh!important;
        max-width:none!important; max-height:none!important; margin:0!important; padding:0!important;
        border:none!important; transform:none!important; overflow:hidden!important; z-index:2147483646!important;
      }
      body:has(iframe[data-space-content]) > :not(iframe[data-space-content],:has(iframe[data-space-content])),
      body *:has(iframe[data-space-content]) > :not(iframe[data-space-content],:has(iframe[data-space-content])) { display:none!important }
    `;
    const mount = () => {
      if (!style.isConnected && document.documentElement) document.documentElement.append(style);
      const frame = document.querySelector('iframe[src*="/spaces/cvm/"],iframe[src*="/spaces/v2/"],iframe[title*="space" i]') ||
        [...document.querySelectorAll('iframe')].find(f=>f.clientWidth>180 && f.clientHeight>120);
      if (frame && !frame.hasAttribute('data-space-content')) {
        frame.setAttribute('data-space-content','');
        frame.loading='eager';
      }
    };
    // Ignore board content churn; only inspect added frame trees.
    new MutationObserver(records=>{
      if (!style.isConnected || records.some(r=>[...r.addedNodes].some(n=>n.matches?.('iframe') || n.querySelector?.('iframe')))) mount();
    }).observe(document,{subtree:true,childList:true});
    mount();
    window.addEventListener('load',e=>{ if (e.target===document || e.target?.matches?.('iframe')) mount(); },true);
    window.addEventListener('message',e=>{
      if (!e.data?.__spaceOpenLink || !navigator.userActivation.isActive) return;
      if (document.querySelector('iframe[data-space-content]')?.contentWindow !== e.source) return;
      const url = external(e.data.url);
      if (url) window.open(url,'_blank','noopener'); // handled by on_new_window
    });
    return;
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
  const click = e => {
    if (e.type==='auxclick' && e.button!==1) return;
    const path = e.composedPath();
    const link = path.find(n=>n.matches?.('a[href],[data-href],[data-url]'));
    if (!link) return;
    const href = (link.getAttribute('href') || link.dataset.href || link.dataset.url || '').trim();
    // A <base> for injected assets makes even #x navigate away from srcdoc.
    // Preserve React handlers and hashchange without reloading the board.
    if (href.startsWith('#') && location.href.startsWith('about:srcdoc')) {
      e.preventDefault();
      if (href.length>1) location.hash=href;
      return;
    }
    if (path.some(n=>n.matches?.('[role="tab"],[data-tab]'))) {
      if (link.matches('a[href]')) e.preventDefault();
      return;
    }
    if (!/^(?:https?:)?\/\//i.test(href) || !external(href)) return;
    e.preventDefault();
    send(href);
  };
  window.addEventListener('click',click,true);
  window.addEventListener('auxclick',click,true);
  const open = window.open.bind(window);
  window.open = (url,...args) => {
    if (!external(url)) return open(url,...args);
    send(url); return null;
  };
  if (window.hatchWidget) window.hatchWidget.openUrl=send;
})();
