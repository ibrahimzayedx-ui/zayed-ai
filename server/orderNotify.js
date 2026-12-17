// Acompanhamento do pedido até o cliente receber e pagar (modelo "pagamento na entrega" / After Pay).
// Cada etapa da entrega tem uma mensagem pronta para o cliente: código de rastreio, saiu para entrega,
// aguardando retirada nos Correios e entregue (cobrança com o link de pagamento). Dá para mandar com um clique
// no cartão do pedido ou deixar o envio automático ligado por etapa. Cada envio fica marcado no pedido.
import { db } from './db.js';
import { publish } from './events.js';
import { sendToContact } from './chat.js';
import { findOrCreateContact } from './sales.js';
import { setStageHook, setMoveHook, TRACK_LABEL } from './tracking.js';
import * as wa from './whatsapp.js';
import { upsertWaContact, getContact } from './chat.js';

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

// Uma vez só: o envio automático passou a vir ligado. Quem salvou as mensagens antes (com o padrão antigo, desligado)
// também passa a ter o envio automático; depois disso, vale o que cada lojista escolher.
db.exec("CREATE TABLE IF NOT EXISTS app_migrations (name TEXT PRIMARY KEY, at TEXT NOT NULL DEFAULT (datetime('now')))");
if (!db.prepare("SELECT 1 FROM app_migrations WHERE name = 'pedidos_auto'").get()) {
  for (const u of db.prepare("SELECT id, settings FROM users WHERE settings LIKE '%order_msgs%'").all()) {
    try {
      const st = JSON.parse(u.settings);
      for (const k of STAGES) if (st.order_msgs?.[k]) st.order_msgs[k].auto = true;
      db.prepare('UPDATE users SET settings = ? WHERE id = ?').run(JSON.stringify(st), u.id);
    } catch {}
  }
  db.prepare("INSERT INTO app_migrations (name) VALUES ('pedidos_auto')").run();
}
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
  // Envio automático vem ligado: só fica desligado na etapa que o lojista desligou.
  for (const k of STAGES) out[k] = { text: typeof s[k]?.text === 'string' && s[k].text.trim() ? s[k].text : DEFAULT_MSGS[k], auto: s[k]?.auto === undefined ? true : !!s[k].auto };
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
  queueAdminAlert(o.id);
  if (!getOrderMsgs(o.user_id)[o.tracking_status]?.auto) return;
  if (db.prepare('SELECT 1 FROM order_notices WHERE order_id = ? AND stage = ?').get(o.id, o.tracking_status)) return;
  try {
    await notifyStage(o.user_id, o.id, o.tracking_status, { auto: true });
  } catch (e) {
    console.warn(`[pedidos] envio automático do pedido ${o.id} (${o.tracking_status}) falhou: ${e.message}`);
  }
}
setStageHook((id) => void onStage(id));

// ---------- avisos para o administrador no WhatsApp ----------
// Cada movimentação da entrega (rastreio, aviso do checkout ou o cartão arrastado) vira uma mensagem no WhatsApp
// do dono da loja, mandada por um dos números conectados. O celular fica em Pedidos › Mensagens.
db.exec(`CREATE TABLE IF NOT EXISTS order_admin_alerts (
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  key      TEXT NOT NULL,
  sent_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (order_id, key)
)`);

const digits = (p) => String(p || '').replace(/\D/g, '');
const samePhone = (a, b) => {
  a = digits(a); b = digits(b);
  return !!a && !!b && (a === b || (a.slice(-8) === b.slice(-8) && a.slice(0, 4) === b.slice(0, 4)));
};
const fmtPhone = (p) => digits(p).replace(/^55(\d{2})(\d{4,5})(\d{4})$/, '($1) $2-$3');

/** Celular do administrador para os avisos de entrega (padrão: o do Atendente IA, se houver) e se está ligado. */
export function getAdminAlerts(userId) {
  const a = rawSettings(userId).order_alerts || {};
  const fallback = db.prepare("SELECT notify_phone FROM ai_brains WHERE user_id = ? AND notify_phone <> '' LIMIT 1").get(userId)?.notify_phone || '';
  return { phone: a.phone ?? fallback, on: a.on === undefined ? true : !!a.on };
}
export function setAdminAlerts(userId, b = {}) {
  const phone = digits(b.phone).slice(0, 15);
  if (phone && phone.length < 12) throw fail(400, 'Coloque o celular com DDI e DDD, ex.: 5571999999999.');
  const s = rawSettings(userId);
  s.order_alerts = { phone, on: !!b.on };
  db.prepare('UPDATE users SET settings = ? WHERE id = ?').run(JSON.stringify(s), userId);
  return getAdminAlerts(userId);
}

/** A conversa com o administrador no número escolhido (o robô nunca responde nela). */
async function adminChat(userId, connId, phone) {
  const found = await wa.findWhatsApp(connId, phone).catch(() => ({ ok: false }));
  if (!found.ok && found.reason === 'missing') throw new Error(`o número ${fmtPhone(phone)} não tem WhatsApp`);
  const chatId = found.ok ? found.chatId : `${phone}@c.us`;
  const c = upsertWaContact(userId, chatId, null, String(chatId).endsWith('@c.us') ? chatId.replace(/@.*/, '') : phone, connId);
  db.prepare("UPDATE contacts SET bot_paused = 1, name = COALESCE(NULLIF(name, ''), 'Administrador (avisos de entrega)') WHERE id = ?").run(c.id);
  return getContact(userId, c.id);
}

