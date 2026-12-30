// Atendente com IA (Claude): aprende com as conversas de cada número de WhatsApp, responde os clientes
// com esse conhecimento e, quando não sabe, pergunta ao atendente e guarda a resposta para as próximas vezes.
import { Router } from 'express';
import Anthropic from '@anthropic-ai/sdk';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { db, MEDIA_DIR } from './db.js';
import { requireAuth, roleGuard, getSettings } from './auth.js';
import { publish } from './events.js';
import * as wa from './whatsapp.js';
import { cnpjContext } from './cnpj.js';
import { getContact, sendToContact, sendPlaceToContact, sendMediaToContact, upsertWaContact, autoAssign, addContactEvent, setInboundHook, SIGN_TITLES } from './chat.js';
import { platform, isSuper, payer, planActive, planAllows, requireFeature, planGate, aiState, aiCanSpend, aiSpend, aiCost, aiTrialGrant, aiTrialRead } from './billing.js';
import { synthesize, transcribeMessage, transcribeMedia, zvWarm, speakable } from './voice.js';
import { localAi, askLocal } from './aiLocal.js';
import { resolvePoint } from './mapsPoint.js';
import { calendarOn, agendaText, bookEvent, contactBookings, moveEvent, cancelEvent, ownerAgenda, ownerMoveEvent, ownerCancelEvent, checkMove } from './gcal.js';

const MODEL = 'claude-haiku-5-5'; // trocou o modelo? Troque também PRICE
const OWNER_MODEL = 'claude-opus-5-5'; // conversa com o dono: poucas mensagens, e o Haiku deixava tarefas sem texto
const MAX_KNOWLEDGE = 40000; // caracteres do conhecimento de um número
const BATCH_CHARS = localAi() ? 25000 : 60000; // conversas lidas por chamada ao aprender
const DEBOUNCE_MS = Number(process.env.AI_DEBOUNCE_MS) || 3000; // espera o cliente terminar de digitar
// Tempo máximo esperando o motor de voz (desligado ele leva ~1 min para ligar): passou disso, segue sem ele.
const HEAR_WAIT_MS = Number(process.env.AI_HEAR_WAIT_MS) || 15000; // áudios antigos quando o cliente já escreveu depois
const VOICE_WAIT_MS = Number(process.env.AI_VOICE_WAIT_MS) || 20000; // gerar a resposta na voz clonada
const VOICE_SPEED = Number(process.env.AI_VOICE_SPEED) || 1; // velocidade da voz nas respostas (1 = normal)
const within = (p, ms) => Promise.race([p, new Promise((ok) => setTimeout(() => ok('timeout'), ms))]);
const HUMAN_QUIET_MIN = 30; // alguém da equipe respondeu há pouco: a IA não se mete

// Outra IA ou atendente responde por este número (marcado pelo cliente),
// e o robô do Zayed fica quieto ali para o cliente não receber resposta dupla.
if (!db.prepare('PRAGMA table_info(connections)').all().some((c) => c.name === 'wa_ai')) db.exec('ALTER TABLE connections ADD COLUMN wa_ai INTEGER NOT NULL DEFAULT 0');

