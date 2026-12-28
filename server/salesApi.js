// Rotas de vendas e métricas: Visão geral por período, métricas por fluxo, pedidos e webhooks.
import express, { Router } from 'express';
import crypto from 'node:crypto';
import { db } from './db.js';
import { requireAuth, roleGuard } from './auth.js';
import * as wa from './whatsapp.js';
import { parseGraph } from './flowEngine.js';
import { STATUSES, upsertOrder, getOrder, findOrCreateContact, normalizePhone, processWebhook, parseOrder } from './sales.js';
import { publish } from './events.js';
import { processCustom } from './inHooks.js';
import { isSuper } from './billing.js';
import { validCode, checkOrder, eventsOf, markSeen, trackingReady, correiosInfo, setCredentials, testCredentials, setTrack17, forgetCode, TRACK_LABEL, stageChanged } from './tracking.js';
import { getOrderMsgs, setOrderMsgs, notifyStage, fillMessage, sentStages, STAGES, getAdminAlerts, setAdminAlerts, deliverySummary } from './orderNotify.js';

const wrap = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (!err.status) console.error(err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Erro interno. Tente novamente.' });
  }
};
const fail = (status, message) => Object.assign(new Error(message), { status });

// ---------- período ----------
const DAY = 86400000;
const isoDay = (d) => d.toISOString().slice(0, 10);

/**
 * Período pedido pela tela: from/to (datas locais AAAA-MM-DD) e tz (minutos de getTimezoneOffset).
 * As datas do banco estão em UTC; `mod` converte para o dia local do usuário.
 */
function period(q) {
  const tz = Math.max(-840, Math.min(840, Number(q.tz) || 0));
  const now = new Date(Date.now() - tz * 60000);
  const valid = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
  let to = valid(q.to) ? q.to : isoDay(now);
  let from = valid(q.from) ? q.from : isoDay(new Date(now - 29 * DAY));
  if (from > to) [from, to] = [to, from];
  let days = Math.round((Date.parse(to) - Date.parse(from)) / DAY) + 1;
  if (days > 366) {
    from = isoDay(new Date(Date.parse(to) - 365 * DAY));
    days = 366;
  }
  const prevTo = isoDay(new Date(Date.parse(from) - DAY));
  const prevFrom = isoDay(new Date(Date.parse(from) - days * DAY));
  return { from, to, prevFrom, prevTo, days, mod: `${-tz} minutes` };
}

/** Filtro por número do WhatsApp (0 = todos). O id é um número inteiro, por isso vai direto no SQL. */
function connFilter(conn) {
  const id = Math.max(0, Math.trunc(Number(conn) || 0));
  if (!id) return { orders: '', o: '', c: '', contacts: '' };
  const sub = `(SELECT id FROM contacts WHERE connection_id = ${id})`;
  return { orders: ` AND contact_id IN ${sub}`, o: ` AND o.contact_id IN ${sub}`, c: ` AND c.connection_id = ${id}`, contacts: ` AND connection_id = ${id}` };
}

