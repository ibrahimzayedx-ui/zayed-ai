// Painel do Zayed AI dentro do WhatsApp Web (roda numa página da própria extensão).
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmtPhone = (p) => { const d = String(p || '').replace(/\D/g, ''); return d.length >= 12 ? `+${d.slice(0, 2)} (${d.slice(2, 4)}) ${d.slice(4, -4)}-${d.slice(-4)}` : d; };
const money = (c) => (Number(c || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const ORDER = { pending: 'Pendente', abandoned: 'Carrinho abandonado', paid: 'Pago', canceled: 'Cancelado', refunded: 'Reembolsado' };
const TRK = { posted: 'Postado', in_transit: 'Em trânsito', out_for_delivery: 'Saiu para entrega', pickup: 'Aguardando retirada', delivered: 'Entregue', issue: 'Problema na entrega', returned: 'Devolvido' };

let token = '';
let user = null;
let chat = null;
let contact = null;
let replies = null;

// Mesmo formato do painel: pela ponte PHP (…index.php?p=) a parte depois do "?" vai codificada.
function apiUrl(p) {
  const base = self.ZAYED.api;
  const i = p.indexOf('?');
  if (!/[?&][^=]+=$/.test(base) || i < 0) return base + p;
  return base + p.slice(0, i + 1) + encodeURIComponent(p.slice(i + 1));
}
async function api(path, { method = 'GET', body } = {}) {
  const r = await fetch(apiUrl('/api' + path), {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && token) { logout(); throw new Error('Sua sessão expirou. Entre de novo.'); }
  if (!r.ok) throw new Error(j.error || `Erro ${r.status}`);
  return j;
}
const appLink = (p) => self.ZAYED.app + p;

function logout() {
  token = '';
  user = null;
  chrome.storage.local.remove(['zayed_token', 'zayed_user']);
  drawLogin();
}

function drawLogin(msg = '') {
  $('#who').innerHTML = '';
  $('#view').innerHTML = `<form class="card" id="login">
      <h2>Entre no Zayed AI</h2>
      <p class="muted small">Use o mesmo e-mail e senha do painel. O painel mostra os dados de cada cliente ao lado da conversa.</p>
      <label>E-mail</label><input name="email" type="email" required autocomplete="username" />
      <label>Senha</label><input name="password" type="password" required autocomplete="current-password" />
      <button class="primary block" type="submit">Entrar</button>
      <div class="err" id="lerr">${esc(msg)}</div>
    </form>`;
  $('#login').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    const b = f.querySelector('button');
    b.disabled = true;
    try {
      const r = await api('/auth/login', { method: 'POST', body: { email: f.email.value, password: f.password.value } });
      token = r.token;
      user = r.user;
      chrome.storage.local.set({ zayed_token: token, zayed_user: user });
      start();
    } catch (er) {
      $('#lerr').textContent = er.message;
      b.disabled = false;
    }
  };
}

function start() {
  $('#who').innerHTML = `${esc(user?.name?.split(' ')[0] || '')} <button id="out" title="Sair">Sair</button>`;
  $('#out').onclick = logout;
  draw();
  load();
}

async function load() {
  if (!token) return;
  if (!chat || (!chat.phone && !chat.title)) { contact = null; return draw(); }
  const want = JSON.stringify(chat);
  $('#view').innerHTML = '<div class="muted pad">Buscando o cliente…</div>';
  try {
    const r = await api(`/ext/lookup?phone=${encodeURIComponent(chat.phone || '')}&name=${encodeURIComponent(chat.title || '')}`);
    if (JSON.stringify(chat) !== want) return;
    contact = r.contact ? { ...r.contact, orders: r.orders || [] } : null;
  } catch (er) {
    $('#view').innerHTML = `<div class="card err">${esc(er.message)}</div>`;
    return;
  }
  draw();
}

function draw() {
  if (!token) return drawLogin();
  if (!chat || (!chat.phone && !chat.title)) {
    $('#view').innerHTML = `<div class="card"><h2>Abra uma conversa</h2><p class="muted small">Clique numa conversa do WhatsApp e os dados do cliente aparecem aqui.</p></div>${repliesBox()}`;
    return bindReplies();
  }
  if (!contact) {
    $('#view').innerHTML = `<div class="card"><h2>${esc(chat.title || fmtPhone(chat.phone))}</h2>
        <p class="muted small">Este cliente ainda não está no Zayed AI.</p>
        ${chat.phone ? '<button class="primary block" id="save">Salvar como contato</button>' : '<p class="muted small">Não consegui ler o telefone desta conversa. Mande ou receba uma mensagem e tente de novo.</p>'}
        <div class="err" id="serr"></div></div>${repliesBox()}`;
    $('#save')?.addEventListener('click', async () => {
      try {
        await api('/contacts', { method: 'POST', body: { name: chat.title && !/^\+?[\d\s().-]+$/.test(chat.title) ? chat.title : '', phone: chat.phone } });
        load();
      } catch (er) {
        $('#serr').textContent = er.message;
      }
    });
    return bindReplies();
  }
  const c = contact;
  const tags = String(c.tags || '').split(',').map((t) => t.trim()).filter(Boolean);
  $('#view').innerHTML = `<div class="card">
      <h2>${esc(c.name || fmtPhone(c.phone))}</h2>
      <div class="muted small">${esc(fmtPhone(c.phone))}${c.is_lead ? ' · Lead' : ''}${c.assigned_name ? ` · com ${esc(c.assigned_name)}` : ''}</div>
      <h3>Etiquetas</h3>
      <div class="chips">${tags.map((t) => `<span class="chip">${esc(t)}<button data-untag="${esc(t)}" title="Tirar">×</button></span>`).join('') || '<span class="muted small">Nenhuma etiqueta</span>'}</div>
      <div class="row"><input id="tagIn" placeholder="Nova etiqueta" maxlength="40" /><button id="tagAdd">Adicionar</button></div>
      <h3>Anotações <span class="saved muted" id="nsaved"></span></h3>
      <textarea id="notes" placeholder="Anote algo sobre este cliente…">${esc(c.notes || '')}</textarea>
      ${c.orders.length ? `<h3>Pedidos</h3>${c.orders.map((o) => `<div class="order"><b>${esc(o.product || 'Pedido')}</b> · ${money(o.amount_cents)}<span class="badge ${o.status}">${ORDER[o.status] || o.status}</span>
          ${o.tracking_code ? `<div class="muted small">📦 ${esc(o.tracking_code)} <span class="badge ${o.tracking_status}">${TRK[o.tracking_status] || 'Rastreando'}</span></div>` : ''}</div>`).join('')}` : ''}
      <button class="block" id="openApp">Abrir conversa no Zayed AI</button>
      <div class="err" id="cerr"></div>
    </div>${repliesBox()}`;
  const saveTags = async (list) => {
    try {
      const r = await api(`/contacts/${c.id}`, { method: 'PATCH', body: { tags: list.join(', ') } });
      contact = { ...contact, tags: r.tags ?? list.join(', ') };
      draw();
    } catch (er) {
      $('#cerr').textContent = er.message;
    }
  };
  $('#tagAdd').onclick = () => { const v = $('#tagIn').value.trim(); if (v && !tags.includes(v)) saveTags([...tags, v]); };
  $('#tagIn').onkeydown = (e) => e.key === 'Enter' && $('#tagAdd').click();
  document.querySelectorAll('[data-untag]').forEach((b) => (b.onclick = () => saveTags(tags.filter((t) => t !== b.dataset.untag))));
  $('#notes').onchange = async (e) => {
    try {
      await api(`/contacts/${c.id}`, { method: 'PATCH', body: { notes: e.target.value } });
      contact.notes = e.target.value;
      $('#nsaved').textContent = 'salvo';
      $('#nsaved').className = 'saved ok';
    } catch (er) {
      $('#cerr').textContent = er.message;
    }
  };
  $('#openApp').onclick = () => window.open(appLink(`/app/conversas/${c.id}`), '_blank');
  bindReplies();
}

// Respostas rápidas: um clique escreve o texto na caixa de mensagem do WhatsApp.
function repliesBox() {
  return `<div class="card"><h3 style="margin-top:0">Respostas rápidas</h3>
    <input id="qrq" placeholder="Buscar resposta…" />
    <div id="qrl">${replies ? '' : '<div class="muted small" style="margin-top:8px">Carregando…</div>'}</div></div>`;
}
function fill(text) {
  const first = (contact?.name || chat?.title || '').split(' ')[0];
  return String(text).replace(/\{\{?\s*(nome|primeiro_nome|name)\s*\}?\}/gi, first);
}
function drawReplies() {
  const box = $('#qrl');
  if (!box || !replies) return;
  const q = ($('#qrq')?.value || '').toLowerCase();
  const list = replies.filter((r) => r.body && (!q || `${r.shortcut} ${r.body}`.toLowerCase().includes(q))).slice(0, 30);
  box.innerHTML = list.map((r, i) => `<button class="qr" data-qr="${replies.indexOf(r)}"><b>/${esc(r.shortcut)}</b><span>${esc(r.body)}</span></button>`).join('') || '<div class="muted small" style="margin-top:8px">Nenhuma resposta rápida.</div>';
  box.querySelectorAll('[data-qr]').forEach((b) => (b.onclick = () => parent.postMessage({ type: 'zayed-insert', text: fill(replies[b.dataset.qr].body) }, '*')));
}
function bindReplies() {
  const q = $('#qrq');
  if (q) q.oninput = drawReplies;
  if (replies) return drawReplies();
  api('/quick-replies').then((r) => { replies = Array.isArray(r) ? r : []; drawReplies(); }).catch(() => { replies = []; drawReplies(); });
}

window.addEventListener('message', (e) => {
  if (e.data?.type !== 'zayed-chat') return;
  const next = e.data.chat;
  if (JSON.stringify(next) === JSON.stringify(chat)) return;
  chat = next;
  load();
});

chrome.storage.local.get(['zayed_token', 'zayed_user'], (v) => {
  token = v.zayed_token || '';
  user = v.zayed_user || null;
  if (token) start();
  else drawLogin();
});
