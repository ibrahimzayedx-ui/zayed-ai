// Pedidos: quadro (pipeline) no modelo pagamento na entrega / After Pay. Cada pedido que chega pelo webhook entra no
// quadro e se move sozinho quando o status muda (aviso do checkout ou rastreio dos Correios). Em cada etapa da entrega
// há uma mensagem pronta para o cliente (rastreio, saiu para entrega, retirada, cobrança) — com um clique ou automática.
import { api, query, auth } from '../api.js?v=202612221000';
import { icon, esc, timeLabel, formatPhone, toast, modal, confirmDialog } from '../ui.js?v=202612221000';
import { money, ORDER_STATUS, sourceLabel } from '../charts.js?v=202612221000';

// Só o dono da plataforma ativa o rastreio (Administração › Ajustes): para ele, o aviso já leva até lá.
const activate = () => (auth.user?.is_super ? ` <a href="/app/admin?aba=ajustes" data-link class="trk-activate"><b>Ativar o rastreio agora</b></a>` : ' Fale com o suporte.');
const TRK = { posted: ['Postado', 'trk-posted'], in_transit: ['Em trânsito', 'trk-transit'], out_for_delivery: ['Saiu para entrega', 'trk-out'], pickup: ['Aguardando retirada', 'trk-pickup'], delivered: ['Entregue', 'trk-done'], issue: ['Problema na entrega', 'trk-issue'], returned: ['Devolvido', 'trk-issue'] };

// Colunas, na ordem da Syndra. status/trk = o que o pedido vira quando é solto na coluna.
const COLS = [
  { key: 'created', label: 'Pedido criado', status: 'pending', trk: '' },
  { key: 'in_transit', label: 'Em trânsito', status: 'pending', trk: 'in_transit' },
  { key: 'out_for_delivery', label: 'Saiu para entrega', status: 'pending', trk: 'out_for_delivery' },
  { key: 'pickup', label: 'Aguardando retirada nos Correios', status: 'pending', trk: 'pickup' },
  { key: 'delivered', label: 'Entregue', status: 'pending', trk: 'delivered' },
  { key: 'paid', label: 'Pagamento aprovado', status: 'paid' },
  { key: 'defaulted', label: 'Inadimplente/Frustrado', status: 'defaulted' },
  { key: 'refused', label: 'Pagamento recusado', status: 'refused' },
  { key: 'canceled', label: 'Cancelado', status: 'canceled' },
];
// Etapas da entrega com mensagem para o cliente
const STAGES = [
  { key: 'in_transit', label: 'Em trânsito', action: 'Enviar código de rastreio', short: 'Enviar rastreio' },
  { key: 'out_for_delivery', label: 'Saiu para entrega', action: 'Avisar que saiu para entrega', short: 'Avisar saída' },
  { key: 'pickup', label: 'Aguardando retirada', action: 'Avisar para retirar nos Correios', short: 'Avisar retirada' },
  { key: 'delivered', label: 'Entregue', action: 'Cobrar com o link de pagamento', short: 'Cobrar' },
];
const VARS = '{primeiro_nome} {nome} {produto} {codigo} {rastreio_link} {link} {valor}';

function bucket(o) {
  if (o.status === 'canceled' || o.status === 'refunded') return 'canceled';
  if (o.status === 'refused') return 'refused';
  if (o.status === 'defaulted' || o.tracking_status === 'returned') return o.status === 'paid' ? 'paid' : 'defaulted';
  if (o.status === 'paid' || o.received_at) return 'paid';
  const t = o.tracking_status;
  if (t === 'out_for_delivery') return 'out_for_delivery';
  if (t === 'pickup') return 'pickup';
  if (t === 'delivered') return 'delivered';
  if (t === 'in_transit' || t === 'posted' || t === 'issue' || o.tracking_code) return 'in_transit';
  return 'created';
}
const methodLabel = (o) => {
  const m = String(o.payment_method || '').toLowerCase();
  if (/entrega|after|delivery|cod\b/.test(m)) return 'After Pay';
  if (/pix/.test(m)) return 'Pix';
  if (/bolet|billet/.test(m)) return 'Boleto';
  if (/card|cart|credit|credito|crédito/.test(m)) return 'Cartão';
  return o.payment_method || sourceLabel(o.source) || '';
};
const payBadge = (o) =>
  ({ paid: 'Pago', abandoned: 'Abandonado', refused: 'Recusado', defaulted: 'Frustrado', canceled: 'Cancelado', refunded: 'Reembolsado' })[o.status] || methodLabel(o);
