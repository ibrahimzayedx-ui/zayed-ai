// Configurações extras: estabilidade dos números, aparelhos, avisos do painel,
// indicações e webhooks de saída (avisar outro sistema quando algo acontece).
import { Router } from 'express';
import crypto from 'node:crypto';
import { db } from './db.js';
import { adminOnly } from './auth.js';
import { onPublish } from './events.js';
import * as wa from './whatsapp.js';
import { billingState, platform, aiState } from './billing.js';
import { voiceBalanceAlerts } from './voice.js';
import { aiBalanceAlerts } from './billing.js';
import { trackingAlerts, chargeAlerts } from './tracking.js';

const wrap = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (!err.status) console.error(err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Erro interno. Tente novamente.' });
  }
};
const fail = (status, message) => Object.assign(new Error(message), { status });
const settingsOf = (id) => {
  try {
    return JSON.parse(db.prepare('SELECT settings FROM users WHERE id = ?').get(id)?.settings || '{}');
  } catch {
    return {};
  }
};

export const configRouter = Router();

// ---------- estabilidade: quedas dos últimos 7 dias ----------
configRouter.get('/connections/stability', (req, res) => {
  const limit = settingsOf(req.user.id).drop_minutes || 10;
  const rows = db.prepare(
    `SELECT d.*, c.name, (julianday(COALESCE(d.up_at, datetime('now'))) - julianday(d.down_at)) * 1440 AS minutes
       FROM connection_drops d JOIN connections c ON c.id = d.connection_id
      WHERE c.user_id = ? AND d.down_at >= datetime('now', '-7 days')
      ORDER BY d.down_at DESC LIMIT 100`
  ).all(req.user.id);
  res.json({
    minutes: limit,
    drops: rows.map((r) => ({
      id: r.id, connection_id: r.connection_id, name: r.name, down_at: r.down_at, up_at: r.up_at,
      minutes: Math.round(r.minutes), kind: r.minutes >= limit ? 'queda' : 'instabilidade',
    })),
  });
});

// ---------- avisos no topo do painel ----------
const startOf = (graph) => {
  try {
    return JSON.parse(graph).nodes.find((n) => n.type === 'start');
  } catch {
    return null;
  }
};

// "(6519) Vendas": os 4 últimos dígitos e o nome, como o número aparece no painel.
const numLabel = (c) => {
  const d = String(c.phone || '').replace(/\D/g, '');
  return d.length >= 4 ? `(${d.slice(-4)}) ${c.name}` : c.name;
};