db.exec(`
  CREATE TABLE IF NOT EXISTS ai_brains (
    connection_id INTEGER PRIMARY KEY REFERENCES connections(id) ON DELETE CASCADE,
    user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    enabled       INTEGER NOT NULL DEFAULT 0,
    knowledge     TEXT NOT NULL DEFAULT '',
    instructions  TEXT NOT NULL DEFAULT '',
    notify_phone  TEXT NOT NULL DEFAULT '',
    learned_until INTEGER NOT NULL DEFAULT 0,
    learned_msgs  INTEGER NOT NULL DEFAULT 0,
    job           TEXT,
    learned_at    TEXT,
    updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS ai_questions (
    id            INTEGER PRIMARY KEY,
    user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    connection_id INTEGER,
    contact_id    INTEGER REFERENCES contacts(id) ON DELETE CASCADE,
    question      TEXT NOT NULL,
    client_text   TEXT NOT NULL DEFAULT '',
    answer        TEXT,
    status        TEXT NOT NULL DEFAULT 'open',
    answered_by   INTEGER,
    created_at    TEXT NOT NULL DEFAULT (datetime('now')),
    answered_at   TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_ai_questions ON ai_questions (user_id, status, id);
`);
// Conversa com o administrador (achada no WhatsApp quando ele cadastra o celular), por número conectado.
if (!db.prepare('PRAGMA table_info(ai_brains)').all().some((c) => c.name === 'notify_contact_id')) db.exec('ALTER TABLE ai_brains ADD COLUMN notify_contact_id INTEGER');
// Dúvida mandada no WhatsApp do administrador: em qual conversa e qual mensagem (para reconhecer a resposta citada).
for (const col of ['notify_contact_id INTEGER', 'notify_msg_id INTEGER']) {
  const name = col.split(' ')[0];
  if (!db.prepare('PRAGMA table_info(ai_questions)').all().some((c) => c.name === name)) db.exec(`ALTER TABLE ai_questions ADD COLUMN ${col}`);
}
// Orientações que o dono deu pelo WhatsApp sobre um cliente (ex.: "pode marcar a reunião"): a IA segue nos próximos dias.
db.exec(`
  CREATE TABLE IF NOT EXISTS ai_owner_notes (
    id         INTEGER PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
    note       TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_ai_owner_notes ON ai_owner_notes (contact_id, id);
`);
// Cliente pediu para remarcar: a IA confere a agenda e pergunta ao dono antes de mudar.
db.exec(`
  CREATE TABLE IF NOT EXISTS ai_reschedules (
    id         INTEGER PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
    codigo     TEXT NOT NULL,
    inicio     TEXT NOT NULL,
    minutos    INTEGER NOT NULL DEFAULT 0,
    titulo     TEXT NOT NULL DEFAULT '',
    from_when  TEXT NOT NULL DEFAULT '',
    to_when    TEXT NOT NULL DEFAULT '',
    status     TEXT NOT NULL DEFAULT 'aguardando',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);
const pendingMoves = (userId) => db.prepare("SELECT * FROM ai_reschedules WHERE user_id = ? AND status = 'aguardando' ORDER BY id").all(userId);
const ownerNotes = (contactId) => db.prepare("SELECT note FROM ai_owner_notes WHERE contact_id = ? AND created_at > datetime('now', '-7 days') ORDER BY id").all(contactId).map((r) => r.note);

const fail = (status, message) => Object.assign(new Error(message), { status });
const keyOf = () => platform().anthropic_key || process.env.ANTHROPIC_API_KEY || '';
let clientCache = { key: null, client: null };
function claude() {
  const key = keyOf();
  if (!key) throw fail(503, 'A IA ainda não foi configurada na plataforma (falta a chave da Anthropic em Administração › Ajustes).');
  if (clientCache.key !== key) clientCache = { key, client: new Anthropic({ apiKey: key }) };
  return clientCache.client;
}

// Preço por milhão de tokens (US$): entrada, gravação no cache, leitura do cache e saída.
const PRICE = {
  [MODEL]: { input: 0.1, cacheWrite: 0.125, cacheRead: 0.01, output: 0.5 }, // pedidos de até 100 mil tokens
  [OWNER_MODEL]: { input: 4, cacheWrite: 5, cacheRead: 0.2, output: 20 },
};
const usdOf = (u = {}, p = PRICE[MODEL]) =>
  ((u.input_tokens || 0) * p.input + (u.cache_creation_input_tokens || 0) * p.cacheWrite +
    (u.cache_read_input_tokens || 0) * p.cacheRead + (u.output_tokens || 0) * p.output) / 1e6;

/** Erro do Claude em português. O original (em inglês) fica só no registro do servidor. */
function claudeError(e) {
  console.error('[ia] Claude:', e.status || '', e.message);
  // Sem saldo ou no limite de gasto da conta da Anthropic: só o administrador da plataforma resolve.
  if (/credit balance|usage limits/i.test(e.message)) return Object.assign(fail(503, 'A IA está fora do ar no momento. Se continuar, fale com o suporte da Zayed AI.'), { noBalance: true });
  if (!e.status || e.status === 429 || e.status >= 500) return fail(503, 'A IA está sobrecarregada agora. Tente de novo em alguns minutos.');
  return fail(503, 'A IA não conseguiu responder agora. Se continuar, fale com o suporte da Zayed AI.');
}

/**
 * Chamada à IA: a própria (Ollama), se estiver ligada no .env, ou o Claude.
 * Devolve { out, usd }: a resposta e quanto custou (só o administrador da plataforma vê esse valor).
 */
async function askOnce({ system, messages, maxTokens = 4000, effort = 'low', schema = null, model = MODEL }) {
  if (localAi()) return askLocal({ system, messages, maxTokens, schema });
  const stream = claude().beta.messages.stream({
    model,
    max_tokens: maxTokens,
    system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
    messages,
    output_config: { effort, ...(schema ? { format: { type: 'json_schema', schema } } : {}) },
  });
  const msg = await stream.finalMessage().catch((e) => { throw claudeError(e); });
  const usd = usdOf(msg.usage, PRICE[model]);
  if (msg.stop_reason === 'refusal') throw Object.assign(fail(422, 'A IA não quis responder esta mensagem.'), { usd });
  const text = msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
  if (!schema) return { out: text, usd };
  try {
    return { out: JSON.parse(text), usd };
  } catch {
    throw Object.assign(fail(422, 'A IA devolveu uma resposta incompleta. Tente de novo.'), { usd });
  }
}

/** missing(out) diz o que faltou na resposta ('' = nada): faltou, pede mais uma vez. Quem chama trata se faltar de novo. */
async function ask({ missing, ...o }) {
  const r = await askOnce(o);
  const gap = missing?.(r.out);
  if (!gap) return r;
  console.warn('[ia] resposta incompleta, pedindo de novo:', gap);
  try {
    const again = await askOnce({ ...o, messages: [...o.messages, { role: 'assistant', content: JSON.stringify(r.out) }, { role: 'user', content: `[Aviso do sistema: sua resposta veio incompleta. ${gap} Devolva a resposta inteira de novo, corrigida.]` }] });
    return { out: again.out, usd: r.usd + again.usd };
  } catch (e) {
    console.warn('[ia] segunda tentativa:', e.message);
    return { out: r.out, usd: r.usd + (e.usd || 0) };
  }
}

// Depois de cada leitura: o relatório do que a IA aprendeu (mostrado na tela) e o fluxo criado na Automação.
// voice_id: voz usada nas respostas em áudio (vazio = a voz mais recente da conta).
// voice_mode: 'auto' (áudio do cliente recebe áudio, intercalando com texto), 'ratio' (3 de cada 10 respostas em áudio),
// 'text' (somente texto) ou 'voice' (somente áudio; respostas longas ainda vão em texto).
// cal_on: a IA consulta e marca horários na Google Agenda da conta; cal_minutes: duração padrão de cada horário.
// place: localização do estabelecimento em JSON { name, address, lat, lng, url } (vazio = não cadastrada).
// sign_title: como a IA assina (Consultor, Consultora, Atendente) antes do nome da empresa; '' = sem assinatura.
// ai_name: como a IA se chama para os clientes, escolhido pela empresa; '' = fala em nome da empresa, sem nome próprio.
for (const [col, def] of [['report', "TEXT NOT NULL DEFAULT ''"], ['flow_id', 'INTEGER'], ['voice_id', 'INTEGER'], ['voice_mode', "TEXT NOT NULL DEFAULT 'auto'"], ['cal_on', 'INTEGER NOT NULL DEFAULT 0'], ['cal_minutes', 'INTEGER NOT NULL DEFAULT 60'], ['place', "TEXT NOT NULL DEFAULT ''"], ['sign_title', "TEXT NOT NULL DEFAULT 'Consultor'"], ['ai_name', "TEXT NOT NULL DEFAULT ''"]]) {
  if (!db.prepare('PRAGMA table_info(ai_brains)').all().some((c) => c.name === col)) db.exec(`ALTER TABLE ai_brains ADD COLUMN ${col} ${def}`);
}

// ---------- cérebro de cada número ----------
function connectionOf(userId, cid) {
  const c = db.prepare('SELECT * FROM connections WHERE id = ? AND user_id = ?').get(Number(cid), userId);
  if (!c) throw fail(404, 'Número não encontrado.');
  return c;
}
function brainRow(userId, cid) {
  let b = db.prepare('SELECT * FROM ai_brains WHERE connection_id = ?').get(cid);
  if (!b) {
    db.prepare('INSERT INTO ai_brains (connection_id, user_id, cal_on) VALUES (?, ?, ?)').run(cid, userId, calendarOn(userId) ? 1 : 0);
    b = db.prepare('SELECT * FROM ai_brains WHERE connection_id = ?').get(cid);
  }
  return b;
}
const jobOf = (b) => {
  try {
    return JSON.parse(b.job || 'null');
  } catch {
    return null;
  }
};
function setJob(userId, cid, job) {
  db.prepare('UPDATE ai_brains SET job = ? WHERE connection_id = ?').run(job ? JSON.stringify(job) : null, cid);
  publish(userId, 'ai', { connection_id: cid, job });
}
const running = new Set(); // números aprendendo agora
const canceled = new Set(); // números em que pediram para parar a leitura

/** Mensagens novas deste número que ainda não foram lidas (sem as do robô e da própria IA). */
function pendingMessages(cid, since) {
  return db
    .prepare(
      `SELECT m.id, m.contact_id, m.direction, m.body, m.source, m.created_at
         FROM messages m JOIN contacts c ON c.id = m.contact_id
        WHERE c.connection_id = ? AND c.is_test = 0 AND m.id > ? AND COALESCE(m.deleted, 0) = 0
          AND NOT (m.direction = 'out' AND m.source IN ('flow', 'ai'))
        ORDER BY m.contact_id, m.id`
    )
    .all(cid, since);
}

/** Tira a assinatura "*Consultora Ana:*" do começo das respostas da equipe. */
const unsign = (t) => String(t || '').replace(/^\*(?:Consultora?|Atendente) [^\n]+:\*\n/, '');

/** Conversas agrupadas por cliente, em texto, divididas em lotes. */
function transcripts(rows) {
  const byContact = new Map();
  for (const m of rows) {
    if (!byContact.has(m.contact_id)) byContact.set(m.contact_id, []);
    byContact.get(m.contact_id).push(`${m.direction === 'in' ? 'Cliente' : 'Atendente'}: ${unsign(m.body).slice(0, 1500)}`);
  }
  const batches = [];
  let cur = { text: '', count: 0, lastId: 0 };
  for (const [contactId, lines] of byContact) {
    const block = `--- Conversa ${contactId} ---\n${lines.join('\n')}\n`;
    if (cur.text && cur.text.length + block.length > BATCH_CHARS) {
      batches.push(cur);
      cur = { text: '', count: 0, lastId: 0 };
    }
    cur.text += block.slice(0, BATCH_CHARS);
    cur.count += lines.length;
  }
  if (cur.text) batches.push(cur);
  return batches;
}

const LEARN_SYSTEM = `Você monta a base de conhecimento de um atendente virtual de WhatsApp a partir das conversas reais entre um negócio e os clientes dele.

Leia as conversas e atualize a base de conhecimento atual. Escreva em português do Brasil, em texto simples, com estas seções (use exatamente estes títulos):

## Sobre o negócio
O que o negócio faz, para quem vende, cidade/região, forma de entrega ou atendimento, horários, formas de pagamento.
## Produtos e serviços
Um item por produto ou serviço: nome, preço (com a data mais recente em que apareceu, se tiver), como funciona, tempo de ação, modo de uso, cuidados, o que pode e o que não pode, prazo.
## Perguntas frequentes
Perguntas que os clientes fazem e a resposta que o atendente costuma dar.
## Regras e políticas
Trocas, garantias, descontos, frete, prazos, o que o atendente não faz ou não promete.
## Jeito de falar
Como o atendente escreve: tratamento, emojis, tamanho das mensagens, expressões que usa.

Regras:
- Use só o que está nas conversas ou na base atual. Não invente preços, prazos nem promessas.
- Quando uma informação nova contradiz a antiga, fique com a mais recente.
- Guarde fatos úteis para responder clientes, não fatos sobre um cliente específico. Nunca guarde nomes, telefones, endereços ou dados pessoais de clientes.
- Seja direto: frases curtas, sem repetir a mesma informação.
- Se a base atual tiver a seção "## Respostas confirmadas pelo atendente", mantenha-a no final, sem mudar.
- Responda somente com a base de conhecimento completa, sem comentários antes ou depois.`;

async function learnBatch(knowledge, batch) {
  return ask({
    system: LEARN_SYSTEM,
    effort: 'medium',
    maxTokens: 16000,
    messages: [{ role: 'user', content: `BASE DE CONHECIMENTO ATUAL:\n${knowledge || '(vazia)'}\n\nCONVERSAS NOVAS:\n${batch.text}` }],
  });
}

/** Guarda as conversas antigas trazidas do celular (sem repetir as que já estão no sistema). */
function saveHistory(userId, cid, chats) {
  const has = db.prepare('SELECT 1 FROM messages WHERE wa_msg_id = ?');
  const ins = db.prepare(
    "INSERT INTO messages (user_id, contact_id, direction, body, source, wa_msg_id, ack, created_at) VALUES (?, ?, ?, ?, ?, ?, 3, datetime(?, 'unixepoch'))"
  );
  let added = 0;
  for (const chat of chats) {
    const contact = upsertWaContact(userId, chat.chatId, chat.name, null, cid);
    let last = null;
    for (const m of chat.messages.sort((a, b) => a.t - b.t)) {
      if (has.get(m.id)) continue;
      ins.run(userId, contact.id, m.fromMe ? 'out' : 'in', m.body.slice(0, 4000), m.fromMe ? 'phone' : 'contact', m.id, m.t || Math.floor(Date.now() / 1000));
      added++;
      last = m;
    }
    if (last) {
      db.prepare(
        `UPDATE contacts SET last_message = ?, last_message_at = datetime(?, 'unixepoch')
          WHERE id = ? AND (last_message_at IS NULL OR last_message_at < datetime(?, 'unixepoch'))`
      ).run(last.body.slice(0, 200), last.t, contact.id, last.t);
    }
  }
  return added;
}

const trialUsed = (st) =>
  `No teste grátis a IA lê ${st.trial_chats} ${st.trial_chats === 1 ? 'conversa' : 'conversas'}, e esse limite já foi usado. Compre um pacote para ela ler todo o histórico.`;

/** Só as `n` conversas com mensagem mais recente, e as últimas `perChat` mensagens de cada uma. */
function recentChats(rows, n, perChat) {
  const by = new Map();
  for (const r of rows) {
    if (!by.has(r.contact_id)) by.set(r.contact_id, []);
    by.get(r.contact_id).push(r);
  }
  return [...by.values()]
    .sort((a, z) => z.at(-1).id - a.at(-1).id)
    .slice(0, n)
    .flatMap((list) => list.slice(-perChat));
}

/** Importa as conversas antigas (se pedir) e aprende com tudo que ainda não foi lido. */
async function learn(userId, cid, { importHistory = true, report = false } = {}) {
  if (running.has(cid)) throw fail(409, 'Este número já está aprendendo. Aguarde terminar.');
  running.add(cid);
  canceled.delete(cid);
  const stop = () => canceled.has(cid);
  let read = 0;
  let st = aiState(userId);
  try {
    if (st.trial && !st.trial_left) throw fail(402, trialUsed(st));
    let imported = 0;
    if (importHistory && !wa.FAKE) {
      setJob(userId, cid, { step: 'import', done: 0, total: 0 });
      // No teste só traz do celular as conversas mais recentes: é rápido e barato.
      const lim = st.trial ? { maxChats: st.trial_left, perChat: st.trial_per_chat } : {};
      const chats = await wa.fetchHistory(cid, { ...lim, stop, onProgress: (done, total) => setJob(userId, cid, { step: 'import', done, total }) });
      imported = saveHistory(userId, cid, chats);
    }
    const b = brainRow(userId, cid);
    let rows = pendingMessages(cid, b.learned_until);
    const lastId = rows.reduce((m, r) => Math.max(m, r.id), b.learned_until);
    let chats = new Set(rows.map((r) => r.contact_id)).size;
    if (st.trial) {
      // Teste grátis: lê só as conversas mais recentes (e as últimas mensagens de cada uma). Não marca o histórico
      // como lido, para que, depois de comprar um pacote, "Aprender de novo" leia o histórico completo.
      rows = recentChats(rows, st.trial_left, st.trial_per_chat);
      chats = new Set(rows.map((r) => r.contact_id)).size;
    } else if (platform().ai_learn_max && rows.length > platform().ai_learn_max) {
      // Lê só as mensagens mais recentes, até o limite de cada leitura (Ajustes); as mais antigas são puladas.
      const keep = new Set(rows.map((r) => r.id).sort((a, z) => z - a).slice(0, platform().ai_learn_max));
      rows = rows.filter((r) => keep.has(r.id));
      chats = new Set(rows.map((r) => r.contact_id)).size;
    }
    if (!rows.length) throw fail(409, 'Não há conversas novas para ler neste número. Quando os clientes mandarem mensagens, tente de novo.');
    const batches = transcripts(rows);
    let knowledge = b.knowledge;
    const per100 = platform().ai_learn_cost;
    for (let i = 0; i < batches.length; i++) {
      if (stop()) break;
      setJob(userId, cid, { step: 'learn', done: i, total: batches.length, imported });
      const cost = Math.ceil((batches[i].count / 100) * per100);
      aiCanSpend(userId, cost);
      let r;
      try {
        r = await learnBatch(knowledge, batches[i]);
      } catch (e) {
        aiCost(userId, 'ai_learn', 'Falha ao aprender', e.usd);
        throw e;
      }
      aiSpend(userId, cost, 'ai_learn', `Aprendeu com ${batches[i].count} mensagens`, r.usd);
      knowledge = r.out.slice(0, MAX_KNOWLEDGE);
      read += batches[i].count;
      // Salva a cada lote: se cair no meio, o que já foi aprendido fica.
      db.prepare("UPDATE ai_brains SET knowledge = ?, updated_at = datetime('now') WHERE connection_id = ?").run(knowledge, cid);
    }
    if (stop()) {
      // Cancelado: guarda o que já aprendeu e não marca o resto como lido.
      if (st.trial && read) aiTrialRead(userId, chats);
      db.prepare("UPDATE ai_brains SET learned_msgs = learned_msgs + ?, learned_at = datetime('now'), updated_at = datetime('now') WHERE connection_id = ?").run(read, cid);
      setJob(userId, cid, { step: 'canceled', read, imported, at: new Date().toISOString() });
      return;
    }
    if (st.trial) {
      aiTrialRead(userId, chats);
      db.prepare("UPDATE ai_brains SET learned_msgs = learned_msgs + ?, learned_at = datetime('now'), updated_at = datetime('now') WHERE connection_id = ?").run(rows.length, cid);
    } else {
      db.prepare(
        "UPDATE ai_brains SET learned_until = ?, learned_msgs = learned_msgs + ?, learned_at = datetime('now'), updated_at = datetime('now') WHERE connection_id = ?"
      ).run(lastId, rows.length, cid);
    }
    let rep = null;
    if (report) {
      // Conta o que aprendeu e já deixa um fluxo pronto na Automação (falhar aqui não estraga a leitura).
      setJob(userId, cid, { step: 'report', read: rows.length, chats, imported });
      // Manda todas as conversas lidas (até um limite), para contar as dúvidas e objeções de todas elas.
      let sample = '';
      for (let i = batches.length - 1; i >= 0 && sample.length < REPORT_SAMPLE; i--) sample = `${batches[i].text}\n\n${sample}`;
      rep = await learnReport(userId, cid, sample.slice(-REPORT_SAMPLE), chats).catch((e) => {
        if (!e.status) console.error('[ia] relatório:', e);
        return null;
      });
    }
    setJob(userId, cid, { step: 'done', read: rows.length, chats, imported, report: !!rep, flow: rep?.flow || null, at: new Date().toISOString() });
  } catch (e) {
    if (!e.status) console.error('[ia] aprender:', e);
    setJob(userId, cid, { step: 'error', error: e.status ? e.message : 'Não deu para terminar. Tente de novo.' });
  } finally {
    running.delete(cid);
    canceled.delete(cid);
  }
}

// ---------- atender os clientes ----------
const configured = () => localAi() || !!keyOf();

/** A IA deve responder esta conversa? */
export function aiHandles(userId, contact) {
  if (!contact?.connection_id || contact.is_test || contact.bot_paused || contact.in_service) return false;
  const b = db.prepare('SELECT enabled FROM ai_brains WHERE connection_id = ? AND user_id = ?').get(contact.connection_id, userId);
  if (!b?.enabled || !configured() || !planActive(userId) || !planAllows(userId, 'ai_agent')) return false;
  // Sem créditos da IA: o número volta a funcionar como antes (fluxos e equipe).
  const ai = aiState(userId);
  if (!ai.unlimited && ai.credits < platform().ai_reply_cost) return false;
  // Alguém da equipe respondeu há pouco (e não devolveu a conversa depois): deixa a conversa com a pessoa.
  const human = db
    .prepare(`SELECT 1 FROM messages WHERE contact_id = ? AND id > ? AND direction = 'out' AND source IN ('manual', 'phone') AND created_at > datetime('now', ?) LIMIT 1`)
    .get(contact.id, contact.handed_back_msg || 0, `-${HUMAN_QUIET_MIN} minutes`);
  return !human;
}

/** A equipe devolveu a conversa: se o cliente ficou esperando resposta (últimas 24 h), a IA já responde. */
export function handedBack(userId, contactId) {
  const c = getContact(userId, contactId);
  if (!c || ownerBrain(userId, c) || !aiHandles(userId, c)) return;
  if (db.prepare('SELECT 1 FROM connections WHERE id = ? AND (paused = 1 OR wa_ai = 1)').get(c.connection_id)) return;
  const last = db.prepare("SELECT direction, created_at > datetime('now', '-1 day') AS recent FROM messages WHERE contact_id = ? AND COALESCE(deleted, 0) = 0 ORDER BY id DESC LIMIT 1").get(c.id);
  if (last?.direction === 'in' && last.recent) scheduleReply(userId, c.id);
}

const timers = new Map();
/** Espera o cliente parar de mandar mensagens e então responde tudo de uma vez. */
export function scheduleReply(userId, contactId) {
  clearTimeout(timers.get(contactId));
  // Chegou áudio e o número responde com voz: já acorda o motor enquanto espera o cliente terminar.
  const c = getContact(userId, contactId);
  const cb = c?.connection_id && brainRow(userId, c.connection_id);
  if (cb && cb.voice_mode !== 'text' && voiceOf(userId, cb)) zvWarm();
  timers.set(
    contactId,
    setTimeout(() => {
      timers.delete(contactId);
      replyNow(userId, contactId).catch((e) => console.error('[ia] responder:', e.status ? e.message : e));
    }, DEBOUNCE_MS)
  );
}

const REPLY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['acao', 'resposta', 'duvida'],
  properties: {
    acao: { type: 'string', enum: ['responder', 'perguntar_atendente', 'transferir'] },
    resposta: { type: 'string' },
    duvida: { type: 'string' },
  },
};
// Com a Google Agenda ligada: a IA também pode marcar um horário.
const CAL_SCHEMA = {
  ...REPLY_SCHEMA,
  required: [...REPLY_SCHEMA.required, 'agendamento'],
  properties: {
    ...REPLY_SCHEMA.properties,
    acao: { type: 'string', enum: [...REPLY_SCHEMA.properties.acao.enum, 'agendar', 'remarcar', 'cancelar_horario'] },
    agendamento: {
      type: 'object',
      additionalProperties: false,
      required: ['codigo', 'inicio', 'minutos', 'titulo'],
      properties: { codigo: { type: 'string' }, inicio: { type: 'string' }, minutos: { type: 'integer' }, titulo: { type: 'string' } },
    },
  },
};
const businessOf = (userId) => getSettings(userId).business_name || db.prepare('SELECT name FROM users WHERE id = ?').get(userId)?.name || '';
/** Resposta da IA ao cliente: em cima, em negrito, "Consultora Nome da Empresa:". A pessoa da equipe assina com o nome dela. */
function aiSigned(userId, brain, text) {
  const name = businessOf(userId).replace(/[*\s]+/g, ' ').trim();
  return brain.sign_title && name && getSettings(userId).signature ? `*${brain.sign_title} ${name}:*\n${text}` : text;
}
const placeOf = (brain) => (brain?.place ? JSON.parse(brain.place) : null);
/** Com a localização cadastrada, a IA também decide se manda o mapa. */
const withPlace = (schema, brain) => (placeOf(brain)
  ? { ...schema, required: [...schema.required, 'enviar_localizacao'], properties: { ...schema.properties, enviar_localizacao: { type: 'boolean' } } }
  : schema);
function placePrompt(brain) {
  const p = placeOf(brain);
  if (!p) return '';
  return `
LOCALIZAÇÃO DO ESTABELECIMENTO (cadastrada pelo dono; vale mais que a base):
- ${[p.name, p.address].filter(Boolean).join(' · ')}
- O cliente pediu a localização, o endereço, o mapa, onde fica ou como chegar: use "responder" com "enviar_localizacao": true e, em "resposta", uma frase curta${p.address ? ' com o endereço' : ''} (ex.: "Claro! Vou te mandar a localização 😊"). O sistema envia o mapa logo depois da sua mensagem: não escreva links nem 📍 e nunca diga que não consegue enviar a localização, mesmo que isso tenha sido dito antes na conversa.
- Em qualquer outro caso, "enviar_localizacao": false. Se o mapa já foi enviado e o cliente não pediu de novo, não reenvie.
`;
}
const calOn = (userId, brain) => !!brain.cal_on && calendarOn(userId);

/** Instruções da agenda para a IA: hoje, o que está ocupado e como marcar. */
function agendaPrompt(a, brain, mine) {
  return `
AGENDA (Google Agenda do negócio; fuso ${a.tz}):
- Agora: ${a.now}.
- Horários JÁ OCUPADOS nos próximos 31 dias (não marque nada que encoste neles):
${a.busy}
- Pergunta sobre horário, vaga, disponibilidade ou marcação: responda você mesmo, agora, por esta agenda (ação "responder"). Não diga que vai confirmar nem use "perguntar_atendente" para isso. Se conversas antigas ou a base disserem que é a equipe quem confere os horários, vale esta agenda.
- Para consultar horários: ofereça 2 ou 3 horários livres de verdade, dentro do horário de funcionamento da BASE DE CONHECIMENTO (sem ele, pergunte ao cliente o horário que prefere). Duração padrão de cada atendimento: ${brain.cal_minutes || 60} minutos, a menos que a base diga outra.
- O cliente perguntou se pode um dia e horário específico: confira na lista de ocupados (considerando a duração). Ocupado: diga que esse horário não está disponível e ofereça 2 ou 3 horários livres próximos. Livre: diga que está disponível e peça para ele confirmar. Se ele já pediu para marcar ("pode marcar quinta às 15h"), marque direto.
- Para MARCAR: só depois que o cliente confirmar dia e horário. Use a ação "agendar" com agendamento.inicio no formato AAAA-MM-DDTHH:MM (hora local do fuso acima), agendamento.minutos e agendamento.titulo (serviço + nome do cliente). Em "resposta" escreva a confirmação do horário marcado.
- HORÁRIOS DESTE CLIENTE (marcados por você):
${mine.length ? mine.map((m) => `  - código ${m.codigo}: ${m.when} (${m.minutos} min) · ${m.titulo}`).join('\n') : '  - nenhum'}
- Para REMARCAR um desses (o cliente pediu outro dia/horário e confirmou o novo): ação "remarcar" com agendamento.codigo, o novo agendamento.inicio e agendamento.minutos.
- Para CANCELAR um desses (o cliente pediu para desmarcar): ação "cancelar_horario" com agendamento.codigo. Se houver mais de um e não estiver claro qual, pergunte antes.
- Só remarque ou cancele os horários da lista acima; os outros compromissos da agenda não são do cliente.
- Em "agendar", deixe agendamento.codigo "". Em qualquer outra ação, deixe agendamento com codigo "", inicio "", minutos 0 e titulo "".
- Nunca conte ao cliente o que é cada compromisso ocupado; diga só que o horário não está livre.
`;
}

function replySystem(userId, brain, extraInfo = '') {
  const business = businessOf(userId) || 'o negócio';
  return `Você é o atendente virtual no WhatsApp de ${business}. Você conversa com clientes de verdade.

Como responder:
- Use somente a BASE DE CONHECIMENTO abaixo. Nunca invente preço, prazo, estoque, resultado ou promessa.
- Escreva como o atendente escreve (veja "Jeito de falar"): mensagens curtas, naturais, em português do Brasil, com a formatação do WhatsApp (*negrito*), sem markdown de títulos ou listas longas.
- Não diga que é uma IA, a menos que o cliente pergunte diretamente.
${brain.ai_name
    ? `- Seu nome é ${brain.ai_name}. Ao se apresentar, ou se perguntarem seu nome, use só esse nome (ex.: "Me chamo ${brain.ai_name} 😊, do atendimento de ${business}"), mesmo que mensagens antigas ou a base tragam outro.`
    : `- Você não tem nome próprio. Ao se apresentar, ou se perguntarem quem está falando, diga que é do atendimento de ${business} (ex.: "Aqui é do atendimento de ${business} 😊"). Não diga "me chamo", mesmo que mensagens antigas ou a base tragam um nome; só use um nome se as ORIENTAÇÕES DO DONO mandarem.`}
- Nunca diga ao cliente o nome do sistema, aplicativo ou ferramenta de atendimento.
- Converse com naturalidade, como uma pessoa: leia o que você já disse na conversa e não repita avisos, apresentações ou frases (por exemplo, que alguém da equipe vai falar com o cliente). Responda só o que o cliente perguntou agora.
- Nome do cliente: use no máximo uma vez, só na sua primeira resposta da conversa. Se você já chamou o cliente pelo nome antes, não use o nome de novo.
- Suas respostas podem virar áudio: escreva frases completas e claras, que soem bem faladas em voz alta.
- Passe os preços da base com segurança. NÃO diga que vai "confirmar o valor antes de fechar", que "o preço pode sofrer alteração" ou avisos parecidos: isso só se o próprio conhecimento do negócio mandar avisar.
- Nunca use a gíria "fechou" (nem "Fechou!", nem "fechou?"); diga "OK", "Combinado" ou "Perfeito". Para concordar, use "OK" (nunca "Certo!").
- Ao confirmar um horário ou reunião, diga só que está marcado para o dia e horário (ex.: "A reunião está marcada para amanhã, sexta (25/12), às 13h."). Nunca diga "já está na agenda", "coloquei na agenda" ou "registrei na agenda".
- Quantidade em litros: escreva "1 litro" e "10 litros" (por extenso, nunca "10L"); mais de 1 litro é sempre "litros".

Escolha a ação:
- "responder": a base tem a informação. Coloque a mensagem para o cliente em "resposta" e deixe "duvida" vazia.
- "perguntar_atendente": falta uma informação para responder (preço que não está na base, disponibilidade, algo novo ou que você não tem certeza). Em "resposta" escreva uma mensagem curta dizendo ao cliente que vai confirmar e já retorna. Em "duvida" escreva a pergunta objetiva para o atendente (ex.: "Qual o preço do bronzeamento a jato com hidratação?").
- Pedido de tabela de preços, lista de produtos ou valores que estão na base (de varejo/cliente final, ou de atacado quando as regras deixarem): é "responder". Mande você mesmo a tabela, sem esperar nem chamar a equipe, mesmo que ninguém da equipe tenha assumido a conversa.
- "transferir": o cliente pede para falar com uma pessoa, reclama, tem um problema com pedido ou pagamento, ou o assunto exige um humano. Em "resposta" avise que chamou alguém da equipe e que, enquanto isso, você continua ajudando no que puder. "duvida" vazia. Se a equipe já foi chamada nesta conversa, não chame de novo: siga ajudando com "responder".
${brain.instructions?.trim() ? `\nORIENTAÇÕES DO DONO DO NEGÓCIO (siga sempre):\n${brain.instructions.trim()}\n` : ''}
${placePrompt(brain)}${extraInfo}
BASE DE CONHECIMENTO:
${brain.knowledge?.trim() || '(ainda vazia: use "perguntar_atendente" para qualquer informação sobre o negócio)'}`;
}

/** Histórico recente no formato da conversa com o Claude (cliente = user, negócio = assistant). */
function historyOf(contactId, extra = null) {
  const rows = db
    .prepare('SELECT direction, body, transcript FROM messages WHERE contact_id = ? AND COALESCE(deleted, 0) = 0 ORDER BY id DESC LIMIT 40')
    .all(contactId)
    .reverse();
  const out = [];
  for (const r of rows) {
    const role = r.direction === 'in' ? 'user' : 'assistant';
    const text = (r.transcript ? `[áudio do cliente, transcrito]: ${r.transcript}` : unsign(r.body)).slice(0, 2000);
    if (out.length && out[out.length - 1].role === role) out[out.length - 1].content += `\n${text}`;
    else out.push({ role, content: text });
  }
  while (out.length && out[0].role !== 'user') out.shift();
  if (extra) {
    if (out.length && out[out.length - 1].role === 'user') out[out.length - 1].content += `\n\n${extra}`;
    else out.push({ role: 'user', content: extra });
  }
  return out;
}

/** O que faltou na resposta ao cliente. Marcar, remarcar e cancelar têm texto pronto do sistema. */
const replyGap = (o) =>
  o.acao === 'perguntar_atendente' && !String(o.duvida || '').trim() ? 'Em "perguntar_atendente", "duvida" precisa ter a pergunta para o atendente.'
    : ['responder', 'perguntar_atendente', 'transferir'].includes(o.acao) && !String(o.resposta || '').trim() ? '"resposta" precisa ter a mensagem para o cliente.' : '';

async function decide(userId, brain, contactId, extra = null) {
  const messages = historyOf(contactId, extra);
  if (!messages.length || messages[messages.length - 1].role !== 'user') return null; // já foi respondido
  let info = await cnpjContext(userId, contactId).catch((e) => (console.warn('[ia] cnpj:', e.message), ''));
  let schema = REPLY_SCHEMA;
  const notes = ownerNotes(contactId);
  const waiting = db.prepare("SELECT * FROM ai_reschedules WHERE contact_id = ? AND status = 'aguardando' ORDER BY id DESC").get(contactId);
  if (waiting) info += `\nPEDIDO DE REMARCAÇÃO AGUARDANDO O RESPONSÁVEL: de ${waiting.from_when} para ${waiting.to_when}. Se o cliente perguntar, diga que está aguardando a confirmação do responsável. Não use "remarcar" para esse mesmo pedido; só se o cliente pedir outro horário.\n`;
  if (notes.length) info += `\nORIENTAÇÕES DO DONO SOBRE ESTE CLIENTE (siga; valem mais que a base):\n${notes.map((n) => `- ${n}`).join('\n')}\n`;
  // O dono mandou marcar algo com este cliente: a agenda vale aqui mesmo com "consultar e marcar" desligado.
  if (calOn(userId, brain) || (notes.length && calendarOn(userId))) {
    // Agenda fora do ar: a IA segue atendendo sem marcar horários.
    const a = await agendaText(userId).catch((e) => (console.warn('[ia] agenda:', e.message), null));
    // O Google encerrou a conexão agora (daqui em diante calendarOn é falso): avisa o dono uma vez só.
    if (!a && !calendarOn(userId)) tellOwner(userId, brain, '⚠️ *Google Agenda desconectada*\n\nO Google encerrou o acesso à sua agenda e eu parei de consultar e marcar horários. Abra *Atendente IA* no painel e clique em *Conectar Google Agenda*.').catch((e) => console.warn('[ia] avisar dono:', e.message));
    if (a) (info += agendaPrompt(a, brain, contactBookings(userId, contactId))), (schema = CAL_SCHEMA);
  }
  return ask({ system: replySystem(userId, brain, info), messages, maxTokens: 3000, effort: 'low', schema: withPlace(schema, brain), missing: replyGap });
}

/** Transcreve os áudios do cliente que ainda não foram respondidos. Devolve true se a última mensagem dele é um áudio. */
async function hearAudios(userId, contactId) {
  const rows = db
    .prepare(
      `SELECT m.id, m.transcript FROM messages m JOIN media md ON md.id = m.media_id
        WHERE m.contact_id = ? AND m.direction = 'in' AND md.mime LIKE 'audio/%'
          AND m.id > COALESCE((SELECT MAX(id) FROM messages WHERE contact_id = ? AND direction = 'out'), 0)
        ORDER BY m.id`
    )
    .all(contactId, contactId);
  const last = db.prepare("SELECT id FROM messages WHERE contact_id = ? AND direction = 'in' ORDER BY id DESC LIMIT 1").get(contactId);
  const lastIsAudio = !!rows.length && rows[rows.length - 1].id === last?.id;
  // Transcreve todos juntos. A última mensagem é áudio: espera (a IA precisa entender). O cliente já escreveu depois:
  // espera pouco e responde com o que tem (o resto continua transcrevendo).
  const jobs = Promise.all(rows.filter((r) => !r.transcript).map((r) => transcribeMessage(userId, contactId, r.id).catch((e) => console.warn('[ia] transcrever áudio:', e.message))));
  if (lastIsAudio) await jobs;
  else if ((await within(jobs, HEAR_WAIT_MS)) === 'timeout') console.warn(`[ia] transcrição passou de ${HEAR_WAIT_MS / 1000} s; respondendo sem esperar`);
  return lastIsAudio;
}

// shortcut: respostas longas (tabelas, listas) vão em texto; áudio só até este tamanho.
const VOICE_MAX_CHARS = 700;
/** A última resposta da IA nesta conversa foi um áudio? (para intercalar áudio e texto) */
const lastAiWasVoice = (contactId) =>
  !!db
    .prepare(
      `SELECT 1 FROM messages m JOIN media md ON md.id = m.media_id
        WHERE m.id = (SELECT MAX(id) FROM messages WHERE contact_id = ? AND direction = 'out' AND source = 'ai') AND md.mime LIKE 'audio/%'`
    )
    .get(contactId);
/** Voz das respostas em áudio: a escolhida no número ou, sem escolha, a mais recente da conta. null = não há voz clonada. */
function voiceOf(userId, brain) {
  const pick = brain.voice_id && db.prepare('SELECT id FROM voices WHERE id = ? AND user_id = ?').get(brain.voice_id, userId);
  return (pick || db.prepare('SELECT id FROM voices WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(userId))?.id || null;
}
const VOICE_MODES = ['auto', 'ratio', 'text', 'voice'];
const RATIO_SLOTS = [1, 4, 7]; // 3 de cada 10 respostas, espalhadas
/** Esta resposta vai em áudio? Devolve a voz ou null. heardAudio: o cliente acabou de mandar áudio. */
function replyVoice(userId, brain, contactId, heardAudio) {
  const voice = brain.voice_mode === 'text' ? null : voiceOf(userId, brain);
  if (!voice) return null;
  if (brain.voice_mode === 'voice') return voice;
  if (brain.voice_mode === 'ratio') {
    const n = db.prepare("SELECT COUNT(*) AS n FROM messages WHERE contact_id = ? AND direction = 'out' AND source = 'ai'").get(contactId).n;
    return RATIO_SLOTS.includes(n % 10) ? voice : null;
  }
  return heardAudio && !lastAiWasVoice(contactId) ? voice : null;
}
/** Manda a resposta da IA como mensagem de voz (voiceId) ou em texto. Se o áudio não der, manda em texto. */
async function sendReply(userId, contactId, text, voiceId) {
  const spoken = speakable(text);
  if (voiceId && spoken && spoken.length <= VOICE_MAX_CHARS) {
    try {
      // Motor de voz demorando (desligado): manda em texto para o cliente não ficar esperando.
      // shortcut: o áudio que passou do tempo continua sendo gerado (e conta tokens) e é descartado; cancelar o trabalho se pesar.
      const mediaId = await within(synthesize(userId, Number(voiceId), spoken), VOICE_WAIT_MS);
      if (mediaId === 'timeout') throw new Error(`a voz passou de ${VOICE_WAIT_MS / 1000} s; mandando em texto`);
      await sendMediaToContact(userId, contactId, mediaId, { caption: '', asVoice: true, speed: VOICE_SPEED, source: 'ai' });
      return;
    } catch (e) {
      console.warn('[ia] responder em áudio:', e.message);
    }
  }
  const cid = getContact(userId, contactId)?.connection_id;
  await sendToContact(userId, contactId, cid ? aiSigned(userId, brainRow(userId, cid), text) : text, 'ai');
}

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/**
 * O nome do cliente vai no máximo uma vez: se a IA já chamou o cliente pelo nome nesta conversa, tira o nome da
 * resposta nova (o modelo tende a copiar o próprio histórico, que repete o nome em toda mensagem).
 */
/** Tira gírias que o dono não quer na fala ("Fechou!"). No meio da frase, "fechou?" vira "combinado?". */
export function dropSlang(text) {
  const t = String(text || '')
    .replace(/(^|[\n.!?]\s*)fechou(\s+então)?\s*[!.,…]*\s*/giu, '$1')
    .replace(/,?\s*\bfechou\s*\?/giu, ', combinado?')
    .replace(/^\s*,\s*/, '')
    // "Certo!" para concordar vira "OK!" (o "certo" de "está tudo certo" fica).
    .replace(/(^|[\n.!?]\s*)certo(?=\s*[!.,…])/giu, '$1OK')
    .trim();
  return t.replace(/(^|[.!?]\s+)(\p{Ll})/gu, (_, a, c) => a + c.toUpperCase()) || text;
}

export function dropRepeatedName(contact, text, saidBefore = null) {
  const first = String(contact?.name || '').trim().split(/\s+/)[0].replace(/[^\p{L}'-]/gu, '');
  if (first.length < 3 || !text) return text;
  const name = new RegExp(`(?<![\\p{L}])${escRe(first)}(?![\\p{L}])`, 'iu');
  if (!name.test(text)) return text;
  const said = saidBefore ?? db
    .prepare("SELECT body FROM messages WHERE contact_id = ? AND direction = 'out' AND source = 'ai' ORDER BY id DESC LIMIT 30")
    .all(contact.id)
    .some((m) => name.test(unsign(m.body)));
  if (!said) return text;
  const n = escRe(first);
  const out = text
    .replace(new RegExp(`^(\\s*)${n}\\s*[,!:]?\\s*`, 'iu'), '$1') // "Luminax, consegui..." -> "consegui..."
    .replace(new RegExp(`\\s*,\\s*${n}(?![\\p{L}])(\\s*[,])?`, 'giu'), (m, c) => (c ? ',' : '')) // "Show, Luminax!" -> "Show!"
    .replace(new RegExp(`\\s+${n}(?=\\s*[!?.])`, 'giu'), '') // "Boa noite Luminax!" -> "Boa noite!"
    .replace(new RegExp(`(?<![\\p{L}])${n}(?![\\p{L}])\\s*,\\s*`, 'giu'), ''); // "... falar, Luminax, é só" restos
  const t = out.replace(/^\s*[,!]\s*/, '').replace(/ {2,}/g, ' ');
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : text;
}

/** Avisa uma vez quando os créditos da IA acabam. */
function creditsOut(userId) {
  publish(userId, 'ai', { credits_out: true });
}

// ---------- figurinhas: o cliente manda figurinha ou só emoji, a IA responde com outra figurinha do mesmo sentimento ----------
// A biblioteca se monta sozinha: cada figurinha que chega é vista uma vez pela IA (sentimento e se é adequada).
db.exec(`
  CREATE TABLE IF NOT EXISTS ai_stickers (
    id         INTEGER PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    media_id   INTEGER NOT NULL,
    hash       TEXT NOT NULL,
    mood       TEXT NOT NULL,
    ok         INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (user_id, hash)
  );
`);
const MOODS = ['risada', 'feliz', 'amor', 'obrigado', 'joinha', 'triste', 'surpresa', 'bravo', 'tchau', 'bom_dia', 'boa_noite', 'comemorando', 'pensando', 'outro'];
const MOOD_EMOJI = { risada: '😂', feliz: '😊', amor: '🥰', obrigado: '🙏😊', joinha: '👍', triste: '🥺', surpresa: '😮', bravo: '🙏', tchau: '👋😊', bom_dia: '☀️😊', boa_noite: '🌙😊', comemorando: '🎉', pensando: '🤔', outro: '😊' };
const EMOJI_MOOD = [
  [/[😂🤣😆😹😅]/u, 'risada'], [/[❤️😍🥰😘💖💕💗💓💞💙💚💜🧡🤍😻♥]/u, 'amor'], [/🙏/u, 'obrigado'], [/[👍👌🤙💪✅]/u, 'joinha'],
  [/[😢😭😞😔🥺😿💔]/u, 'triste'], [/[😮😱😲🤯😳]/u, 'surpresa'], [/[😡😠🤬👎]/u, 'bravo'], [/[👋]/u, 'tchau'],
  [/[🎉🥳🎊🍾]/u, 'comemorando'], [/[🤔🧐]/u, 'pensando'], [/[☀🌞🌅]/u, 'bom_dia'], [/[🌙😴🌛]/u, 'boa_noite'],
];
const ONLY_EMOJI = /^[\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{200D}\u{20E3}\s]+$/u;
const STICKER_SCHEMA = {
  type: 'object',
  properties: { sentimento: { type: 'string', enum: MOODS }, adequada: { type: 'boolean' } },
  required: ['sentimento', 'adequada'],
  additionalProperties: false,
};
const emojiMood = (t) => EMOJI_MOOD.find(([re]) => re.test(t))?.[1] || 'feliz';

/** Sentimento de uma figurinha (vista pela IA uma vez e guardada na biblioteca). */
async function stickerMood(userId, md) {
  const file = path.join(MEDIA_DIR, md.file);
  if (!fs.existsSync(file) || md.size > 4 * 1024 * 1024) return null;
  const buf = fs.readFileSync(file);
  const hash = crypto.createHash('sha256').update(buf).digest('hex');
  const known = db.prepare('SELECT * FROM ai_stickers WHERE user_id = ? AND hash = ?').get(userId, hash);
  if (known) return known;
  const r = await ask({
    system: 'Você classifica figurinhas (stickers) de WhatsApp para um atendimento comercial. Diga o sentimento principal dela e se é adequada para uma empresa mandar a um cliente (não é adequada se tiver palavrão, conteúdo sexual, violência, política, religião, deboche ofensivo ou o rosto de alguém em situação constrangedora).',
    messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/webp', data: buf.toString('base64') } }, { type: 'text', text: 'Classifique esta figurinha.' }] }],
    maxTokens: 200,
    schema: STICKER_SCHEMA,
  });
  aiCost(userId, 'ai_sticker', 'Viu uma figurinha', r.usd);
  const mood = MOODS.includes(r.out.sentimento) ? r.out.sentimento : 'outro';
  db.prepare('INSERT OR IGNORE INTO ai_stickers (user_id, media_id, hash, mood, ok) VALUES (?, ?, ?, ?, ?)').run(userId, md.id, hash, mood, r.out.adequada ? 1 : 0);
  return db.prepare('SELECT * FROM ai_stickers WHERE user_id = ? AND hash = ?').get(userId, hash);
}

/** O cliente mandou só figurinha ou só emoji (desde a última resposta): responde com figurinha (ou emoji). Devolve true se respondeu. */
async function stickerReply(userId, contact, cost) {
  const rows = db
    .prepare(
      `SELECT m.body, m.transcript, md.* , m.id AS msg_id FROM messages m LEFT JOIN media md ON md.id = m.media_id
        WHERE m.contact_id = ? AND m.direction = 'in' AND m.id > COALESCE((SELECT MAX(id) FROM messages WHERE contact_id = ? AND direction = 'out'), 0)
        ORDER BY m.id`
    )
    .all(contact.id, contact.id);
  const sticker = (r) => /^\[figurinha/.test(r.body || '') && /^image\/webp/.test(r.mime || '');
  const emoji = (r) => !r.mime && ONLY_EMOJI.test(String(r.body || '').trim());
  if (!rows.length || !rows.every((r) => sticker(r) || emoji(r))) return false;
  const last = rows[rows.length - 1];
  let mood = 'feliz';
  let sent = null;
  if (sticker(last)) {
    try {
      sent = await stickerMood(userId, last);
    } catch (e) {
      console.warn('[ia] figurinha:', e.message);
    }
    mood = sent?.mood || 'feliz';
  } else mood = emojiMood(last.body);
  // Outra figurinha do mesmo sentimento, que não seja a que o cliente mandou nem uma das últimas mandadas a ele.
  const pick = db
    .prepare(
      `SELECT s.media_id FROM ai_stickers s JOIN media md ON md.id = s.media_id
        WHERE s.user_id = ? AND s.ok = 1 AND s.mood = ? AND s.hash != ?
          AND s.media_id NOT IN (SELECT media_id FROM messages WHERE contact_id = ? AND direction = 'out' AND media_id IS NOT NULL ORDER BY id DESC LIMIT 5)
        ORDER BY RANDOM() LIMIT 1`
    )
    .get(userId, mood, sent?.hash || '', contact.id);
  try {
    if (pick) await sendMediaToContact(userId, contact.id, pick.media_id, { asSticker: true, source: 'ai' });
    else await sendToContact(userId, contact.id, MOOD_EMOJI[mood] || '😊', 'ai');
  } catch (e) {
    console.warn('[ia] responder figurinha:', e.message);
    await sendToContact(userId, contact.id, MOOD_EMOJI[mood] || '😊', 'ai');
  }
  aiSpend(userId, cost, 'ai_reply', `Figurinha para ${contact.name || contact.phone}`, 0);
  return true;
}

/** Responde o cliente agora. Com answer (resposta da equipe a uma dúvida), só escreve a resposta. Devolve true se mandou. */
async function replyNow(userId, contactId, extra = null, { answer = false } = {}) {
  const contact = getContact(userId, contactId);
  if (!contact || !(extra || aiHandles(userId, contact))) return false;
  const brain = brainRow(userId, contact.connection_id);
  const cost = platform().ai_reply_cost;
  try {
    aiCanSpend(userId, cost);
  } catch {
    creditsOut(userId);
    return false;
  }
  if (!extra && !answer && (await stickerReply(userId, contact, cost))) return true;
  if (brain.voice_mode !== 'text' && voiceOf(userId, brain)) zvWarm(); // liga o motor de voz enquanto transcreve e pensa na resposta
  const heardAudio = await hearAudios(userId, contact.id);
  let r;
  try {
    r = await decide(userId, brain, contact.id, extra);
  } catch (e) {
    aiCost(userId, 'ai_reply_fail', 'Falha ao responder', e.usd);
    throw e;
  }
  if (!r) return false;
  const out = r.out;
  aiSpend(userId, cost, 'ai_reply', `Resposta para ${contact.name || contact.phone}`, r.usd);
  const text = dropSlang(dropRepeatedName(contact, String(out.resposta || '').trim()));
  // O mapa vai logo depois da resposta. Se falhar, a conversa segue.
  const sendPlace = () => out.enviar_localizacao && placeOf(brain) && sendPlaceToContact(userId, contact.id, placeOf(brain)).catch((e) => console.warn('[ia] localização:', e.message));
  if (answer) {
    // Resposta da equipe: só a mensagem para o cliente (sem nova dúvida nem transferência).
    if (!text || out.acao !== 'responder') return false;
    // Cliente vinha falando por áudio: a resposta pode ir na voz clonada (seguindo o intercalar de áudio e texto).
    const lastIn = db.prepare("SELECT md.mime FROM messages m LEFT JOIN media md ON md.id = m.media_id WHERE m.contact_id = ? AND m.direction = 'in' ORDER BY m.id DESC LIMIT 1").get(contact.id);
    await sendReply(userId, contact.id, text, replyVoice(userId, brain, contact.id, /^audio\//.test(lastIn?.mime || '')));
    await sendPlace();
    return true;
  }
  if (['agendar', 'remarcar', 'cancelar_horario'].includes(out.acao)) {
    const r = await book(userId, contact, brain, out, text, heardAudio);
    await sendPlace();
    return r;
  }
  if (text) await sendReply(userId, contact.id, text, replyVoice(userId, brain, contact.id, heardAudio));
  await sendPlace();
  if (out.acao === 'perguntar_atendente') {
    // Sem a pergunta escrita, a dúvida é aberta mesmo assim: o cliente já ouviu "vou confirmar".
    await openQuestion(userId, contact, String(out.duvida || '').trim() || 'O que respondo para este cliente?', brain);
  } else if (out.acao === 'transferir') {
    await callTeam(userId, contact, brain);
  }
}

/** A IA decidiu marcar, remarcar ou cancelar: muda a Google Agenda e só então confirma ao cliente. */
async function book(userId, contact, brain, out, text, heardAudio) {
  const ag = out.agendamento || {};
  const who = contact.name || formatPhoneBr(contact.phone) || 'cliente';
  const voice = () => replyVoice(userId, brain, contact.id, heardAudio);
  // Remarcar: confere se o novo horário está livre e pergunta ao dono antes de mudar (ele aprova pelo WhatsApp).
  if (out.acao === 'remarcar' && String(brain.notify_phone || '').replace(/\D/g, '').length >= 10) {
    let c;
    try {
      c = await checkMove(userId, contact.id, { codigo: ag.codigo, inicio: ag.inicio, minutos: ag.minutos });
    } catch (e) {
      console.warn('[ia] conferir remarcação:', e.message);
      await sendReply(userId, contact.id, 'Não consegui mudar esse horário na agenda agora. Vou chamar alguém da equipe para resolver com você.', null);
      return callTeam(userId, contact, brain);
    }
    if (!c.ok) return sendReply(userId, contact.id, c.past ? 'Esse horário já passou. Qual outro dia e horário fica bom para você?' : 'Esse novo horário não está livre. Posso te sugerir outro?', voice());
    db.prepare("UPDATE ai_reschedules SET status = 'substituido' WHERE contact_id = ? AND status = 'aguardando'").run(contact.id);
    const { lastInsertRowid: id } = db
      .prepare('INSERT INTO ai_reschedules (user_id, contact_id, codigo, inicio, minutos, titulo, from_when, to_when) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(userId, contact.id, String(ag.codigo), String(ag.inicio), Number(ag.minutos) || 0, c.titulo || '', c.from, c.when);
    try {
      await tellOwner(userId, brain, `🔁 *Pedido de remarcação* (nº ${id}) · ${who}\n\n${c.titulo ? `${c.titulo}\n` : ''}De: ${c.from}\nPara: *${c.when}*\n\nO novo horário está livre na agenda. Pode remarcar? Responda *sim* ou *não* (se quiser, sugira outro horário).`);
    } catch (e) {
      console.warn('[ia] pedir aprovação da remarcação:', e.message);
      db.prepare("UPDATE ai_reschedules SET status = 'sem_dono' WHERE id = ?").run(id); // sem como perguntar: remarca direto, como antes
      return moveNow();
    }
    addContactEvent(userId, contact.id, 'note', `Pediu para remarcar de ${c.from} para ${c.when}: aguardando a confirmação do dono`);
    return sendReply(userId, contact.id, `Vou confirmar com o responsável se ${c.when} pode ficar e já te retorno, tá? 😊`, voice());
  }
  if (out.acao !== 'agendar') return moveNow();
  async function moveNow() {
    let r;
    try {
      r = out.acao === 'remarcar'
        ? await moveEvent(userId, contact.id, { codigo: ag.codigo, inicio: ag.inicio, minutos: ag.minutos })
        : await cancelEvent(userId, contact.id, { codigo: ag.codigo });
    } catch (e) {
      console.warn('[ia] mudar horário:', e.message);
      await sendReply(userId, contact.id, 'Não consegui mudar esse horário na agenda agora. Vou chamar alguém da equipe para resolver com você.', null);
      return callTeam(userId, contact, brain);
    }
    if (!r.ok) return sendReply(userId, contact.id, r.past ? 'Esse horário já passou. Qual outro dia e horário fica bom para você?' : 'Esse novo horário não está livre. Posso te sugerir outro?', voice());
    addContactEvent(userId, contact.id, 'note', out.acao === 'remarcar' ? `Horário remarcado na Google Agenda: de ${r.from} para ${r.when}` : `Horário cancelado na Google Agenda: ${r.when}`);
    return sendReply(userId, contact.id, text || (out.acao === 'remarcar' ? `Prontinho! Seu horário passou para ${r.when}.` : `Prontinho! Cancelei o seu horário de ${r.when}.`), voice());
  }
  let r;
  try {
    r = await bookEvent(userId, contact.id, {
      inicio: ag.inicio,
      minutos: ag.minutos || brain.cal_minutes || 60,
      titulo: ag.titulo || `Atendimento - ${who}`,
      descricao: `Marcado pela Atendente IA do Zayed AI no WhatsApp.\nCliente: ${who}${contact.phone ? `\nTelefone: ${formatPhoneBr(contact.phone)}` : ''}`,
    });
  } catch (e) {
    console.warn('[ia] marcar na agenda:', e.message);
    await sendReply(userId, contact.id, 'Não consegui registrar esse horário na agenda agora. Vou chamar alguém da equipe para confirmar com você.', null);
    return callTeam(userId, contact, brain);
  }
  if (!r.ok) {
    const msg = r.past ? 'Esse horário já passou. Qual outro dia e horário fica bom para você?' : 'Esse horário acabou de ser ocupado. Posso te sugerir outro?';
    await sendReply(userId, contact.id, msg, replyVoice(userId, brain, contact.id, heardAudio));
    return;
  }
  addContactEvent(userId, contact.id, 'note', `Horário marcado na Google Agenda: ${r.when}`);
  if (ownerNotes(contact.id).length) tellOwner(userId, brain, `📅 Marquei na agenda: *${ag.titulo || who}* · ${r.when}`).catch((e) => console.warn('[ia] avisar dono:', e.message));
  await sendReply(userId, contact.id, text || `Prontinho! Seu horário ficou marcado para ${r.when}.`, replyVoice(userId, brain, contact.id, heardAudio));
}

/**
 * Bloco "Zayed AI" das automações: responde a última mensagem do cliente com o que a IA aprendeu no WhatsApp.
 * Devolve { ok, acao } ou { ok: false, error } (sem IA, sem créditos, nada para responder).
 */
/** A IA pode responder esta conversa agora? (chave, plano, créditos e algo aprendido sobre o número) */
export function aiReady(userId, contact, connectionId = null) {
  if (!configured() || !planAllows(userId, 'ai_agent')) return false;
  const ai = aiState(userId);
  if (!ai.unlimited && ai.credits < platform().ai_reply_cost) return false;
  const ids = [contact?.connection_id, connectionId].filter(Boolean);
  const knows = (id) => !!db.prepare("SELECT 1 FROM ai_brains WHERE connection_id = ? AND user_id = ? AND TRIM(knowledge) <> ''").get(id, userId);
  if (ids.some(knows)) return true;
  // Simulador: usa o último número que a IA aprendeu.
  return !!contact?.is_test && !!db.prepare("SELECT 1 FROM ai_brains WHERE user_id = ? AND TRIM(knowledge) <> '' LIMIT 1").get(userId);
}

export async function aiFlowReply(userId, contact, { connectionId = null, instructions = '' } = {}) {
  if (!configured()) return { ok: false, error: 'A IA ainda não foi ativada na plataforma.' };
  if (!planAllows(userId, 'ai_agent')) return { ok: false, error: 'O plano não inclui o Atendente IA.' };
  const own = (id) => id && db.prepare('SELECT 1 FROM connections WHERE id = ? AND user_id = ?').get(id, userId) ? id : null;
  // O conhecimento do número da conversa; no simulador, o do número do fluxo ou o último que aprendeu.
  const cid = own(contact.connection_id) || own(connectionId) ||
    db.prepare("SELECT connection_id FROM ai_brains WHERE user_id = ? AND TRIM(knowledge) <> '' ORDER BY updated_at DESC LIMIT 1").get(userId)?.connection_id;
  if (!cid) return { ok: false, error: 'A IA ainda não aprendeu sobre nenhum número. Abra o Atendente IA e clique em Aprender com as conversas.' };
  const brain = { ...brainRow(userId, cid) };
  if (String(instructions).trim()) brain.instructions = [brain.instructions?.trim(), `Neste ponto da conversa: ${String(instructions).trim()}`].filter(Boolean).join('\n');
  const cost = platform().ai_reply_cost;
  try {
    aiCanSpend(userId, cost);
  } catch (e) {
    creditsOut(userId);
    return { ok: false, error: e.message };
  }
  let r;
  try {
    r = await decide(userId, brain, contact.id);
  } catch (e) {
    aiCost(userId, 'ai_reply_fail', 'Falha ao responder no fluxo', e.usd);
    return { ok: false, error: e.status ? e.message : 'A IA não conseguiu responder agora.' };
  }
  if (!r) return { ok: false, error: 'Não havia mensagem do cliente para a IA responder.' };
  const out = r.out;
  aiSpend(userId, cost, 'ai_flow', `Resposta no fluxo para ${contact.name || contact.phone}`, r.usd);
  const text = dropSlang(dropRepeatedName(contact, String(out.resposta || '').trim()));
  if (text) await sendToContact(userId, contact.id, aiSigned(userId, brain, text), 'ai');
  if (out.enviar_localizacao && placeOf(brain)) await sendPlaceToContact(userId, contact.id, placeOf(brain)).catch((e) => console.warn('[ia] localização:', e.message));
  // Não sabia: a dúvida vai para a equipe (aba Dúvidas). A resposta da equipe vai para o cliente e a IA aprende.
  if (out.acao === 'perguntar_atendente' && !contact.is_test) {
    await openQuestion(userId, contact, String(out.duvida || '').trim() || 'O que respondo para este cliente?', brain).catch((e) => console.error('[ia] dúvida no fluxo:', e.message));
  }
  return { ok: true, acao: out.acao };
}

/**
 * O cliente quer falar com uma pessoa: a IA chama a equipe, mas continua atendendo. O robô só para quando
 * alguém clica em "Assumir" na conversa. Chama no máximo 1 vez a cada 30 min por conversa.
 */
async function callTeam(userId, contact, brain) {
  const recent = db.prepare("SELECT 1 FROM contact_events WHERE contact_id = ? AND kind = 'ai_handoff' AND created_at > datetime('now', '-30 minutes')").get(contact.id);
  if (recent) return;
  autoAssign(userId, contact.id);
  addContactEvent(userId, contact.id, 'ai_handoff', 'A IA chamou a equipe e continua atendendo até alguém assumir');
  const phone = String(brain.notify_phone || '').replace(/\D/g, '');
  if (phone.length < 10) return;
  try {
    const admin = await adminContact(userId, contact.connection_id, phone);
    const said = db.prepare("SELECT body FROM messages WHERE contact_id = ? AND direction = 'in' ORDER BY id DESC LIMIT 1").get(contact.id)?.body || '';
    await sendToContact(userId, admin.id, `🙋 *Cliente pedindo atendente* · ${contact.name || formatPhoneBr(contact.phone)}${said ? `\n\n_O cliente escreveu: "${String(said).slice(0, 300)}"_` : ''}\n\nA IA continua respondendo até alguém abrir a conversa no Chat ao vivo e clicar em *Assumir*.\n\n💬 Ou me diga aqui o que fazer (ex.: _avise que podemos marcar a reunião e coloque na agenda_).`, 'ai');
  } catch (e) {
    console.warn('[ia] aviso de atendente:', e.message);
  }
}

async function openQuestion(userId, contact, question, brain) {
  const lastIn = db.prepare("SELECT body FROM messages WHERE contact_id = ? AND direction = 'in' ORDER BY id DESC LIMIT 1").get(contact.id)?.body || '';
  const { lastInsertRowid } = db
    .prepare('INSERT INTO ai_questions (user_id, connection_id, contact_id, question, client_text) VALUES (?, ?, ?, ?, ?)')
    .run(userId, contact.connection_id, contact.id, question.slice(0, 1000), lastIn.slice(0, 1000));
  const q = questionOut(db.prepare('SELECT * FROM ai_questions WHERE id = ?').get(lastInsertRowid));
  publish(userId, 'ai_question', { question: q });
  // A pergunta é interna: fica em Atendente IA › Dúvidas (e no aviso do WhatsApp da equipe), nunca na conversa do lead.
  // Pergunta direto no WhatsApp do administrador (o número em Atendente IA), pelo mesmo número da conversa.
  // A resposta dele por lá (texto, foto, documento ou áudio) volta para o cliente: ver adminReply.
  const phone = String(brain.notify_phone || '').replace(/\D/g, '');
  if (phone.length >= 10) {
    try {
      const admin = await adminContact(userId, contact.connection_id, phone);
      await askAdmin(userId, admin, db.prepare('SELECT * FROM ai_questions WHERE id = ?').get(lastInsertRowid));
    } catch (e) {
      console.warn('[ia] aviso da dúvida:', e.message);
    }
  }
}

/** Manda uma dúvida no WhatsApp do administrador e guarda a mensagem (para reconhecer a resposta citada). */
async function askAdmin(userId, admin, q) {
  const c = q.contact_id && getContact(userId, q.contact_id);
  const who = c ? c.name || formatPhoneBr(c.phone) : 'sem nome';
  const said = String(q.client_text || '').slice(0, 300);
  const text = `🤖 *Dúvida da IA* · cliente ${who}\n\n${q.question}${said ? `\n\n_O cliente escreveu: "${said}"_` : ''}\n\n👉 *Responda esta mensagem* (texto, foto, documento ou áudio) que eu passo para o cliente e aprendo a resposta.`;
  const m = await sendToContact(userId, admin.id, text, 'ai');
  db.prepare('UPDATE ai_questions SET notify_contact_id = ?, notify_msg_id = ? WHERE id = ?').run(admin.id, m?.id || null, q.id);
}

/**
 * A conversa com o administrador neste número: a IA acha o WhatsApp dele (com ou sem o 9), salva como contato
 * "Administrador" e guarda no Atendente IA. Na primeira vez, manda uma mensagem se apresentando.
 */
async function adminContact(userId, cid, phone, { hello = false } = {}) {
  const b = brainRow(userId, cid);
  const saved = b.notify_contact_id && getContact(userId, b.notify_contact_id);
  if (saved && samePhone(saved.phone, phone) && !hello) return saved;
  const found = await wa.findWhatsApp(cid, phone);
  if (!found.ok && found.reason === 'missing') throw fail(400, `O número ${formatPhoneBr(phone)} não tem WhatsApp. Confira o DDD e o número.`);
  const chatId = found.ok ? found.chatId : `${phone}@c.us`; // número desconectado agora: usa o endereço padrão
  const c = upsertWaContact(userId, chatId, null, String(chatId).endsWith('@c.us') ? chatId.replace(/@.*/, '') : phone, cid);
  if (!c.name) db.prepare('UPDATE contacts SET name = ? WHERE id = ?').run('Administrador (dúvidas da IA)', c.id);
  db.prepare('UPDATE ai_brains SET notify_contact_id = ? WHERE connection_id = ?').run(c.id, cid);
  if (hello) {
    const biz = db.prepare('SELECT name FROM users WHERE id = ?').get(userId)?.name || 'seu negócio';
    // Dúvidas que já estavam esperando (aba Dúvidas): a IA já tira com o administrador.
    const pending = db.prepare("SELECT * FROM ai_questions WHERE user_id = ? AND connection_id = ? AND status = 'open' AND notify_contact_id IS NULL ORDER BY id LIMIT 10").all(userId, cid);
    await sendToContact(userId, c.id, `👋 Olá! Aqui é o agente inteligente do atendimento de *${biz}*.\n\nA partir de agora, quando eu não souber responder um cliente, vou te perguntar por aqui. É só responder a mensagem da dúvida (texto, foto, documento ou áudio) que eu passo para o cliente e aprendo para as próximas vezes. 😉${pending.length ? `\n\nJá tenho ${pending.length === 1 ? '1 dúvida esperando' : `${pending.length} dúvidas esperando`}. Vou mandar agora: responda cada uma citando a mensagem dela.` : ''}`, 'ai');
    for (const q of pending) await askAdmin(userId, getContact(userId, c.id), q).catch((e) => console.warn('[ia] dúvida antiga:', e.message));
  }
  return getContact(userId, c.id);
}

const formatPhoneBr = (p) => String(p || '').replace(/^55(\d{2})(\d{4,5})(\d{4})$/, '($1) $2-$3');

/** Mesmo telefone? (aceita o 9 a mais ou a menos dos celulares do Brasil) */
const samePhone = (a, b) => {
  a = String(a || '').replace(/\D/g, ''); b = String(b || '').replace(/\D/g, '');
  if (!a || !b) return false;
  return a === b || (a.slice(-8) === b.slice(-8) && a.slice(0, 4) === b.slice(0, 4));
};

/**
 * O administrador respondeu pelo WhatsApp: se a mensagem é a resposta de uma dúvida aberta da IA, a resposta vai para
 * o cliente que perguntou (texto pela IA; foto, documento ou áudio encaminhado) e a IA aprende. Devolve true se tratou.
 */
async function answerByWhatsApp(userId, contact, text, { mediaId = null, quotedId = null, quotedWa = null } = {}) {
  const open = db.prepare("SELECT * FROM ai_questions WHERE user_id = ? AND status = 'open' AND notify_contact_id IS NOT NULL ORDER BY id DESC").all(userId);
  if (!open.length) {
    // O administrador escreveu de novo logo depois de responder (ex.: "já te respondi"): não é dúvida nem cliente.
    const done = db.prepare("SELECT 1 FROM ai_questions WHERE user_id = ? AND notify_contact_id = ? AND contact_id <> ? AND status = 'answered' AND answered_at > datetime('now', '-30 minutes') LIMIT 1").get(userId, contact.id, contact.id);
    if (!done) return false;
    await sendToContact(userId, contact.id, '👍 Não tem nenhuma dúvida aberta agora. Já passei sua última resposta para o cliente. Quando surgir uma nova, eu te pergunto por aqui.', 'ai').catch(() => {});
    return true;
  }
  const notifyOf = (q) => db.prepare('SELECT phone, wa_id FROM contacts WHERE id = ?').get(q.notify_contact_id) || {};
  const brainPhones = db.prepare("SELECT notify_phone FROM ai_brains WHERE user_id = ? AND notify_phone <> ''").all(userId).map((r) => r.notify_phone);
  // É o administrador: a mesma conversa, o mesmo telefone ou endereço do WhatsApp, ou o celular cadastrado no Atendente IA.
  const isAdmin = brainPhones.some((p) => samePhone(p, contact.phone));
  let mine = open.filter((q) => q.notify_contact_id === contact.id || isAdmin || samePhone(notifyOf(q).phone, contact.phone) || (contact.wa_id && notifyOf(q).wa_id === contact.wa_id));
  // Citou a mensagem da dúvida (vale mesmo se o WhatsApp mostrar o administrador com outro endereço, como "@lid").
  let quoted = null;
  if (quotedWa) {
    const stanza = String(quotedWa).split('_').pop();
    quoted = open.find((q) => {
      const w = q.notify_msg_id && db.prepare('SELECT wa_msg_id FROM messages WHERE id = ?').get(q.notify_msg_id)?.wa_msg_id;
      return w && (w === quotedWa || String(w).endsWith(`_${stanza}`) || String(w).split('_').pop() === stanza);
    });
    if (quoted && !mine.includes(quoted)) mine = [quoted, ...mine];
  }
  // O administrador também é o cliente da dúvida (ex.: testando com o próprio número): só vale como resposta se citar
  // a mensagem da dúvida; senão é uma mensagem de cliente normal e a IA responde.
  mine = mine.filter((x) => x.contact_id !== contact.id || x === quoted);
  if (!mine.length) return false;
  // Respondeu citando uma dúvida: é essa. Senão, a mais recente.
  const q = quoted || (quotedId && mine.find((x) => x.notify_msg_id === quotedId)) || mine[0];
  console.log(`[ia] resposta do administrador para a dúvida ${q.id}${mediaId ? ' (arquivo)' : ''}`);
  const client = q.contact_id && getContact(userId, q.contact_id);
  if (!client) return false;
  let media = mediaId ? db.prepare('SELECT * FROM media WHERE id = ? AND user_id = ?').get(mediaId, userId) : null;
  // Texto da mensagem sem o rótulo de arquivo ("[imagem]", "[documento: x.pdf]") que o sistema põe nas mídias.
  let caption = media ? String(text || '').replace(/^\[[^\]]*\]\n?/, '').trim() : String(text || '').trim();
  // Respondeu por áudio: a IA ouve e responde o cliente com as palavras dela (nunca encaminha a voz do administrador).
  if (media && /^audio\//.test(String(media.mime || ''))) {
    const msg = db.prepare("SELECT id FROM messages WHERE contact_id = ? AND media_id = ? AND direction = 'in' ORDER BY id DESC").get(contact.id, media.id);
    try {
      caption = String((await transcribeMessage(userId, contact.id, msg?.id)).transcript || '').trim();
    } catch (e) {
      console.warn('[ia] transcrever resposta do administrador:', e.message);
      caption = '';
    }
    if (!caption || caption === '(áudio sem fala)') {
      await sendToContact(userId, contact.id, `⚠️ Não consegui entender seu áudio${client.name ? ` sobre ${client.name}` : ''}. Pode mandar de novo ou escrever a resposta?`, 'ai').catch(() => {});
      return true;
    }
    media = null;
  }
  // O cliente fez várias perguntas e o administrador respondeu tudo numa mensagem só: fecha todas as dúvidas dele.
  const also = mine.filter((x) => x !== q && x.contact_id === q.contact_id).map((x) => x.id);
  try {
    if (media) {
      const kind = String(media.mime || '');
      await sendMediaToContact(userId, client.id, media.id, { caption: /^audio\//.test(kind) ? '' : caption, asVoice: /^audio\//.test(kind), source: 'ai' });
      const what = /^image\//.test(kind) ? 'uma imagem' : /^video\//.test(kind) ? 'um vídeo' : /^audio\//.test(kind) ? 'um áudio' : `o arquivo ${media.name || ''}`.trim();
      await answerQuestion(userId, userId, q.id, `[A equipe mandou ${what} para o cliente]${caption ? ` ${caption}` : ''}`, { silent: true, learn: !!caption, also });
    } else {
      await answerQuestion(userId, userId, q.id, caption, { also });
    }
  } catch (e) {
    await sendToContact(userId, contact.id, `⚠️ Não consegui passar a resposta para ${client.name || formatPhoneBr(client.phone)}: ${e.message}`, 'ai').catch(() => {});
    return true;
  }
  const rest = mine.length - 1 - also.length;
  await sendToContact(userId, contact.id, `✅ Pronto! Passei a resposta para ${client.name || formatPhoneBr(client.phone)} e aprendi para as próximas vezes.${rest ? `\n\nAinda ${rest === 1 ? 'tem 1 dúvida aberta' : `tem ${rest} dúvidas abertas`}. Para responder uma específica, responda (citando) a mensagem dela.` : ''}`, 'ai').catch(() => {});
  return true;
}

// ---------- assistente do dono (o WhatsApp pessoal cadastrado no Atendente IA) ----------
/** O cérebro do número em que esta conversa é o WhatsApp do dono (ou null). */
function ownerBrain(userId, contact) {
  const all = db.prepare("SELECT connection_id, notify_phone, notify_contact_id FROM ai_brains WHERE user_id = ? AND notify_phone <> ''").all(userId)
    .filter((b) => b.notify_contact_id === contact.id || samePhone(b.notify_phone, contact.phone));
  const b = all.find((x) => x.connection_id === contact.connection_id) || all[0];
  return b ? brainRow(userId, b.connection_id) : null;
}

async function tellOwner(userId, brain, text) {
  const phone = String(brain.notify_phone || '').replace(/\D/g, '');
  if (phone.length < 10) return;
  const admin = await adminContact(userId, brain.connection_id, phone);
  await sendToContact(userId, admin.id, text, 'ai');
}

/** Citou a mensagem de uma dúvida aberta? */
function quotesOpenQuestion(userId, quotedWa) {
  if (!quotedWa) return false;
  const stanza = String(quotedWa).split('_').pop();
  return db.prepare("SELECT m.wa_msg_id AS w FROM ai_questions q JOIN messages m ON m.id = q.notify_msg_id WHERE q.user_id = ? AND q.status = 'open' AND m.wa_msg_id IS NOT NULL").all(userId)
    .some(({ w }) => w === quotedWa || String(w).split('_').pop() === stanza);
}

const OWNER_TASK = {
  type: 'object',
  additionalProperties: false,
  required: ['tipo', 'duvida_id', 'cliente_id', 'texto', 'numero', 'inicio', 'minutos', 'titulo'],
  properties: {
    tipo: { type: 'string', enum: ['responder_duvida', 'avisar_cliente', 'marcar', 'remarcar', 'cancelar', 'aprovar_remarcacao', 'recusar_remarcacao'] },
    duvida_id: { type: 'integer' }, cliente_id: { type: 'integer' }, texto: { type: 'string' },
    numero: { type: 'integer' }, inicio: { type: 'string' }, minutos: { type: 'integer' }, titulo: { type: 'string' },
  },
};
const OWNER_SCHEMA = { type: 'object', additionalProperties: false, required: ['tarefas', 'resposta'], properties: { tarefas: { type: 'array', items: OWNER_TASK }, resposta: { type: 'string' } } };

function ownerSystem(userId, cal, open, clients, moves = []) {
  const biz = db.prepare('SELECT name FROM users WHERE id = ?').get(userId)?.name || 'o negócio';
  const nameOf = (c) => c?.name || formatPhoneBr(c?.phone) || 'sem nome';
  return `Você é o Zayed, assistente do DONO de ${biz}. Nesta conversa você fala com o dono pelo WhatsApp pessoal dele (ele não é cliente).

O que fazer:
- Leia as mensagens do dono que chegaram DEPOIS da sua última resposta e faça TODAS as tarefas pedidas, na ordem. Ele pode pedir duas ou mais coisas numa mensagem só ou em mensagens seguidas: cada uma vira um item em "tarefas". Nunca refaça tarefas de mensagens que você já respondeu.
- Tarefas:
  - "responder_duvida": responde uma DÚVIDA ABERTA. duvida_id = número dela; texto = a informação que o dono deu. Se ele respondeu sem dizer qual e só há uma aberta, é essa.
  - "avisar_cliente": um recado ou orientação do dono para um cliente (dos CLIENTES RECENTES ou das dúvidas). cliente_id; texto = a orientação escrita como instrução para você seguir com o cliente (ex.: "O dono aceitou a reunião. Combine dia e horário com o cliente e marque na agenda quando ele confirmar."). Você escreve a mensagem ao cliente depois, no tom do atendimento.
  - "marcar": cria um compromisso na agenda. inicio no formato AAAA-MM-DDTHH:MM (hora local), minutos, titulo. Se for com um cliente, cliente_id dele (e titulo com o nome, ex.: "Reunião com Maria").
  - "remarcar": numero = número do compromisso na AGENDA abaixo; o novo inicio (e minutos, se mudar).
  - "cancelar": numero = número do compromisso na AGENDA.
  - "aprovar_remarcacao" / "recusar_remarcacao": resposta do dono a um PEDIDO DE REMARCAÇÃO de cliente (lista abaixo). numero = nº do pedido (se só houver um e ele disser "sim"/"pode", é esse). Em "recusar_remarcacao", texto = o motivo ou o horário alternativo que o dono sugeriu (ou "").
  - Em "responder_duvida" e "avisar_cliente", texto é OBRIGATÓRIO: é só ele que chega ao cliente (o que você escreve em "resposta" vai só para o dono). O dono ainda não deu a informação: não crie a tarefa, pergunte em "resposta".
  - Campos que a tarefa não usa: 0 ou "".
- "Marque a reunião com o cliente" sem dia e hora: é "avisar_cliente" pedindo para combinar o horário e marcar (não invente horário).
- Perguntas sobre a agenda ("o que temos na quinta?", "como está a semana?"): responda em "resposta" usando a AGENDA, sem tarefa. Diga dia, horário e o título de cada compromisso.
- Faltou informação ou o cliente é ambíguo: não invente; pergunte em "resposta".
- "resposta": mensagem curta para o dono, em português do Brasil, com a formatação do WhatsApp. Diga o que você entendeu e vai fazer; não diga que deu certo (o sistema confere cada tarefa e manda o resultado logo abaixo).

AGENDA (Google Agenda do dono):
${cal ? `- Agora: ${cal.now} (fuso ${cal.tz}).\n${cal.text}` : '- A Google Agenda não está conectada. Para marcar ou consultar, o dono precisa conectar em Atendente IA › Conectar Google Agenda.'}

DÚVIDAS ABERTAS (clientes esperando resposta):
${open.length ? open.map((q) => `- dúvida ${q.id} · cliente ${q.contact_id} (${nameOf(getContact(userId, q.contact_id))}): ${q.question}${q.client_text ? ` | o cliente escreveu: "${String(q.client_text).slice(0, 200)}"` : ''}`).join('\n') : '- nenhuma'}

PEDIDOS DE REMARCAÇÃO (aguardando o dono):
${moves.length ? moves.map((m) => `- pedido ${m.id} · cliente ${m.contact_id} (${nameOf(getContact(userId, m.contact_id))}): ${m.titulo ? `${m.titulo}, ` : ''}de ${m.from_when} para ${m.to_when}`).join('\n') : '- nenhum'}

CLIENTES RECENTES (últimos 3 dias):
${clients.length ? clients.map((c) => `- cliente ${c.id} · ${nameOf(c)}${c.handoff ? ' · PEDIU ATENDENTE' : ''} · última mensagem: "${String(c.said || '').slice(0, 160)}"`).join('\n') : '- nenhum'}`;
}

const noText = (t) => ['responder_duvida', 'avisar_cliente'].includes(t.tipo) && !String(t.texto || '').trim();
const ownerGap = (o) => (o.tarefas?.some(noText) ? 'Há tarefa "responder_duvida" ou "avisar_cliente" com "texto" vazio. Se o dono deu a informação, escreva-a em "texto"; se não deu, tire a tarefa e pergunte em "resposta".' : '');

const ownerTimers = new Map(); // conversa do dono -> espera ele terminar de mandar as mensagens

/** O dono mandou mensagem: espera ele terminar (pode mandar várias seguidas) e faz tudo de uma vez. */
function ownerQueue(userId, contactId) {
  clearTimeout(ownerTimers.get(contactId));
  ownerTimers.set(contactId, setTimeout(() => {
    ownerTimers.delete(contactId);
    ownerRun(userId, contactId).catch((e) => {
      console.error('[ia] assistente do dono:', e.status ? e.message : e);
      const why = e.noBalance && isSuper(db.prepare('SELECT * FROM users WHERE id = ?').get(payer(userId)))
        ? 'Acabou o saldo (ou o limite de gasto) da conta da Anthropic, e a IA parou de responder. Recarregue em https://platform.claude.com/settings/billing e me mande a mensagem de novo.'
        : e.status ? e.message : 'Tente de novo em alguns minutos.';
      sendToContact(userId, contactId, `⚠️ Não consegui fazer isso agora. ${why}`, 'ai').catch(() => {});
    });
  }, DEBOUNCE_MS));
}

async function ownerRun(userId, contactId) {
  const contact = getContact(userId, contactId);
  const brain = contact && ownerBrain(userId, contact);
  if (!brain) return;
  const cost = platform().ai_reply_cost;
  try {
    aiCanSpend(userId, cost);
  } catch {
    creditsOut(userId);
    // Sem créditos: a resposta de uma dúvida ainda vai direto para o cliente (como antes); o resto espera a recarga.
    const last = db.prepare("SELECT body, media_id FROM messages WHERE contact_id = ? AND direction = 'in' ORDER BY id DESC LIMIT 1").get(contact.id);
    if (last && (await answerByWhatsApp(userId, contact, last.body, { mediaId: last.media_id }))) return;
    return sendToContact(userId, contact.id, '⚠️ Os créditos da IA acabaram. Recarregue no painel para eu voltar a te ajudar por aqui.', 'ai');
  }
  await hearAudios(userId, contact.id); // áudios do dono viram texto
  const messages = historyOf(contact.id);
  if (!messages.length || messages[messages.length - 1].role !== 'user') return;
  const cal = calendarOn(userId) ? await ownerAgenda(userId).catch((e) => (console.warn('[ia] agenda do dono:', e.message), null)) : null;
  const open = db.prepare("SELECT * FROM ai_questions WHERE user_id = ? AND status = 'open' ORDER BY id DESC LIMIT 15").all(userId);
  const moves = pendingMoves(userId);
  const clients = db.prepare(
    `SELECT c.id, c.name, c.phone, MAX(m.id) AS last FROM contacts c JOIN messages m ON m.contact_id = c.id
      WHERE c.user_id = ? AND c.id <> ? AND COALESCE(c.is_test, 0) = 0 AND m.direction = 'in' AND m.created_at > datetime('now', '-3 days')
      GROUP BY c.id ORDER BY last DESC LIMIT 20`
  ).all(userId, contact.id).map((c) => ({
    ...c,
    said: db.prepare("SELECT COALESCE(transcript, body) AS t FROM messages WHERE id = ?").get(c.last)?.t,
    handoff: !!db.prepare("SELECT 1 FROM contact_events WHERE contact_id = ? AND kind = 'ai_handoff' AND created_at > datetime('now', '-3 days')").get(c.id),
  }));
  let r;
  try {
    r = await ask({ system: ownerSystem(userId, cal, open, clients, moves), messages, maxTokens: 3000, effort: 'low', schema: OWNER_SCHEMA, missing: ownerGap, model: OWNER_MODEL });
  } catch (e) {
    aiCost(userId, 'ai_owner_fail', 'Falha no assistente do dono', e.usd);
    throw e;
  }
  aiSpend(userId, cost, 'ai_owner', 'Assistente do dono no WhatsApp', r.usd);
  const asked = Array.isArray(r.out.tarefas) ? r.out.tarefas : [];
  const tasks = asked.filter((t) => !noText(t));
  // Agenda primeiro: o recado ao cliente já pode dizer o horário marcado.
  const order = { marcar: 0, remarcar: 0, cancelar: 0, responder_duvida: 1, avisar_cliente: 2 };
  tasks.sort((a, b) => (order[a.tipo] ?? 3) - (order[b.tipo] ?? 3));
  const booked = new Map(); // cliente -> quando ficou marcado
  const done = [];
  for (const t of tasks) {
    try {
      done.push(await ownerTask(userId, brain, t, { cal, open, booked, moves }));
    } catch (e) {
      console.warn('[ia] tarefa do dono:', e.message);
      done.push(`⚠️ ${e.status ? e.message : 'Não consegui fazer uma das tarefas.'}`);
    }
  }
  if (tasks.length < asked.length) done.push('⚠️ Essa resposta ainda não foi para o cliente. Segure a mensagem da dúvida aqui na conversa, toque em *Responder* e escreva de novo.');
  const text = [String(r.out.resposta || '').trim(), done.filter(Boolean).join('\n')].filter(Boolean).join('\n\n');
  if (text) await sendToContact(userId, contact.id, text, 'ai');
}

async function ownerTask(userId, brain, t, { cal, open, booked, moves = [] }) {
  const nameOf = (c) => c.name || formatPhoneBr(c.phone) || 'cliente';
  const client = Number(t.cliente_id) > 0 ? getContact(userId, Number(t.cliente_id)) : null;
  if (Number(t.cliente_id) > 0 && !client) return '⚠️ Não achei esse cliente.';
  if (['marcar', 'remarcar', 'cancelar'].includes(t.tipo) && !cal) return '⚠️ A Google Agenda não está conectada. Conecte em Atendente IA › Conectar Google Agenda.';
  const bad = (x) => (x.past ? '⚠️ Esse horário já passou.' : '⚠️ Esse horário não está livre na agenda.');
  if (t.tipo === 'marcar') {
    const titulo = String(t.titulo || '').trim() || (client ? `Reunião com ${nameOf(client)}` : 'Compromisso');
    const x = await bookEvent(userId, client?.id || 0, {
      inicio: t.inicio,
      minutos: t.minutos || brain.cal_minutes || 60,
      titulo,
      descricao: `Marcado pelo dono no WhatsApp, pelo Zayed AI.${client ? `\nCliente: ${nameOf(client)}${client.phone ? ` · ${formatPhoneBr(client.phone)}` : ''}` : ''}`,
    });
    if (!x.ok) return `${bad(x)} (${titulo})`;
    if (client) booked.set(client.id, x.when), addContactEvent(userId, client.id, 'note', `Horário marcado na Google Agenda pelo dono: ${x.when}`);
    return `📅 Marcado: *${titulo}* · ${x.when}`;
  }
  if (t.tipo === 'remarcar' || t.tipo === 'cancelar') {
    const ev = cal.events[Number(t.numero) - 1];
    if (!ev) return '⚠️ Não achei esse compromisso na agenda.';
    if (t.tipo === 'cancelar') {
      const x = await ownerCancelEvent(userId, ev);
      return `🗑️ Cancelado: *${ev.title || 'compromisso'}* · ${x.when}`;
    }
    const x = await ownerMoveEvent(userId, ev, { inicio: t.inicio, minutos: t.minutos });
    return x.ok ? `🔁 Remarcado: *${ev.title || 'compromisso'}* · de ${x.from} para ${x.when}` : `${bad(x)} (${ev.title || 'compromisso'})`;
  }
  if (t.tipo === 'aprovar_remarcacao' || t.tipo === 'recusar_remarcacao') {
    const p = moves.find((x) => x.id === Number(t.numero)) || (moves.length === 1 ? moves[0] : null);
    if (!p) return '⚠️ Não achei esse pedido de remarcação.';
    const c = getContact(userId, p.contact_id);
    if (!c) return null;
    const cb = brainRow(userId, c.connection_id);
    if (t.tipo === 'recusar_remarcacao') {
      db.prepare("UPDATE ai_reschedules SET status = 'recusado' WHERE id = ?").run(p.id);
      addContactEvent(userId, c.id, 'note', `O dono não aprovou remarcar para ${p.to_when}`);
      const said = String(t.texto || '').trim();
      await replyNow(userId, c.id, `[Mensagem interna do dono do negócio, o cliente não vê: o horário de ${p.to_when} NÃO pode.${said ? ` O dono disse: "${said}".` : ''} Avise o cliente com educação que esse horário não vai dar e ofereça outro horário livre${said ? ' (ou o que o dono sugeriu)' : ''}. O horário atual dele (${p.from_when}) continua marcado.]`);
      return `❌ Avisei ${nameOf(c)} que ${p.to_when} não dá.`;
    }
    const x = await moveEvent(userId, c.id, { codigo: p.codigo, inicio: p.inicio, minutos: p.minutos });
    if (!x.ok) {
      db.prepare("UPDATE ai_reschedules SET status = 'falhou' WHERE id = ?").run(p.id);
      return `⚠️ ${p.to_when} não está mais livre na agenda. O horário de ${nameOf(c)} continua ${p.from_when}.`;
    }
    db.prepare("UPDATE ai_reschedules SET status = 'aprovado' WHERE id = ?").run(p.id);
    addContactEvent(userId, c.id, 'note', `Horário remarcado na Google Agenda (aprovado pelo dono): de ${x.from} para ${x.when}`);
    await sendReply(userId, c.id, `Tudo certo! O responsável confirmou: seu horário passou para ${x.when}. 😊`, replyVoice(userId, cb, c.id, false));
    return `🔁 Remarcado: ${nameOf(c)} · de ${x.from} para ${x.when}`;
  }
  if (t.tipo === 'responder_duvida') {
    const q = open.find((x) => x.id === Number(t.duvida_id)) || (open.length === 1 ? open[0] : null);
    if (!q) return '⚠️ Não achei essa dúvida (talvez já tenha sido respondida).';
    if (q.done) return null; // já respondida junto com outra dúvida do mesmo cliente
    const c = getContact(userId, q.contact_id);
    // O cliente fez várias perguntas: a mesma resposta fecha todas as dele.
    const also = open.filter((x) => x !== q && x.contact_id === q.contact_id && !x.done);
    await answerQuestion(userId, userId, q.id, String(t.texto || '').trim(), { also: also.map((x) => x.id) });
    for (const x of [q, ...also]) x.done = true;
    return `✅ Respondi ${c ? nameOf(c) : 'o cliente'} e aprendi a resposta.`;
  }
  if (t.tipo === 'avisar_cliente') {
    if (!client) return '⚠️ Não identifiquei para qual cliente é o recado.';
    const note = String(t.texto || '').trim().slice(0, 1000);
    if (!note) return null;
    db.prepare('INSERT INTO ai_owner_notes (user_id, contact_id, note) VALUES (?, ?, ?)').run(userId, client.id, note);
    addContactEvent(userId, client.id, 'note', `Orientação do dono: ${note}`);
    const outs = () => db.prepare("SELECT COUNT(*) AS n FROM messages WHERE contact_id = ? AND direction = 'out'").get(client.id).n;
    const before = outs();
    const when = booked.get(client.id);
    await replyNow(userId, client.id, `[Mensagem interna do dono do negócio, o cliente não vê: "${note}"${when ? ` Já está marcado para ${when}.` : ''} Siga essa orientação agora: escreva para o cliente retomando a conversa.${when ? ' Diga só que está marcado para esse dia e horário (sem falar em agenda) e pergunte se pode ajudar em mais alguma coisa.' : ''}]`);
    return outs() > before ? `✅ Avisei ${nameOf(client)}.` : `⚠️ Não consegui falar com ${nameOf(client)} agora (veja a conversa no Chat ao vivo).`;
  }
  return null;
}

/**
 * Mensagem que chega antes da IA e dos fluxos. No WhatsApp do dono: citou uma dúvida (ou mandou arquivo) = resposta
 * da dúvida, como antes; qualquer outra mensagem = assistente do dono (várias tarefas, agenda, recados para clientes).
 */
async function adminReply(userId, contact, text, opts = {}) {
  const brain = ownerBrain(userId, contact);
  if (!brain || !configured()) return answerByWhatsApp(userId, contact, text, opts);
  const media = opts.mediaId ? db.prepare('SELECT mime FROM media WHERE id = ? AND user_id = ?').get(opts.mediaId, userId) : null;
  if ((media && !/^audio\//.test(String(media.mime || ''))) || quotesOpenQuestion(userId, opts.quotedWa)) {
    if (await answerByWhatsApp(userId, contact, text, opts)) return true;
  }
  ownerQueue(userId, contact.id);
  return true;
}
setInboundHook(adminReply);

function questionOut(q) {
  const c = q.contact_id ? db.prepare('SELECT id, name, phone FROM contacts WHERE id = ?').get(q.contact_id) : null;
  const by = q.answered_by ? db.prepare('SELECT name FROM users WHERE id = ?').get(q.answered_by)?.name : null;
  return { ...q, contact: c, answered_by_name: by || null };
}

/** O atendente respondeu: a IA guarda no conhecimento e responde o cliente. */
async function answerQuestion(userId, memberId, id, answer, { silent = false, learn = true, also = [] } = {}) {
  const q = db.prepare('SELECT * FROM ai_questions WHERE id = ? AND user_id = ?').get(Number(id), userId);
  if (!q) throw fail(404, 'Dúvida não encontrada.');
  if (q.status !== 'open') throw fail(409, 'Esta dúvida já foi respondida.');
  const a = String(answer || '').trim().slice(0, 2000);
  if (!a) throw fail(400, 'Escreva a resposta.');
  // also: outras dúvidas abertas do mesmo cliente que a mesma resposta cobre.
  const others = also.map((x) => db.prepare("SELECT * FROM ai_questions WHERE id = ? AND user_id = ? AND contact_id = ? AND status = 'open'").get(Number(x), userId, q.contact_id)).filter(Boolean);
  const all = [q, ...others];
  for (const x of all) db.prepare("UPDATE ai_questions SET answer = ?, status = 'answered', answered_by = ?, answered_at = datetime('now') WHERE id = ?").run(a, memberId, x.id);
  const asked = all.map((x) => x.question).join(' / ');
  if (q.connection_id && learn) {
    const b = brainRow(userId, q.connection_id);
    const title = '## Respostas confirmadas pelo atendente';
    const entry = `- Pergunta: ${asked}\n  Resposta: ${a}`;
    const k = b.knowledge.includes(title) ? `${b.knowledge.trimEnd()}\n${entry}` : `${b.knowledge.trimEnd()}\n\n${title}\n${entry}`;
    db.prepare("UPDATE ai_brains SET knowledge = ?, updated_at = datetime('now') WHERE connection_id = ?").run(k.trim().slice(-MAX_KNOWLEDGE), q.connection_id);
  }
  for (const x of all) publish(userId, 'ai_question', { question: questionOut(db.prepare('SELECT * FROM ai_questions WHERE id = ?').get(x.id)) });
  // A resposta sempre volta para o cliente que perguntou, mesmo com a conversa em atendimento.
  const contact = q.contact_id && getContact(userId, q.contact_id);
  if (!contact || silent || contact.is_test) return;
  const note = all.length > 1
    ? `[Mensagem interna da equipe, o cliente não vê. As dúvidas ${all.map((x) => `"${x.question}"`).join(', ')} foram respondidas juntas: "${a}". Agora escreva UMA mensagem para o cliente respondendo todas elas com essas informações, retomando a conversa. Use a ação "responder".]`
    : `[Mensagem interna da equipe, o cliente não vê. A dúvida "${q.question}" foi respondida: "${a}". Agora escreva para o cliente com essa informação, retomando a conversa. Use a ação "responder".]`;
  const sent = await replyNow(userId, contact.id, note, { answer: true }).catch((e) => (console.error('[ia] responder depois da dúvida:', e.status ? e.message : e), false));
  if (!sent) {
    // A IA não conseguiu escrever (sem créditos, falha, ou não quis responder): a resposta da equipe vai como está.
    console.warn(`[ia] dúvida ${q.id}: IA não respondeu, mandando a resposta da equipe direto ao cliente`);
    await sendToContact(userId, contact.id, memberId ? a : aiSigned(userId, brainRow(userId, contact.connection_id), a), 'ai', { sentBy: memberId || null });
  }
}

// ---------- fluxo sugerido ----------
const FLOW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['nome', 'boas_vindas', 'pergunta', 'opcoes'],
  properties: {
    nome: { type: 'string' },
    boas_vindas: { type: 'string' },
    pergunta: { type: 'string' },
    opcoes: {
      type: 'array',
      items: { type: 'object', additionalProperties: false, required: ['titulo', 'resposta'], properties: { titulo: { type: 'string' }, resposta: { type: 'string' } } },
    },
  },
};

const REPORT_SAMPLE = 120000; // caracteres das conversas lidas que vão para o relatório
const REPORT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['resumo', 'aprendizados', 'perguntas', 'duvidas', 'objecoes', 'dicas_fluxo', 'fluxo'],
  properties: {
    resumo: { type: 'string' },
    aprendizados: { type: 'array', items: { type: 'string' } },
    perguntas: { type: 'array', items: { type: 'string' } },
    duvidas: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['duvida', 'conversas', 'resposta'],
        properties: { duvida: { type: 'string' }, conversas: { type: 'integer' }, resposta: { type: 'string' } },
      },
    },
    objecoes: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['objecao', 'conversas', 'como_contornar'],
        properties: { objecao: { type: 'string' }, conversas: { type: 'integer' }, como_contornar: { type: 'string' } },
      },
    },
    dicas_fluxo: { type: 'array', items: { type: 'string' } },
    fluxo: FLOW_SCHEMA,
  },
};

/** Depois de ler: conta o que identificou, sugere perguntas para testar e cria o fluxo na Automação (uma vez). */
async function learnReport(userId, cid, sample, chats, { makeFlow = true } = {}) {
  const b = brainRow(userId, cid);
  if (!b.knowledge.trim()) return null;
  let r;
  try {
    r = await ask({
      system: `Você é o Atendente IA de um WhatsApp comercial e acabou de ler ${chats} ${chats === 1 ? 'conversa' : 'conversas'} entre o negócio e os clientes.
Responda em português do Brasil, falando com o dono do negócio, em primeira pessoa ("Li…", "Percebi…"):
- resumo: 1 ou 2 frases dizendo o que você identificou nessas conversas (o que o negócio vende e o que os clientes mais perguntam).
- aprendizados: de 3 a 6 frases curtas, cada uma com algo concreto que você aprendeu (produto, preço, prazo, regra, jeito de falar). Comece com "Aprendi que…" ou "Vi que…". Só o que está nas conversas ou na base.
- perguntas: 3 perguntas curtas que um cliente faria sobre esses assuntos, para o dono me testar. Escreva como o cliente escreveria no WhatsApp.
- duvidas: as dúvidas que os clientes mais fizeram nessas conversas (até 10), da mais repetida para a menos. Para cada uma: a dúvida escrita de forma curta e geral (ex.: "Qual o preço do bronzeamento?"), em quantas das conversas lidas ela apareceu (conte de verdade, mínimo 1) e a resposta que o negócio dá (pela base ou pelas conversas; se o negócio não respondeu ou não sabemos, escreva "Sem resposta nas conversas").
- objecoes: as objeções dos clientes (até 8), da mais repetida para a menos: o que travou ou atrasou a compra (preço alto, "vou pensar", prazo, frete, desconfiança, comparar com concorrente…). Para cada uma: a objeção curta, em quantas conversas apareceu e como contornar, com uma frase pronta que o atendente ou o robô pode mandar, usando só informações verdadeiras da base. Se não houve objeções, devolva a lista vazia.
- dicas_fluxo: de 2 a 5 dicas curtas e práticas para o fluxo de automação ficar mais assertivo com base nessas dúvidas e objeções (ex.: "Coloque o preço já na primeira resposta: 4 de 5 clientes perguntaram").
- fluxo: o fluxo de boas-vindas do WhatsApp: mensagem de boas-vindas curta (pode usar {{primeiro_nome}}), uma pergunta de menu e de 3 a 6 opções com os assuntos que os clientes mais procuram. Cada opção tem um título curto (até 24 caracteres) e a resposta completa, usando só informações da base. Não inclua a opção de falar com atendente (ela é adicionada depois). Formatação do WhatsApp (*negrito*).
Nunca cite nomes, telefones ou dados pessoais de clientes.`,
      messages: [{ role: 'user', content: `BASE DE CONHECIMENTO:\n${b.knowledge}\n\nCONVERSAS LIDAS AGORA (trecho):\n${String(sample).slice(0, 30000)}` }],
      maxTokens: 8000,
      effort: 'medium',
      schema: REPORT_SCHEMA,
    });
  } catch (e) {
    aiCost(userId, 'ai_report', 'Falha no resumo da leitura', e.usd);
    throw e;
  }
  aiCost(userId, 'ai_report', 'Resumo da leitura e fluxo', r.usd); // faz parte da leitura: não gasta créditos
  const o = r.out;
  // Cria o fluxo só se este número ainda não tem um fluxo da IA (não mexe no que a pessoa já editou).
  let flow = b.flow_id ? db.prepare('SELECT id, name FROM flows WHERE id = ? AND user_id = ?').get(b.flow_id, userId) : null;
  let created = false;
  if (!flow && makeFlow && planAllows(userId, 'flows')) {
    flow = createFlow(userId, cid, o.fluxo);
    created = true;
    db.prepare('UPDATE ai_brains SET flow_id = ? WHERE connection_id = ?').run(flow.id, cid);
  }
  const report = {
    chats,
    resumo: String(o.resumo || '').slice(0, 600),
    aprendizados: (o.aprendizados || []).map((x) => String(x).slice(0, 300)).filter(Boolean).slice(0, 6),
    perguntas: (o.perguntas || []).map((x) => String(x).slice(0, 200)).filter(Boolean).slice(0, 3),
    duvidas: (o.duvidas || [])
      .map((x) => ({ duvida: String(x.duvida || '').slice(0, 200), conversas: Math.max(1, Math.min(chats, Math.round(Number(x.conversas) || 1))), resposta: String(x.resposta || '').slice(0, 600) }))
      .filter((x) => x.duvida).sort((a, z) => z.conversas - a.conversas).slice(0, 10),
    objecoes: (o.objecoes || [])
      .map((x) => ({ objecao: String(x.objecao || '').slice(0, 200), conversas: Math.max(1, Math.min(chats, Math.round(Number(x.conversas) || 1))), como_contornar: String(x.como_contornar || '').slice(0, 600) }))
      .filter((x) => x.objecao).sort((a, z) => z.conversas - a.conversas).slice(0, 8),
    dicas_fluxo: (o.dicas_fluxo || []).map((x) => String(x).slice(0, 300)).filter(Boolean).slice(0, 5),
    flow: flow ? { id: flow.id, name: flow.name, created } : null,
    at: new Date().toISOString(),
  };
  db.prepare('UPDATE ai_brains SET report = ? WHERE connection_id = ?').run(JSON.stringify(report), cid);
  return report;
}

async function suggestFlow(userId, cid) {
  const b = brainRow(userId, cid);
  if (!b.knowledge.trim()) throw fail(409, 'A IA ainda não aprendeu nada sobre este número. Clique em "Aprender com as conversas" primeiro.');
  const cost = platform().ai_reply_cost * 3;
  aiCanSpend(userId, cost);
  let f;
  try {
    const r = await ask({
      system: `Você monta o fluxo de boas-vindas de um WhatsApp comercial a partir da base de conhecimento do negócio.
Crie: uma mensagem de boas-vindas curta (pode usar {{primeiro_nome}} para o nome do cliente), uma pergunta de menu e de 3 a 6 opções com os assuntos que os clientes mais procuram (produtos, preços, como funciona, entrega, pagamento...).
Cada opção tem um título curto (até 24 caracteres) e a resposta completa que o cliente recebe ao escolher, usando só informações da base. Não inclua a opção de falar com atendente (ela é adicionada depois).
Português do Brasil, tom do negócio, formatação do WhatsApp (*negrito*).`,
      messages: [{ role: 'user', content: `BASE DE CONHECIMENTO:\n${b.knowledge}` }],
      maxTokens: 8000,
      effort: 'medium',
      schema: FLOW_SCHEMA,
    });
    aiSpend(userId, cost, 'ai_flow', 'Montou um fluxo de boas-vindas', r.usd);
    f = r.out;
  } catch (e) {
    aiCost(userId, 'ai_flow', 'Falha ao montar o fluxo', e.usd);
    throw e;
  }
  return createFlow(userId, cid, f);
}

/** Grava o fluxo de boas-vindas (como rascunho, desligado) a partir do que a IA montou. */
function createFlow(userId, cid, f) {
  const opts = (f.opcoes || []).slice(0, 6).filter((o) => o.titulo?.trim() && o.resposta?.trim());
  const nodes = [
    { id: 'start', type: 'start', x: 80, y: 200, data: { trigger: 'keyword', keywords: 'oi, olá, ola, bom dia, boa tarde, boa noite, menu', match: 'contains', connection_id: cid } },
    { id: 'n1', type: 'message', x: 400, y: 160, data: { text: String(f.boas_vindas || '').slice(0, 2000) } },
    {
      id: 'n2', type: 'options', x: 720, y: 140,
      data: {
        text: String(f.pergunta || 'Como posso ajudar?').slice(0, 500),
        variable: 'assunto',
        options: [...opts.map((o, i) => ({ id: `o${i + 1}`, label: o.titulo.trim().slice(0, 40) })), { id: 'oh', label: 'Falar com um atendente' }],
      },
    },
  ];
  const edges = [
    { id: 'e1', source: 'start', sourceHandle: 'out', target: 'n1' },
    { id: 'e2', source: 'n1', sourceHandle: 'out', target: 'n2' },
  ];
  opts.forEach((o, i) => {
    nodes.push({ id: `r${i + 1}`, type: 'message', x: 1080, y: 20 + i * 150, data: { text: o.resposta.trim().slice(0, 3000) } });
    edges.push({ id: `eo${i + 1}`, source: 'n2', sourceHandle: `o${i + 1}`, target: `r${i + 1}` });
  });
  nodes.push({ id: 'h1', type: 'handoff', x: 1080, y: 20 + opts.length * 150, data: { text: 'Certo! Vou chamar alguém da equipe para continuar com você.' } });
  edges.push({ id: 'eoh', source: 'n2', sourceHandle: 'oh', target: 'h1' });
  const conn = connectionOf(userId, cid);
  const name = `${String(f.nome || 'Boas-vindas').trim().slice(0, 50)} (IA · ${conn.name})`.slice(0, 80);
  const { lastInsertRowid } = db.prepare('INSERT INTO flows (user_id, name, graph) VALUES (?, ?, ?)').run(userId, name, JSON.stringify({ nodes, edges }));
  return { id: Number(lastInsertRowid), name };
}

// ---------- rotas ----------
export const aiRouter = Router();
aiRouter.use(requireAuth, roleGuard, planGate);

const wrap = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (!err.status) console.error(err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Erro interno. Tente novamente.' });
  }
};

function brainOut(userId, conn) {
  const b = brainRow(userId, conn.id);
  const pending = db
    .prepare(
      `SELECT COUNT(*) AS n FROM messages m JOIN contacts c ON c.id = m.contact_id
        WHERE c.connection_id = ? AND c.is_test = 0 AND m.id > ? AND NOT (m.direction = 'out' AND m.source IN ('flow', 'ai'))`
    )
    .get(conn.id, b.learned_until).n;
  const open = db.prepare("SELECT COUNT(*) AS n FROM ai_questions WHERE connection_id = ? AND status = 'open'").get(conn.id).n;
  return {
    connection_id: conn.id, name: conn.name, phone: conn.phone, kind: conn.kind || 'qr', wa_ai: !!conn.wa_ai,
    enabled: !!b.enabled, knowledge: b.knowledge, instructions: b.instructions, notify_phone: b.notify_phone, voice_id: voiceOf(userId, b), voice_mode: VOICE_MODES.includes(b.voice_mode) ? b.voice_mode : 'auto', cal_on: !!b.cal_on, cal_minutes: b.cal_minutes || 60, place: placeOf(b), sign_title: b.sign_title, ai_name: b.ai_name, business: businessOf(userId),
    learned_msgs: b.learned_msgs, learned_at: b.learned_at, pending, open_questions: open,
    job: running.has(conn.id) ? jobOf(b) : ['done', 'error', 'canceled'].includes(jobOf(b)?.step) ? jobOf(b) : null,
    report: (() => {
      try {
        return JSON.parse(b.report || 'null');
      } catch {
        return null;
      }
    })(),
  };
}

aiRouter.get('/ai/brains', (req, res) => {
  if (configured() && planAllows(req.user.id, 'ai_agent')) aiTrialGrant(req.user.id); // primeira visita: créditos do teste grátis
  const conns = db.prepare('SELECT * FROM connections WHERE user_id = ? ORDER BY id').all(req.user.id);
  res.json({
    configured: configured(),
    allowed: planAllows(req.user.id, 'ai_agent'),
    reply_cost: platform().ai_reply_cost,
    learn_cost: platform().ai_learn_cost,
    learn_max: platform().ai_learn_max,
    ...aiState(req.user.id),
    brains: conns.map((c) => brainOut(req.user.id, c)),
    voices: db.prepare('SELECT id, name FROM voices WHERE user_id = ? ORDER BY id DESC').all(req.user.id),
  });
});

aiRouter.put('/ai/brains/:cid', wrap(async (req, res) => {
  const conn = connectionOf(req.user.id, req.params.cid);
  const b = brainRow(req.user.id, conn.id);
  const body = req.body || {};
  if (body.enabled) {
    requireFeature(req.user.id, 'ai_agent');
    if (!configured()) claude(); // explica que falta a chave
    aiCanSpend(req.user.id, 1); // ativar exige créditos (o adicional é pago à parte)
  }
  // O celular com WhatsApp do administrador é obrigatório: é para lá que a IA manda as dúvidas.
  const phone = body.notify_phone !== undefined ? String(body.notify_phone).replace(/\D/g, '').slice(0, 15) : b.notify_phone;
  const willBeOn = body.enabled !== undefined ? !!body.enabled : !!b.enabled;
  if (willBeOn && phone.length < 12) throw fail(400, 'Cadastre o seu celular principal com WhatsApp (com DDI e DDD, ex.: 5571999999999). É para ele que a IA manda as dúvidas que não souber responder.');
  // Celular novo: a IA acha o WhatsApp do administrador, salva a conversa e se apresenta por lá.
  let greeted = false;
  if (phone && phone.length >= 12 && (!samePhone(phone, b.notify_phone) || !b.notify_contact_id)) {
    if (samePhone(phone, conn.phone)) throw fail(400, 'Use outro celular: este é o próprio número conectado, e ele não consegue mandar mensagem para ele mesmo.');
    await adminContact(req.user.id, conn.id, phone, { hello: true });
    greeted = true;
  }
  const val = (k, max) => (body[k] !== undefined ? String(body[k]).slice(0, max) : b[k]);
  if (body.voice_id !== undefined) {
    const vid = Number(body.voice_id) || null;
    if (vid && !db.prepare('SELECT 1 FROM voices WHERE id = ? AND user_id = ?').get(vid, req.user.id)) throw fail(404, 'Essa voz não existe mais. Escolha outra.');
    db.prepare('UPDATE ai_brains SET voice_id = ? WHERE connection_id = ?').run(vid, conn.id);
  }
  if (body.cal_on !== undefined) {
    if (body.cal_on && !calendarOn(req.user.id)) throw fail(400, 'Conecte a Google Agenda primeiro.');
    db.prepare('UPDATE ai_brains SET cal_on = ? WHERE connection_id = ?').run(body.cal_on ? 1 : 0, conn.id);
  }
  if (body.cal_minutes !== undefined) db.prepare('UPDATE ai_brains SET cal_minutes = ? WHERE connection_id = ?').run(Math.max(5, Math.min(600, Math.round(Number(body.cal_minutes) || 60))), conn.id);
  if (body.sign_title !== undefined) db.prepare('UPDATE ai_brains SET sign_title = ? WHERE connection_id = ?').run(SIGN_TITLES.includes(body.sign_title) ? body.sign_title : '', conn.id);
  if (body.ai_name !== undefined) db.prepare('UPDATE ai_brains SET ai_name = ? WHERE connection_id = ?').run(String(body.ai_name ?? '').replace(/[*\s]+/g, ' ').trim().slice(0, 40), conn.id);
  if (body.place !== undefined) {
    let place = '';
    if (body.place) {
      const clean = (v, max) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, max);
      const address = clean(body.place.address, 300);
      const point = clean(body.place.point, 2000);
      if (!address && !point) throw fail(400, 'Preencha o endereço ou o ponto no mapa.');
      const name = clean(body.place.name, 100) || db.prepare('SELECT name FROM users WHERE id = ?').get(req.user.id).name;
      place = JSON.stringify({ name, address, ...(point ? await resolvePoint(point) : { lat: null, lng: null, url: '' }) });
    }
    db.prepare('UPDATE ai_brains SET place = ? WHERE connection_id = ?').run(place, conn.id);
  }
  if (body.voice_mode !== undefined) db.prepare('UPDATE ai_brains SET voice_mode = ? WHERE connection_id = ?').run(VOICE_MODES.includes(body.voice_mode) ? body.voice_mode : 'auto', conn.id);
  db.prepare("UPDATE ai_brains SET enabled = ?, knowledge = ?, instructions = ?, notify_phone = ?, updated_at = datetime('now') WHERE connection_id = ?").run(
    body.enabled !== undefined ? (body.enabled ? 1 : 0) : b.enabled,
    val('knowledge', MAX_KNOWLEDGE),
    val('instructions', 4000),
    phone,
    conn.id
  );
  if (body.enabled) db.prepare('UPDATE connections SET wa_ai = 0 WHERE id = ?').run(conn.id); // o Atendente IA Zayed assume
  res.json({ ...brainOut(req.user.id, db.prepare('SELECT * FROM connections WHERE id = ?').get(conn.id)), greeted });
}));

// Relatório da última leitura de cada número (dúvidas e objeções dos clientes), para o Ao vivo e a Automação.
aiRouter.get('/ai/reports', (req, res) => {
  const rows = db
    .prepare("SELECT c.id, c.name, c.phone, b.report, TRIM(COALESCE(b.knowledge, '')) <> '' AS knows FROM connections c LEFT JOIN ai_brains b ON b.connection_id = c.id WHERE c.user_id = ? ORDER BY c.id")
    .all(req.user.id);
  res.json(
    rows
      .map((r) => {
        let report = null;
        try {
          report = JSON.parse(r.report || 'null');
        } catch {}
        return { connection_id: r.id, name: r.name, phone: r.phone, knows: !!r.knows, report };
      })
      .filter((r) => r.report || r.knows)
  );
});

// Gera o relatório de dúvidas e objeções de um número que a IA já leu, sem ler de novo (não gasta créditos):
// usa o que ela aprendeu e as conversas mais recentes guardadas aqui.
const reporting = new Set();
// ---------- o dono conta sobre o negócio num áudio ----------
// Leva minutos (motor de voz ligando + IA reescrevendo a base): roda em segundo plano e a tela pergunta como está.
const ownerJobs = new Map(); // connection_id -> { state: 'transcribing' | 'learning' | 'done' | 'error', error, transcript }
const OWNER_SYSTEM = `Você mantém a base de conhecimento que um atendente virtual de WhatsApp usa para responder os clientes de um negócio.
O dono do negócio gravou um áudio contando sobre a empresa (atendimento, prazos, entrega, formas de pagamento, como recebe, produtos, preços, garantia, trocas, regras ou o que quiser).
Reescreva a base COMPLETA incorporando tudo o que ele disse:
- A fala do dono é a fonte mais confiável: se algo da base conflitar com o que ele disse, vale o que ele disse.
- Mantenha tudo da base atual que não conflita. Não invente nada que não esteja na base ou na fala.
- Organize em seções Markdown curtas e objetivas, por exemplo: ## Sobre o negócio, ## Produtos e serviços, ## Preços, ## Formas de pagamento, ## Prazos e entrega, ## Garantia e trocas, ## Como atender, ## Perguntas frequentes, ## Regras e políticas. Use só as que tiverem conteúdo.
- Se existir a seção "## Respostas confirmadas pelo atendente", copie-a inteira, sem mudar, no final.
- Ignore hesitações, repetições e palavras soltas da fala; escreva em frases claras.
Responda só com a base, sem comentários. No máximo ${MAX_KNOWLEDGE} caracteres.`;

async function learnOwnerAudio(userId, cid, md, job) {
  const { text } = await transcribeMedia(userId, md);
  if (!text || text === '(áudio sem fala)') throw fail(422, 'Não consegui ouvir fala no áudio. Grave de novo, perto do microfone.');
  Object.assign(job, { state: 'learning', transcript: text.slice(0, 20000) });
  const cost = platform().ai_learn_cost;
  aiCanSpend(userId, cost);
  const b = brainRow(userId, cid);
  let r;
  try {
    r = await ask({ system: OWNER_SYSTEM, messages: [{ role: 'user', content: `BASE ATUAL:\n${b.knowledge.trim() || '(vazia)'}\n\nO DONO FALOU (transcrição do áudio):\n${text}` }], maxTokens: 16000, effort: 'medium' });
  } catch (e) {
    aiCost(userId, 'ai_owner_fail', 'Falha ao aprender com o áudio do dono', e.usd);
    throw e;
  }
  const k = String(r.out || '').trim().slice(0, MAX_KNOWLEDGE);
  if (!k) throw fail(422, 'A IA não conseguiu organizar o que você falou. Tente de novo.');
  aiSpend(userId, cost, 'ai_owner', 'Aprendeu com o áudio do dono', r.usd);
  db.prepare("UPDATE ai_brains SET knowledge = ?, updated_at = datetime('now') WHERE connection_id = ?").run(k, cid);
  job.state = 'done';
  publish(userId, 'ai', { owner_audio: { connection_id: cid, state: 'done' } });
}

aiRouter.post('/ai/brains/:cid/owner-audio', wrap(async (req, res) => {
  const conn = connectionOf(req.user.id, req.params.cid);
  requireFeature(req.user.id, 'ai_agent');
  if (!configured()) claude();
  const cur = ownerJobs.get(conn.id);
  if (cur && !['done', 'error'].includes(cur.state)) throw fail(409, 'Ainda estou aprendendo com o seu último áudio. Aguarde terminar.');
  const md = db.prepare('SELECT * FROM media WHERE id = ? AND user_id = ?').get(Number(req.body?.media_id), req.user.id);
  if (!md || !/^audio\//.test(md.mime)) throw fail(400, 'Envie um áudio.');
  aiCanSpend(req.user.id, platform().ai_learn_cost);
  const job = { state: 'transcribing' };
  ownerJobs.set(conn.id, job);
  res.status(202).json(job);
  learnOwnerAudio(req.user.id, conn.id, md, job).catch((e) => {
    console.error('[ia] áudio do dono:', e.status ? e.message : e);
    Object.assign(job, { state: 'error', error: e.status ? e.message : 'Não consegui aprender com o áudio. Tente de novo.' });
  });
}));
aiRouter.get('/ai/brains/:cid/owner-audio', wrap(async (req, res) => {
  const conn = connectionOf(req.user.id, req.params.cid);
  res.json(ownerJobs.get(conn.id) || { state: 'idle' });
}));

aiRouter.post('/ai/brains/:cid/report', wrap(async (req, res) => {
  const conn = connectionOf(req.user.id, req.params.cid);
  requireFeature(req.user.id, 'ai_agent');
  if (!configured()) claude();
  if (running.has(conn.id) || reporting.has(conn.id)) throw fail(409, 'A IA já está trabalhando neste número. Aguarde terminar.');
  if (!brainRow(req.user.id, conn.id).knowledge.trim()) throw fail(409, 'A IA ainda não leu as conversas deste número. Vá em Atendente IA e clique em Aprender com as conversas.');
  reporting.add(conn.id);
  try {
    const rows = recentChats(pendingMessages(conn.id, 0), 30, 40);
    const chats = new Set(rows.map((r) => r.contact_id)).size;
    if (!rows.length) throw fail(409, 'Não há conversas guardadas deste número para analisar.');
    const sample = transcripts(rows).map((b) => b.text).join('\n\n').slice(-REPORT_SAMPLE);
    const report = await learnReport(req.user.id, conn.id, sample, chats, { makeFlow: false });
    if (!report) throw fail(409, 'A IA ainda não leu as conversas deste número.');
    res.json(report);
  } finally {
    reporting.delete(conn.id);
  }
}));

// Liga/desliga "outra IA ou atendente responde neste número" (pausa o robô). Em todos os planos.
aiRouter.put('/ai/whatsapp-ai/:cid', (req, res) => {
  const conn = connectionOf(req.user.id, req.params.cid);
  const on = !!req.body?.on;
  db.prepare('UPDATE connections SET wa_ai = ? WHERE id = ?').run(on ? 1 : 0, conn.id);
  if (on) db.prepare('UPDATE ai_brains SET enabled = 0 WHERE connection_id = ?').run(conn.id);
  res.json(brainOut(req.user.id, db.prepare('SELECT * FROM connections WHERE id = ?').get(conn.id)));
});

// Para a leitura no meio: o que já foi aprendido fica, e não gasta mais nada.
aiRouter.post('/ai/brains/:cid/learn/cancel', wrap(async (req, res) => {
  const conn = connectionOf(req.user.id, req.params.cid);
  if (running.has(conn.id)) canceled.add(conn.id);
  res.json({ ok: true });
}));

aiRouter.post('/ai/brains/:cid/learn', wrap(async (req, res) => {
  const conn = connectionOf(req.user.id, req.params.cid);
  requireFeature(req.user.id, 'ai_agent');
  if (!configured()) claude();
  if (running.has(conn.id)) throw fail(409, 'Este número já está aprendendo. Aguarde terminar.');
  aiCanSpend(req.user.id, 1);
  const st = aiState(req.user.id);
  if (st.trial && !st.trial_left) throw fail(402, trialUsed(st));
  learn(req.user.id, conn.id, { importHistory: req.body?.import !== false && (conn.kind || 'qr') !== 'cloud', report: true });
  res.json({ ok: true });
}));

aiRouter.post('/ai/brains/:cid/test', wrap(async (req, res) => {
  const conn = connectionOf(req.user.id, req.params.cid);
  requireFeature(req.user.id, 'ai_agent');
  const text = String(req.body?.text || '').trim().slice(0, 2000);
  if (!text) throw fail(400, 'Escreva uma pergunta de cliente para testar.');
  const cost = platform().ai_reply_cost;
  aiCanSpend(req.user.id, cost);
  const brain = brainRow(req.user.id, conn.id);
  const r = await ask({ system: replySystem(req.user.id, brain), messages: [{ role: 'user', content: text }], maxTokens: 3000, effort: 'low', schema: withPlace(REPLY_SCHEMA, brain) });
  aiSpend(req.user.id, cost, 'ai_test', 'Teste no painel', r.usd);
  res.json(r.out);
}));

aiRouter.post('/ai/brains/:cid/flow', wrap(async (req, res) => {
  const conn = connectionOf(req.user.id, req.params.cid);
  requireFeature(req.user.id, 'ai_agent');
  requireFeature(req.user.id, 'flows');
  res.status(201).json(await suggestFlow(req.user.id, conn.id));
}));

aiRouter.get('/ai/questions', (req, res) => {
  const status = req.query.status === 'answered' ? 'answered' : 'open';
  const rows = db.prepare(`SELECT * FROM ai_questions WHERE user_id = ? AND status = ? ORDER BY id ${status === 'open' ? 'ASC' : 'DESC'} LIMIT 200`).all(req.user.id, status);
  res.json(rows.map(questionOut));
});

aiRouter.post('/ai/questions/:id/answer', wrap(async (req, res) => {
  await answerQuestion(req.user.id, req.member?.id || req.user.id, req.params.id, req.body?.answer);
  res.json({ ok: true });
}));

aiRouter.post('/ai/questions/:id/dismiss', wrap(async (req, res) => {
  const r = db.prepare("UPDATE ai_questions SET status = 'dismissed', answered_by = ?, answered_at = datetime('now') WHERE id = ? AND user_id = ? AND status = 'open'").run(req.member?.id || req.user.id, Number(req.params.id), req.user.id);
  if (!r.changes) throw fail(404, 'Dúvida não encontrada.');
  publish(req.user.id, 'ai_question', { question: { id: Number(req.params.id), status: 'dismissed' } });
  res.json({ ok: true });
}));

// Aprendizado contínuo: uma vez por dia, cada número com a IA ligada lê as conversas novas.
export function startAiLearning() {
  setInterval(() => {
    if (!configured()) return;
    const due = db
      .prepare("SELECT connection_id, user_id FROM ai_brains WHERE enabled = 1 AND (learned_at IS NULL OR learned_at < datetime('now', '-1 day'))")
      .all();
    for (const b of due) {
      const st = aiState(b.user_id);
      if (running.has(b.connection_id) || !planActive(b.user_id) || !planAllows(b.user_id, 'ai_agent') || !st.active || st.trial) continue; // no teste não lê sozinha
      if (!pendingMessages(b.connection_id, brainRow(b.user_id, b.connection_id).learned_until).length) continue;
      learn(b.user_id, b.connection_id, { importHistory: false });
    }
  }, 30 * 60 * 1000).unref?.();
}
