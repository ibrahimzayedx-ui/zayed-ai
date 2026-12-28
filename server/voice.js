// Agentes de voz, com a chave da plataforma em cada serviço (os clientes pagam em tokens):
// - ElevenLabs: vozes prontas com IA (o cliente escolhe uma voz da galeria e gera áudios com ela);
// - MiniMax: clonagem de voz (a voz clonada gera áudio na própria MiniMax);
// - Zayed Voz: o nosso motor de clonagem. Quando está ligado, as vozes novas são clonadas nele (no lugar da MiniMax),
//   pela chave de API da conta de administrador lá (que não paga): quem paga é o cliente, em tokens do Zayed AI.
// Vozes clonadas antes na ElevenLabs continuam funcionando lá.
// As chaves vêm de Administração › Ajustes (ou do .env: ELEVENLABS_API_KEY, MINIMAX_API_KEY).
import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { db, MEDIA_DIR } from './db.js';
import { localStt, transcribeLocal } from './aiLocal.js';
import { adminOnly } from './auth.js';
import { platform, isSuper, canSpend, spendTokens, limitsOf, requireFeature, billingState, tokenPrice, zvTarget, zvPull } from './billing.js';

const API = 'https://api.elevenlabs.io/v1';
const MODEL = process.env.ELEVENLABS_MODEL || 'eleven_multilingual_v2';

