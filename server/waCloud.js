// Conexão pela API oficial do WhatsApp (WhatsApp Business Platform / Cloud API da Meta).
// Funciona ao lado da conexão por QR Code: o número "oficial" ganha um cliente com os mesmos métodos
// que o WPPConnect usa (sendText, sendFile, sendPtt…), então o chat, os fluxos e as automações não mudam.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import { db } from './db.js';
import { upsertWaContact, receive, saveIncomingMedia, applyAck } from './chat.js';
import { recordAdReferral } from './metaAds.js';

const GRAPH = () => process.env.WACLOUD_API || 'https://graph.facebook.com/v23.0';
const fail = (status, message) => Object.assign(new Error(message), { status });
export const WINDOW_HOURS = 24;

const ERRORS = {
  190: 'O token de acesso da Meta expirou ou foi revogado. Gere um token permanente (usuário do sistema) e salve de novo.',
  100: 'A Meta não aceitou os dados. Confira o ID do número de telefone.',
  131047: 'Já passaram 24 horas desde a última mensagem do cliente. Pela API oficial, só dá para chamar de novo com um modelo aprovado.',
  131026: 'Esse número não tem WhatsApp ou não pode receber a mensagem.',
  131056: 'Muitas mensagens para o mesmo cliente em pouco tempo. Espere um pouco.',
  130429: 'Limite de envio da Meta atingido. Tente de novo em instantes.',
  131031: 'A conta do WhatsApp Business foi bloqueada pela Meta. Veja o Gerenciador do WhatsApp.',
  132001: 'Esse modelo não existe ou ainda não foi aprovado nesse idioma.',
  132000: 'A quantidade de campos do modelo não confere.',
  368: 'A Meta restringiu temporariamente este número por violação de política.',
};
const metaError = (j, status) => {
  const e = j?.error || {};
  return fail(status === 401 || e.code === 190 ? 400 : 422, ERRORS[e.code] || `A Meta recusou: ${e.error_user_msg || e.message || `erro ${status}`}`);
};

