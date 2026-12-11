// Fotos de perfil dos contatos: busca no WhatsApp aos poucos, guarda em data/avatars e confere de novo a cada 3 dias.
import fs from 'node:fs';
import path from 'node:path';
import { db, DATA_DIR } from './db.js';
import * as wa from './whatsapp.js';

export const AVATAR_DIR = path.join(DATA_DIR, 'avatars');
fs.mkdirSync(AVATAR_DIR, { recursive: true });

const MAX_AGE = 3 * 24 * 60 * 60 * 1000;
const queue = [];
const queued = new Set();
let running = false;

const chatIdOf = (c) => c.wa_id || `${c.phone}@c.us`;
const stale = (c) => !c.is_test && (!c.avatar_at || Date.now() - Date.parse(c.avatar_at.replace(' ', 'T') + 'Z') > MAX_AGE);

/** Coloca na fila os contatos cuja foto nunca foi buscada ou está velha. */
export function queueAvatars(contacts) {
  for (const c of contacts) {
    if (!c || queued.has(c.id) || !stale(c)) continue;
    queued.add(c.id);
    queue.push(c.id);
  }
  if (!running) run();
}

// No modo de teste (WA_FAKE=1) cria uma foto simples, para ver a tela funcionando.
function fakeAvatar(c) {
  if (c.id % 3 === 0) return null; // alguns contatos ficam sem foto, como na vida real
  const hue = (c.id * 67) % 360;
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="hsl(${hue},55%,45%)"/><circle cx="32" cy="25" r="11" fill="#fff" opacity=".85"/><path d="M12 60c3-13 12-18 20-18s17 5 20 18" fill="#fff" opacity=".85"/></svg>`);
}

async function fetchOne(id) {
  const c = db.prepare('SELECT * FROM contacts WHERE id = ?').get(id);
  if (!c) return;
  let bytes = null;
  let ext = 'jpg';
  if (wa.FAKE) {
    bytes = fakeAvatar(c);
    ext = 'svg';
  } else {
    const url = await wa.profilePicUrl(c.user_id, chatIdOf(c));
    if (url === undefined) return; // desconectado: tenta na próxima vez
    if (url) {
      const r = await fetch(url, { signal: AbortSignal.timeout(10000) }).catch(() => null);
      if (r?.ok) bytes = Buffer.from(await r.arrayBuffer());
      else if (r) bytes = null;
      else return; // falha de rede: tenta depois
    }
  }
  for (const old of ['jpg', 'svg']) fs.rmSync(path.join(AVATAR_DIR, `c${id}.${old}`), { force: true });
  let file = '';
  if (bytes?.length) {
    file = `c${id}.${ext}`;
    fs.writeFileSync(path.join(AVATAR_DIR, file), bytes);
  }
  db.prepare("UPDATE contacts SET avatar = ?, avatar_at = datetime('now') WHERE id = ?").run(file, id);
}

async function run() {
  running = true;
  while (queue.length) {
    const id = queue.shift();
    try {
      await fetchOne(id);
    } catch (e) {
      console.error('[fotos]', e.message);
    }
    queued.delete(id);
    await new Promise((r) => setTimeout(r, wa.FAKE ? 20 : 400));
  }
  running = false;
}
