// Dados do contato usados pelas automações: etiquetas, campos (variáveis) e situação do atendimento.
import { db } from './db.js';
import { publish } from './events.js';
import { recordTagSales } from './sales.js';
import { planAllows } from './billing.js';

export const TAG_COLORS = ['#3b82f6', '#10b981', '#a855f7', '#f59e0b', '#ef4444', '#ec4899', '#14b8a6', '#64748b'];

export function parseTags(str) {
  return [...new Set(String(str || '').split(',').map((t) => t.trim()).filter(Boolean))];
}

export const joinTags = (list) => parseTags(list.join(',')).join(', ');

const sameTag = (a, b) => a.localeCompare(b, 'pt-BR', { sensitivity: 'base' }) === 0;

/** Garante que as etiquetas existem no catálogo do usuário (com uma cor). */
export function ensureTags(userId, names) {
  const insert = db.prepare('INSERT OR IGNORE INTO tags (user_id, name, color) VALUES (?, ?, ?)');
  for (const name of names) {
    const count = db.prepare('SELECT COUNT(*) AS n FROM tags WHERE user_id = ?').get(userId).n;
    insert.run(userId, name.slice(0, 40), TAG_COLORS[count % TAG_COLORS.length]);
  }
}

function reload(contact) {
  return db.prepare('SELECT * FROM contacts WHERE id = ?').get(contact.id);
}

function announce(userId, contact) {
  const fresh = reload(contact);
  if (fresh) {
    Object.assign(contact, fresh);
    publish(userId, 'contact', { contact: fresh });
  }
  return contact;
}

export function addTags(userId, contact, names) {
  if (!planAllows(userId, 'tags')) return contact; // plano sem etiquetas
  const current = parseTags(reload(contact)?.tags);
  const add = parseTags(names.join(',')).filter((n) => !current.some((c) => sameTag(c, n)));
  if (!add.length) return contact;
  ensureTags(userId, add);
  db.prepare('UPDATE contacts SET tags = ? WHERE id = ?').run(joinTags([...current, ...add]), contact.id);
  recordTagSales(userId, contact.id, add);
  return announce(userId, contact);
}

export function removeTags(userId, contact, names) {
  const current = parseTags(reload(contact)?.tags);
  const left = current.filter((c) => !names.some((n) => sameTag(c, n)));
  if (left.length === current.length) return contact;
  db.prepare('UPDATE contacts SET tags = ? WHERE id = ?').run(joinTags(left), contact.id);
  return announce(userId, contact);
}

/** Etiquetas que estão em `after` e não estavam em `before`. */
export function addedTags(before, after) {
  const prev = parseTags(before);
  return parseTags(after).filter((n) => !prev.some((c) => sameTag(c, n)));
}

export function hasTag(contact, names) {
  const current = parseTags(contact.tags);
  return names.some((n) => current.some((c) => sameTag(c, n)));
}

export function getFields(contact) {
  try {
    return JSON.parse(contact.fields || '{}') || {};
  } catch {
    return {};
  }
}

/** Nomes de variável: letras, números e _ (ex.: cidade, data_nascimento). */
export function cleanVarName(name) {
  return String(name || '')
    .trim()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\w]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase()
    .slice(0, 40);
}

export function setField(userId, contact, name, value) {
  const key = cleanVarName(name);
  if (!key) return contact;
  const fields = getFields(reload(contact) || contact);
  if (value === null || value === undefined || value === '') delete fields[key];
  else fields[key] = String(value).slice(0, 2000);
  db.prepare('UPDATE contacts SET fields = ? WHERE id = ?').run(JSON.stringify(fields), contact.id);
  return announce(userId, contact);
}

export function updateContact(userId, contact, changes) {
  const allowed = ['in_service', 'service_taken', 'is_lead', 'bot_paused', 'name', 'tags', 'fields', 'assigned_to'];
  const keys = Object.keys(changes).filter((k) => allowed.includes(k));
  if (!keys.length) return contact;
  // Virou lead agora: guarda quando (para o funil da Visão geral).
  if ('is_lead' in changes) {
    if (changes.is_lead) db.prepare("UPDATE contacts SET lead_at = COALESCE(lead_at, datetime('now')) WHERE id = ?").run(contact.id);
    else db.prepare('UPDATE contacts SET lead_at = NULL WHERE id = ?').run(contact.id);
  }
  db.prepare(`UPDATE contacts SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(
    ...keys.map((k) => changes[k]),
    contact.id
  );
  return announce(userId, contact);
}
