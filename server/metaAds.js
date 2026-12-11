// Meta Ads: liga a conta de anúncios (token colado ou login com Facebook) e junta o gasto
// de cada campanha às vendas que chegaram com a UTM daquela campanha.
import { Router } from 'express';
import crypto from 'node:crypto';
import { db } from './db.js';
import { adminOnly } from './auth.js';

const GRAPH = `https://graph.facebook.com/${process.env.META_GRAPH_VERSION || 'v24.0'}`;
const DIALOG = `https://www.facebook.com/${process.env.META_GRAPH_VERSION || 'v24.0'}/dialog/oauth`;
const SCOPE = 'ads_read,business_management';

db.exec(`
  CREATE TABLE IF NOT EXISTS meta_ads (
    user_id     INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    token       TEXT,
    expires_at  TEXT,
    fb_name     TEXT,
    app_id      TEXT,
    app_secret  TEXT,
    config_id   TEXT,
    accounts    TEXT NOT NULL DEFAULT '[]',  -- [{id, name, currency}]
    selected    TEXT NOT NULL DEFAULT '[]',  -- ids das contas usadas nas métricas
    oauth_state TEXT,
    oauth_redirect TEXT,
    oauth_return   TEXT,
    updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

const wrap = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (!err.status) console.error('[meta]', err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Erro interno. Tente novamente.' });
  }
};
const fail = (status, message) => Object.assign(new Error(message), { status });
const rowOf = (uid) => {
  db.prepare('INSERT OR IGNORE INTO meta_ads (user_id) VALUES (?)').run(uid);
  return db.prepare('SELECT * FROM meta_ads WHERE user_id = ?').get(uid);
};
const json = (s, d) => {
  try {
    return JSON.parse(s);
  } catch {
    return d;
  }
};

// ---------- modo de teste (WA_FAKE=1 e token começando com TESTE) ----------
const fake = (token) => process.env.WA_FAKE === '1' && String(token || '').startsWith('TESTE');
function fakeGraph(pathname) {
  if (pathname.startsWith('/me/adaccounts')) {
    return { data: [{ id: 'act_111', name: 'Conta principal', currency: 'BRL', account_status: 1 }, { id: 'act_222', name: 'Conta de testes', currency: 'BRL', account_status: 1 }] };
  }
  if (pathname.startsWith('/me')) return { id: '999', name: 'Pessoa de Teste' };
  if (pathname.includes('/insights')) {
    return {
      data: [
        { campaign_id: '120001', campaign_name: 'Black Friday - Conversão', spend: '350.40', impressions: '42000', clicks: '910' },
        { campaign_id: '120002', campaign_name: 'Remarketing WhatsApp', spend: '120.00', impressions: '15000', clicks: '400' },
      ],
    };
  }
  return {};
}

/** Chamada à Graph API da Meta. */
async function graph(token, pathname, params = {}) {
  if (fake(token)) return fakeGraph(pathname);
  const u = new URL(GRAPH + pathname);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, typeof v === 'string' ? v : JSON.stringify(v));
  u.searchParams.set('access_token', token);
  const r = await fetch(u, { signal: AbortSignal.timeout(20000) }).catch(() => null);
  if (!r) throw fail(422, 'Não foi possível falar com a Meta agora. Tente de novo.');
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) {
    const code = j.error?.code;
    if (code === 190) throw fail(400, 'O token da Meta é inválido ou venceu. Conecte de novo.');
    if (code === 200 || code === 10) throw fail(400, 'Esse token não tem permissão para ler anúncios (ads_read).');
    throw fail(400, `A Meta recusou: ${j.error?.message || `erro ${r.status}`}`);
  }
  return j;
}

/** Troca um token curto por um de ~60 dias (precisa do app). */
async function longLived(row, token) {
  if (!row.app_id || !row.app_secret || fake(token)) return { token, expires: null };
  const u = new URL(`${GRAPH}/oauth/access_token`);
  u.searchParams.set('grant_type', 'fb_exchange_token');
  u.searchParams.set('client_id', row.app_id);
  u.searchParams.set('client_secret', row.app_secret);
  u.searchParams.set('fb_exchange_token', token);
  const j = await fetch(u, { signal: AbortSignal.timeout(20000) }).then((r) => r.json()).catch(() => ({}));
  if (!j.access_token) return { token, expires: null };
  return { token: j.access_token, expires: j.expires_in ? new Date(Date.now() + j.expires_in * 1000).toISOString() : null };
}

/** Confere o token, busca o nome e as contas de anúncio, e guarda. */
async function saveToken(uid, token, expires = null, accountId = '') {
  const row = rowOf(uid);
  const lived = expires ? { token, expires } : await longLived(row, token);
  const me = await graph(lived.token, '/me', { fields: 'id,name' });
  const acc = await graph(lived.token, '/me/adaccounts', { fields: 'id,name,currency,account_status', limit: '200' });
  const accounts = (acc.data || []).map((a) => ({ id: a.id, name: a.name || a.id, currency: a.currency || 'BRL' }));
  let selected;
  if (accountId) {
    // Conta escolhida pelo ID: confere se o token enxerga e usa só ela nas métricas.
    const id = `act_${String(accountId).replace(/^act_/i, '').replace(/\D/g, '')}`;
    if (!accounts.some((a) => a.id === id)) {
      const one = await graph(lived.token, `/${id}`, { fields: 'id,name,currency' }).catch(() => null);
      if (!one?.id) throw fail(400, `Esse token não tem acesso à conta de anúncios ${id}.`);
      accounts.unshift({ id: one.id, name: one.name || one.id, currency: one.currency || 'BRL' });
    }
    selected = [id];
  } else {
    const keep = json(row.selected, []).filter((id) => accounts.some((a) => a.id === id));
    selected = keep.length ? keep : accounts.slice(0, 1).map((a) => a.id);
  }
  db.prepare(
    "UPDATE meta_ads SET token = ?, expires_at = ?, fb_name = ?, accounts = ?, selected = ?, updated_at = datetime('now') WHERE user_id = ?"
  ).run(lived.token, lived.expires, me.name || '', JSON.stringify(accounts), JSON.stringify(selected), uid);
  cache.clear();
}

function status(uid) {
  const r = rowOf(uid);
  const selected = json(r.selected, []);
  return {
    connected: !!r.token,
    name: r.fb_name || '',
    expires_at: r.expires_at,
    accounts: json(r.accounts, []).map((a) => ({ ...a, selected: selected.includes(a.id) })),
    app: { app_id: r.app_id || '', has_secret: !!r.app_secret, config_id: r.config_id || '' },
  };
}

// ---------- gasto x vendas ----------
const cache = new Map(); // `${uid}|${from}|${to}` -> { at, rows }

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

export async function campaignReport(uid, from, to, mod) {
  const r = rowOf(uid);
  if (!r.token) return { connected: false };
  const key = `${uid}|${from}|${to}`;
  let rows = cache.get(key)?.at > Date.now() - 10 * 60 * 1000 ? cache.get(key).rows : null;
  if (!rows) {
    rows = [];
    for (const act of json(r.selected, [])) {
      const j = await graph(r.token, `/${act}/insights`, {
        level: 'campaign',
        fields: 'campaign_id,campaign_name,spend,impressions,clicks',
        time_range: { since: from, until: to },
        limit: '500',
      });
      for (const x of j.data || []) {
        rows.push({ id: x.campaign_id, name: x.campaign_name, account: act, spend: Math.round(Number(x.spend || 0) * 100), impressions: Number(x.impressions || 0), clicks: Number(x.clicks || 0) });
      }
    }
    cache.set(key, { at: Date.now(), rows });
  }
  // Vendas pagas no período, com a campanha da UTM.
  const orders = db
    .prepare(
      `SELECT utm_campaign, utm_content, utm_term, amount_cents FROM orders
        WHERE user_id = ? AND status = 'paid' AND date(paid_at, ?) BETWEEN ? AND ?`
    )
    .all(uid, mod, from, to);
  const report = rows.map((c) => ({ ...c, sales: 0, revenue: 0 }));
  let unmatched = { sales: 0, revenue: 0 };
  for (const o of orders) {
    const tags = [o.utm_campaign, o.utm_content, o.utm_term].filter(Boolean);
    const hit = tags.length
      ? report.find((c) => tags.some((t) => String(t).includes(c.id) || norm(t) === norm(c.name) || (norm(c.name).length > 3 && norm(t).includes(norm(c.name)))))
      : null;
    const target = hit || unmatched;
    target.sales++;
    target.revenue += o.amount_cents;
  }
  report.sort((a, b) => b.spend - a.spend);
  const spend = report.reduce((s, c) => s + c.spend, 0);
  const revenue = report.reduce((s, c) => s + c.revenue, 0);
  return { connected: true, campaigns: report, totals: { spend, revenue, sales: report.reduce((s, c) => s + c.sales, 0) }, other: unmatched };
}

// ---------- rotas ----------
export const metaRouter = Router();
export const metaPublic = Router();

metaRouter.get('/meta-ads', adminOnly, (req, res) => res.json(status(req.user.id)));

metaRouter.post('/meta-ads/token', adminOnly, wrap(async (req, res) => {
  const token = String(req.body?.token || '').trim();
  if (token.length < 20) throw fail(400, 'Cole o token de acesso da Meta.');
  const account = String(req.body?.account_id || '').trim();
  if (account && !/^(act_)?\d{3,25}$/i.test(account)) throw fail(400, 'O ID da conta de anúncios é "act_" seguido de números (ou só os números).');
  await saveToken(req.user.id, token, null, account);
  res.json(status(req.user.id));
}));

metaRouter.put('/meta-ads/app', adminOnly, wrap(async (req, res) => {
  const b = req.body || {};
  const appId = String(b.app_id || '').trim();
  if (!/^\d{6,25}$/.test(appId)) throw fail(400, 'O ID do app tem só números (veja no painel do app da Meta).');
  const row = rowOf(req.user.id);
  const secret = String(b.app_secret || '').trim();
  if (!secret && !row.app_secret) throw fail(400, 'Cole a chave secreta do app.');
  db.prepare("UPDATE meta_ads SET app_id = ?, app_secret = COALESCE(NULLIF(?, ''), app_secret), config_id = ?, updated_at = datetime('now') WHERE user_id = ?").run(
    appId,
    secret,
    String(b.config_id || '').trim().slice(0, 40),
    req.user.id
  );
  res.json(status(req.user.id));
}));

metaRouter.put('/meta-ads/accounts', adminOnly, wrap(async (req, res) => {
  const row = rowOf(req.user.id);
  const valid = json(row.accounts, []).map((a) => a.id);
  const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).filter((id) => valid.includes(id));
  db.prepare('UPDATE meta_ads SET selected = ? WHERE user_id = ?').run(JSON.stringify(ids), req.user.id);
  cache.clear();
  res.json(status(req.user.id));
}));

/** Gasto x vendas por campanha no período (datas locais AAAA-MM-DD + fuso da tela). */
metaRouter.get('/meta-ads/report', adminOnly, wrap(async (req, res) => {
  const ok = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
  const tz = Math.max(-840, Math.min(840, Number(req.query.tz) || 0));
  const today = new Date(Date.now() - tz * 60000).toISOString().slice(0, 10);
  const to = ok(req.query.to) ? req.query.to : today;
  const from = ok(req.query.from) ? req.query.from : new Date(Date.parse(to) - 29 * 86400000).toISOString().slice(0, 10);
  res.json(await campaignReport(req.user.id, from, to, `${-tz} minutes`));
}));

metaRouter.delete('/meta-ads', adminOnly, (req, res) => {
  db.prepare("UPDATE meta_ads SET token = NULL, expires_at = NULL, fb_name = NULL, accounts = '[]', selected = '[]' WHERE user_id = ?").run(req.user.id);
  cache.clear();
  res.json(status(req.user.id));
});

/** Endereço do login com Facebook. A tela manda o endereço de volta (redirect) e para onde voltar depois. */
metaRouter.post('/meta-ads/login', adminOnly, (req, res) => {
  const row = rowOf(req.user.id);
  if (!row.app_id || !row.app_secret) return res.status(400).json({ error: 'Salve o ID e a chave secreta do app antes.' });
  const redirect = String(req.body?.redirect_uri || '');
  if (!/^https:\/\//.test(redirect)) return res.status(400).json({ error: 'O login com Facebook só funciona com o painel publicado em https.' });
  const state = `${req.user.id}.${crypto.randomBytes(16).toString('hex')}`;
  // Só volta para o mesmo site do endereço de retorno (nada de mandar a pessoa para outro lugar).
  const origin = new URL(redirect).origin;
  const ret = String(req.body?.return_to || '');
  const returnTo = ret.startsWith(origin + '/') ? ret.slice(0, 300) : origin + '/';
  db.prepare('UPDATE meta_ads SET oauth_state = ?, oauth_redirect = ?, oauth_return = ? WHERE user_id = ?').run(state, redirect, returnTo, req.user.id);
  const u = new URL(DIALOG);
  u.searchParams.set('client_id', row.app_id);
  u.searchParams.set('redirect_uri', redirect);
  u.searchParams.set('state', state);
  if (row.config_id) u.searchParams.set('config_id', row.config_id);
  else u.searchParams.set('scope', SCOPE);
  res.json({ url: u.toString() });
});

/** Volta do Facebook: troca o código pelo token e leva a pessoa de volta ao painel. */
metaPublic.get('/meta-ads/callback', wrap(async (req, res) => {
  const state = String(req.query.state || '');
  const row = db.prepare('SELECT * FROM meta_ads WHERE oauth_state = ?').get(state);
  const back = (ok, msg = '') => {
    const to = row?.oauth_return || '/';
    const sep = to.includes('?') ? '&' : '?';
    res.redirect(`${to}${sep}meta=${ok ? 'ok' : 'erro'}${msg ? `&msg=${encodeURIComponent(msg)}` : ''}`);
  };
  if (!row || !state) return res.status(400).send('Pedido de login expirado. Volte ao painel e tente de novo.');
  db.prepare('UPDATE meta_ads SET oauth_state = NULL WHERE user_id = ?').run(row.user_id);
  if (req.query.error || !req.query.code) return back(false, 'Login cancelado.');
  const u = new URL(`${GRAPH}/oauth/access_token`);
  u.searchParams.set('client_id', row.app_id);
  u.searchParams.set('client_secret', row.app_secret);
  u.searchParams.set('redirect_uri', row.oauth_redirect);
  u.searchParams.set('code', String(req.query.code));
  const j = await fetch(u, { signal: AbortSignal.timeout(20000) }).then((r) => r.json()).catch(() => ({}));
  if (!j.access_token) return back(false, j.error?.message || 'A Meta não devolveu o acesso.');
  try {
    await saveToken(row.user_id, j.access_token);
  } catch (e) {
    return back(false, e.message);
  }
  back(true);
}));
