// Página de apresentação do Zayed AI: ícones, animações ao rolar, demonstração do chat e planos reais do sistema.
import { apiUrl, auth } from './api.js?v=202612121849';
import { icon, esc } from './ui.js?v=202612121849';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

// Rede da abertura: o Zayed AI no centro, ligado a tudo o que quem vende no x1 precisa acompanhar.
(function heroNet() {
  const box = $('#heroNet');
  if (!box) return;
  const N = [
    { x: -470, y: -175, ico: 'whatsapp', t: 'Conversas no WhatsApp' },
    { x: -560, y: 40, ico: 'facebook', t: 'Campanhas do Meta Ads' },
    { x: -455, y: 235, ico: 'money', t: 'Custo por conversa' },
    { x: -215, y: 330, ico: 'tag', t: 'Leads qualificados' },
    { x: 215, y: 330, ico: 'bag', t: 'Vendas e Pix' },
    { x: 455, y: 235, ico: 'trend', t: 'Criativo escalando' },
    { x: 560, y: 40, ico: 'flow', t: 'Automações' },
    { x: 470, y: -175, ico: 'mic', t: 'Áudio com voz IA' },
  ];
  // Ligações: cada ponto ao centro e aos vizinhos (WhatsApp → anúncio → custo → lead → venda…).
  const links = N.map((n) => [n, { x: 0, y: 0 }]).concat(N.slice(0, -1).map((n, i) => [n, N[i + 1]]));
  const path = ([a, b]) => {
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2 - (b.x === 0 && b.y === 0 ? 0 : 40);
    return `M${a.x} ${a.y} Q${mx} ${my} ${b.x} ${b.y}`;
  };
  const svg = `<svg class="net-svg" viewBox="-640 -400 1280 800" preserveAspectRatio="xMidYMid slice">
    <defs><linearGradient id="netG" x1="0" x2="1"><stop offset="0" stop-color="#38bdf8" stop-opacity=".05"/><stop offset=".5" stop-color="#60a5fa" stop-opacity=".55"/><stop offset="1" stop-color="#38bdf8" stop-opacity=".05"/></linearGradient>
      <radialGradient id="netDotG"><stop offset="0" stop-color="#fff"/><stop offset=".4" stop-color="#4ade80"/><stop offset="1" stop-color="#25d366" stop-opacity="0"/></radialGradient><radialGradient id="netDot"><stop offset="0" stop-color="#fff"/><stop offset=".4" stop-color="#7dd3fc"/><stop offset="1" stop-color="#3b82f6" stop-opacity="0"/></radialGradient></defs>
    ${links.map((l, i) => `<path id="nl${i}" d="${path(l)}" class="net-line ${i < N.length ? 'spoke' : 'chain'} ${i % 2 ? 'b' : 'g'}"/>`).join('')}
    ${links.map((l, i) => `<circle r="${i < N.length ? 6 : 5}" fill="url(#${i % 2 ? 'netDot' : 'netDotG'})" class="net-pulse ${i % 2 ? 'b' : 'g'}"><animateMotion dur="${(3.2 + (i % 4) * 0.7).toFixed(1)}s" begin="${(i * 0.45).toFixed(2)}s" repeatCount="indefinite" ${i < N.length ? 'keyPoints="1;0" keyTimes="0;1" calcMode="linear"' : ''}><mpath href="#nl${i}"/></animateMotion></circle>`).join('')}
  </svg>`;
  box.innerHTML = `${svg}<div class="net-core"><img src="img/logo-mark.svg" alt="" /></div>
    ${N.map((n, i) => `<div class="net-node ${i % 2 ? 'b' : 'g'}" style="--x:${n.x}px;--y:${n.y}px;--d:${-i * 0.9}s"><span class="net-ico">${icon(n.ico)}</span><small>${esc(n.t)}</small></div>`).join('')}`;
})();

// Ícones
for (const el of $$('[data-ico]')) el.innerHTML = icon(el.dataset.ico);
$('#year').textContent = new Date().getFullYear();

