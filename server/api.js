import express, { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { db, MEDIA_DIR } from './db.js';
import { requireAuth, roleGuard, getSettings } from './auth.js';
import { subscribe, publish } from './events.js';
import * as wa from './whatsapp.js';
import { getContact, getTestContact, sendToContact, sendMediaToContact, sendTemplateToContact, receive, decorate, deleteMessage, editMessage, setService, upsertWaContact, assignContact, introduceAgent, transferInfo, addContactEvent } from './chat.js';
import { resetRun, startFlow, botCovers } from './flowEngine.js';
import { parseTags, joinTags, ensureTags, TAG_COLORS, getFields, cleanVarName, addedTags, updateContact } from './leads.js';
import { recordTagSales } from './sales.js';
import { requireFeature } from './billing.js';
import { queueAvatars, AVATAR_DIR } from './avatars.js';
import { salesFunnelFlows } from './funnelTemplate.js';
import { handedBack } from './ai.js';

/** Rotas sem login: só a leitura de fluxos compartilhados por link. */
export const publicRouter = Router();
publicRouter.get('/flows/:token', (req, res) => {
  const f = /^[\w-]{8,64}$/.test(req.params.token) && db.prepare('SELECT name, graph FROM flows WHERE share_token = ?').get(req.params.token);
  if (!f) return res.status(404).json({ error: 'Este fluxo não está mais compartilhado.' });
  res.set('Access-Control-Allow-Origin', '*');
  res.json({ zayed_flow: 1, name: f.name, graph: JSON.parse(f.graph) });
});

publicRouter.get('/quick-replies/:token', (req, res) => {
  const p = /^[\w-]{8,64}$/.test(req.params.token) && db.prepare('SELECT * FROM qr_profiles WHERE share_token = ?').get(req.params.token);
  if (!p) return res.status(404).json({ error: 'Este perfil não está mais compartilhado.' });
  res.set('Access-Control-Allow-Origin', '*');
  res.json({ zayed_quick_replies: 1, name: p.name, items: db.prepare('SELECT shortcut, body FROM quick_replies WHERE profile_id = ? AND body != \'\' ORDER BY shortcut').all(p.id) });
});

export const api = Router();
api.use(requireAuth, roleGuard);

// Erros lançados com .status viram resposta JSON com a mensagem.
const wrap = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (!err.status) console.error(err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Erro interno. Tente novamente.' });
  }
};

const fail = (status, message) => Object.assign(new Error(message), { status });

// ---------- tempo real ----------
api.get('/events', (req, res) => subscribe(req.user.id, res));

// ---------- visão geral ----------
api.get('/stats', (req, res) => {
  const uid = req.user.id;
  const one = (sql, ...p) => Object.values(db.prepare(sql).get(uid, ...p))[0];
  const daily = db
    .prepare(
      `SELECT date(m.created_at) AS day,
              SUM(m.direction = 'in')  AS received,
              SUM(m.direction = 'out') AS sent
         FROM messages m JOIN contacts c ON c.id = m.contact_id
        WHERE m.user_id = ? AND c.is_test = 0 AND m.created_at >= date('now', '-13 days')
        GROUP BY day ORDER BY day`
    )
    .all(uid);
  res.json({
    contacts: one('SELECT COUNT(*) FROM contacts WHERE user_id = ? AND is_test = 0'),
    newContacts7d: one("SELECT COUNT(*) FROM contacts WHERE user_id = ? AND is_test = 0 AND created_at >= datetime('now','-7 days')"),
    receivedToday: one("SELECT COUNT(*) FROM messages m JOIN contacts c ON c.id = m.contact_id WHERE m.user_id = ? AND c.is_test = 0 AND m.direction = 'in' AND m.created_at >= date('now')"),
    sentToday: one("SELECT COUNT(*) FROM messages m JOIN contacts c ON c.id = m.contact_id WHERE m.user_id = ? AND c.is_test = 0 AND m.direction = 'out' AND m.created_at >= date('now')"),
    automatedToday: one("SELECT COUNT(*) FROM messages m JOIN contacts c ON c.id = m.contact_id WHERE m.user_id = ? AND c.is_test = 0 AND m.source IN ('flow', 'ai') AND m.created_at >= date('now')"),
    activeFlows: one('SELECT COUNT(*) FROM flows WHERE user_id = ? AND active = 1'),
    unread: one('SELECT COALESCE(SUM(unread), 0) FROM contacts WHERE user_id = ? AND is_test = 0'),
    daily,
    whatsapp: wa.getStatus(uid),
  });
});

// ---------- WhatsApp ----------
api.get('/whatsapp', (req, res) => res.json(wa.getStatus(req.user.id)));
// Atalhos antigos: conectam/desconectam o primeiro número da conta.
api.post('/whatsapp/connect', wrap(async (req, res) => {
  if (req.role === 'agent') throw fail(403, 'Só administradores podem fazer isso.');
  const first = wa.listConnections(req.user.id)[0]?.id || wa.createConnection(req.user.id, 'Principal');
  await wa.connect(first);
  res.json(wa.getStatus(req.user.id));
}));
api.post('/whatsapp/disconnect', wrap(async (req, res) => {
  if (req.role === 'agent') throw fail(403, 'Só administradores podem fazer isso.');
  for (const c of wa.listConnections(req.user.id)) await wa.disconnect(c.id);
  res.json(wa.getStatus(req.user.id));
}));

/** Atendente com "ver só as minhas" não abre conversa de outra pessoa. Todo mundo vê o histórico inteiro. */
function canSee(req, c) {
  if (!c) return false;
  if (req.role !== 'agent' || getSettings(req.user.id).agents_see_all) return true;
  return !c.assigned_to || c.assigned_to === req.member.id;
}

// ---------- conversas ----------
api.get('/chats', (req, res) => {
  const rows = db
    .prepare(
      `SELECT c.*, u.name AS assigned_name, n.name AS connection_name,
         r.flow_id AS run_flow_id, rf.name AS run_flow_name,
         (SELECT e.flow_id FROM flow_executions e WHERE e.contact_id = c.id ORDER BY e.id DESC LIMIT 1) AS last_flow_id,
         (SELECT GROUP_CONCAT(l.tag, ',') FROM contact_tag_log l WHERE l.contact_id = c.id AND l.created_at >= datetime('now', '-3 hours', 'start of day', '+3 hours')) AS tags_today
         FROM contacts c
         LEFT JOIN flow_runs r ON r.contact_id = c.id
         LEFT JOIN flows rf ON rf.id = r.flow_id
         LEFT JOIN users u ON u.id = c.assigned_to
         LEFT JOIN connections n ON n.id = c.connection_id
        WHERE c.user_id = ? AND c.is_test = 0 AND c.last_message_at IS NOT NULL
        ORDER BY c.last_message_at DESC LIMIT 300`
    )
    .all(req.user.id);
  const mine = rows.filter((c) => canSee(req, c));
  // Há robô para o número desta conversa. Se está pausado ou com a equipe, a tela confere na hora (muda sem recarregar).
  const cover = new Map();
  for (const c of mine) {
    if (!cover.has(c.connection_id)) cover.set(c.connection_id, botCovers(req.user.id, c.connection_id));
    c.bot_on = cover.get(c.connection_id);
  }
  res.json(mine);
  queueAvatars(mine.slice(0, 60)); // fotos de perfil: as conversas mais recentes primeiro
  wa.watchPresence(req.user.id, mine.slice(0, 40)).catch(() => {}); // status online das conversas recentes
});

/** "Interromper": para a automação que está atendendo este lead (a conversa continua normal). */
api.post('/chats/:id/stop-flow', (req, res) => {
  const c = getContact(req.user.id, req.params.id);
  if (!canSee(req, c)) throw fail(404, 'Conversa não encontrada.');
  resetRun(c.id);
  res.json({ ok: true });
});

/** Foto de perfil do contato (buscada no WhatsApp). */
api.get('/contacts/:id/avatar', (req, res) => {
  const c = getContact(req.user.id, req.params.id);
  if (!c?.avatar || !/^c\d+\.(jpg|svg)$/.test(c.avatar)) return res.status(404).end();
  res.set('Cache-Control', 'private, max-age=86400');
  res.sendFile(path.join(AVATAR_DIR, c.avatar), (e) => e && !res.headersSent && res.status(404).end());
});

api.get('/chats/:id/messages', wrap(async (req, res) => {
  const contact = getContact(req.user.id, req.params.id);
  if (!canSee(req, contact)) throw fail(404, 'Conversa não encontrada.');
  const before = Number(req.query.before) || Number.MAX_SAFE_INTEGER;
  const rows = db
    .prepare('SELECT * FROM messages WHERE contact_id = ? AND id < ? ORDER BY id DESC LIMIT 100')
    .all(contact.id, before);
  // Registros da equipe (transferências) do mesmo trecho da conversa.
  const list = rows.reverse();
  const from = list.length === 100 ? list[0].created_at : '0000'; // ainda há mensagens mais antigas: só deste trecho
  const until = req.query.before ? db.prepare('SELECT created_at FROM messages WHERE id = ?').get(before)?.created_at || '9999' : '9999';
  const who = db.prepare('SELECT name FROM users WHERE id = ?');
  const events = db.prepare("SELECT * FROM contact_events WHERE contact_id = ? AND kind NOT IN ('transfer_req', 'ai_question') AND created_at >= ? AND created_at < ? ORDER BY id")
    .all(contact.id, from, until).map((e) => ({ ...e, by_name: e.by_user ? who.get(e.by_user)?.name || null : null }));
  contact.bot_on = botCovers(req.user.id, contact.connection_id);
  res.json({ contact, messages: decorate(list), events, window: contact.is_test ? null : wa.cloudWindow(req.user.id, contact) });
  queueAvatars([contact]);
  wa.watchPresence(req.user.id, [contact], contact).catch(() => {});
}));

const quotedParam = (b) => (Number(b?.quoted_id) > 0 ? Number(b.quoted_id) : null);

