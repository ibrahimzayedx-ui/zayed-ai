// Painel: navegação entre telas, menu lateral e eventos em tempo real.
import { api, auth, connectEvents, url, appPath, appSearch } from './api.js?v=202612121954';
import { icon, initials, esc, toast, confirmDialog } from './ui.js?v=202612121954';
import { canUse, lockedFeature } from './plan.js?v=202612121954';
import overview from './pages/overview.js?v=202612121954';
import chats from './pages/chats.js?v=202612121954';
import contacts from './pages/contacts.js?v=202612121954';
import flows from './pages/flows.js?v=202612121954';
import editor from './pages/editor.js?v=202612121954';
import flowDefaults from './pages/flowDefaults.js?v=202612121954';
import metrics from './pages/metrics.js?v=202612121954';
import orders from './pages/orders.js?v=202612121954';
import config from './pages/config.js?v=202612121954';
import referral from './pages/referral.js?v=202612121954';
import news from './pages/news.js?v=202612121954';
import help from './pages/help.js?v=202612121954';
import admin from './pages/admin.js?v=202612121954';
import { checkout, lockedPage } from './pages/billing.js?v=202612121954';

// admin: só para o dono e administradores (atendentes veem o chat, os contatos e parte das configurações).
const MENU = [
  { path: '/app', label: 'Visão geral', icon: 'trend', admin: true },
  { path: '/app/automacoes', label: 'Automações', icon: 'flow', admin: true, feature: 'flows' },
  { path: '/app/conversas', label: 'Chat ao vivo', icon: 'chat', badge: 'unread' },
  { path: '/app/contatos', label: 'Contatos', icon: 'contact' },
  { path: '/app/configuracoes/conexoes', label: 'Conexões', icon: 'wifi', admin: true },
  { path: '/app/metricas', label: 'Métricas', icon: 'chart', admin: true },
  { path: '/app/pedidos', label: 'Pedidos', icon: 'bag', admin: true },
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
const view = document.getElementById('view');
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
  view.innerHTML = '';
  view.scrollTop = 0;
  // Função fora do plano: mostra o aviso para mudar de plano no lugar da tela.
  if (route.feature && !canUse(route.feature)) {
    view.innerHTML = lockedFeature(route.feature);
    current = {};
    return;
  }
  current = route.page.mount(view, params, { navigate, state, refreshBadges, refreshAlerts }) || {};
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

function paintUser() {
  const user = auth.user || {};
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
    toggleMenu(company, document.getElementById('companyMenu'), () => `
      <div class="dd-item current">${icon('building')}<span>${esc(auth.user?.account_name || '')}</span>${icon('check', 'ok')}</div>
      ${isAgent() ? '' : `<div class="dd-sep"></div><a class="dd-item" href="/app/configuracoes/perfil" data-link>${icon('edit')}<span>Dados da empresa</span></a>
      <a class="dd-item" href="/app/configuracoes/equipe" data-link>${icon('headset')}<span>Equipe</span></a>`}`);
  };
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

  // ---------- Aviso de transferência: quem recebe a conversa ouve um som e vê um aviso piscando ----------
  const xfer = { list: [], actx: null, timer: null, title: document.title, blink: null };
  document.addEventListener('pointerdown', () => { try { xfer.actx ||= new AudioContext(); xfer.actx.resume?.(); } catch {} }, { once: true });
  function xferSound() {
    // Três toques curtos e subindo, diferente do som de mensagem nova.
    try {
      const a = (xfer.actx ||= new AudioContext());
      if (a.state === 'suspended') a.resume?.();
      [660, 880, 1100].forEach((f, i) => {
        const t = a.currentTime + 0.05 + i * 0.18;
        const o = a.createOscillator();
        const g = a.createGain();
        o.type = 'triangle';
        o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.3, t + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
        o.connect(g).connect(a.destination);
        o.start(t);
        o.stop(t + 0.2);
      });
    } catch {}
  }
  function drawXfer() {
    let box = document.getElementById('xferAlerts');
    if (!box) {
      box = Object.assign(document.createElement('div'), { id: 'xferAlerts', className: 'xfer-alerts' });
      document.getElementById('alerts').before(box);
    }
    box.innerHTML = xfer.list.map((e) => `
      <div class="xfer-bar" data-x="${e.id}">
        <span class="xfer-ico">${icon('alert')}</span>
        <div class="xfer-txt"><b>Atenção: você recebeu um contato.</b> ${esc(e.by_name || 'Alguém da equipe')} transferiu o contato <b>${esc(e.contact_name)}</b> para você.${e.note ? `<i>Recado: “${esc(e.note)}”</i>` : ''}</div>
        <button class="btn btn-sm btn-primary" data-xopen>Abrir conversa</button>
        <button class="btn btn-sm btn-ghost" data-xok title="Já vi">Ok</button>
      </div>`).join('');
    // Título da aba piscando enquanto houver aviso.
    clearInterval(xfer.blink);
    document.title = xfer.title;
    if (xfer.list.length) {
      let on = false;
      xfer.blink = setInterval(() => { on = !on; document.title = on ? '🔔 Contato transferido para você' : xfer.title; }, 1000);
    }
    // Enquanto ninguém olhar, o som repete a cada 30 s (até 3 vezes).
    clearInterval(xfer.timer);
    if (xfer.list.length) {
      let n = 0;
      xfer.timer = setInterval(() => (++n > 3 ? clearInterval(xfer.timer) : xferSound()), 30000);
    }
  }
  function addXfer(e, sound = true) {
    if (xfer.list.some((x) => x.id === e.id)) return;
    xfer.list.unshift(e);
    drawXfer();
    if (sound) xferSound();
  }
  async function seenXfer(id) {
    xfer.list = xfer.list.filter((x) => x.id !== id);
    drawXfer();
    await api(`/transfers/${id}/seen`, { method: 'POST' }).catch(() => {});
  }
  document.addEventListener('click', (e) => {
    const bar = e.target.closest('.xfer-bar');
    if (!bar) return;
    const id = Number(bar.dataset.x);
    const ev = xfer.list.find((x) => x.id === id);
    if (e.target.closest('[data-xopen]') && ev) {
      seenXfer(id);
      history.pushState({}, '', url(`/app/conversas/${ev.contact_id}`));
      dispatchEvent(new PopStateEvent('popstate'));
    } else if (e.target.closest('[data-xok]')) seenXfer(id);
  });
  api('/transfers/pending').then((list) => list.reverse().forEach((e) => addXfer(e, false))).then(() => xfer.list.length && xferSound()).catch(() => {});

  connectEvents({
    contact_event: (d) => {
      current?.onEvent?.('contact_event', d);
      const e = d.event;
      if (e?.kind === 'transfer' && e.to_user && e.to_user === auth.user?.id && e.by_user !== auth.user?.id && !e.seen) addXfer(e);
    },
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
}

boot();

// Tema automático: acompanha quando o computador/celular troca entre claro e escuro.
matchMedia('(prefers-color-scheme: light)').addEventListener('change', (e) => {
  if (localStorage.getItem('zayed_theme') === 'auto') document.documentElement.setAttribute('data-theme', e.matches ? 'light' : 'dark');
});
