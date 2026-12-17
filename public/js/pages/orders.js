// Pedidos: quadro por situação. Os avisos do checkout mudam os cartões de coluna sozinhos.
import { api, query, auth } from '../api.js?v=202612170815';
// Só o dono da plataforma ativa o rastreio (Administração › Ajustes): para ele, o aviso já leva até lá.
const activate = () => (auth.user?.is_super ? ` <a href="/app/admin?aba=ajustes" data-link class="trk-activate"><b>Ativar o rastreio agora</b></a>` : ' Fale com o suporte.');

// Situação da entrega (Correios)
const TRK = { posted: ['Postado', 'trk-posted'], in_transit: ['Em trânsito', 'trk-transit'], out_for_delivery: ['Saiu para entrega', 'trk-out'], pickup: ['Aguardando retirada', 'trk-pickup'], delivered: ['Entregue', 'trk-done'], issue: ['Problema na entrega', 'trk-issue'], returned: ['Devolvido', 'trk-issue'] };
// Chegou na casa do cliente e falta receber (pedidos lançados aqui, não pagos num checkout).
const toCharge = (o) => !o.webhook_id && o.tracking_code && o.tracking_status === 'delivered' && !o.received_at && !['canceled', 'refunded'].includes(o.status);
const moving = (o) => o.status === 'paid' && o.tracking_code && !['delivered', 'returned'].includes(o.tracking_status);
const bucket = (o) => (toCharge(o) ? 'delivered' : moving(o) ? 'transit' : o.status);
const trkBadge = (o) => (o.tracking_code ? `<span class="trk-badge ${TRK[o.tracking_status]?.[1] || ''}" title="${esc(o.tracking_last || o.tracking_code)}">${icon('send', 'mini')} ${TRK[o.tracking_status]?.[0] || 'Rastreando'}</span>` : '');
import { icon, esc, timeLabel, formatPhone, toast, modal, confirmDialog } from '../ui.js?v=202612170815';
import { periodPicker } from '../period.js?v=202612170815';
import { money, ORDER_STATUS, sourceLabel } from '../charts.js?v=202612170815';

