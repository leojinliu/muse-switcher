// Evaluated in one isolated profile. Only an explicit site-search request carries a query.
({origin, action, query, retry, target}) => {
  if (location.origin !== origin || !document.body) return null;
  const visible = el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
  const searchLabel = el => [el.placeholder, el.getAttribute('aria-label'), el.title, el.innerText]
    .some(s => s && /^(search (for )?(chats?|conversations?|history|tasks?)|搜索(聊天|对话|历史|任务)|搜尋(聊天|對話))/i.test(s.trim()));
  if (action === 'site') {
    const field = [...document.querySelectorAll('input')].find(el => visible(el) &&
      ['text','search'].includes(el.type) && !el.disabled && !el.readOnly &&
      (searchLabel(el) || (el.closest('[role=dialog],dialog') && /^(search|搜索|搜尋)/i.test(el.placeholder))));
    if (field) {
      field.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, query);
      field.dispatchEvent(new Event('input', {bubbles:true}));
      return 'filled';
    }
    if (retry) return 'missing';
    const opener = [...document.querySelectorAll('button,[role=button],a[href]')].find(el => visible(el) && searchLabel(el));
    if (!opener) return 'missing';
    opener.click();
    return 'opened';
  }
  const blocks = new Set();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode() && blocks.size < 4000) {
    if (!walker.currentNode.nodeValue.trim()) continue;
    const el = walker.currentNode.parentElement;
    if (!el || el.closest('script,style,textarea,select,button,[contenteditable=true],[aria-hidden=true]')) continue;
    const block = el.closest('a[href],p,li,pre,blockquote,td,h1,h2,h3,h4,user-query,model-response,[data-message-id],[data-message-author-role],[role=option],div') || el;
    if (visible(block)) blocks.add(block);
  }
  const rows = [];
  let budget = 500000;
  for (const block of blocks) {
    const link = block.closest('a[href]');
    const path = link && link.origin === origin && /^\/(?:[\w-]+\/)*(?:c|chats?|threads?|conversations?|app|tasks?|session)\/[\w-]+\/?$/i.test(link.pathname) ? link.pathname : '';
    const text = block.innerText?.trim().slice(0, 16000);
    if (!text || (link && !path)) continue;
    if (action === 'jump') {
      if (text !== target.text || path !== target.path) continue;
      if (path) location.assign(path);
      else {
        block.scrollIntoView({block:'center'});
        block.animate([{outline:'3px solid #eba528'}, {outline:'3px solid transparent'}], 2400);
      }
      return true;
    }
    rows.push({text, path});
    budget -= text.length;
    if (budget <= 0) break;
  }
  return action === 'jump' ? false : rows;
}
