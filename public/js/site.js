// Página de apresentação do Zayed AI: ícones, animações ao rolar, demonstração do chat e planos reais do sistema.
import { apiUrl, auth } from './api.js?v=202612111728';
import { icon, esc } from './ui.js?v=202612111728';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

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
