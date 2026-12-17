// Acompanhamento do pedido até o cliente receber e pagar (modelo "pagamento na entrega" / After Pay).
// Cada etapa da entrega tem uma mensagem pronta para o cliente: código de rastreio, saiu para entrega,
// aguardando retirada nos Correios e entregue (cobrança com o link de pagamento). Dá para mandar com um clique
// no cartão do pedido ou deixar o envio automático ligado por etapa. Cada envio fica marcado no pedido.
import { db } from './db.js';
import { publish } from './events.js';
import { sendToContact } from './chat.js';
import { findOrCreateContact } from './sales.js';
import { setStageHook } from './tracking.js';

db.exec(`CREATE TABLE IF NOT EXISTS order_notices (
  id         INTEGER PRIMARY KEY,
  order_id   INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL,
  stage      TEXT NOT NULL,
  auto       INTEGER NOT NULL DEFAULT 0,
  sent_at    TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (order_id, stage)
)`);

export const STAGES = ['in_transit', 'out_for_delivery', 'pickup', 'delivered'];
export const STAGE_LABEL = { in_transit: 'Em trânsito', out_for_delivery: 'Saiu para entrega', pickup: 'Aguardando retirada', delivered: 'Entregue' };

export const DEFAULT_MSGS = {
  in_transit:
    'Oi, {primeiro_nome}! 📦 Seu pedido do {produto} foi enviado e chegará nos próximos dias.\n\nCódigo de rastreio: *{codigo}*\nAcompanhe aqui: {rastreio_link}',
  out_for_delivery:
    'Oi, {primeiro_nome}! 🚚 Seu pedido do {produto} já *saiu para entrega* hoje. Fique atento(a) e, se puder, fique em casa para receber, tá bom?',
  pickup:
    'Oi, {primeiro_nome}! Os Correios tentaram entregar o seu {produto}, mas ele ficou *aguardando retirada* na agência.\n\nLeve o código *{codigo}* e um documento com foto para retirar. Consegue ir buscar?',
  delivered:
    'Oi, {primeiro_nome}! ✅ Vi aqui que o seu {produto} foi entregue. Recebeu certinho?\n\nSegue o link para pagamento ({valor}): {link}\nVocê escolhe Pix, boleto ou cartão.',
};

const money = (c) => ((c || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const fail = (status, message) => Object.assign(new Error(message), { status });

function rawSettings(userId) {
  try {
    return JSON.parse(db.prepare('SELECT settings FROM users WHERE id = ?').get(userId)?.settings || '{}');
  } catch {
    return {};
  }
}

/** Mensagens e envio automático de cada etapa (o que não foi mudado usa o texto padrão). */
export function getOrderMsgs(userId) {
  const s = rawSettings(userId).order_msgs || {};
  const out = {};
  for (const k of STAGES) out[k] = { text: typeof s[k]?.text === 'string' && s[k].text.trim() ? s[k].text : DEFAULT_MSGS[k], auto: !!s[k]?.auto };
  return out;
}

export function setOrderMsgs(userId, body) {
  const s = rawSettings(userId);
  const cur = s.order_msgs || {};
  for (const k of STAGES) {
    const b = body?.[k];
    if (!b) continue;
    cur[k] = { text: String(b.text ?? cur[k]?.text ?? '').slice(0, 2000), auto: !!b.auto };
    if (cur[k].text.trim() === DEFAULT_MSGS[k]) cur[k].text = '';
  }
  s.order_msgs = cur;
  db.prepare('UPDATE users SET settings = ? WHERE id = ?').run(JSON.stringify(s), userId);
  return getOrderMsgs(userId);
}

/** Troca as variáveis do texto pelos dados do pedido. */
export function fillMessage(text, o) {
  const name = String(o.customer_name || o.contact_name || '').trim();
  const product = [o.product, o.plan].filter(Boolean).join(' - ') || 'pedido';
  const vars = {
    nome: name || 'cliente',
    primeiro_nome: (name.split(/\s+/)[0] || 'tudo bem').replace(/^./, (c) => c.toUpperCase()).replace(/(?<=.)\S+/, (r) => r.toLowerCase()),
    produto: product,
    codigo: o.tracking_code || '(sem código)',
    rastreio_link: o.tracking_code ? `https://rastreamento.correios.com.br/app/index.php?objeto=${o.tracking_code}` : '',
    link: o.checkout_url || '(link de pagamento)',
    valor: money(o.amount_cents),
  };
  return String(text || '').replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
}

export const sentStages = (orderId) => db.prepare('SELECT stage, auto, sent_at FROM order_notices WHERE order_id = ?').all(orderId);

/** Manda a mensagem da etapa para o WhatsApp do cliente e marca como enviada. */
export async function notifyStage(userId, orderId, stage, { text = null, auto = false, sentBy = null } = {}) {
  if (!STAGES.includes(stage)) throw fail(400, 'Etapa inválida.');
  let o = db.prepare('SELECT o.*, c.name AS contact_name FROM orders o LEFT JOIN contacts c ON c.id = o.contact_id WHERE o.id = ? AND o.user_id = ?').get(orderId, userId);
  if (!o) throw fail(404, 'Pedido não encontrado.');
  let contactId = o.contact_id;
  if (!contactId) {
    const c = findOrCreateContact(userId, o.customer_phone, o.customer_name);
    if (!c) throw fail(400, 'Este pedido não tem o WhatsApp do cliente.');
    contactId = c.id;
    db.prepare('UPDATE orders SET contact_id = ? WHERE id = ?').run(contactId, o.id);
  }
  const body = fillMessage(text ?? getOrderMsgs(userId)[stage].text, o);
  await sendToContact(userId, contactId, body, auto ? 'auto' : 'manual', { sentBy });
  db.prepare("INSERT INTO order_notices (order_id, user_id, stage, auto) VALUES (?, ?, ?, ?) ON CONFLICT (order_id, stage) DO UPDATE SET sent_at = datetime('now'), auto = excluded.auto")
    .run(o.id, userId, stage, auto ? 1 : 0);
  publish(userId, 'order', { order: { id: o.id, contact_id: contactId, notices: sentStages(o.id) } });
  return { ok: true, notices: sentStages(o.id) };
}

// Mudou a etapa da entrega (Correios, aviso do checkout ou arrastando): se o envio automático da etapa estiver ligado
// e ainda não foi mandado, manda sozinho. Só para pedidos ainda não pagos (os pagos já não precisam de cobrança).
async function onStage(orderId) {
  const o = db.prepare('SELECT id, user_id, status, tracking_status, received_at FROM orders WHERE id = ?').get(orderId);
  if (!o || !STAGES.includes(o.tracking_status)) return;
  if (o.tracking_status === 'delivered' && (o.status !== 'pending' || o.received_at)) return;
  if (['canceled', 'refunded', 'refused', 'defaulted'].includes(o.status)) return;
  if (!getOrderMsgs(o.user_id)[o.tracking_status]?.auto) return;
  if (db.prepare('SELECT 1 FROM order_notices WHERE order_id = ? AND stage = ?').get(o.id, o.tracking_status)) return;
  try {
    await notifyStage(o.user_id, o.id, o.tracking_status, { auto: true });
  } catch (e) {
    console.warn(`[pedidos] envio automático do pedido ${o.id} (${o.tracking_status}) falhou: ${e.message}`);
  }
}
setStageHook((id) => void onStage(id));
