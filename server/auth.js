import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import { db, getSecret } from './db.js';
import { tituloPeloNome } from './genero.js';
import { isSuper, isPrincipal, startTrial, billingState } from './billing.js';

const SECRET = getSecret();
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Nome curto do aparelho a partir do navegador (ex.: "Chrome no Windows"). */
export function deviceName(ua = '') {
  const b = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Navegador';
  const o = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iPhone' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : '';
  return o ? `${b} no ${o}` : b;
}

/** Cada login vira um aparelho (sessão) que pode ser removido em Configurações > Aparelhos. */
function sign(user, req) {
  const sid = crypto.randomBytes(16).toString('hex');
  db.prepare('INSERT INTO sessions (user_id, sid, device, ip) VALUES (?, ?, ?, ?)').run(
    user.id, sid, deviceName(req?.get?.('user-agent') || ''), String(req?.ip || '').replace(/^::ffff:/, '').slice(0, 60)
  );
  return jwt.sign({ sub: user.id, sid }, SECRET, { expiresIn: '30d' });
}

const seen = new Map(); // sid -> última gravação de last_seen

const ROLE_LABEL = { owner: 'Dono', admin: 'Administrador', agent: 'Atendente' };

/** Conta (o dono) a que um usuário pertence. */
export function accountOf(u) {
  return u.account_id ? db.prepare('SELECT * FROM users WHERE id = ?').get(u.account_id) : u;
}

export const PANEL_COLORS = ['padrao', 'oceano', 'floresta', 'rubi', 'grafite', 'preto', 'roxo', 'ambar', 'rosa', 'sol'];
export function getSettings(accountId) {
  const row = db.prepare('SELECT settings, name FROM users WHERE id = ?').get(accountId);
  let s = {};
  try {
    s = JSON.parse(row?.settings || '{}');
  } catch {}
  return {
    business_name: s.business_name ?? '',
    panel_color: PANEL_COLORS.includes(s.panel_color) ? s.panel_color : 'padrao', // tema do painel: vale para todos da empresa
    drop_minutes: [2, 5, 10, 15, 30, 60].includes(s.drop_minutes) ? s.drop_minutes : 10, // acima disso é queda
    // Assinatura "Consultor Nome" embaixo da mensagem: ligada por padrão. Guardada em sign2 porque contas antigas
    // têm "signature: false" salvo de quando ela vinha desligada; só vale desligar de novo pela tela.
    signature: s.sign2 !== undefined ? !!s.sign2 : true,
    auto_assign: !!s.auto_assign,
    intro_photo: !!s.intro_photo, // ao assumir/receber a conversa, manda ao cliente a foto e o nome de quem vai atender
    agents_see_all: s.agents_see_all !== false,
    hours: {
      enabled: !!s.hours?.enabled,
      tz: Number.isFinite(s.hours?.tz) ? s.hours.tz : 180, // minutos de diferença do UTC (Brasília = 180)
      days: s.hours?.days || { 1: ['08:00', '18:00'], 2: ['08:00', '18:00'], 3: ['08:00', '18:00'], 4: ['08:00', '18:00'], 5: ['08:00', '18:00'] },
      message: s.hours?.message ?? 'Olá! Nosso atendimento funciona de segunda a sexta, das 8h às 18h. Sua mensagem foi recebida e respondemos assim que voltarmos. 🙂',
    },
  };
}

/** Produtos da conta: a principal primeiro, depois os criados. */
export function productsOf(main) {
  const name = (a) => getSettings(a.id).business_name || a.name;
  return [{ id: main.id, name: name(main), main: true },
    ...db.prepare('SELECT * FROM users WHERE parent_id = ? AND active = 1 ORDER BY id').all(main.id).map((p) => ({ id: p.id, name: name(p), main: false }))];
}

