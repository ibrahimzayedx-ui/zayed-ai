// Contatos e mensagens: guardar, enviar e receber.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { db, MEDIA_DIR } from './db.js';
import { publish } from './events.js';
import * as wa from './whatsapp.js';
import { handleIncoming, resetRun } from './flowEngine.js';
import { getSettings } from './auth.js';
import { tituloPeloNome } from './genero.js';
import { requireFeature } from './billing.js';

export const TEST_PHONE = 'simulador';
const EDIT_WINDOW_MIN = 15; // o WhatsApp só deixa editar nos primeiros 15 minutos

const err = (status, message) => Object.assign(new Error(message), { status });

export function getContact(userId, contactId) {
  return db.prepare('SELECT * FROM contacts WHERE id = ? AND user_id = ?').get(contactId, userId);
}

export function getTestContact(userId) {
  let c = db.prepare('SELECT * FROM contacts WHERE user_id = ? AND phone = ?').get(userId, TEST_PHONE);
  if (!c) {
    db.prepare(
      "INSERT INTO contacts (user_id, phone, name, is_test) VALUES (?, ?, 'Simulador de testes', 1)"
    ).run(userId, TEST_PHONE);
    c = db.prepare('SELECT * FROM contacts WHERE user_id = ? AND phone = ?').get(userId, TEST_PHONE);
  }
  return c;
}

/** Encontra ou cria o contato de quem mandou a mensagem no WhatsApp. */
export function upsertWaContact(userId, waId, pushName, realPhone = null, connectionId = null) {
  // Procura primeiro pelo endereço do WhatsApp, depois pelo telefone.
  const byWa = db.prepare('SELECT * FROM contacts WHERE user_id = ? AND wa_id = ?').get(userId, waId);
  let phone = byWa?.phone || realPhone || String(waId).replace(/@.*/, '');
  let c = byWa || db.prepare('SELECT * FROM contacts WHERE user_id = ? AND phone = ?').get(userId, phone);
  // Contato cadastrado sem conversa ainda (ex.: veio do Google): no Brasil o WhatsApp pode usar o número com ou sem o 9.
  const m = !c && String(phone).match(/^(55\d{2})(9?)(\d{8})$/);
  if (m) {
    c = db.prepare('SELECT * FROM contacts WHERE user_id = ? AND phone = ? AND wa_id IS NULL').get(userId, m[1] + (m[2] ? '' : '9') + m[3]);
    if (c) phone = c.phone;
  }
  if (!c) {
    db.prepare('INSERT INTO contacts (user_id, phone, wa_id, name) VALUES (?, ?, ?, ?)').run(
      userId,
      phone,
      waId,
      pushName || null
    );
  } else if (c.wa_id !== waId || (!c.name && pushName)) {
    db.prepare('UPDATE contacts SET wa_id = ?, name = COALESCE(name, ?) WHERE id = ?').run(waId, pushName || null, c.id);
  }
  // A conversa passa a acontecer no número que recebeu a mensagem.
  if (connectionId) db.prepare('UPDATE contacts SET connection_id = ? WHERE user_id = ? AND phone = ?').run(connectionId, userId, phone);
  return db.prepare('SELECT * FROM contacts WHERE user_id = ? AND phone = ?').get(userId, phone);
}

const chatIdOf = (contact) => contact.wa_id || `${contact.phone}@c.us`;

