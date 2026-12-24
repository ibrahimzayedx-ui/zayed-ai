// Administração da plataforma (só a conta dona do Zayed AI): planos, pacotes de tokens, clientes e pagamentos.
import { api, url, query, apiUrl } from '../api.js?v=202612240613';
import { icon, esc, toast, modal, parseDate } from '../ui.js?v=202612240613';
import { locale } from '../i18n.js?v=202612240613';

const num = (n) => Number(n || 0).toLocaleString(locale());
const brl = (c) => (c / 100).toLocaleString(locale(), { style: 'currency', currency: 'BRL' });
const date = (s) => (s ? parseDate(s).toLocaleDateString(locale()) : '—');
const cents = (v) => Math.round(Number(String(v).replace(/\./g, '').replace(',', '.')) * 100) || 0;
const money = (c) => (c / 100).toFixed(2).replace('.', ',');
const TABS = [['contas', 'Clientes'], ['planos', 'Planos'], ['pacotes', 'Pacotes de tokens'], ['ia', 'Atendente IA'], ['pagamentos', 'Pagamentos'], ['voz', 'Lucro da voz'], ['parceiros', 'Parceiros'], ['ajustes', 'Ajustes']];
const rs = (v) => Number(v || 0).toLocaleString(locale(), { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: v && Math.abs(v) < 0.01 ? 5 : 2 });
const dec = (v) => String(v ?? 0).replace('.', ',');

