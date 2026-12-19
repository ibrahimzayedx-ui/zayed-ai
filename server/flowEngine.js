// Motor de automações: decide qual fluxo atende cada mensagem e executa os blocos.
//
// Formato de um fluxo (coluna flows.graph):
//   { nodes: [{ id, type, x, y, data }], edges: [{ id, source, sourceHandle, target }] }
//
// Tipos de bloco e saídas:
//   start     { trigger: keyword|new_contact|manual, keywords, match: contains|exact }   out
//   message   { text }                                                                    out
//   media     { media_id, caption, as_voice }                                             out
//   delay     { mode: time|reply, amount, amount_max, unit: s|m|h|d }  (amount_max: pausa sorteada entre amount e amount_max)   (fluxos antigos: { seconds })  out (reply: out, timeout)
//             mode reply = espera até o cliente responder.
//   Blocos que esperam resposta (question, options, ai, delay reply) aceitam um lembrete:
//             { remind_on, remind_amount, remind_unit, remind_text } — se o cliente não responder no tempo, manda o texto.
//   question  { text, variable, timeout_amount, timeout_unit, buffer_seconds }           out, timeout
//   options   { text, variable, options: [{ id, label }], timeout_amount, timeout_unit } id de cada opção, invalid, timeout
//   condition { rule, field, value, value2, tags }                                        yes, no
//   action    { kind, tags, variable, value }                                             out
//   goto      { flow_id }                 continua no início de outro fluxo
//   webhook   { method, url, body, save_as, response_path }                               ok, error
//   handoff   { text }                    pausa o robô e chama um atendente humano
//   ai        { mode: wait|last, turns, instructions, timeout_amount, timeout_unit }       out, handoff, timeout
//             Zayed AI: a IA lê a mensagem do cliente e responde com o que aprendeu no WhatsApp.
//             turns = quantas mensagens do cliente ela responde antes de seguir (0 = sem limite).
//
// As variáveis ficam guardadas no contato (contacts.fields) e valem para todos os fluxos.
import { db } from './db.js';
import { synthesize } from './voice.js';
import { planActive, planAllows, requireFeature } from './billing.js';
import { sendToContact, sendMediaToContact, autoAssign } from './chat.js';
import { addTags, removeTags, hasTag, getFields, setField, updateContact, parseTags } from './leads.js';
import { execStart, execVisit, execNodeError, execSet, execStop, execFail } from './metrics.js';
import { aiHandles, scheduleReply, aiFlowReply, aiReady } from './ai.js';

// Chamar atendente: se ninguém da equipe responder em X minutos, a Zayed AI avisa o cliente e tira as dúvidas
// dele até alguém da equipe assumir. phase 1 = esperando o tempo; 2 = a IA responde as mensagens do cliente.
db.exec(`CREATE TABLE IF NOT EXISTS handoff_waits (
  contact_id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, connection_id INTEGER, after_id INTEGER NOT NULL DEFAULT 0,
  phase INTEGER NOT NULL DEFAULT 1, due_at TEXT, text TEXT NOT NULL DEFAULT ''
)`);
export const HANDOFF_AI_TEXT = '{{primeiro_nome}}, já já alguém da equipe vai falar com você! 😊 Enquanto isso, se quiser, pode me perguntar qualquer dúvida que eu te respondo agora.';
const HANDOFF_AI_ORIENT = 'Uma pessoa da equipe já foi chamada para falar com o cliente, e ele já foi avisado disso. Enquanto isso, responda as dúvidas dele com a base, com naturalidade. Se ele pedir a tabela de preços (varejo, ou atacado quando as regras deixarem), mande você mesmo, sem esperar a equipe. NÃO repita que a equipe vai falar com ele: só toque nesse assunto de novo se ele perguntar quando vai ser atendido ou insistir em falar com uma pessoa (sem prometer horário).';

const MAX_STEPS = 80;
const INLINE_WAIT_SECONDS = 20; // pausas até isso rodam na hora; maiores ficam agendadas
const MAX_WAIT_SECONDS = 30 * 86400;
const locks = new Map(); // contactId -> Promise

// ---------- utilidades ----------
export function normalize(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const trigger = (start) => start?.data?.trigger || 'keyword';

function keywordsOf(node) {
  return String(node?.data?.keywords || '')
    .split(',')
    .map(normalize)
    .filter(Boolean);
}

/** A palavra-chave aparece na mensagem como palavra inteira (ou a mensagem é exatamente ela). */
export function matchesStart(node, text) {
  const msg = normalize(text);
  const kws = keywordsOf(node);
  if (!kws.length || !msg) return false;
  if (node.data?.match === 'exact') return kws.includes(msg);
  const padded = ` ${msg} `;
  return kws.some((k) => padded.includes(` ${k} `));
}

export function parseGraph(flow) {
  try {
    const g = typeof flow.graph === 'string' ? JSON.parse(flow.graph) : flow.graph;
    return { nodes: g.nodes || [], edges: g.edges || [] };
  } catch {
    return { nodes: [], edges: [] };
  }
}

const startNode = (graph) => graph.nodes.find((n) => n.type === 'start');

function next(graph, nodeId, handle = 'out') {
  const edge = graph.edges.find((e) => e.source === nodeId && (e.sourceHandle || 'out') === handle);
  return edge ? graph.nodes.find((n) => n.id === edge.target) : null;
}

const UNIT_SECONDS = { s: 1, m: 60, h: 3600, d: 86400 };
export function toSeconds(amount, unit = 's') {
  const n = Number(amount) || 0;
  return Math.min(Math.max(n * (UNIT_SECONDS[unit] || 1), 0), MAX_WAIT_SECONDS);
}

function varsOf(contact) {
  const first = String(contact.name || '').trim().split(/\s+/)[0] || '';
  return { nome: contact.name || '', primeiro_nome: first, telefone: contact.phone || '', ...getFields(contact) };
}

function fill(text, contact, escape = (v) => v) {
  const vars = varsOf(contact);
  return String(text || '').replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, k) => escape(String(vars[k] ?? '')));
}

