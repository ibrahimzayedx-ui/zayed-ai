// E-mails automáticos da plataforma (SMTP configurado em Administração › Ajustes › E-mails).
//
// Licença vencida: quando o plano (ou o teste grátis) de uma conta vence e ela ainda tem WhatsApp conectado,
// o dono da conta (o e-mail usado no cadastro) recebe um aviso por dia: "Faltam N dias para desconectarmos seu
// WhatsApp". Ao fim do prazo de tolerância os números são desconectados e vai um último e-mail.
// Renovou no meio do prazo: os avisos param sozinhos (o plano deixa de estar vencido).
import fs from 'node:fs';
import path from 'node:path';
import nodemailer from 'nodemailer';
import { db, DATA_DIR } from './db.js';
import { billingState } from './billing.js';
import { disconnect, FAKE as WA_FAKE } from './whatsapp.js';

db.exec(`
  CREATE TABLE IF NOT EXISTS license_notices (
    user_id    INTEGER NOT NULL,
    plan_until TEXT NOT NULL,
    kind       TEXT NOT NULL,
    sent_at    TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, plan_until, kind)
  );
  CREATE TABLE IF NOT EXISTS license_grace (
    user_id    INTEGER NOT NULL,
    plan_until TEXT NOT NULL,
    deadline   TEXT NOT NULL,
    PRIMARY KEY (user_id, plan_until)
  );
`);

const DAY = 86400000;
const get = (key) => db.prepare('SELECT value FROM platform WHERE key = ?').get(key)?.value || '';
const set = (key, value) => db.prepare('INSERT OR REPLACE INTO platform (key, value) VALUES (?, ?)').run(key, String(value));

/** Configuração de e-mail. A senha nunca sai daqui para a tela. */
export function mailConfig() {
  return {
    host: get('smtp_host') || process.env.SMTP_HOST || '',
    port: Number(get('smtp_port') || process.env.SMTP_PORT || 587),
    user: get('smtp_user') || process.env.SMTP_USER || '',
    pass: get('smtp_pass') || process.env.SMTP_PASS || '',
    // Sem remetente, usa o próprio usuário do SMTP (no Gmail, tem que ser o mesmo e-mail).
    from: get('smtp_from') || process.env.SMTP_FROM || (/@/.test(get('smtp_user') || process.env.SMTP_USER || '') ? `Zayed AI <${get('smtp_user') || process.env.SMTP_USER}>` : ''),
    renew_url: get('renew_url') || (process.env.PUBLIC_URL ? `${String(process.env.PUBLIC_URL).replace(/\/+$/, '')}/app/configuracoes/assinatura` : ''),
    grace_days: Math.min(30, Math.max(1, Number(get('grace_days')) || 3)),
    notices_on: get('license_notices') !== '0',
  };
}
export const mailReady = () => {
  const c = mailConfig();
  return !!(c.host && c.from);
};

