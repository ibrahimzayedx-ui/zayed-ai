// Junta os textos em português das telas (public/) para o dicionário de tradução.
// Uso: node scripts/i18n-extract.mjs > lista.json   (com --missing mostra só o que falta em public/js/i18n-en.js)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const files = [];
(function walk(d) { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory()) walk(p); else if (/\.(js|html)$/.test(f.name) && !/i18n/.test(f.name)) files.push(p); } })(ROOT);

const out = new Set();
const isText = (s) => /[a-záéíóúâêôãõç]{2,}/i.test(s) && !/^[\w.\-/#?=&:%]+$/.test(s.trim()) || /[áéíóúâêôãõç]/i.test(s);
const looksCode = (s) => /^(?:[a-z]+[A-Z]\w*|[\w-]+\.(?:js|css|svg|png|html)|[a-z][\w-]*(?: [a-z][\w-]*)*)$/.test(s.trim()) && !/[áéíóúâêôãõç]/i.test(s) && !/ /.test(s.trim());
function addText(t) {
  // quebra em pedaços de texto visível (sem tags), placeholders {0},{1}
  for (let part of t.split(/<[^>]*>/)) {
    part = part.replace(/\s+/g, ' ').trim();
    if (!part || !isText(part) || looksCode(part)) continue;
    if (/^[{}\d\s.,:;·•()\-–—/|+%]*$/.test(part.replace(/\{\d+\}/g, ''))) continue;
    if (/^\/[\w{]|^\$\{|^\/>/.test(part)) continue;
    if (/[=]["{]|=>|\bdata-|class=|\/g\b|^[#.\[\]'"]|[{};]\s*$|^\W*\{\d+\}\W*$|\$\{|&gt;|&amp;/.test(part)) continue;
    if (/^[A-Z][a-z]+ [A-Z][a-z]+$/.test(part) && !/[áéíóúãõç]/.test(part) && /Souza|Silva|Teste|Lima/.test(part)) continue;
    out.add(part);
  }
  // atributos visíveis
  for (const m of t.matchAll(/(?:placeholder|title|aria-label|data-tip)="([^"]+)"/g)) { const v = m[1].trim(); if (isText(v)) out.add(v); }
}
// lê template literal com ${...} aninhado; devolve [textoComPlaceholders, fim, expressões]
function readTemplate(src, i) {
  let s = '', n = 0, exprs = [];
  for (i++; i < src.length; i++) {
    const c = src[i];
    if (c === '\\') { s += src[i + 1]; i++; continue; }
    if (c === '`') return [s, i, exprs];
    if (c === '$' && src[i + 1] === '{') {
      let depth = 1, j = i + 2, start = j;
      while (j < src.length && depth) {
        const d = src[j];
        if (d === '`') { const [, e] = readTemplate(src, j); j = e + 1; continue; }
        if (d === "'" || d === '"') { const q = d; j++; while (j < src.length && src[j] !== q) { if (src[j] === '\\') j++; j++; } j++; continue; }
        if (d === '{') depth++; else if (d === '}') depth--;
        j++;
      }
      exprs.push(src.slice(start, j - 1));
      s += `{${n++}}`; i = j - 1; continue;
    }
    s += c;
  }
  return [s, i, exprs];
}
function scan(src) {
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') { i = src.indexOf('\n', i); if (i < 0) break; continue; }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i) + 1; continue; }
    if (c === '`') {
      const [s, e, exprs] = readTemplate(src, i);
      // placeholders só fazem sentido quando a expressão vira texto; expressões com tags viram quebra
      addText(s.replace(/\{(\d+)\}/g, (m, k) => (/[<`]/.test(exprs[k]) || /\?/.test(exprs[k]) && /['"`]/.test(exprs[k]) ? '<x>' : m)));
      for (const ex of exprs) scan(ex);
      i = e; continue;
    }
    if (c === "'" || c === '"') {
      let j = i + 1, s = '';
      while (j < src.length && src[j] !== c && src[j] !== '\n') { if (src[j] === '\\') { s += src[j + 1]; j += 2; continue; } s += src[j]; j++; }
      if (src[j] === c) addText(s);
      i = j; continue;
    }
  }
}
for (const f of files) {
  const src = fs.readFileSync(f, 'utf8');
  if (f.endsWith('.html')) { addText(src.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, (m) => (scan(m), ''))); }
  else scan(src);
}
// mensagens de erro e avisos do servidor que aparecem na tela
const SRV = path.resolve(ROOT, '..', 'server');
for (const f of fs.readdirSync(SRV).filter((x) => x.endsWith('.js'))) {
  const src = fs.readFileSync(path.join(SRV, f), 'utf8');
  for (const m of src.matchAll(/(?:fail\(\d+,\s*|error:\s*|summary:\s*|note:\s*|throw new Error\()(['`])((?:\\.|(?!\1).)*)\1/g)) {
    let t = m[2]; let n = 0;
    if (m[1] === '`') t = t.replace(/\$\{[^}]*\}/g, () => `{${n++}}`);
    t = t.replace(/\s+/g, ' ').trim();
    if (isText(t) && !/\{\d+\}$/.test(t) || /\{\d+\}/.test(t) && t.length > 8) out.add(t);
  }
}
let list = [...out].sort();
if (process.argv.includes('--missing')) {
  const dict = (await import('file://' + path.join(ROOT, 'js', 'i18n-en.js').replace(/\\/g, '/'))).EN;
  const has = (k) => k in dict || k.replace(/^\{\d+\} /, '') in dict;
  list = list.filter((k) => !has(k) && !/^(var\(|audio\/|input|translate\(|\{\d+\}(px| MB| KB| ms| tokens)$)/.test(k));
}
process.stdout.write(JSON.stringify(list, null, 1));
