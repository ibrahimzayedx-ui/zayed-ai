// Google Agenda: o cliente conecta a agenda dele (login com Google) e a Atendente IA consulta
// os horários ocupados e marca compromissos. A IA só vê QUANDO está ocupado, nunca o título dos eventos.
import { Router } from 'express';
import crypto from 'node:crypto';
import { db } from './db.js';
import { adminOnly } from './auth.js';
import { isSuper } from './billing.js';

const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';
const CAL = 'https://www.googleapis.com/calendar/v3';
const SCOPE = 'openid email https://www.googleapis.com/auth/calendar.events';
// Modo de teste: sem Google de verdade (agenda guardada na memória).
const FAKE = process.env.GOOGLE_FAKE === '1';

// Agenda e contatos são autorizações separadas: a empresa pode ligar só uma, ou usar contas Google diferentes.
const CALENDAR = { table: 'google_calendar', what: 'a Google Agenda', scope: SCOPE, need: 'calendar', param: 'gcal', denied: 'Marque a permissão da agenda na tela do Google para a IA poder marcar horários.' };
const CONTACTS = { table: 'google_contacts', what: 'o Google Contatos', scope: 'openid email https://www.googleapis.com/auth/contacts.readonly', need: 'contacts', param: 'gcontatos', denied: 'Marque a permissão dos contatos na tela do Google para poder carregar a agenda.' };