/** Ajustes vindos da Administração. Campos ausentes ficam como estão; senha vazia mantém a atual. */
export function saveMailSettings(b = {}) {
  const s = (v, n) => String(v ?? '').trim().slice(0, n);
  if (b.smtp_host !== undefined) set('smtp_host', s(b.smtp_host, 200));
  if (b.smtp_port !== undefined) set('smtp_port', Math.min(65535, Math.max(1, Number(b.smtp_port) || 587)));
  if (b.smtp_user !== undefined) set('smtp_user', s(b.smtp_user, 200));
  if (b.smtp_pass) set('smtp_pass', s(b.smtp_pass, 300));
  if (b.smtp_from !== undefined) set('smtp_from', s(b.smtp_from, 200));
  if (b.renew_url !== undefined) {
    const u = s(b.renew_url, 400);
    if (u && !/^https?:\/\/[^\s"'<>]+$/.test(u)) throw Object.assign(new Error('O link de renovação precisa começar com https://'), { status: 400 });
    set('renew_url', u);
  }
  if (b.grace_days !== undefined) set('grace_days', Math.min(30, Math.max(1, Math.round(Number(b.grace_days) || 3))));
  if (b.license_notices !== undefined) set('license_notices', b.license_notices ? '1' : '0');
}

/** O que a tela de Administração pode ver. */
export function mailPublic() {
  const c = mailConfig();
  return { ...c, pass: undefined, pass_set: !!c.pass, ready: mailReady() };
}

let transport = null;
let transportKey = '';
function transporter() {
  const c = mailConfig();
  const key = JSON.stringify([c.host, c.port, c.user, c.pass]);
  if (!transport || key !== transportKey) {
    transport = nodemailer.createTransport({ host: c.host, port: c.port, secure: c.port === 465, auth: c.user ? { user: c.user, pass: c.pass } : undefined,
      connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000 });
    transportKey = key;
  }
  return transport;
}

/** Envia um e-mail. Sem SMTP no modo de teste, grava em data/outbox para conferir. */
export async function sendMail({ to, subject, html, text }) {
  if (!mailReady()) {
    if (WA_FAKE || process.env.MAIL_FAKE === '1') {
      const dir = path.join(DATA_DIR, 'outbox');
      fs.mkdirSync(dir, { recursive: true });
      const f = path.join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${String(to).replace(/[^a-z0-9@._-]/gi, '_')}.html`);
      fs.writeFileSync(f, `<!-- Para: ${to} | Assunto: ${subject} -->\n${html}`);
      return { fake: true, file: f };
    }
    throw Object.assign(new Error('E-mail não configurado. Preencha o servidor SMTP em Administração › Ajustes.'), { status: 409 });
  }
  try {
    return await transporter().sendMail({ from: mailConfig().from, to, subject, html, text });
  } catch (e) {
    throw Object.assign(new Error(smtpError(e)), { status: 400 }); // 400 passa pela ponte PHP com a mensagem (502 vira erro genérico)
  }
}

/** Explica em português o erro do servidor de e-mail. */
function smtpError(e) {
  const code = e?.code || '';
  const raw = String(e?.response || e?.message || '').slice(0, 200);
  if (code === 'EAUTH' || /535|534|Username and Password|BadCredentials/i.test(raw)) {
    return 'O servidor de e-mail recusou o usuário ou a senha. No Gmail, gere uma senha de app (myaccount.google.com/apppasswords, com a verificação em duas etapas ligada) e cole as 16 letras no campo Senha.';
  }
  if (['ETIMEDOUT', 'ECONNECTION', 'ESOCKET', 'ECONNREFUSED', 'EDNS'].includes(code)) {
    return `Não deu para conectar no servidor de e-mail (${code}). A porta pode estar bloqueada no servidor: tente a porta 465 ou peça para liberar a saída na porta 587.`;
  }
  if (code === 'EENVELOPE' || /553|550|sender/i.test(raw)) return `O remetente foi recusado. No Gmail, use o mesmo e-mail do campo Usuário. (${raw})`;
  return `Falha ao enviar o e-mail: ${raw || code || 'erro desconhecido'}`;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);

/** Modelo do e-mail: cartão escuro com a marca, título, texto e botão. */
function layout({ title, paragraphs, button, link }) {
  const p = paragraphs.map((t) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#cbd5e1">${t}</p>`).join('');
  const btn = button && link
    ? `<table role="presentation" cellspacing="0" cellpadding="0" style="margin:22px auto 8px"><tr><td style="border-radius:10px;background:#3b82f6">
        <a href="${esc(link)}" style="display:inline-block;padding:13px 34px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:10px">${esc(button)}</a></td></tr></table>`
    : '';
  return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title></head>
<body style="margin:0;padding:0;background:#0b1220;font-family:Segoe UI,Roboto,Helvetica,Arial,sans-serif">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#0b1220;padding:32px 12px"><tr><td align="center">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#111a2e;border:1px solid #1e2a44;border-radius:16px;overflow:hidden">
    <tr><td align="center" style="padding:22px;background:#0f1729;border-bottom:1px solid #1e2a44;font-size:22px;font-weight:700;color:#ffffff;letter-spacing:.3px">Zayed <span style="color:#60a5fa">AI</span></td></tr>
    <tr><td style="padding:32px 34px 26px;text-align:center">
      <h1 style="margin:0 0 20px;font-size:22px;line-height:1.35;color:#ffffff">${esc(title)}</h1>
      ${p}${btn}
      <p style="margin:26px 0 0;font-size:14px;line-height:1.6;color:#94a3b8">Tenha um ótimo dia,<br>Equipe Zayed AI</p>
    </td></tr>
    <tr><td align="center" style="padding:16px;border-top:1px solid #1e2a44;font-size:12px;color:#64748b">©${new Date().getFullYear()} Zayed AI. Todos os direitos reservados.</td></tr>
  </table>
</td></tr></table></body></html>`;
}

/** E-mails de licença. kind: 'aviso' (com days) ou 'desconectado'. */
export function licenseMail(kind, { name, days, trial, link }) {
  const first = esc(String(name || '').trim().split(/\s+/)[0] || 'tudo bem');
  const what = trial ? 'Seu teste grátis do Zayed AI terminou' : 'Sua licença Zayed AI venceu';
  if (kind === 'desconectado') {
    const title = 'Desconectamos seu WhatsApp';
    const paragraphs = [`Olá ${first},`,
      `${what} e o prazo para renovação acabou, então desconectamos o seu número de WhatsApp do Zayed AI. As suas conversas, contatos e fluxos continuam guardados.`,
      'Para voltar a usar, renove a assinatura e leia o QR code de novo na tela Conexão.'];
    return { subject: title, html: layout({ title, paragraphs, button: 'Renovar agora', link }), text: `${title}\n\n${paragraphs.join('\n\n').replace(/<[^>]+>/g, '')}\n\nRenovar: ${link}` };
  }
  const title = days === 1 ? 'Falta 1 dia para desconectarmos seu WhatsApp' : `Faltam ${days} dias para desconectarmos seu WhatsApp`;
  const quando = days === 1 ? 'amanhã' : `em ${days} dias`;
  const paragraphs = [`Olá ${first},`,
    `${what} e as automações estão bloqueadas. Por enquanto seu número de WhatsApp continua conectado, mas ${quando} nós vamos desconectá-lo e encerrar a sessão por aqui, se não houver renovação.`,
    'Depois de desconectado, é preciso ler o QR code de novo para reconectar. Renovando antes disso você evita esse passo.'];
  return { subject: title, html: layout({ title, paragraphs, button: 'Renovar agora', link }), text: `${title}\n\n${paragraphs.join('\n\n')}\n\nRenovar: ${link}` };
}

const parseUtc = (s) => (s ? new Date(String(s).replace(' ', 'T') + 'Z') : null);
const sqlUtc = (d) => d.toISOString().slice(0, 19).replace('T', ' ');

/** Marca o aviso como enviado; devolve false se já tinha ido (cada aviso vai uma vez só). */
function claim(userId, until, kind) {
  return db.prepare('INSERT OR IGNORE INTO license_notices (user_id, plan_until, kind) VALUES (?, ?, ?)').run(userId, until, kind).changes > 0;
}

/** Confere as contas vencidas: manda o aviso do dia e desconecta quem passou do prazo. */
export async function checkExpiredLicenses() {
  const c = mailConfig();
  if (!c.notices_on) return { skipped: 'desligado' };
  const now = new Date();
  const rows = db.prepare(`SELECT id, name, email, plan_until, on_trial FROM users
    WHERE account_id IS NULL AND parent_id IS NULL AND plan_until IS NOT NULL AND plan_until < datetime('now') AND plan_until > datetime('now', '-120 days')`).all();
  const out = { avisos: 0, desconectados: 0, erros: 0 };
  for (const a of rows) {
    const st = billingState(a.id);
    if (!st || st.active) continue; // admin, ilimitado ou já renovou
    const conns = db.prepare("SELECT id, status, phone FROM connections WHERE user_id IN (SELECT id FROM users WHERE id = ? OR parent_id = ?) AND COALESCE(kind, 'qr') = 'qr'").all(a.id, a.id); // números dos produtos também
    const live = conns.filter((x) => x.status === 'connected' || x.status === 'connecting' || x.phone);
    if (!live.length) continue; // sem WhatsApp conectado: nada a avisar
    // Prazo: N dias depois do vencimento. Se o sistema só percebeu depois (estava fora do ar), conta N dias a partir de agora.
    let g = db.prepare('SELECT deadline FROM license_grace WHERE user_id = ? AND plan_until = ?').get(a.id, a.plan_until);
    if (!g) {
      const byExpiry = new Date(parseUtc(a.plan_until).getTime() + c.grace_days * DAY);
      const deadline = byExpiry - now > DAY / 2 ? byExpiry : new Date(now.getTime() + c.grace_days * DAY);
      db.prepare('INSERT OR IGNORE INTO license_grace (user_id, plan_until, deadline) VALUES (?, ?, ?)').run(a.id, a.plan_until, sqlUtc(deadline));
      g = { deadline: sqlUtc(deadline) };
    }
    const deadline = parseUtc(g.deadline);
    const ctx = { name: a.name, trial: !!a.on_trial, link: c.renew_url };
    try {
      if (deadline > now) {
        const days = Math.max(1, Math.ceil((deadline - now) / DAY));
        if (claim(a.id, a.plan_until, `aviso-${days}`)) {
          await sendMail({ to: a.email, ...licenseMail('aviso', { ...ctx, days }) });
          out.avisos++;
        }
      } else {
        for (const x of live) await disconnect(x.id).catch((e) => console.error('[licença] falha ao desconectar', x.id, e.message));
        out.desconectados++;
        if (claim(a.id, a.plan_until, 'desconectado')) await sendMail({ to: a.email, ...licenseMail('desconectado', ctx) });
      }
    } catch (e) {
      out.erros++;
      // Não conseguiu enviar: libera para tentar de novo na próxima rodada.
      db.prepare("DELETE FROM license_notices WHERE user_id = ? AND plan_until = ? AND sent_at > datetime('now', '-5 minutes')").run(a.id, a.plan_until);
      console.error('[licença] e-mail não enviado para a conta', a.id, e.message);
    }
  }
  return out;
}

/** Roda a conferência a cada 30 minutos (a primeira, 1 minuto depois de ligar). */
export function startLicenseNotices() {
  const run = () => checkExpiredLicenses().catch((e) => console.error('[licença]', e.message));
  setTimeout(run, 60000).unref();
  setInterval(run, 30 * 60000).unref();
}