api.post('/chats/:id/messages', wrap(async (req, res) => {
  if (!canSee(req, getContact(req.user.id, req.params.id))) throw fail(404, 'Conversa não encontrada.');
  res.status(201).json(await sendToContact(req.user.id, Number(req.params.id), req.body?.body, 'manual', { quotedId: quotedParam(req.body), sentBy: req.member.id }));
}));

// Modelo aprovado (números da API oficial), para chamar o cliente fora da janela de 24 horas.
api.post('/chats/:id/template', wrap(async (req, res) => {
  if (!canSee(req, getContact(req.user.id, req.params.id))) throw fail(404, 'Conversa não encontrada.');
  const b = req.body || {};
  res.status(201).json(await sendTemplateToContact(req.user.id, Number(req.params.id), { name: b.name, language: b.language, params: b.params, body: b.body, sentBy: req.member.id }));
}));

// Envia um arquivo (já enviado para /media) ou um áudio gravado.
api.post('/chats/:id/media', wrap(async (req, res) => {
  const b = req.body || {};
  res.status(201).json(
    await sendMediaToContact(req.user.id, Number(req.params.id), Number(b.media_id), {
      caption: b.caption,
      asVoice: !!b.as_voice,
      source: 'manual',
      quotedId: quotedParam(b),
      sentBy: req.member.id,
    })
  );
}));

function contactUpdate(req, sql, ...args) {
  const c = getContact(req.user.id, req.params.id);
  if (!canSee(req, c)) throw fail(404, 'Conversa não encontrada.');
  db.prepare(sql).run(...args, c.id);
  const updated = getContact(req.user.id, c.id);
  publish(req.user.id, 'contact', { contact: updated });
  return updated;
}

api.post('/chats/:id/read', wrap(async (req, res) => {
  const c = contactUpdate(req, 'UPDATE contacts SET unread = 0 WHERE id = ?');
  if (!c.is_test) wa.sendSeen(req.user.id, c.wa_id || `${c.phone}@c.us`).catch(() => {});
  res.json({ ok: true });
}));

api.post('/chats/:id/unread', wrap(async (req, res) => {
  res.json(contactUpdate(req, 'UPDATE contacts SET unread = MAX(unread, 1) WHERE id = ?'));
}));

api.post('/chats/:id/archive', wrap(async (req, res) => {
  res.json(contactUpdate(req, 'UPDATE contacts SET archived = ? WHERE id = ?', req.body?.archived === false ? 0 : 1));
}));

// Assumir ou finalizar o atendimento humano (com uma mensagem opcional ao cliente).
api.post('/chats/:id/service', wrap(async (req, res) => {
  const action = req.body?.action;
  const text = String(req.body?.message || '').trim();
  const contactId = Number(req.params.id);
  const before = getContact(req.user.id, contactId);
  if (!before) throw fail(404, 'Conversa não encontrada.');
  // Ao assumir, a mensagem sai depois de pausar o robô; ao finalizar, antes de devolver a ele.
  if (action === 'finish' && text) await sendToContact(req.user.id, contactId, text, 'manual', { sentBy: req.member.id });
  const c = setService(req.user.id, contactId, action, req.member.id);
  if (action === 'finish') handedBack(req.user.id, contactId);
  if (action === 'take' && before.assigned_to !== req.member.id) await introduceAgent(req.user.id, contactId, req.member.id);
  if (action === 'take' && text) await sendToContact(req.user.id, contactId, text, 'manual', { sentBy: req.member.id });
  res.json(getContact(req.user.id, contactId) || c);
}));

// Histórico de atendimento: quem da equipe já atendeu este cliente, quando, e as passagens de uma pessoa para outra.
api.get('/chats/:id/history', wrap(async (req, res) => {
  const c = getContact(req.user.id, req.params.id);
  if (!canSee(req, c)) throw fail(404, 'Conversa não encontrada.');
  const people = db.prepare(`SELECT m.sent_by AS id, u.name, u.photo_media AS photo, COUNT(*) AS messages, MIN(m.created_at) AS first_at, MAX(m.created_at) AS last_at
      FROM messages m LEFT JOIN users u ON u.id = m.sent_by
     WHERE m.contact_id = ? AND m.sent_by IS NOT NULL GROUP BY m.sent_by ORDER BY last_at DESC`).all(c.id);
  const events = db.prepare("SELECT id, kind, text, note, created_at FROM contact_events WHERE contact_id = ? AND kind NOT IN ('transfer_req', 'ai_question') ORDER BY id DESC LIMIT 60").all(c.id);
  res.json({ current: c.assigned_to || null, people: people.map((p) => ({ ...p, name: p.name || 'Pessoa removida da equipe' })), events });
}));

// ---------- Transferência com aceite ----------
// Passar a conversa para outra pessoa vira um pedido: ela recebe um popup e escolhe aceitar ou recusar.
// Enquanto não aceita, a conversa continua com quem pediu. seen: 0 = esperando, 1 = aceito/visto, 2 = recusado, 3 = cancelado.
const nameOf = (id) => db.prepare('SELECT name FROM users WHERE id = ?').get(id)?.name || 'Alguém da equipe';

// Pedidos e respostas que a pessoa ainda não viu (pedido para ela aceitar; recusa de um pedido que ela fez).
api.get('/transfers/pending', (req, res) => {
  const rows = db.prepare("SELECT * FROM contact_events WHERE user_id = ? AND kind IN ('transfer_req', 'transfer_reject') AND to_user = ? AND seen = 0 ORDER BY id")
    .all(req.user.id, req.member.id);
  res.json(rows.map(transferInfo));
});
const myRequest = (req) => {
  const e = db.prepare("SELECT * FROM contact_events WHERE id = ? AND user_id = ? AND to_user = ?").get(req.params.id, req.user.id, req.member.id);
  if (!e) throw fail(404, 'Pedido não encontrado.');
  return e;
};
// Recusa já vista (só some o aviso).
api.post('/transfers/:id/seen', wrap(async (req, res) => {
  const e = myRequest(req);
  if (e.kind === 'transfer_reject' && !e.seen) db.prepare('UPDATE contact_events SET seen = 1 WHERE id = ?').run(e.id);
  res.json({ ok: true });
}));
api.post('/transfers/:id/accept', wrap(async (req, res) => {
  const e = myRequest(req);
  if (e.kind !== 'transfer_req' || e.seen !== 0) throw fail(409, e.seen === 3 ? 'Esse pedido foi cancelado.' : 'Esse pedido já foi respondido.');
  db.prepare('UPDATE contact_events SET seen = 1 WHERE id = ?').run(e.id);
  publish(req.user.id, 'transfer_done', { id: e.id });
  const before = getContact(req.user.id, e.contact_id);
  const c = assignContact(req.user.id, e.contact_id, req.member.id, { by: e.by_user, note: e.note, to: req.member.id });
  if (before?.assigned_to !== req.member.id) await introduceAgent(req.user.id, e.contact_id, req.member.id);
  res.json({ contact: getContact(req.user.id, e.contact_id) || c });
}));
api.post('/transfers/:id/reject', wrap(async (req, res) => {
  const e = myRequest(req);
  if (e.kind !== 'transfer_req' || e.seen !== 0) throw fail(409, 'Esse pedido já foi respondido.');
  db.prepare('UPDATE contact_events SET seen = 2 WHERE id = ?').run(e.id);
  publish(req.user.id, 'transfer_done', { id: e.id });
  // Quem pediu recebe o aviso de que foi recusado; a conversa continua com ele.
  addContactEvent(req.user.id, e.contact_id, 'transfer_reject', `${nameOf(req.member.id)} recusou a transferência`, { by: req.member.id, to: e.by_user, note: String(req.body?.reason || '').trim().slice(0, 300) || null });
  res.json({ ok: true });
}));

// Transferir: passa a conversa para alguém da equipe (atendente só transfere a dele ou uma sem dono).
api.post('/chats/:id/assign', wrap(async (req, res) => {
  const c = getContact(req.user.id, req.params.id);
  if (!canSee(req, c)) throw fail(404, 'Conversa não encontrada.');
  if (req.role === 'agent' && c.assigned_to && c.assigned_to !== req.member.id) throw fail(403, 'Esta conversa é de outra pessoa da equipe.');
  const member = req.body?.member_id === 'me' ? req.member.id : Number(req.body?.member_id) || null;
  // Para outra pessoa: vira pedido. Pedido anterior da mesma conversa ainda sem resposta é cancelado.
  if (member && member !== req.member.id) {
    const ok = db.prepare('SELECT 1 FROM users WHERE id = ? AND active = 1 AND (id = ? OR account_id = ?)').get(member, req.user.id, req.user.id);
    if (!ok) throw fail(400, 'Essa pessoa não faz parte da equipe.');
    if (member === c.assigned_to) throw fail(400, 'A conversa já está com essa pessoa.');
    for (const old of db.prepare("SELECT id FROM contact_events WHERE contact_id = ? AND kind = 'transfer_req' AND seen = 0").all(c.id)) {
      db.prepare('UPDATE contact_events SET seen = 3 WHERE id = ?').run(old.id);
      publish(req.user.id, 'transfer_done', { id: old.id });
    }
    // Quem pede fica como responsável enquanto espera (se a conversa estava sem ninguém).
    if (!c.assigned_to) db.prepare('UPDATE contacts SET assigned_to = ? WHERE id = ?').run(req.member.id, c.id);
    const ev = addContactEvent(req.user.id, c.id, 'transfer_req', `${nameOf(req.member.id)} pediu para transferir para ${nameOf(member)}`, {
      by: req.member.id, to: member, note: String(req.body?.note || '').trim().slice(0, 500) || null,
    });
    return res.json({ ...getContact(req.user.id, c.id), pending: true, request_id: ev.id, to_name: nameOf(member) });
  }
  const out = assignContact(req.user.id, c.id, member, { by: req.member.id, note: req.body?.note });
  if (member && member !== c.assigned_to) await introduceAgent(req.user.id, c.id, member);
  res.json(getContact(req.user.id, c.id) || out);
}));

