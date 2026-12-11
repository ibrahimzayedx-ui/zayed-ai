// Webhook de entrada (tela Configurações › Webhook): qualquer sistema manda um JSON para o endereço,
// e a pessoa escolhe que campo é o nome, o telefone e as variáveis do lead, as etiquetas e o fluxo.
// Usa a mesma tabela dos webhooks de checkout (custom = 1), então o endereço público é o mesmo /api/hooks/:token.
import { Router } from 'express';
import crypto from 'node:crypto';
import { db } from './db.js';
import { adminOnly } from './auth.js';
import { parseTags, addTags, removeTags } from './leads.js';
import { startFlow } from './flowEngine.js';
import { normalizePhone, findOrCreateContact, processWebhook } from './sales.js';

const wrap = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (!err.status) console.error(err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Erro interno. Tente novamente.' });
  }
};
const fail = (status, message) => Object.assign(new Error(message), { status });
const json = (s, d) => {
  try {
    return JSON.parse(s) ?? d;
  } catch {
    return d;
  }
};
const PLATFORMS = ['kiwify', 'hotmart', 'eduzz', 'perfectpay', 'ticto', 'braip', 'skale'];
const cleanPlatform = (v) => (PLATFORMS.includes(v) ? v : 'webhook');
const monthKey = () => new Date().toISOString().slice(0, 7);

const DEFAULT = { name_path: '', phone_path: '', fields: [], add_tags: [], remove_tags: [], flow_id: null, connection_id: null, register_order: false };

function configOf(w) {
  return { ...DEFAULT, ...json(w.config, {}) };
}

/** Lê "customer.name" (ou "items.0.title") do JSON. Aceita maiúsculas/minúsculas diferentes. */
export function getPath(obj, path) {
  if (!path) return undefined;
  let cur = obj;
  for (const part of String(path).split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined;
    if (part in cur) cur = cur[part];
    else {
      const k = Object.keys(cur).find((x) => x.toLowerCase() === part.toLowerCase());
      if (k === undefined) return undefined;
      cur = cur[k];
    }
  }
  return cur;
}

/** Caminhos do JSON com um exemplo de valor (para a coluna "Estrutura do JSON recebido"). */
function paths(obj, prefix = '', out = [], depth = 0) {
  if (out.length >= 200 || depth > 6 || obj === null || obj === undefined) return out;
  if (Array.isArray(obj)) obj.slice(0, 3).forEach((v, i) => paths(v, `${prefix}${prefix ? '.' : ''}${i}`, out, depth + 1));
  else if (typeof obj === 'object') for (const [k, v] of Object.entries(obj)) paths(v, `${prefix}${prefix ? '.' : ''}${k}`, out, depth + 1);
  else out.push({ path: prefix, value: String(obj).slice(0, 80) });
  return out;
}

const listOut = (w) => ({
  id: w.id,
  name: w.name,
  kind: w.kind,
  platform: w.platform && w.platform !== 'webhook' ? w.platform : '',
  active: !!w.active,
  month_hits: w.month_key === monthKey() ? w.month_hits : 0,
  received: w.received,
  last_at: w.last_at,
});
const fullOut = (w) => {
  const sample = json(w.sample, null);
  return { ...listOut(w), path: `/api/hooks/${w.token}`, config: configOf(w), sample, fields: sample ? paths(sample) : [] };
};

function own(req) {
  const w = db.prepare('SELECT * FROM webhooks WHERE id = ? AND user_id = ? AND custom = 1').get(req.params.id, req.user.id);
  if (!w) throw fail(404, 'Webhook não encontrado.');
  return w;
}