function optionsText(node, contact) {
  const head = fill(node.data?.text, contact);
  const lines = (node.data?.options || []).map((o, i) => `${i + 1}. ${o.label}`);
  return [head, ...lines].filter(Boolean).join('\n');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function getFlowRow(userId, flowId) {
  return db.prepare('SELECT * FROM flows WHERE id = ? AND user_id = ? AND archived = 0').get(flowId, userId);
}

function activeFlows(userId) {
  return db.prepare('SELECT * FROM flows WHERE user_id = ? AND active = 1 AND archived = 0 ORDER BY id').all(userId);
}

/** Há automação ligada que responde neste número? (para mostrar "Robô atendendo" nas conversas). */
export function botCovers(userId, connectionId) {
  const cn = connectionId ? db.prepare('SELECT paused, default_flow_id FROM connections WHERE id = ?').get(connectionId) : null;
  if (cn?.paused) return false; // robô desligado no número (Conexões)
  if (connectionId && db.prepare('SELECT 1 FROM ai_brains WHERE connection_id = ? AND enabled = 1').get(connectionId)) return true;
  const off = cn?.default_flow_id === 0; // "Nenhum fluxo" em Fluxos padrão: só os fluxos deste número contam
  return activeFlows(userId).some((f) => {
    const st = startNode(parseGraph(f));
    const fc = Number(st?.data?.connection_id) || 0;
    return st && trigger(st) !== 'manual' && (off ? fc === connectionId : !fc || !connectionId || fc === connectionId);
  });
}

function pickFlow(userId, text, { exactOnly = false, isNew = false, connectionId = null } = {}) {
  // Um fluxo pode responder só em um dos números (start.data.connection_id) ou em todos.
  const off = connectionId && db.prepare('SELECT default_flow_id FROM connections WHERE id = ? AND user_id = ?').get(connectionId, userId)?.default_flow_id === 0;
  const flows = activeFlows(userId)
    .map((f) => ({ flow: f, start: startNode(parseGraph(f)) }))
    .filter((x) => x.start && (!Number(x.start.data?.connection_id) || !connectionId || Number(x.start.data.connection_id) === connectionId))
    // Número com "Nenhum fluxo" (Fluxos padrão): os fluxos de "todos os números" não respondem nele, só palavras-chave.
    .filter((x) => !off || trigger(x.start) === 'keyword' || Number(x.start.data?.connection_id) === connectionId);
  const byKeyword = flows.filter((x) => trigger(x.start) === 'keyword');
  if (exactOnly) return byKeyword.find((x) => keywordsOf(x.start).includes(normalize(text)))?.flow || null;
  if (isNew) {
    // Contato novo: primeiro a automação do número, depois as que respondem só neste número, por último as de todos.
    const mine = connectionId ? db.prepare('SELECT own_flow_id, default_flow_id FROM connections WHERE id = ? AND user_id = ?').get(connectionId, userId) : null;
    const rank = (x) => (mine && [mine.own_flow_id, mine.default_flow_id].includes(x.flow.id) ? 0 : Number(x.start.data?.connection_id) ? 1 : 2);
    const welcome = flows.filter((x) => trigger(x.start) === 'new_contact').sort((p, q) => rank(p) - rank(q))[0];
    if (welcome) return welcome.flow;
  }
  const hit = byKeyword.find((x) => matchesStart(x.start, text));
  if (hit) return hit.flow;
  // Fluxo padrão escolhido para este número em Automações › Fluxos padrão (o mesmo fluxo pode atender vários números).
  if (connectionId) {
    const chosen = db.prepare('SELECT default_flow_id FROM connections WHERE id = ? AND user_id = ?').get(connectionId, userId)?.default_flow_id;
    const f = chosen && activeFlows(userId).find((x) => x.id === chosen);
    if (f && trigger(startNode(parseGraph(f))) !== 'manual') return f;
  }
  // Sem escolha: o fluxo com estrela do número; um padrão de "todos os números" cobre os que não têm.
  const defaults = flows.filter((x) => x.flow.is_default && trigger(x.start) !== 'manual');
  return (defaults.find((x) => connectionId && Number(x.start.data?.connection_id) === connectionId) || defaults.find((x) => !Number(x.start.data?.connection_id)))?.flow || null;
}

/** Fluxo cuja palavra-chave aparece na mensagem (com a IA ligada, só esses fluxos ainda disparam sozinhos). */
function keywordFlow(userId, text, connectionId) {
  return activeFlows(userId)
    .map((f) => ({ flow: f, start: startNode(parseGraph(f)) }))
    .filter((x) => x.start && trigger(x.start) === 'keyword' && (!Number(x.start.data?.connection_id) || !connectionId || Number(x.start.data.connection_id) === connectionId))
    .find((x) => matchesStart(x.start, text))?.flow || null;
}

// ---------- execução salva (quando o fluxo espera algo) ----------
function saveRun(ctx, nodeId, { kind = 'reply', dueSeconds = 0, vars = {} } = {}) {
  db.prepare(
    `INSERT INTO flow_runs (user_id, contact_id, flow_id, node_id, vars, wait_kind, due_at, is_test, execution_id, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, CASE WHEN ? > 0 THEN datetime('now', '+' || ? || ' seconds') END, ?, ?, datetime('now'))
     ON CONFLICT (contact_id) DO UPDATE
       SET flow_id = excluded.flow_id, node_id = excluded.node_id, vars = excluded.vars,
           wait_kind = excluded.wait_kind, due_at = excluded.due_at, is_test = excluded.is_test,
           execution_id = excluded.execution_id, updated_at = excluded.updated_at`
  ).run(ctx.userId, ctx.contact.id, ctx.flow.id, nodeId, JSON.stringify(vars), kind, dueSeconds, Math.round(dueSeconds), ctx.isTest ? 1 : 0, ctx.execId || null);
  execSet(ctx.execId, 'waiting');
}

/** Apaga a espera do contato. Se o fluxo ainda estava aberto, a execução fica como `status`. */
function endRun(contactId, status = 'stopped') {
  const run = db.prepare('SELECT execution_id FROM flow_runs WHERE contact_id = ?').get(contactId);
  if (run?.execution_id) execStop(run.execution_id, status);
  db.prepare('DELETE FROM flow_runs WHERE contact_id = ?').run(contactId);
}

// ---------- blocos ----------
function fieldValue(contact, name) {
  const key = String(name || '').trim();
  if (key === 'nome') return contact.name || '';
  if (key === 'telefone') return contact.phone || '';
  return getFields(contact)[key] ?? '';
}

const toNumber = (v) => Number(String(v).replace(/\./g, '').replace(',', '.'));

function checkCondition(contact, d) {
  const value = fieldValue(contact, d.field);
  switch (d.rule) {
    case 'equals':
      return normalize(value) === normalize(fill(d.value, contact));
    case 'contains':
      return !!normalize(d.value) && normalize(value).includes(normalize(fill(d.value, contact)));
    case 'exists':
      return String(value).trim() !== '';
    case 'between': {
      const n = toNumber(value);
      const a = toNumber(d.value);
      const b = toNumber(d.value2);
      return [n, a, b].every(Number.isFinite) && n >= Math.min(a, b) && n <= Math.max(a, b);
    }
    case 'has_tag':
      return hasTag(contact, parseTags(d.tags));
    case 'is_lead':
      return !!contact.is_lead;
    case 'in_service':
      return !!contact.in_service;
    default:
      return false;
  }
}

function runAction(ctx, d) {
  const { userId, contact } = ctx;
  switch (d.kind) {
    case 'add_tags':
      return addTags(userId, contact, parseTags(fill(d.tags, contact)));
    case 'remove_tags':
      return removeTags(userId, contact, parseTags(fill(d.tags, contact)));
    case 'set_variable':
      if (d.variable === 'nome') return updateContact(userId, contact, { name: fill(d.value, contact).trim() || null });
      return setField(userId, contact, d.variable, fill(d.value, contact));
    case 'mark_lead':
      return updateContact(userId, contact, { is_lead: 1 });
    case 'clear_lead':
      return updateContact(userId, contact, { is_lead: 0, fields: '{}', tags: '' });
    case 'start_service': {
      const c = updateContact(userId, contact, { in_service: 1 });
      if (!contact.is_test) autoAssign(userId, contact.id);
      return c;
    }
    case 'end_service':
      return updateContact(userId, contact, { in_service: 0, service_taken: 0, bot_paused: 0, assigned_to: null });
    default:
      return contact;
  }
}

function getPath(obj, path) {
  return String(path || '')
    .split('.')
    .filter(Boolean)
    .reduce((acc, k) => (acc == null ? undefined : acc[k]), obj);
}

async function callWebhook(ctx, d) {
  const { contact, flow } = ctx;
  const url = fill(d.url, contact, encodeURIComponent).trim();
  ctx.webhookError = null;
  if (!/^https?:\/\//i.test(url)) {
    ctx.webhookError = 'Endereço do webhook inválido';
    return false;
  }
  const method = d.method === 'GET' ? 'GET' : 'POST';
  let body;
  if (method === 'POST') {
    body = String(d.body || '').trim()
      ? fill(d.body, contact, (v) => JSON.stringify(v).slice(1, -1))
      : JSON.stringify({
          contato: { nome: contact.name, telefone: contact.phone, etiquetas: parseTags(contact.tags) },
          campos: getFields(contact),
          fluxo: flow.name,
        });
  }
  try {
    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'ZayedAI-Webhook' },
      body,
      redirect: 'follow',
      signal: AbortSignal.timeout(10_000),
    });
    const text = (await res.text()).slice(0, 100_000);
    if (d.save_as) {
      let value = text;
      if (d.response_path) {
        try {
          const found = getPath(JSON.parse(text), d.response_path);
          value = typeof found === 'object' ? JSON.stringify(found) : found ?? '';
        } catch {
          value = '';
        }
      }
      setField(ctx.userId, contact, d.save_as, String(value).slice(0, 2000));
    }
    if (!res.ok) ctx.webhookError = `Webhook respondeu ${res.status}`;
    return res.ok;
  } catch (e) {
    console.error(`[fluxo] webhook ${new URL(url).host}:`, e.message);
    ctx.webhookError = `Webhook falhou: ${e.message}`;
    return false;
  }
}

