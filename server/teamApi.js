// Equipe (convites e papéis), perfil, configurações da conta e números de WhatsApp.
import { Router } from 'express';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { db } from './db.js';
import { requireAuth, roleGuard, adminOnly, publicUser, getSettings, productsOf, PANEL_COLORS } from './auth.js';
import { publish } from './events.js';
import { signTitle } from './chat.js';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { MEDIA_DIR } from './db.js';
import * as wa from './whatsapp.js';
import { saveCloud, listTemplates } from './waCloud.js';
import { saveUazapi, uazAuto } from './waUazapi.js';
import { limitsOf, billingState, planGate } from './billing.js';

const wrap = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (!err.status) console.error(err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Erro interno. Tente novamente.' });
  }
};
const fail = (status, message) => Object.assign(new Error(message), { status });
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const teamRouter = Router();
teamRouter.use(requireAuth, roleGuard, planGate); // planGate: sem plano, só planos/pagamento ficam abertos

// ---------- produtos: um espaço completo do sistema para cada produto ----------
// Só o dono e os administradores da conta principal mexem aqui (atendente fica no principal).
const mainOnly = (req, res, next) => (req.role === 'agent' ? res.status(403).json({ error: 'Só administradores podem trocar de produto.' }) : next());
const productName = (v) => {
  const n = String(v || '').trim().replace(/\s+/g, ' ').slice(0, 40);
  if (!n) throw fail(400, 'Dê um nome ao produto.');
  return n;
};
const productOut = (req) => ({ products: productsOf(req.main), product_id: req.product ? req.product.id : req.main.id });
const setSessionProduct = (req, id) => {
  if (!req.sid) throw fail(400, 'Entre de novo para trocar de produto.');
  db.prepare('UPDATE sessions SET product_id = ? WHERE sid = ?').run(id, req.sid);
};

teamRouter.get('/products', mainOnly, (req, res) => res.json(productOut(req)));

teamRouter.post('/products', mainOnly, wrap(async (req, res) => {
  const name = productName(req.body?.name);
  if (db.prepare('SELECT COUNT(*) AS n FROM users WHERE parent_id = ?').get(req.main.id).n >= 30) throw fail(400, 'O limite é de 30 produtos.');
  // O produto é uma conta sem login próprio: ninguém entra com este e-mail nem com esta senha.
  const email = `produto-${req.main.id}-${crypto.randomBytes(6).toString('hex')}@produtos.zayed.local`;
  const hash = await bcrypt.hash(crypto.randomBytes(24).toString('hex'), 10);
  const { lastInsertRowid: id } = db.prepare('INSERT INTO users (name, email, password_hash, parent_id) VALUES (?, ?, ?, ?)').run(name, email, hash, req.main.id);
  db.prepare('UPDATE users SET settings = ? WHERE id = ?').run(JSON.stringify({ business_name: name }), id);
  if (req.body?.open !== false) setSessionProduct(req, Number(id));
  res.status(201).json({ id: Number(id), name });
}));

teamRouter.post('/products/switch', mainOnly, wrap(async (req, res) => {
  const id = Number(req.body?.id);
  if (id === req.main.id) setSessionProduct(req, null);
  else if (db.prepare('SELECT 1 FROM users WHERE id = ? AND parent_id = ? AND active = 1').get(id, req.main.id)) setSessionProduct(req, id);
  else throw fail(404, 'Produto não encontrado.');
  res.json({ ok: true });
}));

teamRouter.patch('/products/:id', mainOnly, wrap(async (req, res) => {
  const id = Number(req.params.id);
  const row = id === req.main.id ? req.main : db.prepare('SELECT * FROM users WHERE id = ? AND parent_id = ?').get(id, req.main.id);
  if (!row) throw fail(404, 'Produto não encontrado.');
  const name = productName(req.body?.name);
  let s = {};
  try { s = JSON.parse(row.settings || '{}'); } catch {}
  db.prepare('UPDATE users SET settings = ? WHERE id = ?').run(JSON.stringify({ ...s, business_name: name }), id);
  if (id !== req.main.id) db.prepare('UPDATE users SET name = ? WHERE id = ?').run(name, id);
  res.json({ ok: true, name });
}));