// Já tem conta aberta neste navegador: o botão vira "Abrir painel".
if (auth.token) {
  for (const a of $$('[data-login]')) { a.textContent = 'Abrir painel'; a.href = 'app.html'; }
}
// Endereço do painel na instalação com arquivos .html (/zayed-app/) ou no Node (/app).
if (!window.ZHASH) {
  for (const a of $$('a[href^="login.html"], a[href="app.html"]')) a.href = a.getAttribute('href').replace('login.html', 'login').replace('app.html', 'app');
}

// Menu do celular
const nav = $('#nav');
$('#navMenu').onclick = () => nav.classList.toggle('open');
$('#navLinks').onclick = (e) => e.target.closest('a') && nav.classList.remove('open');
addEventListener('scroll', () => nav.classList.toggle('scrolled', scrollY > 30), { passive: true });

// Aparecer ao rolar
const io = new IntersectionObserver((list) => list.forEach((x) => x.isIntersecting && (x.target.classList.add('in'), io.unobserve(x.target))), { threshold: 0.12 });
$$('.reveal').forEach((el) => io.observe(el));

// Ondas dos áudios de exemplo
for (const id of ['wave1', 'wave2']) {
  $('#' + id).innerHTML = Array.from({ length: 34 }, (_, i) => `<i style="height:${20 + Math.round(Math.abs(Math.sin(i * 1.7 + id.length)) * 70)}%"></i>`).join('');
}

// ---------- demonstração do chat ----------
const SCRIPT = {
  ola: [
    ['in', 'Oi! Vi o anúncio de vocês, ainda tem disponível? 😊'],
    ['out', 'Oi, Mariana! Tem sim 🙌 Eu sou o assistente da loja e te ajudo agora mesmo.'],
    ['out', 'Escolha uma opção:\n1 · Ver catálogo\n2 · Preços e formas de pagamento\n3 · Falar com uma vendedora'],
  ],
  catalogo: [
    ['in', '1'],
    ['out', 'Perfeito! Aqui está o nosso catálogo atualizado 👇'],
    ['file', 'catalogo-2026.pdf · 2,4 MB'],
  ],
  audio: [
    ['in', 'Pode me explicar como funciona a entrega?'],
    ['audio', '0:12'],
    ['out', 'Mandei um áudio rapidinho explicando 😉'],
  ],
  preco: [
    ['in', '2'],
    ['out', 'O kit sai por R$ 149,90 no Pix ou em até 3x sem juros no cartão. Frete grátis hoje!'],
  ],
  fechar: [
    ['in', 'Quero fechar!'],
    ['out', 'Que ótimo! 🎉 Vou te passar para a Júlia finalizar o pedido com você.'],
    ['note', 'Etiqueta "Quer comprar" adicionada · conversa enviada para a equipe'],
  ],
};
const chat = $('#chat');
let busy = Promise.resolve();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function bubble([kind, text]) {
  const d = document.createElement('div');
  if (kind === 'note') { d.className = 'ph-note'; d.textContent = text; }
  else if (kind === 'file') { d.className = 'ph-msg out file'; d.innerHTML = `${icon('file')}<span>${esc(text)}</span>`; }
  else if (kind === 'audio') { d.className = 'ph-msg out audio'; d.innerHTML = `${icon('play')}<span class="mini-wave">${'<i></i>'.repeat(18)}</span><small>${esc(text)}</small>`; }
  else { d.className = `ph-msg ${kind}`; d.textContent = text; }
  chat.appendChild(d);
  chat.scrollTop = chat.scrollHeight;
}
function play(step) {
  busy = busy.then(async () => {
    for (const m of SCRIPT[step]) {
      if (m[0] !== 'in') {
        $('#phStatus').textContent = m[0] === 'audio' ? 'gravando áudio…' : 'digitando…';
        await wait(m[0] === 'note' ? 300 : 900);
      }
      $('#phStatus').textContent = 'online';
      bubble(m);
      await wait(350);
    }
  });
}
$('#chips').onclick = (e) => {
  const b = e.target.closest('[data-step]');
  if (!b) return;
  $$('#chips button').forEach((x) => x.classList.toggle('on', x === b));
  play(b.dataset.step);
};
// Começa sozinho quando a demonstração aparece na tela
new IntersectionObserver((list, obs) => { if (list[0].isIntersecting) { play('ola'); obs.disconnect(); } }, { threshold: 0.4 }).observe($('.phone'));

