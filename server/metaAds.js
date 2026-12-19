// Meta Ads: liga a conta de anúncios (token colado ou login com Facebook) e junta o gasto
// de cada campanha às vendas que chegaram com a UTM daquela campanha.
import { Router } from 'express';
import crypto from 'node:crypto';
import { db } from './db.js';
import { adminOnly } from './auth.js';
import { isSuper } from './billing.js';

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

// App da Meta da plataforma: o dono do Zayed AI cadastra uma vez e todos os clientes só clicam em "Entrar com o Facebook".
const pget = (k) => db.prepare('SELECT value FROM platform WHERE key = ?').get(k)?.value || '';
const pset = (k, v) => db.prepare('INSERT OR REPLACE INTO platform (key, value) VALUES (?, ?)').run(k, String(v));
function platformApp() {
  return {
    app_id: pget('meta_app_id') || process.env.META_APP_ID || '',
    app_secret: pget('meta_app_secret') || process.env.META_APP_SECRET || '',
    config_id: pget('meta_config_id') || process.env.META_CONFIG_ID || '',
  };
}
/** App usado no login: o do próprio cliente (avançado) ou o da plataforma. */
function appOf(row) {
  if (row?.app_id && row?.app_secret) return { app_id: row.app_id, app_secret: row.app_secret, config_id: row.config_id || '' };
  const p = platformApp();
  return p.app_id && p.app_secret ? p : null;
}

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
function fakeGraph(pathname, params = {}) {
  if (pathname.startsWith('/me/adaccounts')) {
    return { data: [{ id: 'act_111', name: 'Conta principal', currency: 'BRL', account_status: 1 }, { id: 'act_222', name: 'Conta de testes', currency: 'BRL', account_status: 1 }] };
  }
  if (pathname.startsWith('/me')) return { id: '999', name: 'Pessoa de Teste' };
  if (pathname === '/') return Object.fromEntries(FAKE_ADS.map((a) => [a.ad_id, { id: a.ad_id, creative: { thumbnail_url: '', object_type: a.video ? 'VIDEO' : 'PHOTO', body: a.body } }]));
  if (/^\/act_\d+\/campaigns$/.test(pathname)) return { data: [{ id: '120001', name: 'Black Friday - Conversão', effective_status: 'ACTIVE', objective: 'OUTCOME_ENGAGEMENT' }, { id: '120002', name: 'Remarketing WhatsApp', effective_status: 'PAUSED', objective: 'OUTCOME_SALES' }, { id: '120003', name: '[Rascunho] Natal', effective_status: 'PAUSED', objective: 'OUTCOME_LEADS' }] };
  if (/^\/act_\d+\/adsets$/.test(pathname)) return { data: [{ id: '23840001', name: 'Público quente - 25 a 45', effective_status: 'ACTIVE', campaign_id: '120001' }, { id: '23840002', name: 'Interesses - compras online', effective_status: 'ACTIVE', campaign_id: '120001' }, { id: '23840003', name: 'Visitantes 30 dias', effective_status: 'CAMPAIGN_PAUSED', campaign_id: '120002' }, { id: '23840004', name: 'Lookalike 1%', effective_status: 'PAUSED', campaign_id: '120003' }] };
  if (/^\/act_\d+\/ads$/.test(pathname)) return { data: [...FAKE_ADS.map((x) => ({ id: x.ad_id, name: x.ad_name, effective_status: x.campaign_id === '120002' ? 'CAMPAIGN_PAUSED' : 'ACTIVE', adset_id: x.adset_id, campaign_id: x.campaign_id })), { id: '23850009', name: 'Vídeo Natal', effective_status: 'PAUSED', adset_id: '23840004', campaign_id: '120003' }] };
  if (pathname.includes('/insights') && params?.level === 'ad') return { data: FAKE_ADS.map(fakeRow) };
  // Insights de uma campanha, conjunto ou anúncio (sem "level"): soma os anúncios de dentro.
  const obj = pathname.match(/^\/(\d+)\/insights/)?.[1];
  if (obj && !params?.level) {
    const list = FAKE_ADS.filter((a) => [a.ad_id, a.adset_id, a.campaign_id].includes(obj));
    const k = params._prev ? 0.9 : 1;
    const sum = (f) => list.reduce((t, a) => t + (a[f] || 0), 0) * k;
    const base = { spend: sum('spend'), impressions: sum('impressions'), reach: sum('reach'), clicks: sum('clicks'), conv: sum('conv'), leads: sum('leads'), engagement: sum('engagement') };
    if (params.time_increment) {
      const out = [];
      const n = Math.round((Date.parse(params.time_range.until) - Date.parse(params.time_range.since)) / 86400000) + 1;
      for (let i = 0; i < n; i++) out.push(fakeRow({ ...Object.fromEntries(Object.entries(base).map(([kk, v]) => [kk, v / n])), date_start: new Date(Date.parse(params.time_range.since) + i * 86400000).toISOString().slice(0, 10) }));
      return { data: out };
    }
    return { data: list.length ? [fakeRow(base)] : [] };
  }
  if (pathname.includes('/insights') && params?.time_increment) {
    const out = [];
    for (let d = Date.parse(params.time_range.since); d <= Date.parse(params.time_range.until); d += 86400000) {
      const k = 0.6 + ((d / 86400000) % 7) / 10;
      out.push(fakeRow({ spend: 15 * k, impressions: 1900 * k, clicks: 44 * k, conv: 9 * k, leads: 3 * k, date_start: new Date(d).toISOString().slice(0, 10) }));
    }
    return { data: out };
  }
  if (pathname.includes('/insights') && params?.level === 'account') {
    const prev = params.time_range.since < '2026-11-01' || params._prev;
    return { data: [fakeRow({ spend: prev ? 420 : 470.4, impressions: prev ? 50000 : 57000, reach: prev ? 21000 : 23500, clicks: prev ? 1150 : 1310, conv: prev ? 230 : 268, leads: prev ? 70 : 84, engagement: 3900, video: 14000 })] };
  }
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

const FAKE_ADS = [
  { ad_id: '23850001', ad_name: 'Vídeo depoimento - Carla', adset_id: '23840001', adset_name: 'Público quente - 25 a 45', campaign_id: '120001', campaign_name: 'Black Friday - Conversão', spend: 180.5, impressions: 19000, reach: 9000, clicks: 520, conv: 120, leads: 38, engagement: 1900, video: 1, body: 'Eu não acreditava até testar…' },
  { ad_id: '23850002', ad_name: 'Carrossel ofertas', adset_id: '23840002', adset_name: 'Interesses - compras online', campaign_id: '120001', campaign_name: 'Black Friday - Conversão', spend: 169.9, impressions: 23000, reach: 11000, clicks: 390, conv: 70, leads: 21, engagement: 900, body: '3 ofertas que acabam hoje' },
  { ad_id: '23850003', ad_name: 'Imagem produto fundo branco', adset_id: '23840003', adset_name: 'Visitantes 30 dias', campaign_id: '120002', campaign_name: 'Remarketing WhatsApp', spend: 120, impressions: 15000, reach: 6000, clicks: 140, conv: 22, leads: 4, engagement: 260, body: 'Chama no WhatsApp' },
];
function fakeRow(a) {
  const n = (v) => String(Math.round(Number(v || 0) * 100) / 100);
  const imp = Number(a.impressions || 0);
  const clk = Number(a.clicks || 0);
  return {
    ...a, spend: n(a.spend), impressions: n(imp), reach: n(a.reach || imp * 0.42), clicks: n(clk), inline_link_clicks: n(clk * 0.8),
    frequency: n(imp / (a.reach || imp * 0.42)), ctr: n((clk / imp) * 100), cpc: n(a.spend / clk), cpm: n((a.spend / imp) * 1000),
    actions: [
      { action_type: 'onsite_conversion.messaging_conversation_started_7d', value: n(a.conv) },
      { action_type: 'lead', value: n(a.leads) },
      { action_type: 'post_engagement', value: n(a.engagement || clk * 3) },
      ...(a.video ? [{ action_type: 'video_view', value: n(imp * (a.ad_id === '23850001' ? 0.38 : 0.2)) }] : []),
    ],
  };
}

/** Chamada à Graph API da Meta. */
async function graph(token, pathname, params = {}) {
  if (fake(token)) return fakeGraph(pathname, params);
  const u = new URL(GRAPH + pathname);
  for (const [k, v] of Object.entries(params)) if (!k.startsWith('_')) u.searchParams.set(k, typeof v === 'string' ? v : JSON.stringify(v));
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
  const app = appOf(row);
  if (!app || fake(token)) return { token, expires: null };
  const u = new URL(`${GRAPH}/oauth/access_token`);
  u.searchParams.set('grant_type', 'fb_exchange_token');
  u.searchParams.set('client_id', app.app_id);
  u.searchParams.set('client_secret', app.app_secret);
  u.searchParams.set('fb_exchange_token', token);
  const j = await fetch(u, { signal: AbortSignal.timeout(20000) }).then((r) => r.json()).catch(() => ({}));
  if (!j.access_token) return { token, expires: null };
  return { token: j.access_token, expires: j.expires_in ? new Date(Date.now() + j.expires_in * 1000).toISOString() : null };
}

/** Confere o token, busca o nome e as contas de anúncio, e guarda. */
async function saveToken(uid, token, expires = null, accountId = '', viaLogin = false) {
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
    // Pelo login, com várias contas, a pessoa escolhe qual quer acompanhar (tela de escolha). Com uma só, já usa ela.
    selected = keep.length ? keep : accounts.length === 1 || !viaLogin ? accounts.slice(0, 1).map((a) => a.id) : [];
  }
  db.prepare(
    "UPDATE meta_ads SET token = ?, expires_at = ?, fb_name = ?, accounts = ?, selected = ?, updated_at = datetime('now') WHERE user_id = ?"
  ).run(lived.token, lived.expires, me.name || '', JSON.stringify(accounts), JSON.stringify(selected), uid);
  cache.clear();
  tcache.clear();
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
    login_ready: !!appOf(r),
    platform_app: !(r.app_id && r.app_secret) && !!appOf(r),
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

// ---------- painel de tráfego: métricas para decidir (CPA, CPC, CPM, criativos) ----------
const num = (v) => Number(v || 0);
const ACT = {
  conversations: ['onsite_conversion.messaging_conversation_started_7d'],
  leads: ['lead', 'onsite_conversion.lead_grouped', 'offsite_conversion.fb_pixel_lead'],
  purchases: ['purchase', 'omni_purchase', 'offsite_conversion.fb_pixel_purchase'],
  engagement: ['post_engagement'],
  video3s: ['video_view'],
};
const pick = (actions, kind) => {
  for (const t of ACT[kind]) {
    const a = (actions || []).find((x) => x.action_type === t);
    if (a) return num(a.value);
  }
  return 0;
};
/** Linha da Meta → números que o painel usa (dinheiro em centavos). */
function metrics(x) {
  return {
    spend: Math.round(num(x.spend) * 100), impressions: num(x.impressions), reach: num(x.reach), clicks: num(x.clicks), link_clicks: num(x.inline_link_clicks),
    conversations: pick(x.actions, 'conversations'), leads: pick(x.actions, 'leads'), purchases: pick(x.actions, 'purchases'),
    engagement: pick(x.actions, 'engagement'), video3s: pick(x.actions, 'video3s'),
  };
}
const sumUp = (list) => list.reduce((t, m) => {
  for (const k of Object.keys(m)) if (typeof m[k] === 'number') t[k] = (t[k] || 0) + m[k];
  return t;
}, {});
/** Indicadores calculados (custos em centavos, taxas em %). */
function kpis(m) {
  const div = (a, b) => (b ? a / b : null);
  return {
    ...m,
    frequency: div(m.impressions, m.reach),
    cpm: div(m.spend * 1000, m.impressions), cpc: div(m.spend, m.link_clicks || m.clicks), ctr: div((m.link_clicks || m.clicks) * 100, m.impressions),
    cost_conversation: div(m.spend, m.conversations), cpl: div(m.spend, m.leads), cost_qualified: div(m.spend, m.qualified),
    cpa: div(m.spend, m.sales), roas: div(m.revenue, m.spend), ticket: div(m.revenue, m.sales),
    hook: m.video3s ? div(m.video3s * 100, m.impressions) : null, engagement_rate: div(m.engagement * 100, m.impressions),
  };
}

const tcache = new Map();
async function cachedGraph(token, key, pathname, params) {
  const hit = tcache.get(key);
  if (hit && hit.at > Date.now() - 10 * 60 * 1000) return hit.data;
  const data = await graph(token, pathname, params);
  tcache.set(key, { at: Date.now(), data });
  return data;
}

export async function trafficReport(uid, { from, to, prevFrom, prevTo, mod, scope = null }) {
  const r = rowOf(uid);
  if (!r.token) return { connected: false };
  const accounts = json(r.selected, []);
  if (!accounts.length) return { connected: true, error: 'Escolha a conta de anúncios em Configurações › Integrações › Meta Ads.' };
  const FIELDS = 'spend,impressions,reach,clicks,inline_link_clicks,actions';
  const range = { since: from, until: to };

  // 1) Todos os anúncios com veiculação no período (com campanha e conjunto): base da árvore e dos criativos.
  const all = [];
  for (const act of accounts) {
    const ad = await cachedGraph(r.token, `${uid}|${act}|${from}|${to}|ad2`, `/${act}/insights`, { level: 'ad', fields: `ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,${FIELDS}`, time_range: range, limit: '500' });
    for (const x of ad.data || []) all.push({ id: x.ad_id, name: x.ad_name, adset_id: x.adset_id, adset: x.adset_name, campaign_id: x.campaign_id, campaign: x.campaign_name, account: act, ...metrics(x) });
  }

  // 2) O que está sendo analisado: a conta toda, uma campanha, um conjunto ou um anúncio.
  let target = null;
  const keyOf = (lv, a) => (lv === 'campaign' ? a.campaign_id : lv === 'adset' ? a.adset_id : a.id);
  if (scope?.ids?.length) {
    const want = new Set(scope.ids.map(String));
    const hits = new Map();
    for (const a of all) { const k = keyOf(scope.level, a); if (want.has(k) && !hits.has(k)) hits.set(k, a); }
    if (hits.size) {
      const items = [...hits.entries()].map(([id, a]) => ({ id, name: scope.level === 'campaign' ? a.campaign : scope.level === 'adset' ? a.adset : a.name, campaign: a.campaign, adset: a.adset }));
      target = { level: scope.level, ids: items.map((x) => x.id), items, id: items[0].id, name: items.length === 1 ? items[0].name : `${items.length} selecionados`, campaign: items[0].campaign, adset: items[0].adset };
    }
  }
  const inScope = (a) => !target || target.ids.includes(keyOf(target.level, a));
  const ads = all.filter(inScope);
  const sources = target ? target.ids : accounts;
  const lvl = target ? {} : { level: 'account' };

  const acc = [], prev = [], daily = new Map();
  for (const src of sources) {
    const k = `${uid}|${src}|${from}|${to}`;
    const a = await cachedGraph(r.token, `${k}|acc`, `/${src}/insights`, { ...lvl, fields: FIELDS, time_range: range });
    acc.push(...(a.data || []).map(metrics));
    if (prevFrom) {
      const p = await cachedGraph(r.token, `${uid}|${src}|${prevFrom}|${prevTo}|acc`, `/${src}/insights`, { ...lvl, fields: FIELDS, time_range: { since: prevFrom, until: prevTo }, _prev: 1 }).catch(() => ({ data: [] }));
      prev.push(...(p.data || []).map(metrics));
    }
    const d = await cachedGraph(r.token, `${k}|day2`, `/${src}/insights`, { ...lvl, fields: 'spend,impressions,reach,clicks,inline_link_clicks,actions', time_range: range, time_increment: '1', limit: '400' });
    for (const x of d.data || []) {
      const m = metrics(x);
      const cur = daily.get(x.date_start) || { day: x.date_start, spend: 0, impressions: 0, reach: 0, conversations: 0, leads: 0, clicks: 0, link_clicks: 0, engagement: 0, purchases: 0, qualified: 0, sales: 0, revenue: 0 };
      for (const f of ['spend', 'impressions', 'reach', 'conversations', 'leads', 'link_clicks', 'engagement', 'purchases']) cur[f] += m[f];
      cur.clicks += m.link_clicks || m.clicks;
      daily.set(x.date_start, cur);
    }
  }
  // Miniatura e texto de cada criativo (em lotes de 50).
  const top = [...ads].sort((a, b) => b.spend - a.spend).slice(0, 60);
  for (let i = 0; i < top.length; i += 50) {
    const ids = top.slice(i, i + 50).map((a) => a.id).join(',');
    const info = await cachedGraph(r.token, `${uid}|creative|${ids}`, '/', { ids, fields: 'creative{thumbnail_url,object_type,body,title}' }).catch(() => ({}));
    for (const a of top.slice(i, i + 50)) {
      const c = info[a.id]?.creative || {};
      Object.assign(a, { thumb: c.thumbnail_url || '', video: c.object_type === 'VIDEO' || a.video3s > 0, text: c.body || c.title || '' });
    }
  }

  // O que aconteceu no Zayed AI: leads qualificados (marcados como lead) e vendas pagas, por anúncio.
  const contactsAll = db.prepare(`SELECT id, ad_id, is_lead, date(ad_at, ?) AS day FROM contacts WHERE user_id = ? AND ad_id IS NOT NULL AND date(ad_at, ?) BETWEEN ? AND ?`).all(mod, uid, mod, from, to);
  const orders = db.prepare(`SELECT o.amount_cents, date(o.paid_at, ?) AS day, o.utm_campaign, o.utm_content, o.utm_term, c.ad_id FROM orders o LEFT JOIN contacts c ON c.id = o.contact_id
    WHERE o.user_id = ? AND o.status = 'paid' AND date(o.paid_at, ?) BETWEEN ? AND ?`).all(mod, uid, mod, from, to);
  for (const a of all) Object.assign(a, { qualified: 0, from_ads: 0, sales: 0, revenue: 0 });
  const byId = new Map(all.map((a) => [a.id, a]));
  const contacts = [];
  for (const c of contactsAll) {
    const a = byId.get(String(c.ad_id));
    if (target && !(a && inScope(a))) continue;
    contacts.push(c);
    if (c.is_lead && daily.get(c.day)) daily.get(c.day).qualified++;
    if (!a) continue;
    a.from_ads++;
    if (c.is_lead) a.qualified++;
  }
  let sales = 0, revenue = 0;
  for (const o of orders) {
    const tags = [o.utm_content, o.utm_term, o.utm_campaign].filter(Boolean);
    const a = (o.ad_id && byId.get(String(o.ad_id))) || (tags.length ? all.find((x) => tags.some((t) => String(t).includes(x.id) || (norm(x.name).length > 3 && norm(t) === norm(x.name)))) : null);
    if (a) { a.sales++; a.revenue += o.amount_cents; }
    const fromAds = target ? a && inScope(a) : a || o.ad_id || tags.some((t) => /fb|facebook|insta|meta|\d{8,}/i.test(t));
    if (fromAds) {
      sales++;
      revenue += o.amount_cents;
      const dd = daily.get(o.day);
      if (dd) { dd.sales++; dd.revenue += o.amount_cents; }
    }
  }

  // Status de veiculação de cada campanha, conjunto e anúncio (inclui os que não gastaram no período).
  const status = new Map();
  const extra = { campaigns: [], adsets: [], ads: [] };
  for (const act of accounts) {
    for (const [edge, f] of [['campaigns', 'id,name,effective_status,objective'], ['adsets', 'id,name,effective_status,campaign_id'], ['ads', 'id,name,effective_status,adset_id,campaign_id']]) {
      const j = await cachedGraph(r.token, `${uid}|${act}|${edge}|list`, `/${act}/${edge}`, { fields: f, limit: '500' }).catch(() => ({ data: [] }));
      for (const x of j.data || []) { status.set(x.id, x.effective_status); extra[edge].push(x); }
    }
  }

  // Árvore campanha › conjunto › anúncio (sempre da conta toda, para escolher o que analisar).
  const camps = new Map();
  const add = (t, a) => { for (const k of ['spend', 'impressions', 'clicks', 'link_clicks', 'conversations', 'leads', 'qualified', 'sales', 'revenue', 'engagement']) t[k] = (t[k] || 0) + (a[k] || 0); };
  for (const a of all) {
    let c = camps.get(a.campaign_id);
    if (!c) camps.set(a.campaign_id, (c = { id: a.campaign_id, name: a.campaign, adsets: new Map() }));
    let s = c.adsets.get(a.adset_id);
    if (!s) c.adsets.set(a.adset_id, (s = { id: a.adset_id, name: a.adset, ads: [] }));
    add(c, a);
    add(s, a);
    s.ads.push(kpis({ id: a.id, name: a.name, ...Object.fromEntries(['spend', 'impressions', 'clicks', 'link_clicks', 'conversations', 'leads', 'qualified', 'sales', 'revenue', 'engagement'].map((k) => [k, a[k] || 0])) }));
  }
  // Itens que não tiveram veiculação no período também aparecem (zerados), como no Gerenciador.
  const zero = { spend: 0, impressions: 0, clicks: 0, link_clicks: 0, conversations: 0, leads: 0, qualified: 0, sales: 0, revenue: 0, engagement: 0 };
  for (const c of extra.campaigns) if (!camps.has(c.id)) camps.set(c.id, { id: c.id, name: c.name, adsets: new Map(), ...zero });
  for (const st of extra.adsets) {
    const c = camps.get(st.campaign_id);
    if (c && !c.adsets.has(st.id)) c.adsets.set(st.id, { id: st.id, name: st.name, ads: [], ...zero });
  }
  for (const a of extra.ads) {
    const st = camps.get(a.campaign_id)?.adsets.get(a.adset_id);
    if (st && !st.ads.some((x) => x.id === a.id)) st.ads.push(kpis({ id: a.id, name: a.name, ...zero }));
  }
  const objective = new Map(extra.campaigns.map((c) => [c.id, c.objective]));
  const bySpend = (x, y) => y.spend - x.spend || String(x.name).localeCompare(String(y.name));
  const st = (id) => status.get(id) || '';
  const tree = [...camps.values()].map((c) => ({ ...kpis({ ...c, adsets: undefined }), status: st(c.id), objective: objective.get(c.id) || '',
    adsets: [...c.adsets.values()].map((s) => ({ ...kpis({ ...s, ads: undefined }), status: st(s.id), ads: s.ads.map((a) => ({ ...a, status: st(a.id) })).sort(bySpend) })).sort(bySpend) })).sort(bySpend);
  const qualified = contacts.filter((c) => c.is_lead).length;
  const total = kpis({ ...sumUp(acc), qualified, sales, revenue });
  const before = prev.length ? kpis(sumUp(prev)) : null;
  const creatives = top.map((a) => kpis(a));

  // Sinais para decidir: o que escalar, o que pausar, o que trocar.
  const tips = [];
  const best = creatives.filter((c) => c.sales).sort((a, b) => (b.roas || 0) - (a.roas || 0))[0];
  if (best && best.roas >= 2) tips.push({ level: 'ok', text: `Escale "${best.name}": retorno de ${best.roas.toFixed(1).replace('.', ',')}x o investido (CPA ${(best.cpa / 100).toFixed(2).replace('.', ',')}).` });
  const ref = total.cpa || null; // só sugere pausar quando já existem vendas ligadas aos anúncios
  for (const c of creatives) {
    if (ref && !c.sales && c.spend > ref * 2) tips.push({ level: 'bad', text: `Avalie pausar "${c.name}": já gastou R$ ${(c.spend / 100).toFixed(2).replace('.', ',')} sem nenhuma venda.` });
  }
  const tired = creatives.filter((c) => c.frequency >= 3.5 && c.spend > 2000);
  for (const c of tired.slice(0, 2)) tips.push({ level: 'warn', text: `"${c.name}" está com frequência ${c.frequency.toFixed(1).replace('.', ',')}: o público já viu muitas vezes. Hora de renovar o criativo.` });
  const weak = creatives.filter((c) => c.ctr != null && c.ctr < 0.8 && c.impressions > 3000);
  for (const c of weak.slice(0, 2)) tips.push({ level: 'warn', text: `"${c.name}" tem CTR de ${c.ctr.toFixed(2).replace('.', ',')}%: poucas pessoas clicam. Teste outro gancho ou imagem.` });
  if (before?.cpm && total.cpm && total.cpm > before.cpm * 1.25) tips.push({ level: 'warn', text: `O CPM subiu ${Math.round((total.cpm / before.cpm - 1) * 100)}% em relação ao período anterior: o leilão ficou mais caro ou o público está saturando.` });
  const hook = creatives.filter((c) => c.hook != null).sort((a, b) => b.hook - a.hook)[0];
  if (hook && hook.hook >= 30) tips.push({ level: 'ok', text: `Melhor gancho de vídeo: "${hook.name}" prende ${Math.round(hook.hook)}% das pessoas nos 3 primeiros segundos. Use o mesmo início em novos vídeos.` });
  if (!contacts.length && total.conversations) tips.push({ level: 'info', text: 'Ainda não há contatos ligados a anúncios aqui. Eles aparecem quando alguém chega pelo botão de WhatsApp de um anúncio; para as vendas, use utm_content={{ad.id}} nos links.' });

  return {
    connected: true,
    totals: total, previous: before,
    daily: [...daily.values()].sort((a, b) => a.day.localeCompare(b.day)).map((x) => kpis({ ...x, frequency: undefined })),
    creatives,
    tips: tips.slice(0, 8),
    tree,
    scope: target,
  };
}

/** Guarda o anúncio que trouxe o contato (só o primeiro). */
export function recordAdReferral(userId, contactId, adId, title, url = '') {
  if (!adId) return;
  const link = /^https?:\/\//i.test(String(url || '')) ? String(url).slice(0, 600) : null;
  db.prepare("UPDATE contacts SET ad_id = ?, ad_title = ?, ad_url = ?, ad_at = datetime('now') WHERE id = ? AND user_id = ? AND ad_id IS NULL")
    .run(String(adId).slice(0, 40), String(title || '').slice(0, 200), link, contactId, userId);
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
  tcache.clear();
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

// ---------- app da Meta da plataforma (só o administrador da plataforma) ----------
const superOnly = (req, res, next) => (req.role !== 'agent' && req.member?.id === req.user.id && isSuper(req.user) ? next() : res.status(403).json({ error: 'Só o administrador da plataforma pode fazer isso.' }));
const platformInfo = () => {
  const p = platformApp();
  return { app_id: p.app_id, has_secret: !!p.app_secret, config_id: p.config_id, from_env: !pget('meta_app_id') && !!process.env.META_APP_ID, ready: !!(p.app_id && p.app_secret) };
};
metaRouter.get('/admin/meta-app', superOnly, (req, res) => res.json(platformInfo()));
metaRouter.put('/admin/meta-app', superOnly, wrap(async (req, res) => {
  const b = req.body || {};
  if (b.remove) {
    db.prepare("DELETE FROM platform WHERE key IN ('meta_app_id','meta_app_secret','meta_config_id')").run();
    return res.json(platformInfo());
  }
  const appId = String(b.app_id || '').trim();
  if (!/^\d{6,25}$/.test(appId)) throw fail(400, 'O ID do app tem só números (painel do app › Configurações › Básico).');
  const secret = String(b.app_secret || '').trim();
  if (!secret && !pget('meta_app_secret')) throw fail(400, 'Cole a chave secreta do app.');
  if (secret && !/^[a-f0-9]{32}$/i.test(secret)) throw fail(400, 'A chave secreta do app tem 32 letras e números (Configurações › Básico › Chave secreta do app).');
  pset('meta_app_id', appId);
  if (secret) pset('meta_app_secret', secret);
  pset('meta_config_id', String(b.config_id || '').trim().replace(/\D/g, '').slice(0, 30));
  res.json(platformInfo());
}));

/** Painel de tráfego (aba da Visão geral). */
metaRouter.get('/meta-ads/traffic', adminOnly, wrap(async (req, res) => {
  const ok = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
  const tz = Math.max(-840, Math.min(840, Number(req.query.tz) || 0));
  const today = new Date(Date.now() - tz * 60000).toISOString().slice(0, 10);
  const to = ok(req.query.to) ? req.query.to : today;
  const from = ok(req.query.from) ? req.query.from : new Date(Date.parse(to) - 29 * 86400000).toISOString().slice(0, 10);
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
  // Comparação: período escolhido (cmp_from/cmp_to), nenhuma (cmp=0) ou o anterior do mesmo tamanho.
  let prevFrom = new Date(Date.parse(from) - days * 86400000).toISOString().slice(0, 10);
  let prevTo = new Date(Date.parse(from) - 86400000).toISOString().slice(0, 10);
  if (ok(req.query.cmp_from) && ok(req.query.cmp_to)) [prevFrom, prevTo] = [req.query.cmp_from, req.query.cmp_to].sort();
  else if (req.query.cmp === '0') prevFrom = prevTo = null;
  const level = ['campaign', 'adset', 'ad'].includes(req.query.level) ? req.query.level : null;
  const ids = String(req.query.ids || req.query.id || '').split(',').filter((x) => /^\d{3,30}$/.test(x)).slice(0, 50);
  const scope = level && ids.length ? { level, ids } : null;
  res.json({ period: { from, to, prevFrom, prevTo }, ...(await trafficReport(req.user.id, { from, to, prevFrom, prevTo, mod: `${-tz} minutes`, scope })) });
}));

metaRouter.delete('/meta-ads', adminOnly, (req, res) => {
  db.prepare("UPDATE meta_ads SET token = NULL, expires_at = NULL, fb_name = NULL, accounts = '[]', selected = '[]' WHERE user_id = ?").run(req.user.id);
  cache.clear();
  res.json(status(req.user.id));
});

/** Endereço do login com Facebook. A tela manda o endereço de volta (redirect) e para onde voltar depois. */
metaRouter.post('/meta-ads/login', adminOnly, (req, res) => {
  const row = rowOf(req.user.id);
  const app = appOf(row);
  if (!app) return res.status(400).json({ error: 'O login com Facebook ainda não foi liberado nesta plataforma. Avise o suporte.' });
  const redirect = String(req.body?.redirect_uri || '');
  if (!/^https:\/\//.test(redirect) && !(process.env.WA_FAKE === '1' && /^http:\/\/localhost[:/]/.test(redirect))) return res.status(400).json({ error: 'O login com Facebook só funciona com o painel publicado em https.' });
  const state = `${req.user.id}.${crypto.randomBytes(16).toString('hex')}`;
  // Só volta para o mesmo site do endereço de retorno (nada de mandar a pessoa para outro lugar).
  const origin = new URL(redirect).origin;
  const ret = String(req.body?.return_to || '');
  const returnTo = ret.startsWith(origin + '/') ? ret.slice(0, 300) : origin + '/';
  db.prepare('UPDATE meta_ads SET oauth_state = ?, oauth_redirect = ?, oauth_return = ? WHERE user_id = ?').run(state, redirect, returnTo, req.user.id);
  // Modo de teste: pula o Facebook e volta direto com um código de mentira.
  if (process.env.WA_FAKE === '1' && app.app_id.startsWith('000')) return res.json({ url: `${redirect}${redirect.includes('?') ? '&' : '?'}state=${state}&code=TESTE-login-${Date.now()}` });
  const u = new URL(DIALOG);
  u.searchParams.set('client_id', app.app_id);
  u.searchParams.set('redirect_uri', redirect);
  u.searchParams.set('state', state);
  if (app.config_id) u.searchParams.set('config_id', app.config_id);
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
    const dest = `${to}${sep}meta=${ok ? 'ok' : 'erro'}${msg ? `&msg=${encodeURIComponent(msg)}` : ''}`;
    // Página que se redireciona sozinha (passa por qualquer ponte/proxy, mesmo os que não repassam o 302).
    const js = JSON.stringify(dest).replace(/</g, '\\u003c');
    res.type('html').send(`<!DOCTYPE html><meta charset="utf-8"><title>Zayed AI</title><meta name="viewport" content="width=device-width"><p style="font-family:sans-serif;text-align:center;margin-top:20vh">Voltando para o Zayed AI…</p><script>location.replace(${js})</script>`);
  };
  if (!row || !state) return res.status(400).send('Pedido de login expirado. Volte ao painel e tente de novo.');
  db.prepare('UPDATE meta_ads SET oauth_state = NULL WHERE user_id = ?').run(row.user_id);
  if (req.query.error || !req.query.code) return back(false, 'Login cancelado.');
  const app = appOf(row);
  if (!app) return back(false, 'O login com Facebook não está configurado.');
  const u = new URL(`${GRAPH}/oauth/access_token`);
  u.searchParams.set('client_id', app.app_id);
  u.searchParams.set('client_secret', app.app_secret);
  u.searchParams.set('redirect_uri', row.oauth_redirect);
  u.searchParams.set('code', String(req.query.code));
  const j = fake(req.query.code) ? { access_token: String(req.query.code) } : await fetch(u, { signal: AbortSignal.timeout(20000) }).then((r) => r.json()).catch(() => ({}));
  if (!j.access_token) return back(false, j.error?.message || 'A Meta não devolveu o acesso.');
  try {
    await saveToken(row.user_id, j.access_token, null, '', true);
  } catch (e) {
    return back(false, e.message);
  }
  back(true);
}));
