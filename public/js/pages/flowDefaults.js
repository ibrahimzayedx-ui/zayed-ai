// Automações › Fluxos padrão: qual fluxo atende cada número de WhatsApp (o mesmo fluxo pode atender vários).
import { api } from '../api.js?v=202612110732';
import { icon, esc, toast, formatPhone } from '../ui.js?v=202612110732';
import { mountPanel } from './flowsPanel.js?v=202612110732';

const STATUS = { connected: ['ok', 'Conectado'], qr: ['warn', 'Esperando QR Code'], starting: ['warn', 'Conectando…'], disconnected: ['danger', 'Desconectado'], error: ['danger', 'Com erro'] };

export default {
  mount(root, _params, ctx) {
    root.innerHTML = `
      <div class="auto-layout">
        <aside class="flows-panel" id="panel"></aside>
        <div class="auto-main"><div class="page">
          <div class="page-head"><div>
            <h1>Fluxos padrão</h1>
            <p>Escolha qual fluxo atende cada número. O mesmo fluxo pode atender vários números: edite uma vez e vale para todos.</p>
          </div><span class="fd-count" id="fdCount"></span></div>
          <div id="fdList"><div class="loading">Carregando…</div></div>
          <p class="muted small fd-note">O fluxo padrão responde as mensagens que nenhuma palavra-chave pegou. Fluxos com palavra-chave e o de contato novo continuam funcionando normalmente.</p>
        </div></div>
      </div>`;
    const $ = (s) => root.querySelector(s);
    let data = { connections: [], flows: [] };
    const pick = {}; // escolha ainda não confirmada, por número

    function draw() {
      const { connections, flows } = data;
      const withFlow = connections.filter((c) => c.default_flow_id && flows.some((f) => f.id === c.default_flow_id)).length;
      $('#fdCount').textContent = `${withFlow} de ${connections.length} com fluxo`;
      if (!connections.length) {
        $('#fdList').innerHTML = `<div class="card"><div class="empty"><div><div class="icon-wrap">${icon('wifi')}</div><h3>Nenhum número conectado</h3>
          <div class="small" style="margin-bottom:16px">Conecte um WhatsApp para escolher o fluxo dele.</div>
          <a class="btn btn-primary" href="/app/configuracoes/conexoes" data-link>${icon('plus')} Conectar número</a></div></div></div>`;
        return;
      }
      $('#fdList').innerHTML = connections.map((c) => {
        const cur = flows.some((f) => f.id === c.default_flow_id) ? c.default_flow_id : '';
        const sel = pick[c.id] ?? cur;
        const changed = String(sel) !== String(cur);
        const [cls, label] = STATUS[c.status] || ['', c.status];
        return `<div class="card fd-row" data-conn="${c.id}">
          <div class="fd-wa ${c.status === 'connected' ? 'on' : ''}">${icon('whatsapp')}</div>
          <div class="fd-info"><b>${esc(c.name)}</b><span class="muted">${c.phone ? esc(formatPhone(c.phone)) : 'sem número'}</span></div>
          <div class="fd-status"><span class="fd-dot ${cls}"></span><span class="fd-st ${cls}">${label}</span>${c.paused ? '<span class="badge">robô desligado</span>' : ''}</div>
          <select class="select fd-select" data-sel="${c.id}">
            <option value="">Nenhum fluxo</option>
            ${flows.map((f) => `<option value="${f.id}" ${String(f.id) === String(sel) ? 'selected' : ''}>${esc(f.name)}${f.active ? '' : ' (rascunho)'}</option>`).join('')}
          </select>
          <button class="btn btn-primary fd-ok" data-ok="${c.id}" ${changed ? '' : 'disabled'}>${icon('check')} Confirmar</button>
          <button class="btn btn-icon fd-clear" data-clear="${c.id}" title="Tirar o fluxo deste número" ${cur || changed ? '' : 'disabled'}>${icon('x')}</button>
        </div>`;
      }).join('');
    }

    async function load() {
      data = await api('/flow-defaults');
      draw();
    }
    async function save(connId, flowId) {
      try {
        const r = await api(`/flow-defaults/${connId}`, { method: 'PUT', body: { flow_id: flowId || null } });
        delete pick[connId];
        const c = data.connections.find((x) => x.id === connId);
        const f = data.flows.find((x) => x.id === Number(flowId));
        toast(f ? `"${f.name}" agora atende ${c.name}.${r.activated ? ' O fluxo estava em rascunho e foi ativado.' : ''}` : `${c.name} ficou sem fluxo padrão.`);
        await load();
        panel.reload();
        ctx.refreshAlerts?.();
      } catch (e) {
        toast(e.message, 'error');
      }
    }

    root.addEventListener('change', (e) => {
      const s = e.target.closest('[data-sel]');
      if (!s) return;
      pick[Number(s.dataset.sel)] = s.value;
      draw();
    });
    root.addEventListener('click', (e) => {
      const ok = e.target.closest('[data-ok]');
      if (ok) return save(Number(ok.dataset.ok), pick[Number(ok.dataset.ok)]);
      const cl = e.target.closest('[data-clear]');
      if (cl) {
        const id = Number(cl.dataset.clear);
        const c = data.connections.find((x) => x.id === id);
        if (pick[id] !== undefined && String(pick[id]) !== String(c.default_flow_id || '')) {
          delete pick[id];
          return draw();
        }
        return save(id, null);
      }
    });

    const panel = mountPanel($('#panel'), { ctx, defaultsPage: true });
    load().catch((e) => ($('#fdList').textContent = e.message));
    return { onEvent: (name) => name === 'connection' && load().catch(() => {}) };
  },
};