api.patch('/messages/:id', wrap(async (req, res) => res.json(await editMessage(req.user.id, Number(req.params.id), req.body?.body))));
api.delete('/messages/:id', wrap(async (req, res) => {
  // Histórico só o administrador apaga: atendentes não podem sumir com mensagens.
  if (req.role === 'agent') throw fail(403, 'Só administradores podem apagar mensagens.');
  res.json(await deleteMessage(req.user.id, Number(req.params.id)));
}));

// ---------- respostas prontas (atalhos com "/") ----------
/** Perfil "Geral" da conta (criado na primeira vez) e respostas antigas sem perfil passam para ele. */
function defaultProfile(userId) {
  let p = db.prepare('SELECT * FROM qr_profiles WHERE user_id = ? AND is_default = 1').get(userId);
  if (!p) {
    const { lastInsertRowid } = db.prepare("INSERT INTO qr_profiles (user_id, name, is_default) VALUES (?, 'Geral', 1)").run(userId);
    p = db.prepare('SELECT * FROM qr_profiles WHERE id = ?').get(lastInsertRowid);
  }
  db.prepare('UPDATE quick_replies SET profile_id = ? WHERE user_id = ? AND (profile_id IS NULL OR profile_id NOT IN (SELECT id FROM qr_profiles WHERE user_id = ?))').run(p.id, userId, userId);
  return p;
}
function ownProfile(userId, id) {
  const p = db.prepare('SELECT * FROM qr_profiles WHERE id = ? AND user_id = ?').get(Number(id), userId);
  if (!p) throw fail(404, 'Perfil não encontrado.');
  return p;
}
const profileName = (v) => {
  const name = String(v || '').trim().replace(/\s+/g, ' ').slice(0, 40);
  if (!name) throw fail(400, 'Dê um nome ao perfil.');
  return name;
};
const shareUrl = (req, token) => `${req.protocol}://${req.get('host')}/api/public/quick-replies/${token}`;

api.get('/qr-profiles', (req, res) => {
  defaultProfile(req.user.id);
  res.json(db.prepare(`SELECT p.id, p.name, p.is_default, p.share_token IS NOT NULL AS shared,
      (SELECT COUNT(*) FROM quick_replies q WHERE q.profile_id = p.id) AS count
      FROM qr_profiles p WHERE p.user_id = ? ORDER BY p.is_default DESC, p.name COLLATE NOCASE`).all(req.user.id)
    .map((p) => ({ ...p, is_default: !!p.is_default, shared: !!p.shared })));
});
api.post('/qr-profiles', wrap(async (req, res) => {
  const name = profileName(req.body?.name);
  if (db.prepare('SELECT COUNT(*) n FROM qr_profiles WHERE user_id = ?').get(req.user.id).n >= 50) throw fail(400, 'O limite é de 50 perfis.');
  const { lastInsertRowid } = db.prepare('INSERT INTO qr_profiles (user_id, name) VALUES (?, ?)').run(req.user.id, name);
  res.status(201).json({ id: Number(lastInsertRowid), name, is_default: false, shared: false, count: 0 });
}));
api.patch('/qr-profiles/:id', wrap(async (req, res) => {
  const p = ownProfile(req.user.id, req.params.id);
  db.prepare('UPDATE qr_profiles SET name = ? WHERE id = ?').run(profileName(req.body?.name), p.id);
  res.json({ ok: true });
}));
api.delete('/qr-profiles/:id', wrap(async (req, res) => {
  const p = ownProfile(req.user.id, req.params.id);
  if (p.is_default) throw fail(400, 'O perfil Geral não pode ser excluído.');
  const def = defaultProfile(req.user.id);
  db.prepare('UPDATE quick_replies SET profile_id = ? WHERE profile_id = ?').run(def.id, p.id); // as respostas vão para o Geral
  db.prepare('DELETE FROM qr_profiles WHERE id = ?').run(p.id);
  res.json({ ok: true });
}));
api.post('/qr-profiles/:id/share', wrap(async (req, res) => {
  const p = ownProfile(req.user.id, req.params.id);
  let token = p.share_token;
  if (!token) {
    token = crypto.randomBytes(12).toString('base64url');
    db.prepare('UPDATE qr_profiles SET share_token = ? WHERE id = ?').run(token, p.id);
  }
  res.json({ token, url: shareUrl(req, token) });
}));
api.delete('/qr-profiles/:id/share', wrap(async (req, res) => {
  const p = ownProfile(req.user.id, req.params.id);
  db.prepare('UPDATE qr_profiles SET share_token = NULL WHERE id = ?').run(p.id);
  res.json({ ok: true });
}));
/** Importa um perfil compartilhado (deste ou de outro servidor do Zayed AI) como um perfil novo. */
api.post('/qr-profiles/import', wrap(async (req, res) => {
  const link = String(req.body?.link || '').trim();
  if (!link) throw fail(400, 'Cole o link do perfil.');
  const token = link.match(/\/api\/public\/quick-replies\/([\w-]{8,64})/)?.[1] || (/^[\w-]{8,64}$/.test(link) ? link : null);
  let data = null;
  const local = token && db.prepare('SELECT * FROM qr_profiles WHERE share_token = ?').get(token);
  if (local) {
    data = { name: local.name, items: db.prepare("SELECT shortcut, body FROM quick_replies WHERE profile_id = ? AND body != ''").all(local.id) };
  } else if (/^https?:\/\//i.test(link)) {
    try {
      const r = await fetch(link, { signal: AbortSignal.timeout(10_000), redirect: 'follow' });
      if (!r.ok) throw new Error();
      data = JSON.parse((await r.text()).slice(0, 2_000_000));
    } catch {
      throw fail(400, 'Não foi possível abrir esse link. Confira se ele está certo e ainda compartilhado.');
    }
  } else {
    throw fail(404, 'Link não encontrado. Ele pode ter deixado de ser compartilhado.');
  }
  const items = (Array.isArray(data?.items) ? data.items : []).slice(0, 500)
    .map((x) => ({ shortcut: String(x?.shortcut || '').trim().replace(/^\/+/, '').toLowerCase().slice(0, 30), body: String(x?.body || '').slice(0, 4000) }))
    .filter((x) => /^[a-z0-9à-ú_-]{1,30}$/i.test(x.shortcut) && x.body.trim());
  if (!items.length) throw fail(400, 'Esse link não tem respostas para importar.');
  let name = String(data.name || 'Perfil importado').slice(0, 40);
  for (let i = 2; db.prepare('SELECT 1 FROM qr_profiles WHERE user_id = ? AND name = ?').get(req.user.id, name); i++) name = `${String(data.name || 'Perfil importado').slice(0, 34)} (${i})`;
  const { lastInsertRowid: pid } = db.prepare('INSERT INTO qr_profiles (user_id, name) VALUES (?, ?)').run(req.user.id, name);
  const ins = db.prepare('INSERT INTO quick_replies (user_id, shortcut, body, profile_id) VALUES (?, ?, ?, ?)');
  const taken = (s) => db.prepare('SELECT 1 FROM quick_replies WHERE user_id = ? AND shortcut = ?').get(req.user.id, s);
  let renamed = 0;
  for (const it of items) {
    let s = it.shortcut;
    for (let i = 2; taken(s); i++) s = `${it.shortcut.slice(0, 26)}-${i}`; // atalho que já existe ganha um número
    if (s !== it.shortcut) renamed++;
    ins.run(req.user.id, s, it.body, pid);
  }
  res.status(201).json({ id: Number(pid), name, imported: items.length, renamed });
}));

// Atalhos de exemplo para venda com pagamento na entrega (pós-pago): o roteiro de fechamento
// (endereço → CPF → declaração → pedido agendado) e as mensagens de cada etapa da entrega.
// Os campos entre colchetes o cliente troca pelos dados dele.
const POSTPAID_EXAMPLES = [
  ['endereco', 'Para eu registrar o seu pedido, me envie o endereço completo 📦\n\nCEP:\nRua:\nNúmero:\nBairro:\nCidade:\nEstado:\nPonto de referência:'],
  ['pedir-cpf', 'Agora só preciso do seu CPF, {{primeiro_nome}}. Ele vai apenas no cadastro do pedido, para a entrega sair no seu nome 🙏'],
  ['declaracao', 'DECLARAÇÃO DE CONFIRMAÇÃO DE COMPRA\n\nEu, {{nome}}, CPF [CPF], residente em [ENDEREÇO], telefone {{telefone}}, declaro que fiz o pedido de [PRODUTO], [TRATAMENTO] no valor de [VALOR], na modalidade pagamento na entrega (pós-pago).\n\n• Confirmo a compra e me comprometo a pagar quando receber o produto.\n• Estou ciente de que, se o pagamento não for feito, poderei ser cobrado(a) pelos meios legais.\n\nPor ser verdade, confirmo.\n[CIDADE], [DATA]'],
  ['confirmar-declaracao', 'Você leu a declaração acima? Se estiver tudo certo, responda *CONFIRMO* que eu já agendo o seu pedido 😊'],
  ['pedido-agendado', 'Pedido agendado ✅ Assim que ele for postado eu te mando o código de rastreio por aqui.'],
  ['codigo-rastreio', 'Oi, {{primeiro_nome}}! Seu pedido já foi enviado 🚚\nCódigo de rastreio: [CÓDIGO]\nVocê pode acompanhar no site dos Correios.'],
  ['saiu-entrega', 'Oi, {{primeiro_nome}}! Seu pedido saiu para entrega hoje 🎉 Deixe alguém em casa para receber.'],
  ['retirar-correios', 'Oi, {{primeiro_nome}}! Os Correios tentaram entregar, mas não encontraram ninguém. Seu pedido está esperando na agência: [ENDEREÇO DA AGÊNCIA]. Leve o código [CÓDIGO] e um documento com foto.'],
  ['link-pagamento', 'Que bom que o seu pedido chegou, {{primeiro_nome}} 😊 Segue o link para pagamento: [LINK]\nVocê escolhe Pix, cartão ou boleto.'],
  ['chave-pix', 'Segue a nossa chave Pix: [SUA CHAVE PIX]\nAssim que pagar, me mande o comprovante por aqui 🙏'],
  ['boleto', 'Segue o seu boleto 🧾\nValor: [VALOR]\nVencimento: [DATA]'],
  ['pagamento-confirmado', 'Pagamento confirmado ✅ Muito obrigado pela confiança, {{primeiro_nome}}! Qualquer dúvida sobre o uso, estou por aqui.'],
  ['cobrar-atrasado', 'Oi, {{primeiro_nome}}, tudo bem? Seu pedido foi entregue e o pagamento ainda está em aberto. Consegue resolver hoje? Segue o link: [LINK]'],
  ['aviso-pendencia', 'Aviso de pendência: o pagamento do pedido entregue em [DATA] segue em aberto. Regularize pelo link [LINK] para evitar novas cobranças. Se já pagou, me envie o comprovante.'],
  ['devolucao', 'Para devolver, é só levar a encomenda a uma agência dos Correios e pedir a devolução ao remetente. Me avise quando enviar 🙏'],
];
api.post('/qr-profiles/examples', wrap(async (req, res) => {
  let name = 'Pós-pago (exemplos)';
  for (let i = 2; db.prepare('SELECT 1 FROM qr_profiles WHERE user_id = ? AND name = ?').get(req.user.id, name); i++) name = `Pós-pago (exemplos ${i})`;
  const { lastInsertRowid: pid } = db.prepare('INSERT INTO qr_profiles (user_id, name) VALUES (?, ?)').run(req.user.id, name);
  const ins = db.prepare('INSERT INTO quick_replies (user_id, shortcut, body, profile_id, sort_order) VALUES (?, ?, ?, ?, ?)');
  const taken = (x) => db.prepare('SELECT 1 FROM quick_replies WHERE user_id = ? AND shortcut = ?').get(req.user.id, x);
  POSTPAID_EXAMPLES.forEach(([short, body], i) => {
    let sc = short;
    for (let n = 2; taken(sc); n++) sc = `${short.slice(0, 26)}-${n}`;
    ins.run(req.user.id, sc, body, pid, i);
  });
  res.status(201).json({ id: Number(pid), name, imported: POSTPAID_EXAMPLES.length });
}));

