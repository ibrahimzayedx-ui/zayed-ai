// Meu plano, Assinatura, Créditos (tokens de voz) e o checkout com Pix.
import { api, auth, appPath, query, appSearch } from '../api.js?v=202612222134';
import { icon, esc, toast, parseDate } from '../ui.js?v=202612222134';
import { locale } from '../i18n.js?v=202612222134';
const money = (c) => (c / 100).toLocaleString(locale(), { style: 'currency', currency: 'BRL' });

const num = (n) => Number(n || 0).toLocaleString(locale());
const short = (n) => (n >= 1e6 ? `${num(Math.round(n / 1e5) / 10)}M` : n >= 1000 ? `${num(Math.round(n / 100) / 10)}k` : num(n)).replace(/[,.]0([kM])$/, '$1');
const date = (s) => (s ? parseDate(s).toLocaleDateString(locale()) : '—');
const perThousand = (p) => (p.price_cents / (p.tokens / 1000) / 100).toLocaleString(locale(), { style: 'currency', currency: 'BRL' });

const head = (title, sub) => `<div class="page-head"><div><h1>${title}</h1><p>${sub}</p></div></div>`;

function statusCard(b) {
  if (b.unlimited) {
    return `<div class="card card-pad bill-status ok">${icon(b.super ? 'shield' : 'sparkle')}<div><b>${b.principal ? 'Administrador principal' : b.super ? 'Administrador da plataforma' : 'Conta liberada'}</b>
      <div class="muted small">Tudo liberado, sem limites e sem gastar tokens.</div></div></div>`;
  }
  if (!b.active) {
    return `<div class="card card-pad bill-status off">${icon('alert')}<div><b>${b.plan ? `Plano ${esc(b.plan.name)} vencido` : 'Sem plano'}</b>
      <div class="muted small">O robô não responde enquanto a conta estiver sem plano ativo.</div></div>
      <a class="btn btn-primary" href="/app/configuracoes/assinatura" data-link>Ver planos</a></div>`;
  }
  const left = b.hours_left <= 48 ? `${b.hours_left} ${b.hours_left === 1 ? 'hora restante' : 'horas restantes'}` : `${b.days_left} dias restantes`;
  return `<div class="card card-pad bill-status ${b.trial ? 'trial' : 'ok'}">${icon(b.trial ? 'hourglass' : 'check')}<div>
      <b>${b.trial ? `Teste grátis do plano ${esc(b.plan.name)}` : `Plano ${esc(b.plan.name)}`}</b>
      <div class="muted small">${b.trial ? 'Termina' : 'Válido até'} ${b.trial ? parseDate(b.plan_until).toLocaleString(locale(), { dateStyle: 'short', timeStyle: 'short' }) : date(b.plan_until)} · ${left}</div></div>
      <a class="btn" href="/app/configuracoes/assinatura" data-link>${b.trial ? 'Assinar agora' : 'Renovar ou mudar'}</a></div>`;
}