db.exec(`
  CREATE TABLE IF NOT EXISTS voice_keys (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    api_key TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS voices (
    id         INTEGER PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    voice_id   TEXT NOT NULL,
    samples    INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS voice_cache (
    hash     TEXT PRIMARY KEY,
    user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    media_id INTEGER NOT NULL
  );
`);
// Em qual serviço a voz foi clonada (vozes antigas são da ElevenLabs).
if (!db.prepare('PRAGMA table_info(voices)').all().some((c) => c.name === 'provider')) db.exec("ALTER TABLE voices ADD COLUMN provider TEXT NOT NULL DEFAULT 'eleven'");
// ai = voz pronta da galeria da ElevenLabs; clone = voz clonada (conta no limite de vozes do plano).
if (!db.prepare('PRAGMA table_info(voices)').all().some((c) => c.name === 'kind')) db.exec("ALTER TABLE voices ADD COLUMN kind TEXT NOT NULL DEFAULT 'clone'");
// Custo real de cada uso (para o relatório de lucro e o saldo estimado da MiniMax).
db.exec(`CREATE TABLE IF NOT EXISTS voice_usage (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL,
  provider   TEXT NOT NULL,
  kind       TEXT NOT NULL,
  units      INTEGER NOT NULL DEFAULT 0,
  tokens     INTEGER NOT NULL DEFAULT 0,
  cost       REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);
/** Guarda o custo real (R$) de um uso e os tokens cobrados do cliente. */
function logUsage(userId, provider, kind, units, tokens) {
  const p = platform();
  const cost = kind === 'clone'
    ? (provider === 'minimax' ? p.cost_minimax_clone : 0)
    : (units / 1000) * (provider === 'minimax' ? p.cost_minimax_1k : provider === 'zayedvoz' ? p.cost_zayedvoz_1k : p.cost_eleven_1k);
  const charged = billingState(userId)?.unlimited ? 0 : tokens;
  db.prepare('INSERT INTO voice_usage (user_id, provider, kind, units, tokens, cost) VALUES (?, ?, ?, ?, ?, ?)').run(userId, provider, kind, units, charged, cost);
  setTimeout(() => refreshBalance().catch(() => {}), 0);
}
const MM_API = 'https://api.minimax.io/v1';
const MM_MODEL = process.env.MINIMAX_MODEL || 'speech-2.8-hd';
const PROVIDER_NAME = { eleven: 'ElevenLabs', minimax: 'MiniMax', zayedvoz: 'Zayed Voz' };

const fail = (status, message) => Object.assign(new Error(message), { status });
const wrap = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (!err.status) console.error('[voz]', err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Erro interno. Tente novamente.' });
  }
};

// Uma chave só, da plataforma: os clientes pagam em tokens e não usam conta própria na ElevenLabs.
const keyOf = () => platform().eleven_key || process.env.ELEVENLABS_API_KEY || '';
const mmKeyOf = () => platform().minimax_key || process.env.MINIMAX_API_KEY || '';
const FAKE = () => !keyOf() && process.env.WA_FAKE === '1';
const MM_FAKE = () => !mmKeyOf() && process.env.WA_FAKE === '1';
const zvUrlOf = () => String(platform().zayedvoz_url || process.env.ZAYEDVOZ_URL || '').replace(/\/+$/, '');
const zvKeyOf = () => platform().zayedvoz_key || process.env.ZAYEDVOZ_API_KEY || '';
const ZV_FAKE = () => !zvKeyOf() && process.env.WA_FAKE === '1' && process.env.ZAYEDVOZ_FAKE === '1';
const zvOn = () => !!(zvUrlOf() && zvKeyOf()) || ZV_FAKE();
/** Serviço usado para clonar as vozes novas: o Zayed Voz quando ligado; senão a MiniMax. */
const cloneProvider = () => (zvOn() ? 'zayedvoz' : 'minimax');
const providerReady = (p) => (p === 'zayedvoz' ? zvOn() : p === 'minimax' ? !!mmKeyOf() || MM_FAKE() : !!keyOf() || FAKE());

// ---------- Zayed Voz ----------
/** Endereço de um pedido: direto (https://site/zayed-voz + /api/...) ou pela ponte PHP (…/index.php?p= + caminho codificado). */
/** Se colaram o endereço da página do Zayed Voz e ele usa uma ponte PHP, descobre a ponte (window.__ZV_API__ da página). */
async function zvFindBridge(url) {
  try {
    const html = await (await fetch(`${url}/`, { signal: AbortSignal.timeout(20000) })).text();
    const m = html.match(/__ZV_API__\s*=\s*['"]([^'"]+)['"]/);
    if (!m || !m[1].includes('?p=')) return null;
    return new URL(m[1], `${url}/`).href.replace(/\/api$/, '').replace(/%2Fapi$/i, '');
  } catch {
    return null;
  }
}
/** Chama a API do Zayed Voz com a chave da plataforma e traduz os erros. */
async function zayedvoz(p, init = {}, url = zvUrlOf(), key = zvKeyOf(), refilled = false) {
  if (!url || !key) throw fail(409, 'O Zayed Voz ainda não foi ligado nesta plataforma. Fale com o suporte.');
  let r;
  try {
    r = await fetch(zvTarget(url, p), { ...init, headers: { Authorization: `Bearer ${key}`, ...(init.headers || {}) }, signal: AbortSignal.timeout(600000) });
  } catch {
    throw fail(422, 'Não consegui falar com o Zayed Voz agora. Tente de novo em instantes.');
  }
  if (r.ok) return r;
  let msg = '';
  try { msg = (await r.json()).error || ''; } catch {}
  if (r.status === 401) throw fail(400, 'O Zayed Voz não aceitou a chave. Gere uma chave nova em Zayed Voz › Minha conta e ligue de novo.');
  // A conta da plataforma no Zayed Voz ficou sem saldo (o cliente daqui tem tokens): completa pelo cupom do dono e tenta de novo.
  const short = /saldo insuficiente/i.test(msg) && msg.match(/precisa de ([\d.]+) tokens e você tem ([\d.]+)/);
  if (short && !refilled && platform().zayedvoz_coupon && key === zvKeyOf()) {
    const need = Number(short[1].replace(/\./g, '')) - Number(short[2].replace(/\./g, ''));
    try {
      await zvPull(Math.max(need, 0) + ZV_REFILL, 'saldo da plataforma acabou');
      return zayedvoz(p, init, url, key, true);
    } catch (e) {
      console.warn('[voz] completar saldo do Zayed Voz:', e.message);
    }
  }
  if (short) {
    console.warn('[voz] a conta da plataforma no Zayed Voz está sem saldo:', msg);
    throw fail(422, 'A voz da plataforma está sem saldo no momento. Avise o suporte do Zayed AI.');
  }
  console.warn('[voz] Zayed Voz', p, r.status, msg);
  // 422 e não 502: a Cloudflare troca respostas 502 pela página "Bad gateway" dela e a mensagem real some.
  throw fail(422, `O Zayed Voz recusou: ${msg || `erro ${r.status}`}`);
}
const ZV_REFILL = 100000; // folga ao completar o saldo da plataforma no Zayed Voz
/** Acorda o motor do Zayed Voz (na Modal ele desliga parado e leva ~1 min para ligar), no máximo 1 vez a cada 4 min. */
let zvWarmAt = 0;
export function zvWarm() {
  if (!zvUrlOf() || !zvKeyOf() || Date.now() - zvWarmAt < 4 * 60 * 1000) return;
  zvWarmAt = Date.now();
  zayedvoz('/api/warm/motor', { method: 'POST' }).catch(() => {});
}
/** Clona no Zayed Voz (usa a maior gravação). Devolve o id da voz lá. */
async function zvClone(userId, name, files) {
  const m = [...files].sort((a, b) => b.size - a.size)[0];
  if (m.size > 20 * 1024 * 1024) throw fail(400, 'A gravação pode ter no máximo 20 MB.');
  if (ZV_FAKE()) return `fake-${crypto.randomBytes(4).toString('hex')}`;
  const q = new URLSearchParams({ name: `Zayed AI · conta ${userId} · ${name}`.slice(0, 60), consent: '1', sample: '0', language: 'pt' });
  // Gravação feita no navegador (WebM/OGG) ou vídeo: vira MP3 antes de ir para o Zayed Voz.
  const plain = /^audio\/(mpeg|mp3|mp4|x-m4a|m4a|wav|x-wav|wave)$/.test(m.mime);
  const tmp = plain ? null : await toMp3(path.join(MEDIA_DIR, m.file));
  if (!plain && !tmp) throw fail(400, 'Envie a gravação em MP3, M4A ou WAV (o servidor não conseguiu converter este formato).');
  let r;
  try {
    r = await zayedvoz(`/api/voices/clone?${q}`, { method: 'POST', headers: { 'Content-Type': tmp ? 'audio/mpeg' : m.mime }, body: fs.readFileSync(tmp || path.join(MEDIA_DIR, m.file)) });
  } finally {
    if (tmp) fs.rm(tmp, () => {});
  }
  const j = await r.json();
  if (!j.voice?.id) throw fail(422, 'O Zayed Voz não devolveu a voz. Tente de novo.');
  return String(j.voice.id);
}
/** Áudio em MP3 do Zayed Voz. */
async function zvSpeak(voiceId, text) {
  if (ZV_FAKE()) return Buffer.from('ID3fake-zayedvoz-' + text);
  const r = await zayedvoz('/api/tts?raw=1', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ voice_id: Number(voiceId), text, language: 'pt', format: 'mp3' }) });
  return Buffer.from(await r.arrayBuffer());
}

// ---------- MiniMax ----------
const MM_ERRORS = {
  1002: 'a MiniMax está recebendo pedidos demais agora. Tente de novo em instantes.',
  1004: 'a chave da MiniMax não foi aceita. Confira a chave em Administração › Ajustes.',
  2049: 'a chave da MiniMax não foi aceita. Confira a chave em Administração › Ajustes.',
  1008: 'acabou o saldo da conta da plataforma na MiniMax.',
  1026: 'a MiniMax recusou o conteúdo do áudio.',
  1039: 'a MiniMax está recebendo pedidos demais agora. Tente de novo em instantes.',
  1042: 'o texto tem caracteres que a MiniMax não aceita.',
  1043: 'a MiniMax não conseguiu entender a fala da gravação. Envie um áudio mais limpo.',
  2038: 'a conta da MiniMax ainda não tem permissão para clonar vozes (é preciso verificar a conta lá).',
  2013: 'a MiniMax não aceitou os dados enviados (confira se a gravação tem entre 10 segundos e 5 minutos).',
};
/** Chama a MiniMax (JSON ou formulário) e traduz os erros. */
async function minimax(p, body, key = mmKeyOf()) {
  if (!key) throw fail(409, 'A clonagem pela MiniMax ainda não foi ativada nesta plataforma. Fale com o suporte.');
  const form = body instanceof FormData;
  let r;
  try {
    r = await fetch(MM_API + p, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${key}`, ...(form || body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : form ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(120000),
    });
  } catch {
    throw fail(422, 'Não consegui falar com a MiniMax agora. Tente de novo em instantes.');
  }
  let j = {};
  try { j = await r.json(); } catch {}
  const code = j.base_resp?.status_code;
  if (r.status === 401 || code === 1004 || code === 2049) throw fail(400, `A MiniMax recusou: ${MM_ERRORS[1004]}`);
  if (!r.ok || (code && code !== 0)) {
    console.warn('[voz] MiniMax', p, r.status, code, j.base_resp?.status_msg);
    throw fail(422, `A MiniMax recusou: ${MM_ERRORS[code] || j.base_resp?.status_msg || `erro ${r.status}`}`);
  }
  return j;
}
/** Áudio em MP3 da MiniMax (o retorno vem em hexadecimal). */
async function mmSpeak(voiceId, text) {
  if (MM_FAKE()) return Buffer.from('ID3fake-minimax-' + text);
  const j = await minimax('/t2a_v2', {
    model: MM_MODEL, text, stream: false, language_boost: 'Portuguese', output_format: 'hex',
    voice_setting: { voice_id: voiceId, speed: 1, vol: 1, pitch: 0 },
    audio_setting: { sample_rate: 44100, bitrate: 128000, format: 'mp3', channel: 1 },
  });
  if (!j.data?.audio) throw fail(422, 'A MiniMax não devolveu o áudio. Tente de novo.');
  return Buffer.from(j.data.audio, 'hex');
}
/** A MiniMax aceita MP3, M4A ou WAV: outros formatos (gravação do navegador, vídeo) viram MP3 com o ffmpeg. */
function toMp3(file) {
  const out = path.join(MEDIA_DIR, `tmp-${crypto.randomBytes(8).toString('hex')}.mp3`);
  return new Promise((resolve) => {
    execFile(process.env.FFMPEG_PATH || 'ffmpeg', ['-y', '-loglevel', 'error', '-i', file, '-vn', '-ac', '1', '-ar', '44100', '-b:a', '128k', out], { timeout: 120000 },
      (e) => resolve(e || !fs.existsSync(out) ? null : out));
  });
}
async function mmClone(userId, files) {
  // Uma gravação por voz na MiniMax: usamos a maior enviada.
  const m = [...files].sort((a, b) => b.size - a.size)[0];
  if (m.size > 20 * 1024 * 1024) throw fail(400, 'Na MiniMax a gravação pode ter no máximo 20 MB.');
  const voiceId = `zayed${userId}v${crypto.randomBytes(6).toString('hex')}`;
  if (MM_FAKE()) return voiceId;
  let file = path.join(MEDIA_DIR, m.file);
  let name = m.original_name;
  let tmp = null;
  if (!/^audio\/(mpeg|mp3|mp4|x-m4a|m4a|wav|x-wav|wave)$/.test(m.mime)) {
    tmp = await toMp3(file);
    if (!tmp) throw fail(400, 'Envie a gravação em MP3, M4A ou WAV (o servidor não conseguiu converter este formato).');
    file = tmp;
    name = name.replace(/\.[^.]+$/, '') + '.mp3';
  }
  try {
    const form = new FormData();
    form.append('purpose', 'voice_clone');
    form.append('file', new Blob([fs.readFileSync(file)], { type: tmp ? 'audio/mpeg' : m.mime }), name);
    const up = await minimax('/files/upload', form);
    const fileId = up.file?.file_id;
    if (!fileId) throw fail(422, 'A MiniMax não recebeu a gravação. Tente de novo.');
    await minimax('/voice_clone', { file_id: fileId, voice_id: voiceId, need_noise_reduction: true, need_volume_normalization: true });
  } finally {
    if (tmp) fs.rm(tmp, () => {});
  }
  // A MiniMax apaga a voz clonada que não for usada em 7 dias: gera um áudio curto agora para ela ficar guardada.
  await mmSpeak(voiceId, 'Olá!').catch((e) => console.warn('[voz] MiniMax: não consegui ativar a voz agora:', e.message));
  return voiceId;
}