/** Executa blocos a partir de `node` até precisar esperar ou o fluxo acabar. */
async function execute(ctx, node) {
  if (!ctx.execId && !ctx.isTest) execStart(ctx);
  try {
    await runBlocks(ctx, node);
  } catch (e) {
    execFail(ctx, ctx.currentNode, e.message);
    throw e;
  }
}

async function runBlocks(ctx, node) {
  const { userId } = ctx;
  const say = (text) => (text ? sendToContact(userId, ctx.contact.id, text, 'flow') : null);

  for (let steps = 0; node && steps < MAX_STEPS; steps++) {
    const d = node.data || {};
    ctx.currentNode = node;
    execVisit(ctx, node);
    switch (node.type) {
      case 'start':
        node = next(ctx.graph, node.id);
        break;

      case 'message':
        await say(fill(d.text, ctx.contact));
        node = next(ctx.graph, node.id);
        break;

      case 'media':
        if (d.media_id) {
          await sendMediaToContact(userId, ctx.contact.id, d.media_id, {
            caption: fill(d.caption, ctx.contact),
            asVoice: !!d.as_voice,
          }).catch((e) => {
            if (e.status === 403) return execNodeError(ctx, node, e.message); // plano não libera esse tipo de arquivo: segue o fluxo
            if (e.status !== 404) throw e; // arquivo apagado da biblioteca: segue o fluxo
          });
        }
        node = next(ctx.graph, node.id);
        break;

      case 'tts':
        // Áudio com voz clonada: se a geração falhar (sem créditos, voz apagada), registra o erro e segue.
        if (d.voice_id && String(d.text || '').trim()) {
          try {
            const mediaId = await synthesize(userId, Number(d.voice_id), fill(d.text, ctx.contact));
            await sendMediaToContact(userId, ctx.contact.id, mediaId, { asVoice: true, aiVoice: true });
          } catch (e) {
            if (e.status === 409) throw e; // WhatsApp desconectado: igual aos outros envios
            execNodeError(ctx, node, `Áudio com voz: ${e.message}`);
            console.warn(`[voz] fluxo ${ctx.flow.id}:`, e.message);
          }
        }
        node = next(ctx.graph, node.id);
        break;

      case 'delay': {
        if (d.mode === 'reply') {
          waitReply(ctx, node);
          return;
        }
        let secs = d.seconds !== undefined && d.amount === undefined ? Number(d.seconds) || 0 : toSeconds(d.amount, d.unit);
        // "Atraso entre mensagens" de 0 a 22 segundos: sorteia, para parecer gente digitando.
        const max = Number(d.amount_max) > Number(d.amount || 0) ? toSeconds(d.amount_max, d.unit) : 0;
        if (max > secs) secs = Math.round(secs + Math.random() * (max - secs));
        if (secs > INLINE_WAIT_SECONDS) {
          saveRun(ctx, node.id, { kind: 'timer', dueSeconds: secs });
          return;
        }
        await sleep(secs * 1000);
        node = next(ctx.graph, node.id);
        break;
      }

      case 'question':
        await say(fill(d.text, ctx.contact));
        waitReply(ctx, node);
        return;

      case 'options':
        await say(optionsText(node, ctx.contact));
        waitReply(ctx, node);
        return;

      case 'condition':
        node = next(ctx.graph, node.id, checkCondition(ctx.contact, d) ? 'yes' : 'no');
        break;

      case 'action':
        runAction(ctx, d);
        node = next(ctx.graph, node.id);
        break;

      case 'webhook': {
        const ok = await callWebhook(ctx, d);
        if (!ok) execNodeError(ctx, node, ctx.webhookError);
        node = next(ctx.graph, node.id, ok ? 'ok' : 'error');
        break;
      }

      case 'goto': {
        const target = d.flow_id && getFlowRow(userId, d.flow_id);
        if (!target) {
          node = null;
          break;
        }
        execSet(ctx.execId, 'completed'); // este fluxo terminou; o próximo conta como execução nova
        ctx.flow = target;
        ctx.graph = parseGraph(target);
        ctx.execId = null;
        if (!ctx.isTest) execStart(ctx);
        node = startNode(ctx.graph);
        break;
      }

      case 'ai': {
        // Esperar a próxima mensagem do cliente, ou responder já a última que ele mandou.
        if ((d.mode || 'wait') === 'wait') {
          waitReply(ctx, node, { __ai: 0 });
          return;
        }
        const r = await aiTurn(ctx, node, 0);
        if (r === WAIT) return;
        if (r === STOP) return;
        node = r;
        break;
      }

      case 'handoff': {
        await say(fill(d.text, ctx.contact));
        updateContact(userId, ctx.contact, { bot_paused: 1, in_service: 1 });
        if (!ctx.isTest) autoAssign(userId, ctx.contact.id);
        db.prepare('DELETE FROM handoff_waits WHERE contact_id = ?').run(ctx.contact.id);
        if (d.ai_wait_on !== false) {
          const secs = Math.max(toSeconds(d.ai_wait_amount ?? 5, d.ai_wait_unit || 'm'), 10);
          const after = db.prepare('SELECT COALESCE(MAX(id), 0) AS n FROM messages WHERE contact_id = ?').get(ctx.contact.id).n;
          db.prepare("INSERT INTO handoff_waits (contact_id, user_id, connection_id, after_id, phase, due_at, text) VALUES (?, ?, ?, ?, 1, datetime('now', ?), ?)").run(
            ctx.contact.id, userId, Number(startNode(ctx.graph)?.data?.connection_id) || null, after, `+${Math.round(secs)} seconds`, String(d.ai_wait_text ?? HANDOFF_AI_TEXT).slice(0, 1000)
          );
        }
        execSet(ctx.execId, 'handoff');
        endRun(ctx.contact.id);
        return;
      }

      default:
        node = next(ctx.graph, node.id);
    }
  }
  execSet(ctx.execId, 'completed');
  endRun(ctx.contact.id);
}

