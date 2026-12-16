// Worker da Cloudflare para zayedai.com.br.
// O servidor não abre a porta do Node para fora, mas o Zayed AI já está publicado em
// rodrigomarques.click (páginas em /zayed-app/ e a API pela ponte /zayed/index.php?p=).
// Este Worker atende zayedai.com.br com endereços limpos e busca tudo de lá:
//   /                 -> /zayed-app/inicio.html (página de apresentação)
//   /login, /app/...  -> /zayed-app/login.html, /zayed-app/app.html
//   /api/...          -> /zayed/index.php?p=/api/... (a parte depois do "?" vai codificada, como no api.js)
//   /css/x.css etc.   -> /zayed-app/css/x.css
// As páginas descobrem sozinhas que estão na raiz (sem .html) e passam a chamar /api direto.

const ORIGIN = 'https://rodrigomarques.click';
const STATIC = '/zayed-app';
const BRIDGE = '/zayed/index.php?p=';
const PAGES = { '/': 'inicio.html', '/inicio': 'inicio.html', '/login': 'login.html', '/fb': 'fb.html' };

/** Endereço no servidor de origem para um caminho de zayedai.com.br. */
export function targetOf(pathname, search) {
  if (pathname === '/api' || pathname.startsWith('/api/')) {
    return ORIGIN + BRIDGE + pathname + (search && search.length > 1 ? '?' + encodeURIComponent(search.slice(1)) : '');
  }
  let file;
  if (PAGES[pathname]) file = PAGES[pathname];
  else if (pathname === '/app' || pathname.startsWith('/app/')) file = 'app.html';
  else if (/^\/convite\/[a-f0-9]{24,64}$/.test(pathname)) file = 'convite.html';
  else file = pathname.replace(/^\/+/, '');
  return ORIGIN + STATIC + '/' + file + (search || '');
}

/** Redirecionamentos da origem (/zayed-app/login.html) viram endereços limpos (/login). */
export function cleanLocation(loc) {
  if (!loc) return loc;
  let l = loc.replace(ORIGIN, '');
  if (l.startsWith(STATIC + '/')) {
    l = l.slice(STATIC.length);
    l = l.replace(/^\/app\.html#?/, '/app').replace(/^\/inicio\.html/, '/').replace(/^\/(login|convite|fb)\.html/, '/$1');
  }
  return l;
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    // www.zayedai.com.br -> zayedai.com.br
    if (url.hostname.startsWith('www.')) {
      return Response.redirect(`https://${url.hostname.slice(4)}${url.pathname}${url.search}`, 301);
    }
    const headers = new Headers(request.headers);
    for (const h of ['host', 'cf-connecting-ip', 'cf-ipcountry', 'cf-ray', 'cf-visitor', 'x-forwarded-proto', 'x-real-ip']) headers.delete(h);
    const res = await fetch(targetOf(url.pathname, url.search), {
      method: request.method,
      headers,
      body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
      redirect: 'manual',
    });
    const out = new Response(res.body, res);
    const loc = res.headers.get('location');
    if (loc) out.headers.set('location', cleanLocation(loc));
    return out;
  },
};
