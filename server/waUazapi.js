// Conexão pelo uazapi ("QR code na nuvem"): o WhatsApp roda nos servidores do uazapi, não num navegador aqui.
// Cada número vira uma instância do uazapi. O número ganha um cliente com os mesmos métodos do WPPConnect
// (sendText, sendFile, sendPtt…), então o chat, os fluxos e as automações não mudam.
//
// Dois jeitos de usar:
//  - Automático: o dono da plataforma põe UAZAPI_URL e UAZAPI_ADMIN_TOKEN no .env; cada número cria a sua instância.
//  - Instância própria: o cliente informa o endereço do servidor uazapi dele e o token da instância.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import { db } from './db.js';
import { upsertWaContact, receive, saveIncomingMedia, applyAck, applyRemoteChange } from './chat.js';

const fail = (status, message) => Object.assign(new Error(message), { status });
const clean = (u) => String(u || '').trim().replace(/\/+$/, '');
const ENV_URL = () => clean(process.env.UAZAPI_URL);
const ADMIN = () => String(process.env.UAZAPI_ADMIN_TOKEN || '').trim();
/** O servidor tem uazapi configurado: os números criam a instância sozinhos. */
export const uazAuto = () => !!(ENV_URL() && ADMIN());

for (const def of ['uaz_url TEXT', 'uaz_token TEXT', 'uaz_hook TEXT', 'uaz_own INTEGER NOT NULL DEFAULT 0', 'uaz_hook_base TEXT']) {
  const cols = db.prepare('PRAGMA table_info(connections)').all().map((c) => c.name);
  if (!cols.includes(def.split(' ')[0])) db.exec(`ALTER TABLE connections ADD COLUMN ${def}`);
}
db.exec('CREATE INDEX IF NOT EXISTS connections_uaz_hook ON connections(uaz_hook)');

const ERRORS = {
  401: 'O uazapi não aceitou o token. Confira o token da instância (ou o token de administrador no servidor).',
  404: 'O uazapi não encontrou essa instância. Confira o endereço e o token.',
  409: 'Já existe uma conexão em andamento neste número. Aguarde o QR aparecer.',
  429: 'O uazapi recusou: limite de instâncias ou de pedidos atingido. Tente de novo em instantes.',
  503: 'O servidor do uazapi está indisponível agora. Tente de novo em instantes.',
};

