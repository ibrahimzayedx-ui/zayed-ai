import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { tituloPeloNome } from './genero.js';

export const DATA_DIR = path.resolve(process.env.DATA_DIR || 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, 'zayed.db'));

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY,
    name          TEXT NOT NULL,
    email         TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS contacts (
    id              INTEGER PRIMARY KEY,
    user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    phone           TEXT NOT NULL,
    wa_id           TEXT,
    name            TEXT,
    notes           TEXT NOT NULL DEFAULT '',
    tags            TEXT NOT NULL DEFAULT '',
    is_test         INTEGER NOT NULL DEFAULT 0,
    bot_paused      INTEGER NOT NULL DEFAULT 0,
    unread          INTEGER NOT NULL DEFAULT 0,
    last_message    TEXT,
    last_message_at TEXT,
    created_at      TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (user_id, phone)
  );

  CREATE TABLE IF NOT EXISTS messages (
    id         INTEGER PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
    direction  TEXT NOT NULL CHECK (direction IN ('in', 'out')),
    body       TEXT NOT NULL,
    source     TEXT NOT NULL DEFAULT 'manual',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_messages_contact ON messages (contact_id, id);

  CREATE TABLE IF NOT EXISTS flows (
    id         INTEGER PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    active     INTEGER NOT NULL DEFAULT 0,
    is_default INTEGER NOT NULL DEFAULT 0,
    graph      TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS flow_runs (
    id         INTEGER PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    contact_id INTEGER NOT NULL UNIQUE REFERENCES contacts(id) ON DELETE CASCADE,
    flow_id    INTEGER NOT NULL REFERENCES flows(id) ON DELETE CASCADE,
    node_id    TEXT NOT NULL,
    vars       TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS wa_sessions (
    user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    status     TEXT NOT NULL DEFAULT 'disconnected',
    phone      TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS tags (
    id         INTEGER PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name       TEXT NOT NULL COLLATE NOCASE,
    color      TEXT NOT NULL DEFAULT '#3b82f6',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (user_id, name)
  );

  CREATE TABLE IF NOT EXISTS media (
    id            INTEGER PRIMARY KEY,
    user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    file          TEXT NOT NULL,
    original_name TEXT NOT NULL,
    mime          TEXT NOT NULL,
    size          INTEGER NOT NULL,
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS quick_replies (
    id         INTEGER PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    shortcut   TEXT NOT NULL COLLATE NOCASE,
    body       TEXT NOT NULL DEFAULT '',
    media_id   INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (user_id, shortcut)
  );

  -- Cada vez que um fluxo roda para um contato (métricas por fluxo).
  CREATE TABLE IF NOT EXISTS flow_executions (
    id         INTEGER PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    flow_id    INTEGER NOT NULL REFERENCES flows(id) ON DELETE CASCADE,
    contact_id INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
    status     TEXT NOT NULL DEFAULT 'running', -- running | waiting | completed | handoff | error | stopped | timeout
    last_node  TEXT,
    error      TEXT,
    started_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    ended_at   TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_exec_flow ON flow_executions (flow_id, started_at);
  CREATE INDEX IF NOT EXISTS idx_exec_user ON flow_executions (user_id, started_at);

  -- Passagens e erros por bloco.
  CREATE TABLE IF NOT EXISTS flow_node_events (
    id           INTEGER PRIMARY KEY,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    flow_id      INTEGER NOT NULL REFERENCES flows(id) ON DELETE CASCADE,
    execution_id INTEGER REFERENCES flow_executions(id) ON DELETE CASCADE,
    node_id      TEXT NOT NULL,
    kind         TEXT NOT NULL DEFAULT 'visit', -- visit | error
    message      TEXT,
    created_at   TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_nodeev_flow ON flow_node_events (flow_id, created_at);

  -- Endereços que recebem as vendas do checkout (Kiwify, Hotmart, Eduzz...).
  CREATE TABLE IF NOT EXISTS webhooks (
    id         INTEGER PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    token      TEXT NOT NULL UNIQUE,
    rules      TEXT NOT NULL DEFAULT '{}',
    received   INTEGER NOT NULL DEFAULT 0,
    last_at    TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS webhook_logs (
    id         INTEGER PRIMARY KEY,
    webhook_id INTEGER NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
    ok         INTEGER NOT NULL DEFAULT 1,
    summary    TEXT NOT NULL DEFAULT '',
    body       TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_wlogs ON webhook_logs (webhook_id, id);

  CREATE TABLE IF NOT EXISTS orders (
    id             INTEGER PRIMARY KEY,
    user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    contact_id     INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
    webhook_id     INTEGER REFERENCES webhooks(id) ON DELETE SET NULL,
    source         TEXT NOT NULL DEFAULT 'manual', -- kiwify | hotmart | eduzz | ... | manual | etiqueta
    external_id    TEXT NOT NULL,
    status         TEXT NOT NULL DEFAULT 'pending', -- pending | abandoned | paid | canceled | refunded
    amount_cents   INTEGER NOT NULL DEFAULT 0,
    currency       TEXT NOT NULL DEFAULT 'BRL',
    product        TEXT NOT NULL DEFAULT '',
    customer_name  TEXT NOT NULL DEFAULT '',
    customer_email TEXT NOT NULL DEFAULT '',
    customer_phone TEXT NOT NULL DEFAULT '',
    payment_method TEXT NOT NULL DEFAULT '',
    created_at     TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at     TEXT NOT NULL DEFAULT (datetime('now')),
    paid_at        TEXT,
    UNIQUE (user_id, source, external_id)
  );
  CREATE INDEX IF NOT EXISTS idx_orders_user ON orders (user_id, created_at);
`);

// Colunas novas em tabelas que já existiam (bancos criados por versões anteriores).
function addColumn(table, def) {
  const name = def.split(' ')[0];
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${def}`);
}
addColumn('contacts', "fields TEXT NOT NULL DEFAULT '{}'"); // variáveis guardadas pelos fluxos
addColumn('contacts', 'in_service INTEGER NOT NULL DEFAULT 0'); // em atendimento por um humano
addColumn('contacts', 'is_lead INTEGER NOT NULL DEFAULT 0');
addColumn('contacts', 'avatar TEXT'); // arquivo da foto de perfil ('' = sem foto)
addColumn('contacts', 'avatar_at TEXT'); // quando a foto foi conferida
addColumn('contacts', 'presence TEXT'); // online | composing | recording | offline
addColumn('contacts', 'presence_at TEXT'); // quando o status mudou
addColumn('contacts', 'last_seen TEXT'); // visto por último (UTC)
// UTMs da venda (para juntar com as campanhas do Meta Ads)
for (const k of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term']) addColumn('orders', `${k} TEXT NOT NULL DEFAULT ''`);
// Fim do funil (automação concluída ou passada para a equipe) e última mensagem do cliente:
// "voltou depois do funil" = mandou mensagem depois que o funil terminou (aviso e filtro do chat).
{
  const had = db.prepare('PRAGMA table_info(contacts)').all().some((c) => c.name === 'funnel_done_at');
  addColumn('contacts', 'funnel_done_at TEXT');
// Quando cada etiqueta entrou no contato (filtro "Só as marcadas hoje" do chat).
db.exec(`CREATE TABLE IF NOT EXISTS contact_tag_log (
  id INTEGER PRIMARY KEY,
  contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  tag TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_tag_log_contact ON contact_tag_log (contact_id, created_at)');
  addColumn('contacts', 'last_in_at TEXT');
  if (!had) {
    db.exec(`UPDATE contacts SET
      funnel_done_at = (SELECT MAX(ended_at) FROM flow_executions e WHERE e.contact_id = contacts.id AND e.status IN ('completed', 'handoff')),
      last_in_at = (SELECT MAX(created_at) FROM messages m WHERE m.contact_id = contacts.id AND m.direction = 'in')`);
    // Funil que começou de novo depois de terminar ainda não terminou.
    db.exec(`UPDATE contacts SET funnel_done_at = NULL WHERE funnel_done_at IS NOT NULL AND EXISTS
      (SELECT 1 FROM flow_executions e WHERE e.contact_id = contacts.id AND e.started_at > contacts.funnel_done_at)`);
  }
}
db.exec('CREATE INDEX IF NOT EXISTS idx_exec_contact ON flow_executions (contact_id)');
addColumn('messages', 'transcript TEXT'); // texto do áudio (botão "Transcrever áudio")
addColumn('orders', "plan TEXT NOT NULL DEFAULT ''"); // plano/oferta (ex.: 4 Meses)
addColumn('orders', "checkout_url TEXT NOT NULL DEFAULT ''"); // link de pagamento do cliente (já preenchido)
addColumn('orders', "gateway_status TEXT NOT NULL DEFAULT ''"); // situação escrita como o checkout mandou (ex.: After Pay)
addColumn('orders', "tracking_url TEXT NOT NULL DEFAULT ''"); // link do rastreio que o checkout mandou
addColumn('orders', "raw_body TEXT NOT NULL DEFAULT ''"); // último aviso do webhook, como chegou
addColumn('orders', 'status_changed_at TEXT'); // quando a situação mudou pela última vez
// Anúncio que trouxe o contato (clique para o WhatsApp): primeiro toque, para medir leads e vendas por criativo.
addColumn('contacts', 'ad_id TEXT');
addColumn('contacts', 'ad_title TEXT');
addColumn('contacts', 'ad_url TEXT'); // link do anúncio que trouxe o contato
addColumn('contacts', 'ad_at TEXT');
addColumn('webhooks', "platform TEXT NOT NULL DEFAULT ''"); // de qual checkout é (escolhido em Integrações)
// Webhook de entrada da tela Configurações › Webhook (custom = 1): mapeamento, etiquetas e fluxo.
addColumn('webhooks', 'custom INTEGER NOT NULL DEFAULT 0');
addColumn('webhooks', "kind TEXT NOT NULL DEFAULT 'automation'"); // automation | orders
addColumn('webhooks', 'active INTEGER NOT NULL DEFAULT 1');
addColumn('webhooks', "config TEXT NOT NULL DEFAULT '{}'");
addColumn('webhooks', 'sample TEXT'); // último JSON recebido
addColumn('webhooks', "month_key TEXT NOT NULL DEFAULT ''");
addColumn('webhooks', 'month_hits INTEGER NOT NULL DEFAULT 0');
addColumn('webhook_logs', 'test INTEGER NOT NULL DEFAULT 0'); // enviado pelo botão de teste da tela
// Perfis das respostas prontas (um por produto, por exemplo). "Geral" é o padrão de cada conta.
db.exec(`CREATE TABLE IF NOT EXISTS qr_profiles (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  is_default  INTEGER NOT NULL DEFAULT 0,
  share_token TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
)`);
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_qr_profiles_share ON qr_profiles (share_token) WHERE share_token IS NOT NULL');
addColumn('quick_replies', 'profile_id INTEGER');
addColumn('quick_replies', 'sort_order INTEGER NOT NULL DEFAULT 0'); // ordem escolhida arrastando na tela
addColumn('quick_replies', "steps TEXT NOT NULL DEFAULT ''"); // fluxo: ids dos atalhos mandados um atrás do outro (ex.: texto + áudio)
addColumn('messages', 'media_id INTEGER');
addColumn('flows', "folder TEXT NOT NULL DEFAULT ''");
addColumn('flows', 'archived INTEGER NOT NULL DEFAULT 0');
addColumn('flows', 'share_token TEXT');
addColumn('flow_runs', "wait_kind TEXT NOT NULL DEFAULT 'reply'"); // reply | timer | buffer
addColumn('flow_runs', 'due_at TEXT'); // quando a espera vence (tempo limite, pausa longa, buffer)
addColumn('flow_runs', 'is_test INTEGER NOT NULL DEFAULT 0');
addColumn('messages', 'wa_msg_id TEXT'); // id da mensagem no WhatsApp (citar, apagar, editar, confirmações)
addColumn('messages', 'ack INTEGER NOT NULL DEFAULT 0'); // -1 falhou, 0 enviando, 1 enviada, 2 entregue, 3 lida
addColumn('messages', 'quoted_id INTEGER'); // mensagem citada (resposta)
addColumn('messages', 'deleted INTEGER NOT NULL DEFAULT 0');
addColumn('messages', 'edited INTEGER NOT NULL DEFAULT 0');
addColumn('contacts', 'archived INTEGER NOT NULL DEFAULT 0');
addColumn('contacts', 'service_taken INTEGER NOT NULL DEFAULT 0'); // um atendente assumiu a conversa
// Última mensagem quando a conversa voltou para o robô: o que a equipe escreveu até ali não cala mais a IA.
addColumn('contacts', 'imported INTEGER NOT NULL DEFAULT 0'); // veio da agenda do Google: não conta como contato novo nas métricas
addColumn('users', 'sign_name TEXT'); // nome que o cliente vê nas mensagens (vazio = o nome do perfil)
addColumn('contacts', 'handed_back_msg INTEGER NOT NULL DEFAULT 0');
// No banco para valer em todo caminho que devolve a conversa (botão, chave do robô, bloco dos fluxos).
db.exec(`CREATE TRIGGER IF NOT EXISTS contacts_handed_back AFTER UPDATE OF bot_paused, in_service ON contacts
  WHEN (OLD.bot_paused = 1 OR OLD.in_service = 1) AND NEW.bot_paused = 0 AND NEW.in_service = 0
  BEGIN UPDATE contacts SET handed_back_msg = COALESCE((SELECT MAX(id) FROM messages WHERE contact_id = NEW.id), 0) WHERE id = NEW.id; END`);
addColumn('media', 'hidden INTEGER NOT NULL DEFAULT 0');
addColumn('flows', 'position INTEGER NOT NULL DEFAULT 0'); // ordem na lista de automações
addColumn('flow_runs', 'execution_id INTEGER');
addColumn('contacts', 'lead_at TEXT'); // quando virou lead (funil)
addColumn('tags', 'value_cents INTEGER NOT NULL DEFAULT 0'); // etiqueta com valor conta como venda // arquivos do chat: fora da biblioteca dos fluxos
// ---------- Etapa 4: equipe, vários números, configurações ----------
addColumn('users', 'account_id INTEGER'); // NULL = dono da conta; senão, membro da equipe do dono
addColumn('users', "role TEXT NOT NULL DEFAULT 'owner'"); // owner | admin | agent
addColumn('users', 'active INTEGER NOT NULL DEFAULT 1');
addColumn('users', "settings TEXT NOT NULL DEFAULT '{}'"); // configurações da conta (só no dono)
addColumn('users', 'last_assigned_at TEXT'); // rodízio da fila de atendimento
addColumn('contacts', 'assigned_to INTEGER'); // atendente responsável pela conversa
addColumn('contacts', 'connection_id INTEGER'); // número do WhatsApp em que a conversa acontece
addColumn('contacts', 'away_at TEXT'); // última mensagem de fora do horário enviada
addColumn('contacts', 'last_agent INTEGER'); // última pessoa da equipe que atendeu (mostra "Atendido por")
db.exec(`
  CREATE TABLE IF NOT EXISTS contact_events (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL,
    contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
    kind       TEXT NOT NULL,
    text       TEXT NOT NULL,
    note       TEXT,
    by_user    INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_contact_events ON contact_events (contact_id, id);
`);
addColumn('contact_events', 'to_user INTEGER'); // transferência: quem recebeu (recebe o aviso)
addColumn('contact_events', 'seen INTEGER NOT NULL DEFAULT 0'); // quem recebeu já viu o aviso
addColumn('contact_events', 'after_msg INTEGER'); // última mensagem da conversa quando o registro foi feito (para ficar no lugar certo)
addColumn('messages', 'sent_by INTEGER'); // membro da equipe que enviou
addColumn('users', "sign_title TEXT");
// Uma vez só: antes todo mundo começava como "Consultor". Quem tem nome feminino e ficou com esse padrão passa a Consultora.
db.exec('CREATE TABLE IF NOT EXISTS app_flags (k TEXT PRIMARY KEY)');
if (!db.prepare("SELECT 1 FROM app_flags WHERE k = 'sign_title_by_name'").get()) {
  const fix = db.prepare("UPDATE users SET sign_title = 'Consultora' WHERE id = ?");
  for (const u of db.prepare("SELECT id, name FROM users WHERE sign_title IS NULL OR sign_title = 'Consultor'").all()) {
    if (tituloPeloNome(u.name) === 'Consultora') fix.run(u.id);
  }
  db.prepare("INSERT INTO app_flags (k) VALUES ('sign_title_by_name')").run();
}
addColumn('users', 'photo_media INTEGER'); // foto da pessoa da equipe (fica na biblioteca, escondida) // como assina no WhatsApp: Consultor, Consultora ou Atendente
// Conversas de antes da etiqueta de atendimento: quem respondeu por último fica como responsável (se ainda em atendimento)
// e como "atendido por". Só mexe onde está vazio.
db.exec(`
  UPDATE contacts SET last_agent = (SELECT sent_by FROM messages m WHERE m.contact_id = contacts.id AND m.sent_by IS NOT NULL ORDER BY m.id DESC LIMIT 1)
   WHERE last_agent IS NULL AND EXISTS (SELECT 1 FROM messages m WHERE m.contact_id = contacts.id AND m.sent_by IS NOT NULL);
  UPDATE contacts SET assigned_to = last_agent
   WHERE assigned_to IS NULL AND last_agent IS NOT NULL AND in_service = 1 AND service_taken = 1;
`);
// Quem está atendendo = quem da equipe respondeu por último (corrige conversas de antes dessa regra).
// Não mexe se houve transferência depois dessa última resposta.
db.exec(`
  UPDATE contacts SET assigned_to = (SELECT m.sent_by FROM messages m WHERE m.contact_id = contacts.id AND m.sent_by IS NOT NULL ORDER BY m.id DESC LIMIT 1)
   WHERE assigned_to IS NOT NULL
     AND assigned_to <> COALESCE((SELECT m.sent_by FROM messages m WHERE m.contact_id = contacts.id AND m.sent_by IS NOT NULL ORDER BY m.id DESC LIMIT 1), assigned_to)
     AND NOT EXISTS (SELECT 1 FROM contact_events e WHERE e.contact_id = contacts.id AND e.created_at >= (SELECT MAX(m.created_at) FROM messages m WHERE m.contact_id = contacts.id AND m.sent_by IS NOT NULL));
`);
db.exec(`
  CREATE TABLE IF NOT EXISTS invites (
    id         INTEGER PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token      TEXT NOT NULL UNIQUE,
    role       TEXT NOT NULL DEFAULT 'agent',
    name       TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    used_at    TEXT
  );
  CREATE TABLE IF NOT EXISTS connections (
    id          INTEGER PRIMARY KEY,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name        TEXT NOT NULL DEFAULT 'WhatsApp',
    session_key TEXT NOT NULL UNIQUE,
    status      TEXT NOT NULL DEFAULT 'disconnected',
    phone       TEXT,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);
// O número que já estava conectado vira a conexão "Principal" e mantém a mesma sessão salva.
for (const w of db.prepare('SELECT * FROM wa_sessions WHERE user_id NOT IN (SELECT user_id FROM connections)').all()) {
  const { lastInsertRowid } = db
    .prepare("INSERT INTO connections (user_id, name, session_key, status, phone) VALUES (?, 'Principal', ?, ?, ?)")
    .run(w.user_id, `user-${w.user_id}`, w.status, w.phone);
  db.prepare('UPDATE contacts SET connection_id = ? WHERE user_id = ? AND connection_id IS NULL').run(lastInsertRowid, w.user_id);
}
db.exec('CREATE INDEX IF NOT EXISTS idx_messages_wa ON messages (wa_msg_id) WHERE wa_msg_id IS NOT NULL');
db.exec('CREATE INDEX IF NOT EXISTS idx_runs_due ON flow_runs (due_at) WHERE due_at IS NOT NULL');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_flows_share ON flows (share_token) WHERE share_token IS NOT NULL');

export const MEDIA_DIR = path.join(DATA_DIR, 'media');
fs.mkdirSync(MEDIA_DIR, { recursive: true });

/** Chave usada para assinar os tokens de login. Gerada uma vez e guardada em data/. */
export function getSecret() {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  const file = path.join(DATA_DIR, 'secret.key');
  if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(48).toString('hex'));
  return fs.readFileSync(file, 'utf8').trim();
}

// ---------- Etapa 5: cor e pausa por número, quedas, aparelhos, indicações ----------
addColumn('connections', 'color TEXT');
addColumn('connections', 'paused INTEGER NOT NULL DEFAULT 0'); // robô desligado neste número
addColumn('connections', 'connected_at TEXT');
addColumn('connections', 'default_flow_id INTEGER');
addColumn('connections', 'flow_seeded INTEGER NOT NULL DEFAULT 0');
addColumn('connections', 'own_flow_id INTEGER');
addColumn('connections', 'own_flow_auto TEXT'); // último nome automático dado à automação (para seguir o nome do número) // a automação própria do número (pasta Automação)
// Produtos: cada produto é um espaço completo (números, automações, conversas...) ligado à conta principal (parent_id),
// que paga o plano. A sessão guarda qual produto está aberto naquele aparelho.
addColumn('users', 'parent_id INTEGER');
// (a coluna product_id de sessions é criada depois da tabela sessions, mais abaixo) // já ganhou a automação própria (não recria se apagarem) // fluxo padrão deste número (Automações › Fluxos padrão)
addColumn('users', 'ref_code TEXT');
addColumn('users', 'referred_by INTEGER');
// Programa de parceiros: a pessoa pede para participar e o administrador aprova (só então o link vale).
{
  const had = db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'aff_status');
  addColumn('users', "aff_status TEXT NOT NULL DEFAULT ''"); // '' | pending | approved | rejected
  addColumn('users', "aff_pix TEXT NOT NULL DEFAULT ''");
  addColumn('users', 'aff_requested_at TEXT');
  addColumn('users', 'aff_decided_at TEXT'); // quando o administrador aprovou ou recusou
  // Quem já tinha link de indicação antes do programa continua com ele valendo.
  if (!had) db.exec("UPDATE users SET aff_status = 'approved' WHERE ref_code IS NOT NULL AND ref_code != ''");
}
db.exec(`
  CREATE TABLE IF NOT EXISTS connection_drops (
    id            INTEGER PRIMARY KEY,
    connection_id INTEGER NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
    down_at       TEXT NOT NULL DEFAULT (datetime('now')),
    up_at         TEXT
  );
  CREATE TABLE IF NOT EXISTS sessions (
    id         INTEGER PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    sid        TEXT NOT NULL UNIQUE,
    device     TEXT NOT NULL DEFAULT '',
    ip         TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    last_seen  TEXT NOT NULL DEFAULT (datetime('now')),
    revoked    INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS out_hooks (
    id         INTEGER PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    url        TEXT NOT NULL,
    events     TEXT NOT NULL DEFAULT '[]',
    secret     TEXT NOT NULL,
    active     INTEGER NOT NULL DEFAULT 1,
    logs       TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);
addColumn('sessions', 'product_id INTEGER'); // qual produto está aberto naquele aparelho


// Limpeza: avisos técnicos do WhatsApp que entraram como mensagem antes do filtro (ex.: "[e2e_notification]").
{
  const junk = ['e2e_notification', 'notification_template', 'notification', 'gp2', 'protocol', 'call_log', 'ciphertext', 'broadcast_notification', 'newsletter_notification'].map((t) => `[${t}]`);
  const marks = junk.map(() => '?').join(',');
  const hit = db.prepare(`SELECT DISTINCT contact_id FROM messages WHERE body IN (${marks})`).all(...junk);
  if (hit.length) {
    db.prepare(`DELETE FROM messages WHERE body IN (${marks})`).run(...junk);
    const last = db.prepare('SELECT body, created_at FROM messages WHERE contact_id = ? ORDER BY id DESC LIMIT 1');
    const upd = db.prepare('UPDATE contacts SET last_message = ?, last_message_at = ? WHERE id = ?');
    for (const { contact_id } of hit) {
      const m = last.get(contact_id);
      upd.run(m ? m.body : null, m ? m.created_at : null, contact_id);
    }
  }
}
