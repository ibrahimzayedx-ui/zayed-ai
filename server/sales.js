// Vendas: pedidos vindos do checkout (webhooks), pedidos manuais e etiquetas com valor.
import crypto from 'node:crypto';
import { db } from './db.js';
import { publish } from './events.js';
import { parseTags, addTags, ensureTags } from './leads.js';
import { startFlow } from './flowEngine.js';
import { checkOrder, trackingReady, validCode, stageChanged } from './tracking.js';

// refused = pagamento recusado; defaulted = inadimplente/frustrado (recebeu e não pagou, ou a encomenda voltou).
export const STATUSES = ['pending', 'abandoned', 'paid', 'refused', 'defaulted', 'canceled', 'refunded'];
export const STATUS_LABEL = { pending: 'Pendente', abandoned: 'Carrinho abandonado', paid: 'Pago', refused: 'Pagamento recusado', defaulted: 'Inadimplente/Frustrado', canceled: 'Cancelado', refunded: 'Reembolsado' };
// Situação da entrega que alguns checkouts (pagamento na entrega / After Pay) mandam no próprio aviso.
export const DELIVERY = ['in_transit', 'out_for_delivery', 'pickup', 'delivered'];

// ---------- leitura do que o checkout mandou ----------
const plain = (v) =>
  String(v ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();

/** Achata o JSON em [caminho, valor] (caminhos em minúsculas, separados por ponto). */
function flatten(obj, prefix = '', out = [], depth = 0) {
  if (depth > 6 || obj === null || obj === undefined) return out;
  if (Array.isArray(obj)) {
    obj.slice(0, 5).forEach((v, i) => flatten(v, `${prefix}${prefix ? '.' : ''}${i}`, out, depth + 1));
  } else if (typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) flatten(v, `${prefix}${prefix ? '.' : ''}${k.toLowerCase()}`, out, depth + 1);
  } else out.push([prefix, obj]);
  return out;
}

/**
 * Procura o primeiro valor cujo caminho termina em uma das chaves (na ordem de preferência).
 * `prefer` dá prioridade a caminhos que passam por um desses trechos (ex.: customer, buyer).
 */
function pick(flat, keys, prefer = []) {
  for (const key of keys) {
    const hits = flat.filter(([p, v]) => (p === key || p.endsWith('.' + key)) && v !== '' && v !== null && v !== undefined);
    if (!hits.length) continue;
    if (!prefer.length) return hits[0];
    const preferred = hits.find(([p]) => prefer.some((x) => p.includes(x)));
    // Dados de pessoa: nunca pega o nome do produto/oferta no lugar do nome do cliente.
    const safe = hits.find(([p]) => !/product|offer|plan|item|produto|oferta/.test(p));
    if (preferred || safe) return preferred || safe;
  }
  return null;
}

const PERSON = ['customer', 'buyer', 'client', 'cliente', 'comprador', 'subscriber', 'contact', 'lead'];

function detectPlatform(body, flat) {
  const keys = new Set(flat.map(([p]) => p));
  if (body.webhook_event_type || keys.has('order_id') && [...keys].some((k) => k.startsWith('commissions'))) return 'kiwify';
  if (body.hottok || (body.event && body.data?.purchase) || keys.has('data.purchase.transaction')) return 'hotmart';
  if (body.basic_authentication !== undefined || (keys.has('trans_key') && [...keys].some((k) => k.startsWith('client_')))) return 'braip';
  if ([...keys].some((k) => k.startsWith('trans_') || k.startsWith('cus_')) || String(body.event || '').startsWith('myeduzz')) return 'eduzz';
  if (keys.has('sale_code') || keys.has('sale_status_enum')) return 'perfectpay';
  if (keys.has('token') && keys.has('status') && keys.has('offer_code')) return 'ticto';
  return null;
}

export function mapStatus(...values) {
  for (const raw of values) {
    const v = plain(raw);
    if (!v) continue;
    if (/refund|reembols|chargeback|charged_back|estorn|devolv/.test(v)) return 'refunded';
    if (/abandon|out_of_shopping_cart|carrinho|cart_/.test(v)) return 'abandoned';
    if (/frustrad|inadimpl|nao_pag|nao pag|unpaid|default/.test(v)) return 'defaulted';
    if (/refus|recusad|declin|fail|negad|denied|reprovad|rejeit|rejected/.test(v)) return 'refused';
    if (/cancel|expir|protest|voided/.test(v)) return 'canceled';
    if (/approv|aprovad|paid|pago|paga\b|complet|succe|confirm|settled|conclu/.test(v)) return 'paid';
    if (/pend|wait|aguard|billet|boleto|process|created|criad|gerad|open|aberta|delayed|analysis|analise|agend|schedul|after.?pay|pag\w* na entrega|pague na entrega/.test(v)) return 'pending';
    if (deliveryOf(v)) return 'pending';
  }
  return null;
}