// Excluir um produto apaga tudo dele (números, conversas, automações, arquivos). Pede o nome para confirmar.
teamRouter.delete('/products/:id', mainOnly, wrap(async (req, res) => {
  const p = db.prepare('SELECT * FROM users WHERE id = ? AND parent_id = ?').get(Number(req.params.id), req.main.id);
  if (!p) throw fail(404, 'Produto não encontrado.');
  const name = getSettings(p.id).business_name || p.name;
  if (String(req.body?.confirm || '').trim().toLowerCase() !== name.toLowerCase()) throw fail(400, 'Digite o nome do produto para confirmar.');
  for (const c of db.prepare('SELECT id FROM connections WHERE user_id = ?').all(p.id)) await wa.removeConnection(c.id).catch((e) => console.warn('[produto] número', c.id, e.message));
  const files = db.prepare('SELECT file FROM media WHERE user_id = ?').all(p.id).map((m) => m.file);
  db.prepare('UPDATE sessions SET product_id = NULL WHERE product_id = ?').run(p.id);
  db.prepare('DELETE FROM users WHERE id = ?').run(p.id); // o resto sai junto (ON DELETE CASCADE)
  for (const f of files) fs.rm(path.join(MEDIA_DIR, f), () => {});
  res.json({ ok: true });
}));

// ---------- equipe ----------
// Nome que o cliente vê: vai em negrito no WhatsApp, então sem asterisco nem quebra de linha. Vazio = nome do perfil.
const signName = (v) => String(v ?? '').replace(/[*\s]+/g, ' ').trim().slice(0, 60) || null;
const memberOut = (u) => ({
  id: u.id,
  name: u.name,
  email: u.email,
  role: u.account_id ? u.role : 'owner',
  active: !!u.active,
  created_at: u.created_at,
  sign_title: signTitle(u.sign_title, u.name),
  sign_name: u.sign_name || '',
  photo: u.photo_media || null,
  open_chats: db.prepare('SELECT COUNT(*) AS n FROM contacts WHERE assigned_to = ?').get(u.id).n,
});

teamRouter.get('/team', (req, res) => {
  const uid = req.user.id;
  const members = db.prepare('SELECT * FROM users WHERE id = ? OR account_id = ? ORDER BY account_id IS NOT NULL, id').all(uid, uid).map(memberOut);
  const invites =
    req.role === 'agent'
      ? []
      : db.prepare('SELECT id, token, role, name, created_at FROM invites WHERE account_id = ? AND used_at IS NULL ORDER BY id DESC').all(uid);
  res.json({ members, invites, me: req.member.id, role: req.role });
});

teamRouter.post('/team/invites', adminOnly, wrap(async (req, res) => {
  const role = req.body?.role === 'admin' ? 'admin' : 'agent';
  const name = String(req.body?.name || '').trim().slice(0, 80);
  const pending = db.prepare('SELECT COUNT(*) AS n FROM invites WHERE account_id = ? AND used_at IS NULL').get(req.user.id).n;
  if (pending >= 20) throw fail(400, 'Muitos convites esperando. Cancele os que não vai usar.');
  const members = 1 + db.prepare('SELECT COUNT(*) AS n FROM users WHERE account_id = ?').get(req.user.id).n;
  const maxMembers = limitsOf(req.user.id).members;
  if (members + pending >= maxMembers) {
    throw fail(402, `Seu plano permite ${maxMembers} ${maxMembers === 1 ? 'pessoa' : 'pessoas'} na equipe (contando você e os convites pendentes). Mude de plano em Configurações › Assinatura.`);
  }
  const token = crypto.randomBytes(20).toString('hex');
  const { lastInsertRowid } = db.prepare('INSERT INTO invites (account_id, token, role, name) VALUES (?, ?, ?, ?)').run(req.user.id, token, role, name);
  res.status(201).json(db.prepare('SELECT id, token, role, name, created_at FROM invites WHERE id = ?').get(lastInsertRowid));
}));

teamRouter.delete('/team/invites/:id', adminOnly, wrap(async (req, res) => {
  const r = db.prepare('DELETE FROM invites WHERE id = ? AND account_id = ? AND used_at IS NULL').run(req.params.id, req.user.id);
  if (!r.changes) throw fail(404, 'Convite não encontrado.');
  res.json({ ok: true });
}));

function ownMember(req) {
  const m = db.prepare('SELECT * FROM users WHERE id = ? AND account_id = ?').get(req.params.id, req.user.id);
  if (!m) throw fail(404, 'Pessoa não encontrada na equipe (o dono da conta não pode ser alterado aqui).');
  return m;
}