configRouter.get('/alerts', (req, res) => {
  const conns = wa.listConnections(req.user.id);
  const flows = db.prepare('SELECT graph FROM flows WHERE user_id = ? AND active = 1 AND archived = 0').all(req.user.id);
  const chosen = Object.fromEntries(db.prepare('SELECT c.id, c.default_flow_id FROM connections c JOIN flows f ON f.id = c.default_flow_id AND f.active = 1 AND f.archived = 0 WHERE c.user_id = ?').all(req.user.id).map((r) => [r.id, r.default_flow_id]));
  // Número com o Atendente IA ligado também responde sozinho.
  const aiIds = db.prepare('SELECT connection_id FROM ai_brains WHERE user_id = ? AND enabled = 1').all(req.user.id).map((r) => r.connection_id);
  const ai = aiState(req.user.id);
  const aiOn = new Set(ai.active ? aiIds : []);
  const waAi = new Set(db.prepare('SELECT id FROM connections WHERE user_id = ? AND wa_ai = 1').all(req.user.id).map((r) => r.id));
  const covers = (cid) =>
    aiOn.has(cid) || waAi.has(cid) || !!chosen[cid] || flows.some((f) => {
      const st = startOf(f.graph);
      const fc = Number(st?.data?.connection_id) || 0;
      return st && st.data?.trigger !== 'manual' && (!fc || fc === cid);
    });
  const alerts = [];
  // Número com "Nenhum fluxo" escolhido de propósito (Fluxos padrão) não gera o aviso.
  const offIds = new Set(db.prepare('SELECT id FROM connections WHERE user_id = ? AND default_flow_id = 0').all(req.user.id).map((r) => r.id));
  const noFlow = conns.filter((c) => c.status === 'connected' && !c.paused && !offIds.has(c.id) && !covers(c.id));
  if (noFlow.length) {
    alerts.push({
      id: `noflow-${noFlow.map((c) => c.id).join('-')}`, level: 'warn', action: 'Escolher fluxo', href: '/app/automacoes/padrao',
      text: `${noFlow.length === 1 ? 'O número' : `${noFlow.length} números`} ${noFlow.map(numLabel).join(', ')} ${noFlow.length === 1 ? 'está conectado' : 'estão conectados'} sem nenhuma automação ativa. Quem mandar mensagem não recebe resposta automática.`,
    });
  }
  // Atendente IA ligado, mas os créditos acabaram ou estão no fim.
  if (aiIds.length && !ai.unlimited && ai.credits < 20) {
    alerts.push({
      id: `aicredits-${ai.credits ? 'low' : 'out'}`, level: ai.credits ? 'warn' : 'danger', action: req.role === 'agent' ? null : 'Comprar créditos', href: '/app/ia',
      text: ai.credits
        ? `Restam ${ai.credits} ${ai.credits === 1 ? 'resposta' : 'respostas'} do Atendente IA. Quando acabar, a IA para e o número volta a funcionar só com os fluxos.`
        : 'Os créditos do Atendente IA acabaram. A IA parou de responder; o número continua com os fluxos e a equipe.',
    });
  }
  const down = conns.filter((c) => ['disconnected', 'error'].includes(c.status));
  if (down.length && req.role !== 'agent') {
    alerts.push({
      id: `down-${down.map((c) => c.id).join('-')}`, level: 'danger', icon: 'wifi', action: 'Reconectar', href: '/app/configuracoes/conexoes',
      text: `${down.length} número(s) fora do ar: ${down.map(numLabel).join(', ')}. Nada é enviado nem recebido por ${down.length === 1 ? 'ele' : 'eles'}.`,
    });
  }
  const bill = billingState(req.user.id);
  if (!bill.unlimited) {
    if (!bill.active) {
      alerts.unshift({
        id: 'noplan', level: 'danger', action: req.role === 'agent' ? null : 'Assinar plano', href: '/app/configuracoes/assinatura',
        text: bill.trial_ended ? 'Seu teste grátis acabou. Escolha um plano para voltar a usar o sistema.' : bill.plan ? `Seu plano ${bill.plan.name} venceu. O sistema fica travado até a assinatura ser renovada.` : 'Sua conta está sem plano. Escolha um plano para usar o sistema.',
      });
    } else if (bill.days_left !== null && bill.days_left <= 3) {
      alerts.push({
        id: `ending-${bill.plan_until}`, level: 'warn', action: bill.trial ? 'Assinar agora' : 'Renovar agora', href: '/app/configuracoes/assinatura',
        text: bill.trial ? `Seu teste grátis termina em ${bill.hours_left <= 48 ? `${bill.hours_left} ${bill.hours_left === 1 ? 'hora' : 'horas'}` : `${bill.days_left} dias`}. Assine um plano para continuar usando o sistema depois disso.` : `Sua licença vence em ${bill.days_left} ${bill.days_left === 1 ? 'dia' : 'dias'}. Renove para não interromper suas automações.`,
      });
    }
    if (bill.numbers_offer && req.role !== 'agent') {
      const o = bill.numbers_offer;
      alerts.unshift({ id: `numbers-${o.created_at}`, level: 'warn', action: 'Pagar agora', href: '/app/checkout?tipo=numeros',
        text: `Seu plano pode passar para ${o.total} números de WhatsApp. Falta pagar ${o.amount} para liberar ${o.add === 1 ? 'o novo número' : `os ${o.add} novos números`}.` });
    }
    if (bill.active && bill.limits.voice && bill.tokens.total < 500 && db.prepare('SELECT 1 FROM voices WHERE user_id = ? LIMIT 1').get(req.user.id)) {
      alerts.push({ id: `tokens-${bill.tokens.total}`, level: 'warn', action: 'Comprar tokens', href: '/app/configuracoes/creditos',
        text: `Restam ${bill.tokens.total.toLocaleString('pt-BR')} tokens de voz. Quando acabarem, os blocos "Áudio com voz" deixam de mandar áudio.` });
    }
  }
  const paused = conns.filter((c) => c.paused);
  if (paused.length) {
    alerts.push({
      id: `paused-${paused.map((c) => c.id).join('-')}`, level: 'info', action: 'Ver números', href: '/app/configuracoes/conexoes',
      text: `Robô desligado em ${paused.map((c) => c.name).join(', ')}. Só a equipe responde por ${paused.length === 1 ? 'esse número' : 'esses números'}.`,
    });
  }
  if (bill.super && req.role !== 'agent' && req.member?.id === req.user.id) {
    // Pedidos para ser parceiro: o administrador aprova ou recusa direto no aviso.
    const reqs = db.prepare("SELECT id, name, email FROM users WHERE account_id IS NULL AND aff_status = 'pending' ORDER BY aff_requested_at").all();
    if (reqs.length === 1) {
      const u = reqs[0];
      alerts.unshift({ id: `aff-req-${u.id}`, level: 'warn', icon: 'gift', action: 'Ver pedido', href: '/app/admin?aba=parceiros',
        text: `${u.name} (${u.email}) pediu para participar do Indique e Ganhe e receber comissão pelas indicações.`,
        quick: [{ label: 'Aprovar', primary: true, path: `/admin/affiliates/${u.id}`, body: { action: 'approve' }, done: `Pedido de ${u.name} aprovado. O link de indicação já foi liberado.` },
          { label: 'Recusar', path: `/admin/affiliates/${u.id}`, body: { action: 'reject' }, confirm: `Recusar o pedido de ${u.name}?`, done: 'Pedido recusado.' }] });
    } else if (reqs.length > 1) {
      alerts.unshift({ id: `aff-req-${reqs.map((u) => u.id).join('-')}`, level: 'warn', icon: 'gift', action: 'Ver pedidos', href: '/app/admin?aba=parceiros',
        text: `${reqs.length} clientes pediram para participar do Indique e Ganhe: ${reqs.slice(0, 3).map((u) => u.name).join(', ')}${reqs.length > 3 ? '…' : ''}.` });
    }
    alerts.push(...voiceBalanceAlerts()); // saldo da ElevenLabs e da MiniMax
    alerts.push(...aiBalanceAlerts()); // saldo da Anthropic (Claude)
  }
  if (req.role !== 'agent') {
    // Resposta do pedido de parceria (aparece por 7 dias).
    const me = db.prepare("SELECT aff_status, aff_decided_at FROM users WHERE id = ? AND aff_decided_at > datetime('now', '-7 days')").get(req.user.id);
    if (me?.aff_status === 'approved') alerts.push({ id: `aff-ok-${me.aff_decided_at}`, level: 'info', icon: 'gift', action: 'Ver meu link', href: '/app/indique',
      text: 'Seu pedido de parceria foi aprovado! Seu link de indicação já está liberado em Indique e Ganhe.' });
  }
  alerts.push(...trackingAlerts(req.user.id)); // movimentações novas das entregas (Correios)
  if (req.role !== 'agent') alerts.push(...chargeAlerts(req.user.id)); // entregues e ainda não pagos: cobrar
  if (!bill.active) alerts.splice(0, alerts.length, ...alerts.filter((a) => a.id === 'noplan')); // travada: só o aviso do plano
  res.json(req.role === 'agent' ? alerts.filter((a) => a.level !== 'info').map((a) => ({ ...a, action: null })) : alerts);
});

