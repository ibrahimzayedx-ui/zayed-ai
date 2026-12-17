// Acesso à API do Zayed AI.
import './i18n.js?v=202612170812';
const TOKEN_KEY = 'zayed_token';
const USER_KEY = 'zayed_user';

export const auth = {
  get token() {
    return localStorage.getItem(TOKEN_KEY);
  },
  get user() {
    try {
      return JSON.parse(localStorage.getItem(USER_KEY));
    } catch {
      return null;
    }
  },
  save({ token, user }) {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(USER_KEY, JSON.stringify(user));
  },
  logout() {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    location.href = url('/login');
  },
};

// Onde o sistema está instalado (definido no script de endereços das páginas HTML):
// BASE = pasta ('' na raiz do domínio); HASH = páginas .html com a rota depois do # (/zayed-app/app.html#/app/...).
export const BASE = window.ZBASE || '';
export const HASH = !!window.ZHASH;
// Endereço do servidor. Na instalação em /zayed-app, os pedidos passam pela ponte /zayed/index.php?p=.
// Para outra ponte, defina window.__ZAYED_BASE__ antes dos scripts.
const API_PREFIX = window.__ZAYED_BASE__ != null ? window.__ZAYED_BASE__ : HASH && BASE === '/zayed-app' ? '/zayed/index.php?p=' : BASE;
/** Endereço de um pedido ao servidor: apiUrl('/api/chats'). */
// Pela ponte (…index.php?p=), a parte depois do "?" vai codificada: senão o PHP desfaz os %20 e acentos
// e o endereço chega quebrado (ex.: enviar "WhatsApp Image 2026.jpg" dava erro 502).
const BRIDGE = /[?&][^=]+=$/.test(API_PREFIX);
export const apiUrl = (p) => {
  const i = p.indexOf('?');
  if (!BRIDGE || i < 0) return API_PREFIX + p;
  return API_PREFIX + p.slice(0, i + 1) + encodeURIComponent(p.slice(i + 1));
};
/** Endereço de uma tela do sistema: url('/app/conversas'). */
export const url = (p) => (window.zgo ? window.zgo(p) : BASE + p);
function where() {
  if (HASH) {
    const h = location.hash.slice(1) || '/app';
    const i = h.indexOf('?');
    return i < 0 ? [h, ''] : [h.slice(0, i), h.slice(i)];
  }
  const p = BASE && location.pathname.startsWith(BASE) ? location.pathname.slice(BASE.length) : location.pathname;
  return [p || '/', location.search];
}
/** Tela atual sem a pasta: /app/conversas. */
export const appPath = () => where()[0];
/** Parâmetros da tela atual (?aba=...). */
export const appSearch = () => where()[1];
export const query = () => new URLSearchParams(appSearch());

export async function api(path, { method = 'GET', body } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (auth.token) headers.Authorization = `Bearer ${auth.token}`;

  let res;
  try {
    res = await fetch(apiUrl(`/api${path}`), { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  } catch {
    throw new Error('Sem conexão com o servidor.');
  }

  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.startsWith('/auth/')) {
    auth.logout();
    throw new Error(data.error || 'Sessão expirada.');
  }
  // Teste acabou / plano venceu: o app trava e leva para os planos.
  if (res.status === 402 && data.locked) dispatchEvent(new CustomEvent('zayed:locked'));
  // Sem texto (ex.: a ponte PHP descartou a resposta): explica em vez de só mostrar o código.
  if (!res.ok) throw new Error(data.error || (res.status >= 500 ? `O servidor não respondeu direito agora (erro ${res.status}). Tente de novo em instantes.` : `Erro ${res.status}`));
  return data;
}

/** Foto de uma pessoa da equipe (v = versão, para o navegador buscar a nova quando ela trocar). */
export const photoUrl = (id, v) => apiUrl(`/api/team/${id}/photo?v=${encodeURIComponent(v || '')}&token=${encodeURIComponent(auth.token || '')}`);

/** Envia uma foto de perfil: recorta em quadrado e reduz para 512 px (JPG) antes de mandar. */
export async function uploadPhoto(path, file) {
  if (!/^image\//.test(file?.type || '')) throw new Error('Escolha uma imagem (JPG, PNG ou WEBP).');
  const img = await createImageBitmap(file).catch(() => null);
  if (!img) throw new Error('Não consegui abrir essa imagem. Tente uma foto JPG ou PNG.');
  const side = Math.min(img.width, img.height);
  const size = Math.min(512, side);
  const cv = Object.assign(document.createElement('canvas'), { width: size, height: size });
  cv.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size);
  const blob = await new Promise((r) => cv.toBlob(r, 'image/jpeg', 0.88));
  let res;
  try {
    res = await fetch(apiUrl(`/api${path}`), { method: 'POST', headers: { 'Content-Type': 'image/jpeg', Authorization: `Bearer ${auth.token}` }, body: blob });
  } catch {
    throw new Error('Sem conexão com o servidor.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Erro ${res.status}`);
  return data;
}

/** Abre o canal de eventos em tempo real; reconecta sozinho se cair. */
export function connectEvents(handlers) {
  const es = new EventSource(apiUrl(`/api/events?token=${encodeURIComponent(auth.token)}`));
  for (const [event, fn] of Object.entries(handlers)) {
    es.addEventListener(event, (e) => {
      try {
        fn(JSON.parse(e.data));
      } catch (err) {
        console.error(err);
      }
    });
  }
  return es;
}