/** Modo de teste: finge a ElevenLabs (nada sai do computador). */
function fakeEleven(p, init) {
  if (p === '/voices/add') return new Response(JSON.stringify({ voice_id: `fake-${crypto.randomBytes(6).toString('hex')}` }));
  if (p.startsWith('/text-to-speech/')) return new Response(Buffer.from('ID3fake-audio-' + (init.body || '')));
  return new Response('{}');
}

/** Chama a ElevenLabs e traduz os erros mais comuns. */
async function eleven(userId, p, init = {}, key = keyOf()) {
  if (FAKE() && arguments.length < 4) return fakeEleven(p, init);
  if (!key) throw fail(409, 'A voz com IA ainda não foi ativada nesta plataforma. Fale com o suporte.');
  let r;
  try {
    r = await fetch(API + p, { ...init, headers: { 'xi-api-key': key, ...(init.headers || {}) }, signal: AbortSignal.timeout(120000) });
  } catch {
    throw fail(422, 'Não consegui falar com a ElevenLabs agora. Tente de novo em instantes.');
  }
  if (r.ok) return r;
  let msg = '';
  try {
    const j = await r.json();
    msg = j.detail?.message || j.detail?.status || (typeof j.detail === 'string' ? j.detail : '') || '';
  } catch {}
  if (r.status === 401) throw fail(400, 'A chave da ElevenLabs não foi aceita. Confira se copiou a chave inteira.');
  if (/quota|credits|character/i.test(msg)) throw fail(402, 'Acabaram os créditos da sua conta na ElevenLabs.');
  if (/voice_limit|can_not_use_instant|subscription/i.test(msg) || r.status === 403) throw fail(402, `Seu plano da ElevenLabs não permite isso: ${msg || 'clonagem de voz exige um plano pago lá'}.`);
  throw fail(r.status >= 500 ? 422 : 400, `A ElevenLabs recusou: ${msg || `erro ${r.status}`}`);
}

/** Gera o áudio (MP3) do texto e guarda na biblioteca como arquivo escondido. Reaproveita textos repetidos. */
// Pronúncia: palavras que a voz lê com a vogal errada. O acento só serve para a voz (o cliente não vê este texto).
// Verbo "retorno" ("já te retorno") é aberto: retórno; o substantivo ("o retorno") fica como está.
const PRONUNCIA = [
  // "certo/certa" tem o e aberto (cérto); a voz lia "cêrto".
  [/(^|[^\p{L}])(c)ert(o|a|os|as)(?![\p{L}])/giu, (m, a, c, e) => `${a}${c}ért${e}`],
  [/(^|[^\p{L}])ok(?![\p{L}])/giu, '$1ôkêi'], // "OK" lido como em português, não "ó cá"
  [/\b(te|já|eu|lhe|logo|depois|em breve|já te|eu te)\s+(retorno|torno)\b/giu, (m, a, w) => `${a} ${w.replace(/o(rno)$/i, 'ó$1')}`],
];
const CENTS = (c) => (c === '00' ? '' : ` e ${Number(c)} centavo${Number(c) === 1 ? '' : 's'}`);
/**
 * Texto escrito -> texto para falar: sem emoji, link, formatação ou símbolo que a voz lê embolado; preço por extenso;
 * cada linha vira uma frase; termina com pontuação (o fim do áudio sai claro).
 */