async function call(base, p, { method = 'GET', body, token, admin = false } = {}) {
  if (!base) throw fail(400, 'Endereço do servidor uazapi não informado.');
  let r;
  try {
    r = await fetch(`${base}${p}`, {
      method,
      headers: { Accept: 'application/json', ...(admin ? { admintoken: ADMIN() } : { token }), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(45000),
    });
  } catch {
    throw fail(422, 'Não consegui falar com o servidor do uazapi. Confira o endereço e tente de novo.');
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw fail(r.status === 401 || r.status === 404 ? 400 : 422, ERRORS[r.status] || `O uazapi recusou: ${j.error || j.message || j.response || `erro ${r.status}`}`);
  return j;
}
const req = (row, p, opts = {}) => call(clean(row.uaz_url), p, { ...opts, token: row.uaz_token });
const rowOf = (id) => db.prepare('SELECT * FROM connections WHERE id = ?').get(id);

/** O que a tela pode ver (nunca o token). */
export function uazPublic(row) {
  if (row.kind !== 'uazapi') return null;
  let host = '';
  try { host = row.uaz_url ? new URL(row.uaz_url).host : ''; } catch {}
  return { own: !row.uaz_own && !!row.uaz_token, server: host, ready: !!row.uaz_token || uazAuto() };
}

/** Instância própria do cliente: confere o token na hora e guarda. */
export async function saveUazapi(cid, b = {}) {
  const url = clean(b.url);
  const token = String(b.token || '').trim();
  if (!/^https?:\/\/[^/\s]+/i.test(url)) throw fail(400, 'Informe o endereço do servidor uazapi (ex.: https://suaempresa.uazapi.com).');
  if (!token) throw fail(400, 'Informe o token da instância.');
  await call(url, '/instance/status', { token });
  db.prepare("UPDATE connections SET kind = 'uazapi', uaz_url = ?, uaz_token = ?, uaz_own = 0 WHERE id = ?").run(url, token, cid);
}

/** Garante a instância do número no uazapi (cria pelo token de administrador, se preciso). */
export async function ensureInstance(row) {
  if (row.uaz_token) return row;
  if (!uazAuto()) throw fail(400, 'O uazapi ainda não foi configurado neste servidor. Informe o endereço e o token da sua instância uazapi em Gerenciar › Dados do uazapi.');
  const j = await call(ENV_URL(), '/instance/create', { method: 'POST', admin: true, body: { name: `zayed-${row.session_key}`, systemName: 'Zayed AI' } });
  const token = j.token || j.instance?.token;
  if (!token) throw fail(422, 'O uazapi criou a instância mas não devolveu o token. Tente de novo.');
  db.prepare('UPDATE connections SET uaz_url = ?, uaz_token = ?, uaz_own = 1 WHERE id = ?').run(ENV_URL(), token, row.id);
  return rowOf(row.id);
}

/** Aponta o webhook da instância para cá (mensagens, confirmações de leitura e quedas). */
export async function setWebhook(row, hookBase) {
  const base = clean(hookBase || row.uaz_hook_base || (process.env.PUBLIC_URL ? `${clean(process.env.PUBLIC_URL)}/api/public/uazapi/webhook` : ''));
  if (!base) return; // sem endereço público não há como receber (só acontece em teste local)
  let hook = row.uaz_hook;
  if (!hook) {
    hook = crypto.randomBytes(18).toString('hex');
    db.prepare('UPDATE connections SET uaz_hook = ? WHERE id = ?').run(hook, row.id);
  }
  db.prepare('UPDATE connections SET uaz_hook_base = ? WHERE id = ?').run(base, row.id);
  await req(row, '/webhook', { method: 'POST', body: { enabled: true, url: `${base}/${hook}`, events: ['messages', 'messages_update', 'connection'], excludeMessages: ['wasSentByApi', 'isGroupYes'] } });
}

const phoneOfJid = (jid) => String(jid?.user || jid || '').replace(/[:@].*/, '').replace(/\D/g, '') || null;

/** Situação da instância: { status: connected|qr|starting|disconnected, phone, qr, paircode, name }. */
export async function uazState(row) {
  const j = await req(row, '/instance/status');
  const inst = j.instance || {};
  const st = j.status || {};
  const connected = st.connected === true && st.loggedIn !== false || inst.status === 'connected';
  const qr = inst.qrcode || j.qrcode || null;
  const paircode = inst.paircode || j.paircode || null;
  return {
    status: connected ? 'connected' : inst.status === 'connecting' ? (qr || paircode ? 'qr' : 'starting') : 'disconnected',
    phone: phoneOfJid(st.jid) || phoneOfJid(inst.owner),
    qr: qr ? (String(qr).startsWith('data:') ? qr : `data:image/png;base64,${qr}`) : null,
    paircode,
    name: inst.profileName || '',
  };
}

/** Pede o QR Code (ou, com telefone, o código de pareamento). */
export async function uazConnect(row, phone) {
  const body = phone ? { phone: String(phone).replace(/\D/g, '') } : {};
  try {
    await req(row, '/instance/connect', { method: 'POST', body });
  } catch (e) {
    if (!/em andamento/.test(e.message)) throw e; // 409: já está conectando, o status traz o QR
  }
  return uazState(row);
}

export const uazLogout = (row) => req(row, '/instance/disconnect', { method: 'POST' }).catch(() => {});
/** Apaga a instância, só se foi criada por nós (a do cliente fica com ele). */
export async function uazDelete(row) {
  if (row.uaz_own && row.uaz_token) await req(row, '/instance', { method: 'DELETE' }).catch(() => {});
}

// ---------- cliente com a mesma cara do WPPConnect ----------
const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.mp4': 'video/mp4', '.3gp': 'video/3gpp', '.mov': 'video/quicktime',
  '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.wav': 'audio/wav', '.pdf': 'application/pdf' };
const mimeOf = (file) => MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
const dataUrl = (file, mime) => `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
/** Para quem enviar: telefone puro para contatos comuns; o endereço inteiro para "@lid". */
const numberOf = (chatId) => {
  const s = String(chatId);
  return /@(c\.us|s\.whatsapp\.net)$/.test(s) || !s.includes('@') ? s.replace(/@.*/, '').replace(/\D/g, '') : s;
};
const sentId = (j) => ({ id: j?.messageid || String(j?.id || '').split(':').pop() || null });

export function uazClient(row) {
  const r = (p, opts) => req(rowOf(row.id) || row, p, opts);
  return {
    uazapi: true,
    async sendText(chatId, text, opts) {
      return sentId(await r('/send/text', { method: 'POST', body: { number: numberOf(chatId), text: String(text), linkPreview: /https?:\/\//.test(text), ...(opts?.quotedMsg ? { replyid: opts.quotedMsg } : {}) } }));
    },
    async sendFile(chatId, file, { filename, caption, quotedMsg } = {}) {
      const mime = mimeOf(file);
      const type = /^image\/(jpeg|png|webp)$/.test(mime) ? 'image' : /^video\//.test(mime) ? 'video' : /^audio\//.test(mime) ? 'audio' : 'document';
      return sentId(await r('/send/media', { method: 'POST', body: {
        number: numberOf(chatId), type, file: dataUrl(file, mime), mimetype: mime,
        ...(caption && type !== 'audio' ? { text: caption } : {}), ...(type === 'document' ? { docName: filename || path.basename(file) } : {}), ...(quotedMsg ? { replyid: quotedMsg } : {}),
      } }));
    },
    async sendLocation(chatId, { lat, lng, name, address }) {
      return sentId(await r('/send/location', { method: 'POST', body: { number: numberOf(chatId), latitude: lat, longitude: lng, name, address } }));
    },
    async sendSticker(chatId, file, quoted) {
      return sentId(await r('/send/media', { method: 'POST', body: { number: numberOf(chatId), type: 'sticker', file: dataUrl(file, 'image/webp'), ...(quoted ? { replyid: quoted } : {}) } }));
    },
    async sendPtt(chatId, file, _name, _x, quoted) {
      return sentId(await r('/send/media', { method: 'POST', body: { number: numberOf(chatId), type: 'ptt', file: dataUrl(file, mimeOf(file)), ...(quoted ? { replyid: quoted } : {}) } }));
    },
    async deleteMessage(_chatId, waMsgId) {
      await r('/message/delete', { method: 'POST', body: { id: waMsgId } });
    },
    async editMessage(waMsgId, text) {
      await r('/message/edit', { method: 'POST', body: { id: waMsgId, text } });
    },
    async sendSeen(chatId) {
      const ids = db.prepare(`SELECT m.wa_msg_id FROM messages m JOIN contacts c ON c.id = m.contact_id
        WHERE c.user_id = ? AND c.wa_id = ? AND m.direction = 'in' AND m.wa_msg_id IS NOT NULL ORDER BY m.id DESC LIMIT 5`).all(row.user_id, chatId).map((m) => m.wa_msg_id);
      if (ids.length) await r('/message/markread', { method: 'POST', body: { id: ids } }).catch(() => {});
    },
    async checkNumberStatus(chatId) {
      const j = await r('/chat/check', { method: 'POST', body: { numbers: [numberOf(chatId)] } });
      const it = (Array.isArray(j) ? j : j?.results || [])[0];
      if (!it?.isInWhatsapp) return { numberExists: false };
      const user = phoneOfJid(it.jid);
      return { numberExists: true, canReceiveMessage: true, id: { _serialized: user ? `${user}@c.us` : chatId } };
    },
    async getWid() {
      return `${(await uazState(rowOf(row.id) || row)).phone || ''}@c.us`;
    },
    // O uazapi só manda "online/digitando" de quem a instância acompanha; não usamos aqui.
    subscribePresence: async () => {},
    getLastSeen: async () => false,
    getProfilePicFromServer: async () => null,
    close: async () => {},
    logout: async () => uazLogout(rowOf(row.id) || row),
  };
}

// ---------- recebendo (webhook) ----------
const MEDIA = { ImageMessage: 'imagem', VideoMessage: 'vídeo', PtvMessage: 'vídeo', AudioMessage: 'áudio', DocumentMessage: 'documento', StickerMessage: 'figurinha' };
const SKIP = new Set(['ReactionMessage', 'ProtocolMessage', 'SenderKeyDistributionMessage', 'PollUpdateMessage']);
/** Endereço do contato no formato do painel: "5511…@c.us" (ou o "@lid", que esconde o telefone). */
const waIdOf = (jid) => (/@s\.whatsapp\.net$/.test(String(jid)) ? `${phoneOfJid(jid)}@c.us` : String(jid));

async function onMessage(row, m, hooks) {
  if (!m || m.fromMe || m.isGroup || m.wasSentByApi) return;
  const chat = String(m.chatid || m.sender || '');
  if (!chat || /@(g\.us|newsletter|broadcast)$/.test(chat) || chat === 'status@broadcast') return;
  const type = String(m.messageType || '');
  if (SKIP.has(type)) return;
  const waMsgId = m.messageid || String(m.id || '').split(':').pop();
  if (m.edited) return applyRemoteChange(m.edited, { body: m.text || '' });
  let text = String(m.text || '').trim();
  let mediaId = null;
  const label = MEDIA[type];
  if (label) {
    const doc = m.content?.fileName || m.content?.FileName || m.content?.title || '';
    text = `[${label}${doc ? ': ' + doc : ''}]${text && text !== doc ? `\n${text}` : ''}`;
    try {
      const d = await req(row, '/message/download', { method: 'POST', body: { id: m.id || waMsgId, generate_mp3: false } });
      if (d.fileURL) {
        const f = await fetch(d.fileURL, { signal: AbortSignal.timeout(60000) });
        const buf = Buffer.from(await f.arrayBuffer());
        if (f.ok && buf.length && buf.length <= 16 * 1024 * 1024) mediaId = saveIncomingMedia(row.user_id, buf, d.mimetype || f.headers.get('content-type'), doc || label);
      }
    } catch (e) {
      console.warn('[uazapi] não baixei o arquivo recebido:', e.message);
    }
  } else if (type === 'LocationMessage') text = text || '[localização]';
  else if (type === 'ContactMessage') text = `[contato${m.content?.displayName ? ': ' + m.content.displayName : ''}]`;
  else if (!text) text = '[mensagem que o painel ainda não mostra]';
  const waId = waIdOf(chat);
  const phone = waId.endsWith('@lid') ? phoneOfJid(hooks?.chat?.phone || m.sender_pn) : null;
  const contact = upsertWaContact(row.user_id, waId, m.senderName || hooks?.chat?.name || '', phone, row.id);
  await receive(row.user_id, contact, text, { mediaId, waMsgId, quotedWaId: m.quoted || m.content?.contextInfo?.stanzaID || null });
}

const ACK = { Delivered: 2, Read: 3, Played: 4 };
let onConnection = () => {}; // whatsapp.js liga aqui a troca de status (conectou / caiu)
export const onUazConnection = (fn) => (onConnection = fn);

export const uazPublicRouter = express.Router();
uazPublicRouter.post('/uazapi/webhook/:hook', (rq, res) => {
  res.sendStatus(200); // responde na hora: o uazapi não reenvia, mas não pode ficar esperando
  const row = db.prepare("SELECT * FROM connections WHERE kind = 'uazapi' AND uaz_hook = ?").get(String(rq.params.hook));
  const b = rq.body || {};
  if (!row || (b.token && row.uaz_token && b.token !== row.uaz_token)) return;
  const ev = String(b.EventType || b.event || '');
  (async () => {
    if (ev === 'messages') await onMessage(row, b.message, b);
    else if (ev === 'messages_update') {
      const e = b.event || {};
      if (b.type === 'DeletedMessage' || b.state === 'Deleted') for (const id of e.MessageIDs || []) applyRemoteChange(id, { deleted: true });
      else if (b.type === 'ReadReceipt') for (const id of e.MessageIDs || []) applyAck(id, ACK[b.state] || 3);
      else if (b.type === 'GroupReceipts') for (const id of e.MessageIDs || []) applyAck(id, ACK[e.Receipts?.[0]?.state] || 2);
    } else if (ev === 'connection') onConnection(row.id, b.instance?.status, b.type);
  })().catch((e) => console.error('[uazapi] aviso:', e.message));
});