// ---------- planos (vêm do próprio sistema) ----------
let data = null;
let cycle = 'm';
const brl = (c) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
function drawPlans() {
  const box = $('#plans');
  if (!data?.plans?.length) { box.innerHTML = '<div class="plans-wait">Os planos aparecem aqui em breve.</div>'; return; }
  const L = data.labels || {};
  box.innerHTML = data.plans.map((p) => {
    const annual = cycle === 'a' && p.annual_price_cents;
    const price = annual ? Math.round(p.annual_price_cents / 12) : p.price_cents;
    const per = p.days === 30 || annual ? '/mês' : ` / ${p.days} dias`;
    const feats = [
      `${p.max_connections} ${p.max_connections === 1 ? 'número de WhatsApp' : 'números de WhatsApp'}`,
      `${p.max_members} ${p.max_members === 1 ? 'atendente' : 'atendentes'}`,
      ...(p.monthly_tokens ? [`${p.monthly_tokens.toLocaleString('pt-BR')} tokens de voz por mês`] : []),
    ].map((t) => [true, t]);
    for (const [k, l] of Object.entries(L)) {
      const on = p.allows?.[k] !== false && (!['ai_voice', 'voice_clone'].includes(k) || p.voice);
      feats.push([on, k === 'voice_clone' && on && p.max_voices ? `${l} (até ${p.max_voices})` : l]);
    }
    return `<article class="plan ${p.featured ? 'hot' : ''} reveal in">
      ${p.featured ? '<span class="plan-badge">Mais escolhido</span>' : ''}
      <h3>${esc(p.name)}</h3>
      <p class="plan-desc">${esc(p.description || '')}</p>
      <div class="plan-price"><b>${brl(price)}</b><span>${per}</span></div>
      <div class="plan-sub">${annual ? `${brl(p.annual_price_cents)} cobrados por ano${p.annual_save ? ` · economia de ${p.annual_save}%` : ''}` : '&nbsp;'}</div>
      <a class="${p.featured ? 'btn-main' : 'btn-line'} plan-btn" href="${window.ZHASH ? 'login.html' : 'login'}?modo=cadastro">Começar teste grátis</a>
      <ul class="plan-feats">${feats.map(([on, t]) => `<li class="${on ? '' : 'off'}">${icon(on ? 'check' : 'x')}<span>${esc(t)}</span></li>`).join('')}</ul>
    </article>`;
  }).join('');
}
fetch(apiUrl('/api/public/billing/plans'))
  .then((r) => (r.ok ? r.json() : Promise.reject()))
  .then((d) => {
    data = d;
    if (d.trial_hours) {
      const t = d.trial_hours % 24 ? `${d.trial_hours} horas` : `${d.trial_hours / 24} ${d.trial_hours === 24 ? 'dia' : 'dias'}`;
      $('#trialNote').textContent = `${t} grátis · sem cartão de crédito · cancele quando quiser`;
      $('#planSub').textContent = `Teste tudo por ${t} sem pagar nada. Depois, escolha o plano ideal.`;
    }
    const save = Math.max(0, ...d.plans.map((p) => p.annual_save || 0));
    if (d.plans.some((p) => p.annual_price_cents)) {
      $('#billToggle').hidden = false;
      $('#saveTag').textContent = save ? `até ${save}% off` : '';
    }
    drawPlans();
  })
  .catch(() => { data = null; drawPlans(); });