// ---------- aparelhos (onde a pessoa está logada) ----------
configRouter.get('/devices', (req, res) => {
  const rows = db.prepare('SELECT * FROM sessions WHERE user_id = ? AND revoked = 0 ORDER BY last_seen DESC').all(req.member.id);
  res.json(rows.map((r) => ({ id: r.id, device: r.device, ip: r.ip, created_at: r.created_at, last_seen: r.last_seen, current: r.sid === req.sid })));
});

configRouter.delete('/devices/:id', (req, res) => {
  const r = db.prepare('SELECT * FROM sessions WHERE id = ? AND user_id = ?').get(req.params.id, req.member.id);
  if (!r) return res.status(404).json({ error: 'Aparelho não encontrado.' });
  db.prepare('UPDATE sessions SET revoked = 1 WHERE id = ?').run(r.id);
  res.json({ ok: true, current: r.sid === req.sid });
});

configRouter.post('/devices/logout-others', (req, res) => {
  const { changes } = db.prepare('UPDATE sessions SET revoked = 1 WHERE user_id = ? AND sid <> ? AND revoked = 0').run(req.member.id, req.sid || '');
  res.json({ ok: true, removed: Number(changes) });
});

// ---------- excluir todos os contatos (com confirmação escrita) ----------
configRouter.post('/contacts/delete-all', adminOnly, (req, res) => {
  if (String(req.body?.confirm || '').trim().toUpperCase() !== 'EXCLUIR') return res.status(400).json({ error: 'Digite EXCLUIR para confirmar.' });
  const { changes } = db.prepare('DELETE FROM contacts WHERE user_id = ? AND is_test = 0').run(req.user.id);
  res.json({ ok: true, removed: Number(changes) });
});

