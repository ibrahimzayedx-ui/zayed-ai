// Conexão com o WhatsApp via WPPConnect (lendo o QR Code). Uma conta pode ter vários números.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { db, DATA_DIR } from './db.js';
import { publish } from './events.js';
import { limitsOf } from './billing.js';
import { upsertWaContact, receive, saveIncomingMedia, applyAck, applyRemoteChange } from './chat.js';
import { cloudClient, cloudPublic, checkCloud, windowOf } from './waCloud.js';
import { recordAdReferral } from './metaAds.js';
import { uazPublic, ensureInstance, setWebhook, uazState, uazConnect, uazLogout, uazDelete, uazClient, onUazConnection } from './waUazapi.js';

// WA_FAKE=1: modo de desenvolvimento sem WhatsApp de verdade. Os envios só são registrados e as
// confirmações (entregue, lida) chegam sozinhas. Serve para testar o chat sem mandar nada a ninguém.
export const FAKE = process.env.WA_FAKE === '1';

/**
 * Deixa o QR do WhatsApp mais fácil de ler: preto puro no branco (o original vem esverdeado)
 * e com margem branca em volta. Se não der (sharp ausente), usa a imagem original.
 */
let sharpLib;
async function crispQr(dataUrl) {
  try {
    if (sharpLib === undefined) sharpLib = (await import('sharp').catch(() => null))?.default || null;
    if (!sharpLib) return dataUrl;
    const buf = Buffer.from(String(dataUrl).split(',')[1] || '', 'base64');
    const out = await sharpLib(buf).flatten({ background: '#ffffff' }).greyscale().threshold(150)
      .extend({ top: 24, bottom: 24, left: 24, right: 24, background: '#ffffff' }).png().toBuffer();
    return `data:image/png;base64,${out.toString('base64')}`;
  } catch {
    return dataUrl;
  }
}

const sessions = new Map(); // connectionId -> { client, browser, status, qr, phone, error, attempt }

// O perfil do navegador do WhatsApp Web cria caminhos internos muito longos. No Windows, se a
// pasta do projeto já for longa, passa do limite de 260 caracteres e o WhatsApp mostra "erro de
// banco de dados". Nesse caso o perfil fica numa pasta curta na pasta do usuário.
const WA_DIR = path.resolve(
  process.env.WA_DATA_DIR ||
    (process.platform === 'win32' && DATA_DIR.length > 60 ? path.join(os.homedir(), '.zayed-ai') : DATA_DIR)
);

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];

// Tipos de mensagem que são avisos do próprio WhatsApp, não algo que o cliente escreveu.
const IGNORED_TYPES = new Set(['e2e_notification', 'notification_template', 'notification', 'gp2', 'protocol', 'call_log', 'ciphertext', 'broadcast_notification', 'newsletter_notification']);

function chromePath() {
  return CHROME_CANDIDATES.find((p) => p && fs.existsSync(p));
}

// Sem Chrome instalado no servidor, o sistema baixa sozinho uma cópia (Chrome for Testing, ~170 MB, só na 1ª vez)
// para a pasta do Zayed AI. Assim basta atualizar pelo GitHub, sem precisar instalar nada à mão.
const CHROME_DIR = path.join(WA_DIR, 'chrome');
let chromeDownload = null;
async function ensureChrome() {
  const found = chromePath();
  if (found) return found;
  if (!chromeDownload) {
    chromeDownload = (async () => {
      const b = await import('@puppeteer/browsers');
      const platform = b.detectBrowserPlatform();
      if (!platform) throw new Error('Este servidor não é compatível com o download automático do Chrome.');
      let buildId;
      try {
        const { createRequire } = await import('node:module');
        buildId = createRequire(import.meta.url)('puppeteer-core/lib/puppeteer/revisions.js').PUPPETEER_REVISIONS.chrome;
      } catch {
        buildId = await b.resolveBuildId(b.Browser.CHROME, platform, 'stable');
      }
      const installed = await b.getInstalledBrowsers({ cacheDir: CHROME_DIR }).catch(() => []);
      const have = installed.find((i) => i.browser === b.Browser.CHROME && fs.existsSync(i.executablePath));
      if (have) return have.executablePath;
      console.log(`[whatsapp] baixando o Chrome ${buildId} para ${CHROME_DIR}…`);
      const got = await b.install({ browser: b.Browser.CHROME, buildId, cacheDir: CHROME_DIR, platform });
      console.log('[whatsapp] Chrome pronto:', got.executablePath);
      return got.executablePath;
    })().catch((err) => {
      chromeDownload = null; // deixa tentar de novo
      throw err;
    });
  }
  return chromeDownload;
}

