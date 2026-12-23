// Painel: navegação entre telas, menu lateral e eventos em tempo real.
import { api, auth, connectEvents, url, appPath, appSearch } from './api.js?v=202612222113';
import { icon, initials, esc, toast, confirmDialog, modal } from './ui.js?v=202612222113';
import { canUse, lockedFeature } from './plan.js?v=202612222113';
import overview from './pages/overview.js?v=202612222113';
import chats from './pages/chats.js?v=202612222113';
import contacts from './pages/contacts.js?v=202612222113';
import flows from './pages/flows.js?v=202612222113';
import editor from './pages/editor.js?v=202612222113';
import flowDefaults from './pages/flowDefaults.js?v=202612222113';
import metrics from './pages/metrics.js?v=202612222113';
import orders from './pages/orders.js?v=202612222113';
import config from './pages/config.js?v=202612222113';
import referral from './pages/referral.js?v=202612222113';
import news from './pages/news.js?v=202612222113';
import help from './pages/help.js?v=202612222113';
import admin from './pages/admin.js?v=202612222113';
import aiPage from './pages/ai.js?v=202612222113';
import { checkout, lockedPage } from './pages/billing.js?v=202612222113';
import { deliveryPopup } from './deliveryPopup.js?v=202612222113';
import { startTour, tourSeen } from './tour.js?v=202612222113';

// admin: só para o dono e administradores (atendentes veem o chat, os contatos e parte das configurações).
const MENU = [
  { path: '/app', label: 'Visão geral', icon: 'trend', admin: true },
  { path: '/app/automacoes', label: 'Automações', icon: 'flow', admin: true, feature: 'flows' },
  { path: '/app/ia', label: 'Atendente IA', icon: 'sparkle' },
  { path: '/app/conversas', label: 'Chat ao vivo', icon: 'chat', badge: 'unread' },
  { path: '/app/contatos', label: 'Contatos', icon: 'contact' },
  { path: '/app/configuracoes/conexoes', label: 'Conexões', icon: 'wifi', admin: true },
  { path: '/app/metricas', label: 'Métricas', icon: 'chart', admin: true },
  { path: '/app/pedidos', label: 'Pedidos', icon: 'bag', admin: true },
  { path: '/app/configuracoes/respostas', label: 'Atalhos', icon: 'zap' },
];
const ACCOUNT = [
  { path: '/app/indique', label: 'Indique e Ganhe', icon: 'gift', admin: true },
  { path: '/app/novidades', label: 'Novidades', icon: 'megaphone' },
  { path: '/app/ajuda', label: 'Ajuda', icon: 'question' },
  { path: '/app/configuracoes', label: 'Configurações', icon: 'gear' },
  { path: '/app/admin', label: 'Administração', icon: 'shield', super: true },
];

// Endereços antigos que viraram seções de Configurações.
const MOVED = { conexao: 'conexoes', etiquetas: 'etiquetas', respostas: 'respostas', equipe: 'equipe', webhooks: 'integracoes' };

const ROUTES = [
  { re: /^\/app\/?$/, page: overview, admin: true },
  { re: /^\/app\/conversas(?:\/(\d+))?\/?$/, page: chats },
  { re: /^\/app\/contatos\/?$/, page: contacts },
  { re: /^\/app\/pedidos\/?$/, page: orders, admin: true },
  { re: /^\/app\/metricas(?:\/(\d+))?\/?$/, page: metrics, admin: true },
  { re: /^\/app\/configuracoes(?:\/([a-z-]+))?\/?$/, page: config },
  { re: /^\/app\/automacoes\/?$/, page: flows, admin: true, feature: 'flows' },
  { re: /^\/app\/automacoes\/padrao\/?$/, page: flowDefaults, admin: true, feature: 'flows' },
  { re: /^\/app\/automacoes\/(\d+)\/?$/, page: editor, admin: true, mini: true, feature: 'flows' },
  { re: /^\/app\/ia\/?$/, page: aiPage, feature: 'ai_agent' },
  { re: /^\/app\/indique\/?$/, page: referral, admin: true },
  { re: /^\/app\/novidades\/?$/, page: news },
  { re: /^\/app\/ajuda\/?$/, page: help },
  { re: /^\/app\/admin\/?$/, page: admin, super: true },
  { re: /^\/app\/checkout\/?$/, page: checkout, admin: true, bare: true }, // tela cheia, sem menu
  { re: /^\/app\/bloqueado\/?$/, page: lockedPage },
];

