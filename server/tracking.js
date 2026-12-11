// Rastreio de encomendas dos Correios nos pedidos: consulta a API oficial (SRO Rastro), guarda cada movimentação,
// atualiza a situação da entrega sozinho e avisa o lojista a cada novidade.
import { db } from './db.js';
import { publish } from './events.js';

db.exec(`CREATE TABLE IF NOT EXISTS tracking_events (
  id          INTEGER PRIMARY KEY,
  order_id    INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL,
  code        TEXT NOT NULL,
  status      TEXT NOT NULL,
  description TEXT NOT NULL,
  detail      TEXT NOT NULL DEFAULT '',
  place       TEXT NOT NULL DEFAULT '',
  happened_at TEXT NOT NULL,
  seen        INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (order_id, happened_at, description)
)`);
db.exec('CREATE INDEX IF NOT EXISTS tracking_events_user ON tracking_events(user_id, seen)');
{
  const cols = db.prepare('PRAGMA table_info(orders)').all().map((c) => c.name);
  const add = (def) => !cols.includes(def.split(' ')[0]) && db.exec(`ALTER TABLE orders ADD COLUMN ${def}`);
  add("tracking_code TEXT NOT NULL DEFAULT ''");
  add("tracking_status TEXT NOT NULL DEFAULT ''"); // posted | in_transit | out_for_delivery | pickup | delivered | issue | returned
  add("tracking_last TEXT NOT NULL DEFAULT ''");
  add('tracking_checked_at TEXT');
  add('tracking_added_at TEXT');
  add('tracking_error TEXT');
}

export const TRACK_LABEL = {
  posted: 'Postado', in_transit: 'Em trânsito', out_for_delivery: 'Saiu para entrega', pickup: 'Aguardando retirada',
  delivered: 'Entregue', issue: 'Problema na entrega', returned: 'Devolvido',
};
export const validCode = (c) => /^[A-Z]{2}\d{9}[A-Z]{2}$/.test(c);
const fail = (status, message) => Object.assign(new Error(message), { status });

// ---------- credenciais (guardadas fora das configurações que vão para a tela) ----------
const get = (k) => db.prepare('SELECT value FROM platform WHERE key = ?').get(k)?.value || '';
const set = (k, v) => db.prepare('INSERT OR REPLACE INTO platform (key, value) VALUES (?, ?)').run(k, String(v));
const cred = () => ({
  user: get('correios_user') || process.env.CORREIOS_USER || '',
  key: get('correios_key') || process.env.CORREIOS_KEY || '',
  card: get('correios_card') || process.env.CORREIOS_CARD || '',
});
const FAKE = () => !cred().key && process.env.WA_FAKE === '1';
export const trackingReady = () => !!cred().key || FAKE();
export function correiosInfo() {
  const c = cred();
  return { ready: !!c.key, fake: FAKE(), user: c.user, card: c.card ? `••••${c.card.slice(-4)}` : '', from_env: !get('correios_key') && !!process.env.CORREIOS_KEY };
}

