// Webhook de saída: o Zayed AI avisa outro sistema (planilha, CRM, Make, n8n…) quando algo acontece.
import { api } from '../api.js?v=202612110846';
import { icon, esc, toast, modal, confirmDialog, timeLabel } from '../ui.js?v=202612110846';

export default {
  mount(root) {
    root.innerHTML = `<div class="page">
      <div class="page-head">
        <div><h1>Webhook</h1><p>Avise outro sistema na hora em que algo acontece aqui: mensagem, contato ou pedido.</p></div>
        <button class="btn btn-primary" id="add">${icon('plus')} Novo webhook</button>
      </div>
      <div id="list"><div class="loading">Carregando…</div></div>
      <div class="card card-pad" style="margin-top:14px">
        <h2>Como funciona</h2>
        <p class="card-sub">A cada evento escolhido, mandamos um <b>POST</b> com um JSON para o seu endereço:</p>
        <pre class="code">{ "event": "message.received", "sent_at": "2026-12-10T15:00:00Z", "data": { … } }</pre>
        <p class="hint">Para conferir que o aviso veio daqui, calcule o HMAC-SHA256 do corpo com a chave secreta do webhook e compare com o cabeçalho <code>X-Zayed-Signature</code>. Respostas lentas (mais de 8 segundos) contam como falha.</p>
      </div></div>`;
    const $ = (s) => root.querySelector(s);
    let data = { events: {}, hooks: [] };

    const evChecks = (sel = []) => Object.entries(data.events).map(([k, l]) => `
      <label class="check-row" style="margin:0 0 8px"><input type="checkbox" name="ev" value="${k}" ${sel.includes(k) ? 'checked' : ''} /> <span><b>${l}</b> <span class="muted small">${k}</span></span></label>`).join('');

    function draw() {
      $('#list').innerHTML = data.hooks.length ? data.hooks.map((h) => `
        <div class="card card-pad hook-card" data-id="${h.id}">
          <div class="hook-top">
            <div style="min-width:0;flex:1">
              <div class="hook-url">${icon('split')} <b>${esc(h.url)}</b></div>
              <div class="hook-ev">${h.events.map((e) => `<span class="badge">${esc(data.events[e] || e)}</span>`).join('')}</div>
            </div>
            <label class="switch" title="${h.active ? 'Pausar' : 'Ligar'}"><input type="checkbox" data-toggle ${h.active ? 'checked' : ''} /><span></span></label>
          </div>
          <div class="hook-secret"><span class="muted small">Chave secreta</span><code>${esc(h.secret)}</code><button class="btn btn-sm btn-ghost" data-copy>${icon('copy')}</button></div>
          <div class="hook-actions">
            <button class="btn btn-sm" data-test>${icon('send')} Enviar teste</button>
            <button class="btn btn-sm" data-edit>${icon('edit')} Editar</button>
            <button class="btn btn-sm btn-danger" data-del>${icon('trash')}</button>
          </div>
          ${h.logs.length ? `<div class="hook-logs"><div class="muted small" style="margin-bottom:6px">Últimos envios</div>${h.logs.slice(0, 6).map((l) => `
            <div class="hook-log"><span class="dot" style="color:${l.ok ? 'var(--accent)' : 'var(--danger)'}"></span>
              <span>${esc(l.event)}</span><span class="muted">${l.status ? `HTTP ${l.status}` : esc(l.error || '')}</span>
              <span class="muted">${l.ms} ms</span><span class="muted" style="margin-left:auto">${timeLabel(l.at)}</span></div>`).join('')}</div>` : ''}
        </div>`).join('')
        : `<div class="card"><div class="empty"><div><div class="icon-wrap">${icon('split')}</div><h3>Nenhum webhook ainda</h3>
            <div class="small">Crie um para mandar as mensagens e os pedidos para o seu CRM, planilha ou automação.</div></div></div></div>`;
    }

    const load = async () => {
      data = await api('/out-hooks');
      draw();
    };
    const form = (h) =>
      modal({
        title: h ? 'Editar webhook' : 'Novo webhook',
        body: `<div class="field"><label>Endereço que vai receber</label><input class="input" name="url" placeholder="https://seu-sistema.com/webhook" value="${esc(h?.url || '')}" /></div>
          <div class="field"><label>Eventos</label>${evChecks(h?.events || ['message.received'])}</div>`,
        confirm: h ? 'Salvar' : 'Criar',
        onConfirm: async (f) => {
          const body = { url: f.url.value, events: [...f.querySelectorAll('[name=ev]:checked')].map((x) => x.value) };
          await api(h ? `/out-hooks/${h.id}` : '/out-hooks', { method: h ? 'PATCH' : 'POST', body });
          await load();
        },
      });
    $('#add').onclick = () => form(null);
    $('#list').addEventListener('click', async (e) => {
      const card = e.target.closest('[data-id]');
      if (!card) return;
      const h = data.hooks.find((x) => x.id === Number(card.dataset.id));
      try {
        if (e.target.closest('[data-copy]')) {
          await navigator.clipboard.writeText(h.secret);
          toast('Chave copiada.');
        } else if (e.target.closest('[data-test]')) {
          const r = await api(`/out-hooks/${h.id}/test`, { method: 'POST' });
          toast(r.last.ok ? `Teste entregue (HTTP ${r.last.status}).` : `O teste falhou: ${r.last.error || `HTTP ${r.last.status}`}`, r.last.ok ? 'ok' : 'error');
          await load();
        } else if (e.target.closest('[data-edit]')) form(h);
        else if (e.target.closest('[data-del]')) {
          if (!(await confirmDialog('Apagar este webhook?', 'O endereço para de receber os avisos.', 'Apagar'))) return;
          await api(`/out-hooks/${h.id}`, { method: 'DELETE' });
          await load();
        }
      } catch (err) {
        toast(err.message, 'error');
      }
    });
    $('#list').addEventListener('change', async (e) => {
      if (!e.target.matches('[data-toggle]')) return;
      const id = e.target.closest('[data-id]').dataset.id;
      await api(`/out-hooks/${id}`, { method: 'PATCH', body: { active: e.target.checked } });
      toast(e.target.checked ? 'Webhook ligado.' : 'Webhook pausado.');
    });
    load();
  },
};