async function graph(token, p, { method = 'GET', body, form } = {}) {
  let r;
  try {
    r = await fetch(`${GRAPH()}${p}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: form || (body ? JSON.stringify(body) : undefined),
      signal: AbortSignal.timeout(30000),
    });
  } catch {
    throw fail(422, 'Não consegui falar com a Meta agora. Tente de novo em instantes.');
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw metaError(j, r.status);
  return j;
}

// ---------- dados da conexão oficial ----------
for (const def of ["kind TEXT NOT NULL DEFAULT 'qr'", 'cloud_phone_id TEXT', 'cloud_waba_id TEXT', 'cloud_token TEXT', 'cloud_secret TEXT', 'cloud_verify TEXT', 'cloud_info TEXT']) {
  const cols = db.prepare('PRAGMA table_info(connections)').all().map((c) => c.name);
  if (!cols.includes(def.split(' ')[0])) db.exec(`ALTER TABLE connections ADD COLUMN ${def}`);
}
db.exec('CREATE INDEX IF NOT EXISTS connections_cloud_phone ON connections(cloud_phone_id)');

/** O que a tela pode ver de uma conexão oficial (nunca o token). */
export function cloudPublic(row) {
  if (row.kind !== 'cloud') return null;
  let info = {};
  try {
    info = JSON.parse(row.cloud_info || '{}');
  } catch {}
  return {
    phone_id: row.cloud_phone_id, waba_id: row.cloud_waba_id, verify_token: row.cloud_verify, has_secret: !!row.cloud_secret,
    verified_name: info.verified_name || '', quality: info.quality_rating || '', limit: info.messaging_limit_tier || '', subscribed: info.subscribed !== false,
  };
}

/** Confere os dados na Meta, inscreve o app para receber mensagens e salva. */
export async function saveCloud(cid, b) {
  const row = db.prepare('SELECT * FROM connections WHERE id = ?').get(cid);
  const phoneId = String(b.phone_id || '').replace(/\D/g, '');
  const wabaId = String(b.waba_id || '').replace(/\D/g, '');
  const token = String(b.token || '').trim() || row.cloud_token || '';
  const secret = b.app_secret === undefined ? row.cloud_secret : String(b.app_secret || '').trim() || row.cloud_secret || null;
  if (!phoneId || !wabaId) throw fail(400, 'Informe o ID do número de telefone e o ID da conta do WhatsApp Business (os dois ficam em WhatsApp › Configuração da API, no painel da Meta).');
  if (token.length < 30) throw fail(400, 'Cole o token de acesso permanente da Meta (gerado para um usuário do sistema).');
  const other = db.prepare("SELECT id FROM connections WHERE cloud_phone_id = ? AND id != ? AND kind = 'cloud'").get(phoneId, cid);
  if (other) throw fail(409, 'Esse número oficial já está ligado em outra conexão.');
  const info = await graph(token, `/${phoneId}?fields=display_phone_number,verified_name,quality_rating,messaging_limit_tier,code_verification_status`);
  // Inscreve o app na conta do WhatsApp Business: sem isso, as mensagens não chegam no webhook.
  let subscribed = true;
  try {
    await graph(token, `/${wabaId}/subscribed_apps`, { method: 'POST' });
  } catch {
    subscribed = false;
  }
  const phone = String(info.display_phone_number || '').replace(/\D/g, '');
  db.prepare(`UPDATE connections SET kind = 'cloud', cloud_phone_id = ?, cloud_waba_id = ?, cloud_token = ?, cloud_secret = ?,
      cloud_verify = COALESCE(cloud_verify, ?), cloud_info = ?, phone = ? WHERE id = ?`)
    .run(phoneId, wabaId, token, secret, crypto.randomBytes(12).toString('hex'), JSON.stringify({ ...info, subscribed }), phone || null, cid);
  return db.prepare('SELECT * FROM connections WHERE id = ?').get(cid);
}

// ---------- janela de 24 horas ----------
/** Até quando dá para mandar mensagem livre a este contato (24 h depois da última mensagem dele). */
export function windowOf(userId, waId) {
  const last = db.prepare(`SELECT MAX(m.created_at) AS at FROM messages m JOIN contacts c ON c.id = m.contact_id
    WHERE c.user_id = ? AND c.wa_id = ? AND m.direction = 'in'`).get(userId, waId)?.at;
  if (!last) return { open: false, closes_at: null };
  const closes = Date.parse(last.replace(' ', 'T') + 'Z') + WINDOW_HOURS * 3600000;
  return { open: closes > Date.now(), closes_at: new Date(closes).toISOString() };
}
const WINDOW_MSG = 'Já passaram 24 horas desde a última mensagem deste cliente (ou ele ainda não falou com você). Pela API oficial, só dá para chamar com um modelo aprovado: use o botão "Modelo" no chat.';

// ---------- cliente com os mesmos métodos do WPPConnect ----------
const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.mp4': 'video/mp4', '.3gp': 'video/3gpp',
  '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.amr': 'audio/amr', '.pdf': 'application/pdf' };
const mimeOf = (file) => MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
const kindOf = (mime) => (/^image\/(jpeg|png)$/.test(mime) ? 'image' : /^video\/(mp4|3gpp)$/.test(mime) ? 'video' : /^audio\//.test(mime) ? 'audio' : 'document');
const toOf = (chatId) => String(chatId).replace(/@.*/, '').replace(/\D/g, '');

export function cloudClient(row) {
  const token = row.cloud_token;
  const pid = row.cloud_phone_id;
  const ensureWindow = (chatId) => {
    if (!windowOf(row.user_id, chatId).open) throw fail(409, WINDOW_MSG);
  };
  const send = async (chatId, payload, quoted) => {
    const j = await graph(token, `/${pid}/messages`, {
      method: 'POST',
      body: { messaging_product: 'whatsapp', recipient_type: 'individual', to: toOf(chatId), ...(quoted ? { context: { message_id: quoted } } : {}), ...payload },
    });
    return { id: j.messages?.[0]?.id || null };
  };
  const upload = async (file, mime) => {
    const form = new FormData();
    form.append('messaging_product', 'whatsapp');
    form.append('type', mime);
    form.append('file', new Blob([fs.readFileSync(file)], { type: mime }), path.basename(file));
    return (await graph(token, `/${pid}/media`, { method: 'POST', form })).id;
  };
  return {
    cloud: true,
    async sendText(chatId, text, opts) {
      ensureWindow(chatId);
      return send(chatId, { type: 'text', text: { body: String(text).slice(0, 4096), preview_url: /https?:\/\//.test(text) } }, opts?.quotedMsg);
    },
    async sendFile(chatId, file, { filename, caption, quotedMsg } = {}) {
      ensureWindow(chatId);
      const mime = mimeOf(file);
      const type = kindOf(mime);
      const id = await upload(file, mime);
      const media = { id, ...(caption && type !== 'audio' ? { caption } : {}), ...(type === 'document' ? { filename: filename || path.basename(file) } : {}) };
      return send(chatId, { type, [type]: media }, quotedMsg);
    },
    async sendLocation(chatId, { lat, lng, name, address }) {
      ensureWindow(chatId);
      return send(chatId, { type: 'location', location: { latitude: lat, longitude: lng, ...(name ? { name } : {}), ...(address ? { address } : {}) } });
    },
    async sendSticker(chatId, file, quoted) {
      ensureWindow(chatId);
      const id = await upload(file, 'image/webp');
      return send(chatId, { type: 'sticker', sticker: { id } }, quoted);
    },
    async sendPtt(chatId, file, name, _x, quoted) {
      ensureWindow(chatId);
      const id = await upload(file, 'audio/ogg');
      return send(chatId, { type: 'audio', audio: { id } }, quoted);
    },
    async sendTemplate(chatId, name, language, params = []) {
      const components = params.length ? [{ type: 'body', parameters: params.map((t) => ({ type: 'text', text: String(t) })) }] : [];
      return send(chatId, { type: 'template', template: { name, language: { code: language }, components } });
    },
    async deleteMessage() {
      throw fail(400, 'A API oficial do WhatsApp não permite apagar mensagens já enviadas.');
    },
    async editMessage() {
      throw fail(400, 'A API oficial do WhatsApp não permite editar mensagens já enviadas.');
    },
    async sendSeen(chatId) {
      const m = db.prepare(`SELECT m.wa_msg_id FROM messages m JOIN contacts c ON c.id = m.contact_id
        WHERE c.user_id = ? AND c.wa_id = ? AND m.direction = 'in' AND m.wa_msg_id IS NOT NULL ORDER BY m.id DESC LIMIT 1`).get(row.user_id, chatId);
      if (m) await graph(token, `/${pid}/messages`, { method: 'POST', body: { messaging_product: 'whatsapp', status: 'read', message_id: m.wa_msg_id } }).catch(() => {});
    },
    // A API oficial não informa online/visto por último nem a foto do contato.
    subscribePresence: async () => {},
    getLastSeen: async () => false,
    getProfilePicFromServer: async () => null,
    close: async () => {},
    logout: async () => {},
  };
}

/** Confere se o token ainda vale (ao reconectar ou ao subir o servidor). */
export async function checkCloud(row) {
  const info = await graph(row.cloud_token, `/${row.cloud_phone_id}?fields=display_phone_number,verified_name,quality_rating,messaging_limit_tier`);
  let old = {};
  try {
    old = JSON.parse(row.cloud_info || '{}');
  } catch {}
  db.prepare('UPDATE connections SET cloud_info = ? WHERE id = ?').run(JSON.stringify({ ...old, ...info }), row.id);
  return String(info.display_phone_number || '').replace(/\D/g, '') || row.phone;
}

/** Modelos aprovados da conta (para chamar o cliente fora da janela de 24 h). */
export async function listTemplates(row) {
  const j = await graph(row.cloud_token, `/${row.cloud_waba_id}/message_templates?fields=name,language,status,category,components&limit=200`);
  return (j.data || []).filter((t) => t.status === 'APPROVED').map((t) => {
    const body = (t.components || []).find((c) => c.type === 'BODY')?.text || '';
    const vars = [...new Set((body.match(/\{\{\s*(\w+)\s*\}\}/g) || []))].length;
    return { name: t.name, language: t.language, category: t.category, body, vars, header: (t.components || []).some((c) => c.type === 'HEADER' && c.format !== 'TEXT') };
  });
}

// ---------- webhook: a Meta avisa mensagens novas e confirmações ----------
const MEDIA_LABEL = { image: 'imagem', video: 'vídeo', audio: 'áudio', voice: 'áudio', document: 'documento', sticker: 'figurinha' };
async function downloadMedia(row, mediaId) {
  const meta = await graph(row.cloud_token, `/${mediaId}`);
  if (!meta.url || (meta.file_size && meta.file_size > 16 * 1024 * 1024)) return null;
  const r = await fetch(meta.url, { headers: { Authorization: `Bearer ${row.cloud_token}` }, signal: AbortSignal.timeout(30000) });
  if (!r.ok) return null;
  return { buf: Buffer.from(await r.arrayBuffer()), mime: meta.mime_type || r.headers.get('content-type') || 'application/octet-stream' };
}

async function handleMessage(row, m, profileName) {
  const t = m.type;
  if (t === 'reaction' || t === 'system' || t === 'ephemeral') return;
  let text = '';
  let mediaId = null;
  if (t === 'text') text = m.text?.body || '';
  else if (t === 'button') text = m.button?.text || '';
  else if (t === 'interactive') text = m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || '';
  else if (t === 'location') text = `[localização: ${m.location?.name || ''} ${m.location?.latitude},${m.location?.longitude}]`.replace('  ', ' ');
  else if (t === 'contacts') text = `[contato: ${m.contacts?.[0]?.name?.formatted_name || ''}]`;
  else if (MEDIA_LABEL[t]) {
    const media = m[t] || {};
    const label = MEDIA_LABEL[t];
    text = `[${label}${media.filename ? ': ' + media.filename : ''}]${media.caption ? `\n${media.caption}` : ''}`;
    try {
      const f = await downloadMedia(row, media.id);
      if (f) mediaId = saveIncomingMedia(row.user_id, f.buf, f.mime, media.filename || label);
    } catch (e) {
      console.warn('[api oficial] não baixei o arquivo recebido:', e.message);
    }
  } else text = '[mensagem que o painel ainda não mostra]';
  const contact = upsertWaContact(row.user_id, `${m.from}@c.us`, profileName, m.from, row.id);
  if (m.referral?.source_type === 'ad') recordAdReferral(row.user_id, contact.id, m.referral.source_id, m.referral.headline, m.referral.source_url);
  await receive(row.user_id, contact, text, { mediaId, waMsgId: m.id, quotedWaId: m.context?.id || null });
}

const ACK = { sent: 1, delivered: 2, read: 3, failed: -1 };
export const cloudPublicRouter = express.Router();
// Verificação do endereço (a Meta chama uma vez, ao salvar o webhook no painel dela).
// Pela ponte PHP, "hub.mode" pode chegar como "hub_mode".
cloudPublicRouter.get('/wacloud/webhook', (req, res) => {
  const q = req.query;
  const mode = q['hub.mode'] || q.hub_mode || q.hub?.mode;
  const tokenIn = q['hub.verify_token'] || q.hub_verify_token || q.hub?.verify_token;
  const challenge = q['hub.challenge'] || q.hub_challenge || q.hub?.challenge;
  const ok = mode === 'subscribe' && tokenIn && db.prepare("SELECT 1 FROM connections WHERE kind = 'cloud' AND cloud_verify = ?").get(String(tokenIn));
  if (!ok) return res.status(403).send('token de verificação não confere');
  res.type('text/plain').send(String(challenge || ''));
});
cloudPublicRouter.post('/wacloud/webhook', (req, res) => {
  res.sendStatus(200); // responde na hora; a Meta reenvia se demorar
  const body = req.body || {};
  if (body.object !== 'whatsapp_business_account') return;
  for (const entry of body.entry || []) {
    for (const ch of entry.changes || []) {
      const v = ch.value || {};
      const pid = v.metadata?.phone_number_id;
      const row = pid && db.prepare("SELECT * FROM connections WHERE kind = 'cloud' AND cloud_phone_id = ?").get(String(pid));
      if (!row) continue;
      // Com a "chave secreta do app" salva, só aceita avisos assinados pela Meta.
      if (row.cloud_secret && req.rawBody) {
        const sig = String(req.get('x-hub-signature-256') || '');
        const want = 'sha256=' + crypto.createHmac('sha256', row.cloud_secret).update(req.rawBody).digest('hex');
        if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) {
          console.warn('[api oficial] aviso com assinatura inválida ignorado');
          continue;
        }
      }
      const names = Object.fromEntries((v.contacts || []).map((c) => [c.wa_id, c.profile?.name]));
      (async () => {
        for (const m of v.messages || []) await handleMessage(row, m, names[m.from]).catch((e) => console.error('[api oficial] receber:', e.message));
        for (const s of v.statuses || []) {
          try {
            if (ACK[s.status] != null) applyAck(s.id, ACK[s.status]);
            if (s.status === 'failed') console.warn('[api oficial] envio falhou:', s.errors?.[0]?.code, s.errors?.[0]?.title);
          } catch {}
        }
      })();
    }
  }
});
