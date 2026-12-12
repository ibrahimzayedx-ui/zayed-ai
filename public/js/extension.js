// Extensão do Chrome: monta o .zip já com o endereço deste servidor e mostra os passos de instalação.
import { apiUrl, url } from './api.js?v=202612120835';
import { icon, esc, toast, modal } from './ui.js?v=202612120835';

const FILES = ['manifest.json', 'config.js', 'content.js', 'content.css', 'panel.html', 'panel.css', 'panel.js', 'icon16.png', 'icon48.png', 'icon128.png'];
const FOLDER = 'zayed-ai-extensao/';

// ---------- .zip simples (sem compressão), feito no navegador ----------
let table;
function crc32(buf) {
  if (!table) table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function zip(files) {
  const enc = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  const d = new Date();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  for (const f of files) {
    const name = enc.encode(f.name);
    const data = f.data;
    const crc = crc32(data);
    const head = new DataView(new ArrayBuffer(30));
    [[0, 0x04034b50, 4], [4, 20, 2], [6, 0x0800, 2], [8, 0, 2], [10, time, 2], [12, date, 2], [14, crc, 4], [18, data.length, 4], [22, data.length, 4], [26, name.length, 2], [28, 0, 2]]
      .forEach(([o, v, n]) => (n === 4 ? head.setUint32(o, v, true) : head.setUint16(o, v, true)));
    parts.push(new Uint8Array(head.buffer), name, data);
    const cd = new DataView(new ArrayBuffer(46));
    [[0, 0x02014b50, 4], [4, 20, 2], [6, 20, 2], [8, 0x0800, 2], [10, 0, 2], [12, time, 2], [14, date, 2], [16, crc, 4], [20, data.length, 4], [24, data.length, 4], [28, name.length, 2], [30, 0, 2], [32, 0, 2], [34, 0, 2], [36, 0, 2], [38, 0, 4], [42, offset, 4]]
      .forEach(([o, v, n]) => (n === 4 ? cd.setUint32(o, v, true) : cd.setUint16(o, v, true)));
    central.push(new Uint8Array(cd.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const cdSize = central.reduce((a, p) => a + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  [[0, 0x06054b50, 4], [4, 0, 2], [6, 0, 2], [8, files.length, 2], [10, files.length, 2], [12, cdSize, 4], [16, offset, 4], [20, 0, 2]]
    .forEach(([o, v, n]) => (n === 4 ? end.setUint32(o, v, true) : end.setUint16(o, v, true)));
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: 'application/zip' });
}

export async function buildZip() {
  const origin = location.origin;
  const apiBase = origin + apiUrl('');
  const appBase = origin + url('/app').replace(/\/app$/, '');
  const enc = new TextEncoder();
  const files = [];
  for (const name of FILES) {
    const r = await fetch(`extension/${name}?v=${Date.now()}`);
    if (!r.ok) throw new Error('Não consegui montar a extensão. Recarregue a página e tente de novo.');
    let data = new Uint8Array(await r.arrayBuffer());
    if (name === 'manifest.json' || name === 'config.js') {
      const text = new TextDecoder().decode(data).replace('__ORIGIN__', origin).replace('__API__', apiBase).replace('__APP__', appBase);
      data = enc.encode(text);
    }
    files.push({ name: FOLDER + name, data });
  }
  return zip(files);
}

export function openExtensionModal() {
  const step = (n, title, body) => `<li><span class="ext-n">${n}</span><div><b>${title}</b><p>${body}</p></div></li>`;
  modal({
    title: 'Instalar a extensão',
    wide: true,
    text: 'O Zayed AI aparece ao lado das conversas do WhatsApp Web, no Google Chrome: dados do cliente, etiquetas, anotações, pedidos e respostas rápidas. São 5 passos e leva cerca de 1 minuto.',
    body: `<button type="button" class="btn btn-primary btn-block ext-dl" id="extDl">${icon('download')} Baixar a extensão (.zip)</button>
      <div class="ext-note">Depois de extrair, guarde a pasta num lugar fixo, como Documentos, e não apague: o Chrome carrega a extensão direto dela.</div>
      <ol class="ext-steps">
        ${step(1, 'Extraia o arquivo', 'Clique com o botão direito no <b>.zip</b> baixado › <b>Extrair tudo</b>. Vai surgir a pasta <b>zayed-ai-extensao</b>.')}
        ${step(2, 'Abra a página de extensões', `Copie o endereço abaixo e cole na barra de endereços do Chrome:<span class="copy-row ext-copy"><input class="input mono" readonly value="chrome://extensions" /><button type="button" class="btn btn-sm" id="extCopy">${icon('copy')} Copiar</button></span>`)}
        ${step(3, 'Ligue o Modo do desenvolvedor', 'É a chave no canto superior direito da página de extensões.')}
        ${step(4, 'Carregue a pasta', 'Clique em <b>Carregar sem compactação</b> e escolha a pasta <b>zayed-ai-extensao</b>.')}
        ${step(5, 'Abra o WhatsApp Web', 'Entre em <a href="https://web.whatsapp.com" target="_blank" rel="noopener">web.whatsapp.com</a> (ou recarregue a página). O painel do Zayed AI aparece na lateral: entre com seu e-mail e senha.')}
      </ol>
      <div class="ext-foot muted small">Deu algum problema? <a href="${esc(url('/app/ajuda'))}" data-link>Fale com o suporte</a></div>`,
    confirm: 'Fechar',
    onConfirm: () => {},
  });
  const back = [...document.querySelectorAll('.modal-back')].pop();
  back.querySelector('#extCopy').onclick = () => navigator.clipboard?.writeText('chrome://extensions').then(() => toast('Endereço copiado.'), () => {});
  back.querySelector('#extDl').onclick = async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    try {
      const blob = await buildZip();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'zayed-ai-extensao.zip';
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      toast('Extensão baixada. Siga os passos abaixo.');
    } catch (er) {
      toast(er.message, 'error');
    }
    b.disabled = false;
  };
}
