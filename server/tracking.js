// Rastreio de encomendas dos Correios nos pedidos: guarda cada movimentação, atualiza a situação da entrega sozinho
// e avisa o lojista a cada novidade.
// Serviço principal: 17TRACK (rastreia qualquer código, sem contrato com os Correios; 1 crédito por código novo).
// Opcional: API oficial dos Correios, que hoje só rastreia objetos postados pelo próprio contrato.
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
  add('received_at TEXT'); // entregue e o dono confirmou que recebeu o pagamento (botão "Já recebi")
}

/** Pedidos que chegaram na casa do cliente e ainda não foram pagos (pagamento na entrega / After Pay): é hora de cobrar. */
export const TO_CHARGE = "o.tracking_status = 'delivered' AND o.received_at IS NULL AND o.status = 'pending'";

/** Aviso de todo dia: clientes que já receberam a encomenda e ainda não pagaram. Fechar esconde só até amanhã. */
export function chargeAlerts(userId) {
  const rows = db.prepare(`SELECT o.id, o.customer_name, o.customer_phone, o.amount_cents FROM orders o WHERE o.user_id = ? AND ${TO_CHARGE} ORDER BY o.updated_at`).all(userId);
  if (!rows.length) return [];
  const day = new Date().toISOString().slice(0, 10);
  const total = rows.reduce((a, r) => a + (r.amount_cents || 0), 0);
  const money = (c) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const who = rows.slice(0, 3).map((r) => r.customer_name || r.customer_phone || 'cliente').join(', ') + (rows.length > 3 ? ` e mais ${rows.length - 3}` : '');
  return [{
    id: `cobrar-${day}-${rows.length}`, level: 'warn', icon: 'money', action: 'Ver quem cobrar', href: rows.length === 1 ? `/app/pedidos?pedido=${rows[0].id}` : '/app/pedidos',
    text: `${rows.length === 1 ? 'Um cliente já recebeu a encomenda' : `${rows.length} clientes já receberam a encomenda`} e falta receber o pagamento${total ? ` (${money(total)})` : ''}: ${who}. Cobre hoje e clique em "Já recebi" no pedido.`,
  }];
}

// Quem quer saber quando a etapa da entrega muda (mensagens automáticas ao cliente, em orderNotify.js).
let stageHook = null;
export const setStageHook = (fn) => (stageHook = fn);
// Movimentação nova do rastreio (para avisar o administrador no WhatsApp).
let moveHook = null;
export const setMoveHook = (fn) => (moveHook = fn);
export const stageChanged = (orderId) => {
  try {
    stageHook?.(orderId);
  } catch {}
};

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
const t17Key = () => get('track17_key') || process.env.TRACK17_KEY || '';
const provider = () => (t17Key() ? '17track' : cred().key ? 'correios' : '');
const FAKE = () => !provider() && process.env.WA_FAKE === '1';
export const trackingReady = () => !!provider() || FAKE();
export async function correiosInfo() {
  const c = cred();
  const k = t17Key();
  let quota = null;
  if (k) quota = await t17('/getquota', []).then((j) => j.data || null).catch((e) => ({ error: e.message }));
  return {
    ready: !!provider(), provider: provider(), fake: FAKE(),
    track17: !!k, track17_hint: k ? `••••${k.slice(-4)}` : '', track17_env: !get('track17_key') && !!process.env.TRACK17_KEY, quota,
    correios: !!c.key, user: c.user, card: c.card ? `••••${c.card.slice(-4)}` : '', from_env: !get('correios_key') && !!process.env.CORREIOS_KEY,
  };
}

// ---------- 17TRACK ----------
const T17 = process.env.TRACK17_API || 'https://api.17track.net/track/v2.4';
const T17_ERR = { '-18019908': 'acabaram os créditos de rastreio da plataforma no 17TRACK', '-18019907': 'o limite diário de rastreios do 17TRACK foi atingido',
  '-18019903': 'o 17TRACK não reconheceu de qual transportadora é esse código', '-18010012': 'o formato do código não foi aceito' };
