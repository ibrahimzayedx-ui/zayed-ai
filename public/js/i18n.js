// Idioma da tela: português (padrão) ou inglês. Em inglês, troca os textos da página pelo dicionário
// (i18n-en.js) e continua trocando o que aparecer depois (telas novas, avisos, janelas).
// O que o cliente escreveu (mensagens, nomes, notas) não é traduzido.
import { EN } from './i18n-en.js?v=202612102214';

const KEY = 'zayed_lang';
export const LANGS = [['pt', 'Português'], ['en', 'English']];
export const lang = () => (localStorage.getItem(KEY) === 'en' ? 'en' : 'pt');
export const locale = () => (lang() === 'en' ? 'en-US' : 'pt-BR');
export function setLang(l) {
  localStorage.setItem(KEY, l === 'en' ? 'en' : 'pt');
  location.reload();
}

const SKIP_ATTR = 'pre,code,.msg-text,.msg-quote,[data-noi18n]';
const SKIP = 'script,style,textarea,pre,code,.msg-text,.msg-quote,.chat-preview,.msg-file span,.co-pix-code,[data-noi18n],[contenteditable="true"]';
const exact = new Map();
const patterns = [];

function build() {
  for (const [pt, en] of Object.entries(EN)) {
    const k = pt.replace(/\s+/g, ' ').trim();
    if (!/\{\d+\}/.test(k)) { exact.set(k, en); continue; }
    const parts = k.split(/\{(\d+)\}/); // [texto, n, texto, n, texto…]
    const names = [];
    let src = '';
    parts.forEach((part, i) => {
      if (i % 2) { names.push(part); src += '(.+?)'; } else src += part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    });
    try { patterns.push({ re: new RegExp(`^${src}$`, 's'), names, en, size: k.replace(/\{\d+\}/g, '').length }); } catch { /* chave estranha: ignora */ }
  }
  patterns.sort((a, b) => b.size - a.size); // o mais específico primeiro
}

function lookup(core, depth = 0) {
  let out = exact.get(core);
  if (out !== undefined) return out;
  for (const p of patterns) {
    const m = core.match(p.re);
    if (!m) continue;
    const vals = {};
    p.names.forEach((n, i) => (vals[n] = depth < 2 ? lookup(m[i + 1].trim(), depth + 1) ?? m[i + 1] : m[i + 1]));
    return p.en.replace(/\{(\d+)\}/g, (x, n) => (n in vals ? vals[n] : x));
  }
  if (depth > 2) return undefined;
  // pontuação no fim que não está no dicionário ("Texto." / "Texto:")
  const end = core.match(/^(.*?)([.:!?…]+)$/s);
  if (end && end[1]) { const r = lookup(end[1], depth + 1); if (r !== undefined) return r + end[2]; }
  // pedaços separados por " · "
  if (core.includes(' · ')) {
    const parts = core.split(' · ');
    const tr = parts.map((x) => lookup(x.trim(), depth + 1));
    if (tr.some((x) => x !== undefined)) return parts.map((x, i) => tr[i] ?? x).join(' · ');
  }
  return undefined;
}

/** Traduz um texto inteiro (sem mexer nos espaços das pontas). Devolve o mesmo texto se não souber. */
export function t(text) {
  if (lang() !== 'en' || !text) return text;
  const core = text.replace(/\s+/g, ' ').trim();
  if (!core || !/[a-zà-ú]/i.test(core)) return text;
  const out = lookup(core);
  if (out === undefined || out === core) return text;
  const lead = text.match(/^\s*/)[0];
  const trail = text.match(/\s*$/)[0];
  return lead + out + trail;
}

const skip = (el) => !el || !!el.closest?.(SKIP);
const ATTRS = ['placeholder', 'title', 'aria-label'];
function translateAttrs(el) {
  if (!el.getAttribute || el.closest(SKIP_ATTR)) return;
  for (const a of ATTRS) { const v = el.getAttribute(a); if (v) { const tv = t(v); if (tv !== v) el.setAttribute(a, tv); } }
}

function translateNode(root) {
  if (root.nodeType === 3) {
    if (!skip(root.parentElement)) { const v = t(root.nodeValue); if (v !== root.nodeValue) root.nodeValue = v; }
    return;
  }
  if (root.nodeType !== 1) return;
  if (skip(root)) { translateAttrs(root); root.querySelectorAll?.('[placeholder],[title],[aria-label]').forEach(translateAttrs); return; }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: (n) => {
      if (n.nodeType === 1 && n.matches(SKIP)) { translateAttrs(n); return NodeFilter.FILTER_REJECT; }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  for (let n = root; n; n = walker.nextNode()) {
    if (n.nodeType === 3) { const v = t(n.nodeValue); if (v !== n.nodeValue) n.nodeValue = v; continue; }
    translateAttrs(n);
    if (n.tagName === 'INPUT' && /^(button|submit)$/.test(n.type) && n.value) n.value = t(n.value);
  }
}

if (lang() === 'en') {
  build();
  document.documentElement.lang = 'en';
  const run = () => {
    translateNode(document.body);
    document.title = t(document.title);
    new MutationObserver((list) => {
      for (const m of list) {
        if (m.type === 'characterData') translateNode(m.target);
        else if (m.type === 'attributes') translateAttrs(m.target);
        else m.addedNodes.forEach(translateNode);
      }
    }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
    new MutationObserver(() => { const v = t(document.title); if (v !== document.title) document.title = v; })
      .observe(document.querySelector('title') || document.head, { childList: true, subtree: true, characterData: true });
  };
  if (document.body) run(); else addEventListener('DOMContentLoaded', run);
  // avisos nativos do navegador (raros)
  const _alert = window.alert.bind(window); window.alert = (m) => _alert(t(String(m)));
  const _confirm = window.confirm.bind(window); window.confirm = (m) => _confirm(t(String(m)));
}