export function speakable(text) {
  let t = String(text || '')
    .replace(/https?:\/\/\S+|www\.\S+/gi, '')
    // Emojis e o que sobra deles (tom de pele 🏻, bandeiras, seletores): a voz tentaria "ler" e embolava o fim da frase.
    .replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\u{1F1E6}-\u{1F1FF}\u{FE0E}\u{FE0F}\u{200D}\u{20E3}\u{E0020}-\u{E007F}]/gu, '')
    .replace(/[^\P{So}°]|[\u2190-\u21FF\u27F0-\u27FF\u2900-\u297F]/gu, '') // outros símbolos (™, ©, setas…), menos o grau
    .replace(/[*_~`#>|]/g, '')
    .replace(/R\$\s*(\d{1,3}(?:\.\d{3})*|\d+),(\d{2})\b/g, (_, r, c) => `${r} rea${r === '1' ? 'l' : 'is'}${CENTS(c)}`)
    .replace(/R\$\s*(\d{1,3}(?:\.\d{3})*|\d+)\b/g, (_, r) => `${r} rea${r === '1' ? 'l' : 'is'}`)
    .replace(/(\d)\s*%/g, '$1 por cento')
    // Litros: "1L" → "1 litro", "10L"/"1,5 L" → "litros" (mais de 1 é plural); "ml" → "mililitros".
    .replace(/\b(\d+(?:[.,]\d+)?)\s*(l|lt|lts|litros?)\b/gi, (_, n) => `${n} ${n === '1' ? 'litro' : 'litros'}`)
    .replace(/\b(\d+(?:[.,]\d+)?)\s*ml\b/gi, (_, n) => `${n} ${n === '1' ? 'mililitro' : 'mililitros'}`)
    .replace(/\b(\d{1,2})\s*x\b/gi, '$1 vezes')
    .replace(/\s*&\s*/g, ' e ')
    .replace(/^\s*(?:[-•–·]|\d+[.)])\s+/gm, '');
  // Cada linha é uma frase (listas viram frases curtas).
  t = t.split(/\n+/).map((l) => l.replace(/\s+/g, ' ').trim()).filter((l) => /[\p{L}\d]/u.test(l)).map((l) => (/[.!?…:;,]$/.test(l) ? l : `${l}.`)).join(' ');
  t = t.replace(/\s+([.,!?;:])/g, '$1').replace(/([!?.])\1+/g, '$1').replace(/[:;,]$/, '.').trim();
  for (const [re, to] of PRONUNCIA) t = t.replace(re, to);
  return t && !/[.!?…]$/.test(t) ? `${t}.` : t;
}

export async function synthesize(userId, voiceRowId, text) {
  const v = db.prepare('SELECT * FROM voices WHERE id = ? AND user_id = ?').get(voiceRowId, userId);
  if (!v) throw fail(404, 'Essa voz não existe mais. Escolha outra no bloco.');
  const clean = speakable(text).slice(0, 5000);
  if (!clean) throw fail(400, 'Escreva o texto do áudio.');
  requireFeature(userId, v.kind === 'ai' ? 'ai_voice' : 'voice_clone');
  const mm = v.provider === 'minimax';
  const zv = v.provider === 'zayedvoz';
  const hash = crypto.createHash('sha256').update(`${v.provider}|${v.voice_id}|${mm ? MM_MODEL : zv ? 'zayedvoz' : MODEL}|${clean}`).digest('hex');
  const hit = db.prepare('SELECT c.media_id FROM voice_cache c JOIN media m ON m.id = c.media_id WHERE c.hash = ? AND c.user_id = ?').get(hash, userId);
  if (hit) return hit.media_id; // texto repetido: reaproveita o áudio sem gastar tokens
  canSpend(userId, clean.length, 'a voz com IA');
  let buf;
  if (mm) buf = await mmSpeak(v.voice_id, clean);
  else if (zv) buf = await zvSpeak(v.voice_id, clean);
  else {
    const r = await eleven(userId, `/text-to-speech/${encodeURIComponent(v.voice_id)}?output_format=mp3_44100_128`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
      body: JSON.stringify({ text: clean, model_id: MODEL, voice_settings: { stability: 0.5, similarity_boost: 0.8 } }),
    });
    buf = Buffer.from(await r.arrayBuffer());
  }
  const file = `${userId}-${crypto.randomBytes(10).toString('hex')}.mp3`;
  fs.writeFileSync(path.join(MEDIA_DIR, file), buf);
  const { lastInsertRowid } = db
    .prepare('INSERT INTO media (user_id, file, original_name, mime, size, hidden) VALUES (?, ?, ?, ?, ?, 1)')
    .run(userId, file, `voz-${v.name}.mp3`.replace(/[\\/:*?"<>|]+/g, '_'), 'audio/mpeg', buf.length);
  db.prepare('INSERT OR REPLACE INTO voice_cache (hash, user_id, media_id) VALUES (?, ?, ?)').run(hash, userId, Number(lastInsertRowid));
  spendTokens(userId, clean.length, 'tts', `Áudio com a voz ${v.name} (${clean.length} caracteres)`);
  logUsage(userId, v.provider === 'minimax' || zv ? v.provider : 'eleven', 'tts', clean.length, clean.length);
  return Number(lastInsertRowid);
}

// ---------- saldo nos serviços e avisos para o administrador ----------
let balance = { at: 0, eleven: null, minimax: null };
/** Saldo da MiniMax = valor informado na última recarga menos o custo registrado desde então. */
function minimaxBalance(p = platform()) {
  if (!p.minimax_balance_at) return null;
  const used = db.prepare("SELECT COALESCE(SUM(cost), 0) AS c FROM voice_usage WHERE provider = 'minimax' AND created_at >= ?").get(p.minimax_balance_at).c;
  return { informed: p.minimax_balance, informed_at: p.minimax_balance_at, used, left: Math.round((p.minimax_balance - used) * 100) / 100 };
}
/** Caracteres que ainda restam no plano da ElevenLabs (a própria ElevenLabs informa). */
async function refreshBalance(force = false) {
  if (!force && Date.now() - balance.at < 10 * 60000) return balance;
  let el = null;
  if (FAKE()) el = { used: 12000, limit: 100000, reset_at: null, fake: true };
  else if (keyOf()) {
    try {
      const r = await eleven(0, '/user/subscription');
      const j = await r.json();
      el = { used: j.character_count || 0, limit: j.character_limit || 0, reset_at: j.next_character_count_reset_unix ? new Date(j.next_character_count_reset_unix * 1000).toISOString() : null, tier: j.tier || '' };
    } catch (e) {
      el = { error: e.message };
    }
  }
  balance = { at: Date.now(), eleven: el, minimax: minimaxBalance() };
  return balance;
}
/** Avisos de saldo baixo (aparecem só para o administrador da plataforma). */
export function voiceBalanceAlerts() {
  refreshBalance().catch(() => {});
  const p = platform();
  const out = [];
  const el = balance.eleven;
  if (el?.limit && !el.fake) {
    const left = el.limit - el.used;
    if (left <= (el.limit * p.eleven_low_pct) / 100) out.push({ id: `eleven-low-${Math.floor(left / 1000)}`, level: 'warn', action: 'Ver saldo', href: '/app/admin?aba=voz',
      text: `Restam ${left.toLocaleString('pt-BR')} caracteres no seu plano da ElevenLabs. Quando acabar, as vozes com IA dos clientes param. Aumente o plano lá ou espere a renovação.` });
  }
  const mm = minimaxBalance(p);
  if (mm && (mmKeyOf() || MM_FAKE()) && mm.left <= p.minimax_low) out.push({ id: `minimax-low-${Math.floor(mm.left)}`, level: 'warn', action: 'Ver saldo', href: '/app/admin?aba=voz',
    text: `O saldo estimado da MiniMax está em R$ ${mm.left.toFixed(2).replace('.', ',')}. Recarregue lá para as vozes clonadas não pararem.` });
  return out;
}

export const voiceRouter = Router();
const superOnly = (req, res, next) =>
  isSuper(req.user) && req.member.id === req.user.id ? next() : res.status(403).json({ error: 'Só o administrador da plataforma pode fazer isso.' });

// Relatório de custo e lucro da voz, por mês (só o administrador da plataforma).
voiceRouter.get('/admin/voice-report', superOnly, wrap(async (req, res) => {
  const p = platform();
  const months = db.prepare(`SELECT strftime('%Y-%m', created_at) AS month, provider, kind, COUNT(*) AS uses, SUM(units) AS units, SUM(tokens) AS tokens, SUM(cost) AS cost
    FROM voice_usage WHERE created_at >= date('now', 'start of month', '-5 months') GROUP BY month, provider, kind ORDER BY month DESC`).all();
  const packs = db.prepare(`SELECT strftime('%Y-%m', paid_at) AS month, SUM(amount_cents) AS cents, COUNT(*) AS n FROM payments
    WHERE status = 'paid' AND kind = 'pack' AND paid_at >= date('now', 'start of month', '-5 months') GROUP BY month`).all();
  const tp = tokenPrice(p);
  const byMonth = {};
  for (const r of months) {
    const m = (byMonth[r.month] ||= { month: r.month, eleven_chars: 0, minimax_chars: 0, zayedvoz_chars: 0, clones: 0, stt_seconds: 0, tokens: 0, cost: 0, packs_cents: 0, packs: 0 });
    if (r.kind === 'clone') m.clones += r.uses;
    else if (r.kind === 'stt') m.stt_seconds += r.units; // transcrição: segundos de áudio
    else m[r.provider === 'minimax' ? 'minimax_chars' : r.provider === 'zayedvoz' ? 'zayedvoz_chars' : 'eleven_chars'] += r.units;
    m.tokens += r.tokens;
    m.cost += r.cost;
  }
  for (const r of packs) Object.assign((byMonth[r.month] ||= { month: r.month, eleven_chars: 0, minimax_chars: 0, zayedvoz_chars: 0, clones: 0, tokens: 0, cost: 0, packs_cents: 0, packs: 0 }), { packs_cents: r.cents, packs: r.n });
  const rows = Object.values(byMonth).sort((a, b) => b.month.localeCompare(a.month)).map((m) => {
    const charged = m.tokens * tp; // valor dos tokens gastos, pelo preço com margem
    return { ...m, cost: Math.round(m.cost * 100) / 100, charged: Math.round(charged * 100) / 100, profit: Math.round((charged - m.cost) * 100) / 100 };
  });
  const b = await refreshBalance(req.query.refresh === '1');
  res.json({
    token_price: tp,
    costs_set: !!tp,
    months: rows,
    eleven: b.eleven,
    eleven_on: !!keyOf() || FAKE(),
    minimax: minimaxBalance(p),
    minimax_on: !!mmKeyOf(),
  });
}));

const voiceOut = (v) => ({ id: v.id, name: v.name, samples: v.samples, created_at: v.created_at, provider: v.provider || 'eleven', provider_name: PROVIDER_NAME[v.provider] || 'ElevenLabs', kind: v.kind || 'clone', ref: v.kind === 'ai' ? v.voice_id : undefined });

// ---------- galeria de vozes prontas (ElevenLabs) ----------
let library = { at: 0, list: [] };
const FAKE_LIBRARY = [
  { voice_id: 'fake-ana', name: 'Ana', labels: { gender: 'female', accent: 'brazilian', age: 'young', use_case: 'conversational' } },
  { voice_id: 'fake-bruno', name: 'Bruno', labels: { gender: 'male', accent: 'brazilian', age: 'middle aged', use_case: 'narration' } },
  { voice_id: 'fake-clara', name: 'Clara', labels: { gender: 'female', accent: 'american', age: 'middle aged', use_case: 'social media' } },
];
async function voiceLibrary() {
  if (FAKE()) return FAKE_LIBRARY.map((v) => ({ id: v.voice_id, name: v.name, labels: v.labels, preview_url: null }));
  if (Date.now() - library.at < 3600000 && library.list.length) return library.list;
  const r = await eleven(0, '/voices');
  const j = await r.json();
  library = {
    at: Date.now(),
    list: (j.voices || []).filter((v) => v.category !== 'cloned').map((v) => ({ id: v.voice_id, name: v.name, labels: v.labels || {}, preview_url: v.preview_url || null })),
  };
  return library.list;
}

voiceRouter.get('/voices', (req, res) => {
  zvWarm(); // enquanto a pessoa olha a tela, o motor já liga para o "Ouvir" e o "Gerar áudio"
  const key = keyOf();
  const sup = isSuper(req.user) && req.member.id === req.user.id;
  const cp = cloneProvider();
  res.json({
    configured: providerReady(cp) || providerReady('eleven'),
    ai_ready: providerReady('eleven'),
    clone_ready: providerReady(cp),
    clone_provider: cp,
    clone_provider_name: PROVIDER_NAME[cp],
    eleven_on: !!key,
    minimax_on: !!mmKeyOf(),
    minimax_hint: sup && mmKeyOf() ? `••••${mmKeyOf().slice(-4)}` : '',
    zayedvoz_on: zvOn(),
    zayedvoz_hint: sup && zvKeyOf() ? `${zvUrlOf().replace(/^https?:\/\//, '')} · ••••${zvKeyOf().slice(-4)}` : '',
    fake: cp === 'zayedvoz' ? ZV_FAKE() : cp === 'minimax' ? MM_FAKE() : FAKE(),
    super: sup,
    from_env: !platform().eleven_key && !!process.env.ELEVENLABS_API_KEY,
    key_hint: sup && key ? `••••${key.slice(-4)}` : '',
    clone_cost: platform().clone_cost,
    max_voices: limitsOf(req.user.id).voices,
    voices: db.prepare('SELECT * FROM voices WHERE user_id = ? ORDER BY id DESC').all(req.user.id).map(voiceOut),
  });
});


