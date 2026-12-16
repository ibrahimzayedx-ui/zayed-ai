// Ações que só o administrador principal pode fazer: promover/remover administradores e excluir contas ou usuários.
import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { db, MEDIA_DIR } from './db.js';
import { isPrincipal, isSuper } from './billing.js';
import { mailPublic, saveMailSettings, sendMail, licenseMail, checkExpiredLicenses } from './notices.js';
import * as wa from './whatsapp.js';

const fail = (status, message) => Object.assign(new Error(message), { status });
const wrap = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (!err.status) console.error('[admin]', err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Erro interno. Tente novamente.' });
  }
};

export const adminRouter = Router();

const principalOnly = (req, res, next) =>
  req.member.id === req.user.id && isPrincipal(req.user) ? next() : res.status(403).json({ error: 'Só o administrador principal pode fazer isso.' });

const superOnly = (req, res, next) =>
  req.member.id === req.user.id && isSuper(req.user) ? next() : res.status(403).json({ error: 'Só administradores da plataforma podem fazer isso.' });

// ---------- e-mails automáticos (SMTP e aviso de licença vencida) ----------
adminRouter.get('/admin/mail', superOnly, (req, res) => res.json(mailPublic()));
adminRouter.put('/admin/mail', superOnly, wrap(async (req, res) => {
  saveMailSettings(req.body || {});
  res.json(mailPublic());
}));
// Manda para o próprio administrador o aviso de licença, como o cliente recebe.
adminRouter.post('/admin/mail/test', superOnly, wrap(async (req, res) => {
  const c = mailPublic();
  const m = licenseMail('aviso', { name: req.user.name, days: c.grace_days, trial: false, link: c.renew_url });
  const r = await sendMail({ to: req.user.email, subject: `[Teste] ${m.subject}`, html: m.html, text: m.text });
  res.json({ ok: true, to: req.user.email, fake: !!r?.fake });
}));
adminRouter.post('/admin/mail/run', superOnly, wrap(async (req, res) => res.json(await checkExpiredLicenses())));

const accountOrFail = (id) => {
  const a = db.prepare('SELECT * FROM users WHERE id = ? AND account_id IS NULL').get(id);
  if (!a) throw fail(404, 'Conta não encontrada.');
  return a;
};

// Dar ou tirar o acesso de administrador da plataforma.
adminRouter.post('/admin/accounts/:id/role', principalOnly, wrap(async (req, res) => {
  const a = accountOrFail(req.params.id);
  if (isPrincipal(a)) throw fail(400, 'O administrador principal já tem acesso total.');
  db.prepare('UPDATE users SET platform_admin = ? WHERE id = ?').run(req.body?.admin ? 1 : 0, a.id);
  res.json({ ok: true, platform_admin: !!req.body?.admin });
}));

// Excluir uma conta inteira: números, conversas, automações, equipe e arquivos.
adminRouter.delete('/admin/accounts/:id', principalOnly, wrap(async (req, res) => {
  const a = accountOrFail(req.params.id);
  if (isPrincipal(a)) throw fail(400, 'A conta do administrador principal não pode ser excluída.');
  if (String(req.body?.confirm || '') !== 'EXCLUIR') throw fail(400, 'Digite EXCLUIR para confirmar.');
  for (const c of db.prepare('SELECT id FROM connections WHERE user_id = ?').all(a.id)) {
    await wa.removeConnection(c.id).catch((e) => console.warn('[admin] número', c.id, e.message));
  }
  const files = db.prepare('SELECT file FROM media WHERE user_id = ?').all(a.id).map((m) => m.file);
  db.prepare('DELETE FROM users WHERE account_id = ?').run(a.id); // equipe
  db.prepare('DELETE FROM users WHERE id = ?').run(a.id); // o resto sai junto (ON DELETE CASCADE)
  for (const f of files) fs.rm(path.join(MEDIA_DIR, f), () => {});
  console.log(`[admin] conta ${a.id} excluída pelo administrador principal`);
  res.json({ ok: true });
}));

// Excluir um usuário da equipe de qualquer conta.
adminRouter.delete('/admin/members/:id', principalOnly, wrap(async (req, res) => {
  const m = db.prepare('SELECT * FROM users WHERE id = ? AND account_id IS NOT NULL').get(req.params.id);
  if (!m) throw fail(404, 'Usuário não encontrado.');
  db.prepare('UPDATE contacts SET assigned_to = NULL WHERE assigned_to = ?').run(m.id);
  db.prepare('UPDATE messages SET sent_by = NULL WHERE sent_by = ?').run(m.id);
  db.prepare('DELETE FROM users WHERE id = ?').run(m.id);
  res.json({ ok: true });
}));
