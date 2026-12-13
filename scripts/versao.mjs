// Marca a versão nos endereços dos arquivos da tela (?v=...), para navegadores e CDNs (Cloudflare)
// não usarem arquivos antigos guardados depois de uma atualização. Rode antes de publicar: npm run versao
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUB = path.join(ROOT, 'public');
const d = new Date();
const V = process.argv[2] || `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;

const files = [];
(function walk(dir) {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, f.name);
    if (f.isDirectory()) walk(p);
    else if (/\.(js|html)$/.test(f.name)) files.push(p);
  }
})(PUB);

let changed = 0;
for (const file of files) {
  const before = fs.readFileSync(file, 'utf8');
  let s = before
    // import ... from './x.js' / '../x.js' (com ou sem ?v= antigo); também import('./x.js')
    .replace(/((?:from|import)\s*\(?\s*['"])(\.{1,2}\/[^'"?]+\.js)(?:\?v=[^'"]*)?(['"])/g, `$1$2?v=${V}$3`);
  if (file.endsWith('.html')) {
    s = s
      .replace(/(href=")(css\/[^"?]+\.css)(?:\?v=[^"]*)?(")/g, `$1$2?v=${V}$3`)
      .replace(/(src=")(js\/[^"?]+\.js)(?:\?v=[^"]*)?(")/g, `$1$2?v=${V}$3`)
      // ícone da aba: endereço novo a cada versão, senão o navegador continua mostrando o ícone antigo
      .replace(/((?:href|src)=")(img\/[^"?]+\.(?:svg|png|ico))(?:\?v=[^"]*)?(")/g, `$1$2?v=${V}$3`)
      // vídeo e capa da página inicial: o mesmo endereço faria o navegador e a Cloudflare mostrarem o vídeo antigo
      .replace(/((?:src|poster)=")(media\/[^"?]+\.(?:mp4|jpg|webm))(?:\?v=[^"]*)?(")/g, `$1$2?v=${V}$3`);
  }
  if (s !== before) {
    fs.writeFileSync(file, s);
    changed++;
  }
}
// inicio.html = cópia da página inicial. Serve para instalações em que o servidor troca o index.html da pasta
// por um redirecionamento para o login: o login manda quem chegou assim para cá.
fs.copyFileSync(path.join(PUB, 'index.html'), path.join(PUB, 'inicio.html'));
console.log(`versão ${V} marcada em ${changed} arquivos`);