function recordMessage(userId, contact, direction, body, source, { mediaId = null, waMsgId = null, quotedId = null, ack = 0, sentBy = null } = {}) {
  // Quem da equipe responde passa a ser quem está atendendo agora (fica registrado se tirou de outra pessoa).
  if (sentBy) {
    const prev = db.prepare('SELECT assigned_to FROM contacts WHERE id = ?').get(contact.id)?.assigned_to || null;
    if (prev && prev !== sentBy) {
      const nm = (id) => db.prepare('SELECT name FROM users WHERE id = ?').get(id)?.name || 'alguém';
      addContactEvent(userId, contact.id, 'takeover', `${nm(sentBy)} assumiu o atendimento (estava com ${nm(prev)})`, { by: sentBy });
    }
  }
  const { lastInsertRowid } = db
    .prepare(
      'INSERT INTO messages (user_id, contact_id, direction, body, source, media_id, wa_msg_id, quoted_id, ack, sent_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    .run(userId, contact.id, direction, body, source, mediaId, waMsgId, quotedId, ack, sentBy);
  db.prepare(
    `UPDATE contacts
        SET last_message = ?, last_message_at = datetime('now'),
            last_in_at = CASE WHEN ? = 'in' THEN datetime('now') ELSE last_in_at END,
            unread = CASE WHEN ? = 'in' THEN unread + 1 ELSE unread END,
            archived = CASE WHEN ? = 'in' THEN 0 ELSE archived END
      WHERE id = ?`
  ).run(body.slice(0, 200), direction, direction, direction, contact.id);

  if (sentBy) db.prepare('UPDATE contacts SET last_agent = ?, assigned_to = ? WHERE id = ?').run(sentBy, sentBy, contact.id);
  const message = messageById(lastInsertRowid);
  const updated = getContact(userId, contact.id);
  publish(userId, 'message', { message, contact: updated });
  return message;
}

/** Mensagem com os dados da citada e do arquivo, pronta para a tela. */
export function messageById(id) {
  const m = db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
  return m ? decorate([m])[0] : null;
}

export function decorate(rows) {
  const quoted = db.prepare('SELECT id, direction, body, deleted, media_id FROM messages WHERE id = ?');
  const media = db.prepare('SELECT id, original_name, mime, size FROM media WHERE id = ?');
  const who = db.prepare('SELECT name FROM users WHERE id = ?');
  return rows.map((m) => ({
    ...m,
    sender_name: m.sent_by ? who.get(m.sent_by)?.name || null : null,
    quoted: m.quoted_id ? quoted.get(m.quoted_id) || null : null,
    media: m.media_id ? media.get(m.media_id) || null : null,
  }));
}

function quotedWaId(userId, contact, quotedId) {
  if (!quotedId) return { quotedId: null, waId: null };
  const q = db.prepare('SELECT * FROM messages WHERE id = ? AND contact_id = ? AND user_id = ?').get(quotedId, contact.id, userId);
  if (!q) throw err(404, 'A mensagem citada não existe mais.');
  return { quotedId: q.id, waId: q.wa_msg_id };
}

export const SIGN_TITLES = ['Consultor', 'Consultora', 'Atendente'];
// Quem ainda não escolheu como assina fica com Consultor ou Consultora conforme o primeiro nome.
export const signTitle = (t, nome) => (SIGN_TITLES.includes(t) ? t : tituloPeloNome(nome));

/** Assinatura: em cima da mensagem do atendente, em negrito, o cliente vê "Consultor Nome:" (ou Consultora / Atendente, como a pessoa escolher). */
function signed(userId, sentBy, text) {
  if (!sentBy || !getSettings(userId).signature) return text;
  const u = db.prepare('SELECT name, sign_name, sign_title FROM users WHERE id = ?').get(sentBy);
  const name = String(u?.sign_name || u?.name || '').trim();
  return name ? `*${signTitle(u.sign_title, name)} ${name}:*\n${text}` : text;
}

/** Envia uma mensagem a um contato (pelo WhatsApp, ou só registra se for o simulador). */
export async function sendToContact(userId, contactId, body, source = 'manual', { quotedId = null, sentBy = null } = {}) {
  const contact = getContact(userId, contactId);
  if (!contact) throw err(404, 'Contato não encontrado.');
  let text = String(body || '').trim();
  if (!text) throw err(400, 'A mensagem está vazia.');
  text = signed(userId, sentBy, text);
  const q = quotedWaId(userId, contact, quotedId);

  let waMsgId = null;
  if (!contact.is_test) waMsgId = await wa.sendText(userId, chatIdOf(contact), text, { quotedWaId: q.waId });
  return recordMessage(userId, contact, 'out', text, source, { waMsgId, quotedId: q.quotedId, ack: contact.is_test ? 1 : 0, sentBy });
}

/** Localização do estabelecimento: ponto no mapa ou, sem ponto (ou se ele falhar), o endereço com o link do mapa. */
export async function sendPlaceToContact(userId, contactId, p, source = 'ai') {
  const contact = getContact(userId, contactId);
  if (!contact) throw err(404, 'Contato não encontrado.');
  const link = p.url || `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(p.lat != null ? `${p.lat},${p.lng}` : p.address)}`;
  const text = [`📍 *${p.name}*`, p.address, link].filter(Boolean).join('\n');
  let waMsgId = null;
  if (!contact.is_test) {
    if (p.lat == null) return sendToContact(userId, contactId, text, source);
    try {
      waMsgId = await wa.sendLocation(userId, chatIdOf(contact), p);
    } catch (e) {
      console.warn('[whatsapp] enviar localização:', e.message);
      return sendToContact(userId, contactId, text, source);
    }
  }
  return recordMessage(userId, contact, 'out', text, source, { waMsgId, ack: contact.is_test ? 1 : 0 });
}

/** Modelo aprovado da API oficial (chama o cliente mesmo fora da janela de 24 horas). */
export async function sendTemplateToContact(userId, contactId, { name, language, params = [], body = '', sentBy = null }) {
  const contact = getContact(userId, contactId);
  if (!contact) throw err(404, 'Contato não encontrado.');
  if (!name || !language) throw err(400, 'Escolha um modelo.');
  const list = (Array.isArray(params) ? params : []).map((p) => String(p ?? '').trim().slice(0, 1000));
  if (list.some((p) => !p)) throw err(400, 'Preencha todos os campos do modelo.');
  let waMsgId = null;
  if (!contact.is_test) waMsgId = await wa.sendTemplate(userId, chatIdOf(contact), String(name), String(language), list);
  // No chat aparece o texto do modelo já preenchido.
  let i = 0;
  const text = String(body || name).replace(/\{\{\s*\w+\s*\}\}/g, () => list[i++] ?? '').slice(0, 4096);
  return recordMessage(userId, contact, 'out', text, 'manual', { waMsgId, ack: contact.is_test ? 1 : 0, sentBy });
}

export const MEDIA_KINDS = { image: 'imagem', video: 'vídeo', audio: 'áudio', document: 'documento' };

export function mediaKind(mime) {
  const m = String(mime || '');
  if (m.startsWith('image/')) return 'image';
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('audio/')) return 'audio';
  return 'document';
}

