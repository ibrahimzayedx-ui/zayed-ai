// Pedidos: quadro por situação. Os avisos do checkout mudam os cartões de coluna sozinhos.
import { api, query } from '../api.js?v=202612110907';

// Situação da entrega (Correios)
const TRK = { posted: ['Postado', 'trk-posted'], in_transit: ['Em trânsito', 'trk-transit'], out_for_delivery: ['Saiu para entrega', 'trk-out'], pickup: ['Aguardando retirada', 'trk-pickup'], delivered: ['Entregue', 'trk-done'], issue: ['Problema na entrega', 'trk-issue'], returned: ['Devolvido', 'trk-issue'] };
const trkBadge = (o) => (o.tracking_code ? `<span class="trk-badge ${TRK[o.tracking_status]?.[1] || ''}" title="${esc(o.tracking_last || o.tracking_code)}">${icon('send', 'mini')} ${TRK[o.tracking_status]?.[0] || 'Rastreando'}</span>` : '');
import { icon, esc, timeLabel, formatPhone, toast, modal, confirmDialog } from '../ui.js?v=202612110907';
import { periodPicker } from '../period.js?v=202612110907';
import { money, ORDER_STATUS, sourceLabel } from '../charts.js?v=202612110907';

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
        ${trkBadge(o)}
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
    $('#board').addEventListener('click', (e) => {
      const c = e.target.closest('.ocard');
      if (c) openOrder(Number(c.dataset.id));
    });
    // Rastreio dentro dos detalhes do pedido
    async function drawTracking(box, o) {
      box.innerHTML = '<div class="muted small">Carregando rastreio…</div>';
      let t;
      try {
        t = await api(`/orders/${o.id}/tracking`);
      } catch (er) {
        box.innerHTML = `<div class="muted small">${esc(er.message)}</div>`;
        return;
      }
      if (!t.code) {
        box.innerHTML = `<div class="trk-head"><b>${icon('send')} Rastreio da entrega</b></div>
          ${t.ready ? `<div class="trk-add"><input class="input" id="trkCode" maxlength="20" placeholder="Código dos Correios, ex.: AB123456789BR" /><button type="button" class="btn btn-primary" id="trkGo">Rastrear</button></div>
          <div class="hint">O Zayed AI confere sozinho e avisa você a cada movimentação da encomenda.</div>` : '<div class="muted small">O rastreio dos Correios ainda não foi ativado nesta plataforma.</div>'}`;
        const go = box.querySelector('#trkGo');
        if (go) {
          const send = async () => {
            go.disabled = true;
            go.innerHTML = '<span class="spinner sm"></span>';
            try {
              const r = await api(`/orders/${o.id}/tracking`, { method: 'PUT', body: { code: box.querySelector('#trkCode').value } });
              Object.assign(o, r.order);
              render();
              if (r.warn) toast(`Código salvo. ${r.warn}`, 'error');
              else toast('Rastreio ligado. Você será avisado a cada movimentação.');
              drawTracking(box, o);
            } catch (er) {
              toast(er.message, 'error');
              go.disabled = false;
              go.textContent = 'Rastrear';
            }
          };
          go.onclick = send;
          box.querySelector('#trkCode').onkeydown = (ev) => ev.key === 'Enter' && (ev.preventDefault(), send());
        }
        return;
      }
      const st = TRK[t.status];
      box.innerHTML = `<div class="trk-head"><b>${icon('send')} Rastreio <span class="mono">${esc(t.code)}</span></b>
          <span class="trk-badge ${st?.[1] || ''}">${st?.[0] || 'Aguardando os Correios'}</span></div>
        ${t.error ? `<div class="notice small">${icon('alert')}<span>${esc(t.error)}</span></div>` : ''}
        ${t.events.length ? `<ol class="trk-line">${t.events.map((ev, i) => `<li class="${i === 0 ? 'now' : ''} ${TRK[ev.status]?.[1] || ''}"><b>${esc(ev.description)}</b>
            ${ev.detail ? `<span class="muted small">${esc(ev.detail)}</span>` : ''}
            <span class="muted small">${esc(ev.place)}${ev.place ? ' · ' : ''}${timeLabel(ev.happened_at)}</span></li>`).join('')}</ol>`
          : '<div class="muted small">Nenhuma movimentação ainda. Assim que os Correios registrarem a postagem, ela aparece aqui.</div>'}
        <div class="trk-foot"><span class="muted small">${t.checked_at ? `Conferido ${timeLabel(t.checked_at)} · confere sozinho a cada hora` : ''}</span>
          <span><button type="button" class="btn btn-sm" id="trkRef">${icon('refresh')} Atualizar agora</button>
          <button type="button" class="btn btn-sm btn-ghost" id="trkDel" title="Parar de rastrear">${icon('x')}</button></span></div>`;
      box.querySelector('#trkRef').onclick = async (ev) => {
        ev.currentTarget.disabled = true;
        try {
          const r = await api(`/orders/${o.id}/tracking/refresh`, { method: 'POST' });
          Object.assign(o, r.order);
          render();
          toast(r.fresh ? `${r.fresh} movimentação(ões) nova(s).` : 'Sem novidades nos Correios.');
        } catch (er) {
          toast(er.message, 'error');
        }
        drawTracking(box, o);
      };
      box.querySelector('#trkDel').onclick = async () => {
        if (!(await confirmDialog('Parar de rastrear?', 'O código e o histórico deste pedido são apagados.', 'Parar'))) return;
        const r = await api(`/orders/${o.id}/tracking`, { method: 'DELETE' });
        Object.assign(o, r.order);
        render();
        drawTracking(box, o);
      };
    }

    async function openOrder(id) {
      const o = orders.find((x) => x.id === id);
      if (!o) return;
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
          <div class="trk-box" id="trkBox"></div>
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
          const tb = back?.querySelector('#trkBox');
          if (tb) drawTracking(tb, o);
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
    }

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
    // Vindo de um aviso de entrega (?pedido=ID): abre o pedido direto.
    const wanted = Number(query().get('pedido')) || 0;
    load().then(async () => {
      if (!wanted) return;
      if (!orders.some((x) => x.id === wanted)) {
        try {
          orders.push(...(await api(`/orders?id=${wanted}`)).orders);
        } catch {}
      }
      openOrder(wanted);
    }).catch(showError);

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