/** Etapa da entrega escrita na situação do aviso ("Em trânsito", "Saiu para entrega"...). */
export function deliveryOf(...values) {
  for (const raw of values) {
    const v = plain(raw);
    if (!v) continue;
    if (/saiu|out_for_delivery|out for delivery|em rota/.test(v)) return 'out_for_delivery';
    if (/retirad|pickup|pick_up|agencia/.test(v)) return 'pickup';
    if (/entregue|delivered/.test(v)) return 'delivered';
    if (/transit|transito|enviad|shipped|postad|despachad|expedid/.test(v)) return 'in_transit';
  }
  return null;
}

/** Converte valores de dinheiro para centavos ("97,00", "1.297,50", 97.5, ou já em centavos). */
export function toCents(value, path = '', platform = '') {
  if (value === null || value === undefined || value === '') return 0;
  const inCents = /cents|charge_amount|product_base_price|amount_in_cents/.test(path) || (platform === 'kiwify' && /amount|price/.test(path)) || (platform === 'braip' && /trans_value/.test(path));
  if (typeof value === 'number') return Math.round(inCents ? value : value * 100);
  let s = String(value).replace(/[^\d.,-]/g, '');
  if (!s) return 0;
  if (s.includes(',') && s.lastIndexOf(',') > s.lastIndexOf('.')) s = s.replace(/\./g, '').replace(',', '.');
  else s = s.replace(/,/g, '');
  const n = Number(s);
  if (!Number.isFinite(n)) return 0;
  if (inCents && !String(value).includes('.') && !String(value).includes(',')) return Math.round(n);
  return Math.round(n * 100);
}

/** Telefone só com dígitos e com DDI do Brasil quando parecer número nacional. */
export function normalizePhone(v) {
  let d = String(v || '').replace(/\D/g, '').replace(/^0+/, '');
  if (d.length === 10 || d.length === 11) d = '55' + d;
  return d.length >= 10 && d.length <= 15 ? d : '';
}