/** Envia um arquivo da biblioteca (imagem, vídeo, documento ou áudio como gravação de voz). */
export async function sendMediaToContact(userId, contactId, mediaId, { caption = '', asVoice = false, asSticker = false, speed = 1, source = 'flow', quotedId = null, sentBy = null, aiVoice = false } = {}) {
  const contact = getContact(userId, contactId);
  if (!contact) throw err(404, 'Contato não encontrado.');
  let media = db.prepare('SELECT * FROM media WHERE id = ? AND user_id = ?').get(mediaId, userId);
  if (!media) throw err(404, 'Arquivo não encontrado na biblioteca.');
  const kind = mediaKind(media.mime);
  // O plano decide se a conta envia áudio, imagem/vídeo e arquivos (a voz com IA tem regra própria).
  const sticker = asSticker && /^image\/webp/.test(media.mime);
  // Figurinha da IA respondendo figurinha faz parte do Atendente IA (não da regra de envio de imagens).
  if (!aiVoice && !sticker) requireFeature(userId, kind === 'audio' ? 'audio' : kind === 'document' ? 'file' : 'image');
  const text = String(caption || '').trim();
  let voice = kind === 'audio' && asVoice;
  const q = quotedWaId(userId, contact, quotedId);
  // Voz gravada no navegador vem em WebM; o WhatsApp só toca áudio de voz em OGG/Opus.
  // speed: a resposta em voz da IA sai mais rápida, sem mudar o tom (atempo do ffmpeg).
  if (voice && (!/ogg/.test(media.mime) || speed !== 1)) {
    const ogg = await convertToOgg(userId, media, speed);
    if (ogg) media = ogg;
    // Sem ffmpeg no servidor: manda como arquivo de áudio comum, que o WhatsApp toca
    // (como gravação de voz, um WebM chega mas não abre no celular).
    else voice = false;
  }

  let waMsgId = null;
  if (!contact.is_test) {
    waMsgId = await wa.sendMedia(userId, chatIdOf(contact), {
      file: path.join(MEDIA_DIR, media.file),
      name: media.original_name,
      caption: text,
      voice,
      sticker,
      quotedWaId: q.waId,
    });
  }
  const label = sticker ? 'figurinha' : voice ? 'áudio gravado' : MEDIA_KINDS[kind];
  const body = `[${label}: ${media.original_name}]${text ? '\n' + text : ''}`;
  return recordMessage(userId, contact, 'out', body, source, {
    mediaId: media.id,
    waMsgId,
    quotedId: q.quotedId,
    ack: contact.is_test ? 1 : 0,
    sentBy,
  });
}

