// Visão geral: vendas, conversas e automações no período escolhido, comparado ao período anterior.
import { openExtensionModal } from '../extension.js?v=202612120809';
import { api, auth } from '../api.js?v=202612120809';
import { icon, esc, timeLabel } from '../ui.js?v=202612120809';
import { periodPicker, periodLabel } from '../period.js?v=202612120809';
import { dayBars, hBars, bindTips, daysOf, delta, money, num, SERIES, sourceLabel } from '../charts.js?v=202612120809';

const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '—');

function checklist(s) {
  const items = [
    { done: s.whatsapp.status === 'connected', text: 'Conectar seu WhatsApp', href: '/app/configuracoes/conexoes' },
    { done: s.activeFlows > 0, text: 'Ativar sua primeira automação', href: '/app/automacoes' },
    { done: s.contacts > 0, text: 'Receber a primeira conversa', href: '/app/conversas' },
    { done: s.hasOrders || s.hasValuedTags, text: 'Ligar o webhook do checkout (vendas)', href: '/app/configuracoes/integracoes' },
  ];
  if (items.every((i) => i.done)) return '';
  return `<div class="card card-pad">
    <h2>Primeiros passos</h2>
    <p class="card-sub">Deixe seu atendimento e suas vendas rodando sozinhos.</p>
    <ul class="checklist">${items.map((i) => `
      <li class="${i.done ? 'done' : ''}">
        <span class="tick">${icon('check')}</span>
        <span class="t">${i.text}</span>
        ${i.done ? '' : `<a class="btn btn-sm" href="${i.href}" data-link>Ir</a>`}
      </li>`).join('')}</ul></div>`;
}