// ---------- Meu plano ----------
export const myPlan = {
  mount(root) {
    root.innerHTML = `<div class="page">${head('Meu plano', 'Sua assinatura, o que a conta está usando e os pagamentos feitos.')}
      <div id="body"><div class="loading">Carregando…</div></div></div>`;
    Promise.all([api('/billing'), api('/billing/payments').catch(() => [])]).then(([b, pays]) => {
      const L = b.limits;
      const U = b.usage;
      const paid = pays.filter((p) => p.status === 'paid');
      const last = paid[0];
      const total = paid.reduce((n, p) => n + (p.amount_cents || 0), 0);
      const brl = (c) => (c / 100).toLocaleString(locale(), { style: 'currency', currency: 'BRL' });
      const longDate = (s) => parseDate(s).toLocaleDateString(locale(), { day: 'numeric', month: 'short', year: 'numeric' });

      // Situação do plano: o selo e o quanto falta.
      const badge = b.unlimited ? ['ok', 'sparkle', 'Sem limites']
        : !b.active ? ['danger', 'alert', b.trial_ended ? 'Teste encerrado' : 'Vencido']
        : b.days_left <= 3 ? ['warn', 'alert', 'Vence em breve']
        : ['ok', 'check', b.trial ? 'Em teste' : 'Ativo'];
      const name = b.unlimited ? (b.principal ? 'Administrador principal' : b.super ? 'Administrador da plataforma' : 'Conta liberada')
        : b.trial ? 'Teste grátis' : b.plan ? esc(b.plan.name) : 'Sem plano';
      const left = !b.active || b.unlimited ? '' : b.hours_left <= 24 ? `Faltam ${b.hours_left} ${b.hours_left === 1 ? 'hora' : 'horas'}` : `Faltam ${b.days_left} ${b.days_left === 1 ? 'dia' : 'dias'}`;
      const price = b.unlimited || b.trial || !b.plan ? '—' : `${b.plan.price}<span>/mês</span>`;

      const tile = (ic, label, value, max, note) => `
        <div class="mp-tile">
          <div class="mp-tile-top"><span class="mp-tile-ico">${icon(ic)}</span><span>${label}</span></div>
          <div class="mp-tile-num"><b>${value}</b>${max != null ? `<span>/ ${max >= 9999 ? '∞' : num(max)}</span>` : ''}</div>
          ${max != null && max < 9999 ? `<div class="u-bar ${Number(String(value).replace(/\D/g, '')) >= max ? 'full' : ''}"><span style="width:${max ? Math.min(100, (Number(String(value).replace(/\D/g, '')) / max) * 100) : 100}%"></span></div>` : ''}
          <div class="mp-tile-note">${note}</div>
        </div>`;
      const plural = (n, one, many) => `${num(n)} ${n === 1 ? one : many}`;

      root.querySelector('#body').innerHTML = `
        <div class="card mp-hero">
          <div class="mp-hero-top">
            <div>
              <div class="mp-kicker">Seu plano</div>
              <h2 class="mp-name">${name}</h2>
              <span class="badge ${badge[0]} mp-badge">${icon(badge[1], 'mini')} ${badge[2]}</span>
            </div>
            <div class="mp-price">
              <div class="mp-price-val">${price}</div>
              <div class="muted small">último pagamento</div>
              <div class="mp-last">${last ? `${brl(last.amount_cents)} em ${date(last.paid_at || last.created_at)}` : 'sem cobrança registrada'}</div>
            </div>
          </div>
          ${b.unlimited ? '' : `<div class="mp-renew">
            <div><div class="muted">${b.active ? (b.trial ? 'O teste termina em' : 'Renova em') : 'Venceu em'}</div><div class="muted small">${left}</div></div>
            <b>${b.plan_until ? longDate(b.plan_until) : '—'}</b>
          </div>`}
          <div class="mp-actions">
            <a class="btn btn-primary" href="/app/configuracoes/assinatura" data-link>${icon('trend')} Ver planos e assinatura</a>
            ${b.unlimited ? '' : `<a class="btn" href="/app/configuracoes/assinatura" data-link>${icon('plus')} Comprar mais números</a>`}
          </div>
        </div>

        <div class="card card-pad">
          <h2 class="mp-h">${icon('chart')} Uso da conta</h2>
          <div class="mp-tiles">
            ${tile('wifi', 'Números conectados', num(U.connections), L.connections,
              !U.connections ? 'nenhum número ainda' : U.connected === U.connections ? 'todos conectados' : `${num(U.connected)} de ${num(U.connections)} conectados`)}
            ${tile('flow', 'Automações ativas', num(U.flows_active), null, plural(U.flows, 'automação criada', 'automações criadas'))}
            ${tile('contact', 'Contatos', num(U.contacts), null, plural(U.tags, 'etiqueta criada', 'etiquetas criadas'))}
            ${tile('mic', 'Tokens de áudio', b.unlimited ? '∞' : short(b.tokens.total), null,
              b.unlimited ? 'sem gasto de tokens' : b.tokens.extra ? `${short(b.tokens.plan)} do plano + ${short(b.tokens.extra)} comprados` : 'incluídos no plano')}
          </div>
          ${b.unlimited ? '' : '<a class="btn btn-sm mp-buy-tokens" href="/app/configuracoes/creditos" data-link>Comprar tokens de áudio</a>'}
        </div>

        <div class="card card-pad">
          <div class="mp-pay-head">
            <h2 class="mp-h">${icon('list')} Pagamentos</h2>
            <div class="mp-totals"><div><span>Total pago</span><b>${brl(total)}</b></div><div><span>Compras</span><b>${num(paid.length)}</b></div></div>
          </div>
          ${pays.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Data</th><th>Descrição</th><th>Valor</th><th>Situação</th></tr></thead><tbody>
            ${pays.map((p) => `<tr><td>${date(p.created_at)}</td><td>${esc(p.description)}</td><td>${p.amount}</td><td>${payBadge(p)}</td></tr>`).join('')}</tbody></table></div>`
            : `<div class="empty"><div><div class="icon-wrap">${icon('list')}</div><h3>Nenhum pagamento ainda</h3><div class="small">Quando você assinar um plano ou comprar tokens, aparece aqui.</div></div></div>`}
        </div>`;
    }).catch((e) => (root.querySelector('#body').textContent = e.message));
  },
};

// ---------- Assinatura ----------
export const subscription = {
  mount(root, _p, ctx) {
    root.innerHTML = `<div class="page">${head('Assinatura', 'Escolha o plano da sua conta. O pagamento é por Pix e vale pelo período do plano.')}
      <div id="body"><div class="loading">Carregando…</div></div></div>`;
    Promise.all([api('/billing'), api('/billing/payments').catch(() => [])]).then(([b, pays]) => {
      const cur = b.active && !b.trial ? b.plan?.id : null;
      const feat = (ok, text) => `<li class="${ok ? '' : 'no'}">${icon(ok ? 'check' : 'x', 'mini')} ${text}</li>`;
      const lock = b.locked && !b.unlimited ? `<div class="card lock-hero">${icon('lock')}<div>
          <h2>${b.trial_ended ? 'Seu teste grátis acabou' : b.plan ? `Seu plano ${esc(b.plan.name)} venceu` : 'Escolha um plano para começar'}</h2>
          <p>Para continuar usando o Zayed AI (robô, chat ao vivo, contatos e automações), escolha um plano abaixo e pague por Pix.
          Suas conversas, contatos e automações estão guardados e voltam na hora em que o pagamento for confirmado.</p></div></div>` : '';
      const hasAnnual = b.plans.some((p) => p.annual_price_cents);
      let annual = hasAnnual && sessionStorage.getItem('zayed_periodo') === 'anual';
      const bestSave = Math.max(0, ...b.plans.map((p) => p.annual_save || 0));
      // Quantos números de WhatsApp a pessoa quer em cada plano (começa nos inclusos; cada extra custa a mais).
      const xc = b.extra_number_cents || 0;
      const nums = {};
      const numsOf = (p) => nums[p.id] ?? (p.id === cur ? p.max_connections + (b.extra_numbers || 0) : p.max_connections);
      const draw = () => {
      root.querySelector('#body').innerHTML = `${lock || statusCard(b)}
        ${hasAnnual ? `<div class="period-switch">
          <button type="button" class="${annual ? '' : 'on'}" data-period="mensal">Mensal</button>
          <button type="button" class="${annual ? 'on' : ''}" data-period="anual">Anual${bestSave ? ` <span class="period-save">até -${bestSave}%</span>` : ''}</button></div>` : ''}
        <div class="plan-grid">${b.plans.map((p) => {
          const yr = annual && p.annual_price_cents;
          const n = numsOf(p);
          const extra = n - p.max_connections;
          const monthTotal = p.price_cents + extra * xc;
          const yearTotal = p.annual_price_cents + extra * xc * 12;
          return `
          <div class="card plan-card ${p.featured ? 'featured' : ''} ${p.id === cur ? 'current' : ''}">
            ${p.featured ? '<span class="plan-flag">mais escolhido</span>' : ''}
            <h3>${esc(p.name)}</h3>
            <p class="muted small">${esc(p.description)}</p>
            ${yr ? `<div class="plan-price"><b>${money(Math.round(yearTotal / 12))}</b><span class="muted">/mês</span></div>
              <div class="plan-billed">cobrado ${money(yearTotal)}/ano${p.annual_save ? ` <span class="plan-save">-${p.annual_save}%</span>` : ''}</div>`
              : `<div class="plan-price"><b>${money(monthTotal)}</b><span class="muted">/${p.days === 30 ? 'mês' : `${p.days} dias`}</span></div>
              ${annual ? '<div class="plan-annual-note muted">Este plano é só mensal</div>' : ''}`}
            ${xc && !b.unlimited ? `<div class="num-pick">
              <div><b>Números de WhatsApp</b></div>
              <div class="stepper"><button type="button" data-num="-1" data-p="${p.id}" ${n <= p.max_connections ? 'disabled' : ''} aria-label="Menos um número">−</button><b>${n}</b><button type="button" data-num="1" data-p="${p.id}" ${extra >= 50 ? 'disabled' : ''} aria-label="Mais um número">+</button></div>
            </div>` : ''}
            <ul class="plan-feats">
              ${feat(true, `${n} ${n === 1 ? 'número' : 'números'} de WhatsApp${extra ? ` (${extra} ${extra === 1 ? 'extra' : 'extras'})` : ''}`)}
              ${feat(true, `${p.max_members} ${p.max_members === 1 ? 'pessoa' : 'pessoas'} na equipe`)}
              ${[['flows', 'Fluxos de automação com editor visual, sem precisar programar'], ['tags', 'Etiquetas'], ['audio', 'Envio de áudios'], ['image', 'Envio de imagens e vídeos'], ['file', 'Envio de arquivos'], ['ai_voice', 'Vozes com IA'], ['voice_clone', 'Clonagem de voz'], ['ai_agent', 'Atendente com IA'], ['sales_funnel', 'Funil de vendas pronto']]
                .map(([k, l]) => {
                  const ok = p.allows?.[k] !== false && (!['ai_voice', 'voice_clone'].includes(k) || p.voice);
                  const text = k === 'voice_clone' && ok ? `Clonagem de voz: até ${p.max_voices} ${p.max_voices === 1 ? 'voz' : 'vozes'}` : l;
                  return feat(ok, ok ? text : `Sem ${l.charAt(0).toLowerCase() + l.slice(1)}`);
                }).join('')}
              ${feat(p.monthly_tokens > 0, p.monthly_tokens ? (yr ? `${num(p.monthly_tokens * 12)} tokens de voz no ano` : `${num(p.monthly_tokens)} tokens de voz por período`) : 'Sem tokens de voz incluídos')}
            </ul>
            ${b.unlimited ? '<button class="btn" disabled>Conta liberada</button>'
              : `<button class="btn ${p.featured ? 'btn-primary' : ''}" data-plan="${p.id}" data-yr="${yr ? 1 : ''}" data-n="${n}">${p.id === cur ? 'Renovar' : b.active && !b.trial ? 'Mudar para este' : 'Assinar'}${yr ? ' por 1 ano' : ''}</button>`}
            ${(p.features || []).length ? `<div class="plan-funcs"><div class="plan-funcs-title">Funções:</div>
              <ul class="plan-feats">${p.features.map((t) => feat(true, esc(t))).join('')}</ul></div>` : ''}
          </div>`; }).join('')}</div>
        <p class="muted small">Renovar o mesmo plano soma os dias à validade atual. Ao mudar de plano, ele começa no dia do pagamento. Os tokens do plano são renovados a cada pagamento; os tokens comprados à parte nunca expiram.</p>
        ${pays.length ? `<div class="card card-pad"><h2>Pagamentos</h2><table class="table"><thead><tr><th>Data</th><th>Descrição</th><th>Valor</th><th>Situação</th></tr></thead><tbody>
          ${pays.map((p) => `<tr><td>${date(p.created_at)}</td><td>${esc(p.description)}</td><td>${p.amount}</td><td>${payBadge(p)}</td></tr>`).join('')}</tbody></table></div>` : ''}`;
      };
      draw();
      root.querySelector('#body').onclick = (e) => {
        const btn = e.target.closest('[data-plan]');
        if (btn) return ctx.navigate(`/app/checkout?tipo=plano&id=${btn.dataset.plan}${btn.dataset.yr ? '&periodo=anual' : ''}&numeros=${btn.dataset.n}`);
        const st = e.target.closest('[data-num]');
        if (st) {
          const p = b.plans.find((x) => x.id === Number(st.dataset.p));
          nums[p.id] = Math.min(p.max_connections + 50, Math.max(p.max_connections, numsOf(p) + Number(st.dataset.num)));
          return draw();
        }
        const sw = e.target.closest('[data-period]');
        if (sw) { annual = sw.dataset.period === 'anual'; sessionStorage.setItem('zayed_periodo', annual ? 'anual' : 'mensal'); draw(); }
      };
    }).catch((e) => (root.querySelector('#body').textContent = e.message));
  },
};

function payBadge(p) {
  const m = { paid: ['ok', 'Pago'], pending: ['warn', 'Aguardando Pix'], expired: ['', 'Expirado'], failed: ['danger', 'Não concluído'] }[p.status] || ['', p.status];
  return `<span class="badge ${m[0]}">${m[1]}</span>`;
}

// ---------- Créditos ----------
const KIND = { trial: 'Teste grátis', plan: 'Plano', pack: 'Pacote comprado', admin: 'Ajuste', tts: 'Áudio gerado', clone: 'Voz clonada', refund: 'Devolução' };
export const credits = {
  mount(root, _p, ctx) {
    root.innerHTML = `<div class="page">${head('Créditos', 'Tokens para gerar áudio com voz clonada nas automações.')}
      <div id="body"><div class="loading">Carregando…</div></div></div>`;
    Promise.all([api('/billing'), api('/billing/ledger').catch(() => [])]).then(([b, led]) => {
      root.querySelector('#body').innerHTML = `
        <div class="card card-pad credit-hero">
          <div><div class="muted small">Saldo de tokens</div><div class="credit-total">${b.unlimited ? '∞' : num(b.tokens.total)} <span>tokens</span></div>
            ${b.unlimited ? '' : `<div class="muted small">${num(b.tokens.plan)} do plano · ${num(b.tokens.extra)} comprados</div>`}</div>
          <p class="muted small">Os tokens comprados aqui não vencem quando o plano renova, mas só podem ser usados com uma assinatura ativa. 1 token = 1 caractere de áudio.</p>
        </div>
        ${!b.active && !b.unlimited ? `<div class="notice">${icon('alert')}<span>Assine um plano antes de comprar tokens. <a href="/app/configuracoes/assinatura" data-link>Ver planos</a></span></div>` : ''}
        ${b.active && !b.limits.voice && !b.unlimited ? `<div class="notice">${icon('alert')}<span>Seu plano não inclui voz com IA. <a href="/app/configuracoes/assinatura" data-link>Mudar de plano</a></span></div>` : ''}
        <div class="pack-grid">${b.packs.map((p) => `
          <div class="card pack-card ${p.featured ? 'featured' : ''}">
            ${p.featured ? '<span class="plan-flag">mais vendido</span>' : ''}
            <div class="v-ico">${icon('mic')}</div>
            <div class="pack-tokens">${short(p.tokens)}</div>
            <div class="muted small">tokens para áudio com IA</div>
            <div class="pack-price">${p.price}</div>
            <div class="muted small">${perThousand(p)} a cada mil tokens</div>
            <button class="btn ${p.featured ? 'btn-primary' : ''}" data-pack="${p.id}" ${b.unlimited || !b.active ? 'disabled' : ''}>Comprar pacote</button>
          </div>`).join('')}</div>
        <div class="card card-pad"><h2>Histórico</h2>
          ${led.length ? `<table class="table"><thead><tr><th>Data</th><th>O quê</th><th>Detalhe</th><th style="text-align:right">Tokens</th></tr></thead><tbody>
            ${led.map((l) => `<tr><td>${date(l.created_at)}</td><td>${KIND[l.kind] || esc(l.kind)}</td><td class="muted">${esc(l.note)}</td>
              <td style="text-align:right" class="${l.delta < 0 ? 'neg' : 'pos'}">${l.delta > 0 ? '+' : ''}${num(l.delta)}</td></tr>`).join('')}</tbody></table>`
            : '<div class="muted">Nenhuma movimentação ainda.</div>'}
        </div>`;
      root.querySelector('#body').onclick = (e) => {
        const btn = e.target.closest('[data-pack]');
        if (btn) ctx.navigate(`/app/checkout?tipo=creditos&id=${btn.dataset.pack}`);
      };
    }).catch((e) => (root.querySelector('#body').textContent = e.message));
  },
};

// ---------- Checkout ----------
const maskDoc = (v) => {
  const d = v.replace(/\D/g, '').slice(0, 14);
  if (d.length <= 11) return d.replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d{1,2})$/, '$1-$2');
  return d.replace(/^(\d{2})(\d)/, '$1.$2').replace(/^(\d{2})\.(\d{3})(\d)/, '$1.$2.$3').replace(/\.(\d{3})(\d)/, '.$1/$2').replace(/(\d{4})(\d)/, '$1-$2');
};
const maskPhone = (v) => {
  const d = v.replace(/\D/g, '').slice(0, 11);
  return d.length > 10 ? d.replace(/^(\d{2})(\d{5})(\d{0,4}).*/, '($1) $2-$3') : d.replace(/^(\d{2})(\d{0,4})(\d{0,4}).*/, (m, a, b, c) => (b ? `(${a}) ${b}${c ? '-' + c : ''}` : a));
};

export const checkout = {
  mount(root, _p, ctx) {
    const q = query();
    const kind = q.get('tipo') === 'creditos' ? 'pack' : q.get('tipo') === 'ia' ? 'ai_pack' : q.get('tipo') === 'numeros' ? 'numbers' : 'plan';
    const id = Number(q.get('id'));
    const wantYear = kind === 'plan' && q.get('periodo') === 'anual';
    let timer = null;
    let tick = null;
    root.innerHTML = `<div class="page checkout"><div class="loading">Carregando…</div></div>`;
    const page = root.querySelector('.checkout');
    const back = q.get('volta') === 'vozes' ? '/app/configuracoes/vozes' : kind === 'pack' ? '/app/configuracoes/creditos' : kind === 'ai_pack' ? '/app/ia' : '/app/configuracoes/assinatura';

    api('/billing').then((b) => {
      const offer = b.numbers_offer;
      const item = kind === 'numbers' ? (offer && { ...offer, name: offer.plan, max_connections: offer.included, price_cents: offer.amount_cents, days: offer.days_left })
        : kind === 'plan' ? b.plans.find((p) => p.id === id) : kind === 'ai_pack' ? (b.ai_packs || []).find((p) => p.id === id) : b.packs.find((p) => p.id === id);
      if (kind === 'ai_pack' && !b.ai_ready) {
        page.innerHTML = `<div class="empty"><div><h3>Atendente IA em fase de teste</h3><p class="muted">O Atendente IA está em fase de teste e ainda não pode ser comprado. Avisaremos quando estiver liberado.</p><a class="btn" href="${back}" data-link>Voltar</a></div></div>`;
        return;
      }
      if (!item) {
        page.innerHTML = `<div class="empty"><div><h3>${kind === 'numbers' ? 'Não há aumento de números esperando pagamento.' : `Não encontrei esse ${kind === 'plan' ? 'plano' : 'pacote'}.`}</h3><a class="btn" href="${back}" data-link>Voltar</a></div></div>`;
        return;
      }
      const yr = wantYear && !!item.annual_price_cents;
      const xc = b.extra_number_cents || 0;
      const numbers = kind === 'plan' ? Math.min(item.max_connections + 50, Math.max(item.max_connections, Number(q.get('numeros')) || item.max_connections)) : 0;
      const extra = kind === 'plan' && xc ? numbers - item.max_connections : 0;
      const extraCents = extra * xc * (yr ? 12 : 1);
      const totalCents = (yr ? item.annual_price_cents : item.price_cents) + extraCents;
      const price = money(totalCents);
      const basePrice = yr ? item.annual_price : item.price;
      const days = yr ? 365 : item.days;
      const tokens = yr ? item.monthly_tokens * 12 : item.monthly_tokens;
      const title = kind === 'numbers' ? `+${item.add} ${item.add === 1 ? 'número' : 'números'} de WhatsApp` : kind === 'plan' ? `Plano ${esc(item.name)}${yr ? ' anual' : ''}` : kind === 'ai_pack' ? `Atendente IA · ${num(item.credits)} respostas` : `${num(item.tokens)} tokens`;
      const release = kind === 'plan' ? 'O plano é liberado' : kind === 'numbers' ? 'Os novos números são liberados' : kind === 'ai_pack' ? 'O Atendente IA é liberado' : 'Os tokens entram no saldo';
      const u = auth.user || {};
      page.innerHTML = `
        <div class="co-top">
          <a href="${back}" data-link class="co-brand" title="Voltar ao painel"><img src="img/logo-mark.svg" alt="" /> <span>Zayed <b>AI</b></span></a>
          <span class="muted small">${icon('lock', 'mini')} Ambiente seguro</span>
        </div>
        <div class="co-grid">
          <form class="card card-pad co-form" id="coForm" novalidate>
            <h1>${kind === 'plan' ? 'Finalizar assinatura' : 'Finalizar compra'}</h1>
            <div class="co-sec">Seus dados</div>
            <div class="grid-2">
              <div class="field"><label>Nome completo</label><input class="input" name="name" autocomplete="name" value="${esc(u.name || '')}" /></div>
              <div class="field"><label>CPF ou CNPJ</label><input class="input" name="doc" inputmode="numeric" placeholder="000.000.000-00" /></div>
              <div class="field"><label>E-mail</label><input class="input" name="email" type="email" autocomplete="email" value="${esc(u.email || '')}" /></div>
              <div class="field"><label>WhatsApp</label><input class="input" name="phone" inputmode="tel" placeholder="(00) 00000-0000" /></div>
            </div>
            <div class="co-sec">Forma de pagamento</div>
            <div class="pay-opts">
              <button type="button" class="pay-opt on" data-method="pix">${icon('qr')} Pix</button>
              <button type="button" class="pay-opt" data-method="card" ${b.card_ready ? '' : 'disabled'}>${icon('card')} Cartão ${b.card_ready ? '' : '<span class="badge">em breve</span>'}</button>
            </div>
            <div id="cardArea" hidden>
              <div class="notice">${icon('shield')}<span>Os dados do cartão vão direto para o Mercado Pago, com segurança. ${release} assim que o pagamento for aprovado. Sem renovação automática: nada é cobrado de novo sem você pedir.</span></div>
              <div id="cardBox" class="card-box"></div>
            </div>
            <div class="notice" id="pixNotice">${icon('clock')}<span>Ao confirmar, geramos um código Pix válido por 30 minutos. ${release} assim que o banco confirmar o pagamento, normalmente em segundos.</span></div>
            ${b.pay_ready ? '' : `<div class="alert">O pagamento online ainda não foi ativado nesta plataforma. Fale com o suporte.</div>`}
            <div class="alert" id="coErr" hidden></div>
            <button class="btn btn-primary btn-lg" type="submit" id="coGo" ${b.pay_ready ? '' : 'disabled'}>${icon('qr')} Gerar Pix de ${price}</button>
          </form>
          <aside class="card card-pad co-sum">
            <h2>Resumo</h2>
            ${kind === 'numbers' ? `<div class="co-item"><b>${title}</b><span class="badge">até ${date(item.plan_until)}</span></div>
            <div class="muted small">No seu plano ${esc(item.name)}: de ${item.current_total} para <b>${item.total}</b> números de WhatsApp.</div>
            <div class="co-line"><span>${item.add} × ${money(item.unit_cents)}/mês × ${item.months} ${item.months === 1 ? 'mês' : 'meses'} restantes</span><b>${price}</b></div>
            <div class="co-total"><span>Total</span><b>${price}</b></div>
            <ul class="plan-feats"><li>${icon('check', 'mini')} Vale até o fim do seu plano atual</li><li>${icon('check', 'mini')} Pagamento único</li><li>${icon('check', 'mini')} Liberado assim que o pagamento for confirmado</li></ul>
            <a href="${back}" data-link class="small muted co-other">${icon('arrowLeft', 'mini')} Voltar ao painel</a>
          </aside>
        </div>` : `
            <div class="co-item"><b>${title}</b><span class="badge">${kind === 'plan' ? (yr ? '1 ano' : `${days} dias`) : 'Pagamento único'}</span></div>
            <div class="muted small">${kind === 'plan' ? esc(item.description) : kind === 'ai_pack' ? 'Respostas da IA para atender seus clientes no WhatsApp' : 'Tokens para gerar áudio com voz clonada'}</div>
            <div class="co-line"><span>${kind === 'plan' ? (yr ? 'Assinatura anual' : 'Assinatura') : kind === 'ai_pack' ? 'Pacote do Atendente IA' : 'Pacote de tokens'}${kind === 'plan' ? ` · ${item.max_connections} ${item.max_connections === 1 ? 'número' : 'números'}` : ''}</span><b>${basePrice}</b></div>
            ${extra ? `<div class="co-line"><span>${extra} ${extra === 1 ? 'número extra' : 'números extras'} (${money(xc)}/mês${yr ? ' × 12' : ''})</span><b>${money(extraCents)}</b></div>` : ''}
            ${yr && item.annual_save ? `<div class="co-line"><span>Economia no anual</span><b class="ok-text">${item.annual_save}%</b></div>` : ''}
            <div class="co-total"><span>Total</span><b>${price}</b></div>
            <ul class="plan-feats">
              ${kind === 'plan'
                ? `<li>${icon('check', 'mini')} Vale por ${days} dias a partir do pagamento</li><li>${icon('check', 'mini')} Sem renovação automática</li>${tokens ? `<li>${icon('check', 'mini')} ${num(tokens)} tokens de voz inclusos</li>` : ''}`
                : `<li>${icon('check', 'mini')} Pagamento único</li><li>${icon('check', 'mini')} ${kind === 'ai_pack' ? 'Créditos que não vencem' : 'Tokens que não vencem'}</li><li>${icon('check', 'mini')} Saldo liberado após a confirmação</li>`}
            </ul>
            <a href="${back}" data-link class="small co-other">Escolher outro ${kind === 'plan' ? 'plano' : 'pacote'}</a>
            <a href="${back}" data-link class="small muted co-other">${icon('arrowLeft', 'mini')} Voltar ao painel</a>
          </aside>
        </div>`}`;
      const f = page.querySelector('#coForm');
      f.doc.oninput = () => (f.doc.value = maskDoc(f.doc.value));
      f.phone.oninput = () => (f.phone.value = maskPhone(f.phone.value));
      const base = () => ({ kind, item_id: id, numbers, period: yr ? 'anual' : 'mensal', name: f.name.value, doc: f.doc.value, email: f.email.value, phone: f.phone.value });
      const amount = totalCents / 100;
      let method = 'pix';
      let brick = null;
      const showErr = (m) => {
        const err = page.querySelector('#coErr');
        err.textContent = m;
        err.hidden = !m;
        if (m) err.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      };
      // Cobra no cartão com o token gerado pelo formulário do Mercado Pago.
      const payCard = async (card) => {
        showErr('');
        const pay = await api('/billing/checkout', { method: 'POST', body: { ...base(), method: 'card', card } });
        if (pay.status === 'paid') return paid();
        page.querySelector('.co-form').innerHTML = `<div class="paid-ok"><div class="v-ico big">${icon('clock')}</div><h1>Pagamento em análise</h1>
          <p class="muted">O Mercado Pago está conferindo o pagamento. ${release} assim que for aprovado.</p><a class="btn" href="${back}" data-link>Voltar</a></div>`;
      };
      const loadSdk = () => window.MercadoPago ? Promise.resolve() : new Promise((ok, no) => {
        const s = document.createElement('script');
        s.src = 'https://sdk.mercadopago.com/js/v2';
        s.onload = ok;
        s.onerror = () => no(new Error('Não consegui carregar o formulário do Mercado Pago. Confira a internet e tente de novo.'));
        document.head.append(s);
      });
      async function mountCard() {
        const box = page.querySelector('#cardBox');
        if (b.pay_fake || !b.mp_public_key) {
          // Modo de teste: sem Mercado Pago de verdade.
          box.innerHTML = `<div class="fake-card"><b>${icon('flask')} Cartão de teste</b><span class="muted small">Nada é cobrado. Simule um cartão aprovado ou recusado.</span>
            <div class="toolbar"><button type="button" class="btn btn-primary" data-fakecard="fake">Pagar ${price} (aprovado)</button><button type="button" class="btn" data-fakecard="fake-recusado">Simular recusa</button></div></div>`;
          box.onclick = async (e) => {
            const t = e.target.closest('[data-fakecard]');
            if (!t) return;
            t.disabled = true;
            try {
              await payCard({ token: t.dataset.fakecard, installments: 1 });
            } catch (er) {
              showErr(er.message);
              t.disabled = false;
            }
          };
          return;
        }
        if (brick) return;
        box.innerHTML = '<div class="loading">Carregando o formulário do cartão…</div>';
        try {
          await loadSdk();
          box.innerHTML = '';
          const mp = new window.MercadoPago(b.mp_public_key, { locale: 'pt-BR' });
          brick = await mp.bricks().create('cardPayment', 'cardBox', {
            initialization: { amount, payer: { email: f.email.value.trim() } },
            customization: { visual: { style: { theme: 'dark' } }, paymentMethods: { maxInstallments: 12 } },
            callbacks: {
              onReady: () => {},
              onError: (er) => console.warn('[cartão]', er),
              onSubmit: (data) => payCard({ token: data.token, payment_method_id: data.payment_method_id, issuer_id: data.issuer_id, installments: data.installments, identification: data.payer?.identification })
                .catch((er) => { showErr(er.message); throw er; }),
            },
          });
        } catch (er) {
          box.innerHTML = '';
          showErr(er.message || 'Não consegui abrir o formulário do cartão.');
        }
      }
      page.querySelector('.pay-opts').onclick = (e) => {
        const o = e.target.closest('[data-method]');
        if (!o || o.disabled || o.dataset.method === method) return;
        method = o.dataset.method;
        page.querySelectorAll('[data-method]').forEach((x) => x.classList.toggle('on', x === o));
        const card = method === 'card';
        page.querySelector('#cardArea').hidden = !card;
        page.querySelector('#pixNotice').hidden = card;
        page.querySelector('#coGo').hidden = card;
        showErr('');
        if (card) mountCard();
      };
      f.onsubmit = async (e) => {
        e.preventDefault();
        if (method === 'card') return;
        const err = page.querySelector('#coErr');
        err.hidden = true;
        const go = page.querySelector('#coGo');
        go.disabled = true;
        go.innerHTML = '<span class="spinner sm"></span> Gerando Pix…';
        try {
          const pay = await api('/billing/checkout', { method: 'POST', body: base() });
          showPix(pay, b.pay_fake);
        } catch (er) {
          err.textContent = er.message;
          err.hidden = false;
          go.disabled = false;
          go.innerHTML = `${icon('qr')} Gerar Pix de ${price}`;
        }
      };

      function showPix(pay, fake) {
        page.querySelector('.co-form').innerHTML = `
          <h1>Pague com Pix</h1>
          <p class="muted">Abra o app do seu banco, escolha Pix › Pagar com QR Code ou Pix Copia e Cola.</p>
          <div class="pix-box">
            ${pay.pix_qr ? `<img src="${pay.pix_qr}" alt="QR Code do Pix" />` : `<div class="pix-noqr">${icon('qr')}<span class="small muted">${fake ? 'Modo de teste: sem QR Code' : 'Use o código abaixo'}</span></div>`}
            <div class="pix-side">
              <div class="pix-amount">${pay.amount}</div>
              <div class="muted small">Expira em <b id="pixLeft">30:00</b></div>
              <div class="pix-status" id="pixStatus"><span class="spinner sm"></span> Aguardando pagamento…</div>
            </div>
          </div>
          <label class="small muted">Pix Copia e Cola</label>
          <div class="pix-code"><input class="input" readonly value="${esc(pay.pix_code)}" id="pixCode" /><button type="button" class="btn" id="pixCopy">${icon('copy')} Copiar</button></div>
          ${fake ? `<button type="button" class="btn btn-sm" id="fakePay" style="margin-top:12px">${icon('flask')} Simular pagamento (modo de teste)</button>` : ''}`;
        page.querySelector('#pixCopy').onclick = async () => {
          try {
            await navigator.clipboard.writeText(pay.pix_code);
          } catch {
            page.querySelector('#pixCode').select();
            document.execCommand('copy');
          }
          toast('Código Pix copiado.');
        };
        page.querySelector('#fakePay')?.addEventListener('click', () => api(`/billing/payments/${pay.id}/fake-pay`, { method: 'POST' }).then(check));
        const end = parseDate(pay.expires_at).getTime();
        tick = setInterval(() => {
          const s = Math.max(0, Math.round((end - Date.now()) / 1000));
          const el = page.querySelector('#pixLeft');
          if (el) el.textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
        }, 1000);
        const check = async () => {
          clearTimeout(timer);
          let p;
          try {
            p = await api(`/billing/payments/${pay.id}`);
          } catch {}
          if (p?.status === 'paid') return paid();
          if (p && ['expired', 'failed'].includes(p.status)) {
            page.querySelector('#pixStatus').innerHTML = `${icon('alert')} Este Pix ${p.status === 'expired' ? 'expirou' : 'não foi concluído'}. <a href="${appPath() + appSearch()}" data-link>Gerar outro</a>`;
            clearInterval(tick);
            return;
          }
          timer = setTimeout(check, 4000);
        };
        timer = setTimeout(check, 4000);
      }

      function paid() {
        clearInterval(tick);
        ctx.refreshAlerts?.();
        if (auth.user?.locked) api('/auth/me').then(({ user, token }) => auth.save({ token: token || auth.token, user })).catch(() => {});
        page.querySelector('.co-form').innerHTML = `<div class="paid-ok">
          <div class="v-ico big">${icon('check')}</div>
          <h1>Pagamento confirmado!</h1>
          <p class="muted">${kind === 'numbers' ? `Agora seu plano tem ${item.total} números de WhatsApp. Conecte os novos em Conexões.` : kind === 'plan' ? `Seu plano ${esc(item.name)} está ativo.` : kind === 'ai_pack' ? `${num(item.credits)} respostas da IA entraram no seu saldo. Ligue a IA no número que você quiser.` : `${num(item.tokens)} tokens entraram no seu saldo.`}</p>
          <a class="btn btn-primary" href="${back}" data-link>Continuar</a></div>`;
      }
    }).catch((e) => (page.textContent = e.message));
    return { destroy: () => { clearTimeout(timer); clearInterval(tick); } };
  },
};

// ---------- Conta travada (para atendentes, que não podem contratar) ----------
export const lockedPage = {
  mount(root) {
    const u = auth.user || {};
    root.innerHTML = `<div class="page"><div class="card lock-hero">${icon('lock')}<div>
      <h2>${u.trial_ended ? 'O teste grátis desta conta acabou' : 'A conta está sem plano ativo'}</h2>
      <p>Enquanto a conta não tiver um plano, o sistema fica travado. Peça ao responsável pela conta para escolher um plano em
      Configurações › Assinatura. Assim que o pagamento for confirmado, tudo volta a funcionar.</p></div></div></div>`;
  },
};