export function publicUser(u, req = null) {
  const account = accountOf(u);
  const prod = req?.product || null;
  const extra = u.account_id && u.role === 'agent' ? {} : {
    products: productsOf(account),
    product_id: prod ? prod.id : account.id,
    ...(prod ? { account_name: getSettings(prod.id).business_name || prod.name, is_super: false, is_principal: false, platform_label: '' } : {}),
  };
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    created_at: u.created_at,
    photo: u.photo_media || null,
    sign_name: u.sign_name || '',
    sign_title: ['Consultor', 'Consultora', 'Atendente'].includes(u.sign_title) ? u.sign_title : tituloPeloNome(u.name),
    role: u.account_id ? u.role : 'owner',
    role_label: ROLE_LABEL[u.account_id ? u.role : 'owner'],
    account_id: account.id,
    account_name: getSettings(account.id).business_name || account.name,
    panel_color: getSettings((prod || account).id).panel_color,
    is_super: !u.account_id && isSuper(account),
    is_principal: !u.account_id && isPrincipal(account),
    locked: !!billingState(account.id)?.locked,
    trial_ended: !!billingState(account.id)?.trial_ended,
    features: billingState(account.id)?.limits?.features || {},
    platform_label: u.account_id ? '' : isPrincipal(account) ? 'Administrador principal' : isSuper(account) ? 'Administrador' : '',
    ...extra,
  };
}

/** Exige um token válido. Aceita o cabeçalho Bearer ou ?token= (usado pelo EventSource). */
export function requireAuth(req, res, next) {
  const header = req.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : req.query.token;
  if (!token) return res.status(401).json({ error: 'Faça login para continuar.' });
  try {
    const { sub, sid } = jwt.verify(String(token), SECRET);
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(sub);
    if (!user || !user.active) throw new Error('usuário removido');
    let sess = null;
    if (sid) {
      sess = db.prepare('SELECT * FROM sessions WHERE sid = ?').get(sid);
      if (!sess || sess.revoked || sess.user_id !== user.id) throw new Error('aparelho removido');
      if (Date.now() - (seen.get(sid) || 0) > 5 * 60 * 1000) {
        seen.set(sid, Date.now());
        db.prepare("UPDATE sessions SET last_seen = datetime('now') WHERE id = ?").run(sess.id);
      }
      req.sid = sid;
    }
    // req.user é sempre a CONTA (o dono): todos os dados ficam guardados nela.
    // req.member é quem está usando o painel (o dono ou alguém da equipe).
    req.member = user;
    req.role = user.account_id ? user.role : 'owner';
    req.user = user.account_id ? db.prepare('SELECT * FROM users WHERE id = ?').get(user.account_id) : user;
    if (!req.user) throw new Error('conta removida');
    // Produto aberto neste aparelho: os dados passam a ser os dele (a conta principal segue em req.main).
    req.main = req.user;
    if (sess?.product_id && req.role !== 'agent') {
      const prod = db.prepare('SELECT * FROM users WHERE id = ? AND parent_id = ? AND active = 1').get(sess.product_id, req.user.id);
      if (prod) {
        req.user = prod;
        req.product = prod;
      }
    }
    next();
  } catch {
    res.status(401).json({ error: 'Sessão expirada. Entre novamente.' });
  }
}

// O que um atendente pode fazer: conversas, contatos e respostas prontas (o resto é de administrador).
const AGENT_ALLOWED = [
  ['GET', /^\/(events|stats|alerts|whatsapp|connections|chats|chats\/\d+\/messages|chats\/\d+\/history|transfers\/pending|contacts|quick-replies|qr-profiles|tags|media|media\/\d+\/file|flows|team|me|devices|referral)$/],
  ['POST', /^\/(chats\/\d+\/(messages|media|read|unread|archive|service|assign)|media|contacts|flows\/\d+\/run|devices\/logout-others)$/],
  ['POST', /^\/chats\/\d+\/messages\/\d+\/transcribe$/], // transcrever áudio da conversa
  ['POST', /^\/chats\/\d+\/stop-flow$/], // "Interromper" a automação que atende o lead
  ['DELETE', /^\/devices\/\d+$/],
  ['PATCH', /^\/(contacts\/\d+|messages\/\d+|me)$/],
  ['GET', /^\/team\/\d+\/photo$/], // foto de quem é da equipe
  ['POST', /^\/transfers\/\d+\/(seen|accept|reject)$/],
  ['POST', /^\/me\/photo$/], ['DELETE', /^\/me\/photo$/], // a própria foto
  ['DELETE', /^\/messages\/\d+$/],
  ['GET', /^\/ai\/questions$/], ['POST', /^\/ai\/questions\/\d+\/(answer|dismiss)$/], // dúvidas da IA
];