// Data do banco (UTC "AAAA-MM-DD HH:MM:SS") → "21/11/2026 08:03"
const dt = (s) => {
  if (!s) return '—';
  const d = new Date(String(s).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? '' : 'Z'));
  if (Number.isNaN(+d)) return '—';
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
const ORDER_KEY = 'zayed.orders.cols';
const PAGE = 50;

export default {
  mount(root, _params, ctx = {}) {
    root.innerHTML = `
      <div class="page page-wide pb-page">
        <div class="pb-head">
          <div>
            <h1>Pedidos</h1>
            <p>Cada pedido que chega pelo webhook entra no quadro e se move sozinho quando o status muda.</p>
          </div>
          <div class="pb-filters">
            <input class="input pb-q" id="q" placeholder="Nome, telefone, produto" />
            <select class="input pb-sel" id="per">
              <option value="all">Todo período</option>
              <option value="0">Hoje</option>
              <option value="6">Últimos 7 dias</option>
              <option value="29">Últimos 30 dias</option>
              <option value="month">Este mês</option>
              <option value="last">Mês passado</option>
            </select>
            <select class="input pb-sel" id="tag"><option value="">Todas as etiquetas</option></select>
            <span class="pb-count" id="count"></span>
            <button class="btn btn-sm" id="msgs" title="Mensagens prontas de cada etapa">${icon('message')} Mensagens</button>
            <button class="btn btn-sm btn-primary" id="add">${icon('plus')} Lançar venda</button>
          </div>
        </div>
        <div id="board" class="pb-board"><div class="loading">Carregando…</div></div>
      </div>`;
    const $ = (s) => root.querySelector(s);
    let orders = [];
    let trkReady = true;
    const shown = {}; // quantos cartões cada coluna mostra ("Carregar mais")
    let colOrder = (() => {
      try {
        const saved = JSON.parse(localStorage.getItem(ORDER_KEY) || '[]');
        if (saved.length === COLS.length && COLS.every((c) => saved.includes(c.key))) return saved;
      } catch {}
      return COLS.map((c) => c.key);
    })();

    // ---------- período ----------
    function periodQs() {
      const v = $('#per').value;
      if (v === 'all') return 'all=1';
      const tz = new Date().getTimezoneOffset();
      const day = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
      const now = new Date();
      let from;
      let to = day(now);
      if (v === 'month') from = day(new Date(now.getFullYear(), now.getMonth(), 1));
      else if (v === 'last') {
        from = day(new Date(now.getFullYear(), now.getMonth() - 1, 1));
        to = day(new Date(now.getFullYear(), now.getMonth(), 0));
      } else from = day(new Date(now - Number(v) * 86400000));
      return `from=${from}&to=${to}&tz=${tz}`;
    }

    // ---------- cartão ----------
    function stageBtn(o, col) {
      const st = STAGES.find((s) => s.key === col);
      if (!st) return '';
      const sent = (o.notices || []).find((n) => n.stage === st.key);
      if (sent) return `<button type="button" class="pb-send done" data-send="${o.id}" data-stage="${st.key}" title="Enviado ${esc(dt(sent.sent_at))}${sent.auto ? ' (automático)' : ''}. Clique para mandar de novo.">${icon('check', 'mini')} ${st.label}: avisado</button>`;
      return `<button type="button" class="pb-send" data-send="${o.id}" data-stage="${st.key}">${icon('whatsapp', 'mini')} ${st.short}</button>`;
    }
    function card(o, col) {
      const name = o.customer_name || o.contact_name || '—';
      const phone = String(o.customer_phone || o.contact_phone || '').replace(/\D/g, '');
      const prod = [o.product, o.plan].filter(Boolean).join(' - ');
      return `<div class="pb-card" draggable="true" data-id="${o.id}">
        <div class="pb-r"><b class="pb-id">${esc(o.external_id && !/^m[0-9a-z]{6,}$/.test(o.external_id) && !/^h_/.test(o.external_id) ? o.external_id : `#${o.id}`)}</b><b class="pb-val">${money(o.amount_cents, o.currency)}</b></div>
        <div class="pb-r"><span class="pb-name">${esc(name)}</span><span class="pb-phone">${esc(phone)}</span></div>
        <div class="pb-r pb-caps"><span>${esc(methodLabel(o))}</span><span class="pb-st st-${o.status}">${esc(payBadge(o))}</span></div>
        <div class="pb-pills">${prod ? `<span class="pb-pill" title="${esc(prod)}">${esc(prod)}</span>` : ''}${o.tracking_code ? `<span class="pb-pill pb-trk" title="${esc(o.tracking_last || TRK[o.tracking_status]?.[0] || 'Rastreando')}">${icon('send', 'mini')} ${esc(o.tracking_code)}</span>` : ''}</div>
        ${stageBtn(o, col)}
        <div class="pb-dates"><span title="Criado">${icon('calendar', 'mini')} CR ${dt(o.created_at)}</span><span title="Atualizado">${icon('refresh', 'mini')} AT ${dt(o.updated_at)}</span></div>
      </div>`;
    }

    // ---------- quadro ----------
    function filtered() {
      const q = $('#q').value.trim().toLowerCase();
      const qd = q.replace(/\D/g, '');
      const tag = $('#tag').value.toLowerCase();
      return orders.filter((o) => {
        if (tag && !String(o.contact_tags || '').toLowerCase().split(',').map((t) => t.trim()).includes(tag)) return false;
        if (!q) return true;
        if (qd.length >= 4 && String(o.customer_phone || '').includes(qd)) return true;
        return [o.customer_name, o.contact_name, o.product, o.plan, o.customer_email, o.external_id, o.tracking_code].some((v) => String(v || '').toLowerCase().includes(q));
      });
    }
    function render() {
      const list = filtered();
      const total = list.filter((o) => bucket(o) !== 'canceled').reduce((a, o) => a + (o.amount_cents || 0), 0);
      $('#count').textContent = `${list.length} pedido(s) · ${money(total)}`;
      const cols = colOrder.map((k) => COLS.find((c) => c.key === k));
      $('#board').innerHTML = cols.map((c, i) => {
        const col = list.filter((o) => bucket(o) === c.key).sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
        const sum = col.reduce((a, o) => a + (o.amount_cents || 0), 0);
        const n = shown[c.key] || PAGE;
        const more = col.length - n;
        return `<div class="pb-col pb-${c.key}" data-col="${c.key}">
          <div class="pb-colhead">
            <div class="pb-colt"><b title="${esc(c.label)}">${esc(c.label)}</b>
              <span class="pb-arrows">${i > 0 ? `<button type="button" data-mv="-1" title="Mover para a esquerda">${icon('chevLeft', 'mini')}</button>` : ''}${i < cols.length - 1 ? `<button type="button" data-mv="1" title="Mover para a direita">${icon('chevRight', 'mini')}</button>` : ''}</span>
              <span class="pb-n">${col.length}</span></div>
            <small>Vendas</small>
            <strong>${money(sum)}</strong>
          </div>
          <div class="pb-body">${col.length ? col.slice(0, n).map((o) => card(o, c.key)).join('') + (more > 0 ? `<button type="button" class="pb-more" data-more="${c.key}">Carregar mais ${more}</button>` : '') : '<div class="pb-empty">Sem pedidos</div>'}</div>
        </div>`;
      }).join('');
    }
    async function load() {
      const r = await api(`/orders?${periodQs()}`);
      orders = r.orders;
      render();
    }
    const showError = (e) => ($('#board').innerHTML = `<div class="alert">${esc(e.message)}</div>`);

    // ---------- arrastar e soltar ----------
    async function move(id, colKey) {
      const o = orders.find((x) => x.id === id);
      const c = COLS.find((x) => x.key === colKey);
      if (!o || !c || bucket(o) === colKey) return;
      const body = { status: c.status };
      if (c.trk !== undefined) body.tracking_status = c.trk;
      if (c.key === 'created' && o.tracking_code) return toast('Este pedido tem código de rastreio: ele anda sozinho pelos Correios.', 'error');
      const old = { status: o.status, tracking_status: o.tracking_status, received_at: o.received_at };
      Object.assign(o, body, c.status !== 'paid' ? { received_at: null } : {});
      render();
      try {
        Object.assign(o, await api(`/orders/${id}`, { method: 'PATCH', body }));
        render();
        ctx.refreshAlerts?.();
      } catch (e) {
        Object.assign(o, old);
        render();
        toast(e.message, 'error');
      }
    }
    let dragId = null;
    const board = $('#board');
    board.addEventListener('dragstart', (e) => {
      const c = e.target.closest('.pb-card');
      if (!c) return;
      dragId = Number(c.dataset.id);
      c.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', String(dragId));
    });
    board.addEventListener('dragend', (e) => {
      e.target.closest('.pb-card')?.classList.remove('dragging');
      root.querySelectorAll('.pb-col.over').forEach((x) => x.classList.remove('over'));
    });
    board.addEventListener('dragover', (e) => {
      const col = e.target.closest('.pb-col');
      if (!col || dragId == null) return;
      e.preventDefault();
      root.querySelectorAll('.pb-col.over').forEach((x) => x !== col && x.classList.remove('over'));
      col.classList.add('over');
    });
    board.addEventListener('drop', (e) => {
      const col = e.target.closest('.pb-col');
      if (!col || dragId == null) return;
      e.preventDefault();
      col.classList.remove('over');
      move(dragId, col.dataset.col);
      dragId = null;
    });
    board.addEventListener('click', (e) => {
      const mv = e.target.closest('[data-mv]');
      if (mv) {
        const k = mv.closest('.pb-col').dataset.col;
        const i = colOrder.indexOf(k);
        const j = i + Number(mv.dataset.mv);
        [colOrder[i], colOrder[j]] = [colOrder[j], colOrder[i]];
        localStorage.setItem(ORDER_KEY, JSON.stringify(colOrder));
        return render();
      }
      const more = e.target.closest('[data-more]');
      if (more) {
        shown[more.dataset.more] = (shown[more.dataset.more] || PAGE) + PAGE * 4;
        return render();
      }
      const send = e.target.closest('[data-send]');
      if (send) return void sendStage(Number(send.dataset.send), send.dataset.stage);
      const c = e.target.closest('.pb-card');
      if (c) openOrder(Number(c.dataset.id));
    });

    // ---------- mensagens ao cliente ----------
    async function sendStage(id, stage) {
      const o = orders.find((x) => x.id === id);
      const st = STAGES.find((s) => s.key === stage);
      if (!o || !st) return;
      if (stage === 'delivered' && !o.checkout_url) toast('Este pedido não tem link de pagamento salvo: troque {link} pelo link do cliente antes de enviar.', 'error');
      let text = '';
      try {
        ({ text } = await api(`/orders/${id}/message/${stage}`));
      } catch (e) {
        return toast(e.message, 'error');
      }
      const sent = (o.notices || []).find((n) => n.stage === stage);
      await modal({
        title: st.action,
        text: `Para ${o.customer_name || formatPhone(o.customer_phone) || 'o cliente'} no WhatsApp.${sent ? ` Já foi enviada em ${dt(sent.sent_at)}.` : ''}`,
        body: `<div class="field"><textarea class="input" name="text" rows="8" maxlength="2000">${esc(text)}</textarea>
          <div class="hint">Confira o texto. Para mudar o padrão de todos os pedidos, use o botão <b>Mensagens</b> no topo.</div></div>`,
        confirm: 'Enviar no WhatsApp',
        onConfirm: async (f) => {
          const r = await api(`/orders/${id}/notify`, { method: 'POST', body: { stage, text: f.text.value } });
          o.notices = r.notices;
          render();
          toast('Mensagem enviada ao cliente.');
        },
      });
    }
    async function editMessages() {
      let m;
      let al;
      try {
        [m, al] = await Promise.all([api('/orders/messages'), api('/orders/alerts')]);
      } catch (e) {
        return toast(e.message, 'error');
      }
      await modal({
        title: 'Mensagens de acompanhamento',
        text: 'O texto que vai para o cliente em cada etapa da entrega. Com "Automático" ligado, o Zayed AI manda sozinho assim que o pedido chega na etapa (uma vez por pedido).',
        wide: true,
        body: `<div class="pb-admin">
            <div class="pb-msg-h"><label>${icon('whatsapp')} Avisar você no WhatsApp a cada movimentação da entrega</label>
              <label class="pb-auto"><span class="switch"><input type="checkbox" name="al_on" ${al.on ? 'checked' : ''} /><span></span></span> Ligado</label></div>
            <input class="input" name="al_phone" inputmode="tel" placeholder="Seu celular com DDI e DDD, ex.: 5571999999999" value="${esc(al.phone || '')}" />
            <div class="hint">Vai pelo seu número conectado: cliente, produto, código, a nova situação e se a mensagem já foi para o cliente. Use um celular diferente do número conectado.</div>
          </div>
          ${STAGES.map((s) => `<div class="field pb-msg">
            <div class="pb-msg-h"><label>${esc(s.label)} · ${esc(s.action)}</label>
              <label class="pb-auto"><span class="switch"><input type="checkbox" name="auto_${s.key}" ${m[s.key].auto ? 'checked' : ''} /><span></span></span> Automático</label></div>
            <textarea class="input" name="text_${s.key}" rows="4" maxlength="2000">${esc(m[s.key].text)}</textarea></div>`).join('')}
          <div class="hint">Variáveis: <span class="mono">${esc(VARS)}</span>. {link} é o link de pagamento do cliente que veio do checkout.</div>`,
        confirm: 'Salvar',
        onConfirm: async (f) => {
          const body = {};
          for (const s of STAGES) body[s.key] = { text: f[`text_${s.key}`].value, auto: f[`auto_${s.key}`].checked };
          await api('/orders/messages', { method: 'PUT', body });
          await api('/orders/alerts', { method: 'PUT', body: { phone: f.al_phone.value, on: f.al_on.checked } });
          toast('Mensagens salvas.');
        },
      });
    }
    $('#msgs').onclick = editMessages;

    // ---------- "Já recebi" ----------
    async function received(id, undo = false) {
      try {
        const r = await api(`/orders/${id}/received`, { method: 'POST', body: { undo } });
        const o = orders.find((x) => x.id === id);
        if (o) Object.assign(o, r);
        render();
        ctx.refreshAlerts?.();
        toast(undo ? 'Voltou para Entregue.' : 'Pagamento recebido. O pedido foi para Pagamento aprovado.');
      } catch (err) {
        toast(err.message, 'error');
      }
    }

    // ---------- rastreio dentro dos detalhes ----------
    async function drawTracking(box, o) {
      box.innerHTML = '<div class="muted small">Carregando rastreio…</div>';
      let t;
      try {
        t = await api(`/orders/${o.id}/tracking`);
      } catch (er) {
        box.innerHTML = `<div class="muted small">${esc(er.message)}</div>`;
        return;
      }
      trkReady = t.ready;
      if (!t.code) {
        box.innerHTML = `<div class="trk-head"><b>${icon('send')} Rastreio da entrega</b></div>
          ${t.ready ? `<div class="trk-add"><input class="input" id="trkCode" maxlength="20" placeholder="Código dos Correios, ex.: AB123456789BR" /><button type="button" class="btn btn-primary" id="trkGo">Rastrear</button></div>
          <div class="hint">O pedido passa a andar sozinho pelas colunas conforme os Correios atualizam.</div>` : `<div class="muted small">Aqui você cola o código de rastreio dos Correios do cliente e o sistema acompanha a entrega sozinho. O rastreio ainda não foi ativado nesta plataforma.${activate()}</div>`}`;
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
              else toast('Rastreio ligado. O pedido anda sozinho pelo quadro.');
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

    // ---------- detalhes do pedido ----------
    async function copy(text, okMsg) {
      try {
        await navigator.clipboard.writeText(text);
        toast(okMsg);
      } catch {
        window.prompt('Copie o link:', text);
      }
    }
    async function openOrder(id) {
      const o = orders.find((x) => x.id === id);
      if (!o) return;
      // O aviso completo do webhook só vem ao abrir o pedido.
      if (o.has_raw && o.raw_body === undefined) {
        try {
          const full = (await api(`/orders?id=${o.id}`)).orders?.[0];
          if (full) o.raw_body = full.raw_body || '';
        } catch {}
      }
      const row = (k, v) => (v ? `<div class="od-row"><span>${k}</span><b>${v}</b></div>` : '');
      let raw = '';
      try {
        raw = o.raw_body ? JSON.stringify(JSON.parse(o.raw_body), null, 2) : '';
      } catch {
        raw = o.raw_body || '';
      }
      const ad = o.contact_ad_title || o.utm_campaign || o.utm_content || '';
      const txId = o.external_id && !/^(m[0-9a-z]{6,}|h_[0-9a-f]+)$/.test(o.external_id) ? o.external_id : '';
      const col = bucket(o);
      const steps = STAGES.map((s) => {
        const sent = (o.notices || []).find((n) => n.stage === s.key);
        const here = col === s.key;
        return `<li class="${sent ? 'done' : ''} ${here ? 'now' : ''}"><span class="pb-dot">${sent ? icon('check', 'mini') : ''}</span>
          <div><b>${esc(s.label)}</b><small>${sent ? `Avisado ${esc(dt(sent.sent_at))}${sent.auto ? ' · automático' : ''}` : here ? 'O pedido está nesta etapa' : 'Ainda não avisado'}</small></div>
          <button type="button" class="btn btn-sm ${here && !sent ? 'btn-primary' : ''}" data-mstage="${s.key}">${icon('whatsapp', 'mini')} ${sent ? 'Reenviar' : esc(s.short)}</button></li>`;
      }).join('');
      const action = await new Promise((resolve) => {
        modal({
          title: (o.customer_name || o.contact_name || `Pedido #${o.id}`).toUpperCase(),
          wide: true,
          body: `<div class="od-sub muted small">${esc(COLS.find((c) => c.key === col)?.label || '')} · ${esc(ORDER_STATUS.find((s) => s.key === o.status)?.label || o.status)}${o.webhook_name ? ` · ${esc(sourceLabel(o.source))} (${esc(o.webhook_name)})` : ''}</div>
          <div class="od-list">
            ${row('Valor', money(o.amount_cents, o.currency))}
            ${row('Produto', esc([o.product, o.plan].filter(Boolean).join(' - ')))}
            ${row('Telefone', esc(o.customer_phone || o.contact_phone || ''))}
            ${row('E-mail', esc(o.customer_email))}
            ${row('Meio de pagamento', esc(o.payment_method))}
            ${row('Código de rastreio', o.tracking_code ? `<span class="mono">${esc(o.tracking_code)}</span>` : '')}
            ${row('Link do rastreio', o.tracking_url ? `<a href="${esc(o.tracking_url)}" target="_blank" rel="noopener">${esc(o.tracking_url)}</a>` : '')}
            ${o.checkout_url
              ? `<div class="od-row"><span>Checkout</span><b class="od-ck"><a href="${esc(o.checkout_url)}" target="_blank" rel="noopener" class="od-link">${esc(o.checkout_url)}</a><button type="button" class="btn btn-sm btn-ghost" data-copyck>${icon('copy')} Copiar</button></b></div>`
              : '<div class="od-row od-top"><span>Checkout</span><b></b></div><div class="od-box"><i>A plataforma não enviou link para este pedido.</i></div>'}
            ${row('ID da transação', esc(txId))}
            ${row('Status como o gateway mandou', esc(o.gateway_status))}
            ${row('Contato', o.contact_id ? `<a href="/app/conversas/${o.contact_id}" data-link data-go>${esc(o.contact_name || o.customer_name || formatPhone(o.contact_phone))}</a>` : '')}
            <div class="od-ad"><span>Anúncio de origem</span>${ad || o.contact_ad_id
              ? `<b>${esc(ad || 'Anúncio da Meta')}${o.contact_ad_url ? ` <a href="${esc(o.contact_ad_url)}" target="_blank" rel="noopener">Ver anúncio</a>` : ''}</b>`
              : '<i class="muted small">Este contato não chegou por um anúncio da Meta.</i>'}</div>
            ${row('Chegou em', dt(o.created_at))}
            ${row('Status mudou em', dt(o.status_changed_at || o.updated_at))}
            ${row('Pago em', o.paid_at ? dt(o.paid_at) : '')}
            ${raw ? `<details class="od-raw"><summary>Ver o que o webhook mandou</summary><pre>${esc(raw)}</pre></details>` : ''}
          </div>
          <div class="pb-actions">
            ${o.checkout_url ? `<button type="button" class="btn btn-sm" data-copyck>${icon('copy')} Copiar checkout</button><a class="btn btn-sm btn-ghost" href="${esc(o.checkout_url)}" target="_blank" rel="noopener">${icon('external')} Abrir checkout</a>` : ''}
            ${o.contact_id ? `<a class="btn btn-sm" href="/app/conversas/${o.contact_id}" data-link data-go>${icon('chat')} Abrir conversa</a>` : ''}
            ${o.status !== 'paid' ? `<button type="button" class="btn btn-sm btn-success" data-mreceived>${icon('money')} Já recebi o pagamento</button>` : o.received_at ? `<button type="button" class="btn btn-sm btn-ghost" data-mundo>Desfazer "Já recebi"</button>` : ''}
            ${!['defaulted', 'paid'].includes(o.status) ? `<button type="button" class="btn btn-sm btn-ghost" data-mstatus="defaulted">${icon('ban')} Inadimplente</button>` : ''}
          </div>
          <div class="pb-follow"><h3>${icon('send')} Acompanhamento do cliente</h3>
            <p class="muted small">Mande ao cliente a mensagem de cada etapa até ele receber e pagar. ${trkReady ? '' : 'Sem o rastreio ativado, arraste o cartão de coluna conforme a entrega anda.'}</p>
            <ol class="pb-steps">${steps}</ol></div>
          <div class="trk-box" id="trkBox"></div>
          <div class="modal-extra"><button type="button" class="btn btn-sm btn-ghost btn-danger" data-delorder>${icon('trash')} Excluir pedido</button></div>`,
          confirm: 'Fechar',
          cancel: '',
        }).then(() => resolve(null));
        setTimeout(() => {
          const back = document.querySelector('.modal-back:last-of-type');
          if (!back) return;
          const close = (v) => (back.remove(), resolve(v));
          back.querySelector('[data-delorder]')?.addEventListener('click', () => close('delete'));
          back.querySelector('[data-go]')?.addEventListener('click', () => back.remove());
          back.querySelectorAll('[data-copyck]').forEach((b) => b.addEventListener('click', async () => {
            await copy(o.checkout_url, 'Link de pagamento copiado. Cada cliente tem o seu: mande só para este.');
            b.innerHTML = `${icon('check')} Copiado!`;
            setTimeout(() => (b.innerHTML = `${icon('copy')} Copiar`), 2000);
          }));
          back.querySelector('[data-mreceived]')?.addEventListener('click', () => (close(null), received(o.id)));
          back.querySelector('[data-mundo]')?.addEventListener('click', () => (close(null), received(o.id, true)));
          back.querySelector('[data-mstatus]')?.addEventListener('click', (ev) => (close(null), move(o.id, ev.currentTarget.dataset.mstatus)));
          back.querySelectorAll('[data-mstage]').forEach((b) => b.addEventListener('click', () => (close(null), sendStage(o.id, b.dataset.mstage))));
          const tb = back.querySelector('#trkBox');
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

    // ---------- lançar venda (fora do checkout) ----------
    $('#add').onclick = () =>
      modal({
        title: 'Lançar venda',
        text: 'Para vendas agendadas fora do checkout. Com o código de rastreio, o pedido anda sozinho pelo quadro.',
        body: `
          <div class="row-2">
            <div class="field"><label>Produto</label><input class="input" name="product" maxlength="200" placeholder="ex.: NeuroLiv - 4 Meses" /></div>
            <div class="field"><label>Valor (R$)</label><input class="input" name="amount" inputmode="decimal" placeholder="449,00" /></div>
          </div>
          <div class="row-2">
            <div class="field"><label>Nome do cliente</label><input class="input" name="customer_name" maxlength="120" /></div>
            <div class="field"><label>WhatsApp do cliente</label><input class="input" name="customer_phone" placeholder="(71) 99999-0000" /></div>
          </div>
          <div class="row-2">
            <div class="field"><label>Situação</label><select class="input" name="status">${ORDER_STATUS.map((s) => `<option value="${s.key}" ${s.key === 'pending' ? 'selected' : ''}>${s.label}</option>`).join('')}</select></div>
            <div class="field"><label>Código de rastreio (opcional)</label><input class="input mono" name="code" maxlength="20" placeholder="AB123456789BR" style="text-transform:uppercase" /></div>
          </div>`,
        confirm: 'Lançar',
        onConfirm: async (f) => {
          const code = f.code.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
          if (code && !/^[A-Z]{2}\d{9}[A-Z]{2}$/.test(code)) throw new Error('Código inválido. O dos Correios tem 13 caracteres, como AB123456789BR.');
          let o = await api('/orders', {
            method: 'POST',
            body: { product: f.product.value, amount: f.amount.value, status: f.status.value, customer_name: f.customer_name.value, customer_phone: f.customer_phone.value, payment_method: 'Pagamento na entrega' },
          });
          if (code) {
            try {
              const r = await api(`/orders/${o.id}/tracking`, { method: 'PUT', body: { code } });
              o = r.order;
              if (r.warn) toast(`Código salvo. ${r.warn}`, 'error');
            } catch (e) {
              toast(e.message, 'error');
            }
          }
          orders.unshift({ notices: [], ...o });
          render();
          toast('Venda lançada.');
        },
      });

    $('#q').oninput = render;
    $('#tag').onchange = render;
    $('#per').onchange = () => load().catch(showError);
    api('/tags')
      .then((tags) => {
        $('#tag').insertAdjacentHTML('beforeend', (tags || []).map((t) => `<option value="${esc(t.name)}">${esc(t.name)}</option>`).join(''));
      })
      .catch(() => {});

    // Vindo de um aviso (?pedido=ID): abre o pedido direto.
    const wanted = Number(query().get('pedido')) || 0;
    load()
      .then(async () => {
        if (!wanted) return;
        if (!orders.some((x) => x.id === wanted)) {
          try {
            orders.push(...(await api(`/orders?id=${wanted}`)).orders);
          } catch {}
        }
        openOrder(wanted);
      })
      .catch(showError);

    let t;
    return {
      onEvent(name, d) {
        if (name !== 'order' && name !== 'tracking') return;
        const id = d.order?.id || d.order_id;
        const i = orders.findIndex((o) => o.id === id);
        if (name === 'order' && i >= 0) {
          Object.assign(orders[i], d.order);
          render();
          root.querySelector(`.pb-card[data-id="${id}"]`)?.classList.add('flash');
        } else {
          clearTimeout(t);
          t = setTimeout(() => load().catch(() => {}), 400);
        }
      },
      destroy() {
        clearTimeout(t);
      },
    };
  },
};