function periodStats(uid, from, to, mod, conn = 0) {
  const F = connFilter(conn);
  const one = (sql, ...p) => Object.values(db.prepare(sql).get(...p))[0] || 0;
  const inRange = (col) => `date(${col}, ?) BETWEEN ? AND ?`;
  const r = [mod, from, to];
  return {
    sales: one(`SELECT COUNT(*) FROM orders WHERE user_id = ? AND status = 'paid' AND ${inRange('paid_at')}${F.orders}`, uid, ...r),
    revenue: one(`SELECT COALESCE(SUM(amount_cents), 0) FROM orders WHERE user_id = ? AND status = 'paid' AND ${inRange('paid_at')}${F.orders}`, uid, ...r),
    buyers: one(
      `SELECT COUNT(DISTINCT contact_id) FROM orders WHERE user_id = ? AND status = 'paid' AND contact_id IS NOT NULL AND ${inRange('paid_at')}${F.orders}`,
      uid,
      ...r
    ),
    soldConversations: one(
      `SELECT COUNT(DISTINCT o.contact_id) FROM orders o
        WHERE o.user_id = ? AND o.status = 'paid' AND ${inRange('o.paid_at')}${F.o}
          AND EXISTS (SELECT 1 FROM messages m WHERE m.contact_id = o.contact_id AND m.direction = 'in')`,
      uid,
      ...r
    ),
    conversations: one(
      `SELECT COUNT(DISTINCT m.contact_id) FROM messages m JOIN contacts c ON c.id = m.contact_id
        WHERE m.user_id = ? AND c.is_test = 0 AND m.direction = 'in' AND ${inRange('m.created_at')}${F.c}`,
      uid,
      ...r
    ),
    leads: one(`SELECT COUNT(*) FROM contacts WHERE user_id = ? AND is_test = 0 AND lead_at IS NOT NULL AND ${inRange('lead_at')}${F.contacts}`, uid, ...r),
    newContacts: one(`SELECT COUNT(*) FROM contacts WHERE user_id = ? AND is_test = 0 AND imported = 0 AND ${inRange('created_at')}${F.contacts}`, uid, ...r),
    received: one(
      `SELECT COUNT(*) FROM messages m JOIN contacts c ON c.id = m.contact_id WHERE m.user_id = ? AND c.is_test = 0 AND m.direction = 'in' AND ${inRange('m.created_at')}${F.c}`,
      uid,
      ...r
    ),
    sent: one(
      `SELECT COUNT(*) FROM messages m JOIN contacts c ON c.id = m.contact_id WHERE m.user_id = ? AND c.is_test = 0 AND m.direction = 'out' AND ${inRange('m.created_at')}${F.c}`,
      uid,
      ...r
    ),
    automated: one(
      `SELECT COUNT(*) FROM messages m JOIN contacts c ON c.id = m.contact_id WHERE m.user_id = ? AND c.is_test = 0 AND m.source IN ('flow', 'ai') AND ${inRange('m.created_at')}${F.c}`,
      uid,
      ...r
    ),
    executions: one(`SELECT COUNT(*) FROM flow_executions WHERE user_id = ? AND ${inRange('started_at')}${F.orders}`, uid, ...r),
    completed: one(`SELECT COUNT(*) FROM flow_executions WHERE user_id = ? AND status IN ('completed', 'handoff') AND ${inRange('started_at')}${F.orders}`, uid, ...r),
  };
}

export const salesRouter = Router();
salesRouter.use(requireAuth, roleGuard);

salesRouter.get('/stats/overview', (req, res) => {
  const uid = req.user.id;
  const p = period(req.query);
  const r = [p.mod, p.from, p.to];
  const conn = Number(req.query.conn) || 0;
  const F = connFilter(conn);
  const daily = db
    .prepare(
      `SELECT d AS day, SUM(rev) AS revenue, SUM(sales) AS sales, SUM(rin) AS received, SUM(rout) AS sent FROM (
         SELECT date(paid_at, ?) AS d, amount_cents AS rev, 1 AS sales, 0 AS rin, 0 AS rout
           FROM orders WHERE user_id = ? AND status = 'paid' AND date(paid_at, ?) BETWEEN ? AND ?${F.orders}
         UNION ALL
         SELECT date(m.created_at, ?), 0, 0, m.direction = 'in', m.direction = 'out'
           FROM messages m JOIN contacts c ON c.id = m.contact_id
          WHERE m.user_id = ? AND c.is_test = 0 AND date(m.created_at, ?) BETWEEN ? AND ?${F.c}
       ) GROUP BY d ORDER BY d`
    )
    .all(p.mod, uid, ...r, p.mod, uid, ...r);
  const sources = db
    .prepare(
      `SELECT source, COUNT(*) AS sales, SUM(amount_cents) AS revenue FROM orders
        WHERE user_id = ? AND status = 'paid' AND date(paid_at, ?) BETWEEN ? AND ?${F.orders} GROUP BY source ORDER BY revenue DESC`
    )
    .all(uid, ...r);
  const products = db
    .prepare(
      `SELECT COALESCE(NULLIF(product, ''), 'Sem nome') AS product, COUNT(*) AS sales, SUM(amount_cents) AS revenue FROM orders
        WHERE user_id = ? AND status = 'paid' AND date(paid_at, ?) BETWEEN ? AND ?${F.orders} GROUP BY 1 ORDER BY revenue DESC LIMIT 6`
    )
    .all(uid, ...r);
  const recent = db
    .prepare(
      `SELECT o.*, c.name AS contact_name FROM orders o LEFT JOIN contacts c ON c.id = o.contact_id
        WHERE o.user_id = ? AND o.status = 'paid'${F.o} ORDER BY o.paid_at DESC LIMIT 5`
    )
    .all(uid);
  const one = (sql) => Object.values(db.prepare(sql).get(uid))[0] || 0;
  res.json({
    period: p,
    current: periodStats(uid, p.from, p.to, p.mod, conn),
    previous: periodStats(uid, p.prevFrom, p.prevTo, p.mod, conn),
    daily,
    sources,
    products,
    recent,
    hasOrders: !!one('SELECT COUNT(*) FROM orders WHERE user_id = ?'),
    hasValuedTags: !!one('SELECT COUNT(*) FROM tags WHERE user_id = ? AND value_cents > 0'),
    contacts: one(`SELECT COUNT(*) FROM contacts WHERE user_id = ? AND is_test = 0${F.contacts}`),
    unread: one(`SELECT COALESCE(SUM(unread), 0) FROM contacts WHERE user_id = ? AND is_test = 0${F.contacts}`),
    waiting: one(`SELECT COUNT(*) FROM contacts WHERE user_id = ? AND is_test = 0 AND in_service = 1 AND service_taken = 0${F.contacts}`),
    activeFlows: one('SELECT COUNT(*) FROM flows WHERE user_id = ? AND active = 1 AND archived = 0'),
    whatsapp: wa.getStatus(uid),
  });
});

