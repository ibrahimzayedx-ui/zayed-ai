// Acha o ponto (latitude e longitude) no que a pessoa colou: coordenadas ou um link do Google Maps.
const fail = (message) => Object.assign(new Error(message), { status: 400 });
const N = '(-?\\d{1,3}\\.\\d+)';
const PATTERNS = [
  new RegExp(`!3d${N}!4d${N}`), // o lugar em si
  new RegExp(`[?&](?:q|query|destination|daddr)=(?:loc:)?${N},[\\s+]*${N}`),
  new RegExp(`/maps/(?:search|place)/${N},[\\s+]*${N}`),
  new RegExp(`/maps/@${N},${N}`), // mapa sem lugar escolhido. Com lugar, o @ é só o centro da tela (não serve)
];
const valid = (lat, lng) => (Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null);

export function pointIn(text) {
  let t = String(text || '');
  try { t = decodeURIComponent(t); } catch { /* link com % solto: procura como veio */ }
  for (const re of PATTERNS) {
    const m = t.match(re);
    if (m) return valid(Number(m[1]), Number(m[2]));
  }
  return null;
}

// Só endereços do Google: o servidor não abre qualquer link que a pessoa colar, nem segue para fora dele.
const isGoogle = (u) => u.protocol === 'https:' && !u.port && /^(?:(?:www\.|maps\.)?google\.com(?:\.br)?|maps\.app\.goo\.gl|goo\.gl)$/.test(u.hostname);

/** Devolve { lat, lng, url }. Link do Google sem coordenadas: lat e lng nulos (o cliente recebe o próprio link). */
export async function resolvePoint(input) {
  const text = String(input || '').trim();
  const pair = text.match(/^\(?(-?\d{1,3}(?:\.\d+)?)\s*[,;]\s*(-?\d{1,3}(?:\.\d+)?)\)?$/);
  if (pair) {
    const p = valid(Number(pair[1]), Number(pair[2]));
    if (p) return { ...p, url: '' };
    throw fail('Essas coordenadas não existem. Confira a latitude e a longitude.');
  }
  let url;
  try { url = new URL(text.match(/https?:\/\/\S+/)?.[0].replace(/^http:/, 'https:')); } catch { /* não é link */ }
  if (!url || !isGoogle(url)) throw fail('Cole um link do Google Maps (Compartilhar › Copiar link) ou use o botão "Estou no local agora".');
  const link = url.href;
  try {
    for (let i = 0; i < 6; i++) {
      const p = pointIn(url.href);
      if (p) return { ...p, url: '' };
      const r = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(8000), headers: { 'Accept-Language': 'pt-BR' } });
      const next = r.headers.get('location');
      r.body?.cancel().catch(() => {});
      if (!next) break; // shortcut: a página do lugar não traz as coordenadas de forma confiável; usar a API do Google se precisar
      const to = new URL(next, url);
      // Página de consentimento do Google: o link verdadeiro vem dentro dela.
      const cont = to.hostname === 'consent.google.com' && to.searchParams.get('continue');
      url = cont ? new URL(cont) : to;
      if (!isGoogle(url)) break;
    }
  } catch (e) {
    console.warn('[mapa] abrir link:', e.message);
  }
  return { lat: null, lng: null, url: link };
}