// ---------- indique e ganhe ----------
// A pessoa pede para ser parceira; o link só passa a valer depois que o administrador aprova.
configRouter.get('/referral', (req, res) => {
  const u = db.prepare('SELECT aff_status, aff_pix, aff_requested_at, ref_code FROM users WHERE id = ?').get(req.user.id);
  const out = { status: u.aff_status || 'none', pix: u.aff_pix, requested_at: u.aff_requested_at, pct: platform().aff_pct };
  if (u.aff_status !== 'approved') return res.json(out);
  const list = db.prepare(`SELECT u.name, u.created_at, c.amount_cents, c.status AS c_status FROM users u
    LEFT JOIN commissions c ON c.referred_id = u.id AND c.affiliate_id = ? WHERE u.referred_by = ? ORDER BY u.id DESC LIMIT 100`).all(req.user.id, req.user.id);
  const sum = (st) => db.prepare('SELECT COALESCE(SUM(amount_cents), 0) AS c FROM commissions WHERE affiliate_id = ? AND status = ?').get(req.user.id, st).c;
  res.json({ ...out, code: u.ref_code, count: list.length, converted: list.filter((r) => r.c_status).length, pending_cents: sum('pending'), paid_cents: sum('paid'),
    referrals: list.map((r) => ({ name: r.name.split(' ')[0], created_at: r.created_at, commission_cents: r.amount_cents ?? null, commission_status: r.c_status || null })) });
});
const pixOf = (v) => String(v || '').trim().slice(0, 120);
configRouter.post('/referral/apply', adminOnly, (req, res) => {
  const u = db.prepare('SELECT aff_status FROM users WHERE id = ?').get(req.user.id);
  if (u.aff_status === 'approved') return res.status(409).json({ error: 'Você já é parceiro.' });
  if (u.aff_status === 'pending') return res.status(409).json({ error: 'Seu pedido já está em análise.' });
  db.prepare("UPDATE users SET aff_status = 'pending', aff_pix = ?, aff_requested_at = datetime('now') WHERE id = ?").run(pixOf(req.body?.pix), req.user.id);
  res.json({ ok: true });
});
configRouter.put('/referral/pix', adminOnly, (req, res) => {
  db.prepare('UPDATE users SET aff_pix = ? WHERE id = ?').run(pixOf(req.body?.pix), req.user.id);
  res.json({ ok: true });
});

// ---------- webhooks de saída ----------
export const OUT_EVENTS = {
  'message.received': 'Mensagem recebida',
  'message.sent': 'Mensagem enviada',
  'contact.updated': 'Contato criado ou alterado',
  'order.updated': 'Pedido criado ou alterado',
};

function hookOut(h) {
  return { id: h.id, url: h.url, events: JSON.parse(h.events), secret: h.secret, active: !!h.active, logs: JSON.parse(h.logs), created_at: h.created_at };
}

function cleanUrl(u) {
  let url;
  try {
    url = new URL(String(u || '').trim());
  } catch {
    throw fail(400, 'Endereço inválido. Use um link completo, começando com https://');
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw fail(400, 'Use um endereço http:// ou https://');
  // Não deixa apontar para a rede interna do servidor (a não ser que o dono do servidor libere).
  const h = url.hostname.replace(/^\[|\]$/g, '');
  const internal = h === 'localhost' || h.endsWith('.localhost') || /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.)/.test(h) || h === '::1' || /^f[cd]/i.test(h);
  if (internal && process.env.ALLOW_PRIVATE_HOOKS !== '1') throw fail(400, 'Esse endereço é da rede interna e não pode receber avisos.');
  return url.toString().slice(0, 500);
}
const cleanEvents = (e) => (Array.isArray(e) ? e.filter((x) => OUT_EVENTS[x]) : []);

configRouter.get('/out-hooks', adminOnly, (req, res) => {
  res.json({ events: OUT_EVENTS, hooks: db.prepare('SELECT * FROM out_hooks WHERE user_id = ? ORDER BY id').all(req.user.id).map(hookOut) });
});