teamRouter.patch('/team/:id', adminOnly, wrap(async (req, res) => {
  const m = ownMember(req);
  if (req.body?.sign_title !== undefined || req.body?.sign_name !== undefined) {
    // Como a pessoa assina as mensagens (Consultor / Consultora / Atendente e o nome).
    if (req.body.sign_title !== undefined) db.prepare('UPDATE users SET sign_title = ? WHERE id = ?').run(signTitle(req.body.sign_title), m.id);
    if (req.body.sign_name !== undefined) db.prepare('UPDATE users SET sign_name = ? WHERE id = ?').run(signName(req.body.sign_name), m.id);
    if (req.body.role === undefined && req.body.active === undefined) return res.json(memberOut(db.prepare('SELECT * FROM users WHERE id = ?').get(m.id)));
  }
  if (m.id === req.member.id) throw fail(400, 'Você não pode mudar o seu próprio acesso.');
  const role = req.body?.role !== undefined ? (req.body.role === 'admin' ? 'admin' : 'agent') : m.role;
  const active = req.body?.active !== undefined ? (req.body.active ? 1 : 0) : m.active;
  db.prepare('UPDATE users SET role = ?, active = ? WHERE id = ?').run(role, active, m.id);
  // Desativado: as conversas dele voltam para a fila.
  if (!active) db.prepare('UPDATE contacts SET assigned_to = NULL WHERE assigned_to = ?').run(m.id);
  res.json(memberOut(db.prepare('SELECT * FROM users WHERE id = ?').get(m.id)));
}));

teamRouter.delete('/team/:id', adminOnly, wrap(async (req, res) => {
  const m = ownMember(req);
  if (m.id === req.member.id) throw fail(400, 'Você não pode remover a si mesmo.');
  db.prepare('UPDATE contacts SET assigned_to = NULL WHERE assigned_to = ?').run(m.id);
  db.prepare('UPDATE messages SET sent_by = NULL WHERE sent_by = ?').run(m.id);
  db.prepare('DELETE FROM users WHERE id = ?').run(m.id);
  res.json({ ok: true });
}));

// ---------- foto de cada pessoa da equipe ----------
// Fica na biblioteca de mídias da conta (escondida), assim pode ser enviada ao cliente como imagem.
const PHOTO_MIME = /^image\/(jpeg|png|webp)$/;
function setPhoto(accountId, member, buf, mime) {
  const old = member.photo_media && db.prepare('SELECT * FROM media WHERE id = ? AND user_id = ?').get(member.photo_media, accountId);
  let id = null;
  if (buf) {
    const ext = mime === 'image/png' ? '.png' : mime === 'image/webp' ? '.webp' : '.jpg';
    const file = `${accountId}-foto-${crypto.randomBytes(8).toString('hex')}${ext}`;
    fs.writeFileSync(path.join(MEDIA_DIR, file), buf);
    id = Number(db.prepare('INSERT INTO media (user_id, file, original_name, mime, size, hidden) VALUES (?, ?, ?, ?, ?, 1)')
      .run(accountId, file, `foto-${member.id}${ext}`, mime, buf.length).lastInsertRowid);
  }
  db.prepare('UPDATE users SET photo_media = ? WHERE id = ?').run(id, member.id);
  if (old) {
    // A foto antiga só some da biblioteca se nenhuma mensagem a usa.
    if (!db.prepare('SELECT 1 FROM messages WHERE media_id = ? LIMIT 1').get(old.id)) {
      db.prepare('DELETE FROM media WHERE id = ?').run(old.id);
      fs.rmSync(path.join(MEDIA_DIR, old.file), { force: true });
    }
  }
  return db.prepare('SELECT * FROM users WHERE id = ?').get(member.id);
}
const photoBody = express.raw({ type: () => true, limit: 4 * 1024 * 1024 });
function readPhoto(req) {
  const mime = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (!PHOTO_MIME.test(mime)) throw fail(415, 'Use uma foto JPG, PNG ou WEBP.');
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw fail(400, 'Arquivo vazio.');
  return [req.body, mime];
}
const memberOf = (req, id) => (Number(id) === req.user.id ? db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id) : ownMember(req));
teamRouter.post('/me/photo', photoBody, wrap(async (req, res) => {
  const u = setPhoto(req.user.id, req.member, ...readPhoto(req));
  res.json({ user: publicUser(u, req) });
}));
teamRouter.delete('/me/photo', wrap(async (req, res) => res.json({ user: publicUser(setPhoto(req.user.id, req.member, null), req) })));
teamRouter.post('/team/:id/photo', adminOnly, photoBody, wrap(async (req, res) => {
  res.json(memberOut(setPhoto(req.user.id, memberOf(req, req.params.id), ...readPhoto(req))));
}));
teamRouter.delete('/team/:id/photo', adminOnly, wrap(async (req, res) => res.json(memberOut(setPhoto(req.user.id, memberOf(req, req.params.id), null)))));
teamRouter.get('/team/:id/photo', wrap(async (req, res) => {
  const u = db.prepare('SELECT photo_media FROM users WHERE id = ? AND (id = ? OR account_id = ?)').get(req.params.id, req.user.id, req.user.id);
  const m = u?.photo_media && db.prepare('SELECT * FROM media WHERE id = ? AND user_id = ?').get(u.photo_media, req.user.id);
  if (!m) return res.status(404).end();
  res.set('Cache-Control', 'private, max-age=86400');
  res.type(m.mime).sendFile(path.join(MEDIA_DIR, m.file));
}));