export default {
  mount(root) {
    setTimeout(() => { const b = root.querySelector('[data-ext]'); if (b) b.onclick = () => openExtensionModal(); }); // extensão do Chrome
    root.innerHTML = `
      <div class="page">
        <div class="page-head">
          <div>
            <h1>Visão geral</h1>
            <p id="sub">O resumo do seu negócio.</p>
          </div>
          <div class="toolbar">
            <button class="btn" data-ext>${icon('puzzle')} Como instalar a extensão</button>
            <a class="btn btn-primary" href="/app/automacoes" data-link>${icon('plus')} Nova automação</a>
          </div>
        </div>
        <div id="period" class="period-row"></div>
        <div id="ov"><div class="loading">Carregando…</div></div>
      </div>`;
    const $ = (s) => root.querySelector(s);
    bindTips(root);
    let range = periodPicker($('#period'), (r) => {
      range = r;
      load().catch(showError);
    });

    const card = (ic, label, value, foot, badge = '') => `
      <div class="card stat">
        ${badge ? `<span class="stat-ico ${badge}">${icon(ic)}</span>` : ''}
        <div class="label">${badge ? '' : icon(ic)} ${label}</div>
        <div class="value">${value}</div>
        <div class="foot">${foot}</div>
      </div>`;

    // Meta Ads: gasto de cada campanha x vendas com a UTM dela.
    function adsCard(a) {
      if (!a || a.connected === false) return '';
      if (a.error) return `<div class="card card-pad"><h2>Campanhas do Meta Ads</h2><div class="alert">${esc(a.error)}</div></div>`;
      const roas = (rev, sp) => (sp ? `${(rev / sp).toFixed(2).replace('.', ',')}x` : '—');
      const rows = a.campaigns || [];
      return `<div class="card card-pad ads-card">
        <div class="ads-head"><div><h2>Campanhas do Meta Ads</h2><p class="card-sub">Gasto no período e vendas que chegaram com a UTM de cada campanha.</p></div>
          <div class="mini-stats ads-tot">
            <div><b>${money(a.totals.spend)}</b><span>investido</span></div>
            <div><b>${money(a.totals.revenue)}</b><span>vendido pelas campanhas</span></div>
            <div><b>${roas(a.totals.revenue, a.totals.spend)}</b><span>retorno (ROAS)</span></div>
          </div></div>
        ${rows.length ? `<div class="table-wrap"><table class="table ads-table"><thead><tr><th>Campanha</th><th>Gasto</th><th>Cliques</th><th>Vendas</th><th>Faturamento</th><th>ROAS</th></tr></thead><tbody>
          ${rows.map((c) => `<tr><td><b>${esc(c.name)}</b></td><td>${money(c.spend)}</td><td>${num(c.clicks)}</td><td>${num(c.sales)}</td><td>${money(c.revenue)}</td><td class="${c.spend && c.revenue >= c.spend ? 'ok' : ''}">${roas(c.revenue, c.spend)}</td></tr>`).join('')}
        </tbody></table></div>` : '<div class="empty small"><div>Nenhuma campanha com gasto no período.</div></div>'}
        ${a.other?.sales ? `<p class="hint" style="margin-top:10px">${num(a.other.sales)} venda(s) (${money(a.other.revenue)}) sem UTM de nenhuma dessas campanhas.</p>` : ''}
        <p class="hint">Para a venda contar na campanha, use <b>utm_campaign={{campaign.name}}</b> (ou o ID da campanha) nos links dos anúncios.</p>
      </div>`;
    }

    async function load() {
      const s = await api(`/stats/overview?${range.qs}`);
      const ads = await api(`/meta-ads/report?${range.qs}`).catch((e) => ({ connected: true, error: e.message }));
      const c = s.current;
      const p = s.previous;
      $('#sub').textContent = `O resumo do seu negócio: ${periodLabel()}.`;
      const days = daysOf(s.period.from, s.period.to, s.daily);
      const ticket = c.sales ? Math.round(c.revenue / c.sales) : 0;
      const ticketPrev = p.sales ? Math.round(p.revenue / p.sales) : 0;
      const noSales = !s.hasOrders && !s.hasValuedTags;
      const attention = [
        s.waiting ? `<a class="att warn" href="/app/conversas" data-link>${icon('headset')} <b>${s.waiting}</b> aguardando atendente</a>` : '',
        s.unread ? `<a class="att" href="/app/conversas" data-link>${icon('inbox')} <b>${s.unread}</b> mensagens não lidas</a>` : '',
        s.whatsapp.status !== 'connected' ? `<a class="att danger" href="/app/conexao" data-link>${icon('plug')} WhatsApp desconectado</a>` : '',
      ].join('');

      $('#ov').innerHTML = `
        ${attention ? `<div class="attention">${attention}</div>` : ''}
        ${!c.sales && !c.revenue ? `<div class="hint-bar">${icon('zap')} <span>Nenhum pedido no período e nenhuma etiqueta com valor — ligue o <b>webhook do seu gateway</b> para o painel contar as vendas.</span>${noSales ? '<a class="btn btn-sm" href="/app/configuracoes/integracoes" data-link>Configurar</a>' : ''}</div>` : ''}

        <div class="stats">
          ${card('bag', 'Vendas', num(c.sales), delta(c.sales, p.sales), 'green')}
          ${card('money', 'Receita', money(c.revenue), delta(c.revenue, p.revenue), 'green')}
          ${card('tag', 'Ticket médio', c.sales ? money(ticket) : '—', delta(ticket, ticketPrev), 'blue')}
          ${card('users', 'Contatos novos', num(c.newContacts), delta(c.newContacts, p.newContacts), 'blue')}
        </div>

        <div class="grid-2 grid-wide">
          <div class="card card-pad">
            <h2>Receita por dia</h2>
            <p class="card-sub">Vendas pagas, pela data em que o pagamento caiu.</p>
            ${c.revenue ? dayBars(days, [{ key: 'revenue', label: 'Receita', color: SERIES.green }], { format: money }) : '<div class="empty small"><div>Nenhuma venda no período.</div></div>'}
          </div>
          <div class="card card-pad">
            <h2>De onde vieram as vendas</h2>
            <p class="card-sub">Receita por origem.</p>
            ${s.sources.length ? hBars(s.sources.map((x) => ({ label: sourceLabel(x.source), value: x.revenue, sub: `${x.sales} venda(s)` })), { format: money }) : '<div class="empty small"><div>Nenhuma venda no período.</div></div>'}
            ${s.products.length ? `<h3 class="mini-title">Produtos que mais venderam</h3>${hBars(s.products.map((x) => ({ label: x.product, value: x.revenue, sub: `${x.sales} venda(s)` })), { format: money })}` : ''}
          </div>
        </div>

        ${adsCard(ads)}

        <div class="stats">
          ${card('chat', 'Conversas no WhatsApp', num(c.conversations), delta(c.conversations, p.conversations))}
          ${card('check', 'Conversas que venderam', num(c.soldConversations), `<span class="delta">${c.conversations ? pct(c.soldConversations, c.conversations) : '0%'} das conversas</span>`)}
          ${card('star', 'Leads', num(c.leads), delta(c.leads, p.leads))}
          ${card('bot', 'Respostas do robô', num(c.automated), c.sent ? `${pct(c.automated, c.sent)} das mensagens enviadas` : 'nenhuma mensagem enviada')}
        </div>

        <div class="grid-2">
          <div class="card card-pad">
            <h2>Funil simples</h2>
            <p class="card-sub">Quantas pessoas passaram de cada etapa no período.</p>
            ${hBars([
              { label: 'Conversas', value: c.conversations, sub: 'início do funil' },
              { label: 'Leads', value: c.leads, sub: `${c.conversations ? pct(c.leads, c.conversations) : '0%'} da etapa anterior` },
              { label: 'Vendas', value: c.soldConversations, sub: `${c.leads ? pct(Math.min(c.soldConversations, c.leads), c.leads) : '0%'} da etapa anterior` },
            ])}
            <p class="hint" style="margin-top:10px">Lead é quem o bloco Ação marcou como lead (ou você marcou no chat). Vendas: quem conversou no WhatsApp e tem venda paga no período${c.buyers > c.soldConversations ? ` (outros ${c.buyers - c.soldConversations} compraram sem conversar)` : ''}.</p>
          </div>
          <div class="card card-pad">
            <h2>Mensagens por dia</h2>
            <p class="card-sub">Conversas reais do WhatsApp (o simulador não entra na conta).</p>
            ${dayBars(days, [
              { key: 'received', label: 'Recebidas', color: SERIES.blue },
              { key: 'sent', label: 'Enviadas', color: SERIES.green },
            ])}
          </div>
        </div>

        <div class="grid-2">
          <div class="card card-pad">
            <h2>Automações</h2>
            <p class="card-sub">${num(s.activeFlows)} ativa(s) agora.</p>
            <div class="mini-stats">
              <div><b>${num(c.executions)}</b><span>execuções</span>${delta(c.executions, p.executions)}</div>
              <div><b>${pct(c.completed, c.executions)}</b><span>chegaram ao fim</span></div>
            </div>
            <a class="btn btn-sm" href="/app/metricas" data-link>Ver métricas por fluxo</a>
          </div>
          ${checklist(s) || '<div></div>'}
        </div>

        <div class="card card-pad">
          <div class="card-head-row"><h2>Últimas vendas</h2><a class="head-link" href="/app/contatos" data-link>Ver leads</a></div>
          ${s.recent.length ? `<ul class="recent">${s.recent.map((o) => `
            <li><div><b>${esc(o.customer_name || o.contact_name || 'Cliente')}</b><span>${esc(o.product || sourceLabel(o.source))}</span></div>
            <div class="r"><b>${money(o.amount_cents, o.currency)}</b><span>${timeLabel(o.paid_at)}</span></div></li>`).join('')}</ul>
            <a class="btn btn-sm" href="/app/pedidos" data-link>Ver pedidos</a>` : '<div class="empty small"><div>Nenhuma venda no período.</div></div>'}
        </div>`;
    }

    const showError = (e) => ($('#ov').innerHTML = `<div class="alert">${esc(e.message)}</div>`);
    load().catch(showError);
    let t;
    return {
      onEvent(name) {
        if (!['message', 'contact', 'order', 'wa'].includes(name)) return;
        clearTimeout(t);
        t = setTimeout(() => load().catch(() => {}), 800);
      },
      destroy() {
        clearTimeout(t);
      },
    };
  },
};