export const REMIND_TEXT = '{{primeiro_nome}}, ainda está aí? Ficou com alguma dúvida que eu possa te ajudar?';
/**
 * Espera a resposta do cliente. Com lembrete ligado, primeiro vence o lembrete (manda o texto e continua
 * esperando o resto do tempo limite); depois, o tempo limite normal.
 */
function waitReply(ctx, node, vars = {}) {
  const d = node.data || {};
  const timeout = toSeconds(d.timeout_amount, d.timeout_unit);
  const remind = d.remind_on ? toSeconds(d.remind_amount ?? 5, d.remind_unit || 'm') : 0;
  if (remind > 0 && (!timeout || remind < timeout)) {
    return saveRun(ctx, node.id, { dueSeconds: remind, vars: { ...vars, __remind: timeout ? timeout - remind : 0 } });
  }
  saveRun(ctx, node.id, { dueSeconds: timeout, vars });
}

const WAIT = Symbol('wait');
const STOP = Symbol('stop');
/** Uma resposta da Zayed AI. Devolve o próximo bloco, WAIT (esperando o cliente) ou STOP (passou para a equipe). */
async function aiTurn(ctx, node, count) {
  const d = node.data || {};
  const start = startNode(ctx.graph)?.data || {};
  const r = await aiFlowReply(ctx.userId, ctx.contact, { connectionId: Number(start.connection_id) || null, instructions: d.instructions || '' });
  if (!r.ok) {
    execNodeError(ctx, node, `Zayed AI: ${r.error}`);
    return next(ctx.graph, node.id, 'handoff') || null;
  }
  if (r.acao !== 'responder') {
    // Não sabia ou o cliente pediu uma pessoa: segue por "Precisa de atendente"; sem ligação ali, chama a equipe.
    const h = next(ctx.graph, node.id, 'handoff');
    if (h) return h;
    updateContact(ctx.userId, ctx.contact, { bot_paused: 1, in_service: 1 });
    if (!ctx.isTest) autoAssign(ctx.userId, ctx.contact.id);
    execSet(ctx.execId, 'handoff');
    endRun(ctx.contact.id);
    return STOP;
  }
  const turns = Math.max(0, Math.min(Number(d.turns ?? 1) || 0, 50));
  count += 1;
  if (!turns || count < turns) {
    waitReply(ctx, node, { __ai: count });
    return WAIT;
  }
  return next(ctx.graph, node.id) || null;
}