// ---------- perfil ----------
teamRouter.get('/me', (req, res) => res.json({ user: publicUser(req.member, req) }));

teamRouter.patch('/me', wrap(async (req, res) => {
  const me = req.member;
  const b = req.body || {};
  const name = b.name !== undefined ? String(b.name).trim().slice(0, 80) : me.name;
  const email = b.email !== undefined ? String(b.email).trim().toLowerCase() : me.email;
  if (name.length < 2) throw fail(400, 'Informe seu nome.');
  if (!EMAIL_RE.test(email)) throw fail(400, 'E-mail inválido.');
  const changingSecret = email !== me.email || b.new_password;
  if (changingSecret && !(await bcrypt.compare(String(b.current_password || ''), me.password_hash))) {
    throw fail(400, 'Para trocar o e-mail ou a senha, informe a senha atual.');
  }
  if (email !== me.email && db.prepare('SELECT 1 FROM users WHERE email = ? AND id <> ?').get(email, me.id)) throw fail(409, 'Já existe uma conta com este e-mail.');
  let hash = me.password_hash;
  if (b.new_password) {
    if (String(b.new_password).length < 8) throw fail(400, 'A nova senha precisa ter pelo menos 8 caracteres.');
    hash = await bcrypt.hash(String(b.new_password), 10);
  }
  const title = b.sign_title !== undefined ? signTitle(b.sign_title) : me.sign_title;
  db.prepare('UPDATE users SET name = ?, email = ?, password_hash = ?, sign_title = ?, sign_name = ? WHERE id = ?').run(name, email, hash, title, b.sign_name !== undefined ? signName(b.sign_name) : me.sign_name, me.id);
  res.json({ user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(me.id), req) });
}));

// ---------- configurações da conta ----------
teamRouter.get('/settings', (req, res) => res.json(getSettings(req.user.id)));

const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
teamRouter.patch('/settings', adminOnly, wrap(async (req, res) => {
  const cur = getSettings(req.user.id);
  const b = req.body || {};
  const next = {
    business_name: b.business_name !== undefined ? String(b.business_name).trim().slice(0, 80) : cur.business_name,
    panel_color: PANEL_COLORS.includes(b.panel_color) ? b.panel_color : cur.panel_color,
    signature: b.signature !== undefined ? !!b.signature : cur.signature,
    sign2: b.signature !== undefined ? !!b.signature : cur.signature,
    auto_assign: b.auto_assign !== undefined ? !!b.auto_assign : cur.auto_assign,
    agents_see_all: b.agents_see_all !== undefined ? !!b.agents_see_all : cur.agents_see_all,
    intro_photo: b.intro_photo !== undefined ? !!b.intro_photo : cur.intro_photo,
    drop_minutes: [2, 5, 10, 15, 30, 60].includes(Number(b.drop_minutes)) ? Number(b.drop_minutes) : cur.drop_minutes,
    hours: cur.hours,
  };
  if (b.hours) {
    const days = {};
    for (let d = 0; d < 7; d++) {
      const span = b.hours.days?.[d];
      if (Array.isArray(span) && HM.test(span[0]) && HM.test(span[1])) days[d] = [span[0], span[1]];
    }
    const tz = Number(b.hours.tz);
    next.hours = {
      enabled: !!b.hours.enabled,
      tz: Number.isFinite(tz) && Math.abs(tz) <= 840 ? Math.round(tz) : cur.hours.tz,
      days,
      message: String(b.hours.message ?? cur.hours.message).slice(0, 1000),
    };
    if (next.hours.enabled && !next.hours.message.trim()) throw fail(400, 'Escreva a mensagem de fora do horário.');
  }
  db.prepare('UPDATE users SET settings = ? WHERE id = ?').run(JSON.stringify(next), req.user.id);
  publish(req.user.id, 'settings', next);
  res.json(next);
}));

