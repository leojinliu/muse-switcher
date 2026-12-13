// WebView2 eval returns before a Promise settles. Keep a single short-lived
// response in this profile and collect it on the next manager poll.
({action, key, path}) => {
  if (location.origin !== 'https://muse.ai' || document.readyState !== 'complete') return {waiting:true};
  if (action === 'jump') {
    if (!/^\/(?:c|chats?|threads?|conversations?|session|tasks?)\/[\w-]+\/?$/.test(path)) return {error:true};
    location.assign(path);
    return {ok:true};
  }
  if (action === 'poll') {
    const slot = window.__switcherHistory;
    if (!slot || slot.key !== key) return {error:true};
    if (!slot.result) return {pending:true};
    delete window.__switcherHistory;
    return slot.result;
  }
  if (action !== 'get' || !/^\/api\/(?:conversations|chats|threads)(?:\/[\w-]+(?:\/messages)?)?(?:\?[^#]*)?$/.test(path)) return {error:true};
  const slot = window.__switcherHistory = {key};
  fetch(path, {method:'GET', credentials:'same-origin', mode:'same-origin', redirect:'error',
    cache:'no-store', headers:{Accept:'application/json'}, signal:AbortSignal.timeout(15000)})
    .then(async response => {
      slot.result = response.ok ? {data:await response.json()} : {error:true, status:response.status};
    }).catch(() => { slot.result = {error:true}; });
  return {pending:true};
}