export default {
  mount(root, _params, ctx = {}) {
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
            <button class="btn" id="trkNew">${icon('send')} Rastrear código</button>
            <button class="btn btn-primary" id="add">${icon('plus')} Lançar venda</button>
          </div>
        </div>
        <section class="transit card" id="transit"></section>
        <div id="period" class="period-row"></div>
        <div id="board" class="board"><div class="loading">Carregando…</div></div>
      </div>`;
    const $ = (s) => root.querySelector(s);
    let orders = [];
    let transit = [];
    let trkReady = true;
    // Bloco "Pedidos em trânsito": cada entrega com a etapa em que está, atualizado em tempo real.
    const STEPS = [['posted', 'Postado'], ['in_transit', 'Em trânsito'], ['out_for_delivery', 'Saiu para entrega'], ['delivered', 'Entregue']];
    const stepIdx = (st) => ({ posted: 0, in_transit: 1, out_for_delivery: 2, pickup: 2, delivered: 3 })[st] ?? (st ? 1 : -1);
    function transitItem(o) {
      const who = o.customer_name || o.contact_name || formatPhone(o.customer_phone) || 'Cliente';
      const at = stepIdx(o.tracking_status);
      const bad = o.tracking_status === 'issue' || o.tracking_status === 'returned';
      const steps = STEPS.map(([k, label], i) => {
        const name = i === 2 && o.tracking_status === 'pickup' ? 'Aguardando retirada' : label;
        return `<li class="${i < at ? 'done' : i === at ? 'now' : ''}"><span></span><em>${name}</em></li>`;
      }).join('');
      return `<div class="tr-item ${bad ? 'bad' : ''} ${o.tracking_status === 'delivered' ? 'ok' : ''}" data-open="${o.id}">
        <div class="tr-top"><div><b>${esc(who)}</b><span class="muted small"> · ${esc(o.product || 'Encomenda')}</span></div>
          <span class="trk-badge ${TRK[o.tracking_status]?.[1] || ''}">${TRK[o.tracking_status]?.[0] || 'Aguardando os Correios'}</span></div>
        <ol class="tr-steps">${steps}</ol>
        <div class="tr-last small"><span class="mono">${esc(o.tracking_code)}</span>${o.tracking_last ? ` · ${esc(o.tracking_last)}` : ''}${o.tracking_error ? ` · <span class="warn-t">${esc(o.tracking_error)}</span>` : ''}</div>
      </div>`;
    }
    function renderTransit() {
      const box = $('#transit');
      const moving = transit.filter((o) => !['delivered', 'returned'].includes(o.tracking_status)).length;
      box.innerHTML = `<div class="tr-head"><div><h2>${icon('send')} Pedidos em trânsito <span class="count-pill">${moving}</span></h2>
          <p class="muted small">Acompanhamento automático dos Correios: cada movimentação atualiza aqui na hora e gera um aviso.</p></div>
          <button class="btn btn-sm" data-trk-new>${icon('plus')} Rastrear código</button></div>
        ${transit.length ? `<div class="tr-list">${transit.map(transitItem).join('')}</div>`
          : `<div class="tr-empty muted small">${trkReady ? 'Nenhuma entrega sendo acompanhada. Clique em <b>Rastrear código</b> e cole o código dos Correios que você recebeu.' : `O rastreio ainda não foi ativado nesta plataforma.${activate()}`}</div>`}`;
    }
    async function loadTransit() {
      const r = await api('/tracking/active');
      transit = r.orders;
      trkReady = r.ready;
      renderTransit();
    }
    function newTracking() {
      modal({
        title: 'Rastrear código dos Correios',
        text: 'Cole o código que você recebeu (do produtor ou da loja). O sistema acompanha sozinho e avisa a cada movimentação.',
        body: `
          <div class="field"><label>Código de rastreio</label><input class="input mono" name="code" maxlength="20" placeholder="AB123456789BR" style="text-transform:uppercase" /></div>
          <div class="field"><label>Produto</label><input class="input" name="product" maxlength="200" placeholder="ex.: Kit Skincare" /></div>
          <div class="row-2">
            <div class="field"><label>Nome do cliente</label><input class="input" name="customer_name" maxlength="120" /></div>
            <div class="field"><label>WhatsApp do cliente</label><input class="input" name="customer_phone" placeholder="(71) 99999-0000" /></div>
          </div>`,
        confirm: 'Rastrear',
        onConfirm: async (f) => {
          const code = f.code.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
          if (!/^[A-Z]{2}\d{9}[A-Z]{2}$/.test(code)) throw new Error('Código inválido. O dos Correios tem 13 caracteres, como AB123456789BR.');
          const o = await api('/orders', { method: 'POST', body: { product: f.product.value || 'Encomenda', status: 'paid', customer_name: f.customer_name.value, customer_phone: f.customer_phone.value } });
          const r = await api(`/orders/${o.id}/tracking`, { method: 'PUT', body: { code } });
          if (r.warn) toast(`Código salvo. ${r.warn}`, 'error');
          else toast('Rastreio ligado. Você será avisado a cada movimentação.');
          await Promise.all([load(), loadTransit()]);
        },
      });
    }
    root.addEventListener('click', (e) => {
      if (e.target.closest('#trkNew, [data-trk-new]')) return newTracking();
      const it = e.target.closest('[data-open]');
      if (it) openOrder(Number(it.dataset.open));
    });
    let range = periodPicker($('#period'), (r) => {
      range = r;
      load().catch(showError);
    });

    function card(o) {
      const who = o.customer_name || o.contact_name || formatPhone(o.customer_phone) || o.customer_email || 'Cliente';
      const charge = toCharge(o);
      return `<div class="ocard ${charge ? 'ocard-charge' : ''}" draggable="true" data-id="${o.id}">
        <div class="ocard-top"><b>${esc(who)}</b><span class="oval">${money(o.amount_cents, o.currency)}</span></div>
        <div class="ocard-prod">${esc(o.product || '—')}</div>
        ${charge ? `<div class="charge-note">${icon('check', 'mini')} Chegou na casa do cliente. <b>Cobre o pagamento.</b></div>
          <button type="button" class="btn btn-sm btn-success" data-received="${o.id}">${icon('money')} Já recebi</button>` : trkBadge(o)}
        <div class="ocard-foot"><span class="badge">${esc(sourceLabel(o.source))}</span><span>${timeLabel(o.updated_at)}</span></div>
      </div>`;
    }

    function render() {
      const q = $('#q').value.trim().toLowerCase();
      const list = orders.filter((o) => !q || [o.customer_name, o.contact_name, o.product, o.customer_email, o.customer_phone, o.external_id].some((v) => String(v || '').toLowerCase().includes(q)));
      // "Em trânsito": pedidos pagos com código de rastreio que ainda não chegaram (saem de Pago enquanto viajam).
      // "Entregue · cobrar": chegaram na casa do cliente e falta receber; com "Já recebi" vão para Pago.
      const cols = [...ORDER_STATUS];
      cols.splice(cols.findIndex((s) => s.key === 'paid') + 1, 0,
        { key: 'transit', label: 'Em trânsito', hint: 'Enviado pelos Correios' },
        { key: 'delivered', label: 'Entregue · cobrar', hint: 'Chegou: falta receber' });
      $('#board').innerHTML = cols.map((s) => {
        const col = list.filter((o) => bucket(o) === s.key);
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
      if (status === 'delivered') return toast('Os pedidos vão para Entregue sozinhos quando os Correios confirmam a entrega.');
      // Soltou em "Em trânsito": o pedido fica Pago e abre para colar o código de rastreio do cliente.
      if (status === 'transit') {
        if (!o) return;
        if (o.status !== 'paid') await move(id, 'paid');
        if (!o.tracking_code) toast('Cole o código de rastreio do cliente para ele ir para Em trânsito.');
        return openOrder(id);
      }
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
    async function received(id, undo = false) {
      try {
        const r = await api(`/orders/${id}/received`, { method: 'POST', body: { undo } });
        const o = orders.find((x) => x.id === id);
        if (o) Object.assign(o, r);
        render();
        ctx.refreshAlerts?.();
        toast(undo ? 'Voltou para Entregue · cobrar.' : 'Pagamento recebido. O pedido foi para Pago e o aviso parou.');
      } catch (err) {
        toast(err.message, 'error');
      }
    }
    $('#board').addEventListener('click', (e) => {
      const rb = e.target.closest('[data-received]');
      if (rb) return void received(Number(rb.dataset.received));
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
          <div class="hint">O Zayed AI confere sozinho e avisa você a cada movimentação da encomenda.</div>` : `<div class="muted small">Aqui você cola o código de rastreio dos Correios do cliente e o sistema acompanha a entrega sozinho. O rastreio ainda não foi ativado nesta plataforma.${activate()}</div>`}`;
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
      if (!orders.some((x) => x.id === id)) {
        const t = transit.find((x) => x.id === id);
        if (t) orders.push(t);
      }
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
          ${toCharge(o) ? `<div class="charge-box">${icon('check')}<div><b>Chegou na casa do cliente!</b><span>Agora é cobrar o pagamento. Enquanto não marcar "Já recebi", o sistema lembra você todo dia.</span></div>
            <button type="button" class="btn btn-sm btn-success" data-mreceived>${icon('money')} Já recebi</button></div>`
            : o.received_at ? `<div class="charge-box done">${icon('check')}<div><b>Pagamento recebido</b><span>Marcado ${timeLabel(o.received_at)}.</span></div><button type="button" class="btn btn-sm btn-ghost" data-mundo>Desfazer</button></div>` : ''}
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
          back?.querySelector('[data-mreceived]')?.addEventListener('click', () => (back.remove(), resolve(null), received(o.id)));
          back?.querySelector('[data-mundo]')?.addEventListener('click', () => (back.remove(), resolve(null), received(o.id, true)));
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
    loadTransit().catch(() => {});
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
    let tt;
    return {
      onEvent(name, d) {
        if (name === 'tracking' || name === 'order') {
          clearTimeout(tt);
          tt = setTimeout(() => loadTransit().catch(() => {}), 300);
        }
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