const isAgent = () => auth.user?.role === 'agent';
// Conta sem plano (teste acabou ou plano venceu): só ficam abertos planos, pagamento, perfil, senha e ajuda.
const LOCK_OPEN = /^\/app\/(configuracoes\/(assinatura|plano|perfil|seguranca)|checkout|ajuda|bloqueado)\/?$/;
const isLocked = () => !!auth.user?.locked && !auth.user?.is_super;

const state = { wa: { status: 'disconnected' }, unread: 0 };
const shell = document.getElementById('shell');
let view = document.getElementById('view');
let current = null; // { destroy?, onEvent? }

// O servidor avisou que a conta travou (ou destravou depois do pagamento): atualiza e redesenha.
export async function refreshAccess() {
  try {
    const { user, token } = await api('/auth/me');
    auth.save({ token: token || auth.token, user });
    paintUser();
  } catch {}
  render();
}
addEventListener('zayed:locked', () => {
  if (auth.user && !auth.user.locked) refreshAccess();
});

export function navigate(path, { replace = false } = {}) {
  if (path === appPath() + appSearch()) return;
  history[replace ? 'replaceState' : 'pushState']({}, '', url(path));
  render();
}

function navHtml(items) {
  const path = appPath().replace(/\/$/, '') || '/app';
  return items.filter((item) => !(item.admin && isAgent()) && !(item.super && !auth.user?.is_super) && !(isLocked() && !LOCK_OPEN.test(item.path) && item.path !== '/app/configuracoes')).map((item) => {
    // Fica marcado o item mais específico (Conexões, e não Configurações, em /app/configuracoes/conexoes).
    const hit = (p) => (p === '/app' ? path === '/app' : path === p || path.startsWith(`${p}/`));
    const best = [...MENU, ...ACCOUNT].filter((x) => hit(x.path)).sort((a, b) => b.path.length - a.path.length)[0];
    const active = best === item;
    const n = item.badge === 'unread' ? state.unread : 0;
    const count = n ? `<span class="count">${n > 99 ? '99+' : n}</span>` : '';
    const off = item.feature && !canUse(item.feature) ? `<span class="nav-lock" title="Não incluso no seu plano">${icon('lock')}</span>` : '';
    return `<a href="${item.path}" data-link class="${active ? 'active' : ''}" title="${item.label}">${icon(item.icon)}<span class="lbl">${item.label}</span>${count}${off}</a>`;
  }).join('');
}

function renderNav() {
  document.getElementById('nav').innerHTML = navHtml(MENU);
  document.getElementById('nav2').innerHTML = navHtml(ACCOUNT);
}

// ---------- menu recolhido ----------
const MINI_KEY = 'zayed_side_mini';
function applyMini(route) {
  const mini = route?.mini || localStorage.getItem(MINI_KEY) === '1';
  shell.classList.toggle('mini', mini);
  const t = document.getElementById('sideToggle');
  t.innerHTML = icon(mini ? 'chevRight' : 'chevLeft');
  t.title = mini ? 'Abrir o menu' : 'Recolher o menu';
}

// ---------- avisos no topo ----------
const DISMISS_KEY = 'zayed_alerts_closed';
const closedAlerts = () => JSON.parse(sessionStorage.getItem(DISMISS_KEY) || '[]');
let alertTimer;
let alertList = [];
// Os avisos se atualizam sozinhos (ex.: um pedido de parceria novo chega para o administrador).
setInterval(() => document.visibilityState === 'visible' && auth.token && refreshAlerts(), 60000);
function refreshAlerts() {
  clearTimeout(alertTimer);
  alertTimer = setTimeout(async () => {
    let list = [];
    try {
      list = await api('/alerts');
    } catch {}
    const closed = closedAlerts();
    alertList = list;
    document.getElementById('alerts').innerHTML = list.filter((a) => !closed.includes(a.id)).map((a) => `
      <div class="alert-bar ${a.level}" data-id="${esc(a.id)}">
        ${icon(a.icon || 'alert')}<span>${esc(a.text)}</span>
        ${(a.quick || []).map((q, i) => `<button class="btn btn-sm ${q.primary ? 'btn-primary' : ''}" data-quick="${i}">${esc(q.label)}</button>`).join('')}
        ${a.action ? `<a class="btn btn-sm ${a.quick ? 'btn-ghost' : ''}" href="${esc(a.href)}" data-link>${esc(a.action)}</a>` : ''}
        <button class="btn btn-sm btn-ghost btn-icon" data-close title="Fechar aviso">${icon('x')}</button>
      </div>`).join('');
  }, 300);
}

