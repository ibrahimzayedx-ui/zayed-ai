// Atendente com IA (Claude): aprende com as conversas de cada número de WhatsApp, responde os clientes
// com esse conhecimento e, quando não sabe, pergunta ao atendente e guarda a resposta para as próximas vezes.
import { Router } from 'express';
import Anthropic from '@anthropic-ai/sdk';
import { db } from './db.js';
import { requireAuth, roleGuard } from './auth.js';
import { publish } from './events.js';
import * as wa from './whatsapp.js';
import { getContact, sendToContact, upsertWaContact, setService, autoAssign, addContactEvent } from './chat.js';
import { platform, planActive, planAllows, requireFeature, planGate, aiState, aiCanSpend, aiSpend, aiCost, aiTrialGrant, aiTrialRead } from './billing.js';

const MODEL = 'claude-opus-5-5';
const MAX_KNOWLEDGE = 40000; // caracteres do conhecimento de um número
const BATCH_CHARS = 60000; // conversas lidas por chamada ao aprender
const DEBOUNCE_MS = Number(process.env.AI_DEBOUNCE_MS) || 8000; // espera o cliente terminar de digitar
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

const fail = (status, message) => Object.assign(new Error(message), { status });
const keyOf = () => platform().anthropic_key || process.env.ANTHROPIC_API_KEY || '';
let clientCache = { key: null, client: null };
function claude() {
  const key = keyOf();
  if (!key) throw fail(503, 'A IA ainda não foi configurada na plataforma (falta a chave da Anthropic em Administração › Ajustes).');
  if (clientCache.key !== key) clientCache = { key, client: new Anthropic({ apiKey: key }) };
  return clientCache.client;
}

// Preço do Claude Opus 5.5 por milhão de tokens (US$): entrada, gravação no cache, leitura do cache e saída.
const PRICE = { input: 4, cacheWrite: 5, cacheRead: 0.2, output: 20 };
const usdOf = (u = {}) =>
  ((u.input_tokens || 0) * PRICE.input + (u.cache_creation_input_tokens || 0) * PRICE.cacheWrite +
    (u.cache_read_input_tokens || 0) * PRICE.cacheRead + (u.output_tokens || 0) * PRICE.output) / 1e6;

/**
 * Chamada ao Claude. Se o Claude recusar, o próprio servidor da Anthropic tenta outro modelo (fallbacks).
 * Devolve { out, usd }: a resposta e quanto custou (só o administrador da plataforma vê esse valor).
 */
async function ask({ system, messages, maxTokens = 4000, effort = 'low', schema = null }) {
  const stream = claude().beta.messages.stream({
    model: MODEL,
    max_tokens: maxTokens,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
    messages,
    output_config: { effort, ...(schema ? { format: { type: 'json_schema', schema } } : {}) },
  });
  const msg = await stream.finalMessage();
  const usd = usdOf(msg.usage);
  if (msg.stop_reason === 'refusal') throw Object.assign(fail(422, 'A IA não quis responder esta mensagem.'), { usd });
  const text = msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
  if (!schema) return { out: text, usd };
  try {
    return { out: JSON.parse(text), usd };
  } catch {
    throw Object.assign(fail(502, 'A IA devolveu uma resposta incompleta. Tente de novo.'), { usd });
  }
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
    db.prepare('INSERT INTO ai_brains (connection_id, user_id) VALUES (?, ?)').run(cid, userId);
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

/** Importa as conversas antigas (se pedir) e aprende com tudo que ainda não foi lido. */
async function learn(userId, cid, { importHistory = true } = {}) {
  if (running.has(cid)) throw fail(409, 'Este número já está aprendendo. Aguarde terminar.');
  running.add(cid);
  canceled.delete(cid);
  const stop = () => canceled.has(cid);
  let read = 0;
  let st = null;
  try {
    let imported = 0;
    if (importHistory && !wa.FAKE) {
      setJob(userId, cid, { step: 'import', done: 0, total: 0 });
      const chats = await wa.fetchHistory(cid, { stop, onProgress: (done, total) => setJob(userId, cid, { step: 'import', done, total }) });
      imported = saveHistory(userId, cid, chats);
    }
    const b = brainRow(userId, cid);
    let rows = pendingMessages(cid, b.learned_until);
    const lastId = rows.reduce((m, r) => Math.max(m, r.id), b.learned_until);
    // Teste grátis: lê só as mensagens mais recentes, até o limite do teste. Não marca o histórico como lido,
    // para que, depois de comprar um pacote, "Aprender de novo" leia o histórico completo.
    st = aiState(userId);
    if (st.trial) {
      if (!st.trial_left) throw fail(402, `No teste grátis a IA lê até ${st.trial_msgs} mensagens, e esse limite já foi usado. Compre um pacote para ela ler todo o histórico.`);
    }
    // Lê só as mensagens mais recentes: até o limite de cada leitura (Ajustes) e, no teste, o que sobra do teste.
    // Fora do teste, as mais antigas que ficaram de fora são puladas (o histórico fica marcado como lido).
    const max = Math.min(platform().ai_learn_max || Infinity, st.trial ? st.trial_left : Infinity);
    if (rows.length > max) {
      const keep = new Set(rows.map((r) => r.id).sort((a, z) => z - a).slice(0, max));
      rows = rows.filter((r) => keep.has(r.id));
    }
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
      if (st.trial) aiTrialRead(userId, read);
      db.prepare("UPDATE ai_brains SET learned_msgs = learned_msgs + ?, learned_at = datetime('now'), updated_at = datetime('now') WHERE connection_id = ?").run(read, cid);
      setJob(userId, cid, { step: 'canceled', read, imported, at: new Date().toISOString() });
      return;
    }
    if (st.trial) {
      aiTrialRead(userId, rows.length);
      db.prepare("UPDATE ai_brains SET learned_msgs = learned_msgs + ?, learned_at = datetime('now'), updated_at = datetime('now') WHERE connection_id = ?").run(rows.length, cid);
    } else {
      db.prepare(
        "UPDATE ai_brains SET learned_until = ?, learned_msgs = learned_msgs + ?, learned_at = datetime('now'), updated_at = datetime('now') WHERE connection_id = ?"
      ).run(lastId, rows.length, cid);
    }
    setJob(userId, cid, { step: 'done', read: rows.length, imported, at: new Date().toISOString() });
  } catch (e) {
    if (!e.status) console.error('[ia] aprender:', e);
    setJob(userId, cid, { step: 'error', error: e.status ? e.message : 'Não deu para terminar. Tente de novo.' });
  } finally {
    running.delete(cid);
    canceled.delete(cid);
  }
}