// ---------- métricas por fluxo ----------
const STUCK = "datetime('now', '-1 day')";

salesRouter.get('/metrics/flows', (req, res) => {
  const p = period(req.query);
  const conn = Number(req.query.conn) || 0;
  const rows = db
    .prepare(
      `SELECT f.id, f.name, f.active, f.folder,
              COUNT(e.id) AS executions,
              COALESCE(SUM(e.status = 'completed'), 0) AS completed,
              COALESCE(SUM(e.status = 'handoff'), 0) AS handoff,
              COALESCE(SUM(e.status IN ('waiting', 'running') AND e.updated_at >= ${STUCK}), 0) AS waiting,
              COALESCE(SUM(e.status IN ('waiting', 'running') AND e.updated_at < ${STUCK}), 0) AS stuck,
              COALESCE(SUM(e.status = 'error'), 0) AS errors,
              COALESCE(SUM(e.status IN ('stopped', 'timeout')), 0) AS dropped
         FROM (SELECT * FROM flows WHERE user_id = ? AND archived = 0) f
         LEFT JOIN flow_executions e ON e.flow_id = f.id AND date(e.started_at, ?) BETWEEN ? AND ?
              AND (? = 0 OR e.contact_id IN (SELECT id FROM contacts WHERE connection_id = ?))
        GROUP BY f.id ORDER BY executions DESC, f.name`
    )
    .all(req.user.id, p.mod, p.from, p.to, conn, conn);
  // Resumo do topo: leads que chegaram no período e conversas em atendimento agora (por número, se escolhido).
  const byConn = 'AND (? = 0 OR connection_id = ?)';
  const leads = db.prepare(`SELECT COUNT(*) AS n FROM contacts WHERE user_id = ? AND is_test = 0 AND imported = 0 AND date(created_at, ?) BETWEEN ? AND ? ${byConn}`).get(req.user.id, p.mod, p.from, p.to, conn, conn).n;
  const inService = db.prepare(`SELECT COUNT(*) AS n FROM contacts WHERE user_id = ? AND is_test = 0 AND in_service = 1 ${byConn}`).get(req.user.id, conn, conn).n;
  res.json({ period: p, flows: rows, summary: { leads, in_service: inService } });
});

