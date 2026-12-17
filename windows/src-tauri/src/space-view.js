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
    // Keep the original frame and its MessagePort alive. Hide only the Muse
    // rail (never any wrapper containing an iframe or main), and stretch a
    // verified visible Space iframe over the viewport without hiding siblings.
    const style = document.createElement('style');
    style.textContent = `
      [data-slot="sidebar"]:not(:has(iframe,main)),
      [data-slot="sidebar-gap"]:not(:has(iframe,main)),
      [data-slot="sidebar-container"]:not(:has(iframe,main)),
      [data-sidebar="sidebar"]:not(:has(iframe,main)),
      aside:not(:has(iframe,main)),
      nav:not(:has(iframe,main)),
      [role="navigation"]:not(:has(iframe,main)) { display:none!important }
      [data-slot="sidebar-inset"] { margin-inline-start:0!important; margin-left:0!important }
      html:has(iframe[data-space-content]), body:has(iframe[data-space-content]) {
        overflow:hidden!important;
      }
      body:has(iframe[data-space-content]), body *:has(iframe[data-space-content]) {
        transform:none!important; filter:none!important; backdrop-filter:none!important;
        perspective:none!important; contain:none!important; will-change:auto!important;
      }
      iframe[data-space-content] {
        position:fixed!important; inset:0!important; width:100%!important; height:100%!important;
        max-width:none!important; max-height:none!important; margin:0!important; padding:0!important;
        border:none!important; z-index:2147483646!important;
        display:block!important; visibility:visible!important; opacity:1!important;
      }
    `;
    const visible = f => {
      if (!f || !f.isConnected) return false;
      const cs = typeof getComputedStyle === 'function' ? getComputedStyle(f) : null;
      if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0)) return false;
      const r = typeof f.getBoundingClientRect === 'function' ? f.getBoundingClientRect() : {width: f.clientWidth || 0, height: f.clientHeight || 0};
      return r.width > 180 && r.height > 120;
    };
    const isSpaceFrame = f =>
      f.hasAttribute?.('srcdoc') || !f.src || /^(?:about:|blob:|https:\/\/(?:[\w-]+\.)*muse\.ai\/)/i.test(f.src);
    const pick = () => {
      const frames = [...document.querySelectorAll('iframe')].filter(visible);
      const preferred = frames.find(f => f.matches?.('iframe[src*="/spaces/cvm/"],iframe[src*="/spaces/v2/"],iframe[title*="space" i]'));
      if (preferred) return preferred;
      return frames.filter(isSpaceFrame)
        .sort((a,b) => (b.clientWidth * b.clientHeight) - (a.clientWidth * a.clientHeight))[0] || null;
    };
    const mount = () => {
      if (!style.isConnected && document.documentElement) document.documentElement.append(style);
      const current = document.querySelector('iframe[data-space-content]');
      if (current && !visible(current)) current.removeAttribute('data-space-content');
      const frame = pick();
      if (frame && !frame.hasAttribute('data-space-content')) {
        if (current && current !== frame) current.removeAttribute('data-space-content');
        frame.setAttribute('data-space-content','');
        if (frame.getAttribute?.('loading') === 'lazy') frame.loading='eager';
      }
    };
    // Ignore board content churn; only inspect added frame trees.
    new MutationObserver(records=>{
      if (!style.isConnected || records.some(r=>[...r.addedNodes].some(n=>n.matches?.('iframe') || n.querySelector?.('iframe')))) {
        mount();
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(mount);
      }
    }).observe(document,{subtree:true,childList:true});
    mount();
    window.addEventListener('load',e=>{ if (e.target===document || e.target?.matches?.('iframe')) mount(); },true);
    window.addEventListener('message',e=>{
      if (!e.data?.__spaceOpenLink) return;
      if (![...document.querySelectorAll('iframe')].some(f=>f.contentWindow===e.source)) return;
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