/** Lê um pedido de qualquer checkout comum. */
export function parseOrder(body) {
  const flat = flatten(body || {});
  const platform = detectPlatform(body || {}, flat);
  const val = (keys, prefer) => pick(flat, keys, prefer)?.[1];

  const rawStatus = val(['order_status', 'purchase.status', 'trans_status', 'sale_status_enum', 'sale_status', 'payment_status', 'status']);
  // A Eduzz manda a situação como número.
  const EDUZZ = { 1: 'pending', 3: 'paid', 4: 'canceled', 6: 'refunded', 7: 'refunded' };
  const status =
    platform === 'eduzz' && /^\d+$/.test(String(rawStatus ?? '').trim())
      ? EDUZZ[Number(rawStatus)] || null
      : mapStatus(val(['webhook_event_type', 'event', 'trigger', 'event_type']), rawStatus);
  const amountHit = pick(flat, [
    'charge_amount',
    'purchase.price.value',
    'full_price.value',
    'price.value',
    'trans_value',
    'sale_amount',
    'amount_in_cents',
    'total_cents',
    'amount',
    'total',
    'value',
    'valor',
    'price',
    'product_base_price',
  ]);
  const name = val(['full_name', 'name', 'nome', 'cus_name', 'client_name', 'customer_name', 'buyer_name'], PERSON);
  const email = val(['email', 'cus_email', 'client_email', 'buyer_email', 'customer_email'], PERSON);
  const phone = normalizePhone(
    val(['mobile', 'checkout_phone', 'cellphone', 'cus_cel', 'client_cel', 'client_phone', 'whatsapp', 'celular', 'phone_number', 'phone', 'telefone', 'cus_tel'], PERSON)
  );
  const product = val(['product_name', 'product.name', 'offer_name', 'plan_name', 'produto', 'item_name', 'product.title', 'title']);
  const event = val(['webhook_event_type', 'event', 'trigger', 'event_type']);
  const code = String(val(['tracking_code', 'trans_tracking_code', 'trans_tracking', 'codigo_rastreio', 'cod_rastreio', 'rastreio', 'tracking_number', 'shipping_tracking_code', 'tracking']) || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  const link = val(['checkout_url', 'checkout_link', 'link_checkout', 'url_checkout', 'payment_url', 'payment_link', 'link_pagamento', 'billet_url', 'boleto_url', 'pix_url', 'trans_url']);
  const plan = val(['plan_name', 'plan.name', 'offer_name', 'plano']);
  const trackLink = val(['tracking_url', 'tracking_link', 'link_rastreio', 'url_rastreio', 'rastreio_url', 'shipping_tracking_url', 'trans_tracking_url']);
  const method = val(['payment_method', 'payment.type', 'payment_type', 'trans_paymentmethod', 'trans_payment', 'forma_pagamento', 'method']);
  let externalId = val(['order_id', 'purchase.transaction', 'transaction', 'trans_cod', 'trans_key', 'transaction_id', 'sale_code', 'order_ref', 'order_code', 'code', 'id']);
  if (!externalId) {
    // Carrinho abandonado costuma vir sem número: identifica pelo cliente + produto.
    externalId = 'h_' + crypto.createHash('sha1').update(`${email}|${phone}|${product}|${status}`).digest('hex').slice(0, 16);
  }
  return {
    platform,
    external_id: String(externalId).slice(0, 120),
    status,
    amount_cents: amountHit ? toCents(amountHit[1], amountHit[0], platform) : 0,
    currency: String(val(['currency', 'currency_value', 'moeda']) || 'BRL').slice(0, 3).toUpperCase(),
    product: String(product || '').slice(0, 200),
    customer_name: String(name || '').slice(0, 120),
    customer_email: String(email || '').slice(0, 160).toLowerCase(),
    customer_phone: phone,
    payment_method: String(method || '').slice(0, 40),
    plan: String(plan && plan !== product ? plan : '').slice(0, 120),
    checkout_url: /^https?:\/\//i.test(String(link || '')) ? String(link).slice(0, 600) : '',
    tracking_code: validCode(code) ? code : '',
    tracking_url: /^https?:\/\//i.test(String(trackLink || '')) ? String(trackLink).slice(0, 600) : '',
    gateway_status: String(rawStatus ?? event ?? '').slice(0, 80),
    delivery: deliveryOf(event, rawStatus),
    // Rastreio do anúncio: as plataformas mandam utm_* (às vezes dentro de "tracking"); src/sck viram campanha/conteúdo.
    utm_source: String(val(['utm_source', 'tracking.utm_source']) || '').slice(0, 200),
    utm_medium: String(val(['utm_medium', 'tracking.utm_medium']) || '').slice(0, 200),
    utm_campaign: String(val(['utm_campaign', 'tracking.utm_campaign', 'src']) || '').slice(0, 200),
    utm_content: String(val(['utm_content', 'tracking.utm_content', 'sck']) || '').slice(0, 200),
    utm_term: String(val(['utm_term', 'tracking.utm_term']) || '').slice(0, 200),
  };
}

// ---------- contatos ----------
function phoneVariants(p) {
  const out = new Set([p]);
  // Celulares do Brasil às vezes vêm sem o 9 extra (ou com ele): tenta as duas formas.
  if (p.startsWith('55') && p.length === 13 && p[4] === '9') out.add(p.slice(0, 4) + p.slice(5));
  if (p.startsWith('55') && p.length === 12) out.add(p.slice(0, 4) + '9' + p.slice(4));
  return [...out];
}

export function findOrCreateContact(userId, phone, name) {
  if (!phone) return null;
  const variants = phoneVariants(phone);
  const found = db
    .prepare(`SELECT * FROM contacts WHERE user_id = ? AND is_test = 0 AND phone IN (${variants.map(() => '?').join(',')})`)
    .get(userId, ...variants);
  if (found) {
    if (!found.name && name) db.prepare('UPDATE contacts SET name = ? WHERE id = ?').run(name, found.id);
    return db.prepare('SELECT * FROM contacts WHERE id = ?').get(found.id);
  }
  const { lastInsertRowid } = db.prepare('INSERT INTO contacts (user_id, phone, name) VALUES (?, ?, ?)').run(userId, phone, name || null);
  return db.prepare('SELECT * FROM contacts WHERE id = ?').get(lastInsertRowid);
}

// ---------- pedidos ----------
export function getOrder(userId, id) {
  return db.prepare('SELECT * FROM orders WHERE id = ? AND user_id = ?').get(id, userId);
}

/**
 * Cria ou atualiza o pedido (mesma origem + mesmo número = mesmo pedido).
 * Devolve { order, previous } — previous é o status anterior (null se é novo).
 */
export function upsertOrder(userId, data) {
  const cur = db.prepare('SELECT * FROM orders WHERE user_id = ? AND source = ? AND external_id = ?').get(userId, data.source, data.external_id);
  const status = STATUSES.includes(data.status) ? data.status : cur?.status || 'pending';
  if (cur) {
    // Um pedido pago não volta a "pendente"/"abandonado" por um aviso atrasado.
    const keep = cur.status === 'paid' && (status === 'pending' || status === 'abandoned');
    const next = keep ? cur.status : status;
    db.prepare(
      `UPDATE orders SET status = ?, amount_cents = CASE WHEN ? > 0 THEN ? ELSE amount_cents END,
         product = COALESCE(NULLIF(?, ''), product), customer_name = COALESCE(NULLIF(?, ''), customer_name),
         customer_email = COALESCE(NULLIF(?, ''), customer_email), customer_phone = COALESCE(NULLIF(?, ''), customer_phone),
         payment_method = COALESCE(NULLIF(?, ''), payment_method), contact_id = COALESCE(contact_id, ?),
         plan = COALESCE(NULLIF(?, ''), plan), checkout_url = COALESCE(NULLIF(?, ''), checkout_url),
         webhook_id = COALESCE(webhook_id, ?), updated_at = datetime('now'),
         utm_source = COALESCE(NULLIF(?, ''), utm_source), utm_medium = COALESCE(NULLIF(?, ''), utm_medium),
         utm_campaign = COALESCE(NULLIF(?, ''), utm_campaign), utm_content = COALESCE(NULLIF(?, ''), utm_content),
         utm_term = COALESCE(NULLIF(?, ''), utm_term),
         gateway_status = COALESCE(NULLIF(?, ''), gateway_status), tracking_url = COALESCE(NULLIF(?, ''), tracking_url),
         raw_body = COALESCE(NULLIF(?, ''), raw_body),
         status_changed_at = CASE WHEN status_changed_at IS NULL OR ? != ? THEN datetime('now') ELSE status_changed_at END,
         paid_at = CASE WHEN ? = 'paid' AND paid_at IS NULL THEN datetime('now') ELSE paid_at END
       WHERE id = ?`
    ).run(
      next,
      data.amount_cents || 0,
      data.amount_cents || 0,
      data.product || '',
      data.customer_name || '',
      data.customer_email || '',
      data.customer_phone || '',
      data.payment_method || '',
      data.contact_id || null,
      data.plan || '',
      data.checkout_url || '',
      data.webhook_id || null,
      data.utm_source || '',
      data.utm_medium || '',
      data.utm_campaign || '',
      data.utm_content || '',
      data.utm_term || '',
      data.gateway_status || '',
      data.tracking_url || '',
      data.raw_body || '',
      next,
      cur.status,
      next,
      cur.id
    );
    applyDelivery(cur.id, data);
    const order = getOrder(userId, cur.id);
    publish(userId, 'order', { order });
    return { order, previous: cur.status };
  }
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO orders (user_id, contact_id, webhook_id, source, external_id, status, amount_cents, currency, product,
         customer_name, customer_email, customer_phone, payment_method, plan, checkout_url, utm_source, utm_medium, utm_campaign, utm_content, utm_term,
         gateway_status, tracking_url, raw_body, status_changed_at, paid_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), CASE WHEN ? = 'paid' THEN datetime('now') END)`
    )
    .run(
      userId,
      data.contact_id || null,
      data.webhook_id || null,
      data.source,
      data.external_id,
      status,
      data.amount_cents || 0,
      data.currency || 'BRL',
      data.product || '',
      data.customer_name || '',
      data.customer_email || '',
      data.customer_phone || '',
      data.payment_method || '',
      data.plan || '',
      data.checkout_url || '',
      data.utm_source || '',
      data.utm_medium || '',
      data.utm_campaign || '',
      data.utm_content || '',
      data.utm_term || '',
      data.gateway_status || '',
      data.tracking_url || '',
      data.raw_body || '',
      status
    );
  applyDelivery(lastInsertRowid, data);
  const order = getOrder(userId, lastInsertRowid);
  publish(userId, 'order', { order });
  return { order, previous: null };
}

/**
 * Código de rastreio e etapa da entrega vindos do checkout. Com código, os Correios passam a mover o cartão sozinhos;
 * sem código, a etapa escrita no aviso ("Em trânsito", "Entregue"...) é que move.
 */
function applyDelivery(orderId, data) {
  const o = db.prepare('SELECT tracking_code, tracking_status FROM orders WHERE id = ?').get(orderId);
  if (!o) return;
  if (data.tracking_code && data.tracking_code !== o.tracking_code) {
    db.prepare('DELETE FROM tracking_events WHERE order_id = ?').run(orderId);
    db.prepare("UPDATE orders SET tracking_code = ?, tracking_status = ?, tracking_last = '', tracking_error = NULL, tracking_checked_at = NULL, tracking_added_at = datetime('now') WHERE id = ?")
      .run(data.tracking_code, data.delivery || 'in_transit', orderId);
    stageChanged(orderId);
    if (trackingReady()) checkOrder(db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId), { quiet: true }).catch(() => {});
    return;
  }
  if (data.delivery && DELIVERY.includes(data.delivery) && data.delivery !== o.tracking_status) {
    db.prepare('UPDATE orders SET tracking_status = ? WHERE id = ?').run(data.delivery, orderId);
    stageChanged(orderId);
  }
}

/** Recebe o aviso de um checkout. Com dryRun só mostra o que seria registrado. */
export async function processWebhook(webhook, body, { dryRun = false } = {}) {
  const parsed = parseOrder(body);
  // Formato não reconhecido: usa a plataforma escolhida na tela de Integrações (ex.: Skale).
  if (!parsed.platform && webhook.platform && webhook.platform !== 'webhook') parsed.platform = webhook.platform;
  const notes = [];
  if (!parsed.status) {
    return { ok: false, parsed, summary: 'Não reconheci a situação do pedido (pago, pendente, cancelado...). Nada foi registrado.' };
  }
  const label = `${STATUS_LABEL[parsed.status]}${parsed.product ? ` · ${parsed.product}` : ''}${parsed.amount_cents ? ` · ${(parsed.amount_cents / 100).toFixed(2).replace('.', ',')}` : ''}`;
  if (dryRun) return { ok: true, parsed, summary: `Teste: seria registrado como ${label}.` };

  const contact = findOrCreateContact(webhook.user_id, parsed.customer_phone, parsed.customer_name);
  if (!contact) notes.push('sem telefone do cliente');
  const { order, previous } = upsertOrder(webhook.user_id, {
    ...parsed,
    source: parsed.platform || 'webhook',
    contact_id: contact?.id,
    webhook_id: webhook.id,
    raw_body: JSON.stringify(body ?? {}).slice(0, 20000),
  });

  // Regras do webhook: só quando a situação muda (o checkout pode repetir o mesmo aviso).
  if (contact && order.status !== previous) {
    let rules = {};
    try {
      rules = JSON.parse(webhook.rules || '{}');
    } catch {}
    const rule = rules[order.status] || {};
    const tags = parseTags(rule.tags);
    if (tags.length) {
      addTags(webhook.user_id, contact, tags);
      notes.push(`etiquetas: ${tags.join(', ')}`);
    }
    if (Number(rule.flow_id)) {
      try {
        // Não espera o fluxo terminar: o checkout precisa da resposta rápido.
        startFlow(webhook.user_id, contact.id, Number(rule.flow_id));
        notes.push('automação disparada');
      } catch (e) {
        notes.push(`automação não disparada: ${e.message}`);
      }
    }
  }
  return {
    ok: true,
    parsed,
    order,
    summary: `${previous && previous !== order.status ? `${STATUS_LABEL[previous]} → ` : ''}${label}${notes.length ? ` (${notes.join('; ')})` : ''}`,
  };
}

/** Etiquetas com valor: quando o contato ganha uma delas, conta uma venda. */
export function recordTagSales(userId, contactId, names) {
  if (!contactId || !names?.length) return;
  const contact = db.prepare('SELECT * FROM contacts WHERE id = ? AND user_id = ?').get(contactId, userId);
  if (!contact || contact.is_test) return;
  const log = db.prepare('INSERT INTO contact_tag_log (contact_id, tag) VALUES (?, ?)');
  for (const name of names) log.run(contactId, String(name));
  for (const name of names) {
    const tag = db.prepare('SELECT * FROM tags WHERE user_id = ? AND name = ?').get(userId, name);
    if (!tag?.value_cents) continue;
    upsertOrder(userId, {
      source: 'etiqueta',
      external_id: `tag${tag.id}-c${contactId}-${Date.now()}`,
      status: 'paid',
      amount_cents: tag.value_cents,
      product: tag.name,
      customer_name: contact.name || '',
      customer_phone: contact.phone,
      contact_id: contactId,
    });
  }
}

export { ensureTags };