salesRouter.get('/metrics/flows/:id', wrap(async (req, res) => {
  const flow = db.prepare('SELECT * FROM flows WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!flow) throw fail(404, 'Automação não encontrada.');
  const p = period(req.query);
  const r = [p.mod, p.from, p.to];
  const events = db
    .prepare(
      `SELECT node_id, SUM(kind = 'visit') AS visits, SUM(kind = 'error') AS errors FROM flow_node_events
        WHERE flow_id = ? AND date(created_at, ?) BETWEEN ? AND ? GROUP BY node_id`
    )
    .all(flow.id, ...r);
  const stopped = db
    .prepare(
      `SELECT last_node AS node_id, COUNT(*) AS n FROM flow_executions
        WHERE flow_id = ? AND status IN ('waiting', 'running', 'stopped', 'timeout', 'error') AND date(started_at, ?) BETWEEN ? AND ?
        GROUP BY last_node`
    )
    .all(flow.id, ...r);
  const errors = db
    .prepare(
      `SELECT ev.node_id, ev.message, ev.created_at, c.id AS contact_id, c.name AS contact_name, c.phone AS contact_phone
         FROM flow_node_events ev
         LEFT JOIN flow_executions e ON e.id = ev.execution_id
         LEFT JOIN contacts c ON c.id = e.contact_id
        WHERE ev.flow_id = ? AND ev.kind = 'error' AND date(ev.created_at, ?) BETWEEN ? AND ?
        ORDER BY ev.id DESC LIMIT 30`
    )
    .all(flow.id, ...r);
  const graph = parseGraph(flow);
  const byNode = Object.fromEntries(events.map((e) => [e.node_id, e]));
  const stoppedBy = Object.fromEntries(stopped.map((s) => [s.node_id, s.n]));
  const nodes = graph.nodes.map((n) => ({
    id: n.id,
    type: n.type,
    data: n.data || {},
    visits: byNode[n.id]?.visits || 0,
    errors: byNode[n.id]?.errors || 0,
    stopped: stoppedBy[n.id] || 0,
  }));
  res.json({ period: p, flow: { id: flow.id, name: flow.name, active: flow.active }, nodes, errors });
}));

// ---------- pedidos ----------
const ORDER_SELECT = `SELECT o.*, c.name AS contact_name, c.phone AS contact_phone, c.tags AS contact_tags, c.ad_id AS contact_ad_id, c.ad_title AS contact_ad_title, c.ad_url AS contact_ad_url, w.name AS webhook_name
  FROM orders o LEFT JOIN contacts c ON c.id = o.contact_id LEFT JOIN webhooks w ON w.id = o.webhook_id`;

salesRouter.get('/orders', (req, res) => {
  const p = period(req.query);
  // Um pedido só (ex.: aberto por um aviso de entrega, fora do período escolhido)
  if (req.query.id) return res.json({ period: p, orders: db.prepare(`${ORDER_SELECT} WHERE o.user_id = ? AND o.id = ?`).all(req.user.id, Number(req.query.id) || 0) });
  const q = `%${String(req.query.q || '').trim()}%`;
  const rows = db
    .prepare(
      `${ORDER_SELECT}
        WHERE o.user_id = ? AND (? = 1 OR date(o.created_at, ?) BETWEEN ? AND ?)
          AND (o.product LIKE ? OR o.plan LIKE ? OR o.customer_name LIKE ? OR o.customer_email LIKE ? OR o.customer_phone LIKE ? OR o.external_id LIKE ? OR o.tracking_code LIKE ?)
        ORDER BY o.updated_at DESC LIMIT 5000`
    )
    .all(req.user.id, req.query.all === '1' ? 1 : 0, p.mod, p.from, p.to, q, q, q, q, q, q, q);
  // Mensagens já mandadas ao cliente em cada etapa (o cartão mostra o que falta mandar).
  const sent = {};
  for (const n of db.prepare('SELECT order_id, stage, auto, sent_at FROM order_notices WHERE user_id = ?').all(req.user.id)) (sent[n.order_id] ||= []).push(n);
  for (const r of rows) {
    r.notices = sent[r.id] || [];
    r.has_raw = !!r.raw_body; // o aviso completo vem só ao abrir o pedido (?id=)
    delete r.raw_body;
  }
  res.json({ period: p, orders: rows });
});

const centsFrom = (v) => Math.max(0, Math.round(Number(String(v ?? '').replace(/\./g, '').replace(',', '.')) * 100) || 0);

salesRouter.post('/orders', wrap(async (req, res) => {
  const b = req.body || {};
  const status = STATUSES.includes(b.status) ? b.status : 'paid';
  let contact = null;
  if (b.contact_id) contact = db.prepare('SELECT * FROM contacts WHERE id = ? AND user_id = ?').get(b.contact_id, req.user.id);
  const phone = normalizePhone(b.customer_phone);
  if (!contact && phone) contact = findOrCreateContact(req.user.id, phone, String(b.customer_name || '').trim());
  if (!String(b.product || '').trim() && !b.amount) throw fail(400, 'Informe o produto ou o valor.');
  const { order } = upsertOrder(req.user.id, {
    source: 'manual',
    external_id: `m${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`,
    status,
    amount_cents: centsFrom(b.amount),
    product: String(b.product || '').trim().slice(0, 200),
    customer_name: String(b.customer_name || contact?.name || '').trim().slice(0, 120),
    customer_email: String(b.customer_email || '').trim().slice(0, 160),
    customer_phone: phone || contact?.phone || '',
    payment_method: String(b.payment_method || '').slice(0, 40),
    contact_id: contact?.id,
  });
  res.status(201).json(db.prepare(`${ORDER_SELECT} WHERE o.id = ?`).get(order.id));
}));

// Mudança feita à mão (arrastar no quadro): não dispara as regras dos webhooks.
salesRouter.patch('/orders/:id', wrap(async (req, res) => {
  const o = getOrder(req.user.id, req.params.id);
  if (!o) throw fail(404, 'Pedido não encontrado.');
  const b = req.body || {};
  const status = b.status !== undefined ? (STATUSES.includes(b.status) ? b.status : o.status) : o.status;
  const amount = b.amount !== undefined ? centsFrom(b.amount) : o.amount_cents;
  const product = b.product !== undefined ? String(b.product).slice(0, 200) : o.product;
  // Etapa da entrega mudada à mão (arrastar para Em trânsito, Saiu para entrega...). Com código dos Correios, eles corrigem na próxima conferência.
  const trk = b.tracking_status !== undefined && ['', 'in_transit', 'out_for_delivery', 'pickup', 'delivered'].includes(b.tracking_status) ? b.tracking_status : o.tracking_status;
  db.prepare(
    `UPDATE orders SET status = ?, amount_cents = ?, product = ?, tracking_status = ?, updated_at = datetime('now'),
       received_at = CASE WHEN ? = 'paid' THEN received_at ELSE NULL END,
       paid_at = CASE WHEN ? = 'paid' THEN COALESCE(paid_at, datetime('now')) ELSE NULL END
     WHERE id = ?`
  ).run(status, amount, product, trk, status, status, o.id);
  if (trk !== o.tracking_status) stageChanged(o.id);
  const order = db.prepare(`${ORDER_SELECT} WHERE o.id = ?`).get(o.id);
  publish(req.user.id, 'order', { order });
  res.json(order);
}));

// Mensagens prontas de cada etapa da entrega (rastreio, saiu para entrega, retirada, cobrança)
salesRouter.get('/orders/messages', (req, res) => res.json(getOrderMsgs(req.user.id)));
salesRouter.put('/orders/messages', wrap(async (req, res) => res.json(setOrderMsgs(req.user.id, req.body || {}))));
// Avisos de entrega no WhatsApp do administrador e o resumo mostrado ao entrar no painel.
salesRouter.get('/orders/alerts', (req, res) => res.json(getAdminAlerts(req.user.id)));
salesRouter.put('/orders/alerts', wrap(async (req, res) => res.json(setAdminAlerts(req.user.id, req.body || {}))));
salesRouter.get('/orders/delivery-summary', (req, res) => res.json(deliverySummary(req.user.id)));
// Texto da etapa já preenchido com os dados do cliente (para conferir antes de mandar)
salesRouter.get('/orders/:id/message/:stage', wrap(async (req, res) => {
  if (!STAGES.includes(req.params.stage)) throw fail(400, 'Etapa inválida.');
  const o = db.prepare(`${ORDER_SELECT} WHERE o.id = ? AND o.user_id = ?`).get(req.params.id, req.user.id);
  if (!o) throw fail(404, 'Pedido não encontrado.');
  res.json({ text: fillMessage(getOrderMsgs(req.user.id)[req.params.stage].text, o), notices: sentStages(o.id) });
}));
salesRouter.post('/orders/:id/notify', wrap(async (req, res) => {
  res.json(await notifyStage(req.user.id, Number(req.params.id), req.body?.stage, { text: req.body?.text || null, sentBy: req.member?.id || null }));
}));

// "Já recebi": o cliente pagou a encomenda que chegou. Sai da coluna Entregue e para de avisar. undo = desfazer.
salesRouter.post('/orders/:id/received', wrap(async (req, res) => {
  const o = getOrder(req.user.id, req.params.id);
  if (!o) throw fail(404, 'Pedido não encontrado.');
  if (req.body?.undo) db.prepare("UPDATE orders SET received_at = NULL, updated_at = datetime('now') WHERE id = ?").run(o.id);
  else db.prepare("UPDATE orders SET received_at = datetime('now'), status = 'paid', paid_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").run(o.id);
  const order = db.prepare(`${ORDER_SELECT} WHERE o.id = ?`).get(o.id);
  publish(req.user.id, 'order', { order });
  res.json(order);
}));

// ---------- rastreio dos Correios ----------
salesRouter.get('/orders/:id/tracking', wrap(async (req, res) => {
  const o = getOrder(req.user.id, req.params.id);
  if (!o) throw fail(404, 'Pedido não encontrado.');
  markSeen(req.user.id, o.id);
  res.json({ code: o.tracking_code, status: o.tracking_status, label: TRACK_LABEL[o.tracking_status] || '', last: o.tracking_last, checked_at: o.tracking_checked_at,
    error: o.tracking_error, ready: trackingReady(), events: eventsOf(o.id).map((e) => ({ ...e, label: TRACK_LABEL[e.status] })) });
}));
salesRouter.put('/orders/:id/tracking', wrap(async (req, res) => {
  const o = getOrder(req.user.id, req.params.id);
  if (!o) throw fail(404, 'Pedido não encontrado.');
  const code = String(req.body?.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!validCode(code)) throw fail(400, 'Código de rastreio inválido. O dos Correios tem 13 caracteres, como AB123456789BR.');
  if (!trackingReady()) throw fail(409, 'O rastreio dos Correios ainda não foi ativado nesta plataforma. Fale com o suporte.');
  if (code !== o.tracking_code) {
    forgetCode(o.tracking_code);
    db.prepare('DELETE FROM tracking_events WHERE order_id = ?').run(o.id);
    db.prepare("UPDATE orders SET tracking_code = ?, tracking_status = '', tracking_last = '', tracking_error = NULL, tracking_checked_at = NULL, tracking_added_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").run(code, o.id);
  }
  let warn = null;
  try {
    await checkOrder(getOrder(req.user.id, o.id), { quiet: true });
  } catch (e) {
    warn = e.message; // código guardado mesmo assim: a conferência automática tenta de novo depois
  }
  const order = db.prepare(`${ORDER_SELECT} WHERE o.id = ?`).get(o.id);
  publish(req.user.id, 'order', { order });
  res.json({ order, warn });
}));
salesRouter.post('/orders/:id/tracking/refresh', wrap(async (req, res) => {
  const o = getOrder(req.user.id, req.params.id);
  if (!o?.tracking_code) throw fail(404, 'Este pedido não tem código de rastreio.');
  const fresh = await checkOrder(o, { quiet: true });
  res.json({ fresh, order: db.prepare(`${ORDER_SELECT} WHERE o.id = ?`).get(o.id) });
}));
salesRouter.delete('/orders/:id/tracking', wrap(async (req, res) => {
  const o = getOrder(req.user.id, req.params.id);
  if (!o) throw fail(404, 'Pedido não encontrado.');
  forgetCode(o.tracking_code);
  db.prepare('DELETE FROM tracking_events WHERE order_id = ?').run(o.id);
  db.prepare("UPDATE orders SET tracking_code = '', tracking_status = '', tracking_last = '', tracking_error = NULL, tracking_checked_at = NULL WHERE id = ?").run(o.id);
  const order = db.prepare(`${ORDER_SELECT} WHERE o.id = ?`).get(o.id);
  publish(req.user.id, 'order', { order });
  res.json({ order });
}));
// Entregas em andamento (qualquer período) e as entregues nos últimos 3 dias, para o bloco "Pedidos em trânsito"
salesRouter.get('/tracking/active', (req, res) => {
  const orders = db.prepare(`${ORDER_SELECT} WHERE o.user_id = ? AND o.tracking_code != ''
      AND (o.tracking_status NOT IN ('delivered', 'returned') OR o.updated_at > datetime('now', '-3 days'))
    ORDER BY CASE WHEN o.tracking_status IN ('delivered', 'returned') THEN 1 ELSE 0 END, o.updated_at DESC LIMIT 100`).all(req.user.id);
  res.json({ orders, ready: trackingReady() });
});
salesRouter.post('/tracking/seen', (req, res) => {
  markSeen(req.user.id, Number(req.body?.order_id) || 0);
  res.json({ ok: true });
});
// Credenciais dos Correios da plataforma (só o administrador da plataforma)
const superOnly = (req, res, next) => (req.role !== 'agent' && req.member.id === req.user.id && isSuper(req.user) ? next() : res.status(403).json({ error: 'Só o administrador da plataforma pode fazer isso.' }));
salesRouter.get('/admin/correios', superOnly, wrap(async (req, res) => res.json(await correiosInfo())));
salesRouter.put('/admin/track17', superOnly, wrap(async (req, res) => {
  await setTrack17(req.body || {});
  res.json(await correiosInfo());
}));
salesRouter.put('/admin/correios', superOnly, wrap(async (req, res) => {
  setCredentials(req.body || {});
  if (!req.body?.remove) await testCredentials();
  res.json(await correiosInfo());
}));

salesRouter.delete('/orders/:id', wrap(async (req, res) => {
  const r = db.prepare('DELETE FROM orders WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
  if (!r.changes) throw fail(404, 'Pedido não encontrado.');
  res.json({ ok: true });
}));

// ---------- webhooks ----------
function cleanRules(userId, rules) {
  const out = {};
  for (const st of STATUSES) {
    const r = rules?.[st] || {};
    const flowId = Number(r.flow_id) || null;
    if (flowId && !db.prepare('SELECT 1 FROM flows WHERE id = ? AND user_id = ?').get(flowId, userId)) throw fail(400, 'Automação não encontrada.');
    const tags = String(r.tags || '').slice(0, 200).trim();
    if (tags || flowId) out[st] = { tags, flow_id: flowId };
  }
  return out;
}

const webhookOut = (w) => ({ ...w, rules: JSON.parse(w.rules || '{}'), path: `/api/hooks/${w.token}` });

salesRouter.get('/webhooks', (req, res) => {
  const rows = db
    .prepare(
      `SELECT w.*, (SELECT COUNT(*) FROM orders o WHERE o.webhook_id = w.id) AS orders,
              (SELECT o.source FROM orders o WHERE o.webhook_id = w.id ORDER BY o.id DESC LIMIT 1) AS last_source
         FROM webhooks w WHERE w.user_id = ? AND w.custom = 0 ORDER BY w.id`
    )
    .all(req.user.id);
  res.json(rows.map(webhookOut));
});

salesRouter.post('/webhooks', wrap(async (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 60) || 'Meu checkout';
  const token = crypto.randomBytes(18).toString('hex');
  const platform = ['kiwify', 'hotmart', 'eduzz', 'perfectpay', 'ticto', 'braip', 'skale', 'webhook'].includes(req.body?.platform) ? req.body.platform : '';
  const { lastInsertRowid } = db
    .prepare('INSERT INTO webhooks (user_id, name, token, rules, platform) VALUES (?, ?, ?, ?, ?)')
    .run(req.user.id, name, token, JSON.stringify(cleanRules(req.user.id, req.body?.rules)), platform);
  res.status(201).json(webhookOut(db.prepare('SELECT * FROM webhooks WHERE id = ?').get(lastInsertRowid)));
}));

function ownWebhook(req) {
  const w = db.prepare('SELECT * FROM webhooks WHERE id = ? AND user_id = ? AND custom = 0').get(req.params.id, req.user.id);
  if (!w) throw fail(404, 'Webhook não encontrado.');
  return w;
}

salesRouter.patch('/webhooks/:id', wrap(async (req, res) => {
  const w = ownWebhook(req);
  const name = req.body?.name !== undefined ? String(req.body.name).trim().slice(0, 60) || w.name : w.name;
  const rules = req.body?.rules !== undefined ? JSON.stringify(cleanRules(req.user.id, req.body.rules)) : w.rules;
  db.prepare('UPDATE webhooks SET name = ?, rules = ? WHERE id = ?').run(name, rules, w.id);
  res.json(webhookOut(db.prepare('SELECT * FROM webhooks WHERE id = ?').get(w.id)));
}));

// Gera um endereço novo (o antigo para de funcionar).
salesRouter.post('/webhooks/:id/rotate', wrap(async (req, res) => {
  const w = ownWebhook(req);
  db.prepare('UPDATE webhooks SET token = ? WHERE id = ?').run(crypto.randomBytes(18).toString('hex'), w.id);
  res.json(webhookOut(db.prepare('SELECT * FROM webhooks WHERE id = ?').get(w.id)));
}));

salesRouter.delete('/webhooks/:id', wrap(async (req, res) => {
  const w = ownWebhook(req);
  db.prepare('DELETE FROM webhooks WHERE id = ?').run(w.id);
  res.json({ ok: true });
}));

salesRouter.get('/webhooks/:id/logs', wrap(async (req, res) => {
  const w = ownWebhook(req);
  res.json(db.prepare('SELECT * FROM webhook_logs WHERE webhook_id = ? ORDER BY id DESC LIMIT 30').all(w.id));
}));

// Testa um conteúdo (o exemplo ou um colado pela pessoa) sem registrar nada.
salesRouter.post('/webhooks/:id/test', wrap(async (req, res) => {
  const w = ownWebhook(req);
  let body = req.body?.payload;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      throw fail(400, 'O conteúdo colado não é um JSON válido.');
    }
  }
  if (!body || typeof body !== 'object') throw fail(400, 'Cole o conteúdo (JSON) que o checkout envia.');
  const result = await processWebhook(w, body, { dryRun: true });
  res.json({ ...result, parsed: result.parsed });
}));