voiceRouter.put('/voices/key', superOnly, wrap(async (req, res) => {
  const key = String(req.body?.api_key || '').trim();
  if (req.body?.provider === 'zayedvoz') {
    let url = String(req.body?.url || '').trim().replace(/#.*$/, '').replace(/\/+$/, '');
    if (!/^https?:\/\/\S+$/.test(url)) throw fail(400, 'Cole o endereço do Zayed Voz (começa com https://).');
    if (!key.startsWith('zv_')) throw fail(400, 'Cole a chave de API do Zayed Voz (começa com zv_). Ela é criada em Zayed Voz › Minha conta.');
    // Confere se a chave funciona. Se o endereço for o da página e ela usar uma ponte PHP, usa a ponte.
    const ask = async (u) => {
      const r = await zayedvoz('/api/auth/me', {}, u, key);
      try { return await r.json(); } catch { return null; }
    };
    let me = await ask(url);
    if (!me?.id) {
      const bridge = !url.includes('?p=') && (await zvFindBridge(url));
      if (bridge) { url = bridge; me = await ask(url); }
    }
    if (!me?.id) throw fail(400, 'Esse endereço não respondeu como o Zayed Voz. Cole o endereço onde o Zayed Voz abre (ex.: https://seusite.com/zayed-voz).');
    db.prepare("INSERT OR REPLACE INTO platform (key, value) VALUES ('zayedvoz_url', ?)").run(url);
    db.prepare("INSERT OR REPLACE INTO platform (key, value) VALUES ('zayedvoz_key', ?)").run(key);
    return res.json({ ok: true, unlimited: !!me.unlimited, account: me.name || '' });
  }
  if (req.body?.provider === 'minimax') {
    if (key.length < 20) throw fail(400, 'Cole a chave da API da MiniMax (em minimax.io › Account › API Keys).');
    await minimax('/files/list?purpose=voice_clone', undefined, key).catch((e) => {
      if (/chave/.test(e.message)) throw e; // só barra se a chave for recusada
    });
    db.prepare("INSERT OR REPLACE INTO platform (key, value) VALUES ('minimax_key', ?)").run(key);
    return res.json({ ok: true });
  }
  if (key.length < 20) throw fail(400, 'Cole a chave da API da ElevenLabs (começa com sk_).');
  await eleven(req.user.id, '/user', {}, key); // confere se a chave funciona
  db.prepare("INSERT OR REPLACE INTO platform (key, value) VALUES ('eleven_key', ?)").run(key);
  res.json({ ok: true });
}));

// Saldo da conta da plataforma no Zayed Voz (é dela que saem os áudios e as clonagens dos clientes daqui).
async function zvBalance() {
  const j = await (await zayedvoz('/api/billing')).json();
  return { unlimited: !!j.state?.unlimited, tokens: Number(j.state?.tokens) || 0 };
}
voiceRouter.get('/voices/zv-balance', superOnly, wrap(async (req, res) => {
  if (!zvUrlOf() || !zvKeyOf()) return res.json({ on: false });
  res.json({ on: true, coupon_on: !!platform().zayedvoz_coupon, ...(await zvBalance()) });
}));
// Cupom do dono no Zayed Voz: libera tokens de graça na conta da plataforma lá. Salvo, ele também completa o saldo
// sozinho quando acaba e puxa os tokens dos pacotes vendidos aqui.
voiceRouter.put('/voices/zv-coupon', superOnly, wrap(async (req, res) => {
  const code = String(req.body?.code || '').trim();
  if (!code && req.body?.save) {
    db.prepare("DELETE FROM platform WHERE key = 'zayedvoz_coupon'").run();
    return res.json({ ok: true, coupon_on: false });
  }
  if (!zvUrlOf() || !zvKeyOf()) throw fail(409, 'Ligue o Zayed Voz primeiro.');
  const use = code || platform().zayedvoz_coupon;
  if (!use) throw fail(400, 'Digite o cupom criado em Zayed Voz › Administração › Cupons.');
  const tokens = Math.trunc(Number(req.body?.tokens) || 0);
  if (tokens < 1 || tokens > 100_000_000) throw fail(400, 'Escolha de 1 a 100.000.000 tokens.');
  await zayedvoz('/api/billing/coupon', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: use, tokens }) });
  if (code && req.body?.save) db.prepare("INSERT OR REPLACE INTO platform (key, value) VALUES ('zayedvoz_coupon', ?)").run(code);
  res.json({ ok: true, coupon_on: !!platform().zayedvoz_coupon, ...(await zvBalance()) });
}));