function contextFor(userId, contact, flow, isTest = false) {
  return { userId, contact, flow, graph: parseGraph(flow), isTest };
}

function chooseOption(node, text) {
  const opts = node.data?.options || [];
  const msg = normalize(text);
  const idx = /^\d+$/.test(msg) ? Number(msg) - 1 : opts.findIndex((o) => normalize(o.label) === msg);
  return opts[idx] || null;
}

/** Continua o fluxo que estava esperando a resposta. Devolve false se não deu para continuar. */
async function resume(userId, contact, run, text) {
  const flow = db
    .prepare('SELECT * FROM flows WHERE id = ? AND user_id = ? AND archived = 0 AND (active = 1 OR ? = 1)')
    .get(run.flow_id, userId, run.is_test);
  if (!flow) return false;
  const ctx = contextFor(userId, contact, flow, !!run.is_test);
  ctx.execId = run.execution_id || null;
  const node = ctx.graph.nodes.find((n) => n.id === run.node_id);
  if (!node || run.wait_kind === 'timer') return false;

  if (node.type === 'question') {
    // Buffer: espera o contato parar de mandar mensagens e junta tudo numa resposta só.
    const buffer = Math.min(Math.max(Number(node.data?.buffer_seconds) || 0, 0), 600);
    if (buffer > 0) {
      const vars = JSON.parse(run.vars || '{}');
      const joined = run.wait_kind === 'buffer' && vars.__buf ? `${vars.__buf}\n${text}` : text;
      saveRun(ctx, node.id, { kind: 'buffer', dueSeconds: buffer, vars: { __buf: joined } });
      return true;
    }
    await answerQuestion(ctx, node, text);
    return true;
  }

  if (node.type === 'delay' && node.data?.mode === 'reply') {
    await execute(ctx, next(ctx.graph, node.id)); // o cliente respondeu: segue
    return true;
  }

  if (node.type === 'ai') {
    const count = Number(JSON.parse(run.vars || '{}').__ai) || 0;
    const r = await aiTurn(ctx, node, count);
    if (r !== WAIT && r !== STOP) {
      if (r) await execute(ctx, r);
      else {
        execSet(ctx.execId, 'completed');
        endRun(contact.id);
      }
    }
    return true;
  }

  if (node.type === 'options') {
    const chosen = chooseOption(node, text);
    if (chosen) {
      if (node.data?.variable) setField(userId, contact, node.data.variable, chosen.label);
      await execute(ctx, next(ctx.graph, node.id, chosen.id));
    } else {
      const fallback = next(ctx.graph, node.id, 'invalid');
      if (fallback) await execute(ctx, fallback);
      else {
        // Sem caminho para "Resposta inválida": em vez de mandar o menu inteiro de novo (parece mensagem repetida),
        // pede só o número da opção, com a lista curta, e continua esperando.
        const lines = (node.data?.options || []).map((o, i) => `${i + 1}. ${o.label}`);
        await sendToContact(userId, contact.id, ['Não entendi 😅 Me responde só com o número da opção:', ...lines].join('\n'), 'flow');
        waitReply(ctx, node);
      }
    }
    return true;
  }
  return false;
}