async function t17(path, body, key = t17Key()) {
  let r;
  try {
    r = await fetch(T17 + path, { method: 'POST', headers: { '17token': key, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
  } catch {
    throw fail(422, 'Não consegui falar com o serviço de rastreio agora. Tente de novo em instantes.');
  }
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 || j.code === -18010001 || j.code === -18010002) throw fail(400, 'A chave do 17TRACK não foi aceita. Confira em Administração › Ajustes.');
  if (r.status === 429) throw fail(422, 'O serviço de rastreio está ocupado. Tento de novo na próxima conferência.');
  if (!r.ok || (j.code && j.code !== 0)) throw fail(422, `O 17TRACK recusou: ${j.data?.errors?.[0]?.message || j.message || `erro ${r.status}`}`);
  return j;
}
// Situação da 17TRACK → situação da entrega no Zayed AI
const T17_STATUS = { InfoReceived: 'posted', InTransit: 'in_transit', OutForDelivery: 'out_for_delivery', AvailableForPickup: 'pickup', Delivered: 'delivered', DeliveryFailure: 'issue', Exception: 'issue', Expired: 'issue' };
function t17StatusOf(sub, fallbackText) {
  if (/^Exception_Return/.test(sub || '')) return 'returned';
  const main = String(sub || '').split('_')[0];
  return T17_STATUS[main] || statusOf({ descricao: fallbackText });
}
async function t17Events(code) {
  // Cadastra o código (só o primeiro cadastro gasta crédito; repetir não cobra de novo).
  const reg = await t17('/register', [{ number: code }]);
  const rej = reg.data?.rejected?.[0]?.error;
  if (rej && rej.code !== -18019901) throw fail(422, `Rastreio: ${T17_ERR[String(rej.code)] || rej.message}.`);
  const j = await t17('/gettrackinfo', [{ number: code }]);
  const item = j.data?.accepted?.[0];
  const info = item?.track_info;
  if (!info) {
    const e = j.data?.rejected?.[0]?.error;
    if (!e || e.code === -18019909) return { events: [], waiting: true }; // ainda sem informação: tenta de novo depois
    throw fail(422, `Rastreio: ${T17_ERR[String(e.code)] || e.message}.`);
  }
  const list = (info.tracking?.providers || []).flatMap((p) => p.events || []);
  return {
    status: info.latest_status?.status === 'NotFound' ? null : t17StatusOf(info.latest_status?.sub_status || info.latest_status?.status, info.latest_event?.description),
    events: list.map((e) => ({
      descricao: e.description || e.description_translation?.description || '',
      detalhe: '',
      place: e.location || [e.address?.city, e.address?.state].filter(Boolean).join('/') || '',
      at: String(e.time_iso || e.time_utc || '').replace('T', ' ').slice(0, 19),
      status: t17StatusOf(e.sub_status, e.description),
    })).filter((e) => e.at && e.descricao),
  };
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
  if (provider() === '17track') return (await t17Events(code)).events;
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
    const st = e.status || statusOf(e);
    const seen = quiet || (first && i < sorted.length - 1) ? 1 : 0;
    const r = ins.run(order.id, order.user_id, code, st, e.descricao, e.detalhe || '', e.place || '', e.at, seen);
    if (r.changes) fresh.push({ id: Number(r.lastInsertRowid), status: st, description: e.descricao, detail: e.detalhe, place: e.place, happened_at: e.at, seen });
  });
  const last = sorted[sorted.length - 1];
  const before = db.prepare('SELECT tracking_status FROM orders WHERE id = ?').get(order.id)?.tracking_status;
  db.prepare(`UPDATE orders SET tracking_checked_at = datetime('now'), tracking_error = NULL,
      tracking_status = COALESCE(?, tracking_status), tracking_last = COALESCE(?, tracking_last), updated_at = CASE WHEN ? > 0 THEN datetime('now') ELSE updated_at END WHERE id = ?`)
    .run(last ? last.status || statusOf(last) : null, last ? [last.descricao, last.place].filter(Boolean).join(' · ') : null, fresh.length, order.id);
  if (last && (last.status || statusOf(last)) !== before) stageChanged(order.id);
  if (fresh.length) {
    const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(order.id);
    const latest = fresh[fresh.length - 1];
    if (!latest.seen) {
      try {
        moveHook?.(o.id, latest);
      } catch {}
    }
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

/** Liga ou desliga o 17TRACK (a chave é testada consultando o saldo de créditos). */
export async function setTrack17(b) {
  if (b.remove) return db.prepare("DELETE FROM platform WHERE key = 'track17_key'").run();
  const key = String(b.key || '').trim().slice(0, 200);
  if (key.length < 10) throw fail(400, 'Cole a chave da API do 17TRACK (no painel deles, em Settings).');
  await t17('/getquota', [], key);
  set('track17_key', key);
}
/** O código saiu do pedido: para de acompanhar no 17TRACK (não devolve o crédito). */
export function forgetCode(code) {
  if (provider() === '17track' && code) t17('/stoptrack', [{ number: code }]).catch(() => {});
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