// ---------- atender os clientes ----------
const configured = () => !!keyOf();

/** A IA deve responder esta conversa? */
export function aiHandles(userId, contact) {
  if (!contact?.connection_id || contact.is_test || contact.bot_paused || contact.in_service) return false;
  const b = db.prepare('SELECT enabled FROM ai_brains WHERE connection_id = ? AND user_id = ?').get(contact.connection_id, userId);
  if (!b?.enabled || !configured() || !planActive(userId) || !planAllows(userId, 'ai_agent')) return false;
  // Sem créditos da IA: o número volta a funcionar como antes (fluxos e equipe).
  const ai = aiState(userId);
  if (!ai.unlimited && ai.credits < platform().ai_reply_cost) return false;
  // Alguém da equipe respondeu há pouco: deixa a conversa com a pessoa.
  const human = db
    .prepare(`SELECT 1 FROM messages WHERE contact_id = ? AND direction = 'out' AND source IN ('manual', 'phone') AND created_at > datetime('now', ?) LIMIT 1`)
    .get(contact.id, `-${HUMAN_QUIET_MIN} minutes`);
  return !human;
}

const timers = new Map();
/** Espera o cliente parar de mandar mensagens e então responde tudo de uma vez. */
export function scheduleReply(userId, contactId) {
  clearTimeout(timers.get(contactId));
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

function replySystem(userId, brain) {
  const business = db.prepare('SELECT name FROM users WHERE id = ?').get(userId)?.name || 'o negócio';
  return `Você é o atendente virtual no WhatsApp de ${business}. Você conversa com clientes de verdade.

Como responder:
- Use somente a BASE DE CONHECIMENTO abaixo. Nunca invente preço, prazo, estoque, resultado ou promessa.
- Escreva como o atendente escreve (veja "Jeito de falar"): mensagens curtas, naturais, em português do Brasil, com a formatação do WhatsApp (*negrito*), sem markdown de títulos ou listas longas.
- Não diga que é uma IA, a menos que o cliente pergunte diretamente.

Escolha a ação:
- "responder": a base tem a informação. Coloque a mensagem para o cliente em "resposta" e deixe "duvida" vazia.
- "perguntar_atendente": falta uma informação para responder (preço que não está na base, disponibilidade, algo novo ou que você não tem certeza). Em "resposta" escreva uma mensagem curta dizendo ao cliente que vai confirmar e já retorna. Em "duvida" escreva a pergunta objetiva para o atendente (ex.: "Qual o preço do bronzeamento a jato com hidratação?").
- "transferir": o cliente pede para falar com uma pessoa, reclama, tem um problema com pedido ou pagamento, ou o assunto exige um humano. Em "resposta" avise que um atendente vai continuar a conversa. "duvida" vazia.
${brain.instructions?.trim() ? `\nORIENTAÇÕES DO DONO DO NEGÓCIO (siga sempre):\n${brain.instructions.trim()}\n` : ''}
BASE DE CONHECIMENTO:
${brain.knowledge?.trim() || '(ainda vazia: use "perguntar_atendente" para qualquer informação sobre o negócio)'}`;
}

/** Histórico recente no formato da conversa com o Claude (cliente = user, negócio = assistant). */
function historyOf(contactId, extra = null) {
  const rows = db
    .prepare('SELECT direction, body FROM messages WHERE contact_id = ? AND COALESCE(deleted, 0) = 0 ORDER BY id DESC LIMIT 40')
    .all(contactId)
    .reverse();
  const out = [];
  for (const r of rows) {
    const role = r.direction === 'in' ? 'user' : 'assistant';
    const text = unsign(r.body).slice(0, 2000);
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

async function decide(userId, brain, contactId, extra = null) {
  const messages = historyOf(contactId, extra);
  if (!messages.length || messages[messages.length - 1].role !== 'user') return null; // já foi respondido
  return ask({ system: replySystem(userId, brain), messages, maxTokens: 3000, effort: 'low', schema: REPLY_SCHEMA });
}

/** Avisa uma vez quando os créditos da IA acabam. */
function creditsOut(userId) {
  publish(userId, 'ai', { credits_out: true });
}

async function replyNow(userId, contactId, extra = null) {
  const contact = getContact(userId, contactId);
  if (!contact || !(extra || aiHandles(userId, contact))) return;
  const brain = brainRow(userId, contact.connection_id);
  const cost = platform().ai_reply_cost;
  try {
    aiCanSpend(userId, cost);
  } catch {
    return creditsOut(userId);
  }
  let r;
  try {
    r = await decide(userId, brain, contact.id, extra);
  } catch (e) {
    aiCost(userId, 'ai_reply_fail', 'Falha ao responder', e.usd);
    throw e;
  }
  if (!r) return;
  const out = r.out;
  aiSpend(userId, cost, 'ai_reply', `Resposta para ${contact.name || contact.phone}`, r.usd);
  const text = String(out.resposta || '').trim();
  if (text) await sendToContact(userId, contact.id, text, 'ai');
  if (out.acao === 'perguntar_atendente' && String(out.duvida || '').trim()) {
    await openQuestion(userId, contact, String(out.duvida).trim(), brain);
  } else if (out.acao === 'transferir') {
    setService(userId, contact.id, 'take');
    autoAssign(userId, contact.id);
    addContactEvent(userId, contact.id, 'ai_handoff', 'A IA passou a conversa para a equipe');
  }
}

async function openQuestion(userId, contact, question, brain) {
  const lastIn = db.prepare("SELECT body FROM messages WHERE contact_id = ? AND direction = 'in' ORDER BY id DESC LIMIT 1").get(contact.id)?.body || '';
  const { lastInsertRowid } = db
    .prepare('INSERT INTO ai_questions (user_id, connection_id, contact_id, question, client_text) VALUES (?, ?, ?, ?, ?)')
    .run(userId, contact.connection_id, contact.id, question.slice(0, 1000), lastIn.slice(0, 1000));
  const q = questionOut(db.prepare('SELECT * FROM ai_questions WHERE id = ?').get(lastInsertRowid));
  publish(userId, 'ai_question', { question: q });
  addContactEvent(userId, contact.id, 'ai_question', `A IA perguntou à equipe: ${question.slice(0, 160)}`);
  // Aviso no WhatsApp de quem responde as dúvidas (opcional).
  const phone = String(brain.notify_phone || '').replace(/\D/g, '');
  if (phone.length >= 10) {
    const who = contact.name || contact.phone;
    const text = `🤖 *Dúvida da IA* (${who})\n\n${question}\n\nResponda no Zayed AI › Atendente IA › Dúvidas.`;
    wa.sendText(userId, `${phone}@c.us`, text).catch((e) => console.warn('[ia] aviso da dúvida:', e.message));
  }
}

function questionOut(q) {
  const c = q.contact_id ? db.prepare('SELECT id, name, phone FROM contacts WHERE id = ?').get(q.contact_id) : null;
  const by = q.answered_by ? db.prepare('SELECT name FROM users WHERE id = ?').get(q.answered_by)?.name : null;
  return { ...q, contact: c, answered_by_name: by || null };
}

/** O atendente respondeu: a IA guarda no conhecimento e responde o cliente. */
async function answerQuestion(userId, memberId, id, answer) {
  const q = db.prepare('SELECT * FROM ai_questions WHERE id = ? AND user_id = ?').get(Number(id), userId);
  if (!q) throw fail(404, 'Dúvida não encontrada.');
  if (q.status !== 'open') throw fail(409, 'Esta dúvida já foi respondida.');
  const a = String(answer || '').trim().slice(0, 2000);
  if (!a) throw fail(400, 'Escreva a resposta.');
  db.prepare("UPDATE ai_questions SET answer = ?, status = 'answered', answered_by = ?, answered_at = datetime('now') WHERE id = ?").run(a, memberId, q.id);
  if (q.connection_id) {
    const b = brainRow(userId, q.connection_id);
    const title = '## Respostas confirmadas pelo atendente';
    const entry = `- Pergunta: ${q.question}\n  Resposta: ${a}`;
    const k = b.knowledge.includes(title) ? `${b.knowledge.trimEnd()}\n${entry}` : `${b.knowledge.trimEnd()}\n\n${title}\n${entry}`;
    db.prepare("UPDATE ai_brains SET knowledge = ?, updated_at = datetime('now') WHERE connection_id = ?").run(k.trim().slice(-MAX_KNOWLEDGE), q.connection_id);
  }
  publish(userId, 'ai_question', { question: questionOut(db.prepare('SELECT * FROM ai_questions WHERE id = ?').get(q.id)) });
  const contact = q.contact_id && getContact(userId, q.contact_id);
  if (contact && !contact.in_service && !contact.bot_paused) {
    const note = `[Mensagem interna da equipe, o cliente não vê. A dúvida "${q.question}" foi respondida: "${a}". Agora escreva para o cliente com essa informação, retomando a conversa.]`;
    await replyNow(userId, contact.id, note).catch((e) => console.error('[ia] responder depois da dúvida:', e.status ? e.message : e));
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
    enabled: !!b.enabled, knowledge: b.knowledge, instructions: b.instructions, notify_phone: b.notify_phone,
    learned_msgs: b.learned_msgs, learned_at: b.learned_at, pending, open_questions: open,
    job: running.has(conn.id) ? jobOf(b) : ['done', 'error', 'canceled'].includes(jobOf(b)?.step) ? jobOf(b) : null,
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
  const val = (k, max) => (body[k] !== undefined ? String(body[k]).slice(0, max) : b[k]);
  db.prepare("UPDATE ai_brains SET enabled = ?, knowledge = ?, instructions = ?, notify_phone = ?, updated_at = datetime('now') WHERE connection_id = ?").run(
    body.enabled !== undefined ? (body.enabled ? 1 : 0) : b.enabled,
    val('knowledge', MAX_KNOWLEDGE),
    val('instructions', 4000),
    body.notify_phone !== undefined ? String(body.notify_phone).replace(/\D/g, '').slice(0, 15) : b.notify_phone,
    conn.id
  );
  if (body.enabled) db.prepare('UPDATE connections SET wa_ai = 0 WHERE id = ?').run(conn.id); // o Atendente IA Zayed assume
  res.json(brainOut(req.user.id, db.prepare('SELECT * FROM connections WHERE id = ?').get(conn.id)));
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
  claude();
  if (running.has(conn.id)) throw fail(409, 'Este número já está aprendendo. Aguarde terminar.');
  aiCanSpend(req.user.id, 1);
  const st = aiState(req.user.id);
  if (st.trial && !st.trial_left) throw fail(402, `No teste grátis a IA lê até ${st.trial_msgs} mensagens, e esse limite já foi usado. Compre um pacote para ela ler todo o histórico.`);
  learn(req.user.id, conn.id, { importHistory: req.body?.import !== false && (conn.kind || 'qr') !== 'cloud' });
  res.json({ ok: true });
}));

aiRouter.post('/ai/brains/:cid/test', wrap(async (req, res) => {
  const conn = connectionOf(req.user.id, req.params.cid);
  requireFeature(req.user.id, 'ai_agent');
  const text = String(req.body?.text || '').trim().slice(0, 2000);
  if (!text) throw fail(400, 'Escreva uma pergunta de cliente para testar.');
  const cost = platform().ai_reply_cost;
  aiCanSpend(req.user.id, cost);
  const r = await ask({ system: replySystem(req.user.id, brainRow(req.user.id, conn.id)), messages: [{ role: 'user', content: text }], maxTokens: 3000, effort: 'low', schema: REPLY_SCHEMA });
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