/** Converte um áudio para OGG/Opus com o ffmpeg (se estiver instalado). Devolve o arquivo novo. */
function convertToOgg(userId, media, speed = 1) {
  const input = path.join(MEDIA_DIR, media.file);
  const file = `${userId}-${crypto.randomBytes(10).toString('hex')}.ogg`;
  const output = path.join(MEDIA_DIR, file);
  return new Promise((resolve) => {
    execFile(
      process.env.FFMPEG_PATH || 'ffmpeg',
      ['-y', '-loglevel', 'error', '-i', input, '-vn', ...(speed !== 1 ? ['-filter:a', `atempo=${Math.min(2, Math.max(0.5, speed))}`] : []), '-c:a', 'libopus', '-b:a', '32k', '-ac', '1', '-ar', '48000', output],
      { timeout: 60000 },
      (e) => {
        if (e || !fs.existsSync(output)) {
          console.warn('[audio] não converti para OGG (instale o ffmpeg para áudios de voz):', e?.message || '');
          return resolve(null);
        }
        const name = media.original_name.replace(/\.[^.]+$/, '') + '.ogg';
        const { lastInsertRowid } = db
          .prepare('INSERT INTO media (user_id, file, original_name, mime, size, hidden) VALUES (?, ?, ?, ?, ?, 1)')
          .run(userId, file, name, 'audio/ogg', fs.statSync(output).size);
        resolve(db.prepare('SELECT * FROM media WHERE id = ?').get(lastInsertRowid));
      }
    );
  });
}

/** Guarda um arquivo recebido pelo WhatsApp (fica fora da biblioteca dos fluxos). */
export function saveIncomingMedia(userId, buffer, mime, name) {
  const original = String(name || 'arquivo').replace(/[\\/:*?"<>|\r\n]+/g, '_').slice(0, 120) || 'arquivo';
  const ext = path.extname(original).slice(0, 10).replace(/[^.\w]/g, '') || extFor(mime);
  const file = `${userId}-${crypto.randomBytes(10).toString('hex')}${ext}`;
  fs.writeFileSync(path.join(MEDIA_DIR, file), buffer);
  const { lastInsertRowid } = db
    .prepare('INSERT INTO media (user_id, file, original_name, mime, size, hidden) VALUES (?, ?, ?, ?, ?, 1)')
    .run(userId, file, original, String(mime || 'application/octet-stream').split(';')[0], buffer.length);
  return lastInsertRowid;
}

function extFor(mime) {
  const m = String(mime || '');
  return { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'video/mp4': '.mp4', 'audio/ogg': '.ogg', 'audio/mpeg': '.mp3', 'application/pdf': '.pdf' }[m.split(';')[0]] || '';
}

/** Registra uma mensagem recebida e entrega ao motor de automações. */
// Mensagens que outra parte do sistema trata antes dos fluxos (ex.: o administrador respondendo uma dúvida da IA
// pelo WhatsApp). Se o gancho devolver true, a mensagem não passa pelos fluxos nem pela IA.
// (guardado na própria função: os módulos se importam em ciclo e uma variável ainda não existiria aqui)
export function setInboundHook(fn) {
  setInboundHook.fn = fn;
}

export async function receive(userId, contact, body, opts = {}) {
  const { mediaId = null, waMsgId = null, quotedWaId: quotedWa = null, ...engineOpts } = opts;
  const text = String(body || '').trim();
  if (!text) return;
  let quotedId = null;
  if (quotedWa) {
    // O WhatsApp manda só o pedaço final do id da mensagem citada.
    const stanza = String(quotedWa).split('_').pop();
    quotedId = db
      .prepare("SELECT id FROM messages WHERE contact_id = ? AND wa_msg_id IS NOT NULL AND (wa_msg_id = ? OR wa_msg_id LIKE '%\\_' || ? ESCAPE '\\') ORDER BY id DESC")
      .get(contact.id, quotedWa, stanza)?.id || null;
  }
  // A mesma mensagem chegando duas vezes (o WhatsApp Web às vezes repete o aviso, por exemplo ao reconectar,
  // ou dois processos do servidor ligados ao mesmo número) não pode rodar o fluxo de novo: ignora a repetida.
  // Verificar e gravar na mesma transação garante isso até entre processos que usam o mesmo banco.
  if (waMsgId) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const dup = db.prepare("SELECT 1 FROM messages WHERE user_id = ? AND direction = 'in' AND wa_msg_id = ? LIMIT 1").get(userId, String(waMsgId));
      if (!dup) recordMessage(userId, contact, 'in', text, 'contact', { mediaId, waMsgId, quotedId });
      db.exec('COMMIT');
      if (dup) return void console.warn(`[whatsapp] mensagem repetida ignorada (${waMsgId})`);
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch {}
      throw e;
    }
  } else recordMessage(userId, contact, 'in', text, 'contact', { mediaId, waMsgId, quotedId });
  if (setInboundHook.fn && !contact.is_test) {
    const handled = await Promise.resolve(setInboundHook.fn(userId, getContact(userId, contact.id), text, { mediaId, quotedId, quotedWa })).catch((e) => (console.error('[dúvida por WhatsApp]', e.message), false));
    if (handled) return;
  }
  if (!contact.is_test) await awayReply(userId, contact).catch((e) => console.warn('[horário]', e.message));
  // Primeira mensagem que esta pessoa manda: dispara os fluxos de "contato novo".
  const isNew = db.prepare("SELECT COUNT(*) AS n FROM messages WHERE contact_id = ? AND direction = 'in'").get(contact.id).n === 1;
  await handleIncoming(userId, getContact(userId, contact.id), text, { ...engineOpts, isNew });
}