function render() {
  current?.destroy?.();
  current = null;
  shell.classList.remove('nav-open');
  closeMenus();

  const path = appPath();
  const moved = path.match(/^\/app\/(conexao|etiquetas|respostas|equipe|webhooks)\/?$/);
  if (moved) return navigate(`/app/configuracoes/${MOVED[moved[1]]}`, { replace: true });
  const route = ROUTES.find((r) => r.re.test(path));
  const home = isAgent() ? '/app/conversas' : '/app';
  if (isLocked() && !LOCK_OPEN.test(path)) return navigate(isAgent() ? '/app/bloqueado' : '/app/configuracoes/assinatura', { replace: true });
  if (!isLocked() && path.startsWith('/app/bloqueado')) return navigate(home, { replace: true });
  if (!route || (route.admin && isAgent()) || (route.super && !auth.user?.is_super)) return navigate(home, { replace: true });
  const params = path.match(route.re).slice(1);

  // Checkout abre sozinho na tela, sem o menu e os avisos do painel.
  shell.classList.toggle('bare', !!route.bare);
  renderNav();
  applyMini(route);
  if (!route.bare) refreshAlerts();
  // Área da tela nova a cada página: os cliques que a página anterior registrou nela não ficam acumulados
  // (sem isso, voltar a uma tela fazia um clique valer duas vezes).
  const fresh = view.cloneNode(false);
  view.replaceWith(fresh);
  view = fresh;
  view.scrollTop = 0;
  // Função fora do plano: mostra o aviso para mudar de plano no lugar da tela.
  if (route.feature && !canUse(route.feature)) {
    view.innerHTML = lockedFeature(route.feature);
    current = {};
    return;
  }
  current = route.page.mount(view, params, { navigate, state, refreshBadges, refreshAlerts }) || {};
  // Ao entrar no sistema: pop-up com a situação das entregas dos clientes que ainda não pagaram.
  if (!route.bare && !isLocked()) deliveryPopup(navigate);
}

// ---------- menus suspensos (empresa e usuário) ----------
function closeMenus() {
  document.querySelectorAll('.sidebar .dropdown').forEach((d) => (d.hidden = true));
  document.querySelectorAll('.company, .user-card').forEach((b) => b.classList.remove('open'));
}
function toggleMenu(btn, menu, html) {
  const open = menu.hidden;
  closeMenus();
  if (!open) return;
  menu.innerHTML = html();
  menu.hidden = false;
  btn.classList.add('open');
}

let badgeTimer;
function refreshBadges() {
  clearTimeout(badgeTimer);
  badgeTimer = setTimeout(async () => {
    try {
      const s = await api('/stats');
      state.unread = s.unread;
      state.wa = s.whatsapp;
      renderNav();
    } catch {}
  }, 250);
}

/** Cor do painel escolhida pela empresa (Configurações › Meu perfil › Tema do painel). */
export function applyColor(c) {
  const k = c && c !== 'padrao' ? c : '';
  if (k) document.documentElement.setAttribute('data-color', k); else document.documentElement.removeAttribute('data-color');
  localStorage.setItem('zayed_color', k);
}

function paintUser() {
  const user = auth.user || {};
  if (user.panel_color !== undefined) applyColor(user.panel_color);
  document.getElementById('userName').textContent = user.name || '';
  document.getElementById('userEmail').textContent = user.platform_label ? user.platform_label : user.role && user.role !== 'owner' ? `${user.role_label} · ${user.email}` : user.email || '';
  document.querySelector('.user-card')?.classList.toggle('is-admin', !!user.platform_label);
  document.getElementById('userAvatar').textContent = initials(user.name);
  document.getElementById('companyName').textContent = user.account_name || user.name || '';
}