export default {
  mount(root) {
    let tab = TABS.some(([k]) => k === query().get('aba')) ? query().get('aba') : 'contas'; // aba desconhecida no endereço: abre Clientes
    let d = null;
    root.innerHTML = `<div class="page">
      <div class="page-head"><div><h1>Administração</h1><p>Planos, tokens e clientes da sua plataforma. Só você vê esta tela.</p></div></div>
      <div class="kpis" id="kpis"></div>
      <div class="tabs" id="tabs"></div>
      <div id="body"><div class="loading">Carregando…</div></div></div>`;
    const $ = (s) => root.querySelector(s);

    const load = async () => {
      d = await api('/admin/overview');
      draw();
    };
    function draw() {
      const active = d.accounts.filter((a) => a.active && !a.super && !a.trial).length;
      const trial = d.accounts.filter((a) => a.trial).length;
      $('#kpis').innerHTML = [
        ['Clientes', d.accounts.filter((a) => !a.super).length, 'contas criadas'],
        ['Assinantes ativos', active, 'com plano pago em dia'],
        ['Em teste grátis', trial, `teste de ${d.settings.trial_hours} horas`],
        ['Recebido em 30 dias', brl(d.revenue_30d), 'pagamentos confirmados'],
      ].map(([l, v, s]) => `<div class="card card-pad kpi"><div class="muted small">${l}</div><div class="kpi-v">${v}</div><div class="muted small">${s}</div></div>`).join('');
      $('#tabs').innerHTML = TABS.map(([k, l]) => `<button class="${k === tab ? 'active' : ''}" data-tab="${k}">${l}</button>`).join('');
      $('#body').innerHTML = { contas, planos, pacotes, ia, pagamentos, ajustes, voz, parceiros }[tab]();
      if (tab === 'voz') loadVoz();
      if (tab === 'parceiros') loadAff();
      if (tab === 'ajustes') { loadCorreios(); loadMetaApp(); loadGoogleApp(); loadMail(); }
    }

    const roleBadge = (a) => (a.principal ? '<span class="badge ok">Administrador principal</span>' : a.platform_admin ? '<span class="badge ok">Administrador</span>' : '');
    const ROLE = { admin: 'Administrador da conta', agent: 'Atendente' };
    const contas = () => `${d.me_principal ? '' : `<div class="notice">${icon('shield')}<span>Você é administrador: tem acesso total. Só o administrador principal pode excluir contas, usuários e administradores.</span></div>`}
      <div class="card table-wrap"><table class="table"><thead><tr><th>Cliente</th><th>Plano</th><th>Válido até</th><th>Tokens</th><th>Criado em</th><th></th></tr></thead><tbody>
      ${d.accounts.map((a) => `<tr>
        <td><b>${esc(a.name)}</b> ${roleBadge(a)}<div class="muted small">${esc(a.email)}</div></td>
        <td>${a.super ? 'Acesso total' : a.unlimited ? '<span class="badge ok">Liberado</span>' : a.active ? `${esc(a.plan || '')} ${a.trial ? '<span class="badge warn">teste</span>' : '<span class="badge ok">ativo</span>'}` : `<span class="badge danger">${a.trial_ended ? 'teste acabou' : a.plan ? 'vencido' : 'sem plano'}</span>`}
          ${(a.trial || a.trial_ended) && !a.super && !a.unlimited ? `<div class="trial-more"><span class="muted small">Mais teste:</span><button class="btn btn-sm" data-trial="${a.id}" data-h="24">+24h</button><button class="btn btn-sm" data-trial="${a.id}" data-h="48">+48h</button></div>` : ''}</td>
        <td>${a.super || a.unlimited ? '—' : date(a.plan_until)}</td>
        <td>${a.super || a.unlimited ? '∞' : num(a.tokens)}</td>
        <td>${date(a.created_at)}</td>
        <td class="nowrap">${a.principal ? '' : `<button class="btn btn-sm" data-acc="${a.id}">Gerenciar</button>`}
          ${a.numbers ? `<button class="btn btn-sm" data-nums="${a.id}" title="Aumentar os números de WhatsApp do plano">${icon('wifi')} ${a.numbers} ${a.numbers === 1 ? 'número' : 'números'}${a.numbers_offer ? ' <span class="badge warn">a pagar</span>' : ''}</button>` : ''}
          ${d.me_principal && !a.principal ? `<button class="btn btn-sm btn-ghost btn-icon btn-danger" data-delacc="${a.id}" title="Excluir conta">${icon('trash')}</button>` : ''}</td></tr>
        ${a.members.map((m) => `<tr class="sub-row"><td colspan="5"><span class="muted">↳</span> ${esc(m.name)} <span class="muted small">${esc(m.email)} · ${ROLE[m.role] || esc(m.role)}${m.active ? '' : ' · desativado'}</span></td>
          <td>${d.me_principal ? `<button class="btn btn-sm btn-ghost btn-icon btn-danger" data-delmem="${m.id}" title="Excluir usuário">${icon('trash')}</button>` : ''}</td></tr>`).join('')}`).join('')}
      </tbody></table></div>`;

    const planos = () => `<div class="row-actions"><button class="btn btn-primary" data-newplan>${icon('plus')} Novo plano</button></div>
      <div class="card table-wrap"><table class="table"><thead><tr><th>Plano</th><th>Preço</th><th>Números</th><th>Equipe</th><th>Voz</th><th>Tokens/período</th><th>Situação</th><th></th></tr></thead><tbody>
      ${d.plans.map((p) => `<tr><td><b>${esc(p.name)}</b>${p.featured ? ' <span class="badge ok">destaque</span>' : ''}<div class="muted small">${esc(p.description)}</div></td>
        <td>${p.price} <span class="muted small">/ ${p.days} dias</span>${p.annual_price ? `<div class="muted small">${p.annual_price} / ano</div>` : ''}</td><td>${p.max_connections}</td><td>${p.max_members}</td>
        <td>${p.voice ? `sim, ${p.max_voices} ${p.max_voices === 1 ? 'voz' : 'vozes'}` : 'não'}</td><td>${num(p.monthly_tokens)}</td>
        <td>${p.active ? '<span class="badge ok">à venda</span>' : '<span class="badge">escondido</span>'}</td>
        <td><button class="btn btn-sm" data-plan="${p.id}">${icon('edit')} Editar</button></td></tr>`).join('')}
      </tbody></table></div>`;

    const pacotes = () => `<div class="row-actions"><button class="btn btn-primary" data-newpack>${icon('plus')} Novo pacote</button></div>
      <div class="card table-wrap"><table class="table"><thead><tr><th>Tokens</th><th>Preço</th><th>A cada mil</th><th>Situação</th><th></th></tr></thead><tbody>
      ${d.packs.map((p) => `<tr><td><b>${num(p.tokens)}</b>${p.featured ? ' <span class="badge ok">mais vendido</span>' : ''}</td><td>${p.price}</td>
        <td>${brl(p.price_cents / (p.tokens / 1000))}</td><td>${p.active ? '<span class="badge ok">à venda</span>' : '<span class="badge">escondido</span>'}</td>
        <td><button class="btn btn-sm" data-pack="${p.id}">${icon('edit')} Editar</button></td></tr>`).join('')}
      </tbody></table></div>`;

    // Atendente IA: pacotes vendidos à parte e quanto o Claude custou de verdade (só você vê).
    const ia = () => {
      const c = d.ai_cost || {};
      const margin = (p) => (c.per_reply_cents ? Math.round((1 - (c.per_reply_cents * p.credits) / p.price_cents) * 100) : null);
      const ab = d.ai_balance || {};
      const usd = (v) => 'US$ ' + Number(v || 0).toFixed(2).replace('.', ',');
      const balCard = `<div class="card card-pad" style="margin-bottom:16px"><div class="muted small">Saldo da Anthropic (Claude) · estimado</div>
        ${ab.informed !== null && ab.informed !== undefined ? `<div class="kpi-v ${ab.low || ab.short ? 'vz-low' : ''}">${usd(ab.left)}</div>
          <div class="muted small">${usd(ab.informed)} informados em ${date(ab.informed_at)} − ${usd(ab.used)} gastos desde então</div>
          <div class="muted small" style="margin-top:4px">Créditos que os clientes ainda podem usar: <b>${num(ab.owed_credits)}</b> (cerca de ${usd(ab.owed_usd)} no Claude)${ab.short ? ' · <b class="vz-low">o saldo não cobre</b>' : ''}</div>`
          : '<div class="kpi-v">—</div><div class="muted small">Informe o saldo que aparece no Console da Anthropic (Billing) para o sistema acompanhar o gasto e avisar antes de acabar.</div>'}
        <button class="btn btn-sm" data-anbal style="margin-top:8px">${icon('plus')} Informar saldo / recarga</button></div>`;
      return balCard + `<div class="kpis" style="margin-bottom:16px">
        <div class="card card-pad"><div class="muted small">Custo real por resposta${c.estimated ? ' (estimativa)' : ''}</div><div class="kpi-v">${brl(c.per_reply_cents || 0)}</div></div>
        <div class="card card-pad"><div class="muted small">Gasto com o Claude (30 dias)</div><div class="kpi-v">${brl(c.cost_cents || 0)}</div><div class="muted small">${num(c.replies || 0)} respostas</div></div>
        <div class="card card-pad"><div class="muted small">Pacotes vendidos (30 dias)</div><div class="kpi-v">${brl(c.sold_cents || 0)}</div></div>
      </div>
      <div class="notice">${icon('shield')}<span>Só você vê o custo. O cliente vê apenas o preço do pacote. ${c.estimated ? 'Enquanto ninguém usa, o custo por resposta é uma estimativa (US$ 0,03); depois passa a ser a média real.' : 'Custo calculado pelo uso real do Claude, com o dólar de Ajustes.'}</span></div>
      <div class="row-actions"><button class="btn btn-primary" data-newaipack>${icon('plus')} Novo pacote</button></div>
      <div class="card table-wrap"><table class="table"><thead><tr><th>Respostas</th><th>Preço</th><th>Por resposta</th><th>Margem</th><th>Situação</th><th></th></tr></thead><tbody>
      ${(d.ai_packs || []).map((p) => `<tr><td><b>${num(p.credits)}</b>${p.featured ? ' <span class="badge ok">mais escolhido</span>' : ''}</td><td>${p.price}</td><td>${p.per_reply}</td>
        <td>${margin(p) === null ? '—' : `<b class="${margin(p) < 20 ? 'vz-low' : 'vz-ok'}">${margin(p)}%</b>`}</td>
        <td>${p.active ? '<span class="badge ok">à venda</span>' : '<span class="badge">escondido</span>'}</td>
        <td><button class="btn btn-sm" data-aipack="${p.id}">${icon('edit')} Editar</button></td></tr>`).join('')}
      </tbody></table></div>`;
    };

    const STATUS = { paid: ['ok', 'Pago'], pending: ['warn', 'Aguardando'], expired: ['', 'Expirado'], failed: ['danger', 'Falhou'] };
    // Recebimento: Access Token do Mercado Pago colado aqui (guardado no servidor, nunca volta para a tela).
    const mpCard = () => {
      const m = d.payment;
      const status = m.mercadopago
        ? `<span class="badge ok">${icon('check', 'mini')} Mercado Pago ligado</span><span class="muted small">${m.source === 'env' ? 'Usando o token do arquivo .env do servidor.' : `Conta: <b>${esc(m.account || 'Mercado Pago')}</b> · token ${esc(m.hint)}`}</span>`
        : m.fake ? '<span class="badge warn">Modo de teste</span><span class="muted small">Os Pix são de mentira até você colar o token.</span>'
        : '<span class="badge danger">Não configurado</span><span class="muted small">Os clientes ainda não conseguem pagar.</span>';
      return `<form class="card card-pad mp-card" id="mpForm">
        <div class="mp-head"><div class="mp-logo">MP</div><div><h2>Recebimento pelo Mercado Pago (Pix)</h2><div class="mp-status">${status}</div></div></div>
        ${m.can_edit ? `<ol class="mp-steps">
            <li>Em <b>mercadopago.com.br/developers</b>, abra <b>Suas integrações</b> e crie uma aplicação do tipo <b>Checkout Transparente</b>.</li>
            <li>Em <b>Credenciais de produção</b>, copie o <b>Access Token</b> (começa com <code>APP_USR-</code>). A conta precisa ter uma chave Pix.</li>
            <li>Para aceitar <b>cartão</b>, copie também a <b>Public Key</b> (fica logo acima do Access Token).</li>
            <li>Cole abaixo e salve. Conferimos o token com o Mercado Pago antes de guardar.</li>
          </ol>
          <div class="field"><label>Access Token de produção</label><input class="input mono" type="password" name="token" autocomplete="off" spellcheck="false" placeholder="${m.source === 'painel' ? 'Deixe vazio para manter o atual' : 'APP_USR-...'}" /></div>
          <p class="hint">O token fica guardado só no servidor e não aparece de novo nesta tela. Não mande ele por chat nem e-mail.</p>
          <div class="field"><label>Public Key de produção (para cartão)</label><input class="input mono" name="public_key" autocomplete="off" spellcheck="false" value="${esc(m.public_key || '')}" placeholder="APP_USR-xxxxxxxx-xxxx-..." /></div>
          ${m.card === undefined ? `<div class="alert">${icon('alert')} <span>O programa do servidor ainda está na versão antiga: ele não guarda a Public Key, por isso o cartão não liga. Peça para atualizar pelo GitHub <b>e reiniciar o Zayed AI no servidor</b>. Depois, cole a Public Key de novo e salve.</span></div>` : ''}
          <p class="hint">${m.card ? `${icon('check', 'mini')} Cartão ligado no checkout.` : 'Sem a Public Key, o checkout aceita só Pix.'} A Public Key não é segredo: ela serve para mostrar o formulário de cartão do Mercado Pago.</p>
          <div class="mp-actions"><button class="btn btn-primary" type="submit">${icon('check')} Conferir e salvar</button>
            ${m.source === 'painel' ? '<button class="btn btn-ghost btn-danger" type="button" data-mpdel>Remover token</button>' : ''}</div>
          <p class="hint">${m.notify_url ? `${icon('check', 'mini')} Aviso automático do Pix pago: <code>${esc(m.notify_url)}</code>` : 'Ao salvar, também ligamos o aviso automático de Pix pago para este endereço do painel.'}</p>`
          : '<p class="muted small">Só o administrador principal pode trocar o token de recebimento.</p>'}
      </form>`;
    };
    const pagamentos = () => mpCard() + `<div class="card table-wrap">${d.payments.length ? `<table class="table"><thead><tr><th>Data</th><th>Cliente</th><th>Descrição</th><th>Valor</th><th>Situação</th><th></th></tr></thead><tbody>
      ${d.payments.map((p) => `<tr><td>${date(p.created_at)}</td><td>${esc(p.user_name)}<div class="muted small">${esc(p.user_email)}</div></td><td>${esc(p.description)}</td><td>${p.amount}</td>
        <td><span class="badge ${STATUS[p.status]?.[0] || ''}">${STATUS[p.status]?.[1] || p.status}</span></td>
        <td>${['pending', 'expired'].includes(p.status) ? `<button class="btn btn-sm" data-settle="${p.id}" title="Use quando receber o valor por fora">Confirmar recebido</button>` : ''}</td></tr>`).join('')}
      </tbody></table>` : '<div class="card-pad muted">Nenhum pagamento ainda.</div>'}</div>`;

    // ---------- Lucro da voz: custos reais, margem, saldo nos serviços e relatório ----------
    let vr = null;
    const voz = () => {
      const s = d.settings;
      return `<div class="vz-wrap">
        <form class="card card-pad" id="costForm">
          <h2>Custos e margem</h2>
          <p class="muted small">Informe quanto <b>você paga</b> à ElevenLabs e à MiniMax (em reais, já convertido do dólar). Com o preço automático ligado, o sistema calcula o preço dos pacotes de tokens e o custo da clonagem com a sua margem.</p>
          <div class="grid-2">
            <div class="field"><label>ElevenLabs: custo de 1.000 caracteres (R$)</label><input class="input" inputmode="decimal" name="cost_eleven_1k" value="${dec(s.cost_eleven_1k)}" /></div>
            <div class="field"><label>MiniMax: custo de 1.000 caracteres (R$)</label><input class="input" inputmode="decimal" name="cost_minimax_1k" value="${dec(s.cost_minimax_1k)}" /></div>
            <div class="field"><label>MiniMax: custo de cada clonagem (R$)</label><input class="input" inputmode="decimal" name="cost_minimax_clone" value="${dec(s.cost_minimax_clone)}" /></div>
            <div class="field"><label>Zayed Voz: custo de 1.000 caracteres (R$, GPU)</label><input class="input" inputmode="decimal" name="cost_zayedvoz_1k" value="${dec(s.cost_zayedvoz_1k)}" /></div>
            <div class="field"><label>Sua margem (%)</label><input class="input" type="number" min="0" max="1000" name="margin_pct" value="${s.margin_pct}" /><span class="hint">40 = você cobra 40% acima do custo.</span></div>
          </div>
          <div class="vz-preview" id="vzPrev"></div>
          <label class="check-row"><input type="checkbox" name="auto_price" ${s.auto_price ? 'checked' : ''} /> <span><b>Preço automático:</b> recalcular os pacotes de tokens e o custo da clonagem sempre que salvar</span></label>
          <div class="grid-2" style="margin-top:12px">
            <div class="field"><label>Avisar quando o saldo da MiniMax ficar abaixo de (R$)</label><input class="input" inputmode="decimal" name="minimax_low" value="${dec(s.minimax_low)}" /></div>
            <div class="field"><label>Avisar quando restar no plano da ElevenLabs (%)</label><input class="input" type="number" min="0" max="90" name="eleven_low_pct" value="${s.eleven_low_pct}" /></div>
          </div>
          <button class="btn btn-primary" type="submit">Salvar</button>
        </form>
        <div id="vzReport"><div class="card card-pad muted">Carregando…</div></div>
      </div>`;
    };
    function costPreview() {
      const f = $('#costForm');
      if (!f) return;
      const n = (x) => Number(String(x.value).replace(/\./g, '').replace(',', '.')) || 0;
      const m = 1 + n(f.margin_pct) / 100;
      const tp = (Math.max(n(f.cost_eleven_1k), n(f.cost_minimax_1k)) / 1000) * m;
      const clone = tp && n(f.cost_minimax_clone) ? Math.ceil(Math.round(((n(f.cost_minimax_clone) * m) / tp) * 1e4) / 1e4) : null;
      $('#vzPrev').innerHTML = tp
        ? `<div>Cada token sai por <b>${rs(tp)}</b> para o cliente · 1.000 caracteres = <b>${rs(tp * 1000)}</b></div>
           <div>Pacote de 100.000 tokens: <b>${rs(tp * 100000)}</b> (custo seu até ${rs(tp * 100000 / m)})</div>
           ${clone ? `<div>Clonagem: <b>${num(clone)} tokens</b> (= ${rs(clone * tp)}; custo seu ${rs(n(f.cost_minimax_clone))})</div>` : ''}`
        : '<span class="muted">Preencha os custos para ver os preços calculados.</span>';
    }
    async function loadVoz() {
      costPreview();
      $('#costForm').oninput = costPreview;
      try {
        vr = await api('/admin/voice-report');
      } catch (er) {
        $('#vzReport').innerHTML = `<div class="card card-pad">${esc(er.message)}</div>`;
        return;
      }
      const el = vr.eleven;
      const elLeft = el?.limit ? el.limit - el.used : null;
      const elPct = el?.limit ? Math.max(0, Math.min(100, (elLeft / el.limit) * 100)) : 0;
      const mm = vr.minimax;
      const month = (m) => { const [y, mo] = m.split('-'); return new Date(Number(y), Number(mo) - 1, 1).toLocaleDateString(locale(), { month: 'long', year: 'numeric' }); };
      $('#vzReport').innerHTML = `<div class="vz-bal">
          <div class="card card-pad"><div class="muted small">ElevenLabs · vozes com IA</div>
            ${!vr.eleven_on ? '<div class="kpi-v">—</div><div class="muted small">Chave não ligada.</div>'
              : el?.error ? `<div class="muted small">${esc(el.error)}</div>`
              : el?.limit ? `<div class="kpi-v">${num(elLeft)}</div><div class="muted small">caracteres restantes de ${num(el.limit)}${el.reset_at ? ` · renova em ${date(el.reset_at)}` : ''}${el.fake ? ' (teste)' : ''}</div>
                <div class="vz-bar"><span style="width:${elPct}%" class="${elPct <= d.settings.eleven_low_pct ? 'low' : ''}"></span></div>` : '<div class="muted small">Sem dados.</div>'}
          </div>
          <div class="card card-pad"><div class="muted small">MiniMax · clonagem (saldo estimado)</div>
            ${mm ? `<div class="kpi-v ${mm.left <= d.settings.minimax_low ? 'vz-low' : ''}">${rs(mm.left)}</div><div class="muted small">${rs(mm.informed)} informados em ${date(mm.informed_at)} − ${rs(mm.used)} gastos desde então</div>`
              : '<div class="kpi-v">—</div><div class="muted small">Informe o saldo que aparece no painel da MiniMax para o sistema acompanhar.</div>'}
            <button class="btn btn-sm" data-mmbal style="margin-top:8px">${icon('plus')} Informar saldo / recarga</button>
          </div>
        </div>
        <div class="card"><div class="card-pad"><h2>Resultado por mês</h2>
          <p class="muted small">Cobrado = tokens gastos pelos clientes × preço do token. Custo real = o que a ElevenLabs e a MiniMax cobram de você pelo mesmo uso, e a GPU do Zayed Voz. Áudios repetidos são reaproveitados e não geram custo. O uso da sua própria conta (ilimitada) entra só como custo.</p>
          ${vr.costs_set ? '' : `<div class="notice">${icon('alert')}<span>Preencha os custos acima para o relatório calcular o lucro.</span></div>`}</div>
          ${vr.months.length ? `<table class="table"><thead><tr><th>Mês</th><th>Caracteres ElevenLabs</th><th>Caracteres MiniMax</th><th>Caracteres Zayed Voz</th><th>Clonagens</th><th>Pacotes vendidos</th><th>Cobrado</th><th>Custo real</th><th>Lucro</th></tr></thead><tbody>
            ${vr.months.map((m) => `<tr><td>${month(m.month)}</td><td>${num(m.eleven_chars)}</td><td>${num(m.minimax_chars)}</td><td>${num(m.zayedvoz_chars || 0)}</td><td>${num(m.clones)}</td>
              <td>${m.packs ? `${num(m.packs)} · ${brl(m.packs_cents)}` : '—'}</td><td>${rs(m.charged)}</td><td>${rs(m.cost)}</td><td class="${m.profit < 0 ? 'vz-low' : 'vz-ok'}"><b>${rs(m.profit)}</b></td></tr>`).join('')}
          </tbody></table>` : '<div class="card-pad muted">Nenhum uso de voz ainda.</div>'}
        </div>`;
    }

    // ---------- Parceiros: pedidos, aprovação e comissões ----------
    const parceiros = () => `<div id="affBox"><div class="card card-pad muted">Carregando…</div></div>`;
    async function loadAff() {
      let a;
      try {
        a = await api('/admin/affiliates');
      } catch (er) {
        $('#affBox').innerHTML = `<div class="card card-pad">${esc(er.message)}</div>`;
        return;
      }
      const ST = { pending: ['Aguardando', 'warn'], approved: ['Aprovado', 'ok'], rejected: ['Recusado', ''] };
      const CS = { pending: ['Pendente', 'warn'], paid: ['Pago', 'ok'], canceled: ['Cancelada', ''] };
      const pend = a.affiliates.filter((x) => x.aff_status === 'pending').length;
      $('#affBox').innerHTML = `<form class="card card-pad aff-set" id="affSet">
          <div><h2>Comissão dos parceiros</h2><p class="muted small">Porcentagem sobre a primeira assinatura paga de cada pessoa que se cadastrar pelo link de um parceiro aprovado. Você paga por Pix e marca como pago aqui.</p></div>
          <div class="aff-set-row"><div class="field" style="margin:0;max-width:160px"><label>Comissão (%)</label><input class="input" type="number" min="0" max="90" name="pct" value="${a.pct}" /></div><button class="btn btn-primary" type="submit">Salvar</button></div>
        </form>
        <div class="card"><div class="card-pad"><h2>Parceiros ${pend ? `<span class="badge warn">${pend} aguardando</span>` : ''}</h2></div>
          ${a.affiliates.length ? `<table class="table"><thead><tr><th>Cliente</th><th>Situação</th><th>Chave Pix</th><th>Cadastros</th><th>Assinaram</th><th>A pagar</th><th>Pago</th><th></th></tr></thead><tbody>
            ${a.affiliates.map((x) => `<tr><td><b>${esc(x.name)}</b><div class="muted small">${esc(x.email)}${x.aff_requested_at ? ` · pediu em ${date(x.aff_requested_at)}` : ''}</div></td>
              <td><span class="badge ${ST[x.aff_status]?.[1] || ''}">${ST[x.aff_status]?.[0] || x.aff_status}</span>${x.ref_code && x.aff_status === 'approved' ? `<div class="muted small">código ${esc(x.ref_code)}</div>` : ''}</td>
              <td>${x.aff_pix ? `<span class="mono">${esc(x.aff_pix)}</span>` : '<span class="muted">—</span>'}</td>
              <td>${num(x.referred)}</td><td>${num(x.converted)}</td><td>${brl(x.pending_cents)}</td><td>${brl(x.paid_cents)}</td>
              <td class="nowrap">${x.aff_status !== 'approved' ? `<button class="btn btn-sm btn-primary" data-aff="${x.id}" data-act="approve">Aprovar</button>` : ''}
                ${x.aff_status !== 'rejected' ? `<button class="btn btn-sm btn-ghost" data-aff="${x.id}" data-act="reject">${x.aff_status === 'approved' ? 'Descredenciar' : 'Recusar'}</button>` : ''}</td></tr>`).join('')}
          </tbody></table>` : '<div class="card-pad muted">Nenhum pedido de parceria ainda. Os clientes pedem em Indique e Ganhe.</div>'}
        </div>
        <div class="card"><div class="card-pad"><h2>Comissões</h2><p class="muted small">Geradas quando a pessoa indicada paga a primeira assinatura.</p></div>
          ${a.commissions.length ? `<table class="table"><thead><tr><th>Parceiro</th><th>Indicado</th><th>Assinatura</th><th>Comissão</th><th>Situação</th><th></th></tr></thead><tbody>
            ${a.commissions.map((c) => `<tr><td><b>${esc(c.affiliate_name)}</b>${c.aff_pix ? `<div class="muted small mono">${esc(c.aff_pix)}</div>` : '<div class="muted small">sem chave Pix</div>'}</td>
              <td>${esc(c.referred_name || 'conta removida')}<div class="muted small">${date(c.created_at)}</div></td>
              <td>${brl(c.base_cents)}</td><td><b>${brl(c.amount_cents)}</b> <span class="muted small">(${c.pct}%)</span></td>
              <td><span class="badge ${CS[c.status][1]}">${CS[c.status][0]}</span>${c.paid_at ? `<div class="muted small">${date(c.paid_at)}</div>` : ''}</td>
              <td class="nowrap">${c.status === 'pending' ? `<button class="btn btn-sm btn-primary" data-com="${c.id}" data-act="paid">Marcar como pago</button><button class="btn btn-sm btn-ghost" data-com="${c.id}" data-act="cancel">Cancelar</button>`
                : `<button class="btn btn-sm btn-ghost" data-com="${c.id}" data-act="pending">Voltar para pendente</button>`}</td></tr>`).join('')}
          </tbody></table>` : '<div class="card-pad muted">Nenhuma comissão ainda.</div>'}
        </div>`;
    }

    const ajustes = () => {
      const s = d.settings;
      return `<form class="card card-pad" id="setForm" style="max-width:720px">
        <h2>Teste grátis</h2>
        <div class="grid-2">
          <div class="field"><label>Horas de teste grátis para contas novas</label><input class="input" type="number" min="0" max="2160" name="trial_hours" value="${s.trial_hours}" /><span class="hint">48 = 2 dias. Quando acaba, o sistema trava até a pessoa contratar um plano. 0 = sem teste.</span></div>
          <div class="field"><label>Plano usado no teste</label><select class="select" name="trial_plan_id">${d.plans.map((p) => `<option value="${p.id}" ${p.id === s.trial_plan_id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div>
          <div class="field"><label>Tokens de voz no teste</label><input class="input" type="number" min="0" name="trial_tokens" value="${s.trial_tokens}" /></div>
          <div class="field"><label>Custo para clonar uma voz (tokens)</label><input class="input" type="number" min="0" name="clone_cost" value="${s.clone_cost}" /></div>
        </div>
        <h2>Números de WhatsApp extras</h2>
        <div class="field" style="max-width:320px"><label>Preço de cada número extra, por mês (R$)</label><input class="input" inputmode="decimal" name="extra_number_price" value="${(s.extra_number_cents / 100).toFixed(2).replace('.', ',')}" />
          <span class="hint">Na Assinatura, o cliente escolhe quantos números quer em cada plano. Cada número além dos inclusos soma este valor por mês (×12 no plano anual). 0 = sem números extras.</span></div>
        <h2>Voz com IA</h2>
        <p class="muted small">ElevenLabs = vozes prontas com IA. MiniMax = clonagem de voz. Uma chave só, da sua conta em cada serviço: os clientes não colocam chave, eles gastam tokens comprados de você. Libere cada uma por plano em Planos › Funções liberadas.</p>
        <div class="grid-2">
          <div class="field"><label>Chave da ElevenLabs (vozes com IA) ${s.eleven_key_hint ? `(atual: ${esc(s.eleven_key_hint)})` : s.eleven_env ? '(usando a do .env)' : '(não configurada)'}</label>
            <input class="input" type="password" autocomplete="off" name="eleven_key" placeholder="${s.eleven_key_hint ? 'Deixe vazio para manter' : 'sk_…'}" /></div>
          <div class="field"><label>Chave da MiniMax (clonagem) ${s.minimax_key_hint ? `(atual: ${esc(s.minimax_key_hint)})` : s.minimax_env ? '(usando a do .env)' : '(não configurada)'}</label>
            <input class="input" type="password" autocomplete="off" name="minimax_key" placeholder="${s.minimax_key_hint ? 'Deixe vazio para manter' : 'chave da API da MiniMax'}" /></div>
        </div>
        <h2>Atendente com IA</h2>
        <p class="muted small">A IA (Claude, da Anthropic) aprende com as conversas de cada número e responde os clientes. Uma chave só, da sua conta na Anthropic (console.anthropic.com › API Keys): os clientes compram pacotes de respostas à parte (aba Atendente IA), por Pix.</p>
        <div class="grid-2">
          <div class="field"><label>Chave da Anthropic ${s.anthropic_key_hint ? `(atual: ${esc(s.anthropic_key_hint)})` : s.anthropic_env ? '(usando a do .env)' : '(não configurada)'}</label>
            <input class="input" type="password" autocomplete="off" name="anthropic_key" placeholder="${s.anthropic_key_hint ? 'Deixe vazio para manter' : 'sk-ant-…'}" /></div>
          <div></div>
          <div class="field"><label>Créditos a cada 100 mensagens lidas</label><input class="input" type="number" min="0" name="ai_learn_cost" value="${s.ai_learn_cost}" /><span class="hint">Quando a IA aprende com as conversas de um número. Cada resposta para um cliente gasta 1 crédito. Os pacotes ficam na aba Atendente IA.</span></div>
          <div class="field"><label>Máximo de mensagens que a IA lê de uma vez</label><input class="input" type="number" min="0" name="ai_learn_max" value="${s.ai_learn_max}" /><span class="hint">Ao aprender, ela lê só as mais recentes até este total (vale para todas as contas, inclusive a sua). Cada 1.000 mensagens custam cerca de US$ 0,45 no Claude. 0 = sem limite.</span></div>
          <div class="field"><label>Créditos do teste grátis da IA</label><input class="input" type="number" min="0" name="ai_trial_credits" value="${s.ai_trial_credits}" /><span class="hint">Cada conta ganha uma vez, ao abrir o Atendente IA (só depois que a chave da Anthropic estiver colocada). 0 desliga o teste.</span></div>
          <div class="field"><label>Conversas que a IA lê no teste</label><input class="input" type="number" min="0" name="ai_trial_chats" value="${s.ai_trial_chats}" /><span class="hint">No teste ela importa e lê só as conversas mais recentes, até este total por conta. É o que mais pesa no custo e no tempo. O cliente vê esse limite na tela.</span></div>
          <div class="field"><label>Mensagens de cada conversa no teste</label><input class="input" type="number" min="5" name="ai_trial_per_chat" value="${s.ai_trial_per_chat}" /><span class="hint">Das conversas lidas no teste, ela usa só as mensagens mais recentes de cada uma.</span></div>
          <div class="field"><label>Avisar quando o saldo da Anthropic ficar abaixo de (US$)</label><input class="input" inputmode="decimal" name="anthropic_low" value="${String(s.anthropic_low).replace('.', ',')}" /><span class="hint">O saldo é informado na aba Atendente IA.</span></div>
          <div class="field"><label>Dólar (R$) para calcular o custo</label><input class="input" inputmode="decimal" name="ai_usd_brl" value="${String(s.ai_usd_brl).replace('.', ',')}" /><span class="hint">A Anthropic cobra em dólar. Usado só no relatório de custo da aba Atendente IA.</span></div>
        </div>
        <h2>Pagamento</h2>
        <div class="notice">${icon(d.payment.mercadopago ? 'check' : 'alert')}<span>${d.payment.mercadopago
          ? `Mercado Pago ligado (Pix). ${d.payment.public_url.startsWith('https://') ? 'Avisos automáticos ativos.' : 'Defina PUBLIC_URL com https:// no .env para a confirmação chegar na hora; sem isso o sistema confere sozinho enquanto o cliente está na tela do Pix.'}`
          : d.payment.fake ? 'Modo de teste: os Pix são de mentira e podem ser simulados.' : 'Pagamento não configurado. Cole o Access Token do Mercado Pago na aba Pagamentos.'}</span></div>
        <button class="btn btn-primary" type="submit">Salvar ajustes</button>
      </form>
      <div class="card card-pad" style="max-width:720px;margin-top:16px">
        <h2>Login com Facebook (Meta Ads dos clientes)</h2>
        <p class="muted small">Cadastre aqui, uma vez só, o app da Meta do Zayed AI. Depois disso, cada cliente conecta os anúncios só clicando em <b>Entrar com o Facebook</b> e escolhendo a conta.</p>
        <div id="metaAppState" class="muted small">Carregando…</div>
        <details class="t17-more"><summary>Como criar o app (uma vez)</summary>
          <ol class="meta-steps">
            <li>Em <b>developers.facebook.com › Meus apps › Criar app</b>, escolha o tipo <b>Empresa</b> e ligue ao seu portfólio empresarial.</li>
            <li>Adicione o produto <b>Login do Facebook para empresas</b>. Em <b>URIs de redirecionamento do OAuth válidos</b>, cole: <button type="button" class="btn btn-sm" id="metaCopy">${icon('copy', 'mini')} Copiar endereço</button></li>
            <li>Opcional: em Login do Facebook para empresas › Configurações, crie uma configuração com <b>ads_read</b> e <b>business_management</b> e cole o Config ID abaixo (o acesso dos clientes não vence).</li>
            <li>Para qualquer cliente conseguir entrar: verifique a empresa e peça na <b>Análise do app</b> o acesso avançado a <b>ads_read</b> e <b>business_management</b>. Até a Meta aprovar, só entra quem tem função no app (você e quem você adicionar como testador).</li>
          </ol>
        </details>
        <form id="metaAppForm">
          <div class="grid-2">
            <div class="field"><label>ID do app</label><input class="input" name="app_id" inputmode="numeric" autocomplete="off" placeholder="Configurações › Básico" /></div>
            <div class="field"><label>Chave secreta do app</label><input class="input" type="password" name="app_secret" autocomplete="new-password" placeholder="Configurações › Básico" /></div>
            <div class="field"><label>Config ID (opcional)</label><input class="input" name="config_id" inputmode="numeric" autocomplete="off" placeholder="opcional" /></div>
          </div>
          <div style="display:flex;gap:8px;margin-top:4px"><button class="btn btn-primary" type="submit">Salvar app</button><button class="btn btn-ghost btn-danger" type="button" id="metaAppOff" hidden>Remover</button></div>
        </form>
      </div>
      <div class="card card-pad" style="max-width:720px;margin-top:16px">
        <h2>Google Agenda dos clientes</h2>
        <p class="muted small">Cadastre aqui, uma vez só, o app do Google do Zayed AI. Depois disso, cada cliente conecta a agenda em <b>Atendente IA</b> só clicando em <b>Conectar Google Agenda</b>, e a IA passa a consultar e marcar horários.</p>
        <div id="googleAppState" class="muted small">Carregando…</div>
        <details class="t17-more"><summary>Como criar o app (uma vez)</summary>
          <ol class="meta-steps">
            <li>Em <b>console.cloud.google.com</b>, crie um projeto (ex.: Zayed AI) e, em <b>APIs e serviços › Biblioteca</b>, ative a <b>Google Calendar API</b>.</li>
            <li>Em <b>Tela de consentimento OAuth</b> (Google Auth Platform), escolha <b>Externo</b>, preencha nome, e-mail e logo, e adicione o escopo <b>…/auth/calendar.events</b>.</li>
            <li>Em <b>Credenciais › Criar credenciais › ID do cliente OAuth</b>, tipo <b>Aplicativo da Web</b>. Em <b>URIs de redirecionamento autorizados</b>, cole: <button type="button" class="btn btn-sm" id="googleCopy">${icon('copy', 'mini')} Copiar endereço</button></li>
            <li>Copie o <b>ID do cliente</b> e a <b>Chave secreta do cliente</b> para os campos abaixo.</li>
            <li>Enquanto o app estiver em <b>Teste</b>, só conectam os e-mails que você adicionar como <b>usuários de teste</b> (até 100). Para qualquer cliente conectar, clique em <b>Publicar app</b> e peça a verificação do Google (a agenda é um acesso sensível).</li>
          </ol>
        </details>
        <form id="googleAppForm">
          <div class="grid-2">
            <div class="field"><label>ID do cliente</label><input class="input" name="client_id" autocomplete="off" placeholder="….apps.googleusercontent.com" /></div>
            <div class="field"><label>Chave secreta do cliente</label><input class="input" type="password" name="client_secret" autocomplete="new-password" placeholder="GOCSPX-…" /></div>
          </div>
          <div style="display:flex;gap:8px;margin-top:4px"><button class="btn btn-primary" type="submit">Salvar app</button><button class="btn btn-ghost btn-danger" type="button" id="googleAppOff" hidden>Remover</button></div>
        </form>
      </div>
      <div class="card card-pad" style="max-width:720px;margin-top:16px">
        <h2>E-mails automáticos</h2>
        <p class="muted small">Quando o plano ou o teste grátis de um cliente vence e o WhatsApp dele continua conectado, o sistema manda um aviso por dia para o e-mail do cadastro ("Faltam 3 dias para desconectarmos seu WhatsApp"). No fim do prazo, desconecta o número e avisa. Se o cliente renovar no meio do caminho, os avisos param.</p>
        <div id="mailState" class="muted small">Carregando…</div>
        <form id="mailForm">
          <div class="grid-2">
            <div class="field"><label>Servidor SMTP</label><input class="input" name="smtp_host" autocomplete="off" placeholder="smtp.gmail.com" /></div>
            <div class="field"><label>Porta</label><input class="input" name="smtp_port" inputmode="numeric" placeholder="587" /></div>
            <div class="field"><label>Usuário</label><input class="input" name="smtp_user" autocomplete="off" placeholder="seu e-mail de envio" /></div>
            <div class="field"><label>Senha</label><input class="input" type="password" name="smtp_pass" autocomplete="new-password" /></div>
            <div class="field"><label>Remetente</label><input class="input" name="smtp_from" placeholder='Zayed AI &lt;nao-responda@seudominio.com&gt;' /></div>
            <div class="field"><label>Dias até desconectar</label><input class="input" type="number" min="1" max="30" name="grace_days" /><span class="hint">Contados a partir do vencimento. Um aviso por dia.</span></div>
          </div>
          <div class="field"><label>Link do botão "Renovar agora"</label><input class="input" name="renew_url" placeholder="https://seusite.com/app/configuracoes/assinatura" /><span class="hint">A página de Assinatura do painel, com https://.</span></div>
          <label class="check-row"><input type="checkbox" name="license_notices" /> Avisar e desconectar automaticamente as contas vencidas</label>
          <span class="hint">No Gmail, use uma senha de app (Conta Google › Segurança › Senhas de app), não a senha normal.</span>
          <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap"><button class="btn btn-primary" type="submit">Salvar</button><button class="btn" type="button" id="mailTest">Enviar e-mail de teste para mim</button></div>
        </form>
      </div>
      <div class="card card-pad" style="max-width:720px;margin-top:16px">
        <h2>Rastreio de encomendas</h2>
        <p class="muted small">Com isso ligado, seus clientes colocam o código de rastreio nos pedidos e o sistema acompanha a entrega sozinho, avisando a cada movimentação.</p>
        <div id="correiosState" class="muted small">Carregando…</div>
        <form id="t17Form">
          <h3 class="t17-h">17TRACK <span class="badge ok">recomendado</span></h3>
          <p class="muted small">Rastreia qualquer código dos Correios (e de outras transportadoras), mesmo sem contrato: serve para os códigos que você recebe do produtor. Conta nova ganha 200 códigos grátis; depois, planos pagos. Cada código novo gasta 1 crédito, uma vez só.</p>
          <div class="field"><label>Chave da API do 17TRACK</label><input class="input" type="password" name="key" autocomplete="off" placeholder="Painel do 17TRACK › API › Settings" /></div>
          <span class="hint">Onde pegar: api.17track.net › crie a conta › Settings › copie a chave (Security Key).</span>
          <div style="display:flex;gap:8px;margin-top:10px"><button class="btn btn-primary" type="submit">Salvar e testar</button><button class="btn btn-ghost btn-danger" type="button" id="t17Off" hidden>Desligar</button></div>
        </form>
        <details class="t17-more"><summary>Tenho contrato com os Correios (opcional)</summary>
        <form id="correiosForm">
          <p class="muted small">A API oficial dos Correios só rastreia objetos postados pelo seu próprio contrato. Só é usada se o 17TRACK não estiver ligado.</p>
          <div class="grid-2">
            <div class="field"><label>Usuário do Meu Correios</label><input class="input" name="user" autocomplete="off" placeholder="CPF/CNPJ ou usuário" /></div>
            <div class="field"><label>Código de acesso à API</label><input class="input" type="password" name="key" autocomplete="off" placeholder="Gerado no CWS dos Correios" /></div>
            <div class="field"><label>Cartão de postagem</label><input class="input" name="card" inputmode="numeric" autocomplete="off" placeholder="Número do cartão do contrato" /></div>
          </div>
          <div style="display:flex;gap:8px;margin-top:4px"><button class="btn" type="submit">Salvar e testar</button><button class="btn btn-ghost btn-danger" type="button" id="correiosOff" hidden>Desligar</button></div>
        </form></details>
      </div>`;
    };
    async function loadMetaApp() {
      const box = $('#metaAppState');
      if (!box) return;
      try {
        const m = await api('/admin/meta-app');
        box.innerHTML = m.ready ? `<div class="notice">${icon('check')}<span>Login com Facebook liberado para os clientes (app ${esc(m.app_id)}${m.config_id ? ', com Config ID' : ''}${m.from_env ? ', pelo .env' : ''}).</span></div>`
          : `<div class="notice">${icon('alert')}<span>Login com Facebook ainda não liberado: os clientes veem o botão desativado.</span></div>`;
        const f = $('#metaAppForm');
        f.app_id.value = m.app_id || '';
        f.config_id.value = m.config_id || '';
        f.app_secret.placeholder = m.has_secret ? '•••••••• (guardada; deixe em branco para manter)' : 'Configurações › Básico';
        $('#metaAppOff').hidden = !m.ready || m.from_env;
        if (query().get('meta_setup') && !m.ready) {
          const card = box.closest('.card');
          card.querySelector('details').open = true;
          card.classList.add('flash');
          card.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      } catch (er) {
        box.textContent = er.message;
      }
    }
    async function loadGoogleApp() {
      const box = $('#googleAppState');
      if (!box) return;
      try {
        const g = await api('/admin/google-app');
        box.innerHTML = g.ready ? `<div class="notice">${icon('check')}<span>Google Agenda liberada para os clientes${g.from_env ? ' (pelo .env)' : ''}.</span></div>`
          : `<div class="notice">${icon('alert')}<span>Google Agenda ainda não liberada: os clientes veem o aviso de que não está disponível.</span></div>`;
        const f = $('#googleAppForm');
        f.client_id.value = g.client_id || '';
        f.client_secret.placeholder = g.has_secret ? '•••••••• (guardada; deixe em branco para manter)' : 'GOCSPX-…';
        $('#googleAppOff').hidden = !g.ready || g.from_env;
        if (query().get('google_setup') && !g.ready) {
          const card = box.closest('.card');
          card.querySelector('details').open = true;
          card.classList.add('flash');
          card.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      } catch (er) {
        box.textContent = er.message;
      }
    }
    async function loadMail() {
      const box = $('#mailState');
      if (!box) return;
      try {
        const m = await api('/admin/mail');
        box.innerHTML = m.ready ? `<div class="notice">${icon('check')}<span>E-mail ligado: os avisos saem de ${esc(m.from)}.${m.renew_url ? '' : ' Falta o link de renovação.'}</span></div>`
          : `<div class="notice">${icon('alert')}<span>E-mail ainda não configurado: os clientes vencidos não recebem aviso.</span></div>`;
        const f = $('#mailForm');
        f.smtp_host.value = m.host || '';
        f.smtp_port.value = m.port || 587;
        f.smtp_user.value = m.user || '';
        f.smtp_from.value = m.from || '';
        f.grace_days.value = m.grace_days;
        f.renew_url.value = m.renew_url || '';
        f.license_notices.checked = !!m.notices_on;
        f.smtp_pass.placeholder = m.pass_set ? '•••••••• (guardada; deixe em branco para manter)' : '';
      } catch (er) {
        box.textContent = er.message;
      }
    }
    async function loadCorreios() {
      const box = $('#correiosState');
      if (!box) return;
      try {
        const c = await api('/admin/correios');
        const q = c.quota && !c.quota.error ? ` · créditos: <b>${num(c.quota.quota_remain)}</b> de ${num(c.quota.quota_total)}` : c.quota?.error ? ` · ${esc(c.quota.error)}` : '';
        box.innerHTML = c.provider === '17track' ? `<div class="notice">${icon('check')}<span>Rastreio ligado pelo 17TRACK (${esc(c.track17_hint || '.env')})${q}.</span></div>`
          : c.provider === 'correios' ? `<div class="notice">${icon('check')}<span>Rastreio ligado pela API dos Correios (usuário ${esc(c.user)}). Lembre: ela só rastreia objetos do seu contrato.</span></div>`
          : `<div class="notice">${icon('alert')}<span>${c.fake ? 'Modo de teste: o rastreio está sendo simulado. ' : ''}Rastreio desligado. Ligue o 17TRACK abaixo.</span></div>`;
        $('#t17Off').hidden = !c.track17 || c.track17_env;
        $('#correiosOff').hidden = !c.correios || c.from_env;
      } catch (er) {
        box.textContent = er.message;
      }
    }

    // Aumentar os números do plano de um cliente: com cobrança proporcional (ele paga no painel) ou liberando na hora.
    function numbersModal(a) {
      const o = a.numbers_offer;
      const p = modal({
        title: `Números de WhatsApp · ${a.name}`,
        body: `<p class="muted small">Plano ${esc(a.plan || '')} até ${date(a.plan_until)} · hoje com <b>${a.numbers}</b> ${a.numbers === 1 ? 'número' : 'números'}.</p>
          ${o ? `<div class="notice">${icon('clock')}<span>Já existe uma cobrança esperando o cliente: ${o.total} números por <b>${esc(o.amount)}</b>. <button type="button" class="btn btn-sm btn-ghost" data-cancel-offer>Cancelar cobrança</button></span></div>` : ''}
          <div class="num-pick"><div><b>Passar para</b><span class="muted small" id="nqHint">números no total</span></div>
            <div class="stepper"><button type="button" data-step="-1">−</button><b id="nqVal">${o ? o.total : a.numbers + 1}</b><button type="button" data-step="1">+</button></div></div>
          <div class="nq-box" id="nqBox"><span class="spinner sm"></span></div>
          <label class="check-row"><input type="radio" name="mode" value="charge" checked /> <span><b>Cobrar do cliente</b>: ele vê um aviso no painel e paga por Pix ou cartão; os números são liberados na hora em que o pagamento for confirmado.</span></label>
          <div class="field" id="nqAmountField" style="margin-left:28px"><label>Valor a cobrar (R$)</label><input class="input" name="amount" inputmode="decimal" placeholder="valor sugerido" /><span class="hint">Deixe vazio para usar o valor sugerido acima.</span></div>
          <label class="check-row"><input type="radio" name="mode" value="free" /> <span><b>Liberar agora, sem cobrar</b> (já recebeu por fora, ou é cortesia)</span></label>`,
        confirm: 'Aplicar',
        onConfirm: async (f) => {
          const total = Number(f.querySelector('#nqVal').textContent);
          const r = await api(`/admin/accounts/${a.id}/numbers`, { method: 'POST', body: { total, mode: f.mode.value, amount: f.amount.value } });
          toast(r.applied ? `Pronto: agora a conta tem ${r.total} números.` : `Cobrança de ${r.amount} criada. O cliente vai ver o aviso para pagar.`);
          await load();
        },
      });
      const f = document.querySelector('.modal-back:last-child form');
      let total = Number(f.querySelector('#nqVal').textContent);
      const quote = async () => {
        f.querySelector('#nqVal').textContent = total;
        const box = f.querySelector('#nqBox');
        try {
          const q = await api(`/admin/accounts/${a.id}/numbers?total=${total}`);
          total = q.total;
          f.querySelector('#nqVal').textContent = q.total;
          box.innerHTML = q.add > 0
            ? `${q.add} ${q.add === 1 ? 'número a mais' : 'números a mais'} × R$ ${money(q.unit_cents)}/mês × ${q.months} ${q.months === 1 ? 'mês restante' : 'meses restantes'} (${q.days_left} dias até o fim do plano) = <b>R$ ${money(q.amount_cents)}</b>`
            : q.add < 0 ? `Vai diminuir ${-q.add} ${q.add === -1 ? 'número' : 'números'}. Isso é feito na hora, sem cobrança nem devolução.` : 'É a mesma quantidade que o cliente já tem.';
          f.amount.placeholder = q.add > 0 ? money(q.amount_cents) : '';
          f.querySelector('#nqAmountField').hidden = q.add <= 0;
        } catch (er) {
          box.textContent = er.message;
        }
      };
      f.querySelectorAll('[data-step]').forEach((b) => (b.onclick = () => { total = Math.max(1, total + Number(b.dataset.step)); quote(); }));
      f.querySelector('[data-cancel-offer]')?.addEventListener('click', async () => {
        await api(`/admin/accounts/${a.id}/numbers`, { method: 'POST', body: { mode: 'cancel' } });
        toast('Cobrança cancelada.');
        f.querySelector('[data-cancel]').click();
        await load();
      });
      quote();
      return p;
    }

    function planForm(p = {}) {
      return `<div class="grid-2">
        <div class="field"><label>Nome</label><input class="input" name="name" value="${esc(p.name || '')}" /></div>
        <div class="field"><label>Preço (R$)</label><input class="input" name="price" inputmode="decimal" value="${p.price_cents ? money(p.price_cents) : ''}" placeholder="97,00" /></div>
        <div class="field"><label>Preço anual (R$)</label><input class="input" name="annual_price" inputmode="decimal" value="${p.annual_price_cents ? money(p.annual_price_cents) : ''}" placeholder="970,00" /><span class="hint">Vale 365 dias. Vazio = sem opção anual.</span></div>
        <div class="field"></div>
        <div class="field" style="grid-column:1/-1"><label>Descrição curta</label><input class="input" name="description" value="${esc(p.description || '')}" /></div>
        <div class="field"><label>Dias de validade</label><input class="input" type="number" name="days" value="${p.days || 30}" /></div>
        <div class="field"><label>Ordem na tela</label><input class="input" type="number" name="position" value="${p.position || 0}" /></div>
        <div class="field"><label>Números de WhatsApp</label><input class="input" type="number" name="max_connections" value="${p.max_connections || 1}" /></div>
        <div class="field"><label>Pessoas na equipe</label><input class="input" type="number" name="max_members" value="${p.max_members || 1}" /></div>
        <div class="field"><label>Vozes clonadas</label><input class="input" type="number" name="max_voices" value="${p.max_voices || 0}" /></div>
        <div class="field"><label>Tokens de voz por período</label><input class="input" type="number" name="monthly_tokens" value="${p.monthly_tokens || 0}" /></div>
      </div>
      <div class="field"><label>Funções (uma por linha)</label><textarea class="input" name="features" rows="7" placeholder="Uma função por linha">${esc(p.custom_features ? (p.features || []).join('\n') : '')}</textarea>
        <span class="hint">Aparecem no card do plano com um ✓. Deixe vazio para usar a lista padrão${p.features?.length && !p.custom_features ? ': ' + esc(p.features.join(' · ')) : ''}.</span></div>
      <div class="field"><label>Funções liberadas neste plano</label>
        <div class="feat-checks">${[['flows', 'Fluxos de automação com editor visual, sem precisar programar'], ['tags', 'Etiquetas'], ['audio', 'Envio de áudios'], ['image', 'Envio de imagens e vídeos'], ['file', 'Envio de arquivos'], ['ai_voice', 'Vozes com IA (ElevenLabs)'], ['voice_clone', 'Clonagem de voz (MiniMax)'], ['ai_agent', 'Pode comprar o Atendente IA'], ['sales_funnel', 'Funil de vendas pronto (modelo nas Automações)']]
          .map(([k, l]) => `<label class="check-row"><input type="checkbox" name="allow_${k}" ${p.allows?.[k] === false ? '' : 'checked'} /> <span>${l}</span></label>`).join('')}</div>
        <span class="hint">Desmarque o que este plano não inclui. Quem tiver o plano vê a função travada, com o convite para mudar de plano.</span></div>
      <label class="check-row"><input type="checkbox" name="voice" ${p.voice ? 'checked' : ''} /> <span>Inclui voz com IA</span></label>
      <label class="check-row"><input type="checkbox" name="featured" ${p.featured ? 'checked' : ''} /> <span>Destacar como "mais escolhido"</span></label>
      <label class="check-row"><input type="checkbox" name="active" ${p.active !== false ? 'checked' : ''} /> <span>À venda (desmarque para esconder; quem já tem continua com ele)</span></label>`;
    }
    const planBody = (f) => ({
      name: f.name.value, description: f.description.value, price_cents: cents(f.price.value), days: f.days.value, position: f.position.value,
      max_connections: f.max_connections.value, max_members: f.max_members.value, max_voices: f.max_voices.value, monthly_tokens: f.monthly_tokens.value,
      voice: f.voice.checked, featured: f.featured.checked, active: f.active.checked, features: f.features.value, annual_price_cents: cents(f.annual_price.value),
      allows: Object.fromEntries(['flows', 'tags', 'audio', 'image', 'file', 'ai_voice', 'voice_clone', 'ai_agent', 'sales_funnel'].map((k) => [k, f[`allow_${k}`].checked])),
    });
    const packForm = (p = {}) => `<div class="grid-2">
        <div class="field"><label>Tokens</label><input class="input" type="number" name="tokens" value="${p.tokens || ''}" placeholder="10000" /></div>
        <div class="field"><label>Preço (R$)</label><input class="input" name="price" inputmode="decimal" value="${p.price_cents ? money(p.price_cents) : ''}" placeholder="19,90" /></div></div>
      <label class="check-row"><input type="checkbox" name="featured" ${p.featured ? 'checked' : ''} /> <span>Destacar como "mais vendido"</span></label>
      <label class="check-row"><input type="checkbox" name="active" ${p.active !== false ? 'checked' : ''} /> <span>À venda</span></label>`;
    const packBody = (f) => ({ tokens: f.tokens.value, price_cents: cents(f.price.value), featured: f.featured.checked, active: f.active.checked });
    const aiPackForm = (p = {}) => `<div class="grid-2">
        <div class="field"><label>Respostas da IA</label><input class="input" type="number" name="credits" value="${p.credits || ''}" placeholder="600" /></div>
        <div class="field"><label>Preço (R$)</label><input class="input" name="price" inputmode="decimal" value="${p.price_cents ? money(p.price_cents) : ''}" placeholder="179,90" /></div></div>
      <label class="check-row"><input type="checkbox" name="featured" ${p.featured ? 'checked' : ''} /> <span>Destacar como "mais escolhido"</span></label>
      <label class="check-row"><input type="checkbox" name="active" ${p.active !== false ? 'checked' : ''} /> <span>À venda</span></label>`;

    root.addEventListener('click', async (e) => {
      const t = e.target.closest('[data-tab]');
      if (t) {
        tab = t.dataset.tab;
        history.replaceState({}, '', url(`/app/admin?aba=${tab}`));
        return draw();
      }
      try {
        if (e.target.closest('#metaCopy')) {
          await navigator.clipboard.writeText(location.origin + (window.ZBASE || '') + '/fb.html').catch(() => {});
          return toast('Endereço copiado. Cole no app da Meta.');
        }
        if (e.target.id === 'mailTest') {
          e.target.disabled = true;
          try {
            const r = await api('/admin/mail/test', { method: 'POST' });
            toast(r.fake ? 'Modo de teste: o e-mail foi salvo em data/outbox.' : `E-mail de teste enviado para ${r.to}.`);
          } catch (er) {
            toast(er.message, 'error');
          }
          e.target.disabled = false;
          return;
        }
        if (e.target.closest('#googleCopy')) {
          await navigator.clipboard.writeText(location.origin + (window.ZBASE || '') + '/google.html').catch(() => {});
          return toast('Endereço copiado. Cole no Google Cloud.');
        }
        if (e.target.id === 'googleAppOff') {
          await api('/admin/google-app', { method: 'PUT', body: { remove: true } }).catch((er) => toast(er.message, 'error'));
          return loadGoogleApp();
        }
        if (e.target.id === 'metaAppOff') {
          await api('/admin/meta-app', { method: 'PUT', body: { remove: true } }).catch((er) => toast(er.message, 'error'));
          return loadMetaApp();
        }
        if (e.target.id === 't17Off') {
          await api('/admin/track17', { method: 'PUT', body: { remove: true } });
          toast('17TRACK desligado.');
          return loadCorreios();
        }
        if (e.target.id === 'correiosOff') {
          await api('/admin/correios', { method: 'PUT', body: { remove: true } });
          toast('Rastreio dos Correios desligado.');
          return loadCorreios();
        }
        const affB = e.target.closest('[data-aff]');
        if (affB) {
          affB.disabled = true;
          await api(`/admin/affiliates/${affB.dataset.aff}`, { method: 'POST', body: { action: affB.dataset.act } });
          toast(affB.dataset.act === 'approve' ? 'Parceiro aprovado. O link já aparece para ele.' : 'Feito.');
          return loadAff();
        }
        const comB = e.target.closest('[data-com]');
        if (comB) {
          comB.disabled = true;
          await api(`/admin/commissions/${comB.dataset.com}`, { method: 'POST', body: { action: comB.dataset.act } });
          toast(comB.dataset.act === 'paid' ? 'Comissão marcada como paga.' : 'Feito.');
          return loadAff();
        }
        if (e.target.closest('[data-anbal]')) {
          return modal({
            title: 'Saldo da Anthropic',
            body: `<div class="field"><label>Saldo que aparece agora no Console da Anthropic (US$)</label><input class="input" inputmode="decimal" name="bal" placeholder="Ex.: 10,00" /></div>
              <p class="hint">Fica em console.anthropic.com › Billing. Faça isso sempre que recarregar. A partir daqui o sistema desconta o custo real de cada uso do Claude e avisa quando estiver acabando ou quando os créditos vendidos passarem do saldo.</p>`,
            confirm: 'Salvar',
            onConfirm: async (f) => {
              await api('/admin/settings', { method: 'PUT', body: { anthropic_balance: f.bal.value } });
              toast('Saldo registrado.');
              await load();
            },
          });
        }
        if (e.target.closest('[data-mmbal]')) {
          return modal({
            title: 'Saldo da MiniMax',
            body: `<div class="field"><label>Saldo que aparece agora no painel da MiniMax (R$)</label><input class="input" inputmode="decimal" name="bal" placeholder="Ex.: 150,00" /></div>
              <p class="hint">Faça isso sempre que recarregar. A partir daqui o sistema desconta o custo de cada uso e avisa quando estiver acabando.</p>`,
            confirm: 'Salvar',
            onConfirm: async (f) => {
              await api('/admin/settings', { method: 'PUT', body: { minimax_balance: f.bal.value } });
              toast('Saldo registrado.');
              await load();
            },
          });
        }
        if (e.target.closest('[data-newplan]') || e.target.closest('[data-plan]')) {
          const p = d.plans.find((x) => x.id === Number(e.target.closest('[data-plan]')?.dataset.plan));
          return modal({ title: p ? `Editar ${p.name}` : 'Novo plano', body: planForm(p), confirm: 'Salvar', wide: true, onConfirm: async (f) => {
            await api(p ? `/admin/plans/${p.id}` : '/admin/plans', { method: p ? 'PUT' : 'POST', body: planBody(f) });
            toast('Plano salvo.');
            await load();
          } });
        }
        if (e.target.closest('[data-newpack]') || e.target.closest('[data-pack]')) {
          const p = d.packs.find((x) => x.id === Number(e.target.closest('[data-pack]')?.dataset.pack));
          return modal({ title: p ? 'Editar pacote' : 'Novo pacote', body: packForm(p), confirm: 'Salvar', onConfirm: async (f) => {
            await api(p ? `/admin/packs/${p.id}` : '/admin/packs', { method: p ? 'PUT' : 'POST', body: packBody(f) });
            toast('Pacote salvo.');
            await load();
          } });
        }
        if (e.target.closest('[data-newaipack]') || e.target.closest('[data-aipack]')) {
          const p = (d.ai_packs || []).find((x) => x.id === Number(e.target.closest('[data-aipack]')?.dataset.aipack));
          return modal({ title: p ? 'Editar pacote da IA' : 'Novo pacote da IA', body: aiPackForm(p), confirm: 'Salvar', onConfirm: async (f) => {
            await api(p ? `/admin/ai-packs/${p.id}` : '/admin/ai-packs', { method: p ? 'PUT' : 'POST', body: { credits: f.credits.value, price_cents: cents(f.price.value), featured: f.featured.checked, active: f.active.checked } });
            toast('Pacote salvo.');
            await load();
          } });
        }
        const tb = e.target.closest('[data-trial]');
        if (tb) {
          const a = d.accounts.find((x) => x.id === Number(tb.dataset.trial));
          tb.disabled = true;
          try {
            const st = await api(`/admin/accounts/${a.id}`, { method: 'POST', body: { trial_hours: Number(tb.dataset.h) } });
            toast(`Teste de ${a.name} estendido em ${tb.dataset.h} horas: vale até ${new Date(String(st.plan_until).replace(' ', 'T') + 'Z').toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}.`);
            await load();
          } catch (er) {
            toast(er.message, 'error');
            tb.disabled = false;
          }
          return;
        }
        const nb = e.target.closest('[data-nums]');
        if (nb) return numbersModal(d.accounts.find((x) => x.id === Number(nb.dataset.nums)));
        const acc = e.target.closest('[data-acc]');
        if (acc) {
          const a = d.accounts.find((x) => x.id === Number(acc.dataset.acc));
          return modal({
            title: a.name,
            body: `<p class="muted small">${esc(a.email)} · ${a.active ? `plano ${esc(a.plan || '')} até ${date(a.plan_until)}` : 'sem plano ativo'} · ${num(a.tokens)} tokens · ${num(a.ai_credits || 0)} respostas da IA</p>
              <div class="grid-2">
                <div class="field"><label>Dar plano</label><select class="select" name="plan_id"><option value="">Não mudar</option>${d.plans.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></div>
                <div class="field"><label>Por quantos dias</label><input class="input" type="number" name="days" placeholder="o padrão do plano" /></div>
                <div class="field"><label>Somar tokens</label><input class="input" type="number" name="tokens" placeholder="ex.: 5000 (ou -5000 para tirar)" /></div>
                <div class="field"><label>Somar respostas da IA</label><input class="input" type="number" name="ai_credits" placeholder="ex.: 100 (ou -100 para tirar)" /></div>
              </div>
              <label class="check-row"><input type="checkbox" name="unlimited" ${a.unlimited ? 'checked' : ''} /> <span>Liberar tudo (sem limites e sem gastar tokens)</span></label>
              ${d.me_principal ? `<label class="check-row"><input type="checkbox" name="padmin" ${a.platform_admin ? 'checked' : ''} /> <span><b>Administrador da plataforma</b>: acesso total, inclusive a esta tela de Administração</span></label>` : ''}
              <label class="check-row"><input type="checkbox" name="end_plan" /> <span>Encerrar o plano agora</span></label>`,
            confirm: 'Aplicar',
            onConfirm: async (f) => {
              if (f.padmin && f.padmin.checked !== a.platform_admin) await api(`/admin/accounts/${a.id}/role`, { method: 'POST', body: { admin: f.padmin.checked } });
              await api(`/admin/accounts/${a.id}`, { method: 'POST', body: {
                plan_id: f.plan_id.value ? Number(f.plan_id.value) : undefined, days: f.days.value || undefined,
                tokens: Number(f.tokens.value) || undefined, ai_credits_add: Number(f.ai_credits.value) || undefined, unlimited: f.unlimited.checked, end_plan: f.end_plan.checked,
              } });
              toast('Conta atualizada.');
              await load();
            },
          });
        }
        const da = e.target.closest('[data-delacc]');
        if (da) {
          const a = d.accounts.find((x) => x.id === Number(da.dataset.delacc));
          return modal({
            title: `Excluir a conta de ${a.name}?`, danger: true, confirm: 'Excluir para sempre',
            body: `<p>Apaga a conta, a equipe dela (${a.members.length} ${a.members.length === 1 ? 'pessoa' : 'pessoas'}), os números de WhatsApp, conversas, contatos, automações e arquivos. <b>Não dá para desfazer.</b></p>
              <div class="field"><label>Digite EXCLUIR para confirmar</label><input class="input" name="confirm" autocomplete="off" /></div>`,
            onConfirm: async (f) => {
              await api(`/admin/accounts/${a.id}`, { method: 'DELETE', body: { confirm: f.confirm.value.trim() } });
              toast('Conta excluída.');
              await load();
            },
          });
        }
        const dm = e.target.closest('[data-delmem]');
        if (dm) {
          const m = d.accounts.flatMap((x) => x.members).find((x) => x.id === Number(dm.dataset.delmem));
          return modal({ title: `Excluir ${m.name}?`, text: `${m.email} perde o acesso na hora. As conversas que estavam com essa pessoa voltam para a fila.`, danger: true, confirm: 'Excluir', onConfirm: async () => {
            await api(`/admin/members/${m.id}`, { method: 'DELETE' });
            toast('Usuário excluído.');
            await load();
          } });
        }
        if (e.target.closest('[data-mpdel]')) {
          return modal({ title: 'Remover o token do Mercado Pago?', text: 'Os clientes param de conseguir pagar por Pix até você colar um token de novo (ou usar o do .env do servidor).', danger: true, confirm: 'Remover', onConfirm: async () => {
            await api('/admin/mercadopago', { method: 'DELETE' });
            toast('Token removido.');
            await load();
          } });
        }
        const st = e.target.closest('[data-settle]');
        if (st) {
          return modal({ title: 'Confirmar pagamento recebido?', text: 'Use só se você recebeu este valor por fora (transferência, dinheiro). O plano ou os tokens serão liberados na hora.', confirm: 'Confirmar', onConfirm: async () => {
            await api(`/admin/payments/${st.dataset.settle}/settle`, { method: 'POST' });
            toast('Pagamento confirmado e liberado.');
            await load();
          } });
        }
      } catch (er) {
        toast(er.message, 'error');
      }
    });
    root.addEventListener('submit', async (e) => {
      if (e.target.id === 'mpForm') {
        e.preventDefault();
        const f = e.target;
        const btn = f.querySelector('[type=submit]');
        btn.disabled = true;
        try {
          await api('/admin/mercadopago', { method: 'PUT', body: { token: f.token.value.trim(), public_key: f.public_key.value.trim(), api_base: location.origin + apiUrl('') } });
          f.token.value = '';
          toast('Mercado Pago ligado. Os clientes já podem pagar por Pix.');
          await load();
        } catch (er) {
          toast(er.message, 'error');
          btn.disabled = false;
        }
        return;
      }
      if (e.target.id === 'mailForm') {
        e.preventDefault();
        const f = e.target;
        const b = f.querySelector('[type=submit]');
        b.disabled = true;
        try {
          await api('/admin/mail', { method: 'PUT', body: { smtp_host: f.smtp_host.value, smtp_port: f.smtp_port.value, smtp_user: f.smtp_user.value,
            smtp_pass: f.smtp_pass.value, smtp_from: f.smtp_from.value, grace_days: f.grace_days.value, renew_url: f.renew_url.value, license_notices: f.license_notices.checked } });
          f.smtp_pass.value = '';
          toast('E-mail salvo.');
          await loadMail();
        } catch (er) {
          toast(er.message, 'error');
        }
        b.disabled = false;
        return;
      }
      if (e.target.id === 'googleAppForm') {
        e.preventDefault();
        const f = e.target;
        const b = f.querySelector('[type=submit]');
        b.disabled = true;
        try {
          await api('/admin/google-app', { method: 'PUT', body: { client_id: f.client_id.value, client_secret: f.client_secret.value } });
          f.client_secret.value = '';
          toast('App do Google salvo. Os clientes já podem conectar a Google Agenda.');
          await loadGoogleApp();
        } catch (er) {
          toast(er.message, 'error');
        }
        b.disabled = false;
        return;
      }
      if (e.target.id === 'metaAppForm') {
        e.preventDefault();
        const f = e.target;
        const b = f.querySelector('[type=submit]');
        b.disabled = true;
        try {
          await api('/admin/meta-app', { method: 'PUT', body: { app_id: f.app_id.value, app_secret: f.app_secret.value, config_id: f.config_id.value } });
          f.app_secret.value = '';
          toast('App da Meta salvo. Os clientes já podem entrar com o Facebook.');
          await loadMetaApp();
        } catch (er) {
          toast(er.message, 'error');
        }
        b.disabled = false;
        return;
      }
      if (e.target.id === 't17Form') {
        e.preventDefault();
        const f = e.target;
        const b = f.querySelector('[type=submit]');
        b.disabled = true;
        try {
          await api('/admin/track17', { method: 'PUT', body: { key: f.key.value } });
          f.reset();
          toast('17TRACK ligado. O rastreio já funciona nos pedidos.');
          await loadCorreios();
        } catch (er) {
          toast(er.message, 'error');
        }
        b.disabled = false;
        return;
      }
      if (e.target.id === 'correiosForm') {
        e.preventDefault();
        const f = e.target;
        const b = f.querySelector('[type=submit]');
        b.disabled = true;
        try {
          await api('/admin/correios', { method: 'PUT', body: { user: f.user.value, key: f.key.value, card: f.card.value } });
          f.reset();
          toast('Correios ligado. O rastreio já funciona nos pedidos.');
          await loadCorreios();
        } catch (er) {
          toast(er.message, 'error');
        }
        b.disabled = false;
        return;
      }
      if (e.target.id === 'affSet') {
        e.preventDefault();
        try {
          await api('/admin/settings', { method: 'PUT', body: { aff_pct: e.target.pct.value } });
          toast('Comissão salva.');
          await loadAff();
        } catch (er) {
          toast(er.message, 'error');
        }
        return;
      }
      if (e.target.id === 'costForm') {
        e.preventDefault();
        const f = e.target;
        try {
          const r = await api('/admin/settings', { method: 'PUT', body: {
            cost_eleven_1k: f.cost_eleven_1k.value, cost_minimax_1k: f.cost_minimax_1k.value, cost_minimax_clone: f.cost_minimax_clone.value, cost_zayedvoz_1k: f.cost_zayedvoz_1k.value,
            margin_pct: f.margin_pct.value, auto_price: f.auto_price.checked, minimax_low: f.minimax_low.value, eleven_low_pct: f.eleven_low_pct.value,
          } });
          toast(r.priced ? `Salvo. ${r.priced.packs} pacotes recalculados e clonagem em ${num(r.priced.clone_cost)} tokens.` : 'Salvo.');
          await load();
        } catch (er) {
          toast(er.message, 'error');
        }
        return;
      }
      if (e.target.id !== 'setForm') return;
      e.preventDefault();
      const f = e.target;
      try {
        await api('/admin/settings', { method: 'PUT', body: {
          trial_hours: f.trial_hours.value, trial_plan_id: Number(f.trial_plan_id.value), trial_tokens: f.trial_tokens.value, clone_cost: f.clone_cost.value, extra_number_price: f.extra_number_price.value,
          ...(f.eleven_key.value.trim() ? { eleven_key: f.eleven_key.value.trim() } : {}),
          ...(f.minimax_key.value.trim() ? { minimax_key: f.minimax_key.value.trim() } : {}),
          ...(f.anthropic_key.value.trim() ? { anthropic_key: f.anthropic_key.value.trim() } : {}),
          ai_learn_cost: f.ai_learn_cost.value, ai_usd_brl: f.ai_usd_brl.value, ai_trial_credits: f.ai_trial_credits.value, ai_trial_chats: f.ai_trial_chats.value, ai_trial_per_chat: f.ai_trial_per_chat.value, anthropic_low: f.anthropic_low.value, ai_learn_max: f.ai_learn_max.value,
        } });
        toast('Ajustes salvos.');
        await load();
      } catch (er) {
        toast(er.message, 'error');
      }
    });

    load().catch((er) => ($('#body').textContent = er.message));
  },
};