/** Está dentro do horário de atendimento configurado? */
export function isOpenNow(hours, now = new Date()) {
  if (!hours?.enabled) return true;
  const local = new Date(now.getTime() - hours.tz * 60000);
  const span = hours.days?.[local.getUTCDay()];
  if (!span || !span[0] || !span[1]) return false;
  const hm = `${String(local.getUTCHours()).padStart(2, '0')}:${String(local.getUTCMinutes()).padStart(2, '0')}`;
  return span[0] <= span[1] ? hm >= span[0] && hm < span[1] : hm >= span[0] || hm < span[1];
}

/** Fora do horário: manda o aviso (no máximo uma vez a cada 12 horas por contato). */
async function awayReply(userId, contact) {
  const { hours } = getSettings(userId);
  if (!hours.enabled || !hours.message?.trim() || isOpenNow(hours)) return;
  const recent = db.prepare("SELECT 1 FROM contacts WHERE id = ? AND away_at > datetime('now', '-12 hours')").get(contact.id);
  if (recent) return;
  db.prepare("UPDATE contacts SET away_at = datetime('now') WHERE id = ?").run(contact.id);
  await sendToContact(userId, contact.id, hours.message, 'flow');
}

/**
 * Distribui a conversa na fila: escolhe o atendente ativo que recebeu conversa há mais tempo.
 * Só age se a opção estiver ligada e ninguém for responsável ainda.
 */
export function autoAssign(userId, contactId) {
  if (!getSettings(userId).auto_assign) return null;
  const c = getContact(userId, contactId);
  if (!c || c.assigned_to) return null;
  const next = db
    .prepare("SELECT * FROM users WHERE account_id = ? AND active = 1 AND role = 'agent' ORDER BY last_assigned_at IS NOT NULL, last_assigned_at, id LIMIT 1")
    .get(userId);
  if (!next) return null;
  db.prepare('UPDATE contacts SET assigned_to = ?, last_agent = ? WHERE id = ?').run(next.id, next.id, c.id);
  db.prepare("UPDATE users SET last_assigned_at = datetime('now') WHERE id = ?").run(next.id);
  publish(userId, 'contact', { contact: getContact(userId, c.id) });
  return next;
}

/**
 * Apresenta ao cliente quem vai atender: manda a foto da pessoa com o nome (se a opção estiver ligada e ela tiver foto).
 * Não atrapalha o atendimento se falhar (plano sem imagens, número desconectado etc.).
 */