// ---------- endereço público que o checkout chama ----------
export const hookRouter = Router();
hookRouter.use(express.urlencoded({ extended: true, limit: '1mb' }));
hookRouter.use(express.text({ type: ['text/*'], limit: '1mb' }));

function findHook(token) {
  return /^[a-f0-9]{20,64}$/.test(token) ? db.prepare('SELECT * FROM webhooks WHERE token = ?').get(token) : null;
}

// Alguns checkouts testam o endereço com GET antes de salvar.
hookRouter.get('/:token', (req, res) => {
  if (!findHook(req.params.token)) return res.status(404).json({ ok: false, error: 'Webhook não encontrado.' });
  res.json({ ok: true, message: 'Webhook do Zayed AI pronto para receber pedidos.' });
});

hookRouter.post('/:token', async (req, res) => {
  const w = findHook(req.params.token);
  if (!w) return res.status(404).json({ ok: false, error: 'Webhook não encontrado.' });
  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      body = { raw: body };
    }
  }
  let result;
  try {
    result = w.custom ? await processCustom(w, body || {}) : await processWebhook(w, body || {});
  } catch (e) {
    console.error('[webhook]', e);
    result = { ok: false, summary: `Erro ao registrar: ${e.message}` };
  }
  db.prepare("UPDATE webhooks SET received = received + 1, last_at = datetime('now') WHERE id = ?").run(w.id);
  db.prepare('INSERT INTO webhook_logs (webhook_id, ok, test, summary, body) VALUES (?, ?, ?, ?, ?)').run(
    w.id,
    result.ok ? (result.partial ? 2 : 1) : 0,
    req.query.teste === '1' ? 1 : 0,
    String(result.summary || '').slice(0, 500),
    JSON.stringify(body || {}).slice(0, 8000)
  );
  // Guarda só os 200 avisos mais recentes de cada webhook.
  db.prepare('DELETE FROM webhook_logs WHERE webhook_id = ? AND id NOT IN (SELECT id FROM webhook_logs WHERE webhook_id = ? ORDER BY id DESC LIMIT 200)').run(w.id, w.id);
  publish(w.user_id, 'webhook', { webhook_id: w.id, ok: result.ok, summary: result.summary });
  // Responde 200 mesmo sem reconhecer: senão o checkout fica reenviando para sempre.
  res.json({ ok: result.ok, message: result.summary });
});

export { parseOrder };