// Mensagem clara quando o Chrome não abre por falta de bibliotecas do sistema (VPS "pelada").
const LIBS_HINT = 'O Chrome não abriu porque faltam bibliotecas no servidor. Peça para rodar uma vez: sudo apt-get install -y libnss3 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libgbm1 libasound2 libpango-1.0-0 libcairo2 fonts-liberation';
const launchError = (err) => (/shared librar|error while loading|libnss|libatk|libgbm/i.test(String(err?.message || err)) ? LIBS_HINT : 'Falha ao iniciar o WhatsApp. Tente novamente.');

export const MAX_CONNECTIONS = Number(process.env.MAX_CONNECTIONS) || 10;

function state(cid) {
  if (!sessions.has(cid)) sessions.set(cid, { client: null, status: 'disconnected', qr: null, phone: null });
  return sessions.get(cid);
}

const connRow = (cid) => db.prepare('SELECT * FROM connections WHERE id = ?').get(cid);

/** Números da conta (no modo de teste, garante um número "conectado" de mentira). */
export function listConnections(userId) {
  let rows = db.prepare('SELECT * FROM connections WHERE user_id = ? ORDER BY id').all(userId);
  if (FAKE && !rows.length) {
    createConnection(userId, 'Principal');
    rows = db.prepare('SELECT * FROM connections WHERE user_id = ? ORDER BY id').all(userId);
  }
  return rows.map(connStatus);
}

function connStatus(row) {
  const extra = { kind: row.kind || 'qr', cloud: cloudPublic(row), uazapi: uazPublic(row), color: row.color || null, paused: !!row.paused, default_flow_id: row.default_flow_id || null, created_at: row.created_at, connected_at: row.connected_at || row.created_at };
  if (FAKE) return { id: row.id, name: row.name, status: 'connected', qr: null, phone: row.phone || `55000000000${row.id}`, error: null, fake: true, ...extra };
  const s = state(row.id);
  return { id: row.id, name: row.name, status: s.status, qr: s.status === 'qr' ? s.qr : null, paircode: s.status === 'qr' ? s.paircode || null : null, phone: s.phone || row.phone || null, error: s.error || null, note: s.status === 'starting' ? s.note || null : null, ...extra };
}

/** Números que a conta pode ter: o do plano, sem passar do limite do servidor. */
export function maxConnections(userId) {
  return Math.min(MAX_CONNECTIONS, limitsOf(userId).connections);
}

