// Acesso à API do Zayed AI.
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
    location.href = '/login';
  },
};

export async function api(path, { method = 'GET', body } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (auth.token) headers.Authorization = `Bearer ${auth.token}`;

  let res;
  try {
    res = await fetch(`/api${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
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
  if (!res.ok) throw new Error(data.error || `Erro ${res.status}`);
  return data;
}

/** Abre o canal de eventos em tempo real; reconecta sozinho se cair. */
export function connectEvents(handlers) {
  const es = new EventSource(`/api/events?token=${encodeURIComponent(auth.token)}`);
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