async function answerQuestion(ctx, node, text) {
  if (node.data?.variable) {
    if (node.data.variable === 'nome') updateContact(ctx.userId, ctx.contact, { name: text.slice(0, 80) });
    else setField(ctx.userId, ctx.contact, node.data.variable, text);
  }
  await execute(ctx, next(ctx.graph, node.id));
}

/** Uma espera venceu: pausa longa terminou, tempo limite da resposta ou fim do buffer. */
async function onDue(run) {
  const current = db.prepare('SELECT * FROM flow_runs WHERE id = ?').get(run.id);
  if (!current || current.due_at !== run.due_at) return; // já mudou enquanto esperava na fila
  const contact = db.prepare('SELECT * FROM contacts WHERE id = ?').get(run.contact_id);
  const flow = db.prepare('SELECT * FROM flows WHERE id = ? AND archived = 0').get(run.flow_id);
  const cn = contact?.connection_id && !run.is_test ? db.prepare('SELECT paused FROM connections WHERE id = ?').get(contact.connection_id) : null;
  // Robô desligado no número (Conexões) depois que o fluxo começou: a espera não continua.
  if (!contact || !flow || contact.bot_paused || cn?.paused || (!flow.active && !run.is_test)) return endRun(run.contact_id);
  if (!run.is_test && !planActive(run.user_id)) return endRun(run.contact_id); // plano vencido: robô parado
  if (!run.is_test && !planAllows(run.user_id, 'flows')) return endRun(run.contact_id); // plano sem fluxos

  const ctx = contextFor(run.user_id, contact, flow, !!run.is_test);
  ctx.execId = run.execution_id || null;
  const node = ctx.graph.nodes.find((n) => n.id === run.node_id);
  if (!node) return endRun(contact.id);

  if (run.wait_kind === 'timer') return execute(ctx, next(ctx.graph, node.id));
  // Lembrete: o cliente não respondeu a tempo. Manda o lembrete e continua esperando o resto do tempo limite.
  const waitVars = JSON.parse(run.vars || '{}');
  if (run.wait_kind === 'reply' && waitVars.__remind !== undefined) {
    const rest = Number(waitVars.__remind) || 0;
    delete waitVars.__remind;
    await sendToContact(run.user_id, contact.id, fill(node.data?.remind_text || REMIND_TEXT, contact), 'flow');
    saveRun(ctx, node.id, { dueSeconds: rest, vars: waitVars });
    return;
  }
  if (run.wait_kind === 'buffer') {
    const vars = JSON.parse(run.vars || '{}');
    return answerQuestion(ctx, node, String(vars.__buf || ''));
  }
  // Tempo limite da resposta: segue pela saída "sem resposta" ou encerra.
  const timeout = next(ctx.graph, node.id, 'timeout');
  if (timeout) return execute(ctx, timeout);
  endRun(contact.id, 'timeout');
}

