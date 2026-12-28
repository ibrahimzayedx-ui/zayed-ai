// Planos, tokens de voz e pagamentos (Pix pelo Mercado Pago).
//
// - Cada conta tem um plano com validade (plan_until). Sem plano ativo, o robô não responde e a voz fica travada.
// - Tokens: 1 token = 1 caractere transformado em áudio. Clonar uma voz custa um valor fixo.
//   plan_tokens vêm com o plano e são renovados a cada pagamento; extra_tokens (pacotes) não expiram,
//   mas só podem ser usados com um plano ativo. Gasta primeiro os do plano.
// - O administrador da plataforma (a primeira conta criada, ou SUPER_ADMIN_EMAILS) tem tudo liberado
//   e cria os planos e pacotes. Ele também pode liberar uma conta (unlimited) ou dar dias e tokens.
import { Router } from 'express';
import crypto from 'node:crypto';
import { db } from './db.js';
import { localAi } from './aiLocal.js';

const fail = (status, message) => Object.assign(new Error(message), { status });
const wrap = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (!err.status) console.error('[cobrança]', err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Erro interno. Tente novamente.' });
  }
};

// ---------- banco ----------
function addColumn(table, def) {
  const name = def.split(' ')[0];
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (cols.includes(name)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${def}`);
  return true;
}

db.exec(`
  CREATE TABLE IF NOT EXISTS platform (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS plans (
    id              INTEGER PRIMARY KEY,
    name            TEXT NOT NULL,
    description     TEXT NOT NULL DEFAULT '',
    price_cents     INTEGER NOT NULL,
    days            INTEGER NOT NULL DEFAULT 30,
    max_connections INTEGER NOT NULL DEFAULT 1,
    max_members     INTEGER NOT NULL DEFAULT 1,
    voice           INTEGER NOT NULL DEFAULT 0,
    max_voices      INTEGER NOT NULL DEFAULT 0,
    monthly_tokens  INTEGER NOT NULL DEFAULT 0,
    featured        INTEGER NOT NULL DEFAULT 0,
    active          INTEGER NOT NULL DEFAULT 1,
    position        INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS token_packs (
    id          INTEGER PRIMARY KEY,
    tokens      INTEGER NOT NULL,
    price_cents INTEGER NOT NULL,
    featured    INTEGER NOT NULL DEFAULT 0,
    active      INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE IF NOT EXISTS token_ledger (
    id         INTEGER PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    delta      INTEGER NOT NULL,
    kind       TEXT NOT NULL,
    note       TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS token_ledger_user ON token_ledger(user_id, id);
  CREATE TABLE IF NOT EXISTS payments (
    id           INTEGER PRIMARY KEY,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind         TEXT NOT NULL,
    item_id      INTEGER NOT NULL,
    description  TEXT NOT NULL,
    amount_cents INTEGER NOT NULL,
    status       TEXT NOT NULL DEFAULT 'pending',
    provider     TEXT NOT NULL,
    provider_id  TEXT,
    pix_code     TEXT,
    pix_qr       TEXT,
    payer        TEXT NOT NULL DEFAULT '{}',
    expires_at   TEXT,
    paid_at      TEXT,
    created_at   TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS payments_user ON payments(user_id, id);
`);
addColumn('users', 'plan_id INTEGER');
const newPlanCols = addColumn('users', 'plan_until TEXT');
addColumn('users', 'plan_tokens INTEGER NOT NULL DEFAULT 0');
addColumn('users', 'extra_tokens INTEGER NOT NULL DEFAULT 0');
addColumn('users', 'unlimited INTEGER NOT NULL DEFAULT 0');
addColumn('users', 'on_trial INTEGER NOT NULL DEFAULT 0');
addColumn('users', 'platform_admin INTEGER NOT NULL DEFAULT 0'); // administrador da plataforma (acesso total)
addColumn('users', 'extra_numbers INTEGER NOT NULL DEFAULT 0');
addColumn('users', "numbers_offer TEXT NOT NULL DEFAULT ''"); // aumento de números criado pelo administrador, esperando o cliente pagar
addColumn('plans', "blocked TEXT NOT NULL DEFAULT ''"); // funções que o plano NÃO libera (flows,tags,audio,image,file) // números de WhatsApp comprados além dos do plano
addColumn('plans', "features TEXT NOT NULL DEFAULT ''"); // funções mostradas no card, uma por linha
const annualNew = addColumn('plans', 'annual_price_cents INTEGER NOT NULL DEFAULT 0'); // preço do plano anual (0 = sem opção anual)

// Planos e pacotes de exemplo (o administrador muda tudo pelo painel).
if (!db.prepare('SELECT 1 FROM plans LIMIT 1').get()) {
  const ins = db.prepare(`INSERT INTO plans (name, description, price_cents, max_connections, max_members, voice, max_voices, monthly_tokens, featured, position)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  ins.run('Essencial', 'Para começar a automatizar um número.', 9700, 1, 2, 0, 0, 0, 0, 1);
  ins.run('Profissional', 'Mais números, equipe maior e áudios com voz clonada.', 19700, 3, 5, 1, 2, 10000, 1, 2);
  ins.run('Escala', 'Para operações com vários números e muitos atendentes.', 39700, 10, 15, 1, 5, 30000, 0, 3);
}
// Uma vez só: o Essencial deixa de incluir o Atendente com IA (só do Plus para cima). O administrador pode mudar depois.
db.exec('CREATE TABLE IF NOT EXISTS app_migrations (name TEXT PRIMARY KEY, at TEXT NOT NULL DEFAULT (datetime(\'now\')))');
if (!db.prepare("SELECT 1 FROM app_migrations WHERE name = 'essencial_sem_ia'").get()) {
  for (const p of db.prepare("SELECT id, blocked FROM plans WHERE lower(name) LIKE 'essencial%'").all()) {
    const off = String(p.blocked || '').split(',').filter(Boolean);
    if (!off.includes('ai_agent')) db.prepare('UPDATE plans SET blocked = ? WHERE id = ?').run([...off, 'ai_agent'].join(','), p.id);
  }
  db.prepare("INSERT INTO app_migrations (name) VALUES ('essencial_sem_ia')").run();
}
// Uma vez só: o Funil de vendas pronto é só do plano Escala. O administrador pode liberar em outros pelo painel.
if (!db.prepare("SELECT 1 FROM app_migrations WHERE name = 'funil_so_escala'").get()) {
  for (const p of db.prepare("SELECT id, blocked FROM plans WHERE lower(name) NOT LIKE 'escala%'").all()) {
    const off = String(p.blocked || '').split(',').filter(Boolean);
    if (!off.includes('sales_funnel')) db.prepare('UPDATE plans SET blocked = ? WHERE id = ?').run([...off, 'sales_funnel'].join(','), p.id);
  }
  db.prepare("INSERT INTO app_migrations (name) VALUES ('funil_so_escala')").run();
}
// Plano anual começa com 2 meses grátis (10x o mensal); o administrador muda pelo painel.
if (annualNew) db.exec('UPDATE plans SET annual_price_cents = price_cents * 10 WHERE days = 30');
const PACKS = [[10000, 1666, 0], [25000, 4166, 0], [50000, 8332, 0], [100000, 16663, 1], [150000, 24995, 0], [200000, 33330, 0],
  [300000, 49990, 0], [500000, 84990, 0], [1000000, 119990, 0]];
const OLD_PACKS = '10000:1990,25000:4490,50000:8490,100000:15990,150000:22990,200000:28990';
{
  const cur = db.prepare('SELECT tokens, price_cents FROM token_packs ORDER BY tokens').all();
  // Banco novo, ou ainda com os pacotes antigos de fábrica: usa a tabela atual. Pacotes mudados pelo administrador ficam.
  if (!cur.length || cur.map((r) => `${r.tokens}:${r.price_cents}`).join(',') === OLD_PACKS) {
    db.exec('DELETE FROM token_packs');
    const ins = db.prepare('INSERT INTO token_packs (tokens, price_cents, featured) VALUES (?, ?, ?)');
    PACKS.forEach((p) => ins.run(...p));
  }
}

// ---------- Atendente IA: adicional pago à parte ----------
// Cada crédito = uma resposta da IA para um cliente (aprender com 100 mensagens também gasta créditos).
// ai_ledger guarda também o custo real de cada uso (usd), que só o administrador da plataforma vê.
db.exec(`
  CREATE TABLE IF NOT EXISTS ai_packs (
    id          INTEGER PRIMARY KEY,
    credits     INTEGER NOT NULL,
    price_cents INTEGER NOT NULL,
    featured    INTEGER NOT NULL DEFAULT 0,
    active      INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE IF NOT EXISTS ai_ledger (
    id         INTEGER PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    delta      INTEGER NOT NULL,
    kind       TEXT NOT NULL,
    note       TEXT NOT NULL DEFAULT '',
    usd        REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS ai_ledger_user ON ai_ledger(user_id, id);
`);
addColumn('users', 'ai_credits INTEGER NOT NULL DEFAULT 0');
// Teste grátis do Atendente IA: quando recebeu os créditos de teste e quantas mensagens a IA já leu no teste.
addColumn('users', "ai_trial_at TEXT NOT NULL DEFAULT ''");
addColumn('users', 'ai_trial_read INTEGER NOT NULL DEFAULT 0');
// Conversas que a IA já leu no teste (o teste conta conversas, não mensagens).
addColumn('users', 'ai_trial_convs INTEGER NOT NULL DEFAULT 0');
// Números de WhatsApp que já usaram o teste grátis da IA: o mesmo número em outra conta não ganha de novo.
db.exec(`CREATE TABLE IF NOT EXISTS ai_trial_phones (phone TEXT PRIMARY KEY, user_id INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))`);
if (!db.prepare('SELECT 1 FROM ai_packs LIMIT 1').get()) {
  const ins = db.prepare('INSERT INTO ai_packs (credits, price_cents, featured) VALUES (?, ?, ?)');
  [[200, 6990, 0], [600, 17990, 1], [1500, 39990, 0]].forEach((p) => ins.run(...p));
}

// ---------- configurações da plataforma ----------
const PLATFORM_DEFAULTS = { trial_hours: 48, trial_plan_id: 2, trial_tokens: 1000, clone_cost: 2000, eleven_key: '', extra_number_cents: 3000, minimax_key: '', clone_provider: 'eleven',
  // Custos reais da voz (em R$) e margem: com o preço automático, pacotes e clonagem são calculados a partir deles.
  cost_eleven_1k: 0, cost_minimax_1k: 0, cost_minimax_clone: 0, cost_zayedvoz_1k: 0.06, zayedvoz_url: '', zayedvoz_key: '', zayedvoz_coupon: '', margin_pct: 40, auto_price: 0,
  // Saldo da MiniMax informado na última recarga (o sistema desconta o uso a partir daí) e limites dos avisos.
  minimax_balance: 0, minimax_balance_at: '', minimax_low: 20, eleven_low_pct: 10,
  // Programa de parceiros: % de comissão sobre a primeira assinatura paga do indicado.
  aff_pct: 20,
  // Atendente com IA (Claude): chave da Anthropic e quanto cada uso desconta do saldo de tokens da conta.
  // Os créditos são vendidos à parte (pacotes do Atendente IA); o custo real em dólar fica só para o administrador.
  anthropic_key: '', ai_reply_cost: 1, ai_learn_cost: 1, ai_usd_brl: 5.5,
  // Teste grátis do Atendente IA: créditos dados uma vez por conta (0 = sem teste), quantas conversas a IA lê no teste
  // (as mais recentes) e até quantas mensagens de cada uma.
  ai_trial_credits: 20, ai_trial_chats: 5, ai_trial_per_chat: 40,
  // Saldo da Anthropic (US$) informado na última recarga; o sistema desconta o custo real de cada uso. E o limite do aviso.
  anthropic_balance: 0, anthropic_balance_at: '', anthropic_balance_from: 0, anthropic_low: 2,
  // Máximo de mensagens que a IA lê de uma vez ao aprender (as mais recentes). 0 = sem limite.
  ai_learn_max: 1000 };

/** Preço de cada token (R$) com a margem, pelo custo do serviço mais caro (assim a margem vale nos dois). */
export function tokenPrice(p = platform()) {
  const cost = Math.max(p.cost_eleven_1k, p.cost_minimax_1k) / 1000;
  return Math.round(cost * (1 + p.margin_pct / 100) * 1e8) / 1e8;
}
/** Recalcula os pacotes de tokens e o custo da clonagem com a margem. Devolve o que mudou. */
export function applyAutoPrice() {
  const p = platform();
  const tp = tokenPrice(p);
  if (!tp) return null;
  const packs = db.prepare('SELECT id, tokens FROM token_packs').all();
  const up = db.prepare('UPDATE token_packs SET price_cents = ? WHERE id = ?');
  for (const k of packs) up.run(Math.max(100, Math.ceil(Math.round(k.tokens * tp * 1e6) / 1e4)), k.id);
  const clone = p.cost_minimax_clone > 0 ? Math.ceil(Math.round(((p.cost_minimax_clone * (1 + p.margin_pct / 100)) / tp) * 1e4) / 1e4) : p.clone_cost;
  setPlatform('clone_cost', clone);
  return { token_price: tp, packs: packs.length, clone_cost: clone };
}
// IA liberada para venda só quando a chave da Anthropic estiver configurada (até lá: fase de teste).
const aiReady = () => localAi() || !!(platform().anthropic_key || process.env.ANTHROPIC_API_KEY);

export function platform() {
  const out = { ...PLATFORM_DEFAULTS };
  for (const r of db.prepare('SELECT key, value FROM platform').all()) {
    if (r.key in out) out[r.key] = typeof PLATFORM_DEFAULTS[r.key] === 'number' ? Number(r.value) : r.value;
  }
  return out;
}
// ---------- Zayed Voz: os pacotes de tokens e os tokens vendidos aqui ----------
const zvConn = () => {
  const p = platform();
  return { url: String(p.zayedvoz_url || process.env.ZAYEDVOZ_URL || '').replace(/\/+$/, ''), key: p.zayedvoz_key || process.env.ZAYEDVOZ_API_KEY || '' };
};
/** Endereço de uma rota do Zayed Voz (com a ponte PHP, a rota vai no ?p=). */
export function zvTarget(url, p) {
  const i = url.indexOf('?p=');
  return i < 0 ? url + p : url.slice(0, i + 3) + encodeURIComponent(url.slice(i + 3) + p);
}
async function zvApi(p, body) {
  const { url, key } = zvConn();
  if (!url || !key) throw fail(409, 'O Zayed Voz não está ligado nesta plataforma.');
  const r = await fetch(zvTarget(url, p), {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${key}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw fail(422, `O Zayed Voz recusou: ${j.error || `erro ${r.status}`}`);
  return j;
}
let zvPackCache = { at: 0, packs: null };
/** Pacotes à venda no Zayed Voz (mesmos tokens e preço). null = Zayed Voz desligado ou fora do ar (usa os pacotes daqui). */
async function zvPacks() {
  const { url, key } = zvConn();
  if (!url || !key) return null;
  if (zvPackCache.packs && Date.now() - zvPackCache.at < 5 * 60000) return zvPackCache.packs;
  try {
    const list = ((await zvApi('/api/billing')).packs || []).filter((k) => k.tokens > 0 && k.price_cents >= 100).sort((a, b) => a.price_cents - b.price_cents);
    zvPackCache = { at: Date.now(), packs: list.length ? list.map((k, i) => ({ id: k.id, name: k.name, tokens: k.tokens, price_cents: k.price_cents, price: reais(k.price_cents), featured: list.length > 2 && i === 1, active: true, zv: true })) : null };
  } catch (e) {
    console.warn('[voz] pacotes do Zayed Voz:', e.message);
  }
  return zvPackCache.packs;
}
/** Coloca na conta da plataforma no Zayed Voz os tokens vendidos aqui, pelo cupom do dono. */
export async function zvPull(tokens, why) {
  const code = platform().zayedvoz_coupon;
  if (!code) return void console.warn(`[voz] sem cupom do Zayed Voz: ${tokens} tokens (${why}) não foram puxados`);
  await zvApi('/api/billing/coupon', { code, tokens: Math.ceil(tokens) });
  console.log(`[voz] ${tokens} tokens puxados do Zayed Voz (${why})`);
}

// Dados do Mercado Pago ficam fora de platform() para nunca irem para a tela por engano.
const MP_KEYS = ['mp_token', 'mp_account', 'mp_notify_base', 'mp_public_key'];
function mpSetting(key) {
  return db.prepare('SELECT value FROM platform WHERE key = ?').get(key)?.value || '';
}
function setPlatform(key, value) {
  db.prepare('INSERT OR REPLACE INTO platform (key, value) VALUES (?, ?)').run(key, String(value));
}

// Contas que já existiam antes dos planos ganham o período de teste a partir de hoje.
if (newPlanCols) {
  const p = platform();
  db.prepare(`UPDATE users SET plan_id = ?, plan_until = datetime('now', ?), plan_tokens = ?, on_trial = 1
    WHERE account_id IS NULL AND plan_id IS NULL`).run(p.trial_plan_id, `+${p.trial_hours} hours`, p.trial_tokens);
}

// ---------- quem é quem ----------
// Administrador principal: o e-mail de PRINCIPAL_ADMIN_EMAIL no .env (ou, sem ele, a primeira conta criada).
// Só ele promove/remove administradores e exclui contas e usuários.
// Administradores da plataforma (platform_admin = 1): acesso total, sem limites e com a tela Administração.
const PRINCIPAL_EMAIL = String(process.env.PRINCIPAL_ADMIN_EMAIL || process.env.SUPER_ADMIN_EMAILS || '').toLowerCase().split(/[,\s]+/).filter(Boolean)[0] || '';
export function isPrincipal(account) {
  if (!account || account.account_id) return false;
  if (PRINCIPAL_EMAIL) return String(account.email).toLowerCase() === PRINCIPAL_EMAIL;
  return account.id === db.prepare('SELECT MIN(id) AS id FROM users WHERE account_id IS NULL AND parent_id IS NULL').get().id;
}
export function isSuper(account) {
  if (!account || account.account_id) return false;
  return isPrincipal(account) || !!account.platform_admin;
}

/** Quem paga: um produto usa o plano, os tokens e os créditos da conta principal. */
export const payer = (id) => db.prepare('SELECT parent_id FROM users WHERE id = ?').get(id)?.parent_id || Number(id);
const accountRow = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(payer(id));
// Funções que cada plano pode liberar ou não (Administração › Planos).
export const PLAN_FEATURES = {
  flows: 'Fluxos de automação',
  tags: 'Etiquetas',
  audio: 'Envio de áudios',
  image: 'Envio de imagens e vídeos',
  file: 'Envio de arquivos',
  ai_voice: 'Vozes com IA',
  voice_clone: 'Clonagem de voz',
  ai_agent: 'Atendente com IA',
  sales_funnel: 'Funil de vendas pronto',
};
const ALL_FEATURES = Object.fromEntries(Object.keys(PLAN_FEATURES).map((k) => [k, true]));
const planFeatureMap = (p) => {
  const off = String(p?.blocked || '').split(',');
  return Object.fromEntries(Object.keys(PLAN_FEATURES).map((k) => [k, !off.includes(k)]));
};
const NO_PLAN_LIMITS = { connections: 1, members: 1, voice: false, voices: 0, features: ALL_FEATURES };
const BIG = 9999;

const parseUtc = (s) => (s ? new Date(String(s).replace(' ', 'T') + 'Z') : null);

/** Situação do plano e dos tokens de uma conta. */
export function billingState(accountId) {
  const a = accountRow(accountId);
  if (!a) return null;
  const sup = isSuper(a);
  const free = sup || !!a.unlimited;
  const plan = a.plan_id ? db.prepare('SELECT * FROM plans WHERE id = ?').get(a.plan_id) : null;
  const until = parseUtc(a.plan_until);
  const active = free || (!!plan && !!until && until > new Date());
  const limits = free
    ? { connections: BIG, members: BIG, voice: true, voices: BIG, features: ALL_FEATURES }
    : active
      ? {
        // No teste grátis só 1 número de WhatsApp: mais números só depois de assinar um plano que ofereça.
        connections: a.on_trial ? Math.min(1, plan.max_connections) : plan.max_connections + (a.extra_numbers || 0),
        members: plan.max_members, voice: !!plan.voice, voices: plan.max_voices,
        // No teste grátis o Atendente com IA funciona em qualquer plano; depois de assinar, vale o que o plano libera.
        features: a.on_trial ? { ...planFeatureMap(plan), ai_agent: true } : planFeatureMap(plan),
      }
      : NO_PLAN_LIMITS;
  return {
    super: sup,
    principal: isPrincipal(a),
    unlimited: free,
    active,
    trial: !!a.on_trial && active && !free,
    locked: !active,
    trial_ended: !!a.on_trial && !active,
    hours_left: until && active && !free ? Math.max(0, Math.ceil((until - Date.now()) / 3600000)) : null,
    plan: plan ? planOut(plan) : null,
    extra_numbers: a.on_trial ? 0 : a.extra_numbers || 0,
    numbers_offer: active && !free && !a.on_trial ? readOffer(a) : null,
    plan_until: a.plan_until,
    days_left: until && active && !free ? Math.max(0, Math.ceil((until - Date.now()) / 86400000)) : null,
    tokens: { plan: a.plan_tokens, extra: a.extra_tokens, total: a.plan_tokens + a.extra_tokens },
    limits,
    clone_cost: platform().clone_cost,
  };
}

// ---------- aumento de números no meio do plano ----------
function readOffer(a) {
  try {
    const o = JSON.parse(a.numbers_offer || 'null');
    return o && o.total > 0 ? o : null;
  } catch {
    return null;
  }
}
/** Valor para passar a ter `total` números até o fim do plano atual: cada número a mais x preço mensal x meses que faltam. */
export function numbersQuote(accountId, total) {
  const a = accountRow(accountId);
  const plan = a?.plan_id ? db.prepare('SELECT * FROM plans WHERE id = ?').get(a.plan_id) : null;
  const until = parseUtc(a?.plan_until);
  if (!plan || !until || until <= new Date() || a.on_trial) return null;
  const included = plan.max_connections;
  const t = Math.min(included + 50, Math.max(included, Math.round(Number(total) || included)));
  const extra = t - included;
  const add = extra - (a.extra_numbers || 0);
  const daysLeft = Math.max(1, Math.ceil((until - Date.now()) / 86400000));
  const months = Math.max(1, Math.ceil((daysLeft - 1) / 30.42)); // 365 dias = 12 meses; 31 dias = 1 mês
  return {
    plan: plan.name, included, current_total: included + (a.extra_numbers || 0), total: t, extra, add,
    days_left: daysLeft, months, unit_cents: platform().extra_number_cents,
    amount_cents: Math.max(0, add) * platform().extra_number_cents * months, plan_until: a.plan_until,
  };
}

/** A conta pode usar esta função (fluxos, etiquetas, áudio, imagem, arquivo)? */
export function planAllows(accountId, key) {
  const st = billingState(accountId);
  return !st || st.limits.features?.[key] !== false;
}
/** Barra a ação quando o plano não inclui a função. 403 passa pela ponte PHP com a mensagem. */
export function requireFeature(accountId, key) {
  if (planAllows(accountId, key)) return;
  const e = new Error(`Seu plano não inclui ${PLAN_FEATURES[key].charAt(0).toLowerCase() + PLAN_FEATURES[key].slice(1)}. Para liberar, mude de plano em Configurações › Assinatura.`);
  e.status = 403;
  e.feature = key;
  throw e;
}

/** Robô e voz só funcionam com plano ativo. */
export function planActive(accountId) {
  return !!billingState(accountId)?.active;
}

export function limitsOf(accountId) {
  return billingState(accountId)?.limits || NO_PLAN_LIMITS;
}

function ledger(userId, delta, kind, note = '') {
  db.prepare('INSERT INTO token_ledger (user_id, delta, kind, note) VALUES (?, ?, ?, ?)').run(userId, delta, kind, String(note).slice(0, 200));
}

/** Confere se dá para gastar (sem gastar). */
export function canSpend(accountId, n, what = 'isso', { needVoice = true } = {}) {
  const st = billingState(accountId);
  if (st.unlimited) return st;
  if (!st.active) throw fail(402, `Seu plano não está ativo. Assine um plano para usar ${what}.`);
  if (needVoice && !st.limits.voice) throw fail(402, `Seu plano não inclui voz com IA. Mude para um plano com voz para usar ${what}.`);
  if (st.tokens.total < n) throw fail(402, `Tokens insuficientes: precisa de ${n.toLocaleString('pt-BR')} e você tem ${st.tokens.total.toLocaleString('pt-BR')}. Compre mais em Configurações › Créditos.`);
  return st;
}

/** Desconta tokens (primeiro os do plano, depois os extras). O dono da plataforma não gasta. */
export function spendTokens(accountId, n, kind, note, { needVoice = true } = {}) {
  accountId = payer(accountId);
  n = Math.max(0, Math.ceil(n));
  const st = canSpend(accountId, n, note || 'a voz', { needVoice });
  if (st.unlimited || !n) return;
  const fromPlan = Math.min(st.tokens.plan, n);
  db.prepare('UPDATE users SET plan_tokens = plan_tokens - ?, extra_tokens = extra_tokens - ? WHERE id = ?').run(fromPlan, n - fromPlan, accountId);
  ledger(accountId, -n, kind, note);
}

/** Devolve tokens (ex.: a ElevenLabs falhou depois de descontar). */
export function refundTokens(accountId, n, note) {
  accountId = payer(accountId);
  const st = billingState(accountId);
  if (st.unlimited || !n) return;
  db.prepare('UPDATE users SET extra_tokens = extra_tokens + ? WHERE id = ?').run(n, accountId);
  ledger(accountId, n, 'refund', note);
}

// ---------- créditos do Atendente IA ----------
function aiLedger(userId, delta, kind, note = '', usd = 0) {
  db.prepare('INSERT INTO ai_ledger (user_id, delta, kind, note, usd) VALUES (?, ?, ?, ?, ?)').run(userId, delta, kind, String(note).slice(0, 200), Number(usd) || 0);
}
/** Saldo de créditos da IA (o dono da plataforma e contas liberadas não gastam). */
export function aiState(accountId) {
  accountId = payer(accountId);
  const a = accountRow(accountId);
  const free = !!a && (isSuper(a) || !!a.unlimited);
  const trial = !free && !!a?.ai_trial_at && !db.prepare("SELECT 1 FROM ai_ledger WHERE user_id = ? AND kind = 'pack' LIMIT 1").get(accountId);
  const trialChats = platform().ai_trial_chats;
  return {
    unlimited: free, credits: a?.ai_credits || 0, active: free || (a?.ai_credits || 0) > 0,
    // No teste (ganhou os créditos de teste e ainda não comprou pacote) a IA lê só as conversas mais recentes.
    trial, trial_chats: trialChats, trial_per_chat: platform().ai_trial_per_chat,
    trial_left: trial ? Math.max(0, trialChats - (a.ai_trial_convs || 0)) : null,
    trial_credits: platform().ai_trial_credits, trial_block: free ? null : aiTrialBlock(accountId),
  };
}
const trialPhones = (accountId) =>
  db.prepare("SELECT phone FROM connections WHERE user_id = ? AND COALESCE(phone, '') <> ''").all(accountId).map((r) => String(r.phone).replace(/\D/g, '')).filter(Boolean);
/** Por que a conta ainda não pode ganhar o teste grátis da IA (null = pode, ou já ganhou). */
function aiTrialBlock(accountId) {
  accountId = payer(accountId);
  const a = accountRow(accountId);
  if (!a || a.ai_trial_at || !platform().ai_trial_credits) return null;
  if (db.prepare("SELECT 1 FROM ai_ledger WHERE user_id = ? AND kind = 'pack' LIMIT 1").get(accountId)) return null;
  if (!planActive(accountId) || a.on_trial) return 'plan'; // só quem assinou um plano (não vale nas horas grátis do sistema)
  const phones = trialPhones(accountId);
  if (!phones.length) return 'number';
  const used = db.prepare('SELECT 1 FROM ai_trial_phones WHERE phone = ? AND user_id <> ?');
  if (phones.some((ph) => used.get(ph, accountId))) return 'used';
  return null;
}
/** Dá os créditos de teste do Atendente IA, uma vez por conta (só com a IA ligada na plataforma e o plano ativo). */
export function aiTrialGrant(accountId) {
  accountId = payer(accountId);
  const a = accountRow(accountId);
  const n = platform().ai_trial_credits;
  if (!a || a.ai_trial_at || !n || isSuper(a) || a.unlimited || !aiReady()) return false;
  if (db.prepare("SELECT 1 FROM ai_ledger WHERE user_id = ? AND kind = 'pack' LIMIT 1").get(accountId)) return false;
  if (aiTrialBlock(accountId)) return false;
  if (!db.prepare("UPDATE users SET ai_trial_at = datetime('now') WHERE id = ? AND ai_trial_at = ''").run(accountId).changes) return false;
  const mark = db.prepare('INSERT OR IGNORE INTO ai_trial_phones (phone, user_id) VALUES (?, ?)');
  for (const ph of trialPhones(accountId)) mark.run(ph, accountId);
  grantAi(accountId, n, 'trial', `Teste grátis: ${n} créditos`);
  return true;
}
/** Conta as conversas lidas no teste. */
export function aiTrialRead(accountId, n) {
  accountId = payer(accountId);
  if (n) db.prepare('UPDATE users SET ai_trial_convs = ai_trial_convs + ? WHERE id = ?').run(n, accountId);
}
/** Confere se dá para gastar créditos da IA (sem gastar). */
export function aiCanSpend(accountId, n) {
  const st = aiState(accountId);
  if (st.unlimited) return st;
  if (!planActive(accountId)) throw fail(402, 'Seu plano não está ativo. Assine um plano para usar o Atendente IA.');
  if (st.credits < n) throw fail(402, st.credits ? `Créditos da IA insuficientes: precisa de ${n} e você tem ${st.credits}. Compre mais em Atendente IA.` : 'O Atendente IA ainda não está ativo. Ative comprando um pacote de respostas em Atendente IA.');
  return st;
}
/** Desconta créditos da IA e guarda quanto custou de verdade (usd). */
export function aiSpend(accountId, n, kind, note, usd = 0) {
  accountId = payer(accountId);
  n = Math.max(0, Math.ceil(n));
  const st = aiCanSpend(accountId, n);
  if (!st.unlimited && n) db.prepare('UPDATE users SET ai_credits = ai_credits - ? WHERE id = ?').run(n, accountId);
  aiLedger(accountId, st.unlimited ? 0 : -n, kind, note, usd);
}
/** Só registra o custo (ex.: chamada que falhou depois de gastar no Claude). */
export function aiCost(accountId, kind, note, usd) {
  accountId = payer(accountId);
  if (usd) aiLedger(accountId, 0, kind, note, usd);
}
function grantAi(accountId, n, kind, note) {
  accountId = payer(accountId);
  db.prepare('UPDATE users SET ai_credits = ai_credits + ? WHERE id = ?').run(n, accountId);
  aiLedger(accountId, n, kind, note);
}

/** Cadastro novo: período de teste. */
export function startTrial(accountId) {
  const p = platform();
  if (!p.trial_hours || !db.prepare('SELECT 1 FROM plans WHERE id = ?').get(p.trial_plan_id)) return;
  db.prepare(`UPDATE users SET plan_id = ?, plan_until = datetime('now', ?), plan_tokens = ?, on_trial = 1 WHERE id = ?`)
    .run(p.trial_plan_id, `+${p.trial_hours} hours`, p.trial_tokens, accountId);
  if (p.trial_tokens) ledger(accountId, p.trial_tokens, 'trial', `Teste grátis de ${trialLabel(p.trial_hours)}`);
}

/** "48 horas", "7 dias"… */
export function trialLabel(h) {
  h = Number(h) || 0;
  return h % 24 === 0 && h > 48 ? `${h / 24} dias` : `${h} ${h === 1 ? 'hora' : 'horas'}`;
}

// Rotas que continuam abertas com a conta bloqueada (teste acabou ou plano venceu):
// contratar e pagar, perfil, senha e dispositivos, avisos e a Administração.
const OPEN_WHEN_LOCKED = /^\/(billing|admin|me|alerts|devices|auth|dev)(\/|$)/; // dev: só existe no modo de teste
/** Sem plano ativo, o sistema trava até o cliente contratar. */
export function planGate(req, res, next) {
  if (!req.user || OPEN_WHEN_LOCKED.test(req.path) || (req.method === 'GET' && req.path === '/settings')) return next();
  if (planActive(req.user.id)) return next();
  const st = billingState(req.user.id);
  res.status(402).json({
    locked: true,
    error: st.trial_ended ? 'Seu teste grátis acabou. Escolha um plano para continuar usando o sistema.' : 'A conta está sem plano ativo. Escolha um plano para continuar.',
  });
}

/** Plano pago (ou dado pelo administrador): soma os dias à validade atual e renova os tokens do plano. */
function grantPlan(accountId, plan, days, note, tokensMult = 1, extraNumbers = null) {
  accountId = payer(accountId);
  const tokens = plan.monthly_tokens * tokensMult;
  const a = accountRow(accountId);
  const until = parseUtc(a.plan_until);
  const keep = a.plan_id === plan.id && !a.on_trial && until && until > new Date(); // renovação do mesmo plano: soma
  const base = keep ? a.plan_until : null;
  db.prepare(`UPDATE users SET plan_id = ?, plan_until = datetime(COALESCE(?, 'now'), ?), plan_tokens = ?, on_trial = 0, extra_numbers = COALESCE(?, extra_numbers), numbers_offer = '' WHERE id = ?`)
    .run(plan.id, base, `+${days} days`, tokens, extraNumbers, accountId);
  if (tokens) ledger(accountId, tokens, 'plan', `${note} (tokens do plano renovados)`);
}

function grantTokens(accountId, tokens, kind, note) {
  accountId = payer(accountId);
  db.prepare('UPDATE users SET extra_tokens = extra_tokens + ? WHERE id = ?').run(tokens, accountId);
  ledger(accountId, tokens, kind, note);
}

// ---------- saída ----------
const reais = (c) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
// Funções padrão do card, quando o administrador ainda não escreveu as do plano.
function defaultFeatures(p) {
  return [
    'Fluxos de automação com editor visual, sem precisar programar',
    'Robô atendendo 24h no servidor, mesmo com seu computador desligado',
    'Chat ao vivo para assumir qualquer conversa na hora',
    'Etiquetas e filtros para organizar seus contatos',
    'Respostas rápidas para você e sua equipe',
    'Envio de fotos, vídeos, áudios e arquivos',
    'Disparo de mensagens para listas de contatos',
    ...(p.voice ? ['Áudios com a sua voz clonada, como se fossem gravados na hora'] : []),
    'Métricas e pedidos num só painel',
  ];
}
function planFeatures(p) {
  const own = String(p.features || '').split('\n').map((x) => x.trim()).filter(Boolean);
  return own.length ? own : defaultFeatures(p);
}
function planOut(p) {
  return {
    id: p.id, name: p.name, description: p.description, price_cents: p.price_cents, price: reais(p.price_cents), days: p.days,
    max_connections: p.max_connections, max_members: p.max_members, voice: !!p.voice, max_voices: p.max_voices,
    monthly_tokens: p.monthly_tokens, featured: !!p.featured, active: !!p.active, position: p.position,
    features: planFeatures(p), custom_features: !!String(p.features || '').trim(), allows: planFeatureMap(p),
    annual_price_cents: p.annual_price_cents || 0, annual_price: p.annual_price_cents ? reais(p.annual_price_cents) : null,
    annual_monthly: p.annual_price_cents ? reais(Math.round(p.annual_price_cents / 12)) : null,
    annual_save: p.annual_price_cents && p.days === 30 ? Math.max(0, Math.round(100 - (p.annual_price_cents * 100) / (p.price_cents * 12))) : 0,
  };
}
const packOut = (p) => ({ id: p.id, tokens: p.tokens, price_cents: p.price_cents, price: reais(p.price_cents), featured: !!p.featured, active: !!p.active });
const aiPackOut = (p) => ({ id: p.id, credits: p.credits, price_cents: p.price_cents, price: reais(p.price_cents), per_reply: reais(Math.round(p.price_cents / p.credits)), featured: !!p.featured, active: !!p.active });
function paymentOut(p) {
  return {
    id: p.id, kind: p.kind, item_id: p.item_id, description: p.description, amount_cents: p.amount_cents, amount: reais(p.amount_cents),
    status: p.status, provider: p.provider, pix_code: p.status === 'pending' ? p.pix_code : null, pix_qr: p.status === 'pending' ? p.pix_qr : null,
    expires_at: p.expires_at, paid_at: p.paid_at, created_at: p.created_at,
  };
}

// ---------- validação dos dados de quem paga ----------
export function validDoc(raw) {
  const d = String(raw || '').replace(/\D/g, '');
  if (/^(\d)\1+$/.test(d)) return null;
  const calc = (base, weights) => {
    const s = base.split('').reduce((a, n, i) => a + Number(n) * weights[i], 0) % 11;
    return s < 2 ? 0 : 11 - s;
  };
  if (d.length === 11) {
    const w1 = [10, 9, 8, 7, 6, 5, 4, 3, 2];
    const w2 = [11, 10, 9, 8, 7, 6, 5, 4, 3, 2];
    return calc(d.slice(0, 9), w1) === +d[9] && calc(d.slice(0, 10), w2) === +d[10] ? { type: 'CPF', number: d } : null;
  }
  if (d.length === 14) {
    const w1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const w2 = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    return calc(d.slice(0, 12), w1) === +d[12] && calc(d.slice(0, 13), w2) === +d[13] ? { type: 'CNPJ', number: d } : null;
  }
  return null;
}

// ---------- Mercado Pago (Pix) ----------
const MP = 'https://api.mercadopago.com';
// O token colado em Administração › Pagamentos vale mais que o do .env.
const MP_TOKEN = () => mpSetting('mp_token') || process.env.MP_ACCESS_TOKEN || '';
// Public Key: vai para o navegador montar o formulário de cartão do Mercado Pago (não é segredo).
const MP_PUBLIC_KEY = () => mpSetting('mp_public_key') || process.env.MP_PUBLIC_KEY || '';
const cardReady = () => FAKE_PAY() || (!!MP_TOKEN() && !!MP_PUBLIC_KEY());
const MP_SOURCE = () => (mpSetting('mp_token') ? 'painel' : process.env.MP_ACCESS_TOKEN ? 'env' : '');
/** Endereço que o Mercado Pago chama quando o Pix é pago. Com a ponte PHP vira .../index.php?p=/api/public/... */
function notifyUrl() {
  const bridge = mpSetting('mp_notify_base');
  if (bridge.startsWith('https://')) return `${bridge}/api/public/billing/mercadopago`;
  const base = String(process.env.PUBLIC_URL || '').replace(/\/+$/, '');
  return base.startsWith('https://') ? `${base}/api/public/billing/mercadopago` : '';
}
const FAKE_PAY = () => process.env.BILLING_FAKE === '1' || (!MP_TOKEN() && process.env.WA_FAKE === '1');
export const payReady = () => !!MP_TOKEN() || FAKE_PAY();
const PIX_MINUTES = 30;

async function mp(path, init = {}) {
  let r;
  try {
    r = await fetch(MP + path, {
      ...init,
      headers: { Authorization: `Bearer ${MP_TOKEN()}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw fail(MP_ERR, 'Não consegui falar com o Mercado Pago agora. Tente de novo em instantes.');
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    console.warn('[cobrança] Mercado Pago recusou:', r.status, j.message || '', JSON.stringify(j.cause || ''));
    throw fail(MP_ERR, `O Mercado Pago recusou o pagamento: ${mpReason(r.status, j)}`);
  }
  return j;
}

// Erros do Mercado Pago saem como 422: a ponte PHP do site descarta o texto de respostas 5xx
// (a tela mostrava só "Erro 502"), e 4xx passa com a explicação.
const MP_ERR = 422;
/** Explica em português os motivos mais comuns de recusa. */
function mpReason(status, j) {
  const msg = `${j.message || ''} ${JSON.stringify(j.cause || '')}`.toLowerCase();
  if (status === 401 || msg.includes('unauthorized') || msg.includes('invalid access token') || msg.includes('invalid_token')) {
    return 'o token de acesso não vale mais ou está errado. Cole de novo o Access Token de produção em Administração › Pagamentos.';
  }
  if (msg.includes('without key enabled') || msg.includes('qr render') || msg.includes('pix key')) {
    return 'a conta que recebe ainda não tem chave Pix. Cadastre uma chave Pix no app do Mercado Pago e tente de novo.';
  }
  if (msg.includes('invalid users involved') || msg.includes('payer email forbidden') || msg.includes('yourself')) {
    return 'o e-mail do pagador é o mesmo da conta que recebe. Use outro e-mail nos dados do pagamento.';
  }
  if (msg.includes('identification')) return 'o CPF ou CNPJ não foi aceito. Confira o número.';
  if (msg.includes('test') && msg.includes('live')) return 'o token é de teste, não de produção.';
  return `${j.message || `erro ${status}`}.`;
}

// Motivos mais comuns de um Pix recusado na hora pelo Mercado Pago.
const PIX_REFUSED = {
  rejected_by_high_risk: 'a análise de segurança do Mercado Pago barrou. Isso acontece muito quando quem paga é o próprio dono da conta que recebe (mesmo CPF ou e-mail) ou quando a conta é nova. Teste com o CPF e o e-mail de outra pessoa.',
  rejected_high_risk: 'a análise de segurança do Mercado Pago barrou. Teste com o CPF e o e-mail de outra pessoa (não o dono da conta que recebe).',
  rejected_by_regulations: 'a conta que recebe tem alguma pendência de cadastro. Abra o app do Mercado Pago e confira se há algo para completar ou validar.',
  rejected_by_bank: 'o banco recusou. Tente de novo em alguns minutos.',
  rejected_insufficient_data: 'faltaram dados de quem paga. Confira nome completo, CPF e e-mail.',
};
async function createPix(pay, payer) {
  const expires = new Date(Date.now() + PIX_MINUTES * 60000);
  if (FAKE_PAY()) {
    return { provider: 'fake', provider_id: `fake-${pay.id}`, pix_code: `00020126FAKE-PIX-ZAYED-${pay.id}-${crypto.randomBytes(4).toString('hex')}`, pix_qr: null, expires };
  }
  const [first, ...rest] = payer.name.split(/\s+/);
  const notify = notifyUrl();
  const j = await mp('/v1/payments', {
    method: 'POST',
    headers: { 'X-Idempotency-Key': `zayed-${pay.id}` },
    body: JSON.stringify({
      transaction_amount: pay.amount_cents / 100,
      description: pay.description,
      payment_method_id: 'pix',
      external_reference: `zayed-${pay.id}`,
      date_of_expiration: expires.toISOString().replace('Z', '+00:00'),
      ...(notify ? { notification_url: notify } : {}),
      payer: { email: payer.email, first_name: first, last_name: rest.join(' ') || first, identification: payer.doc },
    }),
  });
  if (j.status === 'rejected' || j.status === 'cancelled') {
    console.warn('[pix] recusado pelo Mercado Pago:', j.id, j.status_detail);
    throw fail(MP_ERR, `O Mercado Pago recusou o Pix (${j.status_detail || j.status}): ${PIX_REFUSED[j.status_detail] || 'tente de novo em alguns minutos ou use outro CPF/e-mail de pagador.'}`);
  }
  const t = j.point_of_interaction?.transaction_data || {};
  if (!t.qr_code) throw fail(MP_ERR, 'O Mercado Pago não devolveu o código Pix. Confira se a conta tem uma chave Pix cadastrada.');
  return { provider: 'mercadopago', provider_id: String(j.id), pix_code: t.qr_code, pix_qr: t.qr_code_base64 ? `data:image/png;base64,${t.qr_code_base64}` : null, expires };
}

// ---------- cartão (formulário seguro do Mercado Pago no checkout) ----------
// O navegador manda só o token do cartão gerado pelo Mercado Pago: número, validade e código nunca passam por aqui.
const CARD_REFUSED = {
  cc_rejected_insufficient_amount: 'o cartão não tem limite suficiente.',
  cc_rejected_bad_filled_security_code: 'o código de segurança (CVV) está errado.',
  cc_rejected_bad_filled_date: 'a validade do cartão está errada.',
  cc_rejected_bad_filled_card_number: 'o número do cartão está errado.',
  cc_rejected_bad_filled_other: 'algum dado do cartão está errado. Confira e tente de novo.',
  cc_rejected_call_for_authorize: 'o banco pediu autorização. Ligue para o banco do cartão, autorize a compra e tente de novo.',
  cc_rejected_card_disabled: 'o cartão está bloqueado ou não foi ativado. Fale com o banco.',
  cc_rejected_duplicated_payment: 'esse pagamento já foi feito agora há pouco. Confira antes de tentar de novo.',
  cc_rejected_high_risk: 'o pagamento foi recusado pela análise de segurança. Tente outro cartão ou o Pix.',
  cc_rejected_max_attempts: 'o limite de tentativas foi atingido. Tente outro cartão ou o Pix.',
  cc_rejected_blacklist: 'o pagamento foi recusado. Tente outro cartão ou o Pix.',
};
async function payByCard(pay, payer, card) {
  const cardFail = (msg) => {
    db.prepare("UPDATE payments SET status = 'failed' WHERE id = ?").run(pay.id);
    return fail(422, msg);
  };
  if (!cardReady()) throw cardFail('O pagamento com cartão ainda não foi ativado nesta plataforma. Use o Pix.');
  const token = String(card.token || '').slice(0, 200);
  if (!token) throw cardFail('Preencha os dados do cartão.');
  const installments = Math.min(12, Math.max(1, Math.round(Number(card.installments) || 1)));
  if (FAKE_PAY()) {
    // Modo de teste: "fake-recusado" simula um cartão recusado.
    if (token === 'fake-recusado') throw cardFail('Cartão recusado: o cartão não tem limite suficiente.');
    db.prepare("UPDATE payments SET provider = 'fake', provider_id = ?, expires_at = datetime('now') WHERE id = ?").run(`fake-card-${pay.id}`, pay.id);
    settlePayment(pay.id, 'cartão de teste');
    return;
  }
  const id = card.identification && /^(CPF|CNPJ)$/.test(card.identification.type) ? { type: card.identification.type, number: String(card.identification.number || '').replace(/\D/g, '') } : payer.doc;
  let j;
  try {
    j = await mp('/v1/payments', {
      method: 'POST',
      headers: { 'X-Idempotency-Key': `zayed-card-${pay.id}` },
      body: JSON.stringify({
        transaction_amount: pay.amount_cents / 100,
        token,
        description: pay.description,
        installments,
        payment_method_id: String(card.payment_method_id || '').slice(0, 40),
        ...(card.issuer_id ? { issuer_id: String(card.issuer_id).slice(0, 20) } : {}),
        external_reference: `zayed-${pay.id}`,
        statement_descriptor: 'ZAYED AI',
        binary_mode: true, // aprova ou recusa na hora, sem ficar "em análise"
        ...(notifyUrl() ? { notification_url: notifyUrl() } : {}),
        payer: { email: payer.email, identification: id },
      }),
    });
  } catch (e) {
    db.prepare("UPDATE payments SET status = 'failed' WHERE id = ?").run(pay.id);
    throw e;
  }
  db.prepare("UPDATE payments SET provider = 'mercadopago', provider_id = ?, expires_at = datetime('now', '+30 minutes') WHERE id = ?").run(String(j.id), pay.id);
  if (j.status === 'approved') return void settlePayment(pay.id, 'cartão');
  if (j.status === 'rejected') throw cardFail(`Cartão recusado: ${CARD_REFUSED[j.status_detail] || 'o banco não aprovou. Tente outro cartão ou o Pix.'}`);
  // Em análise (raro com binary_mode): o aviso ou a consulta liberam depois.
}

const sqlTime = (d) => d.toISOString().slice(0, 19).replace('T', ' ');

/** Marca como pago e libera o que foi comprado (uma vez só). */
// ---------- comissões do programa de parceiros ----------
db.exec(`CREATE TABLE IF NOT EXISTS commissions (
  id           INTEGER PRIMARY KEY,
  affiliate_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  referred_id  INTEGER NOT NULL UNIQUE,
  payment_id   INTEGER NOT NULL,
  base_cents   INTEGER NOT NULL,
  pct          INTEGER NOT NULL,
  amount_cents INTEGER NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending',
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  paid_at      TEXT
)`);
/** Primeira assinatura paga de quem veio por um parceiro aprovado: gera a comissão (uma vez por indicado). */
function commissionFor(p) {
  const u = db.prepare('SELECT referred_by FROM users WHERE id = ?').get(p.user_id);
  if (!u?.referred_by) return;
  const aff = db.prepare("SELECT id FROM users WHERE id = ? AND aff_status = 'approved'").get(u.referred_by);
  if (!aff) return;
  const pct = platform().aff_pct;
  if (!pct) return;
  db.prepare('INSERT OR IGNORE INTO commissions (affiliate_id, referred_id, payment_id, base_cents, pct, amount_cents) VALUES (?, ?, ?, ?, ?, ?)')
    .run(aff.id, p.user_id, p.id, p.amount_cents, pct, Math.round((p.amount_cents * pct) / 100));
}

export function settlePayment(paymentId, how = 'pix') {
  const done = db.prepare("UPDATE payments SET status = 'paid', paid_at = datetime('now') WHERE id = ? AND status IN ('pending', 'expired')").run(paymentId);
  if (!done.changes) return false;
  const p = db.prepare('SELECT * FROM payments WHERE id = ?').get(paymentId);
  if (p.kind === 'plan') {
    commissionFor(p);
    const plan = db.prepare('SELECT * FROM plans WHERE id = ?').get(p.item_id);
    const info = JSON.parse(p.payer || '{}');
    const annual = !!info.annual;
    const extra = Math.max(0, Number(info.extra_numbers) || 0);
    if (plan) grantPlan(p.user_id, plan, annual ? 365 : plan.days, `Plano ${plan.name}${annual ? ' anual' : ''}${extra ? ` + ${extra} número(s) extra(s)` : ''} pago (${how})`, annual ? 12 : 1, extra);
  } else if (p.kind === 'numbers') {
    // Aumento de números pago: passa a valer na hora, até o fim do plano atual.
    const info = JSON.parse(p.payer || '{}');
    db.prepare("UPDATE users SET extra_numbers = ?, numbers_offer = '' WHERE id = ?").run(Math.max(0, Number(info.extra_total) || 0), p.user_id);
  } else if (p.kind === 'ai_pack') {
    const pack = db.prepare('SELECT * FROM ai_packs WHERE id = ?').get(p.item_id);
    const credits = Number(JSON.parse(p.payer || '{}').credits) || pack?.credits || 0;
    if (credits) grantAi(p.user_id, credits, 'pack', `Pacote de ${credits.toLocaleString('pt-BR')} respostas da IA (${how})`);
  } else {
    const info = JSON.parse(p.payer || '{}');
    // Pacote do Zayed Voz: os tokens vêm do pedido (o id é de lá, não da tabela daqui).
    const pack = !info.zv && db.prepare('SELECT * FROM token_packs WHERE id = ?').get(p.item_id);
    const tokens = info.zv ? Number(info.tokens) || 0 : pack?.tokens || Number(info.tokens) || 0;
    if (tokens) grantTokens(p.user_id, tokens, 'pack', `Pacote de ${tokens.toLocaleString('pt-BR')} tokens (${how})`);
    // shortcut: se o Zayed Voz falhar aqui, fica só no log; o saldo de lá também é completado quando faltar (voice.js).
    if (tokens && info.zv) zvPull(tokens, `pagamento ${p.id}`).catch((e) => console.warn('[voz] puxar tokens do Zayed Voz:', e.message));
  }
  return true;
}

/** Consulta o Mercado Pago para pagamentos ainda pendentes (funciona mesmo sem o aviso automático). */
async function refresh(p) {
  if (p.status !== 'pending') return p;
  if (p.provider === 'mercadopago' && MP_TOKEN()) {
    try {
      const j = await mp(`/v1/payments/${encodeURIComponent(p.provider_id)}`);
      if (j.status === 'approved') settlePayment(p.id);
      else if (['cancelled', 'rejected', 'refunded', 'charged_back'].includes(j.status)) db.prepare("UPDATE payments SET status = 'failed' WHERE id = ?").run(p.id);
    } catch {}
  }
  if (parseUtc(p.expires_at) < new Date(Date.now() - 5 * 60000)) {
    db.prepare("UPDATE payments SET status = 'expired' WHERE id = ? AND status = 'pending'").run(p.id);
  }
  return db.prepare('SELECT * FROM payments WHERE id = ?').get(p.id);
}

// ---------- rotas sem login: aviso do Mercado Pago ----------
export const billingPublic = Router();
billingPublic.post('/mercadopago', wrap(async (req, res) => {
  // Não confiamos no corpo do aviso: só usamos o id para consultar o pagamento direto no Mercado Pago.
  const id = String(req.body?.data?.id || req.query['data.id'] || req.query.id || '').replace(/\D/g, '');
  res.status(200).json({ ok: true });
  if (!id || !MP_TOKEN()) return;
  const p = db.prepare("SELECT * FROM payments WHERE provider = 'mercadopago' AND provider_id = ?").get(id);
  if (p) await refresh(p);
}));

// Planos para a página de apresentação (sem login): só o que o visitante precisa ver.
billingPublic.get('/plans', (req, res) => {
  const p = platform();
  const plans = db.prepare('SELECT * FROM plans WHERE active = 1 ORDER BY position, price_cents').all().map(planOut)
    .map(({ active, position, custom_features, ...x }) => x);
  res.set('Cache-Control', 'public, max-age=300').json({ plans, trial_hours: p.trial_hours, extra_number_cents: p.extra_number_cents, labels: { ...PLAN_FEATURES, flows: 'Fluxos de automação com editor visual, sem precisar programar' } });
});

// ---------- rotas da conta ----------
export const billingRouter = Router();
const ownerOnly = (req, res, next) => (req.role === 'agent' ? res.status(403).json({ error: 'Só administradores podem fazer isso.' }) : next());

billingRouter.get('/billing', wrap(async (req, res) => {
  const st = billingState(req.user.id);
  const zv = await zvPacks();
  res.json({
    ...st,
    pay_ready: payReady(),
    pay_fake: FAKE_PAY(),
    card_ready: cardReady(),
    mp_public_key: FAKE_PAY() ? '' : MP_PUBLIC_KEY(),
    extra_number_cents: platform().extra_number_cents,
    extra_number_price: reais(platform().extra_number_cents),
    plans: db.prepare('SELECT * FROM plans WHERE active = 1 ORDER BY position, price_cents').all().map(planOut),
    packs: zv || db.prepare('SELECT * FROM token_packs WHERE active = 1 ORDER BY tokens').all().map(packOut),
    ai_packs: db.prepare('SELECT * FROM ai_packs WHERE active = 1 ORDER BY credits').all().map(aiPackOut),
    ai: aiState(req.user.id),
    ai_ready: aiReady(),
    usage: {
      connections: db.prepare('SELECT COUNT(*) AS n FROM connections WHERE user_id = ?').get(req.user.id).n,
      members: 1 + db.prepare('SELECT COUNT(*) AS n FROM users WHERE account_id = ?').get(req.user.id).n,
      voices: db.prepare('SELECT COUNT(*) AS n FROM voices WHERE user_id = ?').get(req.user.id)?.n || 0,
      connected: db.prepare("SELECT COUNT(*) AS n FROM connections WHERE user_id = ? AND status = 'connected'").get(req.user.id).n,
      flows: db.prepare('SELECT COUNT(*) AS n FROM flows WHERE user_id = ? AND archived = 0').get(req.user.id).n,
      flows_active: db.prepare('SELECT COUNT(*) AS n FROM flows WHERE user_id = ? AND archived = 0 AND active = 1').get(req.user.id).n,
      contacts: db.prepare('SELECT COUNT(*) AS n FROM contacts WHERE user_id = ?').get(req.user.id).n,
      tags: db.prepare('SELECT COUNT(*) AS n FROM tags WHERE user_id = ?').get(req.user.id).n,
    },
  });
}));

billingRouter.get('/billing/ledger', ownerOnly, (req, res) => {
  res.json(db.prepare('SELECT id, delta, kind, note, created_at FROM token_ledger WHERE user_id = ? ORDER BY id DESC LIMIT 100').all(req.user.id));
});

billingRouter.get('/billing/payments', ownerOnly, (req, res) => {
  res.json(db.prepare('SELECT * FROM payments WHERE user_id = ? ORDER BY id DESC LIMIT 50').all(req.user.id).map(paymentOut));
});

billingRouter.post('/billing/checkout', ownerOnly, wrap(async (req, res) => {
  if (!payReady()) throw fail(409, 'O pagamento online ainda não foi configurado. Fale com o suporte para ativar seu plano.');
  const b = req.body || {};
  const kind = b.kind === 'pack' ? 'pack' : b.kind === 'ai_pack' ? 'ai_pack' : b.kind === 'numbers' ? 'numbers' : 'plan';
  let offer = null;
  if (kind === 'numbers') {
    offer = billingState(req.user.id).numbers_offer;
    if (!offer) throw fail(404, 'Não há aumento de números esperando pagamento nesta conta.');
  }
  const item = kind === 'numbers' ? db.prepare('SELECT * FROM plans WHERE id = ?').get(accountRow(req.user.id).plan_id) : kind === 'plan'
    ? db.prepare('SELECT * FROM plans WHERE id = ? AND active = 1').get(Number(b.item_id))
    : kind === 'ai_pack' ? db.prepare('SELECT * FROM ai_packs WHERE id = ? AND active = 1').get(Number(b.item_id))
    : (await zvPacks())?.find((k) => k.id === Number(b.item_id)) || (!(await zvPacks()) && db.prepare('SELECT * FROM token_packs WHERE id = ? AND active = 1').get(Number(b.item_id)));
  if (!item) throw fail(404, kind === 'plan' ? 'Plano não encontrado.' : 'Pacote não encontrado.');
  if (kind === 'pack' && !billingState(req.user.id).active) throw fail(402, 'Os tokens extras só podem ser usados com um plano ativo. Assine um plano primeiro.');
  if (kind === 'ai_pack' && !aiReady()) throw fail(403, 'O Atendente IA está em fase de teste e ainda não pode ser comprado. Avisaremos quando estiver liberado.');
  if (kind === 'ai_pack' && !billingState(req.user.id).active) throw fail(402, 'O Atendente IA só pode ser usado com um plano ativo. Assine um plano primeiro.');
  const name = String(b.name || '').trim().replace(/\s+/g, ' ').slice(0, 120);
  if (name.split(' ').length < 2) throw fail(400, 'Informe o nome completo.');
  const email = String(b.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw fail(400, 'E-mail inválido.');
  const doc = validDoc(b.doc);
  if (!doc) throw fail(400, 'CPF ou CNPJ inválido.');
  const phone = String(b.phone || '').replace(/\D/g, '').slice(0, 13);
  const recent = db.prepare("SELECT COUNT(*) AS n FROM payments WHERE user_id = ? AND created_at > datetime('now', '-1 hour')").get(req.user.id).n;
  if (recent >= 10) throw fail(429, 'Muitas tentativas de pagamento. Espere um pouco e tente de novo.');

  if (kind === 'numbers' && !offer.amount_cents) throw fail(400, 'Este aumento não tem valor a pagar.');
  const annual = kind === 'plan' && b.period === 'anual';
  if (annual && !item.annual_price_cents) throw fail(400, 'Este plano não tem opção anual.');
  // Números de WhatsApp a mais que os do plano: cada um custa o valor de "número extra" por mês (x12 no anual).
  const numbers = kind === 'plan' ? Math.min(item.max_connections + 50, Math.max(item.max_connections, Math.round(Number(b.numbers) || item.max_connections))) : 0;
  const extra = kind === 'plan' ? numbers - item.max_connections : 0;
  const extraCents = extra * platform().extra_number_cents * (annual ? 12 : 1);
  const amount = kind === 'numbers' ? offer.amount_cents : (annual ? item.annual_price_cents : item.price_cents) + extraCents;
  const description = kind === 'numbers'
    ? `Zayed AI · ${offer.add} ${offer.add === 1 ? 'número extra' : 'números extras'} no plano ${item.name} (total ${offer.total} números, até ${String(offer.plan_until).slice(0, 10).split('-').reverse().join('/')})`
    : kind === 'plan'
    ? `Zayed AI · Plano ${item.name} (${annual ? 'anual, 365 dias' : `${item.days} dias`})${extra ? ` + ${extra} ${extra === 1 ? 'número extra' : 'números extras'}` : ''}`
    : kind === 'ai_pack' ? `Zayed AI · Atendente IA: ${item.credits.toLocaleString('pt-BR')} respostas`
    : `Zayed AI · ${item.tokens.toLocaleString('pt-BR')} tokens de voz`;
  const payer = { name, email, doc, phone, ...(kind === 'pack' ? { tokens: item.tokens, ...(item.zv ? { zv: true } : {}) } : {}), ...(kind === 'ai_pack' ? { credits: item.credits } : {}), ...(annual ? { annual: true } : {}), ...(extra ? { extra_numbers: extra } : {}), ...(kind === 'numbers' ? { extra_total: offer.extra, numbers_total: offer.total } : {}) };
  const { lastInsertRowid } = db
    .prepare('INSERT INTO payments (user_id, kind, item_id, description, amount_cents, provider, payer) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(req.user.id, kind, item.id, description, amount, 'pending', JSON.stringify(payer));
  const pay = db.prepare('SELECT * FROM payments WHERE id = ?').get(lastInsertRowid);
  if (b.method === 'card') {
    await payByCard(pay, payer, b.card || {});
    return res.status(201).json(paymentOut(db.prepare('SELECT * FROM payments WHERE id = ?').get(pay.id)));
  }
  try {
    const pix = await createPix(pay, payer);
    db.prepare('UPDATE payments SET provider = ?, provider_id = ?, pix_code = ?, pix_qr = ?, expires_at = ? WHERE id = ?')
      .run(pix.provider, pix.provider_id, pix.pix_code, pix.pix_qr, sqlTime(pix.expires), pay.id);
  } catch (e) {
    db.prepare("UPDATE payments SET status = 'failed' WHERE id = ?").run(pay.id);
    throw e;
  }
  res.status(201).json(paymentOut(db.prepare('SELECT * FROM payments WHERE id = ?').get(pay.id)));
}));

billingRouter.get('/billing/payments/:id', ownerOnly, wrap(async (req, res) => {
  const p = db.prepare('SELECT * FROM payments WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!p) throw fail(404, 'Pagamento não encontrado.');
  res.json(paymentOut(await refresh(p)));
}));

// Só no modo de teste: simula o Pix pago.
billingRouter.post('/billing/payments/:id/fake-pay', ownerOnly, wrap(async (req, res) => {
  if (!FAKE_PAY()) throw fail(404, 'Rota não encontrada.');
  const p = db.prepare("SELECT * FROM payments WHERE id = ? AND user_id = ? AND provider = 'fake'").get(req.params.id, req.user.id);
  if (!p) throw fail(404, 'Pagamento não encontrado.');
  settlePayment(p.id, 'teste');
  res.json(paymentOut(db.prepare('SELECT * FROM payments WHERE id = ?').get(p.id)));
}));

// ---------- administração da plataforma ----------
const superOnly = (req, res, next) =>
  req.role !== 'agent' && req.member.id === req.user.id && isSuper(req.user) ? next() : res.status(403).json({ error: 'Só o administrador da plataforma pode fazer isso.' });

const int = (v, min = 0, max = 1e9) => Math.min(max, Math.max(min, Math.round(Number(v) || 0)));

billingRouter.get('/admin/overview', superOnly, (req, res) => {
  const p = platform();
  const accounts = db.prepare(`SELECT id, name, email, created_at, plan_id, plan_until, plan_tokens, extra_tokens, unlimited, on_trial, platform_admin
    FROM users WHERE account_id IS NULL AND parent_id IS NULL ORDER BY id DESC LIMIT 500`).all();
  const members = db.prepare('SELECT id, account_id, name, email, role, active FROM users WHERE account_id IS NOT NULL ORDER BY id').all();
  const plans = db.prepare('SELECT * FROM plans ORDER BY position, price_cents').all();
  const name = Object.fromEntries(plans.map((x) => [x.id, x.name]));
  res.json({
    me_principal: isPrincipal(req.user),
    settings: { ...p, eleven_key: undefined, eleven_key_hint: p.eleven_key ? `••••${p.eleven_key.slice(-4)}` : '', eleven_env: !!process.env.ELEVENLABS_API_KEY,
      anthropic_key: undefined, anthropic_key_hint: p.anthropic_key ? `••••${p.anthropic_key.slice(-4)}` : '', anthropic_env: !!process.env.ANTHROPIC_API_KEY,
      zayedvoz_key: undefined, zayedvoz_coupon: undefined, minimax_key: undefined, minimax_key_hint: p.minimax_key ? `••••${p.minimax_key.slice(-4)}` : '', minimax_env: !!process.env.MINIMAX_API_KEY },
    payment: {
      mercadopago: !!MP_TOKEN(),
      fake: FAKE_PAY(),
      public_url: process.env.PUBLIC_URL || '',
      source: MP_SOURCE(),
      account: mpSetting('mp_token') ? mpSetting('mp_account') : '',
      hint: MP_TOKEN() ? `${MP_TOKEN().slice(0, 8)}••••${MP_TOKEN().slice(-4)}` : '',
      notify_url: notifyUrl(),
      public_key: MP_PUBLIC_KEY(),
      card: cardReady(),
      can_edit: isPrincipal(req.user),
    },
    plans: plans.map(planOut),
    packs: db.prepare('SELECT * FROM token_packs ORDER BY tokens').all().map(packOut),
    ai_packs: db.prepare('SELECT * FROM ai_packs ORDER BY credits').all().map(aiPackOut),
    ai_cost: aiCostReport(p),
    ai_balance: aiBalance(p),
    accounts: accounts.map((a) => {
      const st = billingState(a.id);
      return { id: a.id, name: a.name, email: a.email, created_at: a.created_at, plan: name[a.plan_id] || null, plan_until: a.plan_until,
        active: st.active, trial: st.trial, trial_ended: st.trial_ended, super: st.super, principal: st.principal, platform_admin: !!a.platform_admin, unlimited: !!a.unlimited,
        tokens: a.plan_tokens + a.extra_tokens, ai_credits: accountRow(a.id).ai_credits || 0, members: members.filter((m) => m.account_id === a.id),
        numbers: st.active && !st.unlimited && !st.super ? st.limits.connections : null, extra_numbers: st.extra_numbers || 0, numbers_offer: st.numbers_offer };
    }),
    payments: db.prepare(`SELECT p.*, u.name AS user_name, u.email AS user_email FROM payments p JOIN users u ON u.id = p.user_id
      ORDER BY p.id DESC LIMIT 100`).all().map((x) => ({ ...paymentOut(x), user_name: x.user_name, user_email: x.user_email })),
    revenue_30d: db.prepare("SELECT COALESCE(SUM(amount_cents), 0) AS c FROM payments WHERE status = 'paid' AND paid_at > datetime('now', '-30 days')").get().c,
  });
});

billingRouter.put('/admin/settings', superOnly, wrap(async (req, res) => {
  const b = req.body || {};
  if (b.trial_hours !== undefined) setPlatform('trial_hours', int(b.trial_hours, 0, 2160));
  else if (b.trial_days !== undefined) setPlatform('trial_hours', int(b.trial_days, 0, 90) * 24);
  if (b.trial_tokens !== undefined) setPlatform('trial_tokens', int(b.trial_tokens, 0, 1e7));
  if (b.trial_plan_id !== undefined) {
    if (!db.prepare('SELECT 1 FROM plans WHERE id = ?').get(Number(b.trial_plan_id))) throw fail(400, 'Plano de teste não existe.');
    setPlatform('trial_plan_id', Number(b.trial_plan_id));
  }
  if (b.clone_cost !== undefined) setPlatform('clone_cost', int(b.clone_cost, 0, 1e7));
  if (b.extra_number_price !== undefined) setPlatform('extra_number_cents', int(Number(String(b.extra_number_price).replace(',', '.')) * 100, 0, 1e7));
  if (b.eleven_key !== undefined) setPlatform('eleven_key', String(b.eleven_key).trim().slice(0, 200));
  if (b.minimax_key !== undefined) setPlatform('minimax_key', String(b.minimax_key).trim().slice(0, 600));
  if (b.anthropic_key !== undefined) setPlatform('anthropic_key', String(b.anthropic_key).trim().slice(0, 300));
  if (b.ai_reply_cost !== undefined) setPlatform('ai_reply_cost', int(b.ai_reply_cost, 0, 1e6));
  if (b.ai_learn_cost !== undefined) setPlatform('ai_learn_cost', int(b.ai_learn_cost, 0, 1e6));
  if (b.anthropic_low !== undefined) setPlatform('anthropic_low', Math.min(1e5, Math.max(0, Number(String(b.anthropic_low).replace(',', '.')) || 0)));
  if (b.anthropic_balance !== undefined) {
    setPlatform('anthropic_balance', Math.min(1e6, Math.max(0, Number(String(b.anthropic_balance).replace(/\s|US\$/g, '').replace(',', '.')) || 0)));
    setPlatform('anthropic_balance_at', new Date().toISOString().slice(0, 19).replace('T', ' '));
    setPlatform('anthropic_balance_from', db.prepare('SELECT COALESCE(MAX(id), 0) AS m FROM ai_ledger').get().m);
  }
  if (b.ai_learn_max !== undefined) setPlatform('ai_learn_max', int(b.ai_learn_max, 0, 1e6));
  if (b.ai_trial_credits !== undefined) setPlatform('ai_trial_credits', int(b.ai_trial_credits, 0, 1e5));
  if (b.ai_trial_chats !== undefined) setPlatform('ai_trial_chats', int(b.ai_trial_chats, 0, 1000));
  if (b.ai_trial_per_chat !== undefined) setPlatform('ai_trial_per_chat', int(b.ai_trial_per_chat, 5, 1000));
  if (b.ai_usd_brl !== undefined) setPlatform('ai_usd_brl', Math.min(50, Math.max(1, Number(String(b.ai_usd_brl).replace(',', '.')) || 5.5)));
  if (b.clone_provider !== undefined) setPlatform('clone_provider', b.clone_provider === 'minimax' ? 'minimax' : 'eleven');
  const dec = (v, max) => Math.min(max, Math.max(0, Number(String(v).replace(/\./g, '').replace(',', '.')) || 0));
  if (b.cost_eleven_1k !== undefined) setPlatform('cost_eleven_1k', dec(b.cost_eleven_1k, 1000));
  if (b.cost_minimax_1k !== undefined) setPlatform('cost_minimax_1k', dec(b.cost_minimax_1k, 1000));
  if (b.cost_minimax_clone !== undefined) setPlatform('cost_minimax_clone', dec(b.cost_minimax_clone, 10000));
  if (b.cost_zayedvoz_1k !== undefined) setPlatform('cost_zayedvoz_1k', dec(b.cost_zayedvoz_1k, 1000));
  if (b.margin_pct !== undefined) setPlatform('margin_pct', int(b.margin_pct, 0, 1000));
  if (b.minimax_low !== undefined) setPlatform('minimax_low', dec(b.minimax_low, 1e6));
  if (b.eleven_low_pct !== undefined) setPlatform('eleven_low_pct', int(b.eleven_low_pct, 0, 90));
  if (b.minimax_balance !== undefined) {
    setPlatform('minimax_balance', dec(b.minimax_balance, 1e7));
    setPlatform('minimax_balance_at', new Date().toISOString().slice(0, 19).replace('T', ' '));
  }
  if (b.aff_pct !== undefined) setPlatform('aff_pct', int(b.aff_pct, 0, 90));
  if (b.auto_price && !tokenPrice()) throw fail(400, 'Informe quanto você paga por 1.000 caracteres para o preço automático funcionar.');
  if (b.auto_price !== undefined) setPlatform('auto_price', b.auto_price ? 1 : 0);
  let priced = null;
  if (platform().auto_price) {
    priced = applyAutoPrice();
  }
  res.json({ ok: true, priced });
}));

// ---------- programa de parceiros (administração) ----------
billingRouter.get('/admin/affiliates', superOnly, (req, res) => {
  const rows = db.prepare(`SELECT u.id, u.name, u.email, u.aff_status, u.aff_pix, u.aff_requested_at, u.ref_code,
      (SELECT COUNT(*) FROM users r WHERE r.referred_by = u.id) AS referred,
      (SELECT COUNT(*) FROM commissions c WHERE c.affiliate_id = u.id) AS converted,
      (SELECT COALESCE(SUM(amount_cents), 0) FROM commissions c WHERE c.affiliate_id = u.id AND c.status = 'pending') AS pending_cents,
      (SELECT COALESCE(SUM(amount_cents), 0) FROM commissions c WHERE c.affiliate_id = u.id AND c.status = 'paid') AS paid_cents
    FROM users u WHERE u.account_id IS NULL AND u.aff_status != '' ORDER BY (u.aff_status = 'pending') DESC, u.aff_requested_at DESC`).all();
  const commissions = db.prepare(`SELECT c.*, a.name AS affiliate_name, a.aff_pix, r.name AS referred_name FROM commissions c
    JOIN users a ON a.id = c.affiliate_id LEFT JOIN users r ON r.id = c.referred_id ORDER BY (c.status = 'pending') DESC, c.id DESC LIMIT 200`).all();
  res.json({ pct: platform().aff_pct, affiliates: rows, commissions });
});
billingRouter.post('/admin/affiliates/:id', superOnly, wrap(async (req, res) => {
  const u = db.prepare("SELECT * FROM users WHERE id = ? AND account_id IS NULL AND aff_status != ''").get(req.params.id);
  if (!u) throw fail(404, 'Pedido não encontrado.');
  const action = req.body?.action;
  if (action === 'approve') {
    let code = u.ref_code;
    if (!code) {
      do code = crypto.randomBytes(4).toString('hex').toUpperCase();
      while (db.prepare('SELECT 1 FROM users WHERE ref_code = ?').get(code));
    }
    db.prepare("UPDATE users SET aff_status = 'approved', ref_code = ?, aff_decided_at = datetime('now') WHERE id = ?").run(code, u.id);
  } else if (action === 'reject') {
    db.prepare("UPDATE users SET aff_status = 'rejected', aff_decided_at = datetime('now') WHERE id = ?").run(u.id);
  } else throw fail(400, 'Ação inválida.');
  res.json({ ok: true });
}));
billingRouter.post('/admin/commissions/:id', superOnly, wrap(async (req, res) => {
  const st = { paid: 'paid', pending: 'pending', cancel: 'canceled' }[req.body?.action];
  if (!st) throw fail(400, 'Ação inválida.');
  const r = db.prepare(`UPDATE commissions SET status = ?, paid_at = ${st === 'paid' ? "datetime('now')" : 'NULL'} WHERE id = ?`).run(st, req.params.id);
  if (!r.changes) throw fail(404, 'Comissão não encontrada.');
  res.json({ ok: true });
}));

// ---------- Mercado Pago colado no painel (só o administrador principal) ----------
const principalOnly = (req, res, next) =>
  req.role !== 'agent' && req.member.id === req.user.id && isPrincipal(req.user) ? next() : res.status(403).json({ error: 'Só o administrador principal pode mexer no recebimento.' });

billingRouter.put('/admin/mercadopago', principalOnly, wrap(async (req, res) => {
  const token = String(req.body?.token || '').trim();
  const base = String(req.body?.api_base || '').trim().replace(/\/+$/, '').slice(0, 300);
  const pk = String(req.body?.public_key || '').trim();
  if (pk) {
    if (pk.startsWith('TEST-')) throw fail(400, 'Essa é a Public Key de teste. Use a de produção (começa com APP_USR-).');
    if (!/^APP_USR-[0-9a-f-]{20,}$/i.test(pk) && !(process.env.WA_FAKE === '1' && pk.startsWith('TESTE'))) throw fail(400, 'A Public Key de produção começa com APP_USR- (fica logo acima do Access Token, em Credenciais de produção).');
  }
  if (token) {
    const fakeOk = process.env.WA_FAKE === '1' && token.startsWith('TESTE');
    if (!/^APP_USR-[\w-]{20,}$/.test(token) && !fakeOk) {
      throw fail(400, token.startsWith('TEST-')
        ? 'Esse é um token de teste. Use o Access Token de produção (começa com APP_USR-).'
        : 'Cole o Access Token de produção do Mercado Pago (começa com APP_USR-).');
    }
    // Confere o token direto no Mercado Pago antes de guardar.
    let who = { nickname: 'Conta de teste' };
    if (!fakeOk) {
      let r;
      try {
        r = await fetch(`${MP}/users/me`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) });
      } catch {
        throw fail(MP_ERR, 'Não consegui falar com o Mercado Pago agora. Tente de novo em instantes.');
      }
      who = await r.json().catch(() => ({}));
      if (!r.ok) throw fail(400, 'O Mercado Pago não aceitou esse token. Confira se copiou o Access Token de produção inteiro.');
    }
    setPlatform('mp_token', token);
    setPlatform('mp_account', [who.nickname, who.email].filter(Boolean).join(' · ').slice(0, 120));
  } else if (!MP_TOKEN()) throw fail(400, 'Cole o Access Token do Mercado Pago.');
  if (pk) setPlatform('mp_public_key', pk);
  // Endereço do painel visto pelo navegador (com a ponte PHP, se houver): é por ele que o aviso do Pix chega.
  if (/^https:\/\/[^\s"'<>]+$/.test(base)) setPlatform('mp_notify_base', base);
  res.json({ ok: true });
}));

billingRouter.delete('/admin/mercadopago', principalOnly, wrap(async (req, res) => {
  db.prepare(`DELETE FROM platform WHERE key IN (${MP_KEYS.map(() => '?').join(',')})`).run(...MP_KEYS);
  res.json({ ok: true });
}));

function planFields(b) {
  const name = String(b.name || '').trim().slice(0, 60);
  if (!name) throw fail(400, 'Dê um nome ao plano.');
  const price = int(b.price_cents, 100, 1e8);
  return [name, String(b.description || '').trim().slice(0, 200), price, int(b.days || 30, 1, 366), int(b.max_connections, 1, 50), int(b.max_members, 1, 500),
    b.voice ? 1 : 0, int(b.max_voices, 0, 100), int(b.monthly_tokens, 0, 1e8), b.featured ? 1 : 0, b.active === false ? 0 : 1, int(b.position, 0, 999),
    String(b.features || '').split('\n').map((x) => x.trim().slice(0, 140)).filter(Boolean).slice(0, 20).join('\n'),
    b.annual_price_cents ? int(b.annual_price_cents, 100, 1e9) : 0,
    Object.keys(PLAN_FEATURES).filter((k) => b.allows && b.allows[k] === false).join(',')];
}
billingRouter.post('/admin/plans', superOnly, wrap(async (req, res) => {
  const { lastInsertRowid } = db.prepare(`INSERT INTO plans (name, description, price_cents, days, max_connections, max_members, voice, max_voices, monthly_tokens, featured, active, position, features, annual_price_cents, blocked)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(...planFields(req.body || {}));
  res.status(201).json(planOut(db.prepare('SELECT * FROM plans WHERE id = ?').get(lastInsertRowid)));
}));
billingRouter.put('/admin/plans/:id', superOnly, wrap(async (req, res) => {
  const r = db.prepare(`UPDATE plans SET name = ?, description = ?, price_cents = ?, days = ?, max_connections = ?, max_members = ?, voice = ?, max_voices = ?,
    monthly_tokens = ?, featured = ?, active = ?, position = ?, features = ?, annual_price_cents = ?, blocked = ? WHERE id = ?`).run(...planFields(req.body || {}), req.params.id);
  if (!r.changes) throw fail(404, 'Plano não encontrado.');
  res.json(planOut(db.prepare('SELECT * FROM plans WHERE id = ?').get(req.params.id)));
}));

function packFields(b) {
  return [int(b.tokens, 100, 1e9), int(b.price_cents, 100, 1e8), b.featured ? 1 : 0, b.active === false ? 0 : 1];
}
billingRouter.post('/admin/packs', superOnly, wrap(async (req, res) => {
  const { lastInsertRowid } = db.prepare('INSERT INTO token_packs (tokens, price_cents, featured, active) VALUES (?, ?, ?, ?)').run(...packFields(req.body || {}));
  res.status(201).json(packOut(db.prepare('SELECT * FROM token_packs WHERE id = ?').get(lastInsertRowid)));
}));
billingRouter.put('/admin/packs/:id', superOnly, wrap(async (req, res) => {
  const r = db.prepare('UPDATE token_packs SET tokens = ?, price_cents = ?, featured = ?, active = ? WHERE id = ?').run(...packFields(req.body || {}), req.params.id);
  if (!r.changes) throw fail(404, 'Pacote não encontrado.');
  res.json(packOut(db.prepare('SELECT * FROM token_packs WHERE id = ?').get(req.params.id)));
}));

function aiPackFields(b) {
  return [int(b.credits, 1, 1e7), int(b.price_cents, 100, 1e8), b.featured ? 1 : 0, b.active === false ? 0 : 1];
}
billingRouter.post('/admin/ai-packs', superOnly, wrap(async (req, res) => {
  const { lastInsertRowid } = db.prepare('INSERT INTO ai_packs (credits, price_cents, featured, active) VALUES (?, ?, ?, ?)').run(...aiPackFields(req.body || {}));
  res.status(201).json(aiPackOut(db.prepare('SELECT * FROM ai_packs WHERE id = ?').get(lastInsertRowid)));
}));
billingRouter.put('/admin/ai-packs/:id', superOnly, wrap(async (req, res) => {
  const r = db.prepare('UPDATE ai_packs SET credits = ?, price_cents = ?, featured = ?, active = ? WHERE id = ?').run(...aiPackFields(req.body || {}), req.params.id);
  if (!r.changes) throw fail(404, 'Pacote não encontrado.');
  res.json(aiPackOut(db.prepare('SELECT * FROM ai_packs WHERE id = ?').get(req.params.id)));
}));

/** Saldo estimado da Anthropic = valor informado na última recarga menos o custo real registrado desde então.
 *  owed_usd: quanto custariam os créditos que os clientes ainda têm para usar (pela média real por resposta). */
export function aiBalance(p = platform()) {
  const avg = db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(usd), 0) AS usd FROM (SELECT usd FROM ai_ledger WHERE kind = 'ai_reply' AND usd > 0 ORDER BY id DESC LIMIT 100)").get(); // só as últimas: o preço muda quando troca o modelo
  const perCredit = avg.n ? avg.usd / avg.n : 0.001;
  const credits = db.prepare('SELECT COALESCE(SUM(ai_credits), 0) AS c FROM users WHERE account_id IS NULL AND unlimited = 0 AND ai_credits > 0').get().c;
  const owed = Math.round(credits * perCredit * 100) / 100;
  if (!p.anthropic_balance_at) return { informed: null, owed_usd: owed, owed_credits: credits };
  const used = db.prepare('SELECT COALESCE(SUM(usd), 0) AS u FROM ai_ledger WHERE id > ?').get(p.anthropic_balance_from).u; // só o que veio depois da recarga informada
  const left = Math.round((p.anthropic_balance - used) * 100) / 100;
  return { informed: p.anthropic_balance, informed_at: p.anthropic_balance_at, used: Math.round(used * 100) / 100, left, owed_usd: owed, owed_credits: credits, low: left < p.anthropic_low, short: owed > left };
}
const usd = (v) => 'US$ ' + Number(v).toFixed(2).replace('.', ',');
/** Avisos do saldo da Anthropic (só para o administrador da plataforma). */
export function aiBalanceAlerts() {
  if (localAi() || !aiReady()) return []; // na IA própria não há saldo da Anthropic
  const p = platform();
  const b = aiBalance(p);
  const href = '/app/admin?aba=ia';
  if (b.informed === null) return [{ id: 'anthropic-bal-none', level: 'info', action: 'Informar saldo', href,
    text: 'Informe o saldo da sua conta da Anthropic na aba Atendente IA, para o sistema acompanhar o gasto do Claude e avisar antes de acabar.' }];
  const out = [];
  if (b.low) out.push({ id: `anthropic-low-${Math.floor(b.left)}`, level: 'warn', action: 'Ver saldo', href,
    text: `O saldo estimado da Anthropic está em ${usd(b.left)}. Recarregue lá: quando acabar, o Atendente IA dos clientes para de responder.` });
  if (b.short) out.push({ id: `anthropic-short-${Math.floor(b.owed_usd)}`, level: 'warn', action: 'Ver saldo', href,
    text: `Os créditos da IA que seus clientes ainda podem usar (${b.owed_credits.toLocaleString('pt-BR')}) custam cerca de ${usd(b.owed_usd)} no Claude, mais que o saldo estimado da Anthropic (${usd(b.left)}). Recarregue lá para cobrir.` });
  return out;
}

/** Quanto a IA custou de verdade (Claude) nos últimos 30 dias, para o administrador definir os preços. */
function aiCostReport(p = platform()) {
  const r = db.prepare(`SELECT COALESCE(SUM(usd), 0) AS usd,
      COALESCE(SUM(CASE WHEN kind = 'ai_reply' THEN 1 ELSE 0 END), 0) AS replies,
      COALESCE(SUM(CASE WHEN kind = 'ai_reply' THEN usd ELSE 0 END), 0) AS reply_usd
    FROM ai_ledger WHERE created_at > datetime('now', '-30 days')`).get();
  const sold = db.prepare("SELECT COALESCE(SUM(amount_cents), 0) AS c FROM payments WHERE kind = 'ai_pack' AND status = 'paid' AND paid_at > datetime('now', '-30 days')").get().c;
  const brl = (usd) => Math.round(usd * p.ai_usd_brl * 100);
  return {
    cost_cents: brl(r.usd), replies: r.replies, sold_cents: sold,
    // Média real por resposta; sem uso ainda, a estimativa (~US$ 0,001 por resposta com o Claude Haiku 5.5).
    per_reply_cents: r.replies ? brl(r.reply_usd / r.replies) : brl(0.001), estimated: !r.replies,
  };
}

// Ajustes manuais numa conta: dar plano/dias, tokens, liberar tudo ou tirar o plano.
billingRouter.post('/admin/accounts/:id', superOnly, wrap(async (req, res) => {
  const a = db.prepare('SELECT * FROM users WHERE id = ? AND account_id IS NULL').get(req.params.id);
  if (!a) throw fail(404, 'Conta não encontrada.');
  const b = req.body || {};
  if (b.plan_id) {
    const plan = db.prepare('SELECT * FROM plans WHERE id = ?').get(Number(b.plan_id));
    if (!plan) throw fail(400, 'Plano não existe.');
    grantPlan(a.id, plan, (Number(b.days) > 0 ? int(b.days, 1, 3660) : plan.days), `Plano ${plan.name} liberado pelo administrador`);
  }
  if (b.tokens) {
    const n = int(Math.abs(b.tokens), 1, 1e9) * (b.tokens < 0 ? -1 : 1);
    if (n < 0) {
      const take = Math.min(-n, a.extra_tokens + a.plan_tokens);
      const fromExtra = Math.min(a.extra_tokens, take);
      db.prepare('UPDATE users SET extra_tokens = extra_tokens - ?, plan_tokens = plan_tokens - ? WHERE id = ?').run(fromExtra, take - fromExtra, a.id);
      ledger(a.id, -take, 'admin', 'Removidos pelo administrador');
    } else grantTokens(a.id, n, 'admin', 'Dados pelo administrador');
  }
  if (b.ai_credits_add !== undefined && Number(b.ai_credits_add)) {
    const n = Math.round(Number(b.ai_credits_add));
    const cur = a.ai_credits || 0;
    const d = n < 0 ? -Math.min(cur, -n) : Math.min(n, 1e7);
    if (d) grantAi(a.id, d, 'admin', d > 0 ? 'Dados pelo administrador' : 'Removidos pelo administrador');
  }
  if (b.unlimited !== undefined) db.prepare('UPDATE users SET unlimited = ? WHERE id = ?').run(b.unlimited ? 1 : 0, a.id);
  // Mais horas de teste grátis: soma ao fim do teste (ou a partir de agora, se já acabou). Só para quem está ou estava no teste.
  if (b.trial_hours !== undefined) {
    const h = int(b.trial_hours, 1, 720);
    if (!a.on_trial) throw fail(400, 'Esta conta não está em teste grátis.');
    const planId = a.plan_id || platform().trial_plan_id;
    db.prepare(`UPDATE users SET plan_id = ?, plan_until = datetime(MAX(COALESCE(plan_until, datetime('now')), datetime('now')), ?) WHERE id = ?`)
      .run(planId, `+${h} hours`, a.id);
  }
  if (b.end_plan) db.prepare("UPDATE users SET plan_until = datetime('now', '-1 second') WHERE id = ?").run(a.id); // encerrar um teste conta como "teste acabou"
  res.json(billingState(a.id));
}));

// Aumentar (ou diminuir) os números de WhatsApp de um cliente no meio do plano.
billingRouter.get('/admin/accounts/:id/numbers', superOnly, wrap(async (req, res) => {
  const q = numbersQuote(Number(req.params.id), req.query.total);
  if (!q) throw fail(400, 'Essa conta não tem um plano pago ativo.');
  res.json(q);
}));
billingRouter.post('/admin/accounts/:id/numbers', superOnly, wrap(async (req, res) => {
  const a = db.prepare('SELECT * FROM users WHERE id = ? AND account_id IS NULL').get(req.params.id);
  if (!a) throw fail(404, 'Conta não encontrada.');
  const b = req.body || {};
  if (b.mode === 'cancel') {
    db.prepare("UPDATE users SET numbers_offer = '' WHERE id = ?").run(a.id);
    return res.json({ ok: true });
  }
  const q = numbersQuote(a.id, b.total);
  if (!q) throw fail(400, 'Essa conta não tem um plano pago ativo. Dê ou renove um plano primeiro.');
  if (q.add === 0) throw fail(400, `O cliente já tem ${q.total} ${q.total === 1 ? 'número' : 'números'}.`);
  // Sem cobrança (diminuir, ou já recebido por fora): muda na hora.
  if (b.mode === 'free' || q.add < 0) {
    db.prepare("UPDATE users SET extra_numbers = ?, numbers_offer = '' WHERE id = ?").run(q.extra, a.id);
    return res.json({ ok: true, applied: true, total: q.total });
  }
  // Com cobrança: o cliente vê o aviso no painel e paga por Pix ou cartão; ao confirmar, os números são liberados.
  const amount = b.amount !== undefined && String(b.amount).trim() !== '' ? int(Number(String(b.amount).replace(/\./g, '').replace(',', '.')) * 100, 100, 1e8) : q.amount_cents;
  if (!amount) throw fail(400, 'Defina um valor para a cobrança, ou libere sem cobrar.');
  db.prepare('UPDATE users SET numbers_offer = ? WHERE id = ?').run(JSON.stringify({ ...q, amount_cents: amount, amount: reais(amount), created_at: new Date().toISOString() }), a.id);
  res.json({ ok: true, charged: true, amount: reais(amount) });
}));

// Pagamento recebido por fora (transferência, dinheiro): libera na mão.
billingRouter.post('/admin/payments/:id/settle', superOnly, wrap(async (req, res) => {
  const p = db.prepare('SELECT * FROM payments WHERE id = ?').get(req.params.id);
  if (!p) throw fail(404, 'Pagamento não encontrado.');
  if (!settlePayment(p.id, 'confirmado pelo administrador')) throw fail(400, 'Este pagamento já foi liberado ou falhou.');
  res.json({ ok: true });
}));
