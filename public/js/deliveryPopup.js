// Pop-up mostrado a cada entrada no painel (administradores): como está a entrega de cada cliente que ainda não pagou.
import { api, auth } from './api.js?v=202612190042';
import { icon, esc, timeLabel, modal } from './ui.js?v=202612190042';
import { money } from './charts.js?v=202612190042';

const KEY = 'zayed_delivery_popup';
const ORDER = [
  ['delivered', 'Entregue: cobrar', 'ok'],
  ['issue', 'Problema na entrega', 'danger'],
  ['returned', 'Devolvido', 'danger'],
  ['pickup', 'Aguardando retirada', 'warn'],
  ['out_for_delivery', 'Saiu para entrega', 'info'],
  ['in_transit', 'Em trânsito', 'info'],
  ['posted', 'Postado', 'muted'],
];

/** Mostra uma vez por login (cada entrada nova no sistema gera um token novo). */
export async function deliveryPopup(navigate) {
  const token = auth.token;
  if (!token || auth.user?.role === 'agent' || localStorage.getItem(KEY) === token.slice(-24)) return;
  localStorage.setItem(KEY, token.slice(-24));
  let s;
  try {
    s = await api('/orders/delivery-summary');
  } catch {
    return;
  }
  if (!s.total) return;
  const cls = Object.fromEntries(ORDER.map(([k, , c]) => [k, c]));
  const go = await modal({
    title: 'Situação das entregas',
    wide: true,
    body: `<p class="muted" style="margin-top:0">${s.total} ${s.total === 1 ? 'cliente ainda não pagou' : 'clientes ainda não pagaram'}. Veja onde está cada entrega:</p>
      <div class="dp-chips">${ORDER.filter(([k]) => s.counts[k]).map(([k, l, c]) => `<span class="dp-chip ${c}"><b>${s.counts[k]}</b> ${esc(l)}</span>`).join('')}</div>
      <div class="dp-list">${s.orders.map((o) => `
        <div class="dp-row">
          <span class="dp-dot ${cls[o.tracking_status] || 'muted'}"></span>
          <div class="dp-who"><b>${esc(o.customer)}</b><span class="muted">${esc(o.product || '')} · ${money(o.amount_cents)}</span></div>
          <div class="dp-st"><b>${esc(o.label || '')}</b><span class="muted">${esc(o.tracking_last || o.tracking_code || '')}</span></div>
          <div class="dp-msg ${o.notified ? 'ok' : ''}">${o.notified ? `${icon('check', 'mini')} cliente avisado` : 'cliente não avisado'}</div>
          <span class="muted small">${esc(timeLabel(o.updated_at))}</span>
        </div>`).join('')}</div>
      ${s.admin_alerts ? '' : `<div class="notice" style="margin-top:12px">${icon('whatsapp')}<span>Quer receber cada movimentação no seu WhatsApp? Cadastre seu celular em Pedidos › Mensagens.</span></div>`}
      ${s.total > s.orders.length ? `<p class="hint">Mais ${s.total - s.orders.length} na tela de Pedidos.</p>` : ''}`,
    confirm: 'Abrir pedidos',
    cancel: 'Fechar',
  });
  if (go) navigate('/app/pedidos');
}