const pendingAlerts = new Map(); // pedido -> { timer, event }
/** Junta o que acontece num pedido em poucos segundos (rastreio + mudança de etapa + envio ao cliente) num aviso só. */
export function queueAdminAlert(orderId, event = null) {
  const p = pendingAlerts.get(orderId) || {};
  if (event) p.event = event;
  clearTimeout(p.timer);
  p.timer = setTimeout(() => {
    pendingAlerts.delete(orderId);
    sendAdminAlert(orderId, p.event).catch((e) => console.warn(`[pedidos] aviso ao administrador (pedido ${orderId}): ${e.message}`));
  }, Number(process.env.ORDER_ALERT_DELAY_MS) || 5000);
  pendingAlerts.set(orderId, p);
}

async function sendAdminAlert(orderId, event) {
  const o = db.prepare('SELECT o.*, c.connection_id, c.name AS contact_name FROM orders o LEFT JOIN contacts c ON c.id = o.contact_id WHERE o.id = ?').get(orderId);
  if (!o) return;
  const cfg = getAdminAlerts(o.user_id);
  const phone = digits(cfg.phone);
  if (!cfg.on || phone.length < 12) return;
  const stage = o.tracking_status || '';
  const keys = [event ? `evt:${event.id}` : null, stage ? `stage:${stage}` : null].filter(Boolean);
  if (!keys.length) return;
  const mark = db.prepare('INSERT OR IGNORE INTO order_admin_alerts (order_id, key) VALUES (?, ?)');
  const fresh = keys.map((k) => mark.run(o.id, k).changes).some(Boolean);
  if (!fresh) return; // já avisado
  // Manda pelo número da conversa do cliente; sem ele, pelo primeiro número conectado.
  const conns = wa.listConnections(o.user_id);
  const conn = conns.find((c) => c.id === o.connection_id && c.status === 'connected') || conns.find((c) => c.status === 'connected') || conns[0];
  if (!conn || samePhone(conn.phone, phone)) return;
  const admin = await adminChat(o.user_id, conn.id, phone);
  const who = o.customer_name || o.contact_name || 'Cliente';
  const sent = db.prepare('SELECT auto FROM order_notices WHERE order_id = ? AND stage = ?').get(o.id, stage);
  const label = TRACK_LABEL[stage] || 'Pedido criado';
  const lines = [
    `📦 *Entrega: ${label}*`,
    '',
    `👤 ${who}${o.customer_phone ? ` · ${fmtPhone(o.customer_phone)}` : ''}`,
    `🛒 ${[o.product, o.plan].filter(Boolean).join(' - ') || 'Pedido'} · ${money(o.amount_cents)}`,
    o.tracking_code ? `🔎 Código: ${o.tracking_code}` : null,
    event ? `➡️ ${[event.description, event.place].filter(Boolean).join(' · ')}` : o.tracking_last ? `➡️ ${o.tracking_last}` : null,
    '',
    STAGES.includes(stage)
      ? sent ? `✅ Mensagem da etapa ${sent.auto ? 'enviada automaticamente' : 'já enviada'} ao cliente.` : '⚠️ A mensagem desta etapa ainda não foi enviada ao cliente.'
      : null,
    stage === 'delivered' && o.status === 'pending' && !o.received_at ? '💰 *Hora de cobrar:* o cliente já recebeu e falta pagar.' : null,
    stage === 'issue' || stage === 'returned' ? '🚨 Confira essa entrega com o cliente.' : null,
  ].filter((l) => l !== null);
  await sendToContact(o.user_id, admin.id, lines.join('\n').replace(/\n{3,}/g, '\n\n'), 'auto');
}
setMoveHook((id, event) => queueAdminAlert(id, event));

/** Pop-up ao entrar: como estão as entregas dos clientes que ainda não pagaram. */
export function deliverySummary(userId) {
  const rows = db.prepare(`SELECT o.id, o.customer_name, o.customer_phone, o.product, o.plan, o.amount_cents, o.status, o.received_at,
      o.tracking_code, o.tracking_status, o.tracking_last, o.updated_at, c.name AS contact_name
    FROM orders o LEFT JOIN contacts c ON c.id = o.contact_id
    WHERE o.user_id = ? AND o.status = 'pending' AND o.received_at IS NULL
      AND o.tracking_status IN ('posted', 'in_transit', 'out_for_delivery', 'pickup', 'delivered', 'issue', 'returned')
    ORDER BY CASE o.tracking_status WHEN 'delivered' THEN 0 WHEN 'issue' THEN 1 WHEN 'pickup' THEN 2 WHEN 'out_for_delivery' THEN 3 ELSE 4 END, o.updated_at DESC
    LIMIT 300`).all(userId);
  const counts = {};
  for (const r of rows) counts[r.tracking_status] = (counts[r.tracking_status] || 0) + 1;
  const notices = db.prepare('SELECT stage FROM order_notices WHERE order_id = ?');
  const al = getAdminAlerts(userId);
  return {
    counts,
    total: rows.length,
    admin_alerts: al.on && digits(al.phone).length >= 12,
    orders: rows.slice(0, 60).map((r) => ({
      id: r.id, customer: r.customer_name || r.contact_name || r.customer_phone || 'Cliente', product: [r.product, r.plan].filter(Boolean).join(' - '),
      amount_cents: r.amount_cents, tracking_code: r.tracking_code, tracking_status: r.tracking_status, label: TRACK_LABEL[r.tracking_status],
      tracking_last: r.tracking_last, updated_at: r.updated_at, notified: notices.all(r.id).some((n) => n.stage === r.tracking_status),
    })),
  };
}