// ---------- API dos Correios ----------
const API = 'https://api.correios.com.br';
let token = { value: '', until: 0 };
async function getToken(c = cred(), force = false) {
  if (!force && token.value && Date.now() < token.until) return token.value;
  const auth = Buffer.from(`${c.user}:${c.key}`).toString('base64');
  const withCard = !!c.card;
  let r;
  try {
    r = await fetch(`${API}/token/v1/autentica${withCard ? '/cartaopostagem' : ''}`, {
      method: 'POST',
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: withCard ? JSON.stringify({ numero: c.card }) : undefined,
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw fail(422, 'Não consegui falar com os Correios agora. Tente de novo em instantes.');
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.token) {
    const msg = j.msgs?.[0] || j.mensagem || j.message || `erro ${r.status}`;
    throw fail(r.status === 401 || r.status === 403 ? 400 : 422, `Os Correios recusaram o acesso: ${msg}. Confira usuário, código de acesso e cartão de postagem em Administração › Ajustes.`);
  }
  const exp = j.expiraEm ? Date.parse(j.expiraEm) : Date.now() + 3600000;
  token = { value: j.token, until: (Number.isNaN(exp) ? Date.now() + 3600000 : exp) - 120000 };
  return token.value;
}
/** Situação da entrega a partir de cada movimentação dos Correios. */
function statusOf(e) {
  const d = `${e.descricao || ''} ${e.detalhe || ''}`.toLowerCase();
  if (/entregue ao destinat/.test(d)) return 'delivered';
  if (/devolvid|devolução ao remetente|em devolução/.test(d)) return 'returned';
  if (/saiu para entrega/.test(d)) return 'out_for_delivery';
  if (/aguardando retirada|disponível para retirada|retirar/.test(d)) return 'pickup';
  if (/não entregue|ausente|endereço incorreto|endereço insuficiente|recusad|extraviad|roubad|fiscaliza|aguardando pagamento|pagamento pendente|não procurado|atraso/.test(d)) return 'issue';
  if (/postado|coletado/.test(d)) return 'posted';
  return 'in_transit';
}
const placeOf = (u) => {
  const a = u?.endereco || {};
  return [a.cidade, a.uf].filter(Boolean).join('/') || u?.nome || '';
};

// Modo de teste: cada consulta revela mais uma etapa da entrega.
const FAKE_STEPS = [
  ['Objeto postado', '', 'São Paulo/SP'],
  ['Objeto em transferência - por favor aguarde', 'de Unidade de Tratamento em São Paulo/SP para Unidade de Tratamento em Salvador/BA', 'São Paulo/SP'],
  ['Objeto saiu para entrega ao destinatário', '', 'Salvador/BA'],
  ['Objeto entregue ao destinatário', '', 'Salvador/BA'],
];
async function fetchEvents(code, order) {
  if (FAKE()) {
    if (code.startsWith('XX')) throw fail(404, 'Os Correios não encontraram esse código. Confira se foi digitado certo.');
    const have = db.prepare('SELECT COUNT(*) AS n FROM tracking_events WHERE order_id = ?').get(order.id).n;
    return FAKE_STEPS.slice(0, Math.min(FAKE_STEPS.length, have + 1)).map(([descricao, detalhe, place], i) => ({
      descricao, detalhe, place, at: new Date(Date.UTC(2026, 0, 1) + i * 86400000).toISOString().slice(0, 19).replace('T', ' '),
    }));
  }
  const c = cred();
  if (!c.key) throw fail(409, 'O rastreio dos Correios ainda não foi ativado nesta plataforma. Fale com o suporte.');
  const call = async (force) => fetch(`${API}/srorastro/v1/objetos/${encodeURIComponent(code)}?resultado=T`, {
    headers: { Authorization: `Bearer ${await getToken(c, force)}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(20000),
  });
  let r;
  try {
    r = await call(false);
    if (r.status === 401) r = await call(true);
  } catch (e) {
    if (e.status) throw e;
    throw fail(422, 'Não consegui falar com os Correios agora. Tente de novo em instantes.');
  }
  const j = await r.json().catch(() => ({}));
  const obj = j.objetos?.[0];
  if (!r.ok && !obj) throw fail(422, `Os Correios não responderam a consulta (erro ${r.status}).`);
  if (obj?.mensagem && !obj.eventos?.length) {
    if (/SRO-0(19|20)|inválid|não encontrad/i.test(obj.mensagem)) throw fail(404, 'Os Correios ainda não encontraram esse código. Ele aparece depois da postagem; confira se foi digitado certo.');
    throw fail(422, `Correios: ${obj.mensagem}`);
  }
  return (obj?.eventos || []).map((e) => ({
    descricao: e.descricao || '',
    detalhe: e.detalhe || (e.unidadeDestino ? `para ${placeOf(e.unidadeDestino)}` : ''),
    place: placeOf(e.unidade),
    at: String(e.dtHrCriado || '').replace('T', ' ').slice(0, 19),
  }));
}

/** Consulta o código do pedido e grava as movimentações novas. Devolve quantas eram novas. */
export async function checkOrder(order, { quiet = false } = {}) {
  const code = order.tracking_code;
  if (!code) return 0;
  let events;
  try {
    events = await fetchEvents(code, order);
  } catch (e) {
    db.prepare("UPDATE orders SET tracking_checked_at = datetime('now'), tracking_error = ? WHERE id = ?").run(e.message, order.id);
    throw e;
  }
  const ins = db.prepare(`INSERT OR IGNORE INTO tracking_events (order_id, user_id, code, status, description, detail, place, happened_at, seen)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const fresh = [];
  // Na primeira consulta, as movimentações antigas entram já vistas (avisa só a mais recente).
  const first = !db.prepare('SELECT 1 FROM tracking_events WHERE order_id = ?').get(order.id);
  const sorted = [...events].sort((a, b) => a.at.localeCompare(b.at));
  sorted.forEach((e, i) => {
    const st = statusOf(e);
    const seen = quiet || (first && i < sorted.length - 1) ? 1 : 0;
    const r = ins.run(order.id, order.user_id, code, st, e.descricao, e.detalhe || '', e.place || '', e.at, seen);
    if (r.changes) fresh.push({ id: Number(r.lastInsertRowid), status: st, description: e.descricao, detail: e.detalhe, place: e.place, happened_at: e.at, seen });
  });
  const last = sorted[sorted.length - 1];
  db.prepare(`UPDATE orders SET tracking_checked_at = datetime('now'), tracking_error = NULL,
      tracking_status = COALESCE(?, tracking_status), tracking_last = COALESCE(?, tracking_last), updated_at = CASE WHEN ? > 0 THEN datetime('now') ELSE updated_at END WHERE id = ?`)
    .run(last ? statusOf(last) : null, last ? [last.descricao, last.place].filter(Boolean).join(' · ') : null, fresh.length, order.id);
  if (fresh.length) {
    const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(order.id);
    const latest = fresh[fresh.length - 1];
    publish(order.user_id, 'tracking', { order_id: o.id, code, status: o.tracking_status, label: TRACK_LABEL[o.tracking_status], event: latest, notify: !latest.seen,
      customer: o.customer_name || o.customer_phone || 'Cliente' });
    publish(order.user_id, 'order', { order: { id: o.id, tracking_status: o.tracking_status, tracking_last: o.tracking_last, tracking_code: o.tracking_code, updated_at: o.updated_at } });
  }
  return fresh.length;
}

export const eventsOf = (orderId) =>
  db.prepare('SELECT id, status, description, detail, place, happened_at, seen FROM tracking_events WHERE order_id = ? ORDER BY happened_at DESC, id DESC').all(orderId);

/** Avisos do topo: a movimentação mais recente ainda não vista de cada pedido. */
export function trackingAlerts(userId) {
  const rows = db.prepare(`SELECT e.*, o.customer_name, o.customer_phone, o.product FROM tracking_events e JOIN orders o ON o.id = e.order_id
    WHERE e.user_id = ? AND e.seen = 0 ORDER BY e.happened_at DESC, e.id DESC`).all(userId);
  const byOrder = new Map();
  for (const r of rows) (byOrder.get(r.order_id) || byOrder.set(r.order_id, []).get(r.order_id)).push(r);
  return [...byOrder.values()].slice(0, 5).map((list) => {
    const e = list[0];
    const who = e.customer_name || e.customer_phone || 'cliente';
    return {
      id: `trk-${e.id}`, level: e.status === 'issue' ? 'warn' : 'info', icon: 'bag', action: 'Ver pedido', href: `/app/pedidos?pedido=${e.order_id}`,
      text: `Entrega de ${who} (${e.code}): ${TRACK_LABEL[e.status]} — ${e.description}${e.place ? ` · ${e.place}` : ''}.`,
      dismiss: { path: '/tracking/seen', body: { order_id: e.order_id } },
    };
  });
}
export function markSeen(userId, orderId) {
  db.prepare('UPDATE tracking_events SET seen = 1 WHERE user_id = ? AND order_id = ? AND seen = 0').run(userId, orderId);
}

export function setCredentials(b) {
  const user = String(b.user ?? '').trim().slice(0, 100);
  const key = String(b.key ?? '').trim().slice(0, 300);
  const card = String(b.card ?? '').replace(/\D/g, '').slice(0, 20);
  if (b.remove) {
    for (const k of ['correios_user', 'correios_key', 'correios_card']) db.prepare('DELETE FROM platform WHERE key = ?').run(k);
    token = { value: '', until: 0 };
    return;
  }
  if (!user || !key) throw fail(400, 'Informe o usuário do Meu Correios e o código de acesso à API.');
  set('correios_user', user);
  set('correios_key', key);
  set('correios_card', card);
  token = { value: '', until: 0 };
}
export async function testCredentials() {
  if (FAKE()) return true;
  await getToken(cred(), true);
  return true;
}

// ---------- conferência automática ----------
// A cada 20 minutos, consulta os pedidos que ainda não terminaram (no máximo 1 vez por hora cada um).
const EVERY = Number(process.env.TRACKING_EVERY_MIN || 20) * 60000;
const GAP_MIN = Number(process.env.TRACKING_GAP_MIN || 60);
let running = false;
export async function pollTracking() {
  if (running || !trackingReady()) return;
  running = true;
  try {
    const due = db.prepare(`SELECT * FROM orders WHERE tracking_code != '' AND tracking_status NOT IN ('delivered', 'returned')
        AND (tracking_added_at IS NULL OR tracking_added_at > datetime('now', '-90 days'))
        AND (tracking_checked_at IS NULL OR tracking_checked_at < datetime('now', ?)) ORDER BY tracking_checked_at LIMIT 60`).all(`-${GAP_MIN} minutes`);
    for (const o of due) {
      await checkOrder(o).catch(() => {});
      await new Promise((r) => setTimeout(r, 1500)); // sem pressa: não sobrecarrega a API dos Correios
    }
  } finally {
    running = false;
  }
}
export function startTracking() {
  setTimeout(() => pollTracking().catch(() => {}), 30000).unref();
  setInterval(() => pollTracking().catch(() => {}), EVERY).unref();
}