export async function introduceAgent(userId, contactId, memberId) {
  try {
    if (!memberId || !getSettings(userId).intro_photo) return null;
    const u = db.prepare('SELECT COALESCE(sign_name, name) AS name, sign_title, photo_media FROM users WHERE id = ?').get(memberId);
    if (!u?.photo_media) return null;
    const first = String(u.name || '').trim();
    return await sendMediaToContact(userId, contactId, u.photo_media, {
      caption: `Oi! A partir de agora quem vai te atender é ${signTitle(u.sign_title, u.name) === 'Consultora' ? 'a' : 'o'} ${signTitle(u.sign_title, u.name)} ${first}. 😊`,
      source: 'manual',
      sentBy: memberId,
    });
  } catch {
    return null;
  }
}

/** Registro com os nomes (quem transferiu e o cliente), para o aviso de quem recebeu. */
export function transferInfo(e) {
  if (!e) return e;
  const name = (id) => (id ? db.prepare('SELECT name FROM users WHERE id = ?').get(id)?.name || null : null);
  const c = db.prepare('SELECT name, phone FROM contacts WHERE id = ?').get(e.contact_id);
  return { ...e, by_name: name(e.by_user), to_name: name(e.to_user), contact_name: c?.name || c?.phone || 'Cliente' };
}

/** Registro na conversa (transferência etc.): aparece no meio das mensagens, só para a equipe. */
export function addContactEvent(userId, contactId, kind, text, { note = null, by = null, to = null } = {}) {
  const { lastInsertRowid } = db
    .prepare('INSERT INTO contact_events (user_id, contact_id, kind, text, note, by_user, to_user, seen, after_msg) VALUES (?, ?, ?, ?, ?, ?, ?, ?, (SELECT MAX(id) FROM messages WHERE contact_id = ?))')
    .run(userId, contactId, kind, text, note, by, to, to && to !== by ? 0 : 1, contactId);
  const event = transferInfo(db.prepare('SELECT * FROM contact_events WHERE id = ?').get(lastInsertRowid));
  publish(userId, 'contact_event', { event });
  return event;
}

/** Passa a conversa para alguém da equipe (ou tira o responsável, com memberId nulo). Todo o histórico vai junto. */
export function assignContact(userId, contactId, memberId, { by = null, note = '', to = undefined } = {}) {
  const c = getContact(userId, contactId);
  if (!c) throw err(404, 'Contato não encontrado.');
  if (memberId) {
    const ok = db.prepare('SELECT 1 FROM users WHERE id = ? AND active = 1 AND (id = ? OR account_id = ?)').get(memberId, userId, userId);
    if (!ok) throw err(400, 'Essa pessoa não faz parte da equipe.');
  }
  db.prepare('UPDATE contacts SET assigned_to = ?, last_agent = COALESCE(?, last_agent) WHERE id = ?').run(memberId || null, memberId || null, c.id);
  if ((memberId || null) !== (c.assigned_to || null)) {
    const nameOf = (id) => (id ? db.prepare('SELECT name FROM users WHERE id = ?').get(id)?.name || 'alguém' : null);
    const from = nameOf(c.assigned_to), to = nameOf(memberId), who = nameOf(by);
    const text = to
      ? `${who && by !== memberId ? `${who} transferiu` : 'Conversa transferida'}${from && c.assigned_to !== by ? ` de ${from}` : ''} para ${to}`
      : `${who || 'Alguém'} devolveu a conversa para a fila${from ? ` (estava com ${from})` : ''}`;
    // to: quem recebeu e já aceitou (não precisa de aviso de novo).
    addContactEvent(userId, c.id, 'transfer', text, { note: String(note || '').trim().slice(0, 500) || null, by, to: to === undefined ? null : to });
  }
  const updated = getContact(userId, c.id);
  publish(userId, 'contact', { contact: updated });
  return updated;
}

function publishUpdate(m) {
  const message = messageById(m.id);
  publish(m.user_id, 'message_update', { message });
  return message;
}

/** Confirmação do WhatsApp: enviada (1), entregue (2), lida (3), tocada (4) ou falhou (-1). */
export function applyAck(waMsgId, ack) {
  const m = db.prepare('SELECT * FROM messages WHERE wa_msg_id = ?').get(waMsgId);
  if (!m || m.direction !== 'out') return;
  const value = Number(ack);
  if (!(value < 0 || value > m.ack)) return;
  db.prepare('UPDATE messages SET ack = ? WHERE id = ?').run(value, m.id);
  publish(m.user_id, 'ack', { id: m.id, contact_id: m.contact_id, ack: value });
}