export function roleGuard(req, res, next) {
  if (req.role !== 'agent') return next();
  if (AGENT_ALLOWED.some(([m, re]) => m === req.method && re.test(req.path))) return next();
  res.status(403).json({ error: 'Só administradores podem fazer isso.' });
}

/** Só o dono e administradores. */
export function adminOnly(req, res, next) {
  if (req.role === 'agent') return res.status(403).json({ error: 'Só administradores podem fazer isso.' });
  next();
}

export const authRouter = Router();

authRouter.post('/register', async (req, res) => {
  const name = String(req.body?.name || '').trim();
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');

  if (name.length < 2) return res.status(400).json({ error: 'Informe seu nome.' });
  if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'E-mail inválido.' });
  if (password.length < 8) return res.status(400).json({ error: 'A senha precisa ter pelo menos 8 caracteres.' });
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) {
    return res.status(409).json({ error: 'Já existe uma conta com este e-mail.' });
  }

  const hash = await bcrypt.hash(password, 10);
  // Indicação: ?ref=CODIGO no link de cadastro.
  const ref = String(req.body?.ref || '').trim().toUpperCase();
  const referrer = ref ? db.prepare("SELECT id FROM users WHERE ref_code = ? AND account_id IS NULL AND aff_status = 'approved'").get(ref) : null;
  const { lastInsertRowid } = db
    .prepare('INSERT INTO users (name, email, password_hash, referred_by) VALUES (?, ?, ?, ?)')
    .run(name, email, hash, referrer?.id || null);
  startTrial(Number(lastInsertRowid)); // teste grátis do plano escolhido pelo administrador
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(lastInsertRowid);
  res.status(201).json({ token: sign(user, req), user: publicUser(user) });
});

authRouter.post('/login', async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    return res.status(401).json({ error: 'E-mail ou senha incorretos.' });
  }
  if (!user.active) return res.status(403).json({ error: 'Seu acesso foi desativado pelo administrador da conta.' });
  res.json({ token: sign(user, req), user: publicUser(user) });
});

// Tokens antigos (sem aparelho) ganham um novo, já com aparelho, para poderem ser removidos.
authRouter.get('/me', requireAuth, (req, res) =>
  res.json({ user: publicUser(req.member, req), ...(req.sid ? {} : { token: sign(req.member, req) }) }));

// ---------- convites da equipe ----------
function findInvite(token) {
  if (!/^[a-f0-9]{24,64}$/.test(String(token))) return null;
  return db.prepare('SELECT * FROM invites WHERE token = ? AND used_at IS NULL').get(token);
}

authRouter.get('/invite/:token', (req, res) => {
  const inv = findInvite(req.params.token);
  if (!inv) return res.status(404).json({ error: 'Este convite não vale mais. Peça um novo ao administrador.' });
  const owner = db.prepare('SELECT * FROM users WHERE id = ?').get(inv.account_id);
  res.json({ account_name: getSettings(owner.id).business_name || owner.name, role: inv.role, role_label: ROLE_LABEL[inv.role], name: inv.name });
});

authRouter.post('/invite/:token', async (req, res) => {
  const inv = findInvite(req.params.token);
  if (!inv) return res.status(404).json({ error: 'Este convite não vale mais. Peça um novo ao administrador.' });
  const name = String(req.body?.name || '').trim().slice(0, 80);
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  if (name.length < 2) return res.status(400).json({ error: 'Informe seu nome.' });
  if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'E-mail inválido.' });
  if (password.length < 8) return res.status(400).json({ error: 'A senha precisa ter pelo menos 8 caracteres.' });
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) return res.status(409).json({ error: 'Já existe uma conta com este e-mail.' });
  const hash = await bcrypt.hash(password, 10);
  const { lastInsertRowid } = db
    .prepare('INSERT INTO users (name, email, password_hash, account_id, role) VALUES (?, ?, ?, ?, ?)')
    .run(name, email, hash, inv.account_id, inv.role === 'admin' ? 'admin' : 'agent');
  db.prepare("UPDATE invites SET used_at = datetime('now') WHERE id = ?").run(inv.id);
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(lastInsertRowid);
  res.status(201).json({ token: sign(user, req), user: publicUser(user) });
});