voiceRouter.delete('/voices/key', superOnly, (req, res) => {
  if (req.query.provider === 'zayedvoz') {
    db.prepare("DELETE FROM platform WHERE key IN ('zayedvoz_url', 'zayedvoz_key')").run();
    return res.json({ ok: true });
  }
  if (req.query.provider === 'minimax') {
    db.prepare("DELETE FROM platform WHERE key IN ('minimax_key', 'clone_provider')").run();
    return res.json({ ok: true });
  }
  db.prepare("DELETE FROM platform WHERE key = 'eleven_key'").run();
  res.json({ ok: true });
});

// Clonar: as gravações já foram enviadas para a biblioteca (escondidas); aqui só mandamos para a ElevenLabs.
voiceRouter.post('/voices', adminOnly, wrap(async (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 60);
  if (!name) throw fail(400, 'Dê um nome para a voz.');
  const ids = Array.isArray(req.body?.media_ids) ? req.body.media_ids.map(Number).slice(0, 10) : [];
  if (!ids.length) throw fail(400, 'Escolha de 1 a 10 gravações.');
  const files = ids.map((id) => db.prepare('SELECT * FROM media WHERE id = ? AND user_id = ?').get(id, req.user.id)).filter(Boolean);
  if (files.some((m) => !m.mime.startsWith('audio/') && !m.mime.startsWith('video/'))) throw fail(400, 'Só gravações de áudio (ou vídeo com fala).');
  if (files.some((m) => m.size > 11 * 1024 * 1024)) throw fail(400, 'Cada gravação pode ter no máximo 11 MB.');
  if (files.reduce((a, m) => a + m.size, 0) > 55 * 1024 * 1024) throw fail(400, 'As gravações somam mais de 55 MB.');
  requireFeature(req.user.id, 'voice_clone');
  const maxVoices = limitsOf(req.user.id).voices;
  const have = db.prepare("SELECT COUNT(*) AS n FROM voices WHERE user_id = ? AND kind = 'clone'").get(req.user.id).n;
  if (have >= maxVoices) throw fail(402, maxVoices ? `Seu plano permite ${maxVoices} ${maxVoices === 1 ? 'voz' : 'vozes'}. Apague uma ou mude de plano.` : 'Seu plano não inclui voz com IA. Mude de plano em Configurações › Assinatura.');
  const cost = platform().clone_cost;
  canSpend(req.user.id, cost, 'a clonagem de voz');
  const provider = cloneProvider();
  let voice_id;
  if (provider === 'zayedvoz') voice_id = await zvClone(req.user.id, name, files);
  else if (provider === 'minimax') voice_id = await mmClone(req.user.id, files);
  else {
    const form = new FormData();
    form.append('name', name);
    form.append('description', 'Clonada pelo Zayed AI');
    for (const m of files) form.append('files', new Blob([fs.readFileSync(path.join(MEDIA_DIR, m.file))], { type: m.mime }), m.original_name);
    const r = await eleven(req.user.id, '/voices/add', { method: 'POST', body: form });
    ({ voice_id } = await r.json());
  }
  spendTokens(req.user.id, cost, 'clone', `Voz clonada: ${name} (${PROVIDER_NAME[provider]})`);
  logUsage(req.user.id, provider, 'clone', 1, cost);
  const { lastInsertRowid } = db.prepare('INSERT INTO voices (user_id, name, voice_id, samples, provider) VALUES (?, ?, ?, ?, ?)').run(req.user.id, name, voice_id, provider === 'eleven' ? files.length : 1, provider);
  // As gravações não são mais necessárias aqui.
  for (const m of files) {
    db.prepare('DELETE FROM media WHERE id = ? AND hidden = 1').run(m.id);
    fs.rm(path.join(MEDIA_DIR, m.file), () => {});
  }
  res.status(201).json(voiceOut(db.prepare('SELECT * FROM voices WHERE id = ?').get(lastInsertRowid)));
}));