function boot() {
  paintUser();
  document.getElementById('companyIco').innerHTML = icon('building');
  document.getElementById('companyChev').innerHTML = icon('chevDown');
  document.getElementById('userChev').innerHTML = icon('chevDown');
  document.getElementById('navOpen').innerHTML = icon('menu');
  document.getElementById('navOpen').onclick = () => shell.classList.toggle('nav-open');
  document.getElementById('sideToggle').onclick = () => {
    const mini = !shell.classList.contains('mini');
    localStorage.setItem(MINI_KEY, mini ? '1' : '0');
    shell.classList.toggle('mini', mini);
    applyMini({ mini });
  };

  const company = document.getElementById('company');
  company.onclick = (e) => {
    e.stopPropagation();
    const u = auth.user || {};
    const prods = u.products || [];
    const cur = prods.find((p) => p.id === u.product_id);
    toggleMenu(company, document.getElementById('companyMenu'), () => isAgent() || !prods.length ? `
      <div class="dd-item current">${icon('building')}<span>${esc(u.account_name || '')}</span>${icon('check', 'ok')}</div>` : `
      <div class="dd-label">Produtos</div>
      ${prods.map((p) => `<button class="dd-item ${p.id === u.product_id ? 'current' : ''}" data-product="${p.id}">${icon(p.main ? 'building' : 'bag')}<span>${esc(p.name)}</span>${p.id === u.product_id ? icon('check', 'ok') : ''}</button>`).join('')}
      <button class="dd-item dd-add" data-new-product>${icon('plus')}<span>Novo produto</span></button>
      <div class="dd-sep"></div><a class="dd-item" href="/app/configuracoes/perfil" data-link>${icon('edit')}<span>${cur && !cur.main ? 'Dados do produto' : 'Dados da empresa'}</span></a>
      <a class="dd-item" href="/app/configuracoes/equipe" data-link>${icon('headset')}<span>Equipe</span></a>
      ${cur && !cur.main ? `<button class="dd-item dd-danger" data-del-product="${cur.id}">${icon('trash')}<span>Excluir este produto</span></button>` : ''}`);
  };
  // Trocar de produto recarrega o painel inteiro: números, automações, conversas e pedidos passam a ser os dele.
  const openProduct = async (id) => {
    await api('/products/switch', { method: 'POST', body: { id } });
    const { user, token } = await api('/auth/me');
    auth.save({ token: token || auth.token, user });
    location.assign(url('/app'));
  };
  document.getElementById('companyMenu').addEventListener('click', async (e) => {
    const sw = e.target.closest('[data-product]');
    if (sw) {
      e.stopPropagation();
      closeMenus();
      if (Number(sw.dataset.product) === auth.user?.product_id) return;
      try { await openProduct(Number(sw.dataset.product)); } catch (err) { toast(err.message, 'error'); }
      return;
    }
    if (e.target.closest('[data-new-product]')) {
      e.stopPropagation();
      closeMenus();
      modal({
        title: 'Novo produto',
        body: `<p class="muted" style="margin-top:0">Cada produto tem o sistema inteiro só para ele: números de WhatsApp, automações, conversas, contatos, pedidos, atalhos e Atendente IA. O plano e os tokens são os da sua conta.</p>
          <div class="field"><label>Nome do produto</label><input class="input" name="name" maxlength="40" placeholder="Ex.: Varizes, Memória" autocomplete="off" /></div>`,
        confirm: 'Criar e abrir',
        onConfirm: async (f) => {
          await api('/products', { method: 'POST', body: { name: f.name.value } });
          const { user, token } = await api('/auth/me');
          auth.save({ token: token || auth.token, user });
          location.assign(url('/app'));
        },
      });
      return;
    }
    const del = e.target.closest('[data-del-product]');
    if (del) {
      e.stopPropagation();
      closeMenus();
      const p = (auth.user?.products || []).find((x) => x.id === Number(del.dataset.delProduct));
      if (!p) return;
      modal({
        title: 'Excluir produto',
        body: `<p style="margin-top:0">Isso apaga <b>tudo</b> do produto <b>${esc(p.name)}</b>: números conectados, automações, conversas, contatos, pedidos e arquivos. Não dá para desfazer.</p>
          <div class="field"><label>Digite o nome do produto para confirmar</label><input class="input" name="confirm" autocomplete="off" placeholder="${esc(p.name)}" data-noi18n /></div>`,
        confirm: 'Excluir para sempre',
        danger: true,
        onConfirm: async (f) => {
          await api(`/products/${p.id}`, { method: 'DELETE', body: { confirm: f.confirm.value } });
          const main = (auth.user?.products || []).find((x) => x.main);
          await openProduct(main.id);
        },
      });
    }
  });
  const userCard = document.getElementById('userCard');
  userCard.onclick = (e) => {
    e.stopPropagation();
    toggleMenu(userCard, document.getElementById('userMenu'), () => `
      <a class="dd-item" href="/app/configuracoes/perfil" data-link>${icon('user')}<span>Meu perfil</span></a>
      <a class="dd-item" href="/app/configuracoes/seguranca" data-link>${icon('shield')}<span>Segurança</span></a>
      <a class="dd-item" href="/app/configuracoes/dispositivos" data-link>${icon('laptop')}<span>Dispositivos</span></a>
      <div class="dd-sep"></div>
      <div class="dd-theme"><span>${icon('palette')} Tema</span><div>${[['dark', 'Escuro'], ['light', 'Claro'], ['auto', 'Auto']].map(([k, l]) => `<button type="button" data-theme-set="${k}" class="${(localStorage.getItem('zayed_theme') || 'dark') === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>
      <div class="dd-sep"></div>
      <button class="dd-item danger" data-logout>${icon('logout')}<span>Sair</span></button>`);
  };
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-logout]')) return auth.logout();
    const th = e.target.closest('[data-theme-set]');
    if (th) {
      // Tema escolhido no menu do usuário (vale para qualquer pessoa da equipe, neste navegador).
      const k = th.dataset.themeSet;
      localStorage.setItem('zayed_theme', k);
      document.documentElement.setAttribute('data-theme', k === 'auto' ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : k);
      th.parentElement.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === th));
      return;
    }
    if (!e.target.closest('.dropdown')) closeMenus();
  });
  document.getElementById('alerts').addEventListener('click', (e) => {
    const bar = e.target.closest('.alert-bar');
    const qb = e.target.closest('[data-quick]');
    if (bar && qb) {
      // Ação rápida do aviso (ex.: aprovar ou recusar um pedido de parceria)
      const q = alertList.find((a) => a.id === bar.dataset.id)?.quick?.[Number(qb.dataset.quick)];
      if (!q) return;
      (async () => {
        if (q.confirm && !(await confirmDialog(q.confirm, '', q.label))) return;
        qb.disabled = true;
        try {
          await api(q.path, { method: 'POST', body: q.body });
          toast(q.done || 'Feito.');
          bar.remove();
          refreshAlerts();
          if (location.href.includes('aba=parceiros')) render();
        } catch (er) {
          toast(er.message, 'error');
          qb.disabled = false;
        }
      })();
      return;
    }
    if (!bar || !e.target.closest('[data-close]')) return;
    // Avisos que o servidor guarda (ex.: movimentação de entrega): fechar marca como visto de vez.
    const dis = alertList.find((a) => a.id === bar.dataset.id)?.dismiss;
    if (dis) api(dis.path, { method: 'POST', body: dis.body }).catch(() => {});
    sessionStorage.setItem(DISMISS_KEY, JSON.stringify([...closedAlerts(), bar.dataset.id]));
    bar.remove();
  });
  window.addEventListener('zayed:user', paintUser);

  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[data-link]');
    if (!a || e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    navigate(a.getAttribute('href'));
  });
  window.addEventListener('popstate', render);

  // ---------- Transferência com aceite ----------
  // Quem recebe vê um popup (Aceitar / Recusar) com som; quem pediu vê um aviso piscando se for recusado.
  const xfer = { reqs: [], rejects: [], timer: null, title: document.title, blink: null, owed: false, audio: null };
  // Som gerado aqui mesmo (arquivo WAV na memória): três toques subindo, diferente do som de mensagem.
  function xferAudio() {
    if (xfer.audio) return xfer.audio;
    const rate = 22050, notes = [660, 880, 1100], len = 0.17, gap = 0.04;
    const n = Math.round(rate * (len + gap) * notes.length);
    const buf = new DataView(new ArrayBuffer(44 + n * 2));
    const str = (o, t) => [...t].forEach((ch, k) => buf.setUint8(o + k, ch.charCodeAt(0)));
    str(0, 'RIFF'); buf.setUint32(4, 36 + n * 2, true); str(8, 'WAVEfmt '); buf.setUint32(16, 16, true); buf.setUint16(20, 1, true); buf.setUint16(22, 1, true);
    buf.setUint32(24, rate, true); buf.setUint32(28, rate * 2, true); buf.setUint16(32, 2, true); buf.setUint16(34, 16, true); str(36, 'data'); buf.setUint32(40, n * 2, true);
    for (let k = 0; k < n; k++) {
      const t = k / rate, slot = Math.floor(t / (len + gap)), inT = t - slot * (len + gap);
      const f = notes[Math.min(slot, notes.length - 1)];
      const env = inT < len ? Math.min(1, inT / 0.01) * Math.exp(-inT * 9) : 0;
      buf.setInt16(44 + k * 2, Math.sin(2 * Math.PI * f * t) * env * 0.6 * 32767, true);
    }
    xfer.audio = new Audio(URL.createObjectURL(new Blob([buf], { type: 'audio/wav' })));
    return xfer.audio;
  }
  function xferSound() {
    const a = xferAudio();
    a.currentTime = 0;
    // Se o navegador ainda não deixa tocar (ninguém clicou na página), toca no primeiro clique ou tecla.
    a.play().then(() => (xfer.owed = false)).catch(() => (xfer.owed = true));
  }
  const payOwed = () => xfer.owed && (xfer.reqs.length || xfer.rejects.length) && xferSound();
  document.addEventListener('pointerdown', payOwed);
  document.addEventListener('keydown', payOwed);

  function blinkTitle() {
    clearInterval(xfer.blink);
    document.title = xfer.title;
    clearInterval(xfer.timer);
    if (!xfer.reqs.length && !xfer.rejects.length) return;
    let on = false;
    xfer.blink = setInterval(() => { on = !on; document.title = on ? '🔔 Transferência de contato' : xfer.title; }, 1000);
    // Enquanto o pedido não for respondido, o som repete a cada 20 s (até 5 vezes).
    let n = 0;
    xfer.timer = setInterval(() => (++n > 5 || !xfer.reqs.length ? clearInterval(xfer.timer) : xferSound()), 20000);
  }
  function drawXfer() {
    // Recusas: aviso piscando no topo para quem pediu.
    let box = document.getElementById('xferAlerts');
    if (!box) {
      box = Object.assign(document.createElement('div'), { id: 'xferAlerts', className: 'xfer-alerts' });
      document.getElementById('alerts').before(box);
    }
    box.innerHTML = xfer.rejects.map((e) => `
      <div class="xfer-bar" data-x="${e.id}">
        <span class="xfer-ico">${icon('alert')}</span>
        <div class="xfer-txt"><b>Transferência recusada.</b> ${esc(e.by_name || 'A pessoa')} recusou receber o contato <b>${esc(e.contact_name)}</b>. A conversa continua com você.${e.note ? `<i>Motivo: “${esc(e.note)}”</i>` : ''}</div>
        <button class="btn btn-sm btn-primary" data-xopen>Abrir conversa</button>
        <button class="btn btn-sm btn-ghost" data-xok>Ok</button>
      </div>`).join('');
    // Pedido: popup no meio da tela (um de cada vez; os outros esperam na fila).
    let pop = document.getElementById('xferPop');
    const e = xfer.reqs[0];
    if (!e) return pop?.remove(), blinkTitle();
    if (!pop || Number(pop.dataset.x) !== e.id) {
      pop?.remove();
      pop = Object.assign(document.createElement('div'), { id: 'xferPop', className: 'modal-back xfer-back' });
      pop.dataset.x = e.id;
      pop.innerHTML = `
        <div class="modal card xfer-modal" role="alertdialog" aria-labelledby="xferT">
          <div class="xfer-modal-ico">${icon('users')}</div>
          <h2 id="xferT">Transferência de contato</h2>
          <p><b>${esc(e.by_name || 'Alguém da equipe')}</b> quer transferir o contato <b>${esc(e.contact_name)}</b> para você.</p>
          ${e.note ? `<p class="xfer-note">Recado: “${esc(e.note)}”</p>` : ''}
          <p class="muted small">Se aceitar, a conversa vem para você com todo o histórico. Se recusar, ela continua com ${esc(e.by_name || 'quem pediu')}.</p>
          ${xfer.reqs.length > 1 ? `<p class="muted small">Mais ${xfer.reqs.length - 1} pedido(s) esperando.</p>` : ''}
          <div class="modal-actions">
            <button type="button" class="btn btn-ghost" data-xreject>Recusar</button>
            <button type="button" class="btn btn-primary" data-xaccept>Aceitar</button>
          </div>
        </div>`;
      document.body.append(pop);
      pop.querySelector('[data-xaccept]').focus();
    }
    blinkTitle();
  }
  function addXfer(e, sound = true) {
    const list = e.kind === 'transfer_req' ? xfer.reqs : xfer.rejects;
    if (list.some((x) => x.id === e.id)) return;
    list.push(e);
    drawXfer();
    if (sound) xferSound();
  }
  const dropXfer = (id) => {
    xfer.reqs = xfer.reqs.filter((x) => x.id !== id);
    xfer.rejects = xfer.rejects.filter((x) => x.id !== id);
    drawXfer();
  };
  const openChat = (cid) => {
    history.pushState({}, '', url(`/app/conversas/${cid}`));
    dispatchEvent(new PopStateEvent('popstate'));
  };
  document.addEventListener('click', async (ev) => {
    const pop = ev.target.closest('#xferPop');
    if (pop) {
      const id = Number(pop.dataset.x);
      const e = xfer.reqs.find((x) => x.id === id);
      const acc = ev.target.closest('[data-xaccept]'), rej = ev.target.closest('[data-xreject]');
      if (!e || (!acc && !rej)) return;
      pop.querySelectorAll('button').forEach((b) => (b.disabled = true));
      try {
        if (acc) {
          await api(`/transfers/${id}/accept`, { method: 'POST' });
          dropXfer(id);
          toast(`Contato ${e.contact_name} aceito. A conversa agora é sua.`);
          openChat(e.contact_id);
        } else {
          await api(`/transfers/${id}/reject`, { method: 'POST' });
          dropXfer(id);
          toast('Transferência recusada.');
        }
      } catch (err) {
        toast(err.message, 'error');
        dropXfer(id);
      }
      return;
    }
    const bar = ev.target.closest('.xfer-bar');
    if (!bar) return;
    const id = Number(bar.dataset.x);
    const e = xfer.rejects.find((x) => x.id === id);
    if (!e || (!ev.target.closest('[data-xopen]') && !ev.target.closest('[data-xok]'))) return;
    dropXfer(id);
    api(`/transfers/${id}/seen`, { method: 'POST' }).catch(() => {});
    if (ev.target.closest('[data-xopen]')) openChat(e.contact_id);
  });
  // Busca os pedidos ao abrir e a cada 5 s (no servidor com ponte PHP os avisos em tempo real podem não chegar).
  let firstXfer = true;
  const pollXfer = () => api('/transfers/pending').then((list) => {
    const ids = new Set(list.map((e) => e.id));
    // Respondidos ou cancelados em outro lugar: some daqui.
    for (const x of [...xfer.reqs, ...xfer.rejects]) if (!ids.has(x.id)) dropXfer(x.id);
    const fresh = list.filter((e) => !xfer.reqs.some((x) => x.id === e.id) && !xfer.rejects.some((x) => x.id === e.id));
    fresh.forEach((e) => addXfer(e, false));
    if (fresh.length) xferSound();
    firstXfer = false;
  }).catch(() => {});
  pollXfer();
  setInterval(pollXfer, 4000);
  // Voltou para a aba (ou desbloqueou o celular): confere na hora, sem esperar.
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && pollXfer());
  addEventListener('focus', pollXfer);
  addEventListener('online', pollXfer);

  // ---------- Versão nova publicada: o painel se atualiza sozinho ----------
  // Sem isso, uma aba aberta antes da atualização do servidor continua com o código antigo até alguém recarregar.
  const myVersion = new URL(import.meta.url).searchParams.get('v');
  async function checkVersion() {
    try {
      const html = await (await fetch(`${window.ZBASE || ''}/app.html?check=${Date.now()}`, { cache: 'no-store' })).text();
      const live = html.match(/js\/app\.js\?v=(\d+)/)?.[1];
      if (!live || !myVersion || live === myVersion) return;
      // Só recarrega sozinho quando ninguém está digitando nem com um popup aberto.
      const busy = document.querySelector('.modal-back') || (document.activeElement && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName) && document.activeElement.value);
      if (!busy) return location.reload();
      if (!document.getElementById('newVer')) {
        const bar = Object.assign(document.createElement('div'), { id: 'newVer', className: 'alert-bar' });
        bar.innerHTML = `${icon('refresh')}<span style="flex:1">Saiu uma versão nova do Zayed AI.</span><button class="btn btn-sm btn-primary" onclick="location.reload()">Atualizar agora</button>`;
        document.getElementById('alerts').before(bar);
      }
    } catch {}
  }
  if (myVersion) {
    setInterval(checkVersion, 60000);
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && checkVersion());
  }

  connectEvents({
    contact_event: (d) => {
      const e = d.event;
      if (e?.kind !== 'transfer_req') current?.onEvent?.('contact_event', d);
      const me = auth.user?.id;
      // Pedido para mim (popup) ou recusa de um pedido meu (aviso piscando).
      if ((e?.kind === 'transfer_req' || e?.kind === 'transfer_reject') && e.to_user === me && !e.seen) addXfer(e);
      // Meu pedido foi aceito.
      if (e?.kind === 'transfer' && e.by_user === me && e.to_user && e.to_user !== me) toast(`${e.to_name || 'A pessoa'} aceitou o contato ${e.contact_name}.`);
    },
    // Pedido respondido ou cancelado em outro lugar: fecha o popup.
    transfer_done: (d) => dropXfer(d.id),
    message: (d) => {
      current?.onEvent?.('message', d);
      if (d.message.direction === 'in' && !d.contact.is_test) refreshBadges();
    },
    contact: (d) => current?.onEvent?.('contact', d),
    presence: (d) => current?.onEvent?.('presence', d),
    ack: (d) => current?.onEvent?.('ack', d),
    message_update: (d) => current?.onEvent?.('message_update', d),
    order: (d) => current?.onEvent?.('order', d),
    // Nova movimentação de uma entrega (Correios): aviso rápido em qualquer tela e na barra de avisos.
    tracking: (d) => {
      current?.onEvent?.('tracking', d);
      if (d.notify) toast(`📦 ${d.customer}: ${d.label || 'nova movimentação'}${d.event?.place ? ` · ${d.event.place}` : ''}`, d.status === 'issue' ? 'error' : 'ok');
      refreshAlerts();
    },
    webhook: (d) => current?.onEvent?.('webhook', d),
    ai: (d) => {
      current?.onEvent?.('ai', d);
      // Avisa em qualquer tela quando a IA termina de ler as conversas.
      if (d.job?.step === 'done' && !/\/ia$/.test(location.pathname + location.hash.split('?')[0])) {
        toast(`🤖 A IA terminou de ler ${d.job.chats ? `${d.job.chats} ${d.job.chats === 1 ? 'conversa' : 'conversas'}` : 'as conversas'}${d.job.flow?.created ? ' e criou um fluxo na Automação' : ''}. Abra o Atendente IA para ver o que ela aprendeu e testar.`);
      }
    },
    // A IA não soube responder um cliente: avisa quem estiver em qualquer tela.
    ai_question: (d) => {
      current?.onEvent?.('ai_question', d);
      if (d.question?.status === 'open' && !location.pathname.endsWith('/ia')) toast(`🤖 A IA tem uma dúvida: ${d.question.question}`);
    },
    wa: (d) => {
      state.wa = d;
      refreshAlerts();
      current?.onEvent?.('wa', d);
    },
  });

  // Atualiza os dados do acesso (papel pode ter mudado); se mudou, redesenha o menu.
  api('/auth/me')
    .then(({ user, token }) => {
      const changed = user.role !== auth.user?.role || !!user.is_super !== !!auth.user?.is_super || user.platform_label !== auth.user?.platform_label || !!user.locked !== !!auth.user?.locked;
      auth.save({ token: token || auth.token, user });
      paintUser();
      if (changed) render();
    })
    .catch(() => {});
  refreshBadges();
  render();
  // Tour guiado: sozinho no primeiro acesso, e quando alguém pede (botão na Ajuda).
  addEventListener('zayed:tour', () => startTour(navigate));
  if (!tourSeen() && !isLocked() && !shell.classList.contains('bare')) setTimeout(() => startTour(navigate), 900);
}

boot();

// Tema automático: acompanha quando o computador/celular troca entre claro e escuro.
matchMedia('(prefers-color-scheme: light)').addEventListener('change', (e) => {
  if (localStorage.getItem('zayed_theme') === 'auto') document.documentElement.setAttribute('data-theme', e.matches ? 'light' : 'dark');
});
