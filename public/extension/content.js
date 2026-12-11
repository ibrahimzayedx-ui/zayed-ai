// Zayed AI no WhatsApp Web: abre o painel na lateral e conta a ele qual conversa está aberta.
(() => {
  if (document.getElementById('zayed-panel')) return;
  const frame = document.createElement('iframe');
  frame.id = 'zayed-panel';
  frame.src = chrome.runtime.getURL('panel.html');
  frame.allow = 'clipboard-write';
  const tab = document.createElement('button');
  tab.id = 'zayed-tab';
  tab.title = 'Zayed AI';
  tab.innerHTML = `<img src="${chrome.runtime.getURL('icon48.png')}" alt="Zayed AI">`;
  document.documentElement.append(frame, tab);

  const KEY = 'zayed_panel_open';
  const setOpen = (on) => {
    document.documentElement.classList.toggle('zayed-open', on);
    chrome.storage.local.set({ [KEY]: on });
  };
  chrome.storage.local.get(KEY, (v) => setOpen(v[KEY] !== false));
  tab.onclick = () => setOpen(!document.documentElement.classList.contains('zayed-open'));

  // Conversa aberta: nome no topo e o telefone (tirado dos ids das mensagens, quando o WhatsApp mostra).
  let last = '';
  function current() {
    const main = document.querySelector('#main');
    if (!main) return null;
    const title = (main.querySelector('header span[dir="auto"]') || main.querySelector('header [title]'))?.textContent?.trim() || '';
    let phone = '';
    for (const el of main.querySelectorAll('[data-id]')) {
      const m = String(el.getAttribute('data-id')).match(/(\d{8,15})@c\.us/);
      if (m) { phone = m[1]; break; }
    }
    if (!phone && /^\+?[\d\s().-]{8,}$/.test(title)) phone = title.replace(/\D/g, '');
    return { title, phone };
  }
  function tell() {
    const c = current();
    const sig = JSON.stringify(c);
    if (sig === last) return;
    last = sig;
    frame.contentWindow?.postMessage({ type: 'zayed-chat', chat: c }, '*');
  }
  setInterval(tell, 1000);
  frame.addEventListener('load', () => { last = ''; tell(); });

  // O painel pede para escrever uma resposta rápida na caixa de mensagem (a pessoa revisa e envia).
  window.addEventListener('message', (e) => {
    if (e.source !== frame.contentWindow || e.data?.type !== 'zayed-insert') return;
    const box = document.querySelector('#main footer div[contenteditable="true"]');
    if (!box) return;
    box.focus();
    document.execCommand('insertText', false, String(e.data.text || ''));
  });
})();