function ownMessage(userId, messageId) {
  const m = db.prepare('SELECT * FROM messages WHERE id = ? AND user_id = ?').get(messageId, userId);
  if (!m) throw err(404, 'Mensagem não encontrada.');
  if (m.direction !== 'out') throw err(400, 'Só dá para mudar mensagens enviadas por você.');
  if (m.deleted) throw err(400, 'Esta mensagem já foi apagada.');
  return m;
}

/** Apaga para todos (no WhatsApp do cliente também). */
export async function deleteMessage(userId, messageId) {
  const m = ownMessage(userId, messageId);
  const contact = getContact(userId, m.contact_id);
  if (!contact.is_test && m.wa_msg_id) await wa.deleteMessage(userId, chatIdOf(contact), m.wa_msg_id);
  db.prepare('UPDATE messages SET deleted = 1 WHERE id = ?').run(m.id);
  return publishUpdate(m);
}

/** Edita o texto de uma mensagem enviada (só texto, nos primeiros 15 minutos). */
export async function editMessage(userId, messageId, body) {
  const m = ownMessage(userId, messageId);
  let text = String(body || '').trim();
  if (!text) throw err(400, 'A mensagem está vazia.');
  if (m.media_id) throw err(400, 'Só dá para editar mensagens de texto.');
  // Mantém a assinatura de quem mandou (o campo de edição mostra o texto sem ela).
  text = signed(userId, m.sent_by, text.replace(/^\*(?:Consultora?|Atendente) [^\n]+:\*\n/, '').replace(/\n\n_(?:Consultora?|Atendente) [^\n]+_$/, ''));
  const ageMin = (Date.now() - Date.parse(m.created_at.replace(' ', 'T') + 'Z')) / 60000;
  if (ageMin > EDIT_WINDOW_MIN) throw err(400, `O WhatsApp só deixa editar nos primeiros ${EDIT_WINDOW_MIN} minutos.`);
  const contact = getContact(userId, m.contact_id);
  if (!contact.is_test && m.wa_msg_id) await wa.editMessage(userId, chatIdOf(contact), m.wa_msg_id, text);
  db.prepare('UPDATE messages SET body = ?, edited = 1 WHERE id = ?').run(text, m.id);
  return publishUpdate(m);
}

/** O cliente editou ou apagou uma mensagem no WhatsApp dele. */
export function applyRemoteChange(waMsgId, change) {
  const stanza = String(waMsgId).split('_').pop();
  const m =
    db.prepare('SELECT * FROM messages WHERE wa_msg_id = ?').get(waMsgId) ||
    db.prepare("SELECT * FROM messages WHERE wa_msg_id LIKE '%\\_' || ? ESCAPE '\\' ORDER BY id DESC").get(stanza);
  if (!m) return;
  if (change.deleted) db.prepare('UPDATE messages SET deleted = 1 WHERE id = ?').run(m.id);
  else if (change.body) db.prepare('UPDATE messages SET body = ?, edited = 1 WHERE id = ?').run(String(change.body), m.id);
  publishUpdate(m);
}

/** Situação do atendimento humano. */
export function setService(userId, contactId, action, memberId = null) {
  const c = getContact(userId, contactId);
  if (!c) throw err(404, 'Contato não encontrado.');
  if (action === 'take') {
    // Assumir: o robô para e a conversa fica com quem assumiu.
    db.prepare('UPDATE contacts SET in_service = 1, service_taken = 1, bot_paused = 1, archived = 0, assigned_to = COALESCE(?, assigned_to), last_agent = COALESCE(?, assigned_to, last_agent) WHERE id = ?').run(memberId, memberId, c.id);
    resetRun(c.id);
  } else if (action === 'finish') {
    // Finalizar: devolve a conversa ao robô.
    db.prepare('UPDATE contacts SET in_service = 0, service_taken = 0, bot_paused = 0, assigned_to = NULL WHERE id = ?').run(c.id);
  } else throw err(400, 'Ação desconhecida.');
  const updated = getContact(userId, c.id);
  publish(userId, 'contact', { contact: updated });
  return updated;
}