/** Alguém da equipe já assumiu ou respondeu depois do Chamar atendente? */
function teamTook(w, contact) {
  if (!contact || !contact.in_service || !contact.bot_paused || contact.service_taken) return true;
  return !!db.prepare("SELECT 1 FROM messages WHERE contact_id = ? AND id > ? AND direction = 'out' AND source IN ('manual', 'phone') LIMIT 1").get(contact.id, w.after_id);
}

/** O tempo do Chamar atendente venceu e ninguém respondeu: a Zayed AI avisa o cliente e passa a tirar as dúvidas. */
async function handoffDue(w) {
  const contact = db.prepare('SELECT * FROM contacts WHERE id = ?').get(w.contact_id);
  const paused = contact?.connection_id && db.prepare('SELECT paused FROM connections WHERE id = ?').get(contact.connection_id)?.paused;
  if (teamTook(w, contact) || paused || !aiReady(w.user_id, contact, w.connection_id) || (!contact.is_test && !planActive(w.user_id))) {
    db.prepare('DELETE FROM handoff_waits WHERE contact_id = ?').run(w.contact_id);
    return;
  }
  db.prepare('UPDATE handoff_waits SET phase = 2, due_at = NULL WHERE contact_id = ?').run(w.contact_id);
  if (String(w.text).trim()) await sendToContact(w.user_id, contact.id, fill(w.text, contact), 'ai');
}

const handoffTimers = new Map();
/** Cliente mandou mensagem enquanto espera a equipe: a IA responde (se a equipe ainda não assumiu). */
const TABLE_ASK = /tabela|lista de pre[cç]os?|cat[aá]logo|\bpre[cç]os\b|\bvalores\b/i;
const TABLE_ORIENT = 'O cliente está esperando alguém da equipe, que ainda não assumiu a conversa. Ele pediu a tabela de preços: mande você mesmo a tabela que ele pode receber (varejo/cliente final; atacado só quando as regras deixarem), com naturalidade e sem repetir que a equipe vai falar com ele.';

/** Esperando a equipe e o cliente pediu a tabela de preços: a IA manda, se ninguém da equipe assumiu nem respondeu há pouco. */
function tableWhileWaiting(userId, contact, text) {
  if (!TABLE_ASK.test(String(text || '')) || contact.service_taken || !aiReady(userId, contact)) return;
  const cn = contact.connection_id ? db.prepare('SELECT paused, wa_ai FROM connections WHERE id = ?').get(contact.connection_id) : null;
  if (cn?.paused || cn?.wa_ai || !planActive(userId)) return;
  const human = db.prepare("SELECT 1 FROM messages WHERE contact_id = ? AND direction = 'out' AND source IN ('manual', 'phone') AND created_at > datetime('now', '-30 minutes') LIMIT 1").get(contact.id);
  if (human) return;
  clearTimeout(handoffTimers.get(contact.id));
  handoffTimers.set(contact.id, setTimeout(() => {
    handoffTimers.delete(contact.id);
    enqueue(contact.id, async () => {
      const c = db.prepare('SELECT * FROM contacts WHERE id = ?').get(contact.id);
      if (!c?.bot_paused || c.service_taken) return;
      await aiFlowReply(userId, c, { instructions: TABLE_ORIENT });
    });
  }, Number(process.env.AI_DEBOUNCE_MS) || 8000));
}

function handoffMessage(userId, contact, text = '') {
  const w = db.prepare('SELECT * FROM handoff_waits WHERE contact_id = ? AND phase = 2').get(contact.id);
  if (!w) return void (contact.is_test ? null : tableWhileWaiting(userId, contact, text));
  clearTimeout(handoffTimers.get(contact.id));
  handoffTimers.set(contact.id, setTimeout(() => {
    handoffTimers.delete(contact.id);
    enqueue(contact.id, async () => {
      const c = db.prepare('SELECT * FROM contacts WHERE id = ?').get(contact.id);
      const cur = db.prepare('SELECT * FROM handoff_waits WHERE contact_id = ?').get(contact.id);
      if (!cur || teamTook(cur, c)) return void db.prepare('DELETE FROM handoff_waits WHERE contact_id = ?').run(contact.id);
      const r = await aiFlowReply(userId, c, { connectionId: cur.connection_id, instructions: HANDOFF_AI_ORIENT });
      if (!r.ok) db.prepare('DELETE FROM handoff_waits WHERE contact_id = ?').run(contact.id); // sem créditos etc.: fica só com a equipe
    });
  }, Number(process.env.AI_DEBOUNCE_MS) || 8000));
}