$('#billToggle').onclick = (e) => {
  const b = e.target.closest('[data-cycle]');
  if (!b) return;
  cycle = b.dataset.cycle;
  $$('#billToggle button').forEach((x) => x.classList.toggle('on', x === b));
  drawPlans();
};

// ---------- extensão no WhatsApp Web: demonstração que roda sozinha ----------
(function extDemo() {
  const box = $('#xw');
  if (!box) return;
  const CHATS = [
    ['Fernanda Rocha', 'Quanto fica o kit?', '#22c55e', '#0ea5e9', 2],
    ['Bruno Tavares', 'Fechado, pode mandar o Pix', '#f59e0b', '#ef4444', 0],
    ['Ateliê da Bia', 'Chegou certinho, obrigada!', '#a78bfa', '#ec4899', 0],
    ['Diego Martins', 'Tem no tamanho M?', '#38bdf8', '#6366f1', 1],
    ['Camila Prado', 'Vou ver com meu marido', '#34d399', '#14b8a6', 0],
    ['Rafael Nunes', 'Qual o prazo de entrega?', '#fb923c', '#f43f5e', 0],
  ];
  $('#xwList').innerHTML = `<div class="xw-l-title">Conversas</div><div class="xw-search">Pesquisar</div>` + CHATS.map(([n, m, c1, c2, u], i) =>
    `<div class="xw-li ${i ? '' : 'on'}"><span class="xw-av" style="--c1:${c1};--c2:${c2}">${n[0]}</span><div><b>${esc(n)}</b><small>${esc(m)}</small></div>${u ? `<em>${u}</em>` : ''}</div>`).join('');
  const STEPS = [
    { k: 'ola', ico: 'message', kind: 'Texto', t: 'Boas-vindas', tag: 'Novo contato',
      ask: 'Oi! Vi o anúncio do kit, ainda tem? 😊', send: ['text', 'Oi, Fernanda! Tem sim 🙌 Separei as fotos pra você ver as cores.'] },
    { k: 'img', ico: 'image', kind: 'Imagem', t: 'Fotos do produto', tag: 'Interessada',
      send: ['img', 'Kit completo · 3 cores'], ask: 'Que lindo! Funciona mesmo?' },
    { k: 'audio', ico: 'mic', kind: 'Áudio', t: 'Áudio de venda', tag: 'Interessada',
      send: ['audio', '0:24'], ask: 'Gostei! Quanto fica?' },
    { k: 'pdf', ico: 'file', kind: 'PDF', t: 'Tabela de preços', tag: 'Negociando',
      send: ['pdf', 'tabela-precos.pdf'], ask: 'Vou querer o kit com frete grátis 🙏' },
    { k: 'pix', ico: 'money', kind: 'Pix', t: 'Fechamento com Pix', tag: 'Comprou',
      send: ['pix', 'R$ 149,90'], ask: null },
  ];
  $('#xwSteps').innerHTML = STEPS.map((x, i) => `<button type="button" class="xw-step" data-k="${x.k}" tabindex="-1"><span class="xw-n">${i + 1}</span><span class="xw-si">${icon(x.ico)}</span><span class="xw-st"><b>${esc(x.t)}</b><small>${esc(x.kind)}</small></span><span class="xw-state"></span></button>`).join('');
  const msgs = $('#xwMsgs'), cur = $('#xwCursor'), status = $('#xwStatus'), tag = $('#xwTag');
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const add = (html, cls) => {
    const d = document.createElement('div');
    d.className = `xw-m ${cls}`;
    d.innerHTML = html;
    msgs.appendChild(d);
    msgs.scrollTo({ top: msgs.scrollHeight, behavior: 'smooth' });
    return d;
  };
  const hhmm = () => new Date().toTimeString().slice(0, 5);
  const ticks = '<i class="xw-tk">✓✓</i>';
  function outMsg([kind, v]) {
    if (kind === 'text') return add(`<p>${esc(v)}</p><time>${hhmm()} ${ticks}</time>`, 'out');
    if (kind === 'img') return add(`<div class="xw-img"><span></span><span></span><span></span></div><p>${esc(v)}</p><time>${hhmm()} ${ticks}</time>`, 'out media');
    if (kind === 'audio') {
      const d = add(`<div class="xw-aud"><span class="xw-play">${icon('play')}</span><span class="xw-wave">${Array.from({ length: 28 }, (_, i) => `<i style="height:${25 + Math.round(Math.abs(Math.sin(i * 1.3)) * 70)}%;animation-delay:${(i * 0.08).toFixed(2)}s"></i>`).join('')}</span><img src="img/logo-mark.svg" alt="" /></div><time>${v} · ${hhmm()} ${ticks}</time>`, 'out');
      setTimeout(() => d.classList.add('playing'), 500);
      return d;
    }
    if (kind === 'pdf') return add(`<div class="xw-doc"><span>PDF</span><div><b>${esc(v)}</b><small>1 página · 180 KB</small></div></div><time>${hhmm()} ${ticks}</time>`, 'out');
    return add(`<div class="xw-pix"><b>Pagamento via Pix</b><span>${esc(v)}</span><small>Copie o código ou leia o QR Code</small><em>Copiar código Pix</em></div><time>${hhmm()} ${ticks}</time>`, 'out');
  }
  // Move o cursor até um elemento (coordenadas dentro da janela).
  function moveTo(el) {
    const a = box.querySelector('.xw-body').getBoundingClientRect(), b = el.getBoundingClientRect();
    cur.style.transform = `translate(${b.left - a.left + b.width * 0.55}px, ${b.top - a.top + b.height * 0.55}px)`;
  }
  async function loop() {
    for (;;) {
      msgs.innerHTML = '<div class="xw-day">Hoje</div>';
      box.querySelectorAll('.xw-step').forEach((b) => (b.className = 'xw-step'));
      tag.textContent = 'Novo contato';
      tag.className = 'xw-tag';
      $('#xwSales').textContent = 'R$ 0,00';
      cur.classList.remove('click');
      add(`<p>${esc(STEPS[0].ask)}</p><time>${hhmm()}</time>`, 'in');
      await wait(1200);
      for (const [i, st] of STEPS.entries()) {
        const btn = box.querySelector(`[data-k="${st.k}"]`);
        moveTo(btn);
        await wait(900);
        cur.classList.add('click');
        btn.classList.add('on');
        btn.querySelector('.xw-state').textContent = 'enviando';
        await wait(250);
        cur.classList.remove('click');
        status.textContent = st.send[0] === 'audio' ? 'gravando áudio…' : 'digitando…';
        await wait(st.send[0] === 'audio' ? 1100 : 700);
        outMsg(st.send);
        status.textContent = 'online';
        btn.classList.replace('on', 'done');
        btn.querySelector('.xw-state').textContent = '✓';
        if (st.tag !== tag.textContent) { tag.textContent = st.tag; tag.className = `xw-tag s${i}`; }
        const next = i === 0 ? STEPS[0] : st;
        if (i > 0 && next.ask) {
          await wait(st.send[0] === 'audio' ? 2200 : 1300);
          status.textContent = 'digitando…';
          await wait(900);
          status.textContent = 'online';
          add(`<p>${esc(next.ask)}</p><time>${hhmm()}</time>`, 'in');
        }
        await wait(900);
      }
      await wait(600);
      add('<p>Paguei! Já mandei o comprovante ✅</p>', 'in');
      await wait(700);
      $('#xwSales').textContent = 'R$ 149,90';
      $('#xwFoot').classList.add('pop');
      add(`${icon('check')} Venda de R$ 149,90 registrada · etiqueta "Comprou"`, 'note');
      await wait(900);
      $('#xwFoot').classList.remove('pop');
      await wait(3500);
    }
  }
  // Só começa quando a janela aparece na tela.
  let started = false;
  new IntersectionObserver((e, o) => {
    if (e[0].isIntersecting && !started) { started = true; o.disconnect(); loop(); }
  }, { threshold: 0.3 }).observe(box);
})();