export function createConnection(userId, name, kind = 'qr') {
  // O limite do plano vale para a conta toda: soma os números da conta principal e de todos os produtos dela.
  const main = db.prepare('SELECT parent_id FROM users WHERE id = ?').get(userId)?.parent_id || userId;
  const n = db.prepare('SELECT COUNT(*) AS n FROM connections WHERE user_id IN (SELECT id FROM users WHERE id = ? OR parent_id = ?)').get(main, main).n;
  const max = maxConnections(userId);
  if (n >= max) {
    throw Object.assign(new Error(max < MAX_CONNECTIONS ? `Seu plano permite ${max} ${max === 1 ? 'número' : 'números'}. Mude de plano em Configurações › Assinatura para conectar mais.` : `O limite é de ${max} números por conta.`), { status: 402 });
  }
  const key = `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const { lastInsertRowid } = db
    .prepare('INSERT INTO connections (user_id, name, session_key, kind) VALUES (?, ?, ?, ?)')
    .run(userId, String(name || '').trim().slice(0, 40) || (n ? `Número ${n + 1}` : 'Principal'), key, ['cloud', 'uazapi'].includes(kind) ? kind : 'qr');
  return Number(lastInsertRowid);
}

/** Situação geral: conectado se algum número estiver conectado. */
export function getStatus(userId) {
  const list = listConnections(userId);
  const order = ['connected', 'syncing', 'qr', 'starting', 'error', 'disconnected'];
  const best = list.slice().sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status))[0];
  return {
    status: best?.status || 'disconnected',
    qr: best?.qr || null,
    phone: best?.phone || null,
    error: best?.error || null,
    fake: FAKE || undefined,
    connected: list.filter((c) => c.status === 'connected').length,
    connections: list,
  };
}

function setStatus(cid, status, extra = {}) {
  const s = state(cid);
  const prev = s.status;
  const { manual, ...rest } = extra;
  Object.assign(s, { status, ...rest });
  // Quedas: saiu do ar sem ninguém desconectar; volta a contar quando reconecta.
  if (prev === 'connected' && status !== 'connected' && !manual && !s.manualStop) {
    db.prepare('INSERT INTO connection_drops (connection_id) VALUES (?)').run(cid);
  }
  if (status === 'connected' && prev !== 'connected') {
    db.prepare("UPDATE connection_drops SET up_at = datetime('now') WHERE connection_id = ? AND up_at IS NULL").run(cid);
    db.prepare("UPDATE connections SET connected_at = COALESCE(connected_at, datetime('now')) WHERE id = ?").run(cid);
  }
  if (status !== 'error') s.error = null;
  db.prepare(
    "UPDATE connections SET status = ?, phone = COALESCE(?, phone), updated_at = datetime('now') WHERE id = ?"
  ).run(status === 'qr' || status === 'starting' ? 'connecting' : status, s.phone, cid);
  const row = connRow(cid);
  if (row) publish(row.user_id, 'wa', getStatus(row.user_id));
}

export async function connect(cid, opts = {}) {
  const row = connRow(cid);
  if (!row) throw Object.assign(new Error('Número não encontrado.'), { status: 404 });
  if (FAKE) return connStatus(row);
  if (row.kind === 'cloud') return connectCloud(row);
  if (row.kind === 'uazapi') return connectUazapi(row, opts);
  const s = state(cid);
  if (s.client || ['starting', 'qr', 'syncing'].includes(s.status)) return connStatus(row);
  s.manualStop = false;
  const userId = row.user_id;

  let wpp;
  try {
    wpp = {
      create: (await import('@wppconnect-team/wppconnect')).default.create,
      // Lançador interno do WPPConnect (com as mesmas proteções anti-bloqueio dele). Abrimos o
      // navegador por conta própria só para conseguir fechá-lo se o usuário cancelar a conexão.
      initBrowser: (await import('@wppconnect-team/wppconnect/dist/controllers/browser.js')).initBrowser,
      defaults: (await import('@wppconnect-team/wppconnect/dist/config/create-config.js')).defaultOptions,
      logger: (await import('@wppconnect-team/wppconnect/dist/utils/logger.js')).defaultLogger,
    };
  } catch (err) {
    setStatus(cid, 'error', { error: `WPPConnect não pôde ser carregado: ${err.message}` });
    return connStatus(row);
  }

  let executablePath = chromePath();
  if (!executablePath) {
    // Primeira vez num servidor sem Chrome: baixa em segundo plano e conecta quando terminar.
    setStatus(cid, 'starting', { qr: null, error: null, note: 'Preparando o navegador do WhatsApp (só na primeira vez, pode levar alguns minutos)…' });
    ensureChrome()
      .then(() => {
        const st = state(cid);
        if (st.manualStop || st.client) return;
        st.status = 'disconnected';
        connect(cid);
      })
      .catch((err) => {
        console.error('[whatsapp] download do Chrome falhou:', err?.message || err);
        setStatus(cid, 'error', { error: `Não foi possível baixar o Chrome no servidor (${err?.message || err}). Instale o Google Chrome ou defina CHROME_PATH no .env.` });
      });
    return connStatus(row);
  }

  const sessionName = row.session_key;
  const profileDir = path.join(WA_DIR, 'wa-browser', sessionName);
  // Sem sessão salva (nunca conectou ou foi desconectado), começa com um perfil limpo:
  // um perfil antigo ou corrompido faz o WhatsApp Web mostrar erro em vez do QR Code.
  if (!row.phone) fs.rmSync(profileDir, { recursive: true, force: true });

  setStatus(cid, 'starting', { qr: null, note: null });
  // Cada tentativa tem um número; se o usuário cancelar, os retornos da tentativa antiga são ignorados.
  const attempt = (s.attempt = (s.attempt || 0) + 1);
  const stale = () => state(cid).attempt !== attempt;

  const options = {
    session: sessionName,
    headless: true,
    useChrome: false,
    autoClose: 0,
    logQR: false,
    updatesLog: false,
    disableWelcome: true,
    folderNameToken: path.join(WA_DIR, 'wa-tokens'),
    puppeteerOptions: { executablePath, userDataDir: profileDir },
    catchQR: async (base64Qr) => {
      if (stale()) return;
      const qr = await crispQr(base64Qr);
      if (stale()) return;
      if (state(cid).status !== 'connected') setStatus(cid, 'qr', { qr });
    },
    statusFind: (status) => {
      if (stale()) return;
      console.log(`[whatsapp] usuário ${userId}, número ${cid}: ${status}`);
      if (['isLogged', 'qrReadSuccess'].includes(status)) {
        if (state(cid).status !== 'connected') setStatus(cid, 'syncing', { qr: null });
      } else if (['browserClose', 'autocloseCalled', 'serverClose'].includes(status)) {
        cleanup(cid);
      } else if (status === 'disconnectedMobile' && state(cid).status === 'connected') {
        // O WPPConnect também emite isto ao abrir, antes do login; só vale depois de conectado.
        cleanup(cid);
      } else if (['qrReadError', 'qrReadFail'].includes(status)) {
        setStatus(cid, 'error', { error: 'Não foi possível ler o QR Code. Tente de novo.' });
      }
    },
  };

  (async () => {
    const browser = await wpp.initBrowser(sessionName, { ...wpp.defaults, ...options }, wpp.logger);
    if (stale()) return void browser.close().catch(() => {});
    state(cid).browser = browser;

    const client = await wpp.create({ ...options, browser }); // resolve só depois do login
    if (stale()) return void client.close().catch(() => {});
    state(cid).client = client;

    let phone = null;
    try {
      phone = String(await client.getWid()).replace(/@.*/, '');
    } catch {}
    setStatus(cid, 'connected', { qr: null, phone });

    client.onMessage(async (msg) => {
      if (msg.isGroupMsg || msg.fromMe || msg.from === 'status@broadcast' || msg.isStatus) return;
      // Canais do WhatsApp e avisos técnicos (criptografia, sistema) não são conversas.
      if (/@(newsletter|g\.us|broadcast)$/.test(String(msg.from)) || msg.isNewsletter) return;
      if (IGNORED_TYPES.has(msg.type)) return;
      try {
        const isMedia = msg.type !== 'chat' && (msg.isMedia || msg.isMMS || ['image', 'video', 'ptt', 'audio', 'document', 'sticker'].includes(msg.type));
        const label = tipoMidia(msg.type);
        const text = msg.type === 'chat' ? msg.body : `[${label}${msg.filename ? ': ' + msg.filename : ''}]${msg.caption ? `\n${msg.caption}` : ''}`;
        let mediaId = null;
        if (isMedia && (!msg.size || msg.size <= 16 * 1024 * 1024)) {
          try {
            const buf = await withTimeout(client.decryptFile(msg), 30000);
            if (buf?.length) mediaId = saveIncomingMedia(userId, buf, msg.mimetype, msg.filename || `${label}`);
          } catch (e) {
            console.warn('[whatsapp] não baixei o arquivo recebido:', e.message);
          }
        }
        // Endereços "@lid" escondem o telefone: busca o número real só para exibir.
        // As respostas continuam indo para o endereço original (msg.from).
        let phone = null;
        if (String(msg.from).endsWith('@lid')) {
          const entry = await withTimeout(client.getPnLidEntry(msg.from).catch(() => null), 5000);
          const pn = entry?.phoneNumber;
          phone = String(pn?.user || pn?._serialized || pn?.id || pn || '').replace(/@.*/, '').replace(/\D/g, '') || null;
        }
        const contact = upsertWaContact(userId, msg.from, msg.sender?.pushname || msg.notifyName, phone, cid);
        // Veio de um anúncio "clique para o WhatsApp": guarda qual anúncio (para o painel de tráfego).
        const ctwa = msg.ctwaContext || msg.referral || null;
        if (ctwa) recordAdReferral(userId, contact.id, ctwa.sourceId || ctwa.source_id || ctwa.adId, ctwa.title || ctwa.headline, ctwa.sourceUrl || ctwa.source_url);
        await receive(userId, contact, text, {
          mediaId,
          waMsgId: idOf(msg.id),
          quotedWaId: msg.quotedStanzaID || idOf(msg.quotedMsgId) || null,
        });
      } catch (e) {
        console.error('[whatsapp] receber:', e.message);
      }
    });

    // Status do contato (online, digitando, visto por último).
    client.onPresenceChanged((ev) => {
      try {
        if (ev?.isUser !== false && !ev?.isGroup) setPresence(userId, ev.id, ev.state, ev.t);
      } catch (e) {
        console.error('[whatsapp] status:', e.message);
      }
    });

    client.onAck((ack) => {
      try {
        applyAck(idOf(ack.id), ack.ack);
      } catch (e) {
        console.error('[whatsapp] confirmação:', e.message);
      }
    });
    client.onMessageEdit?.((data) => {
      try {
        if (!data?.msg?.fromMe) applyRemoteChange(data.id || idOf(data.msg?.id), { body: data.msg?.body });
      } catch {}
    });
    client.onRevokedMessage?.((data) => {
      try {
        applyRemoteChange(idOf(data.refId) || idOf(data.id), { deleted: true });
      } catch {}
    });

    client.onStateChange((st) => {
      // Desconectado pelo celular: encerra.
      if (!stale() && ['UNPAIRED', 'UNPAIRED_IDLE'].includes(String(st))) cleanup(cid);
    });
  })().catch((err) => {
    if (stale()) return;
    console.error('[whatsapp] falha ao iniciar:', err?.message || err);
    cleanup(cid);
    setStatus(cid, 'error', { error: launchError(err) });
  });

  return connStatus(row);
}

/** Número pela API oficial da Meta: confere o token e passa a enviar pela API (sem navegador). */
async function connectCloud(row) {
  const cid = row.id;
  const s = state(cid);
  s.manualStop = false;
  setStatus(cid, 'starting', { qr: null, note: 'Conferindo os dados na Meta…' });
  try {
    const phone = await checkCloud(row);
    s.client = cloudClient(connRow(cid));
    setStatus(cid, 'connected', { qr: null, phone });
  } catch (e) {
    s.client = null;
    setStatus(cid, 'error', { error: e.message });
  }
  return connStatus(connRow(cid));
}

// ---------- uazapi (QR code na nuvem) ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const QR_EXPIRED = 'O QR Code expirou. Clique em Conectar para gerar outro.';

/** Passa para a tela o que o uazapi disse: conectado, QR na tela ou ainda preparando. */
function applyUaz(cid, st) {
  const s = state(cid);
  if (st.status === 'connected') {
    s.client = uazClient(connRow(cid));
    if (s.status !== 'connected' || (st.phone && st.phone !== s.phone)) setStatus(cid, 'connected', { qr: null, paircode: null, phone: st.phone || s.phone });
  } else if (st.status === 'qr') {
    if (s.status !== 'qr' || s.qr !== st.qr || s.paircode !== st.paircode) setStatus(cid, 'qr', { qr: st.qr, paircode: st.paircode });
  } else if (s.status !== 'starting') setStatus(cid, 'starting', { qr: null, note: 'Gerando o QR Code…' });
}

/** Número pelo uazapi: cria a instância (se preciso), liga o webhook e mostra o QR até alguém ler. */
async function connectUazapi(row, { hookBase, phone } = {}) {
  const cid = row.id;
  const s = state(cid);
  if (['starting', 'qr'].includes(s.status) && s.uazPolling && !phone) return connStatus(row);
  // Já conectado: só confere o webhook (sem passar por "abrindo", que contaria como queda).
  if (s.status === 'connected' && s.client) {
    await setWebhook(row, hookBase).catch((e) => console.warn('[uazapi] webhook:', e.message));
    return connStatus(connRow(cid));
  }
  s.manualStop = false;
  const attempt = (s.attempt = (s.attempt || 0) + 1);
  setStatus(cid, 'starting', { qr: null, note: 'Criando a conexão no uazapi…' });
  try {
    let r = await ensureInstance(connRow(cid));
    await setWebhook(r, hookBase).catch((e) => console.warn('[uazapi] webhook:', e.message));
    r = connRow(cid);
    let st = await uazState(r);
    if (st.status !== 'connected') st = await uazConnect(r, phone);
    if (s.attempt !== attempt) return connStatus(connRow(cid));
    applyUaz(cid, st);
    if (st.status !== 'connected') pollUaz(cid, attempt);
  } catch (e) {
    s.client = null;
    setStatus(cid, 'error', { error: e.message, qr: null });
  }
  return connStatus(connRow(cid));
}

/** Enquanto o QR está na tela, pergunta ao uazapi a cada 3 segundos (o QR muda e o celular pode ler a qualquer hora). */
async function pollUaz(cid, attempt) {
  const s = state(cid);
  s.uazPolling = true;
  const start = Date.now();
  try {
    while (Date.now() - start < 4 * 60 * 1000) {
      await sleep(3000);
      const row = connRow(cid);
      if (!row || s.attempt !== attempt || s.manualStop) return;
      const st = await uazState(row).catch(() => null);
      if (!st) continue;
      if (st.status === 'disconnected' && Date.now() - start > 25000) break; // o uazapi desistiu do QR
      applyUaz(cid, st);
      if (st.status === 'connected') return;
    }
    if (s.attempt === attempt && s.status !== 'connected') setStatus(cid, 'disconnected', { qr: null, paircode: null, error: QR_EXPIRED, manual: true });
  } finally {
    if (s.attempt === attempt) s.uazPolling = false;
  }
}

// Avisos de conexão do uazapi (webhook): o número conectou pelo celular ou caiu.
onUazConnection(async (cid, status, type) => {
  const s = state(cid);
  const row = connRow(cid);
  if (!row) return;
  if (status === 'connected' && s.status !== 'connected') applyUaz(cid, await uazState(row).catch(() => ({ status: 'connected' })));
  else if (status === 'disconnected' && s.status === 'connected') {
    s.client = null;
    setStatus(cid, 'disconnected', { qr: null, error: type === 'TemporaryBan' ? 'O WhatsApp suspendeu este número temporariamente.' : 'O número saiu do ar. Clique em Conectar e leia o QR de novo.' });
  }
});

// Conferência a cada 2 minutos dos números do uazapi (caso algum aviso do webhook se perca).
setInterval(() => {
  if (FAKE) return;
  for (const row of db.prepare("SELECT * FROM connections WHERE kind = 'uazapi' AND uaz_token IS NOT NULL AND status = 'connected'").all()) {
    const s = state(row.id);
    if (s.status !== 'connected') continue;
    uazState(row).then((st) => {
      if (st.status === 'connected') return applyUaz(row.id, st);
      s.client = null;
      setStatus(row.id, 'disconnected', { qr: null, error: 'O número saiu do ar. Clique em Conectar e leia o QR de novo.' });
    }).catch(() => {});
  }
}, 120000).unref();

/** Conversa num número da API oficial: se a janela de 24 horas está aberta. null = número comum (QR Code). */
export function cloudWindow(userId, contact) {
  const chatId = contact.wa_id || `${contact.phone}@c.us`;
  const cid = contact.connection_id || db.prepare('SELECT id FROM connections WHERE user_id = ? ORDER BY id LIMIT 1').get(userId)?.id;
  const row = cid && connRow(cid);
  if (!row || row.kind !== 'cloud') return null;
  return { connection_id: row.id, ...windowOf(userId, chatId) };
}

/** Envia um modelo aprovado (API oficial): o único jeito de chamar o cliente fora da janela de 24 horas. */
export async function sendTemplate(userId, chatId, name, language, params) {
  if (FAKE) return fakeSend(userId, chatId);
  const client = clientFor(userId, chatId);
  if (!client.cloud) throw Object.assign(new Error('Modelos só existem nos números ligados pela API oficial.'), { status: 400 });
  return idOf((await client.sendTemplate(chatId, name, language, params))?.id);
}

/** O id das mensagens às vezes vem como texto e às vezes como objeto. */
export const idOf = (id) => (!id ? null : typeof id === 'string' ? id : id._serialized || null);

const withTimeout = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(r, ms))]);

function tipoMidia(type) {
  return { image: 'imagem', video: 'vídeo', ptt: 'áudio', audio: 'áudio', document: 'documento', sticker: 'figurinha', location: 'localização' }[type] || type || 'mídia';
}

/**
 * Conversas antigas que já estão no WhatsApp deste número (só conexão por QR Code; a API oficial
 * da Meta não entrega mensagens antigas). Devolve [{ chatId, name, messages: [{ id, fromMe, body, t }] }].
 */
export async function fetchHistory(cid, { maxChats = 300, perChat = 150, onProgress, stop } = {}) {
  if (FAKE) return [];
  const row = connRow(cid);
  if (row?.kind === 'cloud') throw Object.assign(new Error('Números da API oficial da Meta não liberam as conversas antigas. A IA aprende com as conversas que chegarem daqui em diante.'), { status: 409 });
  const s = state(cid);
  if (!s.client || s.status !== 'connected') throw Object.assign(new Error('Conecte este número para importar as conversas antigas.'), { status: 409 });
  const chats = ((await withTimeout(s.client.listChats({ onlyUsers: true, count: maxChats }), 60000)) || [])
    .map((c) => ({ c, id: idOf(c.id) }))
    .filter((x) => x.id && /@(c\.us|lid)$/.test(x.id));
  const out = [];
  for (let i = 0; i < chats.length; i++) {
    if (stop?.()) break; // cancelado: fica com o que já trouxe
    const { c, id } = chats[i];
    const msgs = (await withTimeout(s.client.getMessages(id, { count: perChat }).catch(() => []), 30000)) || [];
    const messages = msgs
      .filter((m) => m && !IGNORED_TYPES.has(m.type) && !m.isGroupMsg)
      .map((m) => ({
        id: idOf(m.id),
        fromMe: !!m.fromMe,
        t: Number(m.t) || 0,
        body: m.type === 'chat' ? String(m.body || '') : `[${tipoMidia(m.type)}]${m.caption ? `\n${m.caption}` : ''}`,
      }))
      .filter((m) => m.id && m.body.trim());
    if (messages.length) out.push({ chatId: id, name: c.contact?.pushname || c.contact?.name || c.name || null, messages });
    onProgress?.(i + 1, chats.length);
  }
  return out;
}

function cleanup(cid) {
  const s = state(cid);
  const { client, browser } = s;
  s.client = null;
  s.browser = null;
  s.attempt = (s.attempt || 0) + 1;
  setStatus(cid, 'disconnected', { qr: null });
  client?.close().catch(() => {});
  browser?.close().catch(() => {});
}

export async function disconnect(cid) {
  const row = connRow(cid);
  if (!row) throw Object.assign(new Error('Número não encontrado.'), { status: 404 });
  if (FAKE) return connStatus(row);
  const s = state(cid);
  const { client, browser } = s;
  const wasConnected = s.status === 'connected';
  s.manualStop = true; // fechar o navegador aqui não conta como queda
  s.client = null;
  s.browser = null;
  s.attempt = (s.attempt || 0) + 1; // cancela uma tentativa em andamento
  if (client && wasConnected) await withTimeout(client.logout().catch(() => {}), 8000);
  else if (row.kind === 'uazapi' && row.uaz_token) await withTimeout(uazLogout(row), 8000); // cancela o QR em andamento
  if (client) await withTimeout(client.close().catch(() => {}), 8000);
  if (browser) await withTimeout(browser.close().catch(() => {}), 8000);
  s.phone = null;
  db.prepare('UPDATE connections SET phone = NULL, connected_at = NULL WHERE id = ?').run(cid);
  setStatus(cid, 'disconnected', { qr: null, phone: null, manual: true });
  return connStatus(connRow(cid));
}

/** Desconecta e apaga um número. As conversas ficam, sem número ligado. */
export async function removeConnection(cid) {
  await disconnect(cid);
  const row = connRow(cid);
  if (row?.kind === 'uazapi') await withTimeout(uazDelete(row), 10000);
  db.prepare('UPDATE contacts SET connection_id = NULL WHERE connection_id = ?').run(cid);
  db.prepare('DELETE FROM connections WHERE id = ?').run(cid);
  sessions.delete(cid);
  if (row) publish(row.user_id, 'wa', getStatus(row.user_id));
}

/**
 * Cliente que fala com este contato: o número em que a conversa acontece.
 * Se esse número não estiver conectado (ou a conversa for antiga), usa o primeiro conectado.
 */
function clientFor(userId, chatId) {
  const c = chatId ? db.prepare('SELECT connection_id FROM contacts WHERE user_id = ? AND wa_id = ?').get(userId, chatId) : null;
  const own = c?.connection_id && state(c.connection_id);
  if (own?.client && own.status === 'connected') return own.client;
  if (c?.connection_id && connRow(c.connection_id)) {
    const name = connRow(c.connection_id).name;
    throw Object.assign(new Error(`O número "${name}" desta conversa está desconectado. Conecte na tela Conexão.`), { status: 409 });
  }
  for (const r of db.prepare('SELECT id FROM connections WHERE user_id = ? ORDER BY id').all(userId)) {
    const s = state(r.id);
    if (s.client && s.status === 'connected') {
      if (chatId) db.prepare('UPDATE contacts SET connection_id = ? WHERE user_id = ? AND wa_id = ? AND connection_id IS NULL').run(r.id, userId, chatId);
      return s.client;
    }
  }
  throw Object.assign(new Error('O WhatsApp não está conectado. Conecte na tela Conexão.'), { status: 409 });
}

let fakeSeq = 0;
function fakeSend(userId, chatId) {
  // Conversa sem número (contato criado à mão): fica com o primeiro número da conta.
  const first = listConnections(userId)[0];
  if (first) db.prepare('UPDATE contacts SET connection_id = ? WHERE user_id = ? AND wa_id = ? AND connection_id IS NULL').run(first.id, userId, chatId);
  const id = `true_${chatId}_FAKE${Date.now().toString(36)}${++fakeSeq}`;
  setTimeout(() => applyAck(id, 1), 150);
  setTimeout(() => applyAck(id, 2), 700);
  setTimeout(() => applyAck(id, 3), 1600);
  return id;
}

/** Envia texto; devolve o id da mensagem no WhatsApp. */
/**
 * Acha o WhatsApp de um telefone pelo número conectado: devolve { ok, chatId } ou { ok: false, reason }.
 * Tenta também com e sem o 9 dos celulares do Brasil (contas antigas ficaram sem o 9 no WhatsApp).
 */
export async function findWhatsApp(cid, phone) {
  const d = String(phone || '').replace(/\D/g, '');
  if (FAKE) return { ok: true, chatId: `${d}@c.us` };
  const s = state(cid);
  if (!s.client || s.status !== 'connected') return { ok: false, reason: 'offline' };
  const tries = [d];
  if (/^55\d{2}9\d{8}$/.test(d)) tries.push(d.slice(0, 4) + d.slice(5));
  else if (/^55\d{2}\d{8}$/.test(d)) tries.push(`${d.slice(0, 4)}9${d.slice(4)}`);
  for (const t of tries) {
    const r = await withTimeout(s.client.checkNumberStatus(`${t}@c.us`).catch(() => null), 10000);
    const id = r?.id?._serialized || (typeof r?.id === 'string' ? r.id : null);
    if (r && (r.numberExists || r.canReceiveMessage) && id) return { ok: true, chatId: id };
  }
  return { ok: false, reason: 'missing' };
}

export async function sendText(userId, chatId, text, { quotedWaId = null } = {}) {
  if (FAKE) return fakeSend(userId, chatId);
  const r = await clientFor(userId, chatId).sendText(chatId, text, quotedWaId ? { quotedMsg: quotedWaId } : undefined);
  return idOf(r?.id);
}

/** Ponto no mapa (localização fixa). p: { lat, lng, name, address }. */
export async function sendLocation(userId, chatId, { lat, lng, name, address }) {
  if (FAKE) return fakeSend(userId, chatId);
  const r = await clientFor(userId, chatId).sendLocation(chatId, { lat, lng, name, address });
  return idOf(r?.id);
}

export async function sendMedia(userId, chatId, { file, name, caption, voice, sticker = false, quotedWaId = null }) {
  if (FAKE) return fakeSend(userId, chatId);
  const client = clientFor(userId, chatId);
  // Figurinha: a API oficial e o uazapi têm sendSticker; no WPPConnect é sendImageAsSticker (ou Gif, se for animada).
  if (sticker) {
    const animated = fs.readFileSync(file).includes('ANIM');
    const r = client.sendSticker ? await client.sendSticker(chatId, file, quotedWaId || undefined)
      : animated ? await client.sendImageAsStickerGif(chatId, file) : await client.sendImageAsSticker(chatId, file);
    return idOf(r?.id);
  }
  const r = voice
    ? await client.sendPtt(chatId, file, name, undefined, quotedWaId || undefined)
    : await client.sendFile(chatId, file, { filename: name, caption: caption || undefined, quotedMsg: quotedWaId || undefined });
  return idOf(r?.id);
}

export async function deleteMessage(userId, chatId, waMsgId) {
  if (FAKE) return;
  await clientFor(userId, chatId).deleteMessage(chatId, waMsgId, false);
}

export async function editMessage(userId, chatId, waMsgId, text) {
  if (FAKE) return;
  await clientFor(userId, chatId).editMessage(waMsgId, text);
}

// ---------- status online / visto por último ----------
const STATES = { available: 'online', composing: 'composing', recording: 'recording', unavailable: 'offline' };
const iso = (ms) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);

/** Guarda o status que o WhatsApp mandou para um contato. `t` = segundos (visto por último). */
export function setPresence(userId, chatId, state, t) {
  const presence = STATES[state] || 'offline';
  const now = Date.now();
  const seen = presence === 'offline' && t > 1e9 && t * 1000 <= now ? t * 1000 : now;
  const r = db
    .prepare('UPDATE contacts SET presence = ?, presence_at = ?, last_seen = ? WHERE user_id = ? AND wa_id = ?')
    .run(presence, iso(now), iso(seen), userId, String(chatId));
  if (r.changes) {
    const c = db.prepare('SELECT id, presence, presence_at, last_seen FROM contacts WHERE user_id = ? AND wa_id = ?').get(userId, String(chatId));
    publish(userId, 'presence', c);
  }
}

const watched = new WeakMap(); // cliente -> ids já inscritos

/**
 * Pede ao WhatsApp para avisar quando esses contatos ficarem online. `lastSeenOf` = um contato
 * (a conversa aberta) para buscar o "visto por último" na hora, quando ainda não temos.
 */
export async function watchPresence(userId, contacts, lastSeenOf = null) {
  if (FAKE) return;
  const groups = new Map();
  for (const c of contacts) {
    const chatId = c.wa_id || `${c.phone}@c.us`;
    let client;
    try {
      client = clientFor(userId, chatId);
    } catch {
      continue;
    }
    if (!watched.has(client)) watched.set(client, new Set());
    if (watched.get(client).has(chatId)) continue;
    if (!groups.has(client)) groups.set(client, []);
    groups.get(client).push(chatId);
  }
  for (const [client, ids] of groups) {
    await Promise.race([client.subscribePresence(ids).catch(() => 0), new Promise((r) => setTimeout(r, 8000))]);
    for (const id of ids) watched.get(client).add(id);
  }
  if (lastSeenOf && !lastSeenOf.last_seen && !lastSeenOf.is_test) {
    const chatId = lastSeenOf.wa_id || `${lastSeenOf.phone}@c.us`;
    try {
      const t = await Promise.race([clientFor(userId, chatId).getLastSeen(chatId).catch(() => false), new Promise((r) => setTimeout(() => r(false), 8000))]);
      if (typeof t === 'number' && t > 1e9) {
        db.prepare('UPDATE contacts SET last_seen = ? WHERE id = ? AND last_seen IS NULL').run(iso(t * 1000), lastSeenOf.id);
      }
    } catch {}
  }
}

/**
 * Endereço da foto de perfil do contato no WhatsApp.
 * null = o contato não tem foto (ou esconde); undefined = número desconectado, tentar depois.
 */
export async function profilePicUrl(userId, chatId) {
  if (FAKE) return null;
  let client;
  try {
    client = clientFor(userId, chatId);
  } catch {
    return undefined;
  }
  const r = await Promise.race([
    client.getProfilePicFromServer(chatId).catch(() => null),
    new Promise((res) => setTimeout(() => res(undefined), 10000)),
  ]);
  if (r === undefined) return undefined;
  return r?.imgFull || r?.eurl || r?.img || null;
}

/** Avisa o cliente que a conversa foi lida (os tracinhos azuis). Não falha se estiver desconectado. */
export async function sendSeen(userId, chatId) {
  if (FAKE) return;
  let client;
  try {
    client = clientFor(userId, chatId);
  } catch {
    return;
  }
  await withTimeout(client.sendSeen(chatId).catch(() => {}), 5000);
}

/** Ao subir o servidor, reabre os números que estavam conectados (o login fica salvo em data/). */
export function restoreSessions() {
  if (FAKE) return console.log('[whatsapp] modo de teste (WA_FAKE=1): nada é enviado de verdade.');
  const rows = db.prepare("SELECT id FROM connections WHERE status IN ('connected', 'syncing')").all();
  for (const { id } of rows) connect(id).catch(() => {});
}
