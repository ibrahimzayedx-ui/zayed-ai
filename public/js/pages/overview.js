// Visão geral: vendas, conversas e automações no período escolhido, comparado ao período anterior.
import { openMetaAds } from '../metaAds.js?v=202612190123';
import { openExtensionModal } from '../extension.js?v=202612190123';
import { api, auth, query } from '../api.js?v=202612190123';
import { icon, esc, timeLabel, toast } from '../ui.js?v=202612190123';
import { periodPicker, periodLabel } from '../period.js?v=202612190123';
import { dayBars, hBars, bindTips, daysOf, delta, money, num, SERIES, sourceLabel } from '../charts.js?v=202612190123';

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
        <div class="ov-tabs" id="ovTabs">
          <button data-tab="resumo">${icon('chart')} Resumo</button>
          <button data-tab="trafego">${icon('trend')} Tráfego pago · Facebook</button>
        </div>
        <div class="period-row metrics-filters"><div id="period"></div><label class="num-select" id="connWrap">${icon('whatsapp')}<select class="input" id="conn" title="Qual número analisar"><option value="0">Todos os números</option></select></label></div>
        <div id="ov"><div class="loading">Carregando…</div></div>
      </div>`;
    const $ = (s) => root.querySelector(s);
    bindTips(root);
    const qs = query();
    let tab = qs.get('aba') === 'trafego' || qs.get('meta') ? 'trafego' : 'resumo';
    // Voltou do login com Facebook: abre a escolha da conta (ou mostra o erro).
    if (qs.get('meta')) history.replaceState(history.state, '', location.href.replace(/([?&])meta=[^&#]*(&msg=[^&#]*)?&?/, '$1').replace(/[?&](#|$)/, '$1'));
    if (qs.get('meta') === 'ok') setTimeout(() => openMetaAds(() => load().catch(showError)), 300);
    else if (qs.get('meta') === 'erro') setTimeout(() => toast(`Não deu para conectar o Facebook: ${qs.get('msg') || 'tente de novo.'}`, 'error'), 300);
    // Qual número analisar (vale só para o Resumo; fica guardado para a próxima vez).
    const CONN_KEY = 'zayed_overview_conn';
    api('/connections').then((r) => {
      const list = r.connections || [];
      $('#conn').innerHTML += list.map((c) => `<option value="${c.id}">${esc(c.name)}${c.phone ? ` - ${esc(String(c.phone).slice(-4))}` : ''}</option>`).join('');
      const saved = localStorage.getItem(CONN_KEY);
      if (saved && list.some((c) => String(c.id) === saved)) {
        $('#conn').value = saved;
        if (tab === 'resumo') load().catch(showError);
      }
    }).catch(() => {});
    $('#conn').onchange = () => {
      localStorage.setItem(CONN_KEY, $('#conn').value);
      load().catch(showError);
    };
    const paintTabs = () => {
      root.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
      $('#connWrap').hidden = tab !== 'resumo';
    };
    paintTabs();
    root.querySelector('#ovTabs').onclick = (e) => {
      const b = e.target.closest('[data-tab]');
      if (!b || b.dataset.tab === tab) return;
      tab = b.dataset.tab;
      paintTabs();
      $('#ov').innerHTML = '<div class="loading">Carregando…</div>';
      load().catch(showError);
    };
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

    // ---------- aba Tráfego pago (Meta Ads) ----------
    const pctf = (v, d = 2) => (v == null ? '—' : `${v.toFixed(d).replace('.', ',')}%`);
    const dec = (v, d = 2) => (v == null ? '—' : v.toFixed(d).replace('.', ','));
    const cost = (v) => (v == null ? '—' : money(Math.round(v)));
    const tcard = (label, value, foot, hint = '') => `<div class="card stat tstat" ${hint ? `title="${esc(hint)}"` : ''}><div class="label">${label}</div><div class="value">${value}</div><div class="foot">${foot}</div></div>`;
    const cmp = (k, t, p, invert = false) => (p && p[k] != null && t[k] != null ? delta(Math.round(t[k] * 100), Math.round(p[k] * 100), { invert }) : '<span class="delta">sem comparação</span>');
    let rank = 'sales';
    const RANKS = {
      sales: ['Mais vendas', (c) => c.sales * 1e9 + c.revenue],
      qualified: ['Leads qualificados', (c) => c.qualified * 1e6 + c.leads],
      conversations: ['Mais conversas', (c) => c.conversations],
      engagement: ['Mais engajamento', (c) => c.engagement_rate || 0],
      cpa: ['Menor CPA', (c) => (c.cpa == null ? -Infinity : -c.cpa)],
      hook: ['Melhor gancho (vídeo)', (c) => (c.hook == null ? -Infinity : c.hook)],
    };
    function creativesHtml(list) {
      const sorted = [...list].sort((a, b) => RANKS[rank][1](b) - RANKS[rank][1](a)).slice(0, 12);
      return `<div id="rankSeg">${Object.entries(RANKS).map(([k, [l]]) => `<button data-rank="${k}" class="${k === rank ? 'on' : ''}">${l}</button>`).join('')}</div>
        <div class="cr-list">${sorted.map((c, i) => `<div class="cr-item">
          <div class="cr-pos">${i + 1}</div>
          <div class="cr-thumb">${c.thumb ? `<img src="${esc(c.thumb)}" alt="" loading="lazy" referrerpolicy="no-referrer" />` : icon(c.video ? 'play' : 'image')}</div>
          <div class="cr-main"><b>${esc(c.name)}</b><span class="muted small">${esc(c.campaign || '')}${c.text ? ` · “${esc(c.text.slice(0, 70))}”` : ''}</span>
            <div class="cr-chips">
              <span><em>Gasto</em>${money(c.spend)}</span><span><em>CTR</em>${pctf(c.ctr)}</span><span><em>CPC</em>${cost(c.cpc)}</span><span><em>CPM</em>${cost(c.cpm)}</span>
              <span><em>Conversas</em>${num(c.conversations)}</span><span><em>Leads</em>${num(c.leads)}</span><span class="hl"><em>Qualificados</em>${num(c.qualified)}</span>
              <span class="hl"><em>Vendas</em>${num(c.sales)}</span><span><em>CPA</em>${cost(c.cpa)}</span><span><em>ROAS</em>${c.roas == null ? '—' : dec(c.roas, 1) + 'x'}</span>
              <span><em>Engajamento</em>${pctf(c.engagement_rate)}</span>${c.hook != null ? `<span><em>Gancho 3s</em>${pctf(c.hook, 0)}</span>` : ''}
            </div></div></div>`).join('') || '<div class="empty small"><div>Nenhum anúncio com veiculação no período.</div></div>'}</div>`;
    }
    // O que está sendo analisado: conta toda (null) ou { level, id, name } de campanha, conjunto ou anúncio.
    let scope = null;
    try { scope = JSON.parse(sessionStorage.getItem('zTrafScope') || 'null'); } catch { scope = null; }
    const saveScope = (v) => { scope = v; v ? sessionStorage.setItem('zTrafScope', JSON.stringify(v)) : sessionStorage.removeItem('zTrafScope'); };
    const open = new Set();
    let sub = 'metricas'; // aba dentro do tráfego: métricas ou dia a dia
    let dayKey = 'conversations';
    let daySort = { k: 'day', dir: -1 };
    const WD = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
    const WDF = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
    const RES = {
      conversations: { label: 'Conversas', cost: 'cost_conversation' },
      leads: { label: 'Leads', cost: 'cpl' },
      clicks: { label: 'Cliques no link', cost: 'cpc' },
      qualified: { label: 'Leads qualificados', cost: 'cost_qualified' },
      sales: { label: 'Vendas', cost: 'cpa' },
    };
    const wdOf = (d) => new Date(d + 'T12:00:00Z').getUTCDay();
    const dLabel = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
    function daysHtml(t) {
      const rows = t.daily.filter((d) => d.spend || d.impressions);
      if (!rows.length) return '<div class="card card-pad"><div class="empty small"><div>Sem veiculação no período.</div></div></div>';
      const R = RES[dayKey];
      const val = (d) => Number(d[dayKey] || 0);
      const costOf = (d) => (val(d) ? d.spend / val(d) : null);
      const withRes = rows.filter((d) => val(d) > 0);
      const best = [...rows].sort((a, b) => val(b) - val(a) || a.spend - b.spend)[0];
      const cheap = [...withRes].sort((a, b) => costOf(a) - costOf(b))[0];
      const worst = rows.filter((d) => d.spend > 0).sort((a, b) => (costOf(b) ?? Infinity) - (costOf(a) ?? Infinity))[0];
      const top3 = new Set([...withRes].sort((a, b) => val(b) - val(a)).slice(0, 3).map((d) => d.day));
      // Dias da semana: média por dia.
      const wd = WD.map((_, i) => ({ i, n: 0, spend: 0, res: 0 }));
      for (const d of rows) { const w = wd[wdOf(d.day)]; w.n++; w.spend += d.spend; w.res += val(d); }
      const wdUsed = wd.filter((w) => w.n);
      const bestWd = [...wdUsed].sort((a, b) => b.res / b.n - a.res / a.n)[0];
      const maxWd = Math.max(1, ...wdUsed.map((w) => w.res / w.n));
      const cols = [['day', 'Dia'], ['spend', 'Gasto'], ['impressions', 'Impressões'], ['clicks', 'Cliques'], ['ctr', 'CTR'], ['cpc', 'CPC'], ['cpm', 'CPM'], ['conversations', 'Conversas'], ['cost_conversation', 'Custo/conversa'], ['leads', 'Leads'], ['qualified', 'Qualificados'], ['sales', 'Vendas']];
      const sorted = [...rows].sort((a, b) => {
        const k = daySort.k;
        if (k === 'day') return daySort.dir * a.day.localeCompare(b.day);
        return daySort.dir * ((a[k] ?? -Infinity) - (b[k] ?? -Infinity));
      });
      const fmt = (k, v) => (['spend'].includes(k) ? money(v) : ['cpc', 'cpm', 'cost_conversation'].includes(k) ? cost(v) : k === 'ctr' ? pctf(v) : num(v));
      return `
        <div class="seg-row"><span class="muted small">Melhor dia em:</span><div id="dayKey">${Object.entries(RES).map(([k, x]) => `<button type="button" data-daykey="${k}" class="${k === dayKey ? 'on' : ''}">${x.label}</button>`).join('')}</div></div>
        <div class="stats">
          ${tcard('Melhor dia', best && val(best) ? `${dLabel(best.day)} <small class="muted">${WD[wdOf(best.day)]}</small>` : '—', best && val(best) ? `${num(val(best))} ${R.label.toLowerCase()} · ${money(best.spend)}` : `nenhum dia com ${R.label.toLowerCase()}`)}
          ${tcard('Resultado mais barato', cheap ? `${dLabel(cheap.day)} <small class="muted">${WD[wdOf(cheap.day)]}</small>` : '—', cheap ? `${cost(costOf(cheap))} por ${R.label.toLowerCase().replace(/s$/, '')}` : 'sem resultado no período')}
          ${tcard('Melhor dia da semana', bestWd && bestWd.res ? WDF[bestWd.i] : '—', bestWd && bestWd.res ? `média de ${dec(bestWd.res / bestWd.n, 1)} ${R.label.toLowerCase()} por dia` : 'sem resultado no período')}
          ${tcard('Dia mais caro', worst ? `${dLabel(worst.day)} <small class="muted">${WD[wdOf(worst.day)]}</small>` : '—', worst ? (val(worst) ? `${cost(costOf(worst))} por resultado` : `${money(worst.spend)} gastos sem ${R.label.toLowerCase()}`) : '—')}
        </div>
        <div class="grid-2 grid-wide">
          <div class="card card-pad"><h2>${esc(R.label)} por dia</h2>${dayBars(daysOf(t.period.from, t.period.to, t.daily), [{ key: dayKey, label: R.label, color: SERIES.green }], dayKey === 'sales' ? {} : {})}</div>
          <div class="card card-pad"><h2>Por dia da semana</h2><p class="card-sub">Média de ${esc(R.label.toLowerCase())} por dia.</p>
            <div class="wd-list">${wd.map((w) => `<div class="wd-row ${bestWd && w.i === bestWd.i && w.res ? 'best' : ''}"><span>${WD[w.i]}</span><div class="wd-bar"><i style="width:${w.n ? Math.round(((w.res / w.n) / maxWd) * 100) : 0}%"></i></div><b>${w.n ? dec(w.res / w.n, 1) : '—'}</b><small class="muted">${w.n ? `${cost(w.res ? w.spend / w.res : null)} cada` : 'sem veiculação'}</small></div>`).join('')}</div></div>
        </div>
        <div class="card card-pad"><h2>Dia a dia</h2><p class="card-sub">Clique no nome da coluna para ordenar. ${icon('star')} = os 3 dias com mais ${esc(R.label.toLowerCase())}.</p>
          <div class="table-wrap"><table class="table day-table"><thead><tr>${cols.map(([k, l]) => `<th data-dsort="${k}" class="${daySort.k === k ? 'on' : ''}">${l}${daySort.k === k ? (daySort.dir > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('')}</tr></thead>
          <tbody>${sorted.map((d) => `<tr class="${top3.has(d.day) ? 'top' : ''} ${d.spend > 0 && !val(d) ? 'zero' : ''}">${cols.map(([k]) => k === 'day' ? `<td>${top3.has(d.day) ? icon('star') : ''}<b>${dLabel(d.day)}</b> <small class="muted">${WD[wdOf(d.day)]}</small></td>` : `<td class="${k === dayKey ? 'hl' : ''}">${fmt(k, d[k])}</td>`).join('')}</tr>`).join('')}</tbody></table></div></div>`;
    }
    const LVL = { campaign: 'Campanha', adset: 'Conjunto', ad: 'Anúncio' };
    const LVLS = { campaign: 'campanhas', adset: 'conjuntos', ad: 'anúncios' };
    // Gerenciador: abas Campanhas / Conjuntos / Anúncios, caixas de seleção, filtros e ordenação.
    const mgr = { level: 'campaign', sel: { campaign: new Set(), adset: new Set(), ad: new Set() }, filter: 'all', q: '', sort: { k: 'spend', dir: -1 } };
    const STATUS = {
      ACTIVE: ['Ativo', 'on'], PAUSED: ['Desativado', 'off'], CAMPAIGN_PAUSED: ['Campanha desativada', 'off'], ADSET_PAUSED: ['Conjunto desativado', 'off'],
      ARCHIVED: ['Arquivado', 'off'], DELETED: ['Excluído', 'off'], IN_PROCESS: ['Em processamento', 'wait'], WITH_ISSUES: ['Com problemas', 'bad'],
      DISAPPROVED: ['Reprovado', 'bad'], PENDING_REVIEW: ['Em análise', 'wait'], PREAPPROVED: ['Pré-aprovado', 'wait'], PENDING_BILLING_INFO: ['Pagamento pendente', 'bad'],
    };
    const MCOLS = [['status', 'Veiculação'], ['spend', 'Valor usado'], ['impressions', 'Impressões'], ['link_clicks', 'Cliques no link'], ['ctr', 'CTR'], ['cpc', 'CPC'], ['cpm', 'CPM'],
      ['conversations', 'Conversas'], ['cost_conversation', 'Custo/conversa'], ['qualified', 'Qualificados'], ['sales', 'Vendas'], ['roas', 'ROAS']];
    function mgrRows(tree, campSales) {
      const camps = tree.map((c) => {
        const sales = Math.max(c.sales || 0, campSales[c.id]?.sales || 0);
        const revenue = Math.max(c.revenue || 0, campSales[c.id]?.revenue || 0);
        return { ...c, sales, revenue, roas: c.spend && revenue ? revenue / c.spend : null, parent: null };
      });
      const sets = tree.flatMap((c) => c.adsets.map((s) => ({ ...s, roas: s.spend && s.revenue ? s.revenue / s.spend : null, parent: c.id, campaign: c.name })));
      const adsL = tree.flatMap((c) => c.adsets.flatMap((s) => s.ads.map((a) => ({ ...a, roas: a.spend && a.revenue ? a.revenue / a.spend : null, parent: s.id, camp: c.id, campaign: c.name, adset: s.name }))));
      return { campaign: camps, adset: sets, ad: adsL };
    }
    function mgrHtml(R) {
      const L = mgr.level;
      let rows = R[L];
      // Como no Gerenciador: o que está marcado num nível filtra o próximo.
      if (L === 'adset' && mgr.sel.campaign.size) rows = rows.filter((x) => mgr.sel.campaign.has(x.parent));
      if (L === 'ad') {
        if (mgr.sel.adset.size) rows = rows.filter((x) => mgr.sel.adset.has(x.parent));
        else if (mgr.sel.campaign.size) rows = rows.filter((x) => mgr.sel.campaign.has(x.camp));
      }
      if (mgr.filter === 'delivered') rows = rows.filter((x) => x.spend > 0 || x.impressions > 0);
      if (mgr.filter === 'active') rows = rows.filter((x) => x.status === 'ACTIVE');
      const q = mgr.q.trim().toLowerCase();
      if (q) rows = rows.filter((x) => `${x.name} ${x.id}`.toLowerCase().includes(q));
      const { k, dir } = mgr.sort;
      rows = [...rows].sort((a, b) => {
        if (k === 'name' || k === 'status') return dir * String(a[k] || '').localeCompare(String(b[k] || ''));
        return dir * ((a[k] ?? -Infinity) - (b[k] ?? -Infinity)) || String(a.name).localeCompare(String(b.name));
      });
      const sel = mgr.sel[L];
      const allOn = rows.length && rows.every((x) => sel.has(x.id));
      const sum = (f) => rows.reduce((n, x) => n + (Number(x[f]) || 0), 0);
      const tot = { spend: sum('spend'), impressions: sum('impressions'), link_clicks: sum('link_clicks'), conversations: sum('conversations'), qualified: sum('qualified'), sales: sum('sales'), revenue: sum('revenue'), clicks: sum('clicks') };
      tot.ctr = tot.impressions ? ((tot.link_clicks || tot.clicks) / tot.impressions) * 100 : null;
      tot.cpc = tot.link_clicks ? tot.spend / tot.link_clicks : null;
      tot.cpm = tot.impressions ? (tot.spend / tot.impressions) * 1000 : null;
      tot.cost_conversation = tot.conversations ? tot.spend / tot.conversations : null;
      tot.roas = tot.spend && tot.revenue ? tot.revenue / tot.spend : null;
      const cell = (key, x, foot) => {
        const v = x[key];
        if (key === 'status') {
          if (foot) return '<td></td>';
          const [txt, cls] = STATUS[v] || [v ? v.toLowerCase().replace(/_/g, ' ') : '—', 'off'];
          return `<td><span class="mg-st ${cls}"><i></i>${esc(txt)}</span></td>`;
        }
        if (key === 'spend') return `<td>${money(v || 0)}</td>`;
        if (['cpc', 'cpm', 'cost_conversation'].includes(key)) return `<td>${cost(v)}</td>`;
        if (key === 'ctr') return `<td>${pctf(v)}</td>`;
        if (key === 'roas') return `<td>${v ? `${dec(v, 2)}x` : '—'}</td>`;
        if (key === 'link_clicks') return `<td>${num(x.link_clicks || x.clicks || 0)}</td>`;
        return `<td>${num(v || 0)}</td>`;
      };
      const tabs = [['campaign', 'Campanhas', 'campaign'], ['adset', 'Conjuntos de anúncios', 'grid'], ['ad', 'Anúncios', 'image']];
      const parentNote = L === 'adset' && mgr.sel.campaign.size ? `de ${mgr.sel.campaign.size} campanha${mgr.sel.campaign.size > 1 ? 's' : ''} selecionada${mgr.sel.campaign.size > 1 ? 's' : ''}`
        : L === 'ad' && (mgr.sel.adset.size || mgr.sel.campaign.size) ? (mgr.sel.adset.size ? `de ${mgr.sel.adset.size} conjunto${mgr.sel.adset.size > 1 ? 's' : ''} selecionado${mgr.sel.adset.size > 1 ? 's' : ''}` : `de ${mgr.sel.campaign.size} campanha${mgr.sel.campaign.size > 1 ? 's' : ''} selecionada${mgr.sel.campaign.size > 1 ? 's' : ''}`) : '';
      const isApplied = scope && scope.level === L && sel.size && [...sel].every((id) => scope.ids?.includes(id)) && scope.ids?.length === sel.size;
      return `
        <div class="mg-filters">
          ${[['all', 'Todos'], ['delivered', 'Tiveram veiculação'], ['active', 'Ativos']].map(([f, l]) => `<button type="button" class="mg-chip ${mgr.filter === f ? 'on' : ''}" data-mfilter="${f}">${l}</button>`).join('')}
          <input type="search" class="input mg-search" placeholder="Pesquisar por nome ou ID" value="${esc(mgr.q)}" data-msearch />
        </div>
        <div class="mg-tabs" role="tablist">${tabs.map(([lv, l]) => `<button type="button" role="tab" class="${L === lv ? 'on' : ''}" data-mlevel="${lv}">${l}${mgr.sel[lv].size ? `<span class="mg-badge">${mgr.sel[lv].size} selecionado${mgr.sel[lv].size > 1 ? 's' : ''} <b data-mclear="${lv}" title="Limpar seleção">×</b></span>` : ''}</button>`).join('')}</div>
        <div class="mg-actions">
          <button type="button" class="btn btn-sm btn-primary" data-mapply ${sel.size ? '' : 'disabled'}>${icon('chart')} ${sel.size ? (isApplied ? `Analisando ${sel.size} ${sel.size > 1 ? LVLS[L] : LVL[L].toLowerCase()}` : `Analisar ${sel.size} ${sel.size > 1 ? LVLS[L] : LVL[L].toLowerCase()} no painel`) : `Marque ${LVLS[L]} para analisar`}</button>
          ${parentNote ? `<span class="muted small">Mostrando ${LVLS[L]} ${parentNote}</span>` : ''}
        </div>
        <div class="table-wrap mg-wrap"><table class="table mg-table"><thead><tr>
          <th class="mg-ck"><input type="checkbox" data-mall ${allOn ? 'checked' : ''} aria-label="Marcar todos" /></th>
          <th class="mg-name" data-msort="name">${LVL[L] === 'Conjunto' ? 'Conjunto de anúncios' : LVL[L]}${k === 'name' ? (dir > 0 ? ' ▲' : ' ▼') : ''}</th>
          ${MCOLS.map(([c, l]) => `<th data-msort="${c}" class="${k === c ? 'on' : ''}">${l}${k === c ? (dir > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('')}</tr></thead>
          <tbody>${rows.length ? rows.map((x) => `<tr class="${sel.has(x.id) ? 'sel' : ''}">
            <td class="mg-ck"><input type="checkbox" data-mck="${esc(x.id)}" ${sel.has(x.id) ? 'checked' : ''} aria-label="Marcar" /></td>
            <td class="mg-name"><button type="button" class="mg-link" data-mopen="${esc(x.id)}" ${L === 'ad' ? 'data-leaf' : ''} title="${L === 'ad' ? 'Analisar este anúncio' : `Ver os ${L === 'campaign' ? 'conjuntos' : 'anúncios'}`}">${esc(x.name || '(sem nome)')}</button>
              ${L !== 'campaign' ? `<small class="muted">${esc(L === 'ad' ? `${x.campaign} › ${x.adset}` : x.campaign)}</small>` : ''}</td>
            ${MCOLS.map(([c]) => cell(c, x)).join('')}</tr>`).join('')
            : `<tr><td colspan="${MCOLS.length + 2}"><div class="empty small"><div>Nenhum item com esses filtros.</div></div></td></tr>`}</tbody>
          ${rows.length ? `<tfoot><tr><td></td><td class="mg-name"><b>Resultados de ${rows.length} ${rows.length > 1 ? LVLS[L] : LVL[L].toLowerCase()}</b></td>${MCOLS.map(([c]) => cell(c, tot, true)).join('')}</tr></tfoot>` : ''}
        </table></div>`;
    }

    async function loadTraffic() {
      if (scope && !scope.ids && scope.id) scope.ids = [scope.id];
      const sq = scope?.ids?.length ? `&level=${scope.level}&ids=${encodeURIComponent(scope.ids.join(','))}` : '';
      const [t, ads, meta] = await Promise.all([
        api(`/meta-ads/traffic?${range.qs}${sq}`).catch((e) => ({ connected: true, error: e.message })),
        api(`/meta-ads/report?${range.qs}`).catch(() => null),
        api('/meta-ads').catch(() => null),
      ]);
      $('#sub').textContent = `Seu tráfego pago no Facebook e Instagram: ${periodLabel()}.`;
      if (!t.connected) {
        $('#ov').innerHTML = `<div class="card card-pad traffic-empty"><div class="icon-wrap">${icon('trend')}</div><h2>Conecte sua conta do Meta Ads</h2>
          <p class="muted">Com a conta ligada, esta aba mostra investimento, CPM, CPC, CTR, custo por conversa, CPA e ROAS, e quais criativos trazem mais conversas, leads qualificados e vendas.</p>
          <button type="button" class="btn btn-fb" data-meta>${icon('facebook')} Entrar com o Facebook</button></div>`;
        $('[data-meta]').onclick = () => openMetaAds(() => load().catch(showError));
        return;
      }
      if (t.error && (meta?.accounts || []).length && !(meta.accounts.some((x) => x.selected))) {
        $('#ov').innerHTML = `<div class="card card-pad traffic-empty"><div class="icon-wrap">${icon('briefcase')}</div><h2>Qual conta de anúncios você quer analisar?</h2>
          <p class="muted">Escolha a conta para puxar as campanhas e os resultados dela.</p>
          <select id="accFirst" class="input" style="max-width:420px;margin:0 auto 14px"><option value="">Escolha a conta…</option>${meta.accounts.map((x) => `<option value="${esc(x.id)}">${esc(x.name)} · ${esc(x.id.replace('act_', ''))}</option>`).join('')}</select></div>`;
        $('#accFirst').onchange = async (e) => {
          if (!e.target.value) return;
          await api('/meta-ads/accounts', { method: 'PUT', body: { ids: [e.target.value] } }).catch((er) => toast(er.message, 'error'));
          load().catch(showError);
        };
        return;
      }
      if (t.error) return void ($('#ov').innerHTML = `<div class="alert">${esc(t.error)}</div>`);
      const T = t.totals;
      const P = t.previous;
      const days = daysOf(t.period.from, t.period.to, t.daily);
      if (scope && !t.scope) saveScope(null); // não teve veiculação no período: volta para a conta toda
      if (t.scope) {
        // A seleção do gerenciador segue o que está sendo analisado.
        mgr.level = t.scope.level;
        mgr.sel[t.scope.level] = new Set(t.scope.ids || [t.scope.id]);
        scope.ids = t.scope.ids || [t.scope.id];
      }
      const campSales = Object.fromEntries((ads?.campaigns || []).map((c) => [c.id, c]));
      const R = mgrRows(t.tree, campSales);
      for (const lv of ['campaign', 'adset', 'ad']) { const ok = new Set(R[lv].map((x) => x.id)); for (const id of [...mgr.sel[lv]]) if (!ok.has(id)) mgr.sel[lv].delete(id); }
      const S = t.scope;
      // Conta de anúncios: escolhe aqui mesmo qual conta puxar (ou todas as marcadas).
      const accs = meta?.accounts || [];
      const chosen = accs.filter((a) => a.selected).map((a) => a.id);
      const accValue = chosen.length === 1 ? chosen[0] : chosen.length > 1 ? '*' : '';
      const accBar = `<div class="acc-bar card">
          <div class="acc-pick">${icon('briefcase')}<label for="accSel">Conta de anúncios</label>
            <select id="accSel" class="input">
              ${accs.length > 1 ? `<option value="*" ${accValue === '*' ? 'selected' : ''}>Todas as contas (${accs.length})</option>` : ''}
              ${accs.map((a) => `<option value="${esc(a.id)}" ${accValue === a.id ? 'selected' : ''}>${esc(a.name)} · ${esc(a.id.replace('act_', ''))}</option>`).join('')}
            </select></div>
          <div class="acc-who muted small">${meta?.name ? `Facebook: <b>${esc(meta.name)}</b>` : ''}<button type="button" class="btn btn-sm btn-ghost" data-meta-manage>${icon('gear')} Gerenciar conexão</button></div>
        </div>`;
      $('#ov').innerHTML = `
        ${accBar}
        <div class="scope-bar card">
          <div class="scope-txt">${icon('target')}<div><small>Analisando</small>
            <b>${S ? (S.items?.length > 1 ? `${S.items.length} ${LVLS[S.level]}: ${esc(S.items.map((x) => x.name).join(', '))}` : `${LVL[S.level]}: ${esc(S.name || '')}`) : 'Conta de anúncios inteira'}</b>
            ${S && S.level !== 'campaign' && !(S.items?.length > 1) ? `<span class="muted small">${esc(S.campaign || '')}${S.level === 'ad' ? ` › ${esc(S.adset || '')}` : ''}</span>` : ''}</div></div>
          <div class="scope-act">${S ? '<button type="button" class="btn btn-sm" data-scope-all>Ver a conta toda</button>' : ''}<button type="button" class="btn btn-sm btn-primary" data-pickscope>${icon('filter')} Escolher campanha, conjunto ou anúncio</button></div>
        </div>
        <div class="sub-tabs" id="trSub"><button type="button" data-sub="metricas" class="${sub === 'metricas' ? 'on' : ''}">${icon('chart')} Métricas</button><button type="button" data-sub="dias" class="${sub === 'dias' ? 'on' : ''}">${icon('calendar')} Dia a dia</button></div>
        <div id="trDays" ${sub === 'dias' ? '' : 'hidden'}>${sub === 'dias' ? daysHtml(t) : ''}</div>
        <div id="trMet" ${sub === 'metricas' ? '' : 'hidden'}>
        ${t.tips.length ? `<div class="card card-pad tips"><h2>${icon('zap')} O que fazer agora</h2><ul>${t.tips.map((x) => `<li class="tip-${x.level}">${esc(x.text)}</li>`).join('')}</ul></div>` : ''}
        <h3 class="sec-title">Investimento e entrega</h3>
        <div class="stats">
          ${tcard('Investimento', money(T.spend), cmp('spend', T, P))}
          ${tcard('CPM', cost(T.cpm), cmp('cpm', T, P, true), 'Custo para aparecer 1.000 vezes. Subiu muito? Leilão caro ou público saturado.')}
          ${tcard('Alcance', num(T.reach), `${num(T.impressions)} impressões`)}
          ${tcard('Frequência', dec(T.frequency), T.frequency >= 3.5 ? '<span class="delta down">público saturando</span>' : 'vezes que cada pessoa viu', 'Acima de 3 a 4, o público começa a cansar do anúncio.')}
        </div>
        <h3 class="sec-title">Cliques</h3>
        <div class="stats">
          ${tcard('Cliques no link', num(T.link_clicks || T.clicks), cmp('link_clicks', T, P))}
          ${tcard('CTR', pctf(T.ctr), cmp('ctr', T, P), 'De cada 100 pessoas que viram, quantas clicaram. Abaixo de 1% costuma indicar criativo fraco.')}
          ${tcard('CPC', cost(T.cpc), cmp('cpc', T, P, true), 'Quanto custa cada clique no link.')}
          ${tcard('Engajamento', pctf(T.engagement_rate), `${num(T.engagement)} interações`)}
        </div>
        <h3 class="sec-title">Resultado</h3>
        <div class="stats">
          ${tcard('Conversas no WhatsApp', num(T.conversations), `custo por conversa ${cost(T.cost_conversation)}`)}
          ${tcard('Leads', num(T.leads), `CPL ${cost(T.cpl)}`, 'Leads contados pela Meta (formulário ou pixel).')}
          ${tcard('Leads qualificados', num(T.qualified), `custo ${cost(T.cost_qualified)}`, 'Contatos que chegaram por anúncio e foram marcados como lead no Zayed AI.')}
          ${tcard('CPA', cost(T.cpa), `${num(T.sales)} venda(s) dos anúncios`, 'Custo por venda: investimento dividido pelas vendas pagas que vieram dos anúncios.')}
        </div>
        <div class="stats">
          ${tcard('Receita dos anúncios', money(T.revenue), T.ticket ? `ticket médio ${money(Math.round(T.ticket))}` : 'sem vendas ligadas a anúncios')}
          ${tcard('ROAS', T.roas == null ? '—' : `${dec(T.roas, 2)}x`, T.roas == null ? 'sem vendas ligadas' : T.roas >= 1 ? '<span class="delta up">dando lucro sobre a mídia</span>' : '<span class="delta down">abaixo do investido</span>', 'Receita dividida pelo investimento. 2x = cada R$ 1 voltou R$ 2.')}
          ${tcard('Clique → conversa', T.link_clicks && T.conversations ? pctf((T.conversations / (T.link_clicks || T.clicks)) * 100, 0) : '—', 'dos cliques viraram conversa')}
          ${tcard('Conversa → venda', T.conversations ? pctf((T.sales / T.conversations) * 100, 1) : '—', 'das conversas viraram venda')}
        </div>
        <div class="grid-2">
          <div class="card card-pad"><h2>Investimento por dia</h2>${T.spend ? dayBars(days, [{ key: 'spend', label: 'Investimento', color: SERIES.green }], { format: money }) : '<div class="empty small"><div>Sem investimento no período.</div></div>'}</div>
          <div class="card card-pad"><h2>Conversas e leads por dia</h2>${dayBars(days, [{ key: 'conversations', label: 'Conversas', color: SERIES.green }, { key: 'leads', label: 'Leads', color: SERIES.blue }])}</div>
        </div>
        <div class="card card-pad" id="treeCard"><h2>Campanhas, conjuntos e anúncios</h2>
          <p class="card-sub">Marque as caixas e clique em <b>Analisar</b> para ver só esses itens no painel de cima. Clique no nome de uma campanha para ver os conjuntos dela, e no de um conjunto para ver os anúncios.</p>
          <div id="treeBox">${mgrHtml(R)}</div></div>
        <div class="card card-pad"><h2>Criativos${S ? ` <span class="muted small">· ${esc(S.name || '')}</span>` : ''}</h2><p class="card-sub">Quais anúncios estão funcionando melhor. Qualificados e vendas vêm do Zayed AI (contato que chegou pelo anúncio ou venda com a UTM dele).</p>
          <div id="crBox">${creativesHtml(t.creatives)}</div></div>
        <p class="hint">Para a venda contar na campanha e no anúncio, use <b>utm_campaign={{campaign.name}}&amp;utm_content={{ad.id}}</b> nos links dos anúncios.</p>
        </div>`;
      const showSub = (v) => {
        sub = v;
        root.querySelectorAll('#trSub [data-sub]').forEach((b) => b.classList.toggle('on', b.dataset.sub === v));
        $('#trMet').hidden = v !== 'metricas';
        $('#trDays').hidden = v !== 'dias';
        if (v === 'dias') $('#trDays').innerHTML = daysHtml(t);
      };
      $('#trSub').onclick = (e) => { const b = e.target.closest('[data-sub]'); if (b) showSub(b.dataset.sub); };
      $('#trDays').onclick = (e) => {
        const k = e.target.closest('[data-daykey]');
        if (k) { dayKey = k.dataset.daykey; return showSub('dias'); }
        const h = e.target.closest('[data-dsort]');
        if (h) {
          const key = h.dataset.dsort;
          daySort = daySort.k === key ? { k: key, dir: -daySort.dir } : { k: key, dir: key === 'day' || /^c(pc|pm|ost)/.test(key) ? 1 : -1 };
          showSub('dias');
        }
      };
      const repaint = () => {
        const f = document.activeElement?.matches?.('[data-msearch]');
        const pos = f ? document.activeElement.selectionStart : 0;
        $('#treeBox').innerHTML = mgrHtml(R);
        if (f) { const i = $('#treeBox [data-msearch]'); i.focus(); i.setSelectionRange(pos, pos); }
      };
      const analyze = (level, ids) => {
        const names = ids.map((id) => R[level].find((x) => x.id === id)?.name || '');
        saveScope({ level, ids, name: ids.length === 1 ? names[0] : `${ids.length} selecionados` });
        $('#ov').scrollIntoView({ behavior: 'smooth', block: 'start' });
        load().catch(showError);
      };
      $('#treeBox').oninput = (e) => { if (e.target.matches('[data-msearch]')) { mgr.q = e.target.value; repaint(); } };
      $('#treeBox').onchange = (e) => {
        const L = mgr.level;
        if (e.target.matches('[data-mall]')) {
          const ids = [...$('#treeBox').querySelectorAll('[data-mck]')].map((x) => x.dataset.mck);
          ids.forEach((id) => (e.target.checked ? mgr.sel[L].add(id) : mgr.sel[L].delete(id)));
          return repaint();
        }
        const ck = e.target.closest('[data-mck]');
        if (ck) { ck.checked ? mgr.sel[L].add(ck.dataset.mck) : mgr.sel[L].delete(ck.dataset.mck); repaint(); }
      };
      $('#treeBox').onclick = (e) => {
        const clr = e.target.closest('[data-mclear]');
        if (clr) { e.stopPropagation(); mgr.sel[clr.dataset.mclear].clear(); return repaint(); }
        const lv = e.target.closest('[data-mlevel]');
        if (lv) { mgr.level = lv.dataset.mlevel; return repaint(); }
        const f = e.target.closest('[data-mfilter]');
        if (f) { mgr.filter = f.dataset.mfilter; return repaint(); }
        const so = e.target.closest('[data-msort]');
        if (so) {
          const key = so.dataset.msort;
          mgr.sort = mgr.sort.k === key ? { k: key, dir: -mgr.sort.dir } : { k: key, dir: ['name', 'status', 'cpc', 'cpm', 'cost_conversation'].includes(key) ? 1 : -1 };
          return repaint();
        }
        const op = e.target.closest('[data-mopen]');
        if (op) {
          const id = op.dataset.mopen;
          if (op.hasAttribute('data-leaf')) return analyze('ad', [id]);
          // Como no Gerenciador: clicar no nome marca o item e abre o nível de baixo.
          const L = mgr.level;
          mgr.sel[L] = new Set([id]);
          if (L === 'campaign') mgr.sel.adset.clear();
          mgr.sel.ad.clear();
          mgr.level = L === 'campaign' ? 'adset' : 'ad';
          return repaint();
        }
        if (e.target.closest('[data-mapply]')) {
          const ids = [...mgr.sel[mgr.level]];
          if (ids.length) analyze(mgr.level, ids);
        }
      };
      $('#accSel').onchange = async (e) => {
        const v = e.target.value;
        const ids = v === '*' ? accs.map((a) => a.id) : [v];
        e.target.disabled = true;
        try {
          await api('/meta-ads/accounts', { method: 'PUT', body: { ids } });
          saveScope(null); // a campanha escolhida era de outra conta
          open.clear();
          $('#ov').innerHTML = '<div class="loading">Carregando os dados da conta…</div>';
          await load();
        } catch (er) {
          toast(er.message, 'error');
          e.target.disabled = false;
        }
      };
      $('[data-meta-manage]').onclick = () => openMetaAds(() => load().catch(showError));
      $('[data-pickscope]').onclick = () => { showSub('metricas'); $('#treeCard').scrollIntoView({ behavior: 'smooth', block: 'start' }); };
      const all = $('[data-scope-all]');
      if (all) all.onclick = () => { saveScope(null); load().catch(showError); };
      $('#crBox').onclick = (e) => {
        const b = e.target.closest('[data-rank]');
        if (!b) return;
        rank = b.dataset.rank;
        $('#crBox').innerHTML = creativesHtml(t.creatives);
      };
    }

    async function load() {
      if (tab === 'trafego') return loadTraffic();
      const conn = Number($('#conn').value) || 0;
      const s = await api(`/stats/overview?${range.qs}&conn=${conn}`);
      const ads = null;
      const c = s.current;
      const p = s.previous;
      $('#sub').textContent = `O resumo do seu negócio: ${periodLabel()}${conn ? ` · número ${$('#conn').selectedOptions[0].textContent}` : ''}.`;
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