function cleanConfig(userId, c = {}) {
  const path = (v) => String(v || '').trim().slice(0, 200);
  const flowId = Number(c.flow_id) || null;
  if (flowId && !db.prepare('SELECT 1 FROM flows WHERE id = ? AND user_id = ?').get(flowId, userId)) throw fail(400, 'Fluxo não encontrado.');
  const connId = Number(c.connection_id) || null;
  if (connId && !db.prepare('SELECT 1 FROM connections WHERE id = ? AND user_id = ?').get(connId, userId)) throw fail(400, 'Conexão não encontrada.');
  const tags = (v) => parseTags((Array.isArray(v) ? v : String(v || '').split(',')).join(',')).slice(0, 30);
  const fields = (Array.isArray(c.fields) ? c.fields : [])
    .map((f) => ({ key: String(f?.key || '').trim().replace(/\s+/g, '_').replace(/[^\w.-]/g, '').slice(0, 40), path: path(f?.path) }))
    .filter((f) => f.key || f.path)
    .slice(0, 30);
  return { name_path: path(c.name_path), phone_path: path(c.phone_path), fields, add_tags: tags(c.add_tags), remove_tags: tags(c.remove_tags), flow_id: flowId, connection_id: connId, register_order: !!c.register_order };
}

export const inHookRouter = Router();
inHookRouter.use('/in-hooks', adminOnly);

inHookRouter.get('/in-hooks', (req, res) => {
  res.json(db.prepare('SELECT * FROM webhooks WHERE user_id = ? AND custom = 1 ORDER BY id DESC').all(req.user.id).map(listOut));
});

inHookRouter.post('/in-hooks', wrap(async (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 60);
  if (!name) throw fail(400, 'Dê um nome ao webhook.');
  const kind = req.body?.kind === 'orders' ? 'orders' : 'automation';
  const { lastInsertRowid } = db
    .prepare("INSERT INTO webhooks (user_id, name, token, rules, platform, custom, kind, active, config) VALUES (?, ?, ?, '{}', ?, 1, ?, 0, ?)")
    .run(req.user.id, name, crypto.randomBytes(18).toString('hex'), cleanPlatform(req.body?.platform), kind, JSON.stringify(DEFAULT));
  res.status(201).json(fullOut(db.prepare('SELECT * FROM webhooks WHERE id = ?').get(lastInsertRowid)));
}));

inHookRouter.get('/in-hooks/:id', wrap(async (req, res) => res.json(fullOut(own(req)))));

inHookRouter.patch('/in-hooks/:id', wrap(async (req, res) => {
  const w = own(req);
  const b = req.body || {};
  const name = b.name !== undefined ? String(b.name).trim().slice(0, 60) || w.name : w.name;
  const config = b.config !== undefined ? cleanConfig(req.user.id, b.config) : configOf(w);
  const active = b.active !== undefined ? (b.active ? 1 : 0) : w.active;
  if (active && w.kind === 'automation' && (!config.name_path || !config.phone_path)) {
    throw fail(400, 'Para ativar, escolha os campos do nome e do telefone em "Ligar ao lead".');
  }
  const platform = b.platform !== undefined ? cleanPlatform(b.platform) : w.platform;
  db.prepare('UPDATE webhooks SET name = ?, config = ?, active = ?, platform = ? WHERE id = ?').run(name, JSON.stringify(config), active, platform, w.id);
  res.json(fullOut(db.prepare('SELECT * FROM webhooks WHERE id = ?').get(w.id)));
}));

inHookRouter.post('/in-hooks/:id/rotate', wrap(async (req, res) => {
  const w = own(req);
  db.prepare('UPDATE webhooks SET token = ? WHERE id = ?').run(crypto.randomBytes(18).toString('hex'), w.id);
  res.json(fullOut(db.prepare('SELECT * FROM webhooks WHERE id = ?').get(w.id)));
}));

inHookRouter.post('/in-hooks/:id/duplicate', wrap(async (req, res) => {
  const w = own(req);
  const { lastInsertRowid } = db
    .prepare("INSERT INTO webhooks (user_id, name, token, rules, platform, custom, kind, active, config) VALUES (?, ?, ?, '{}', ?, 1, ?, 0, ?)")
    .run(req.user.id, `${w.name} (cópia)`.slice(0, 60), crypto.randomBytes(18).toString('hex'), w.platform, w.kind, w.config);
  res.status(201).json(fullOut(db.prepare('SELECT * FROM webhooks WHERE id = ?').get(lastInsertRowid)));
}));