// ---------- números de WhatsApp ----------
teamRouter.get('/connections', (req, res) => {
  const st = billingState(req.user.id);
  const max = wa.maxConnections(req.user.id);
  res.json({
    max,
    uazapi_auto: uazAuto(), // o servidor cria as instâncias do uazapi sozinho
    plan: st.active && st.plan ? st.plan.name : null,
    trial: st.trial,
    unlimited: st.unlimited,
    plan_active: st.active,
    can_upgrade: !st.unlimited && max < wa.MAX_CONNECTIONS, // um plano maior libera mais números
    ...wa.getStatus(req.user.id),
  });
});

teamRouter.post('/connections', adminOnly, wrap(async (req, res) => {
  const id = wa.createConnection(req.user.id, req.body?.name, req.body?.kind);
  publish(req.user.id, 'wa', wa.getStatus(req.user.id));
  res.status(201).json(wa.listConnections(req.user.id).find((c) => c.id === id));
}));

function ownConnection(req) {
  const c = db.prepare('SELECT * FROM connections WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!c) throw fail(404, 'Número não encontrado.');
  return c;
}

teamRouter.patch('/connections/:id', adminOnly, wrap(async (req, res) => {
  const c = ownConnection(req);
  const b = req.body || {};
  const name = b.name !== undefined ? String(b.name).trim().slice(0, 40) : c.name;
  if (!name) throw fail(400, 'Dê um nome ao número.');
  const color = b.color !== undefined ? (/^#[0-9a-f]{6}$/i.test(b.color) ? b.color : null) : c.color;
  const paused = b.paused !== undefined ? (b.paused ? 1 : 0) : c.paused;
  db.prepare('UPDATE connections SET name = ?, color = ?, paused = ? WHERE id = ?').run(name, color, paused, c.id);
  publish(req.user.id, 'wa', wa.getStatus(req.user.id));
  res.json(wa.listConnections(req.user.id).find((x) => x.id === c.id));
}));

// API oficial da Meta: salva os dados (testados na hora) e conecta.
teamRouter.put('/connections/:id/cloud', adminOnly, wrap(async (req, res) => {
  const c = ownConnection(req);
  if (c.kind !== 'cloud' && c.phone && c.status === 'connected') throw fail(409, 'Este número está conectado por QR Code. Crie uma conexão nova para a API oficial.');
  await saveCloud(c.id, req.body || {});
  res.json(await wa.connect(c.id));
}));
// Modelos aprovados (para conversas da API oficial fora da janela de 24 horas). Qualquer atendente pode usar.
teamRouter.get('/connections/:id/templates', wrap(async (req, res) => {
  const c = ownConnection(req);
  if (c.kind !== 'cloud') throw fail(400, 'Modelos só existem nos números ligados pela API oficial.');
  if (process.env.WA_FAKE === '1' && !process.env.WACLOUD_API) {
    return res.json({ templates: [{ name: 'retomar_conversa', language: 'pt_BR', category: 'UTILITY', body: 'Olá {{1}}! Vi que você falou com a gente. Posso ajudar em algo?', vars: 1 }] });
  }
  res.json({ templates: await listTemplates(c) });
}));

// uazapi: o painel manda o endereço público do webhook (passa pela ponte, se houver) e, se quiser, o telefone para o código de pareamento.
teamRouter.post('/connections/:id/connect', adminOnly, wrap(async (req, res) => {
  const b = req.body || {};
  const hookBase = /^https:\/\/[^\s]+$/i.test(String(b.hook_base || '')) ? String(b.hook_base) : null;
  res.json(await wa.connect(ownConnection(req).id, { hookBase, phone: /^\d{10,15}$/.test(String(b.phone || '').replace(/\D/g, '')) ? String(b.phone).replace(/\D/g, '') : null }));
}));
// uazapi com instância própria do cliente: confere o token e guarda.
teamRouter.put('/connections/:id/uazapi', adminOnly, wrap(async (req, res) => {
  const c = ownConnection(req);
  if (c.kind !== 'uazapi' && c.status === 'connected') throw fail(409, 'Este número já está conectado de outro jeito. Crie uma conexão nova para o uazapi.');
  await saveUazapi(c.id, req.body || {});
  publish(req.user.id, 'wa', wa.getStatus(req.user.id));
  res.json(wa.listConnections(req.user.id).find((x) => x.id === c.id));
}));
teamRouter.post('/connections/:id/disconnect', adminOnly, wrap(async (req, res) => res.json(await wa.disconnect(ownConnection(req).id))));

teamRouter.delete('/connections/:id', adminOnly, wrap(async (req, res) => {
  const c = ownConnection(req);
  await wa.removeConnection(c.id);
  res.json({ ok: true });
}));