export const shortcutOf = (v) => String(v).trim().replace(/^\/+/, '').toLowerCase()
  .replace(/\s+/g, '-').replace(/[^a-z0-9à-ú_-]/g, '').replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);

function quickReplyInput(b, current = {}) {
  // O título pode ter espaços ("audio boas-vindas"): vira o atalho "audio-boas-vindas".
  const shortcut = shortcutOf(b?.shortcut ?? current.shortcut ?? '');
  if (!shortcut) throw fail(400, 'Dê um título ao atalho (letras ou números).');
  const body = String(b?.body ?? current.body ?? '').slice(0, 4000);
  let mediaId = b?.media_id !== undefined ? Number(b.media_id) || null : current.media_id ?? null;
  const profileId = b?.profile_id !== undefined ? Number(b.profile_id) || null : current.profile_id ?? null;
  // Fluxo: lista dos atalhos (texto, imagem, áudio...) mandados de uma vez, na ordem.
  // Cada item é um atalho já criado ({ q: id }) ou uma mensagem própria do fluxo ({ body, media_id }).
  let steps = current.steps ? String(current.steps) : '';
  if (b?.steps !== undefined) {
    const list = (Array.isArray(b.steps) ? b.steps : []).slice(0, 10).map((x) => {
      if (typeof x === 'number' || /^\d+$/.test(String(x))) return { q: Number(x) };
      if (x?.q) return { q: Number(x.q) };
      return { body: String(x?.body || '').slice(0, 4000), media_id: Number(x?.media_id) || null };
    }).filter((x) => x.q || x.body.trim() || x.media_id);
    steps = list.length ? JSON.stringify(list) : '';
  }
  if (steps) mediaId = null;
  return { shortcut, body: steps ? '' : body, mediaId, profileId, steps };
}

api.get('/quick-replies', (req, res) => {
  res.json(
    db.prepare(
      `SELECT q.*, m.original_name AS media_name, m.mime AS media_mime
         FROM quick_replies q LEFT JOIN media m ON m.id = q.media_id
        WHERE q.user_id = ? ORDER BY q.sort_order, q.shortcut`
    ).all((defaultProfile(req.user.id), req.user.id)).map((q) => {
      if (!q.steps) return q;
      // Mensagens próprias do fluxo levam o nome e o tipo do arquivo (para mandar áudio como voz).
      const items = parseSteps(q.steps).map((x) => {
        if (!x.media_id) return x;
        const m = db.prepare('SELECT original_name, mime FROM media WHERE id = ?').get(x.media_id);
        return { ...x, media_name: m?.original_name || '', media_mime: m?.mime || '' };
      });
      return { ...q, steps: JSON.stringify(items) };
    })
  );
});

/** Itens do fluxo: aceita o formato antigo ("12,15") e o novo (JSON). */
function parseSteps(steps) {
  const s = String(steps || '');
  if (!s) return [];
  if (s.startsWith('[')) {
    try { return JSON.parse(s); } catch { return []; }
  }
  return s.split(',').map(Number).filter(Boolean).map((q) => ({ q }));
}

function checkQuickReply(req, { shortcut, body, mediaId, profileId, steps }, id = 0) {
  if (steps) {
    const list = parseSteps(steps);
    if (list.length < 2) throw fail(400, 'Junte pelo menos duas mensagens (ex.: um texto e um áudio).');
    const ids = list.filter((x) => x.q).map((x) => x.q);
    if (ids.includes(Number(id))) throw fail(400, 'O fluxo não pode conter ele mesmo.');
    if (ids.length) {
      const ok = db.prepare(`SELECT COUNT(*) n FROM quick_replies WHERE user_id = ? AND steps = '' AND id IN (${ids.map(() => '?').join(',')})`).get(req.user.id, ...ids).n;
      if (ok !== new Set(ids).size) throw fail(400, 'Algum item do fluxo não existe mais. Escolha os atalhos de novo.');
    }
    for (const x of list) {
      if (x.media_id && !db.prepare('SELECT 1 FROM media WHERE id = ? AND user_id = ?').get(x.media_id, req.user.id)) throw fail(400, 'Arquivo do fluxo não encontrado. Envie de novo.');
    }
  } else if (!body.trim() && !mediaId) throw fail(400, 'Escreva a mensagem do atalho no campo Conteúdo.');
  if (mediaId && !db.prepare('SELECT 1 FROM media WHERE id = ? AND user_id = ?').get(mediaId, req.user.id)) throw fail(400, 'Arquivo não encontrado.');
  if (profileId) ownProfile(req.user.id, profileId);
  if (db.prepare('SELECT 1 FROM quick_replies WHERE user_id = ? AND shortcut = ? AND id != ?').get(req.user.id, shortcut, id)) {
    throw fail(409, `Já existe o atalho /${shortcut}.`);
  }
}

api.post('/quick-replies', wrap(async (req, res) => {
  const q = quickReplyInput(req.body);
  checkQuickReply(req, q);
  const { lastInsertRowid } = db
    .prepare('INSERT INTO quick_replies (user_id, shortcut, body, media_id, profile_id, steps, sort_order) VALUES (?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM quick_replies WHERE user_id = ?))')
    .run(req.user.id, q.shortcut, q.body, q.mediaId, q.profileId || defaultProfile(req.user.id).id, q.steps, req.user.id);
  res.status(201).json(db.prepare('SELECT * FROM quick_replies WHERE id = ?').get(lastInsertRowid));
}));

/** Nova ordem (lista de ids na ordem desejada), vinda do arrastar na tela. */
api.post('/quick-replies/order', wrap(async (req, res) => {
  const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter(Boolean).slice(0, 2000);
  const up = db.prepare('UPDATE quick_replies SET sort_order = ? WHERE id = ? AND user_id = ?');
  ids.forEach((id, i) => up.run(i + 1, id, req.user.id));
  res.json({ ok: true });
}));

