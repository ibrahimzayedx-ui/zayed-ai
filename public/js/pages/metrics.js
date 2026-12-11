// Métricas por automação: execuções, quantas chegaram ao fim, onde as pessoas param e erros por bloco.
import { api } from '../api.js?v=202612102335';
import { icon, esc, timeLabel, formatPhone } from '../ui.js?v=202612102335';
import { periodPicker, periodLabel } from '../period.js?v=202612102335';
import { hBars, bindTips, num, SERIES } from '../charts.js?v=202612102335';

const TYPE_LABEL = {
  start: 'Início',
  message: 'Mensagem',
  media: 'Mídia',
  delay: 'Esperar',
  question: 'Pergunta',
  options: 'Opções',
  condition: 'Condição',
  action: 'Ação',
  goto: 'Ir para fluxo',
  webhook: 'Webhook',
  handoff: 'Atendente',
};
const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '—');

function blockName(n) {
  const d = n.data || {};
  const text = d.text || d.caption || d.url || d.label || d.keywords || '';
  const short = String(text).replace(/\s+/g, ' ').slice(0, 48);
  return `${TYPE_LABEL[n.type] || n.type}${short ? ` · ${short}${text.length > 48 ? '…' : ''}` : ''}`;
}

export default {
  mount(root, [flowId], { navigate }) {
    root.innerHTML = `
      <div class="page">
        <div class="page-head">
          <div>
            ${flowId ? `<a class="back-link" href="/app/metricas" data-link>← Todas as automações</a>` : ''}
            <h1 id="title">Métricas</h1>
            <p id="sub">Quantas pessoas cada automação atendeu, quantas chegaram ao fim e onde travaram.</p>
          </div>
        </div>
        <div class="period-row metrics-filters"><div id="period"></div>${flowId ? '' : `<label class="num-select">${icon('whatsapp')}<select class="input" id="conn"><option value="0">Todos os números</option></select></label>`}</div>
        <div id="box"><div class="loading">Carregando…</div></div>
      </div>`;
    const $ = (s) => root.querySelector(s);
    bindTips(root);
    if ($('#conn')) {
      api('/connections').then((r) => {
        $('#conn').innerHTML += (r.connections || []).map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
      }).catch(() => {});
      $('#conn').onchange = () => load().catch(showError);
    }
    let range = periodPicker($('#period'), (r) => {
      range = r;
      load().catch(showError);
    });

    async function loadList() {
      const conn = Number($('#conn')?.value) || 0;
      const { flows, summary } = await api(`/metrics/flows?${range.qs}&conn=${conn}`);
      const connName = conn ? $('#conn').selectedOptions[0].textContent : 'Todos os números';
      $('#sub').textContent = `Quantas pessoas cada automação atendeu ${periodLabel()}, quantas chegaram ao fim e onde travaram.`;
      if (!flows.length) {
        $('#box').innerHTML = `<div class="card"><div class="empty"><div><div class="icon-wrap">${icon('chart')}</div><h3>Nenhuma automação ainda</h3><div class="small">Crie uma automação e as métricas aparecem aqui.</div></div></div></div>`;
        return;
      }
      const t = flows.reduce((a, f) => ({ executions: a.executions + f.executions, completed: a.completed + f.completed + f.handoff, stuck: a.stuck + f.stuck, errors: a.errors + f.errors, waiting: a.waiting + f.waiting }), { executions: 0, completed: 0, stuck: 0, errors: 0, waiting: 0 });
      $('#box').innerHTML = `
        <div class="stats">
          <div class="card stat"><div class="label">Leads que chegaram <span class="st-ico">${icon('userPlus')}</span></div><div class="value">${num(summary.leads)}</div><div class="foot">no período · ${esc(connName)}</div></div>
          <div class="card stat"><div class="label">Em atendimento agora <span class="st-ico live"><span class="dot"></span></span></div><div class="value">${num(summary.in_service)}</div><div class="foot">conversas com a equipe neste instante</div></div>
          <div class="card stat"><div class="label">Execuções concluídas <span class="st-ico ok">${icon('check')}</span></div><div class="value">${num(t.completed)}</div><div class="foot">${pct(t.completed, t.executions)} de ${num(t.executions)} execuções chegaram ao fim</div></div>
          <div class="card stat"><div class="label">Execuções em andamento <span class="st-ico warn">${icon('hourglass')}</span></div><div class="value">${num(t.waiting + t.stuck)}</div><div class="foot">${num(t.stuck)} delas paradas em um bloco há mais de 24 h · ${num(t.errors)} erros</div></div>
        </div>
        <div class="card"><div class="table-wrap"><table class="table">
          <thead><tr><th>Automação</th><th class="num">Execuções</th><th class="num">Concluídas</th><th class="num">Atendente</th><th class="num">Em andamento</th><th class="num">Travadas</th><th class="num">Erros</th><th class="num">Desistiram</th><th></th></tr></thead>
          <tbody>${flows.map((f) => `
            <tr data-id="${f.id}" class="clickable">
              <td><b>${esc(f.name)}</b> ${f.active ? '<span class="badge badge-green">Ativa</span>' : '<span class="badge">Rascunho</span>'}</td>
              <td class="num">${num(f.executions)}</td>
              <td class="num">${num(f.completed)} <span class="muted small">${f.executions ? pct(f.completed, f.executions) : ''}</span></td>
              <td class="num">${num(f.handoff)}</td>
              <td class="num">${num(f.waiting)}</td>
              <td class="num">${f.stuck ? `<span class="badge badge-yellow">${icon('clock')} ${f.stuck}</span>` : '0'}</td>
              <td class="num">${f.errors ? `<span class="badge badge-red">${icon('alert')} ${f.errors}</span>` : '0'}</td>
              <td class="num">${num(f.dropped)}</td>
              <td style="text-align:right">${icon('chart')}</td>
            </tr>`).join('')}</tbody></table></div></div>
        <p class="hint" style="margin-top:10px">Travada: parou num bloco esperando resposta há mais de 24 h. Desistiram: a pessoa não respondeu dentro do tempo limite ou um atendente assumiu antes do fim. Os testes do simulador não entram na conta.</p>`;
    }

    async function loadFlow() {
      const m = await api(`/metrics/flows/${flowId}?${range.qs}`);
      $('#title').textContent = m.flow.name;
      $('#sub').textContent = `Passagens por bloco ${periodLabel()}: onde as pessoas seguem, param e onde dá erro.`;
      const start = m.nodes.find((n) => n.type === 'start');
      const total = start?.visits || Math.max(0, ...m.nodes.map((n) => n.visits));
      const nodes = m.nodes.filter((n) => n.type !== 'start').sort((a, b) => b.visits - a.visits);
      $('#box').innerHTML = `
        <div class="grid-2 grid-wide">
          <div class="card card-pad">
            <h2>Passagens por bloco</h2>
            <p class="card-sub">${num(total)} pessoa(s) entraram nesta automação no período.</p>
            ${total ? hBars(nodes.filter((n) => n.visits).map((n) => ({ label: blockName(n), value: n.visits, sub: `${pct(n.visits, total)} de quem entrou` })), { color: SERIES.green }) : '<div class="empty small"><div>Ninguém passou por esta automação no período.</div></div>'}
          </div>
          <div class="card card-pad">
            <h2>Onde as pessoas pararam</h2>
            <p class="card-sub">Último bloco de quem ainda não terminou, desistiu ou deu erro.</p>
            ${nodes.some((n) => n.stopped) ? hBars(nodes.filter((n) => n.stopped).sort((a, b) => b.stopped - a.stopped).map((n) => ({ label: blockName(n), value: n.stopped })), { color: SERIES.blue }) : '<div class="empty small"><div>Ninguém parado no meio do caminho.</div></div>'}
          </div>
        </div>
        <div class="card" style="margin-top:14px"><div class="table-wrap"><table class="table">
          <thead><tr><th>Bloco</th><th class="num">Passagens</th><th class="num">Pararam aqui</th><th class="num">Erros</th></tr></thead>
          <tbody>${nodes.map((n) => `<tr><td>${esc(blockName(n))}</td><td class="num">${num(n.visits)}</td><td class="num">${num(n.stopped)}</td><td class="num">${n.errors ? `<span class="badge badge-red">${icon('alert')} ${n.errors}</span>` : '0'}</td></tr>`).join('')}</tbody>
        </table></div></div>
        <div class="card card-pad" style="margin-top:14px">
          <h2>Erros recentes</h2>
          ${m.errors.length ? `<ul class="recent">${m.errors.map((e) => {
            const n = m.nodes.find((x) => x.id === e.node_id);
            return `<li><div><b>${esc(n ? blockName(n) : 'Bloco removido')}</b><span>${esc(e.message || '')}</span></div>
              <div class="r">${e.contact_id ? `<a href="/app/conversas/${e.contact_id}" data-link>${esc(e.contact_name || formatPhone(e.contact_phone))}</a>` : ''}<span>${timeLabel(e.created_at)}</span></div></li>`;
          }).join('')}</ul>` : '<p class="muted small" style="margin:6px 0 0">Nenhum erro no período. 🎉</p>'}
        </div>
        <div style="margin-top:14px"><a class="btn" href="/app/automacoes/${m.flow.id}" data-link>${icon('edit')} Abrir no editor</a></div>`;
    }

    const load = () => (flowId ? loadFlow() : loadList());
    const showError = (e) => ($('#box').innerHTML = `<div class="alert">${esc(e.message)}</div>`);
    $('#box').addEventListener('click', (e) => {
      const tr = e.target.closest('tr[data-id]');
      if (tr) navigate(`/app/metricas/${tr.dataset.id}`);
    });
    load().catch(showError);
  },
};