async function processMessage(userId, contact, text, { testFlowId, isNew } = {}) {
  if (contact.bot_paused) return void handoffMessage(userId, contact, text);
  // Robô desligado no número desta conversa (Configurações > Conexões): só a equipe responde.
  const cn = !testFlowId && contact.connection_id ? db.prepare('SELECT paused, wa_ai FROM connections WHERE id = ?').get(contact.connection_id) : null;
  if (cn?.paused) return;
  // Outra IA ou atendente responde por este número: o robô não responde junto.
  if (cn?.wa_ai) return;
  // Sem plano ativo o robô não responde (o simulador continua funcionando para testar).
  if (!testFlowId && !planActive(userId)) return;
  const run = db.prepare('SELECT * FROM flow_runs WHERE contact_id = ?').get(contact.id);
  // Atendente com IA ligado neste número: responde tudo, menos as palavras-chave de fluxos e os fluxos em andamento.
  let forced = null;
  if (!testFlowId && !run && aiHandles(userId, contact)) {
    forced = planAllows(userId, 'flows') ? keywordFlow(userId, text, contact.connection_id) : null;
    if (!forced) return void scheduleReply(userId, contact.id);
  }
  if (!testFlowId && !planAllows(userId, 'flows')) return; // plano sem fluxos de automação

  // No teste do editor, qualquer mensagem inicia o fluxo aberto (mesmo pausado).
  const testFlow = testFlowId ? getFlowRow(userId, testFlowId) : null;

  if (run) {
    // Mandar exatamente uma palavra-chave recomeça o fluxo dela; qualquer outra coisa é resposta.
    const restart = testFlow
      ? keywordsOf(startNode(parseGraph(testFlow))).includes(normalize(text))
      : pickFlow(userId, text, { exactOnly: true, connectionId: contact.connection_id });
    if (!restart && run.wait_kind !== 'timer' && (await resume(userId, contact, run, text))) return;
    if (!restart && run.wait_kind === 'timer') return; // está numa pausa agendada: ignora até ela terminar
    endRun(contact.id);
  }

  const flow = testFlow || forced || pickFlow(userId, text, { isNew, connectionId: contact.connection_id });
  if (!flow) return;
  // Fluxo de "primeira mensagem" roda uma única vez por pessoa, mesmo sendo o padrão do número
  // (ex.: o funil de vendas termina na oferta; a resposta do cliente vai para a equipe, não recomeça o funil).
  if (!testFlow && trigger(startNode(parseGraph(flow))) === 'new_contact' &&
      db.prepare('SELECT 1 FROM flow_executions WHERE contact_id = ? AND flow_id = ? LIMIT 1').get(contact.id, flow.id)) return;
  const ctx = contextFor(userId, contact, flow, !!testFlow);
  await execute(ctx, startNode(ctx.graph));
}

// Uma tarefa por vez por contato, na ordem em que chegaram.
function enqueue(contactId, task) {
  const prev = locks.get(contactId) || Promise.resolve();
  const job = prev.then(task).catch((err) => console.error(`[fluxo] contato ${contactId}:`, err.message));
  locks.set(contactId, job);
  job.finally(() => {
    if (locks.get(contactId) === job) locks.delete(contactId);
  });
  return job;
}

/** Ponto de entrada das mensagens recebidas. */
export function handleIncoming(userId, contact, text, opts = {}) {
  return enqueue(contact.id, () => processMessage(userId, contact, text, opts));
}

/** Disparo manual: inicia um fluxo para um contato agora. */
export function startFlow(userId, contactId, flowId, { isTest = false } = {}) {
  const contact = db.prepare('SELECT * FROM contacts WHERE id = ? AND user_id = ?').get(contactId, userId);
  if (!contact) throw Object.assign(new Error('Contato não encontrado.'), { status: 404 });
  const flow = getFlowRow(userId, flowId);
  if (!flow) throw Object.assign(new Error('Automação não encontrada.'), { status: 404 });
  if (!flow.active && !isTest) throw Object.assign(new Error('Ative a automação antes de disparar.'), { status: 409 });
  if (!isTest) requireFeature(userId, 'flows');
  if (contact.bot_paused && !isTest) {
    throw Object.assign(new Error('O robô está pausado nesta conversa. Reative antes de disparar.'), { status: 409 });
  }
  return enqueue(contact.id, async () => {
    endRun(contact.id);
    const ctx = contextFor(userId, db.prepare('SELECT * FROM contacts WHERE id = ?').get(contact.id), flow, isTest);
    await execute(ctx, startNode(ctx.graph));
  });
}

export function resetRun(contactId) {
  endRun(contactId);
}

/** Verifica a cada poucos segundos as esperas que venceram. */
export function startScheduler() {
  const pending = new Set(); // esperas já na fila, para não entrar duas vezes
  setInterval(() => {
    for (const w of db.prepare("SELECT * FROM handoff_waits WHERE phase = 1 AND due_at <= datetime('now') LIMIT 200").all()) {
      const key = `h${w.contact_id}`;
      if (pending.has(key)) continue;
      pending.add(key);
      enqueue(w.contact_id, () => handoffDue(w).finally(() => pending.delete(key)));
    }
    const due = db.prepare("SELECT * FROM flow_runs WHERE due_at IS NOT NULL AND due_at <= datetime('now') LIMIT 200").all();
    for (const run of due) {
      const key = `${run.id}:${run.due_at}`;
      if (pending.has(key)) continue;
      pending.add(key);
      enqueue(run.contact_id, async () => {
        try {
          await onDue(run);
        } catch (err) {
          // Falhou (ex.: WhatsApp desconectado): tenta de novo em 5 minutos.
          db.prepare("UPDATE flow_runs SET due_at = datetime('now', '+5 minutes') WHERE id = ? AND due_at = ?").run(run.id, run.due_at);
          throw err;
        } finally {
          pending.delete(key);
        }
      });
    }
  }, 2000).unref();
}