// Vozes prontas: a galeria da ElevenLabs e adicionar uma delas à conta (não gasta tokens; só o áudio gerado gasta).
voiceRouter.get('/voices/library', wrap(async (req, res) => {
  if (!providerReady('eleven')) throw fail(409, 'As vozes com IA ainda não foram ativadas nesta plataforma. Fale com o suporte.');
  res.json(await voiceLibrary());
}));
voiceRouter.post('/voices/library', adminOnly, wrap(async (req, res) => {
  requireFeature(req.user.id, 'ai_voice');
  if (!limitsOf(req.user.id).voice) throw fail(402, 'Seu plano não inclui voz com IA. Mude de plano em Configurações › Assinatura.');
  const ref = String(req.body?.voice_id || '');
  const v = (await voiceLibrary()).find((x) => x.id === ref);
  if (!v) throw fail(404, 'Essa voz não está mais na galeria.');
  const had = db.prepare("SELECT * FROM voices WHERE user_id = ? AND kind = 'ai' AND voice_id = ?").get(req.user.id, ref);
  if (had) return res.json(voiceOut(had));
  const name = String(req.body?.name || v.name).trim().slice(0, 60) || v.name;
  const { lastInsertRowid } = db.prepare("INSERT INTO voices (user_id, name, voice_id, samples, provider, kind) VALUES (?, ?, ?, 0, 'eleven', 'ai')").run(req.user.id, name, ref);
  res.status(201).json(voiceOut(db.prepare('SELECT * FROM voices WHERE id = ?').get(lastInsertRowid)));
}));