for (const { table } of [CALENDAR, CONTACTS]) db.exec(`
  CREATE TABLE IF NOT EXISTS ${table} (
    user_id        INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    refresh_token  TEXT,
    access_token   TEXT,
    expires_at     INTEGER NOT NULL DEFAULT 0,
    email          TEXT,
    tz             TEXT NOT NULL DEFAULT 'America/Sao_Paulo',
    oauth_state    TEXT,
    oauth_redirect TEXT,
    oauth_return   TEXT,
    updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// Horários que a IA marcou: só esses ela pode remarcar ou cancelar (nunca os outros eventos da agenda).
db.exec(`
  CREATE TABLE IF NOT EXISTS gcal_events (
    id         INTEGER PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    contact_id INTEGER NOT NULL,
    event_id   TEXT NOT NULL,
    start_ms   INTEGER NOT NULL,
    end_ms     INTEGER NOT NULL,
    title      TEXT NOT NULL DEFAULT '',
    status     TEXT NOT NULL DEFAULT 'marcado',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS gcal_events_contact ON gcal_events (contact_id, start_ms);
`);

const pget = (k) => db.prepare('SELECT value FROM platform WHERE key = ?').get(k)?.value || '';
const pset = (k, v) => db.prepare('INSERT OR REPLACE INTO platform (key, value) VALUES (?, ?)').run(k, String(v));
/** App do Google da plataforma: o dono do Zayed AI cadastra uma vez; os clientes só clicam em "Conectar". */
function app() {
  const id = pget('google_client_id') || process.env.GOOGLE_CLIENT_ID || '';
  const secret = pget('google_client_secret') || process.env.GOOGLE_CLIENT_SECRET || '';
  return id && secret ? { id, secret } : FAKE ? { id: 'teste', secret: 'teste' } : null;
}
const fail = (status, message) => Object.assign(new Error(message), { status });
const wrap = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (!err.status) console.error('[google]', err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Erro interno. Tente novamente.' });
  }
};
const rowOf = (uid, g = CALENDAR) => {
  db.prepare(`INSERT OR IGNORE INTO ${g.table} (user_id) VALUES (?)`).run(uid);
  return db.prepare(`SELECT * FROM ${g.table} WHERE user_id = ?`).get(uid);
};
export const calendarOn = (uid) => !!db.prepare('SELECT 1 FROM google_calendar WHERE user_id = ? AND refresh_token IS NOT NULL').get(uid);
const status = (uid, g = CALENDAR) => {
  const r = rowOf(uid, g);
  return { ready: !!app(), connected: !!r.refresh_token, lost: !r.refresh_token && !!r.email, email: r.email || '', tz: r.tz };
};

// ---------- horário no fuso da agenda ----------
/** Diferença do fuso em ms naquele instante (ex.: São Paulo = -3h). */
function tzOffset(ms, tz) {
  const s = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' }).formatToParts(new Date(ms)).find((p) => p.type === 'timeZoneName')?.value || 'GMT';
  const m = s.match(/GMT([+-])(\d{2}):?(\d{2})?/);
  return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] || 0)) * 60000 : 0;
}
/** "2026-12-24T14:30" no fuso da agenda → instante (ms). */
export function localToMs(local, tz) {
  const m = String(local || '').match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
  if (!m) return NaN;
  const guess = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  return guess - tzOffset(guess - tzOffset(guess, tz), tz);
}
const fmt = (ms, tz, o) => new Intl.DateTimeFormat('pt-BR', { timeZone: tz, ...o }).format(new Date(ms));
const localIso = (ms, tz) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
};

// ---------- chamadas ao Google ----------
const fakeCal = new Map(); // user_id → [{start, end, summary}]
async function token(uid, g = CALENDAR) {
  const r = rowOf(uid, g);
  if (!r.refresh_token) throw fail(409, `Conecte ${g.what} primeiro.`);
  if (r.access_token && r.expires_at > Date.now() + 60000) return r.access_token;
  const a = app();
  if (!a) throw fail(409, 'O login com Google não está configurado nesta plataforma.');
  if (FAKE) return 'fake';
  const j = await fetch(TOKEN, {
    method: 'POST',
    body: new URLSearchParams({ client_id: a.id, client_secret: a.secret, refresh_token: r.refresh_token, grant_type: 'refresh_token' }),
    signal: AbortSignal.timeout(15000),
  }).then((x) => x.json()).catch(() => ({}));
  if (!j.access_token) {
    // Acesso retirado pelo cliente na conta Google: desconecta para a tela mostrar "Conectar" de novo.
    if (j.error === 'invalid_grant') db.prepare(`UPDATE ${g.table} SET refresh_token = NULL, access_token = NULL WHERE user_id = ?`).run(uid);
    throw fail(502, `O Google não liberou o acesso. Conecte ${g.what} de novo em Atendente IA.`);
  }
  db.prepare(`UPDATE ${g.table} SET access_token = ?, expires_at = ? WHERE user_id = ?`).run(j.access_token, Date.now() + (j.expires_in || 3600) * 1000, uid);
  return j.access_token;
}
async function gapi(uid, path, init = {}) {
  const t = await token(uid);
  const r = await fetch(CAL + path, {
    ...init,
    headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
    signal: AbortSignal.timeout(15000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw fail(502, `Google Agenda: ${j.error?.message || r.status}`);
  return j;
}

/** Compromissos ocupados entre dois instantes: [{start, end, allDay}] (sem título). */
async function busy(uid, fromMs, toMs) {
  const tz = rowOf(uid).tz;
  if (FAKE) return (fakeCal.get(uid) || []).filter((e) => e.end > fromMs && e.start < toMs).map(({ id, start, end, summary }) => ({ id, start, end, allDay: false, title: summary || '' }));
  const q = new URLSearchParams({ timeMin: new Date(fromMs).toISOString(), timeMax: new Date(toMs).toISOString(), singleEvents: 'true', orderBy: 'startTime', maxResults: '250' });
  const j = await gapi(uid, `/calendars/primary/events?${q}`);
  if (j.timeZone && j.timeZone !== tz) db.prepare('UPDATE google_calendar SET tz = ? WHERE user_id = ?').run(j.timeZone, uid);
  const z = j.timeZone || tz;
  return (j.items || [])
    .filter((e) => e.status !== 'cancelled' && e.transparency !== 'transparent')
    .map((e) => (e.start?.dateTime ? { id: e.id, start: Date.parse(e.start.dateTime), end: Date.parse(e.end.dateTime), allDay: false, title: e.summary || '' }
      : { id: e.id, start: localToMs(`${e.start.date}T00:00`, z), end: localToMs(`${e.end.date}T00:00`, z), allDay: true, title: e.summary || '' }));
}

/** Texto para a IA: hoje, o fuso e os horários ocupados dos próximos dias. */
export async function agendaText(uid, days = 31) {
  const now = Date.now();
  const list = await busy(uid, now, now + days * 86400000);
  const tz = rowOf(uid).tz;
  const day = (ms) => fmt(ms, tz, { weekday: 'short', day: '2-digit', month: '2-digit' });
  const hm = (ms) => fmt(ms, tz, { hour: '2-digit', minute: '2-digit' });
  const lines = list.map((e) => (e.allDay ? `- ${day(e.start)}: dia inteiro ocupado` : `- ${day(e.start)} das ${hm(e.start)} às ${hm(e.end)}${day(e.end) !== day(e.start) ? ` (até ${day(e.end)})` : ''}`));
  return { now: `${fmt(now, tz, { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' })}, ${hm(now)} (${localIso(now, tz)})`, tz, busy: lines.join('\n') || '- nenhum compromisso' };
}

const whenOf = (ms, tz) => `${fmt(ms, tz, { weekday: 'long', day: '2-digit', month: '2-digit' })} às ${fmt(ms, tz, { hour: '2-digit', minute: '2-digit' })}`;
/** Confere um horário pedido. Devolve {start, end} ou {ok:false, past|conflict}. ignore = evento que está sendo remarcado. */
async function slot(uid, inicio, minutos, ignore = null) {
  const tz = rowOf(uid).tz;
  const start = localToMs(inicio, tz);
  const min = Math.max(5, Math.min(600, Math.round(Number(minutos) || 60)));
  if (!Number.isFinite(start)) throw fail(400, 'Horário inválido.');
  if (start < Date.now() - 5 * 60000) return { ok: false, past: true };
  if (start > Date.now() + 180 * 86400000) throw fail(400, 'Horário longe demais.');
  const end = start + min * 60000;
  if ((await busy(uid, start, end)).some((e) => e.id !== ignore && e.end > start && e.start < end)) return { ok: false, conflict: true };
  return { ok: true, start, end, tz };
}
const span = (s) => ({ start: { dateTime: `${localIso(s.start, s.tz)}:00`, timeZone: s.tz }, end: { dateTime: `${localIso(s.end, s.tz)}:00`, timeZone: s.tz } });

/** Marca o compromisso. Confere antes se o horário continua livre. Devolve {ok, past|conflict, when}. */
export async function bookEvent(uid, contactId, { inicio, minutos, titulo, descricao }) {
  const s = await slot(uid, inicio, minutos);
  if (!s.ok) return s;
  const summary = String(titulo || 'Atendimento').slice(0, 200);
  let eventId;
  if (FAKE) {
    eventId = `fake${crypto.randomBytes(6).toString('hex')}`;
    if (!fakeCal.has(uid)) fakeCal.set(uid, []);
    fakeCal.get(uid).push({ id: eventId, start: s.start, end: s.end, summary });
  } else {
    eventId = (await gapi(uid, '/calendars/primary/events', { method: 'POST', body: JSON.stringify({ summary, description: String(descricao || '').slice(0, 2000), ...span(s) }) })).id;
  }
  db.prepare('INSERT INTO gcal_events (user_id, contact_id, event_id, start_ms, end_ms, title) VALUES (?, ?, ?, ?, ?, ?)').run(uid, contactId, eventId, s.start, s.end, summary);
  return { ok: true, when: whenOf(s.start, s.tz) };
}

/** Horários futuros que a IA marcou para este cliente. */
export function contactBookings(uid, contactId) {
  const tz = rowOf(uid).tz;
  return db.prepare("SELECT * FROM gcal_events WHERE user_id = ? AND contact_id = ? AND status = 'marcado' AND end_ms > ? ORDER BY start_ms").all(uid, contactId, Date.now())
    .map((e) => ({ codigo: String(e.id), titulo: e.title, when: whenOf(e.start_ms, tz), minutos: Math.round((e.end_ms - e.start_ms) / 60000) }));
}
const bookingOf = (uid, contactId, codigo) => {
  const e = db.prepare("SELECT * FROM gcal_events WHERE id = ? AND user_id = ? AND contact_id = ? AND status = 'marcado'").get(Number(codigo) || 0, uid, contactId);
  if (!e) throw fail(404, 'Horário não encontrado para este cliente.');
  return e;
};

/** Confere se dá para remarcar (sem mudar nada). Devolve {ok, from, when} ou {ok:false, past|conflict}. */
export async function checkMove(uid, contactId, { codigo, inicio, minutos }) {
  const e = bookingOf(uid, contactId, codigo);
  const s = await slot(uid, inicio, minutos || Math.round((e.end_ms - e.start_ms) / 60000), e.event_id);
  return s.ok ? { ok: true, from: whenOf(e.start_ms, s.tz), when: whenOf(s.start, s.tz), titulo: e.title } : s;
}

/** Remarca um horário que a IA marcou para este cliente. */
export async function moveEvent(uid, contactId, { codigo, inicio, minutos }) {
  const e = bookingOf(uid, contactId, codigo);
  const s = await slot(uid, inicio, minutos || Math.round((e.end_ms - e.start_ms) / 60000), e.event_id);
  if (!s.ok) return s;
  if (FAKE) Object.assign((fakeCal.get(uid) || []).find((x) => x.id === e.event_id) || {}, { start: s.start, end: s.end });
  else await gapi(uid, `/calendars/primary/events/${encodeURIComponent(e.event_id)}`, { method: 'PATCH', body: JSON.stringify(span(s)) });
  db.prepare('UPDATE gcal_events SET start_ms = ?, end_ms = ? WHERE id = ?').run(s.start, s.end, e.id);
  return { ok: true, from: whenOf(e.start_ms, s.tz), when: whenOf(s.start, s.tz) };
}

/** Cancela (apaga da agenda) um horário que a IA marcou para este cliente. */
export async function cancelEvent(uid, contactId, { codigo }) {
  const e = bookingOf(uid, contactId, codigo);
  if (FAKE) fakeCal.set(uid, (fakeCal.get(uid) || []).filter((x) => x.id !== e.event_id));
  else await gapi(uid, `/calendars/primary/events/${encodeURIComponent(e.event_id)}`, { method: 'DELETE' }).catch((err) => {
    if (!/410|404|deleted/i.test(err.message)) throw err; // já apagado na agenda: só marca aqui
  });
  db.prepare("UPDATE gcal_events SET status = 'cancelado' WHERE id = ?").run(e.id);
  return { ok: true, when: whenOf(e.start_ms, rowOf(uid).tz) };
}
export const fakeEvents = (uid) => fakeCal.get(uid) || [];

/**
 * Agenda completa para o DONO (com títulos), numerada: a IA devolve o número do compromisso para remarcar ou cancelar.
 * Devolve { now, tz, text, events } — events[n-1] é o compromisso n.
 */
export async function ownerAgenda(uid, days = 31) {
  const now = Date.now();
  const tz = rowOf(uid).tz;
  const events = await busy(uid, now - 12 * 3600000, now + days * 86400000);
  const day = (ms) => fmt(ms, tz, { weekday: 'short', day: '2-digit', month: '2-digit' });
  const hm = (ms) => fmt(ms, tz, { hour: '2-digit', minute: '2-digit' });
  const text = events.map((e, i) => `${i + 1}. ${day(e.start)} ${e.allDay ? 'dia inteiro' : `${hm(e.start)}–${hm(e.end)}`} · ${e.title || '(sem título)'}`).join('\n') || '(nenhum compromisso)';
  return { now: `${fmt(now, tz, { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' })}, ${hm(now)} (${localIso(now, tz)})`, tz, text, events };
}

/** O dono pediu: remarca qualquer compromisso da agenda dele. */
export async function ownerMoveEvent(uid, ev, { inicio, minutos }) {
  const s = await slot(uid, inicio, minutos || Math.round((ev.end - ev.start) / 60000), ev.id);
  if (!s.ok) return s;
  if (FAKE) Object.assign((fakeCal.get(uid) || []).find((x) => x.id === ev.id) || {}, { start: s.start, end: s.end });
  else await gapi(uid, `/calendars/primary/events/${encodeURIComponent(ev.id)}`, { method: 'PATCH', body: JSON.stringify(span(s)) });
  db.prepare("UPDATE gcal_events SET start_ms = ?, end_ms = ? WHERE user_id = ? AND event_id = ? AND status = 'marcado'").run(s.start, s.end, uid, ev.id);
  return { ok: true, from: whenOf(ev.start, s.tz), when: whenOf(s.start, s.tz) };
}

/** O dono pediu: cancela (apaga) qualquer compromisso da agenda dele. */
export async function ownerCancelEvent(uid, ev) {
  if (FAKE) fakeCal.set(uid, (fakeCal.get(uid) || []).filter((x) => x.id !== ev.id));
  else await gapi(uid, `/calendars/primary/events/${encodeURIComponent(ev.id)}`, { method: 'DELETE' }).catch((err) => {
    if (!/410|404|deleted/i.test(err.message)) throw err;
  });
  db.prepare("UPDATE gcal_events SET status = 'cancelado' WHERE user_id = ? AND event_id = ?").run(uid, ev.id);
  return { ok: true, when: whenOf(ev.start, rowOf(uid).tz) };
}

// ---------- rotas ----------
export const gcalRouter = Router();
export const gcalPublic = Router();

// ---------- contatos do Google ----------
/** Telefone do Google → só números com DDI. null = não dá para saber o número completo (ex.: sem DDD). */
export function contactPhone({ canonicalForm, value } = {}) {
  const raw = String(canonicalForm || value || '').trim();
  let d = raw.replace(/\D/g, '');
  if (!raw.startsWith('+')) {
    if (d.startsWith('00')) d = d.slice(2);
    else {
      d = d.replace(/^0/, '');
      if (d.length === 10 || d.length === 11) d = `55${d}`; // sem DDI: Brasil
      else if (!/^55\d{10,11}$/.test(d)) return null;
    }
  }
  return d.length >= 10 && d.length <= 15 ? d : null;
}
// Brasil: o mesmo celular pode estar guardado com ou sem o 9 da frente.
const phoneKey = (p) => (/^55\d{2}9\d{8}$/.test(p) ? p.slice(0, 4) + p.slice(5) : p);

async function peopleOf(uid) {
  const t = await token(uid, CONTACTS);
  if (FAKE) return [{ names: [{ displayName: 'Ana Google' }], phoneNumbers: [{ value: '(71) 98888-1111', canonicalForm: '+5571988881111' }] }, { names: [{ displayName: 'Beto Google' }], phoneNumbers: [{ value: '71 3333-2222' }] }, { names: [{ displayName: 'Sem DDD' }], phoneNumbers: [{ value: '98888-1111' }] }];
  const all = [];
  let page = '';
  do {
    const q = new URLSearchParams({ personFields: 'names,organizations,phoneNumbers', pageSize: '1000', ...(page ? { pageToken: page } : {}) });
    const r = await fetch(`https://people.googleapis.com/v1/people/me/connections?${q}`, { headers: { Authorization: `Bearer ${t}` }, signal: AbortSignal.timeout(20000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      console.error('[google] contatos:', r.status, j.error?.message);
      if (/SERVICE_DISABLED|has not been used|is disabled/.test(JSON.stringify(j.error || ''))) throw fail(502, 'A leitura de contatos ainda não foi ativada na plataforma (People API no Google Cloud). Avise o suporte do Zayed AI.');
      throw fail(502, 'O Google não entregou os contatos agora. Tente de novo em alguns minutos.');
    }
    all.push(...(j.connections || []));
    page = j.nextPageToken || '';
  } while (page);
  return all;
}

/** Traz nomes e telefones para Contatos. Quem já existe só ganha o nome se estiver sem: nada do painel é trocado. */
async function syncContacts(uid) {
  const people = await peopleOf(uid);
  const have = new Map(db.prepare('SELECT id, phone, name FROM contacts WHERE user_id = ? AND is_test = 0').all(uid).map((c) => [phoneKey(c.phone), c]));
  const add = db.prepare('INSERT INTO contacts (user_id, phone, name, imported) VALUES (?, ?, ?, 1)');
  const rename = db.prepare('UPDATE contacts SET name = ? WHERE id = ?');
  const out = { added: 0, named: 0, existing: 0, skipped: 0 };
  db.exec('BEGIN');
  try {
    for (const p of people) {
      const name = String(p.names?.[0]?.displayName || p.organizations?.[0]?.name || '').trim().slice(0, 120) || null;
      for (const n of p.phoneNumbers || []) {
        const phone = contactPhone(n);
        if (!phone) { out.skipped++; continue; }
        const c = have.get(phoneKey(phone));
        if (!c) {
          const { lastInsertRowid: id } = add.run(uid, phone, name);
          have.set(phoneKey(phone), { id, phone, name });
          out.added++;
        } else if (!c.name && name) {
          rename.run(name, c.id);
          c.name = name;
          out.named++;
        } else out.existing++;
      }
    }
    db.prepare("UPDATE google_contacts SET updated_at = datetime('now') WHERE user_id = ?").run(uid);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return out;
}

gcalRouter.get('/google-contacts', (req, res) => res.json(status(req.user.id, CONTACTS)));
gcalRouter.post('/google-contacts/sync', adminOnly, wrap(async (req, res) => res.json(await syncContacts(req.user.id))));
gcalRouter.delete('/google-contacts', adminOnly, (req, res) => {
  db.prepare('UPDATE google_contacts SET refresh_token = NULL, access_token = NULL, email = NULL WHERE user_id = ?').run(req.user.id);
  res.json(status(req.user.id, CONTACTS));
});

gcalRouter.get('/google-calendar', (req, res) => res.json(status(req.user.id)));
gcalRouter.delete('/google-calendar', adminOnly, (req, res) => {
  db.prepare('UPDATE google_calendar SET refresh_token = NULL, access_token = NULL, email = NULL WHERE user_id = ?').run(req.user.id);
  res.json(status(req.user.id));
});

/** Endereço do login com Google. A tela manda o endereço de volta (google.html) e para onde voltar depois. */
const login = (g) => (req, res) => {
  const a = app();
  if (!a) return res.status(400).json({ error: 'A conexão com o Google ainda não foi liberada nesta plataforma. Avise o suporte.' });
  const redirect = String(req.body?.redirect_uri || '');
  if (!/^https:\/\//.test(redirect) && !(FAKE && /^http:\/\/localhost[:/]/.test(redirect))) return res.status(400).json({ error: 'A conexão com o Google só funciona com o painel publicado em https.' });
  const state = `${req.user.id}.${crypto.randomBytes(16).toString('hex')}`;
  // Só volta para o mesmo site do endereço de retorno.
  const origin = new URL(redirect).origin;
  const ret = String(req.body?.return_to || '');
  const returnTo = ret.startsWith(origin + '/') ? ret.slice(0, 300) : origin + '/';
  rowOf(req.user.id, g);
  db.prepare(`UPDATE ${g.table} SET oauth_state = ?, oauth_redirect = ?, oauth_return = ? WHERE user_id = ?`).run(state, redirect, returnTo, req.user.id);
  if (FAKE) return res.json({ url: `${redirect}${redirect.includes('?') ? '&' : '?'}state=${state}&code=TESTE` });
  const u = new URL(AUTH);
  u.searchParams.set('client_id', a.id);
  u.searchParams.set('redirect_uri', redirect);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', g.scope);
  u.searchParams.set('access_type', 'offline'); // acesso que não vence (refresh token)
  u.searchParams.set('prompt', 'consent');
  u.searchParams.set('include_granted_scopes', 'true');
  u.searchParams.set('state', state);
  res.json({ url: u.toString() });
};
gcalRouter.post('/google-calendar/login', adminOnly, login(CALENDAR));
gcalRouter.post('/google-contacts/login', adminOnly, login(CONTACTS));

/** Volta do Google: troca o código pelo acesso e leva a pessoa de volta ao painel. */
gcalPublic.get('/google-calendar/callback', wrap(async (req, res) => {
  const state = String(req.query.state || '');
  const find = (g) => (state ? db.prepare(`SELECT * FROM ${g.table} WHERE oauth_state = ?`).get(state) : null);
  let g = CALENDAR;
  let row = find(g);
  if (!row) row = find((g = CONTACTS)); // o endereço de volta é o mesmo para as duas conexões
  const back = (ok, msg = '') => {
    const to = row?.oauth_return || '/';
    const dest = `${to}${to.includes('?') ? '&' : '?'}${g.param}=${ok ? 'ok' : 'erro'}${msg ? `&msg=${encodeURIComponent(msg)}` : ''}`;
    const js = JSON.stringify(dest).replace(/</g, '\\u003c');
    res.type('html').send(`<!DOCTYPE html><meta charset="utf-8"><title>Zayed AI</title><meta name="viewport" content="width=device-width"><p style="font-family:sans-serif;text-align:center;margin-top:20vh">Voltando para o Zayed AI…</p><script>location.replace(${js})</script>`);
  };
  if (!row) return res.status(400).send('Pedido de conexão expirado. Volte ao painel e tente de novo.');
  db.prepare(`UPDATE ${g.table} SET oauth_state = NULL WHERE user_id = ?`).run(row.user_id);
  if (req.query.error || !req.query.code) return back(false, 'Conexão cancelada.');
  const a = app();
  if (!a) return back(false, 'O login com Google não está configurado.');
  let j;
  if (FAKE) j = { refresh_token: 'fake-refresh', access_token: 'fake', expires_in: 3600, email: 'agenda.teste@gmail.com', scope: g.scope };
  else {
    j = await fetch(TOKEN, {
      method: 'POST',
      body: new URLSearchParams({ code: String(req.query.code), client_id: a.id, client_secret: a.secret, redirect_uri: row.oauth_redirect, grant_type: 'authorization_code' }),
      signal: AbortSignal.timeout(20000),
    }).then((x) => x.json()).catch(() => ({}));
    // O e-mail vem no id_token, que chegou direto do Google por https.
    try {
      j.email = JSON.parse(Buffer.from(String(j.id_token).split('.')[1], 'base64url').toString()).email;
    } catch {}
  }
  if (!j.access_token) return back(false, j.error_description || 'O Google não devolveu o acesso.');
  if (!String(j.scope || '').includes(g.need)) return back(false, g.denied);
  // Sem refresh token (já tinha autorizado antes): mantém o que estava guardado.
  db.prepare(`UPDATE ${g.table} SET refresh_token = COALESCE(?, refresh_token), access_token = ?, expires_at = ?, email = ?, updated_at = datetime('now') WHERE user_id = ?`)
    .run(j.refresh_token || null, j.access_token, Date.now() + (j.expires_in || 3600) * 1000, j.email || null, row.user_id);
  if (!rowOf(row.user_id, g).refresh_token) return back(false, 'O Google não liberou o acesso permanente. Remova o Zayed AI em myaccount.google.com › Segurança › Apps de terceiros e conecte de novo.');
  // Conectou a agenda: a IA já passa a consultar. Reconexão respeita os números que o dono deixou desligados.
  if (g === CALENDAR && !db.prepare('SELECT 1 FROM ai_brains WHERE user_id = ? AND cal_on = 1').get(row.user_id)) db.prepare('UPDATE ai_brains SET cal_on = 1 WHERE user_id = ?').run(row.user_id);
  if (g === CALENDAR) try {
    await busy(row.user_id, Date.now(), Date.now() + 86400000); // já descobre o fuso da agenda
  } catch {}
  back(true);
}));

// ---------- app do Google da plataforma (só o administrador da plataforma) ----------
const superOnly = (req, res, next) => (req.role !== 'agent' && req.member?.id === req.user.id && isSuper(req.user) ? next() : res.status(403).json({ error: 'Só o administrador da plataforma pode fazer isso.' }));
const appInfo = () => {
  const id = pget('google_client_id') || process.env.GOOGLE_CLIENT_ID || '';
  return { client_id: id, has_secret: !!(pget('google_client_secret') || process.env.GOOGLE_CLIENT_SECRET), from_env: !pget('google_client_id') && !!process.env.GOOGLE_CLIENT_ID, ready: !!app() };
};
gcalRouter.get('/admin/google-app', superOnly, (req, res) => res.json(appInfo()));
gcalRouter.put('/admin/google-app', superOnly, (req, res) => {
  const b = req.body || {};
  if (b.remove) {
    db.prepare("DELETE FROM platform WHERE key IN ('google_client_id','google_client_secret')").run();
    return res.json(appInfo());
  }
  const id = String(b.client_id || '').trim();
  if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(id)) return res.status(400).json({ error: 'O ID do cliente termina em .apps.googleusercontent.com (Google Cloud › APIs e serviços › Credenciais).' });
  const secret = String(b.client_secret || '').trim();
  if (!secret && !pget('google_client_secret')) return res.status(400).json({ error: 'Cole a chave secreta do cliente.' });
  if (secret && !/^[\w-]{20,60}$/.test(secret)) return res.status(400).json({ error: 'A chave secreta do cliente parece errada (começa com GOCSPX-).' });
  pset('google_client_id', id);
  if (secret) pset('google_client_secret', secret);
  res.json(appInfo());
});
