// Pedidos: quadro por situação. Os avisos do checkout mudam os cartões de coluna sozinhos.
import { api } from '../api.js?v=202612102335';
import { icon, esc, timeLabel, formatPhone, toast, modal, confirmDialog } from '../ui.js?v=202612102335';
import { periodPicker } from '../period.js?v=202612102335';
import { money, ORDER_STATUS, sourceLabel } from '../charts.js?v=202612102335';

export default {
  mount(root) {
    root.innerHTML = `
      <div class="page page-wide">
        <div class="page-head">
          <div>
            <h1>Pedidos</h1>
            <p>Vendas que chegam dos checkouts pelos webhooks. Arraste um cartão para mudar a situação à mão.</p>
          </div>
          <div class="toolbar">
            <div class="search" style="width:240px">${icon('search')}<input class="input" id="q" placeholder="Cliente, produto, e-mail…" /></div>
            <a class="btn" href="/app/configuracoes/integracoes" data-link>${icon("link")} Integrações</a>
            <button class="btn btn-primary" id="add">${icon('plus')} Lançar venda</button>
          </div>
        </div>
        <div id="period" class="period-row"></div>
        <div id="board" class="board"><div class="loading">Carregando…</div></div>
      </div>`;
    const $ = (s) => root.querySelector(s);
    let orders = [];
    let range = periodPicker($('#period'), (r) => {
      range = r;
      load().catch(showError);
    });

    function card(o) {
      const who = o.customer_name || o.contact_name || formatPhone(o.customer_phone) || o.customer_email || 'Cliente';
      return `<div class="ocard" draggable="true" data-id="${o.id}">
        <div class="ocard-top"><b>${esc(who)}</b><span class="oval">${money(o.amount_cents, o.currency)}</span></div>
        <div class="ocard-prod">${esc(o.product || '—')}</div>
        <div class="ocard-foot"><span class="badge">${esc(sourceLabel(o.source))}</span><span>${timeLabel(o.updated_at)}</span></div>
      </div>`;
    }

    function render() {
      const q = $('#q').value.trim().toLowerCase();
      const list = orders.filter((o) => !q || [o.customer_name, o.contact_name, o.product, o.customer_email, o.customer_phone, o.external_id].some((v) => String(v || '').toLowerCase().includes(q)));
      $('#board').innerHTML = ORDER_STATUS.map((s) => {
        const col = list.filter((o) => o.status === s.key);
        const total = col.reduce((a, o) => a + (o.amount_cents || 0), 0);
        return `<div class="bcol" data-status="${s.key}">
          <div class="bcol-head st-${s.key}">
            <div><b>${s.label}</b> <span class="count-pill">${col.length}</span></div>
            <div class="small muted">${money(total)} · ${s.hint}</div>
          </div>
          <div class="bcol-body">${col.length ? col.map(card).join('') : '<div class="bcol-empty">Nenhum pedido</div>'}</div>
        </div>`;
      }).join('');
    }

    async function load() {
      ({ orders } = await api(`/orders?${range.qs}`));
      render();
    }
    const showError = (e) => ($('#board').innerHTML = `<div class="alert">${esc(e.message)}</div>`);

    async function move(id, status) {
      const o = orders.find((x) => x.id === id);
      if (!o || o.status === status) return;
      const old = o.status;
      o.status = status;
      render();
      try {
        Object.assign(o, await api(`/orders/${id}`, { method: 'PATCH', body: { status } }));
        render();
      } catch (e) {
        o.status = old;
        render();
        toast(e.message, 'error');
      }
    }

    // Arrastar e soltar
    let dragId = null;
    $('#board').addEventListener('dragstart', (e) => {
      const c = e.target.closest('.ocard');
      if (!c) return;
      dragId = Number(c.dataset.id);
      c.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', String(dragId));
    });
    $('#board').addEventListener('dragend', (e) => {
      e.target.closest('.ocard')?.classList.remove('dragging');
      root.querySelectorAll('.bcol.over').forEach((x) => x.classList.remove('over'));
    });
    $('#board').addEventListener('dragover', (e) => {
      const col = e.target.closest('.bcol');
      if (!col || dragId == null) return;
      e.preventDefault();
      root.querySelectorAll('.bcol.over').forEach((x) => x !== col && x.classList.remove('over'));
      col.classList.add('over');
    });
    $('#board').addEventListener('drop', (e) => {
      const col = e.target.closest('.bcol');
      if (!col || dragId == null) return;
      e.preventDefault();
      col.classList.remove('over');
      move(dragId, col.dataset.status);
      dragId = null;
    });

    // Detalhes do pedido
    $('#board').addEventListener('click', async (e) => {
      const c = e.target.closest('.ocard');
      if (!c) return;
      const o = orders.find((x) => x.id === Number(c.dataset.id));
      const row = (k, v) => (v ? `<div class="kv"><span>${k}</span><b>${v}</b></div>` : '');
      const action = await new Promise((resolve) => {
        modal({
          title: o.product || 'Pedido',
          body: `<div class="kv-list">
            ${row('Valor', money(o.amount_cents, o.currency))}
            ${row('Situação', esc(ORDER_STATUS.find((s) => s.key === o.status)?.label))}
            ${row('Cliente', esc(o.customer_name || o.contact_name || ''))}
            ${row('WhatsApp', esc(formatPhone(o.customer_phone)))}
            ${row('E-mail', esc(o.customer_email))}
            ${row('Pagamento', esc(o.payment_method))}
            ${row('Origem', esc(sourceLabel(o.source)) + (o.webhook_name ? ` · ${esc(o.webhook_name)}` : ''))}
            ${row('Código no checkout', esc(o.external_id))}
            ${row('Criado', timeLabel(o.created_at))}
            ${row('Pago em', o.paid_at ? timeLabel(o.paid_at) : '')}
            ${o.checkout_url ? row('Link de pagamento', `<a href="${esc(o.checkout_url)}" target="_blank" rel="noopener">abrir</a>`) : ''}
          </div>
          <div class="modal-extra">
            ${o.contact_id ? `<a class="btn btn-sm" href="/app/conversas/${o.contact_id}" data-link data-go>${icon('chat')} Abrir conversa</a>` : ''}
            <button type="button" class="btn btn-sm btn-ghost btn-danger" data-delorder>${icon('trash')} Excluir pedido</button>
          </div>`,
          confirm: 'Fechar',
        }).then(() => resolve(null));
        setTimeout(() => {
          const back = document.querySelector('.modal-back:last-of-type');
          back?.querySelector('[data-delorder]')?.addEventListener('click', () => {
            back.remove();
            resolve('delete');
          });
          back?.querySelector('[data-go]')?.addEventListener('click', () => back.remove());
        });
      });
      if (action !== 'delete') return;
      if (!(await confirmDialog('Excluir pedido?', 'Ele sai do quadro e das contas da Visão geral. Não dá para desfazer.'))) return;
      try {
        await api(`/orders/${o.id}`, { method: 'DELETE' });
        orders = orders.filter((x) => x.id !== o.id);
        render();
        toast('Pedido excluído.');
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    $('#add').onclick = () =>
      modal({
        title: 'Lançar venda',
        text: 'Para vendas feitas fora do checkout (Pix direto, dinheiro…).',
        body: `
          <div class="field"><label>Produto</label><input class="input" name="product" maxlength="200" placeholder="ex.: Bolo de pote" /></div>
          <div class="row-2">
            <div class="field"><label>Valor (R$)</label><input class="input" name="amount" inputmode="decimal" placeholder="97,00" /></div>
            <div class="field"><label>Situação</label><select class="input" name="status">${ORDER_STATUS.map((s) => `<option value="${s.key}" ${s.key === 'paid' ? 'selected' : ''}>${s.label}</option>`).join('')}</select></div>
          </div>
          <div class="field"><label>Nome do cliente</label><input class="input" name="customer_name" maxlength="120" /></div>
          <div class="field"><label>WhatsApp do cliente</label><input class="input" name="customer_phone" placeholder="(71) 99999-0000" />
            <div class="hint">Se tiver, o pedido fica ligado à conversa dele.</div></div>`,
        confirm: 'Lançar',
        onConfirm: async (f) => {
          const o = await api('/orders', {
            method: 'POST',
            body: { product: f.product.value, amount: f.amount.value, status: f.status.value, customer_name: f.customer_name.value, customer_phone: f.customer_phone.value },
          });
          orders.unshift(o);
          render();
          toast('Venda lançada.');
        },
      });

    $('#q').oninput = render;
    load().catch(showError);

    let t;
    return {
      onEvent(name, d) {
        if (name !== 'order') return;
        const i = orders.findIndex((o) => o.id === d.order.id);
        if (i >= 0) {
          Object.assign(orders[i], d.order);
          render();
          root.querySelector(`.ocard[data-id="${d.order.id}"]`)?.classList.add('flash');
        } else {
          clearTimeout(t);
          t = setTimeout(() => load().catch(() => {}), 300);
        }
      },
      destroy() {
        clearTimeout(t);
      },
    };
  },
};