voiceRouter.patch('/voices/:id', adminOnly, wrap(async (req, res) => {
  const v = db.prepare('SELECT * FROM voices WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!v) throw fail(404, 'Voz não encontrada.');
  const name = String(req.body?.name || '').trim().slice(0, 60);
  if (!name) throw fail(400, 'Dê um nome para a voz.');
  db.prepare('UPDATE voices SET name = ? WHERE id = ?').run(name, v.id);
  res.json(voiceOut({ ...v, name }));
}));

voiceRouter.delete('/voices/:id', adminOnly, wrap(async (req, res) => {
  const v = db.prepare('SELECT * FROM voices WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!v) throw fail(404, 'Voz não encontrada.');
  if (v.kind === 'ai') {
    // Voz pronta: só sai da lista da conta (a voz continua na galeria da ElevenLabs).
  } else if (v.provider === 'zayedvoz') {
    if (!ZV_FAKE()) await zayedvoz(`/api/voices/${encodeURIComponent(v.voice_id)}`, { method: 'DELETE' }).catch((e) => console.warn('[voz] Zayed Voz: não apaguei a voz lá:', e.message));
  } else if (v.provider === 'minimax') {
    if (!MM_FAKE()) await minimax('/delete_voice', { voice_type: 'voice_cloning', voice_id: v.voice_id }).catch((e) => console.warn('[voz] MiniMax: não apaguei a voz lá:', e.message));
  } else {
    await eleven(req.user.id, `/voices/${encodeURIComponent(v.voice_id)}`, { method: 'DELETE' }).catch((e) => {
      if (e.status !== 400) throw e; // já apagada lá: segue
    });
  }
  db.prepare('DELETE FROM voices WHERE id = ?').run(v.id);
  res.json({ ok: true });
}));

// Pedidos do navegador passam pela ponte PHP e pela Cloudflare, que cortam esperas longas (motor ligando, texto grande).
// O áudio é gerado em segundo plano; cada pedido espera no máximo WAIT_MS e devolve 202 se ainda não ficou pronto,
// e a tela pergunta de novo (o mesmo texto cai no mesmo trabalho, sem gerar duas vezes).
const WAIT_MS = 15000;
const jobs = new Map();
async function synthesizeWait(userId, voiceId, text) {
  const k = `${userId}|${voiceId}|${text}`;
  let p = jobs.get(k);
  if (!p) {
    p = synthesize(userId, voiceId, text);
    jobs.set(k, p);
    // pronto: guarda 2 min para quem ainda vai perguntar; erro: some logo para o próximo clique tentar de novo
    p.then(() => setTimeout(() => jobs.delete(k), 120000), () => setTimeout(() => jobs.delete(k), 15000));
  }
  return Promise.race([p, new Promise((r) => setTimeout(r, WAIT_MS, null))]);
}

/** Gera o áudio de um texto para mandar no chat (a equipe também pode). Devolve o id do arquivo (ou pending). */
voiceRouter.post('/voices/:id/say', wrap(async (req, res) => {
  const mediaId = await synthesizeWait(req.user.id, Number(req.params.id), String(req.body?.text || '').slice(0, 1000));
  if (!mediaId) return res.status(202).json({ pending: true });
  res.json({ media_id: mediaId });
}));

/** Ouvir um exemplo: gera o áudio e devolve o MP3. */
voiceRouter.post('/voices/:id/preview', adminOnly, wrap(async (req, res) => {
  const mediaId = await synthesizeWait(req.user.id, Number(req.params.id), String(req.body?.text || 'Olá! Tudo bem? Esta é uma amostra da minha voz no Zayed AI.').slice(0, 5000));
  if (!mediaId) return res.status(202).json({ pending: true });
  const m = db.prepare('SELECT * FROM media WHERE id = ?').get(mediaId);
  res.set('Content-Type', 'audio/mpeg');
  res.sendFile(path.join(MEDIA_DIR, m.file));
}));

// ---------- transcrever áudio do chat (ElevenLabs Scribe, com a chave da plataforma) ----------
// Cobra em tokens por minuto de áudio (o dono da plataforma não gasta). O texto fica guardado na mensagem:
// abrir de novo não cobra outra vez.
const STT_TOKENS_MIN = Math.max(1, Number(process.env.STT_TOKENS_MIN) || 60);
const STT_COST_HOUR = Number(process.env.STT_COST_HOUR_BRL) || 2.4; // custo real aproximado (R$ por hora de áudio)
const sttTokens = (seconds) => Math.max(10, Math.ceil((seconds / 60) * STT_TOKENS_MIN));

export async function transcribeMessage(userId, contactId, messageId) {
  const m = db.prepare('SELECT * FROM messages WHERE id = ? AND contact_id = ? AND user_id = ?').get(messageId, contactId, userId);
  if (!m) throw fail(404, 'Mensagem não encontrada.');
  if (m.transcript) return { transcript: m.transcript, tokens: 0 };
  const md = m.media_id && db.prepare('SELECT * FROM media WHERE id = ? AND user_id = ?').get(m.media_id, userId);
  if (!md || !String(md.mime).startsWith('audio/')) throw fail(400, 'Esta mensagem não é um áudio.');
  const { text, tokens } = await transcribeMedia(userId, md);
  db.prepare('UPDATE messages SET transcript = ? WHERE id = ?').run(text.slice(0, 8000), m.id);
  return { transcript: text, tokens };
}

/** Transcreve um áudio guardado (media) e cobra os tokens de voz. Devolve { text, seconds, tokens }. */
export async function transcribeMedia(userId, md) {
  if (!md || !String(md.mime).startsWith('audio/')) throw fail(400, 'Isto não é um áudio.');
  const file = path.join(MEDIA_DIR, md.file);
  if (!fs.existsSync(file)) throw fail(404, 'O arquivo deste áudio não está mais no servidor.');
  // Estimativa antes (áudio do WhatsApp ≈ 2 KB por segundo) para não começar sem saldo.
  canSpend(userId, sttTokens(md.size / 2000), 'a transcrição de áudio', { needVoice: false });
  let text;
  let seconds;
  if (localStt()) {
    text = await transcribeLocal(fs.readFileSync(file), md.mime);
    seconds = Math.max(1, Math.round(md.size / 2000));
  } else if (zvOn()) {
    // Zayed Voz ligado: transcreve no nosso motor (Whisper), sem ElevenLabs.
    if (ZV_FAKE()) text = 'Transcrição de teste: olá, eu queria saber se o produto funciona mesmo e quanto tempo demora para chegar.';
    else {
      zvWarm();
      // Motor desligado leva ~100 s para ligar e a Cloudflare corta em 100 s: tenta de novo (o motor já estará ligado).
      let j;
      for (let i = 1; ; i++) {
        try {
          j = await (await zayedvoz('/api/stt?language=pt', { method: 'POST', headers: { 'Content-Type': md.mime }, body: fs.readFileSync(file) })).json();
          break;
        } catch (e) {
          if (i >= 4 || e.status === 400) throw e;
          console.warn(`[voz] transcrição falhou (tentativa ${i}), tentando de novo:`, e.message);
          await new Promise((ok) => setTimeout(ok, 15000));
        }
      }
      text = String(j.text || '').trim();
      seconds = Math.round(Number(j.seconds) || 0);
    }
    seconds = Math.max(1, seconds || Math.round(md.size / 2000));
  } else if (FAKE()) {
    text = 'Transcrição de teste: olá, eu queria saber se o produto funciona mesmo e quanto tempo demora para chegar.';
    seconds = Math.max(3, Math.round(md.size / 2000));
  } else {
    const form = new FormData();
    form.append('model_id', 'scribe_v1');
    form.append('language_code', 'por');
    form.append('tag_audio_events', 'false');
    form.append('file', new Blob([fs.readFileSync(file)], { type: md.mime }), md.original_name || 'audio.ogg');
    const r = await eleven(userId, '/speech-to-text', { method: 'POST', body: form });
    const j = await r.json().catch(() => ({}));
    text = String(j.text || '').trim();
    const words = Array.isArray(j.words) ? j.words : [];
    seconds = Math.max(1, Math.round(words.length ? Number(words[words.length - 1].end) || 0 : md.size / 2000));
  }
  if (!text) text = '(áudio sem fala)';
  const tokens = sttTokens(seconds);
  spendTokens(userId, tokens, 'stt', `Transcrição de áudio (${seconds} s)`, { needVoice: false });
  const charged = billingState(userId)?.unlimited ? 0 : tokens;
  db.prepare('INSERT INTO voice_usage (user_id, provider, kind, units, tokens, cost) VALUES (?, ?, ?, ?, ?, ?)')
    .run(userId, 'eleven', 'stt', seconds, charged, localStt() ? 0 : (seconds / 3600) * STT_COST_HOUR);
  return { text, seconds, tokens: charged };
}

voiceRouter.post('/chats/:cid/messages/:mid/transcribe', wrap(async (req, res) => {
  const c = db.prepare('SELECT id, assigned_to FROM contacts WHERE id = ? AND user_id = ?').get(req.params.cid, req.user.id);
  if (!c) throw fail(404, 'Conversa não encontrada.');
  res.json(await transcribeMessage(req.user.id, c.id, Number(req.params.mid)));
}));