inHookRouter.delete('/in-hooks/:id', wrap(async (req, res) => {
  db.prepare('DELETE FROM webhooks WHERE id = ?').run(own(req).id);
  res.json({ ok: true });
}));

inHookRouter.get('/in-hooks/:id/logs', wrap(async (req, res) => {
  const w = own(req);
  res.json(db.prepare('SELECT id, ok, test, summary, body, created_at FROM webhook_logs WHERE webhook_id = ? ORDER BY id DESC LIMIT 200').all(w.id));
}));

/** Chamado pelo endereço público quando o webhook é desta tela. */
export async function processCustom(w, body) {
  // Guarda o último dado: é dele que saem os campos para escolher na tela.
  const mk = monthKey();
  db.prepare('UPDATE webhooks SET sample = ?, month_hits = CASE WHEN month_key = ? THEN month_hits + 1 ELSE 1 END, month_key = ? WHERE id = ?').run(
    JSON.stringify(body).slice(0, 20000),
    mk,
    mk,
    w.id
  );
  if (!w.active) return { ok: true, summary: 'Dado recebido e guardado. O webhook está inativo, então nenhuma ação rodou.' };
  if (w.kind === 'orders') return processWebhook({ ...w, rules: '{}' }, body);

  const c = configOf(w);
  const name = String(getPath(body, c.name_path) ?? '').trim().slice(0, 80);
  const phone = normalizePhone(getPath(body, c.phone_path));
  if (!phone) return { ok: false, summary: `Sem telefone válido em "${c.phone_path || '(campo não escolhido)'}". Nada foi feito.` };

  let contact = findOrCreateContact(w.user_id, phone, name);
  const notes = [`lead ${name || phone}`];
  if (name && contact.name !== name) db.prepare('UPDATE contacts SET name = ? WHERE id = ?').run(name, contact.id);
  if (c.connection_id) db.prepare('UPDATE contacts SET connection_id = ? WHERE id = ?').run(c.connection_id, contact.id);

  const vars = {};
  for (const f of c.fields) {
    if (!f.key) continue;
    const v = getPath(body, f.path);
    if (v !== undefined && v !== null) vars[f.key] = typeof v === 'object' ? JSON.stringify(v) : String(v);
  }
  if (Object.keys(vars).length) {
    const cur = json(db.prepare('SELECT fields FROM contacts WHERE id = ?').get(contact.id).fields, {});
    db.prepare('UPDATE contacts SET fields = ? WHERE id = ?').run(JSON.stringify({ ...cur, ...vars }), contact.id);
    notes.push(`${Object.keys(vars).length} campo(s)`);
  }
  contact = db.prepare('SELECT * FROM contacts WHERE id = ?').get(contact.id);
  if (c.add_tags.length) {
    contact = addTags(w.user_id, contact, c.add_tags) || contact;
    notes.push(`+${c.add_tags.join(', ')}`);
  }
  if (c.remove_tags.length) {
    contact = removeTags(w.user_id, contact, c.remove_tags) || contact;
    notes.push(`-${c.remove_tags.join(', ')}`);
  }
  if (c.register_order) {
    const r = await processWebhook({ ...w, rules: '{}' }, body).catch((e) => ({ ok: false, summary: e.message }));
    notes.push(r.ok ? 'pedido registrado' : 'pedido não reconhecido');
  }
  if (c.flow_id) {
    try {
      startFlow(w.user_id, contact.id, c.flow_id);
      notes.push('fluxo disparado');
    } catch (e) {
      notes.push(`fluxo não disparado: ${e.message}`);
    }
  }
  // Parcial: o lead foi tratado, mas alguma ação não rodou.
  return { ok: true, partial: notes.some((n) => /não (disparado|reconhecido)/.test(n)), summary: notes.join(' · ') };
}