api.patch('/quick-replies/:id', wrap(async (req, res) => {
  const cur = db.prepare('SELECT * FROM quick_replies WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!cur) throw fail(404, 'Resposta pronta não encontrada.');
  const q = quickReplyInput(req.body, cur);
  checkQuickReply(req, q, cur.id);
  db.prepare('UPDATE quick_replies SET shortcut = ?, body = ?, media_id = ?, profile_id = ?, steps = ? WHERE id = ?').run(q.shortcut, q.body, q.mediaId, q.profileId || defaultProfile(req.user.id).id, q.steps, cur.id);
  res.json(db.prepare('SELECT * FROM quick_replies WHERE id = ?').get(cur.id));
}));

api.delete('/quick-replies/:id', wrap(async (req, res) => {
  const r = db.prepare('DELETE FROM quick_replies WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
  if (!r.changes) throw fail(404, 'Resposta pronta não encontrada.');
  // Tira o atalho apagado dos fluxos que o usavam.
  const gone = Number(req.params.id);
  for (const f of db.prepare("SELECT id, steps FROM quick_replies WHERE user_id = ? AND steps != ''").all(req.user.id)) {
    const before = parseSteps(f.steps);
    const left = before.filter((x) => x.q !== gone);
    if (left.length === before.length) continue;
    if (!left.length) db.prepare('DELETE FROM quick_replies WHERE id = ?').run(f.id); // ficou vazio
    else db.prepare('UPDATE quick_replies SET steps = ? WHERE id = ?').run(JSON.stringify(left), f.id);
  }
  res.json({ ok: true });
}));

// ---------- só no modo de teste (WA_FAKE=1): simula uma mensagem chegando ----------
if (wa.FAKE) {
  // Simula o status de um contato (online, digitando, saiu) no modo de teste.
  api.post('/dev/presence', (req, res) => {
    const phone = String(req.body?.phone || '').replace(/\D/g, '');
    wa.setPresence(req.user.id, `${phone}@c.us`, req.body?.state, Number(req.body?.t) || 0);
    res.json({ ok: true });
  });

  api.post('/dev/incoming', wrap(async (req, res) => {
    const b = req.body || {};
    const phone = String(b.phone || '').replace(/\D/g, '');
    if (phone.length < 10) throw fail(400, 'Telefone inválido.');
    // Sem connection_id: mantém o número da conversa (ou usa o primeiro, se for nova).
    let contact = upsertWaContact(req.user.id, `${phone}@c.us`, b.name || null, null, Number(b.connection_id) || null);
    if (!contact.connection_id) contact = upsertWaContact(req.user.id, `${phone}@c.us`, null, null, wa.listConnections(req.user.id)[0]?.id || null);
    const waMsgId = b.wa_msg_id ? String(b.wa_msg_id) : `false_${phone}@c.us_FAKEIN${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    await receive(req.user.id, contact, b.text, { mediaId: Number(b.media_id) || null, waMsgId, quotedWaId: b.quoted_wa_id || null });
    res.status(201).json({ contact_id: contact.id, wa_msg_id: waMsgId });
  }));
}

// ---------- contatos ----------
api.get('/contacts', (req, res) => {
  const q = `%${String(req.query.q || '').trim()}%`;
  const rows = db
    .prepare(
      `SELECT * FROM contacts
        WHERE user_id = ? AND is_test = 0
          AND (name LIKE ? OR phone LIKE ? OR tags LIKE ?)
        ORDER BY COALESCE(last_message_at, created_at) DESC LIMIT 1000`
    )
    .all(req.user.id, q, q, q);
  res.json(rows);
});

// Extensão do Chrome: acha o cliente da conversa aberta no WhatsApp Web (pelo telefone ou, sem ele, pelo nome).
api.get('/ext/lookup', (req, res) => {
  const d = String(req.query.phone || '').replace(/\D/g, '');
  const cand = new Set(d.length >= 8 ? [d] : []);
  // Brasil: o mesmo celular pode aparecer com ou sem o 9 da frente.
  if (/^55\d{11}$/.test(d) && d[4] === '9') cand.add(d.slice(0, 4) + d.slice(5));
  if (/^55\d{10}$/.test(d) && /[6-9]/.test(d[4])) cand.add(d.slice(0, 4) + '9' + d.slice(4));
  const list = [...cand];
  let c = null;
  if (list.length) {
    const marks = list.map(() => '?').join(',');
    c = db.prepare(`SELECT c.*, u.name AS assigned_name FROM contacts c LEFT JOIN users u ON u.id = c.assigned_to
      WHERE c.user_id = ? AND c.is_test = 0 AND (c.phone IN (${marks}) OR c.wa_id IN (${list.map(() => '?').join(',')})) LIMIT 1`)
      .get(req.user.id, ...list, ...list.map((x) => `${x}@c.us`));
  }
  const name = String(req.query.name || '').trim();
  if (!c && name && !list.length) {
    const rows = db.prepare(`SELECT c.*, u.name AS assigned_name FROM contacts c LEFT JOIN users u ON u.id = c.assigned_to
      WHERE c.user_id = ? AND c.is_test = 0 AND lower(c.name) = lower(?) LIMIT 2`).all(req.user.id, name);
    if (rows.length === 1) c = rows[0]; // nome repetido: melhor não adivinhar
  }
  if (c && !canSee(req, c)) c = null;
  const orders = c ? db.prepare(`SELECT id, product, status, amount_cents, tracking_code, tracking_status, created_at FROM orders
      WHERE user_id = ? AND (contact_id = ? OR customer_phone IN (${[c.phone, ...list].map(() => '?').join(',')})) ORDER BY id DESC LIMIT 5`)
    .all(req.user.id, c.id, c.phone, ...list) : [];
  res.json({ contact: c, orders });
});

api.post('/contacts', wrap(async (req, res) => {
  const name = String(req.body?.name || '').trim();
  const phone = String(req.body?.phone || '').replace(/\D/g, '');
  if (phone.length < 10 || phone.length > 15) throw fail(400, 'Telefone inválido. Use DDI + DDD + número, ex.: 5511999998888.');
  if (db.prepare('SELECT 1 FROM contacts WHERE user_id = ? AND phone = ?').get(req.user.id, phone)) {
    throw fail(409, 'Este telefone já está nos seus contatos.');
  }
  const { lastInsertRowid } = db
    .prepare('INSERT INTO contacts (user_id, phone, name, tags) VALUES (?, ?, ?, ?)')
    .run(req.user.id, phone, name || null, cleanTags(req.body?.tags));
  ensureTags(req.user.id, parseTags(req.body?.tags));
  recordTagSales(req.user.id, Number(lastInsertRowid), parseTags(req.body?.tags));
  res.status(201).json(getContact(req.user.id, lastInsertRowid));
}));

function cleanTags(tags) {
  return [...new Set(String(tags || '').split(',').map((t) => t.trim()).filter(Boolean))].join(', ');
}

api.patch('/contacts/:id', wrap(async (req, res) => {
  const c = getContact(req.user.id, req.params.id);
  if (!c) throw fail(404, 'Contato não encontrado.');
  const b = req.body || {};
  const name = b.name !== undefined ? String(b.name).trim() || null : c.name;
  const notes = b.notes !== undefined ? String(b.notes) : c.notes;
  const tags = b.tags !== undefined ? cleanTags(b.tags) : c.tags;
  if (tags !== c.tags) requireFeature(req.user.id, 'tags');
  const paused = b.bot_paused !== undefined ? (b.bot_paused ? 1 : 0) : c.bot_paused;
  const inService = b.in_service !== undefined ? (b.in_service ? 1 : 0) : c.in_service;
  let fields = getFields(c);
  if (b.fields && typeof b.fields === 'object') {
    fields = {};
    for (const [k, v] of Object.entries(b.fields).slice(0, 100)) {
      const key = cleanVarName(k);
      if (key && String(v ?? '').trim()) fields[key] = String(v).slice(0, 2000);
    }
  }
  db.prepare('UPDATE contacts SET name = ?, notes = ?, tags = ?, bot_paused = ?, in_service = ?, fields = ? WHERE id = ?').run(
    name, notes, tags, paused, inService, JSON.stringify(fields), c.id
  );
  if (b.tags !== undefined) {
    ensureTags(req.user.id, parseTags(tags));
    recordTagSales(req.user.id, c.id, addedTags(c.tags, tags));
  }
  if (b.is_lead !== undefined && !!b.is_lead !== !!c.is_lead) updateContact(req.user.id, c, { is_lead: b.is_lead ? 1 : 0 });
  if (paused) resetRun(c.id);
  // Religou o robô: é o mesmo que devolver a conversa (senão ela segue "em atendimento" e a IA não responde).
  if (b.bot_paused === false && (c.bot_paused || c.in_service) && b.in_service === undefined) {
    setService(req.user.id, c.id, 'finish');
    handedBack(req.user.id, c.id);
  }
  const updated = getContact(req.user.id, c.id);
  publish(req.user.id, 'contact', { contact: updated });
  res.json(updated);
}));

api.delete('/contacts/:id', wrap(async (req, res) => {
  if (req.role === 'agent') throw fail(403, 'Só administradores podem excluir contatos e o histórico de mensagens.');
  const r = db.prepare('DELETE FROM contacts WHERE id = ? AND user_id = ? AND is_test = 0').run(req.params.id, req.user.id);
  if (!r.changes) throw fail(404, 'Contato não encontrado.');
  res.json({ ok: true });
}));

// ---------- automações ----------
function starterGraph() {
  return {
    nodes: [
      { id: 'start', type: 'start', x: 80, y: 160, data: { trigger: 'keyword', keywords: 'oi, olá, bom dia, boa tarde', match: 'contains' } },
      { id: 'n1', type: 'message', x: 400, y: 120, data: { text: 'Olá, {{primeiro_nome}}! 👋 Que bom falar com você.' } },
      {
        id: 'n2', type: 'options', x: 720, y: 100,
        data: {
          text: 'Como posso ajudar?',
          variable: 'assunto',
          options: [
            { id: 'o1', label: 'Conhecer os produtos' },
            { id: 'o2', label: 'Falar com um atendente' },
          ],
        },
      },
      { id: 'n3', type: 'message', x: 1060, y: 40, data: { text: 'Perfeito! Em instantes te envio nosso catálogo.' } },
      { id: 'n4', type: 'handoff', x: 1060, y: 260, data: { text: 'Certo! Vou chamar alguém da equipe para continuar com você.' } },
    ],
    edges: [
      { id: 'e1', source: 'start', sourceHandle: 'out', target: 'n1' },
      { id: 'e2', source: 'n1', sourceHandle: 'out', target: 'n2' },
      { id: 'e3', source: 'n2', sourceHandle: 'o1', target: 'n3' },
      { id: 'e4', source: 'n2', sourceHandle: 'o2', target: 'n4' },
    ],
  };
}

function blankGraph() {
  return { nodes: [{ id: 'start', type: 'start', x: 80, y: 160, data: { trigger: 'keyword', keywords: '', match: 'contains' } }], edges: [] };
}

function getFlow(userId, id) {
  const f = db.prepare('SELECT * FROM flows WHERE id = ? AND user_id = ?').get(id, userId);
  if (!f) throw fail(404, 'Automação não encontrada.');
  return { ...f, graph: JSON.parse(f.graph) };
}

const NODE_TYPES = ['start', 'message', 'media', 'tts', 'delay', 'question', 'options', 'condition', 'action', 'goto', 'webhook', 'handoff', 'ai'];

function validateGraph(graph) {
  if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) throw fail(400, 'Fluxo inválido.');
  if (graph.nodes.length > 400) throw fail(400, 'Fluxo grande demais (máximo de 400 blocos).');
  const starts = graph.nodes.filter((n) => n.type === 'start');
  if (starts.length !== 1) throw fail(400, 'O fluxo precisa ter exatamente um bloco de Início.');
  const bad = graph.nodes.find((n) => !NODE_TYPES.includes(n.type) || typeof n.id !== 'string');
  if (bad) throw fail(400, `Bloco desconhecido no fluxo: ${String(bad.type).slice(0, 30)}.`);
  if (JSON.stringify(graph).length > 1_000_000) throw fail(400, 'Fluxo grande demais.');
}

/** Ao trazer um fluxo de fora: tira referências a arquivos e fluxos que não são deste usuário. */
function sanitizeImported(userId, graph) {
  const g = JSON.parse(JSON.stringify(graph));
  for (const n of g.nodes) {
    n.data = n.data && typeof n.data === 'object' ? n.data : {};
    if (n.type === 'media' && n.data.media_id && !db.prepare('SELECT 1 FROM media WHERE id = ? AND user_id = ?').get(n.data.media_id, userId)) {
      n.data.media_id = null;
      n.data.missing = true;
    }
    if (n.type === 'goto' && n.data.flow_id && !db.prepare('SELECT 1 FROM flows WHERE id = ? AND user_id = ?').get(n.data.flow_id, userId)) {
      n.data.flow_id = null;
    }
  }
  return g;
}

function flowSummary(f) {
  const g = JSON.parse(f.graph);
  const start = g.nodes.find((n) => n.type === 'start');
  return {
    id: f.id, name: f.name, active: f.active, is_default: f.is_default, folder: f.folder, archived: f.archived,
    shared: !!f.share_token, created_at: f.created_at, updated_at: f.updated_at,
    nodes: g.nodes.length, trigger: start?.data?.trigger || 'keyword', keywords: start?.data?.keywords || '',
    connection_id: Number(start?.data?.connection_id) || 0, position: f.position,
  };
}

function insertFlow(userId, name, graph, folder = '') {
  validateGraph(graph);
  const { lastInsertRowid } = db
    .prepare('INSERT INTO flows (user_id, name, graph, folder) VALUES (?, ?, ?, ?)')
    .run(userId, String(name || 'Nova automação').trim().slice(0, 80) || 'Nova automação', JSON.stringify(graph), cleanFolder(folder));
  return getFlow(userId, lastInsertRowid);
}

const cleanFolder = (s) => String(s || '').trim().replace(/\s+/g, ' ').slice(0, 40);

// ---------- fluxos padrão: qual fluxo atende cada número ----------
api.get('/flow-defaults', (req, res) => {
  const flows = db.prepare('SELECT id, name, active FROM flows WHERE user_id = ? AND archived = 0 ORDER BY name COLLATE NOCASE').all(req.user.id);
  res.json({ connections: wa.listConnections(req.user.id).map((c) => ({ id: c.id, name: c.name, phone: c.phone, status: c.status, paused: c.paused, color: c.color, default_flow_id: c.default_flow_id })),
    flows: flows.map((f) => ({ ...f, active: !!f.active })) });
});
api.put('/flow-defaults/:connectionId', wrap(async (req, res) => {
  requireFeature(req.user.id, 'flows');
  const conn = db.prepare('SELECT id FROM connections WHERE id = ? AND user_id = ?').get(req.params.connectionId, req.user.id);
  if (!conn) throw fail(404, 'Número não encontrado.');
  const flowId = Number(req.body?.flow_id) || null;
  let activated = false;
  if (flowId) {
    const f = db.prepare('SELECT * FROM flows WHERE id = ? AND user_id = ? AND archived = 0').get(flowId, req.user.id);
    if (!f) throw fail(404, 'Fluxo não encontrado.');
    // Escolher um rascunho como padrão já liga o fluxo, senão o número ficaria sem resposta.
    if (!f.active) {
      db.prepare("UPDATE flows SET active = 1, updated_at = datetime('now') WHERE id = ?").run(f.id);
      activated = true;
    }
  }
  // "Nenhum fluxo" fica gravado como 0: o número fica sem automação de propósito (o padrão de "todos os números" não cobre).
  db.prepare('UPDATE connections SET default_flow_id = ? WHERE id = ?').run(flowId || 0, conn.id);
  res.json({ ok: true, activated });
}));

/** Nome da automação de um número, como "Gustavo (1416)". */
const connFlowName = (c) => {
  const d = String(c.phone || '').replace(/\D/g, '');
  return `${String(c.name || 'Número').trim().slice(0, 60)}${d.length >= 4 ? ` (${d.slice(-4)})` : ''}`;
};

/** Como no Syndra: todo número tem a sua automação na pasta "Automação", com o nome "Gustavo (1416)",
 *  mesmo que outro fluxo também responda nele. Nasce como rascunho para não mudar quem já responde;
 *  ao ativar, vira o fluxo padrão daquele número. Se o cliente apagar, não volta (flow_seeded = 2). */
function ensureConnFlows(userId) {
  try { requireFeature(userId, 'flows'); } catch { return; }
  const conns = wa.listConnections(userId);
  const flowsOn = (cid) => db.prepare('SELECT id, name, graph, active, updated_at FROM flows WHERE user_id = ? AND archived = 0 ORDER BY updated_at DESC, id DESC').all(userId)
    .filter((f) => flowConn(f.graph) === cid);
  const taken = new Set(conns.map((c) => db.prepare('SELECT own_flow_id FROM connections WHERE id = ?').get(c.id)?.own_flow_id).filter(Boolean));
  for (const c of conns) {
    const row = db.prepare('SELECT flow_seeded, own_flow_id, own_flow_auto, default_flow_id FROM connections WHERE id = ?').get(c.id);
    if (!row || row.flow_seeded === 2) continue;
    let own = row.own_flow_id ? db.prepare('SELECT id, name, graph, active FROM flows WHERE id = ? AND user_id = ? AND archived = 0').get(row.own_flow_id, userId) : null;
    if (!own && row.own_flow_id && row.flow_seeded === 1 && !flowsOn(c.id).length) { // apagaram a automação do número: não recria
      db.prepare('UPDATE connections SET flow_seeded = 2, own_flow_id = NULL WHERE id = ?').run(c.id);
      continue;
    }
    if (own && flowConn(own.graph) !== c.id) { // foi passada para outro número
      taken.delete(own.id);
      own = null;
    }
    // A automação do número é a que a pessoa colocou nele: se a atual é a em branco que o sistema criou
    // (ou não há nenhuma), adota a automação de verdade mais recente que responde neste número.
    if (!own || isBlankStarter(own)) {
      const pick = flowsOn(c.id).find((f) => !taken.has(f.id) && !isBlankStarter(f)) || (!own ? flowsOn(c.id).find((f) => !taken.has(f.id)) : null);
      if (pick) {
        if (own && own.id !== pick.id) removeBlank(userId, own.id);
        own = pick;
        db.prepare('UPDATE connections SET own_flow_auto = NULL, default_flow_id = CASE WHEN default_flow_id = 0 THEN 0 ELSE ? END WHERE id = ?').run(pick.id, c.id);
        row.own_flow_auto = null;
      }
    }
    if (!own) {
      const g = starterGraph();
      g.nodes[0].data.connection_id = c.id;
      own = insertFlow(userId, connFlowName(c), g, 'Automação');
      row.own_flow_auto = own.name;
    }
    taken.add(own.id);
    // O nome acompanha o número ("Nome (1234)") só na automação que o sistema criou e ninguém renomeou.
    const want = connFlowName(c);
    const auto = !!row.own_flow_auto && own.name === row.own_flow_auto;
    if (auto && own.name !== want) db.prepare('UPDATE flows SET name = ? WHERE id = ?').run(want, own.id);
    // Virou a automação do número, mas ficou com o nome "(antiga)" de quando havia repetida: volta ao nome do número.
    else if (/ \(antiga\)$/.test(own.name)) db.prepare('UPDATE flows SET name = ? WHERE id = ?').run(want, own.id);
    db.prepare('UPDATE connections SET flow_seeded = 1, own_flow_id = ?, own_flow_auto = ? WHERE id = ?').run(own.id, auto ? want : null, c.id);
  }
  // A pasta "Automação" é uma automação por número. As que sobraram saem da pasta; as em branco que o
  // sistema criou e ficaram sem número somem; as outras repetidas ganham "(antiga)". Nada editado é apagado.
  const owns = db.prepare('SELECT own_flow_id FROM connections WHERE user_id = ? AND own_flow_id IS NOT NULL').all(userId).map((r) => r.own_flow_id);
  const ownNames = new Set(owns.map((id) => db.prepare('SELECT name FROM flows WHERE id = ?').get(id)?.name).filter(Boolean));
  for (const f of db.prepare("SELECT id, name, graph, active, folder FROM flows WHERE user_id = ? AND archived = 0 AND folder IN ('Automação', '')").all(userId)) {
    if (owns.includes(f.id)) continue;
    if (isBlankStarter(f) && (f.folder === 'Automação' || / \(antiga\)$/.test(f.name))) { removeBlank(userId, f.id); continue; }
    if (f.folder !== 'Automação') continue;
    const name = ownNames.has(f.name) ? `${f.name} (antiga)`.slice(0, 80) : f.name;
    db.prepare("UPDATE flows SET folder = '', name = ? WHERE id = ?").run(name, f.id);
  }
}

const flowConn = (graph) => Number((typeof graph === 'string' ? JSON.parse(graph) : graph).nodes.find((n) => n.type === 'start')?.data?.connection_id) || 0;
/** Automação em branco criada pelo sistema e nunca editada (igual ao modelo inicial, desligada). */
function isBlankStarter(f) {
  if (f.active) return false;
  const norm = (g) => JSON.stringify({
    nodes: g.nodes.map((n) => ({ id: n.id, type: n.type, data: { ...n.data, connection_id: undefined } })),
    edges: (g.edges || []).map((e) => [e.source, e.sourceHandle, e.target]),
  });
  try {
    return norm(typeof f.graph === 'string' ? JSON.parse(f.graph) : f.graph) === norm(starterGraph());
  } catch {
    return false;
  }
}
function removeBlank(userId, id) {
  db.prepare('DELETE FROM flows WHERE id = ? AND user_id = ?').run(id, userId);
  db.prepare('UPDATE connections SET default_flow_id = NULL WHERE user_id = ? AND default_flow_id = ?').run(userId, id);
}

/** Escolheram um número para a automação: ela passa a ser A automação daquele número (e a padrão dele).
 *  A automação em branco que o número tinha sai; o número de onde ela veio ganha outra. */
function assignToNumber(userId, flowId, oldConn, newConn) {
  const own = (cid) => db.prepare('SELECT own_flow_id FROM connections WHERE id = ? AND user_id = ?').get(cid, userId)?.own_flow_id;
  if (oldConn && own(oldConn) === flowId) {
    db.prepare('UPDATE connections SET own_flow_id = NULL, own_flow_auto = NULL, flow_seeded = 0 WHERE id = ?').run(oldConn);
  }
  if (oldConn) db.prepare('UPDATE connections SET default_flow_id = NULL WHERE id = ? AND default_flow_id = ?').run(oldConn, flowId);
  if (!newConn || !db.prepare('SELECT 1 FROM connections WHERE id = ? AND user_id = ?').get(newConn, userId)) return;
  const prev = own(newConn);
  if (prev && prev !== flowId) {
    const p = db.prepare('SELECT id, graph, active FROM flows WHERE id = ?').get(prev);
    if (p && isBlankStarter(p)) removeBlank(userId, p.id);
  }
  db.prepare('UPDATE connections SET own_flow_id = ?, own_flow_auto = NULL, flow_seeded = 1, default_flow_id = ? WHERE id = ?').run(flowId, flowId, newConn);
}

api.get('/flows', (req, res) => {
  ensureConnFlows(req.user.id);
  const conns = wa.listConnections(req.user.id);
  const status = Object.fromEntries(conns.map((c) => [c.id, c.status]));
  // De qual número cada automação é "a automação do número" (para a pasta Automação mostrar um por número).
  const ownOf = {};
  for (const c of conns) {
    const id = db.prepare('SELECT own_flow_id FROM connections WHERE id = ?').get(c.id)?.own_flow_id;
    if (id) ownOf[id] = { id: c.id, label: connFlowName(c) };
  }
  const rows = db.prepare('SELECT * FROM flows WHERE user_id = ? ORDER BY position, updated_at DESC, id DESC').all(req.user.id);
  res.json(rows.map((f) => {
    const s = flowSummary(f);
    return { ...s, conn_status: s.connection_id ? status[s.connection_id] || 'removed' : null, own_of: ownOf[f.id] || null };
  }));
});

/** Nova ordem da lista (arrastar e soltar). */
api.post('/flows/order', wrap(async (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number) : [];
  const upd = db.prepare('UPDATE flows SET position = ? WHERE id = ? AND user_id = ?');
  db.exec('BEGIN');
  ids.forEach((id, i) => upd.run(i + 1, id, req.user.id));
  db.exec('COMMIT');
  res.json({ ok: true });
}));

api.post('/flows', wrap(async (req, res) => {
  requireFeature(req.user.id, 'flows');
  const graph = req.body?.graph || (req.body?.blank ? blankGraph() : starterGraph());
  res.status(201).json(insertFlow(req.user.id, req.body?.name, graph, req.body?.folder));
}));

api.get('/flows/:id', wrap(async (req, res) => res.json(getFlow(req.user.id, req.params.id))));

api.put('/flows/:id', wrap(async (req, res) => {
  requireFeature(req.user.id, 'flows');
  const f = getFlow(req.user.id, req.params.id);
  const b = req.body || {};
  const name = b.name !== undefined ? String(b.name).trim().slice(0, 80) || f.name : f.name;
  const graph = b.graph !== undefined ? b.graph : f.graph;
  validateGraph(graph);
  const archived = b.archived !== undefined ? (b.archived ? 1 : 0) : f.archived;
  let active = b.active !== undefined ? (b.active ? 1 : 0) : f.active;
  let isDefault = b.is_default !== undefined ? (b.is_default ? 1 : 0) : f.is_default;
  if (archived) active = isDefault = 0; // arquivada não responde
  if (active && archived) throw fail(409, 'Restaure a automação antes de ativar.');
  const folder = b.folder !== undefined ? cleanFolder(b.folder) : f.folder;

  // O primeiro fluxo ativado num número já vira o padrão dele.
  if (active && !f.active && !isDefault) {
    const g = typeof graph === 'string' ? JSON.parse(graph) : graph;
    const st = g.nodes.find((n) => n.type === 'start');
    const mine = Number(st?.data?.connection_id) || 0;
    if (st?.data?.trigger !== 'manual') {
      const has = db.prepare('SELECT graph FROM flows WHERE user_id = ? AND id != ? AND is_default = 1 AND active = 1').all(req.user.id, f.id)
        .some((o) => (Number(JSON.parse(o.graph).nodes.find((n) => n.type === 'start')?.data?.connection_id) || 0) === mine);
      if (!has) isDefault = 1;
    }
  }

  db.exec('BEGIN');
  try {
    if (isDefault) {
      // Um padrão por número: tira a estrela só dos fluxos que respondem no mesmo número.
      const connOf = (g) => Number((typeof g === 'string' ? JSON.parse(g) : g).nodes.find((n) => n.type === 'start')?.data?.connection_id) || 0;
      const mine = connOf(graph);
      const others = db.prepare('SELECT id, graph FROM flows WHERE user_id = ? AND id != ? AND is_default = 1').all(req.user.id, f.id);
      for (const o of others) if (connOf(o.graph) === mine) db.prepare('UPDATE flows SET is_default = 0 WHERE id = ?').run(o.id);
    }
    db.prepare(
      "UPDATE flows SET name = ?, graph = ?, active = ?, is_default = ?, folder = ?, archived = ?, updated_at = datetime('now') WHERE id = ?"
    ).run(name, JSON.stringify(graph), active, isDefault, folder, archived, f.id);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  const was = flowConn(f.graph);
  const now = flowConn(graph);
  if (was !== now && !archived) assignToNumber(req.user.id, f.id, was, now);
  // Ativou um fluxo deste número que estava com "Nenhum fluxo": o número volta a ter automação.
  if (active && !f.active && now) db.prepare('UPDATE connections SET default_flow_id = NULL WHERE id = ? AND user_id = ? AND default_flow_id = 0').run(now, req.user.id);
  res.json(getFlow(req.user.id, f.id));
}));

api.delete('/flows/:id', wrap(async (req, res) => {
  getFlow(req.user.id, req.params.id);
  db.prepare('DELETE FROM flows WHERE id = ?').run(req.params.id);
  db.prepare('UPDATE connections SET default_flow_id = NULL WHERE user_id = ? AND default_flow_id = ?').run(req.user.id, Number(req.params.id));
  res.json({ ok: true });
}));

api.post('/flows/:id/duplicate', wrap(async (req, res) => {
  requireFeature(req.user.id, 'flows');
  const f = getFlow(req.user.id, req.params.id);
  res.status(201).json(insertFlow(req.user.id, `${f.name} (cópia)`.slice(0, 80), f.graph, f.folder));
}));

/** Funil de vendas pronto (plano Escala): cria as automações do funil como rascunho, na pasta "Funil de vendas". */
api.post('/flows/sales-funnel', wrap(async (req, res) => {
  requireFeature(req.user.id, 'flows');
  requireFeature(req.user.id, 'sales_funnel');
  // Cria só o que falta: quem já tem as automações do funil (pelo nome) não ganha cópias.
  const have = new Set(db.prepare('SELECT name FROM flows WHERE user_id = ? AND archived = 0').all(req.user.id).map((f) => f.name));
  const created = salesFunnelFlows().filter((f) => !have.has(f.name)).map((f) => insertFlow(req.user.id, f.name, f.graph, f.folder));
  res.status(201).json({ created: created.map((f) => ({ id: f.id, name: f.name })) });
}));

/** Arquivo para baixar e importar em outra conta. */
api.get('/flows/:id/export', wrap(async (req, res) => {
  const f = getFlow(req.user.id, req.params.id);
  res.json({ zayed_flow: 1, name: f.name, graph: f.graph });
}));

api.post('/flows/:id/share', wrap(async (req, res) => {
  const f = getFlow(req.user.id, req.params.id);
  let token = f.share_token;
  if (!token) {
    token = crypto.randomBytes(12).toString('base64url');
    db.prepare('UPDATE flows SET share_token = ? WHERE id = ?').run(token, f.id);
  }
  res.json({ token, url: `${req.protocol}://${req.get('host')}/api/public/flows/${token}` });
}));

api.delete('/flows/:id/share', wrap(async (req, res) => {
  getFlow(req.user.id, req.params.id);
  db.prepare('UPDATE flows SET share_token = NULL WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
}));

function parseFlowPayload(data) {
  const list = Array.isArray(data) ? data : [data];
  return list
    .filter((x) => x && typeof x === 'object' && x.graph)
    .map((x) => ({ name: String(x.name || 'Automação importada'), graph: x.graph }));
}

/** Importa por link de compartilhamento ou pelo conteúdo do arquivo exportado. */
api.post('/flows/import', wrap(async (req, res) => {
  requireFeature(req.user.id, 'flows');
  const b = req.body || {};
  let items = [];
  if (b.link) {
    const link = String(b.link).trim();
    const token = link.match(/\/api\/public\/flows\/([\w-]{8,64})/)?.[1] || (/^[\w-]{8,64}$/.test(link) ? link : null);
    const local = token && db.prepare('SELECT * FROM flows WHERE share_token = ?').get(token);
    if (local) {
      items = [{ name: local.name, graph: JSON.parse(local.graph) }];
    } else if (/^https?:\/\//i.test(link)) {
      // Link de outro servidor do Zayed AI.
      let data;
      try {
        const r = await fetch(link, { signal: AbortSignal.timeout(10_000), redirect: 'follow' });
        if (!r.ok) throw new Error();
        data = JSON.parse((await r.text()).slice(0, 2_000_000));
      } catch {
        throw fail(400, 'Não foi possível abrir esse link. Confira se ele está certo e ainda compartilhado.');
      }
      items = parseFlowPayload(data);
    } else {
      throw fail(404, 'Link não encontrado. Ele pode ter deixado de ser compartilhado.');
    }
  } else if (b.data) {
    items = parseFlowPayload(b.data);
  }
  if (!items.length) throw fail(400, 'Nenhum fluxo encontrado. Use um link de compartilhamento ou um arquivo exportado do Zayed AI.');
  if (items.length > 50) throw fail(400, 'Importe no máximo 50 fluxos por vez.');

  const created = [];
  const skipped = [];
  for (const it of items) {
    try {
      created.push(insertFlow(req.user.id, it.name, sanitizeImported(req.user.id, it.graph), b.folder));
    } catch (e) {
      skipped.push({ name: it.name, error: e.message });
    }
  }
  if (!created.length) throw fail(400, skipped[0]?.error || 'Fluxo inválido.');
  res.status(201).json({ created: created.map((f) => ({ id: f.id, name: f.name })), skipped });
}));

/** Disparo manual de um fluxo para um contato. */
api.post('/flows/:id/run', wrap(async (req, res) => {
  const f = getFlow(req.user.id, req.params.id);
  const contactId = Number(req.body?.contact_id);
  const contact = getContact(req.user.id, contactId);
  if (!contact) throw fail(404, 'Contato não encontrado.');
  startFlow(req.user.id, contact.id, f.id, { isTest: !!contact.is_test }).catch(() => {});
  res.status(202).json({ ok: true });
}));

// ---------- etiquetas ----------
api.get('/tags', (req, res) => {
  const tags = db.prepare('SELECT * FROM tags WHERE user_id = ? ORDER BY name').all(req.user.id);
  const contacts = db.prepare("SELECT tags FROM contacts WHERE user_id = ? AND is_test = 0 AND tags != ''").all(req.user.id);
  // Etiquetas usadas em contatos mas ainda fora do catálogo entram nele.
  const used = new Map();
  for (const c of contacts) for (const t of parseTags(c.tags)) used.set(t.toLowerCase(), (used.get(t.toLowerCase()) || 0) + 1);
  const missing = [...used.keys()].filter((k) => !tags.some((t) => t.name.toLowerCase() === k));
  if (missing.length) {
    const names = contacts.flatMap((c) => parseTags(c.tags)).filter((t) => missing.includes(t.toLowerCase()));
    ensureTags(req.user.id, [...new Set(names)]);
    return res.json(db.prepare('SELECT * FROM tags WHERE user_id = ? ORDER BY name').all(req.user.id).map((t) => ({ ...t, contacts: used.get(t.name.toLowerCase()) || 0 })));
  }
  res.json(tags.map((t) => ({ ...t, contacts: used.get(t.name.toLowerCase()) || 0 })));
});

const tagValue = (v) => (v === undefined ? undefined : Math.max(0, Math.round(Number(String(v).replace(',', '.')) * 100) || 0));
const cleanColor = (c) => (/^#[0-9a-f]{6}$/i.test(String(c)) ? String(c) : TAG_COLORS[0]);

api.post('/tags', wrap(async (req, res) => {
  requireFeature(req.user.id, 'tags');
  const name = String(req.body?.name || '').replace(/,/g, ' ').trim().slice(0, 40);
  if (!name) throw fail(400, 'Dê um nome para a etiqueta.');
  if (db.prepare('SELECT 1 FROM tags WHERE user_id = ? AND name = ?').get(req.user.id, name)) throw fail(409, 'Já existe uma etiqueta com esse nome.');
  const { lastInsertRowid } = db
    .prepare('INSERT INTO tags (user_id, name, color, value_cents) VALUES (?, ?, ?, ?)')
    .run(req.user.id, name, cleanColor(req.body?.color), tagValue(req.body?.value) || 0);
  res.status(201).json(db.prepare('SELECT * FROM tags WHERE id = ?').get(lastInsertRowid));
}));

api.patch('/tags/:id', wrap(async (req, res) => {
  requireFeature(req.user.id, 'tags');
  const t = db.prepare('SELECT * FROM tags WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!t) throw fail(404, 'Etiqueta não encontrada.');
  const name = req.body?.name !== undefined ? String(req.body.name).replace(/,/g, ' ').trim().slice(0, 40) : t.name;
  if (!name) throw fail(400, 'Dê um nome para a etiqueta.');
  const clash = db.prepare('SELECT 1 FROM tags WHERE user_id = ? AND name = ? AND id != ?').get(req.user.id, name, t.id);
  if (clash) throw fail(409, 'Já existe uma etiqueta com esse nome.');
  const color = req.body?.color !== undefined ? cleanColor(req.body.color) : t.color;
  const value = tagValue(req.body?.value) ?? t.value_cents;
  db.prepare('UPDATE tags SET name = ?, color = ?, value_cents = ? WHERE id = ?').run(name, color, value, t.id);
  if (name !== t.name) renameTagInContacts(req.user.id, t.name, name);
  res.json(db.prepare('SELECT * FROM tags WHERE id = ?').get(t.id));
}));

api.delete('/tags/:id', wrap(async (req, res) => {
  const t = db.prepare('SELECT * FROM tags WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!t) throw fail(404, 'Etiqueta não encontrada.');
  renameTagInContacts(req.user.id, t.name, null);
  db.prepare('DELETE FROM tags WHERE id = ?').run(t.id);
  res.json({ ok: true });
}));

function renameTagInContacts(userId, from, to) {
  const rows = db.prepare("SELECT id, tags FROM contacts WHERE user_id = ? AND tags != ''").all(userId);
  const upd = db.prepare('UPDATE contacts SET tags = ? WHERE id = ?');
  for (const r of rows) {
    const list = parseTags(r.tags);
    if (!list.some((x) => x.toLowerCase() === from.toLowerCase())) continue;
    const next = list.flatMap((x) => (x.toLowerCase() === from.toLowerCase() ? (to ? [to] : []) : [x]));
    upd.run(joinTags(next), r.id);
  }
}

// ---------- biblioteca de arquivos (usada nos blocos de mídia) ----------
const MAX_MEDIA = 16 * 1024 * 1024;
const ALLOWED_MIME = /^(image\/(jpeg|png|webp|gif)|video\/(mp4|3gpp|quicktime)|audio\/(mpeg|mp3|ogg|wav|x-wav|webm|mp4|aac|x-m4a)|application\/(pdf|zip|msword|vnd\.[\w.+-]+)|text\/(plain|csv))$/;

api.get('/media', (req, res) => {
  res.json(db.prepare('SELECT id, original_name, mime, size, created_at FROM media WHERE user_id = ? AND hidden = 0 ORDER BY id DESC').all(req.user.id));
});

api.post('/media', express.raw({ type: () => true, limit: MAX_MEDIA }), wrap(async (req, res) => {
  const mime = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (!ALLOWED_MIME.test(mime)) throw fail(415, 'Tipo de arquivo não aceito. Use imagem, vídeo, áudio, PDF ou documento.');
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw fail(400, 'Arquivo vazio.');
  const original = String(req.query.name || 'arquivo').replace(/[\\/:*?"<>|\r\n]+/g, '_').slice(0, 120) || 'arquivo';
  const ext = path.extname(original).slice(0, 10).replace(/[^.\w]/g, '');
  const file = `${req.user.id}-${crypto.randomBytes(10).toString('hex')}${ext}`;
  fs.writeFileSync(path.join(MEDIA_DIR, file), req.body);
  const { lastInsertRowid } = db
    .prepare('INSERT INTO media (user_id, file, original_name, mime, size, hidden) VALUES (?, ?, ?, ?, ?, ?)')
    .run(req.user.id, file, original, mime, req.body.length, req.query.hidden === '1' ? 1 : 0);
  res.status(201).json(db.prepare('SELECT id, original_name, mime, size, created_at FROM media WHERE id = ?').get(lastInsertRowid));
}));

api.get('/media/:id/file', wrap(async (req, res) => {
  const m = db.prepare('SELECT * FROM media WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!m) throw fail(404, 'Arquivo não encontrado.');
  res.set('Content-Type', m.mime);
  res.set('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(m.original_name)}`);
  res.sendFile(path.join(MEDIA_DIR, m.file));
}));

api.delete('/media/:id', wrap(async (req, res) => {
  if (req.role === 'agent') throw fail(403, 'Só administradores podem apagar arquivos e mídias.');
  const m = db.prepare('SELECT * FROM media WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!m) throw fail(404, 'Arquivo não encontrado.');
  db.prepare('DELETE FROM media WHERE id = ?').run(m.id);
  fs.rmSync(path.join(MEDIA_DIR, m.file), { force: true });
  res.json({ ok: true });
}));

// ---------- simulador (testar automações sem WhatsApp) ----------
api.get('/simulator', (req, res) => {
  const c = getTestContact(req.user.id);
  const messages = db.prepare('SELECT * FROM messages WHERE contact_id = ? ORDER BY id DESC LIMIT 100').all(c.id).reverse();
  res.json({ contact: c, messages });
});

api.post('/simulator/message', wrap(async (req, res) => {
  const c = getTestContact(req.user.id);
  const text = String(req.body?.text || '').trim();
  if (!text) throw fail(400, 'Digite uma mensagem.');
  const testFlowId = req.body?.flow_id ? Number(req.body.flow_id) : undefined;
  receive(req.user.id, c, text, { testFlowId }).catch((e) => console.error('[simulador]', e.message));
  res.status(202).json({ ok: true });
}));

api.post('/simulator/reset', wrap(async (req, res) => {
  const c = getTestContact(req.user.id);
  db.prepare('DELETE FROM messages WHERE contact_id = ?').run(c.id);
  db.prepare("UPDATE contacts SET bot_paused = 0, unread = 0, last_message = NULL, last_message_at = NULL, name = 'Simulador de testes', tags = '', fields = '{}', is_lead = 0, in_service = 0, service_taken = 0, archived = 0 WHERE id = ?").run(c.id);
  resetRun(c.id);
  res.json({ ok: true });
}));