configRouter.post('/out-hooks', adminOnly, wrap(async (req, res) => {
  const n = db.prepare('SELECT COUNT(*) AS n FROM out_hooks WHERE user_id = ?').get(req.user.id).n;
  if (n >= 10) throw fail(400, 'O limite é de 10 webhooks por conta.');
  const events = cleanEvents(req.body?.events);
  if (!events.length) throw fail(400, 'Escolha pelo menos um evento.');
  const { lastInsertRowid } = db.prepare('INSERT INTO out_hooks (user_id, url, events, secret) VALUES (?, ?, ?, ?)')
    .run(req.user.id, cleanUrl(req.body?.url), JSON.stringify(events), crypto.randomBytes(18).toString('hex'));
  res.status(201).json(hookOut(db.prepare('SELECT * FROM out_hooks WHERE id = ?').get(lastInsertRowid)));
}));

const ownHook = (req) => {
  const h = db.prepare('SELECT * FROM out_hooks WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!h) throw fail(404, 'Webhook não encontrado.');
  return h;
};

configRouter.patch('/out-hooks/:id', adminOnly, wrap(async (req, res) => {
  const h = ownHook(req);
  const b = req.body || {};
  const url = b.url !== undefined ? cleanUrl(b.url) : h.url;
  const events = b.events !== undefined ? cleanEvents(b.events) : JSON.parse(h.events);
  if (!events.length) throw fail(400, 'Escolha pelo menos um evento.');
  const active = b.active !== undefined ? (b.active ? 1 : 0) : h.active;
  db.prepare('UPDATE out_hooks SET url = ?, events = ?, active = ? WHERE id = ?').run(url, JSON.stringify(events), active, h.id);
  res.json(hookOut(db.prepare('SELECT * FROM out_hooks WHERE id = ?').get(h.id)));
}));

configRouter.delete('/out-hooks/:id', adminOnly, wrap(async (req, res) => {
  db.prepare('DELETE FROM out_hooks WHERE id = ?').run(ownHook(req).id);
  res.json({ ok: true });
}));

configRouter.post('/out-hooks/:id/test', adminOnly, wrap(async (req, res) => {
  const h = ownHook(req);
  const log = await deliver(h, 'test', { message: 'Teste do Zayed AI: se você recebeu isto, o webhook está funcionando.' });
  res.json({ ...hookOut(db.prepare('SELECT * FROM out_hooks WHERE id = ?').get(h.id)), last: log });
}));

/** Manda o aviso (POST JSON assinado) e guarda os 20 últimos envios. */
async function deliver(h, event, data) {
  const body = JSON.stringify({ event, sent_at: new Date().toISOString(), data });
  const signature = crypto.createHmac('sha256', h.secret).update(body).digest('hex');
  const t0 = Date.now();
  const log = { at: new Date().toISOString().slice(0, 19).replace('T', ' '), event };
  try {
    const r = await fetch(h.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'ZayedAI-Webhook/1.0', 'X-Zayed-Event': event, 'X-Zayed-Signature': `sha256=${signature}` },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(8000),
    });
    log.status = r.status;
    log.ok = r.ok;
  } catch (err) {
    log.ok = false;
    log.error = err.name === 'TimeoutError' ? 'Sem resposta em 8 segundos' : 'Não foi possível conectar';
  }
  log.ms = Date.now() - t0;
  const cur = db.prepare('SELECT logs FROM out_hooks WHERE id = ?').get(h.id);
  if (cur) db.prepare('UPDATE out_hooks SET logs = ? WHERE id = ?').run(JSON.stringify([log, ...JSON.parse(cur.logs)].slice(0, 20)), h.id);
  return log;
}

// Liga os eventos do painel aos webhooks de saída.
onPublish((userId, event, d) => {
  let name = null;
  let data = null;
  if (event === 'message' && !d.contact?.is_test) {
    name = d.message.direction === 'in' ? 'message.received' : 'message.sent';
    data = { message: d.message, contact: d.contact };
  } else if (event === 'contact' && d.contact && !d.contact.is_test) {
    name = 'contact.updated';
    data = { contact: d.contact };
  } else if (event === 'order' && d.order) {
    name = 'order.updated';
    data = { order: d.order };
  }
  if (!name) return;
  const hooks = db.prepare('SELECT * FROM out_hooks WHERE user_id = ? AND active = 1').all(userId).filter((h) => JSON.parse(h.events).includes(name));
  for (const h of hooks) deliver(h, name, data).catch(() => {});
});
