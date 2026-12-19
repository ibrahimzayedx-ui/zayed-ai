// Respostas rápidas: atalhos ("/atalho" no chat) organizados em perfis (um por produto, por exemplo).
// Cada perfil pode ser compartilhado por link e importado em outra conta.
import { api, auth, apiUrl } from '../api.js?v=202612190123';
import { icon, esc, toast, modal, confirmDialog } from '../ui.js?v=202612190123';
import { parseSteps, flowSteps, stepLabel } from '../sendPicker.js?v=202612190123';

const VARS = ['nome', 'primeiro_nome', 'telefone'];
const TYPES = [
  { id: 'flow', label: 'Fluxos', ico: 'flow', exts: [] },
  { id: 'text', label: 'Textos', ico: 'message', exts: [] },
  { id: 'audio', label: 'Áudios', ico: 'mic', pick: 'um áudio', exts: ['.mp3', '.ogg', '.opus', '.m4a', '.wav', '.aac'] },
  { id: 'visual', label: 'Fotos e vídeos', ico: 'file', pick: 'uma foto ou vídeo', exts: ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.mp4', '.mov', '.3gp'] },
  { id: 'doc', label: 'Documentos', ico: 'file', pick: 'um documento', exts: ['.pdf', '.doc', '.docx', '.ppt', '.pptx', '.xls', '.xlsx', '.txt', '.csv', '.zip'] },
];
// O navegador às vezes não informa o tipo (comum com .opus e .m4a no Windows): deduz pela extensão.
const EXT_MIME = { mp3: 'audio/mpeg', ogg: 'audio/ogg', opus: 'audio/ogg', m4a: 'audio/mp4', wav: 'audio/wav', aac: 'audio/aac',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', mp4: 'video/mp4', mov: 'video/quicktime', '3gp': 'video/3gpp',
  pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', txt: 'text/plain', csv: 'text/csv', zip: 'application/zip' };
const mimeOf = (file) => EXT_MIME[file.name.split('.').pop().toLowerCase()] || file.type || 'application/octet-stream';
const slug = (v) => String(v).trim().replace(/^\/+/, '').toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9à-ú_-]/g, '').replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);
const typeOf = (r) => {
  if (r.steps) return 'flow';
  if (!r.media_id) return 'text';
  const m = r.media_mime || '';
  if (m.startsWith('audio/')) return 'audio';
  if (m.startsWith('image/') || m.startsWith('video/')) return 'visual';
  return 'doc';
};

export default {
  mount(root) {
    root.innerHTML = `
      <div class="page">
        <div class="page-head">
          <div>
            <h1>Respostas rápidas</h1>
            <p>Atalhos que a equipe usa dentro da conversa: no chat, digite <b>/</b> e o atalho.</p>
          </div>
          <div class="toolbar">
            <button class="btn" id="examples" title="Cria um perfil com atalhos prontos para venda com pagamento na entrega">${icon('sparkle')} Exemplos prontos (pós-pago)</button>
            <button class="btn" id="import">${icon('link')} Importar por link</button>
            <button class="btn btn-primary" id="add">${icon('upload')} Upload de arquivos</button>
          </div>
        </div>
        <div class="qr-profiles" id="profiles"></div>
        <div class="qr-bar">
          <div class="int-tabs" id="types"></div>
          <div class="search" style="width:260px">${icon('search')}<input class="input" id="q" placeholder="Buscar atalhos" /></div>
        </div>
        <div class="qr-list" id="list"><div class="loading">Carregando…</div></div>
      </div>`;

    const $ = (s) => root.querySelector(s);
    let rows = [];
    let media = [];
    let profiles = [];
    let profileId = Number(sessionStorage.getItem('zayed_qr_profile')) || 0;
    let type = 'text';

    const current = () => profiles.find((p) => p.id === profileId) || profiles[0];

    function renderProfiles() {
      const cur = current();
      $('#profiles').innerHTML = `${profiles.map((p) => `
        <div class="qr-profile ${p.id === cur?.id ? 'on' : ''}">
          <button data-profile="${p.id}">${esc(p.name)}${p.count ? ` <span>${p.count}</span>` : ''}</button>
          ${p.id === cur?.id ? `<button class="qr-p-act" data-share title="Compartilhar perfil">${icon('link', 'mini')}</button>
            ${p.is_default ? '' : `<button class="qr-p-act" data-pedit title="Renomear">${icon('edit', 'mini')}</button>
            <button class="qr-p-act" data-pdel title="Excluir perfil">${icon('trash', 'mini')}</button>`}` : ''}
        </div>`).join('')}
        <button class="qr-new-profile" id="newProfile">${icon('plus', 'mini')} Novo perfil</button>`;
    }

    function renderTypes() {
      const mine = rows.filter((r) => r.profile_id === current()?.id);
      $('#types').innerHTML = TYPES.map((t) => {
        const n = mine.filter((r) => typeOf(r) === t.id).length;
        return `<button data-type="${t.id}" class="${t.id === type ? 'on' : ''}">${t.label}${n ? ` <span>${n}</span>` : ''}</button>`;
      }).join('');
    }

    function renderList() {
      stopAudio();
      const q = $('#q').value.trim().toLowerCase();
      const list = rows.filter((r) => r.profile_id === current()?.id && typeOf(r) === type
        && (!q || r.shortcut.toLowerCase().includes(q) || r.body.toLowerCase().includes(q) || (r.media_name || '').toLowerCase().includes(q)));
      if (!list.length) {
        $('#list').innerHTML = `<div class="card"><div class="empty"><div>
          <div class="icon-wrap">${icon('folder')}</div>
          <h3>${q ? 'Nada encontrado' : 'Nenhum atalho aqui'}</h3>
          <div class="small">${q ? 'Tente outra busca.' : 'Crie o primeiro atalho deste perfil.'}</div>
        </div></div></div>`;
        return;
      }
      const sub = (r) => {
        if (typeOf(r) === 'flow') return `${flowSteps(r, rows).length} mensagens de uma vez: ${esc(flowSteps(r, rows).map(stepLabel).join(' + '))}`;
        const m = r.media_mime || '';
        if (!r.media_id) return esc(r.body.replace(/\s+/g, ' ').slice(0, 110)) + (r.body.length > 110 ? '…' : '');
        const kind = m.startsWith('audio/') ? 'Áudio' : m.startsWith('image/') ? 'Foto' : m.startsWith('video/') ? 'Vídeo' : 'Documento';
        return `${kind} · <span class="qr-file">${esc(r.media_name || '')}</span>`;
      };
      const ico = (r) => (typeOf(r) === 'flow' ? 'flow' : typeOf(r) === 'audio' ? 'mic' : typeOf(r) === 'text' ? 'message' : 'file');
      $('#list').innerHTML = list.map((r) => `
        <div class="qr-item" data-id="${r.id}" ${q ? '' : 'draggable="true"'}>
          ${q ? '' : `<span class="qr-grip" title="Arraste para mudar a ordem">${icon('grip')}</span>`}
          <span class="qr-ico">${icon(ico(r))}</span>
          <div class="qr-info"><b>/${esc(r.shortcut)}</b><span>${sub(r)}</span></div>
          <div class="qr-acts">
            ${typeOf(r) === 'audio' ? `<button class="btn btn-sm btn-ghost qr-play" data-play title="Ouvir o áudio">${icon('play')}</button>`
              : r.media_id ? `<button class="btn btn-sm btn-ghost" data-open title="Abrir o arquivo">${icon('external')}</button>` : ''}
            <button class="btn btn-sm btn-ghost" data-edit title="Editar">${icon('edit')}</button>
            <button class="btn btn-sm btn-ghost btn-danger" data-del title="Excluir">${icon('trash')}</button>
          </div>
        </div>`).join('');
    }

    // Ouvir o áudio / abrir o arquivo: o arquivo pede login, então baixa com o token e toca pelo navegador.
    let audio = null;
    let playing = 0;
    const blobs = new Map();
    async function fileUrl(mediaId) {
      if (blobs.has(mediaId)) return blobs.get(mediaId);
      const res = await fetch(apiUrl(`/api/media/${mediaId}/file`), { headers: { Authorization: `Bearer ${auth.token}` } });
      if (!res.ok) throw new Error('Não foi possível abrir o arquivo.');
      const url = URL.createObjectURL(await res.blob());
      blobs.set(mediaId, url);
      return url;
    }
    function playIcon(id, on) {
      const b = root.querySelector(`.qr-item[data-id="${id}"] [data-play]`);
      if (b) { b.innerHTML = icon(on ? 'pause' : 'play'); b.classList.toggle('on', on); b.title = on ? 'Pausar' : 'Ouvir o áudio'; }
    }
    function stopAudio() {
      if (audio) audio.pause();
      if (playing) playIcon(playing, false);
      playing = 0;
    }
    async function togglePlay(r) {
      if (playing === r.id) return stopAudio();
      stopAudio();
      try {
        playing = r.id;
        playIcon(r.id, true);
        audio = new Audio(await fileUrl(r.media_id));
        audio.onended = stopAudio;
        await audio.play();
      } catch (err) {
        stopAudio();
        toast(err.message || 'Não foi possível tocar este áudio.', 'error');
      }
    }

    // Arrastar para mudar a ordem (salva na hora).
    let dragId = 0;
    $('#list').addEventListener('dragstart', (e) => {
      const it = e.target.closest('.qr-item');
      if (!it) return;
      dragId = Number(it.dataset.id);
      it.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
    });
    $('#list').addEventListener('dragover', (e) => {
      const over = e.target.closest('.qr-item');
      const drag = root.querySelector('.qr-item.dragging');
      if (!over || !drag || over === drag) return;
      e.preventDefault();
      const after = e.clientY > over.getBoundingClientRect().top + over.offsetHeight / 2;
      over.parentNode.insertBefore(drag, after ? over.nextSibling : over);
    });
    $('#list').addEventListener('dragend', async () => {
      const drag = root.querySelector('.qr-item.dragging');
      if (!drag) return;
      drag.classList.remove('dragging');
      const shown = [...root.querySelectorAll('.qr-item')].map((el) => Number(el.dataset.id));
      const others = rows.filter((r) => !shown.includes(r.id)).map((r) => r.id);
      const ids = [...shown, ...others];
      rows.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
      dragId = 0;
      try { await api('/quick-replies/order', { method: 'POST', body: { ids } }); } catch (err) { toast(err.message, 'error'); }
    });

    function render() {
      if (!current()) return;
      profileId = current().id;
      sessionStorage.setItem('zayed_qr_profile', String(profileId));
      renderProfiles();
      renderTypes();
      renderList();
    }

    async function load() {
      [profiles, rows, media] = await Promise.all([api('/qr-profiles'), api('/quick-replies'), api('/media').catch(() => [])]);
      render();
    }

    // Fluxo: escolhe os atalhos (texto, foto, áudio...) que vão juntos, na ordem.
    const kindName = (x) => ({ text: 'Texto', audio: 'Áudio', visual: 'Foto/vídeo', doc: 'Documento' })[typeOf(x)] || '';
    const FILE_KINDS = [
      { id: 'audio', label: 'Áudio', ico: 'mic' },
      { id: 'visual', label: 'Foto ou vídeo', ico: 'image' },
      { id: 'doc', label: 'Documento', ico: 'file' },
    ];
    const flowForm = (r = {}) => {
      const pool = rows.filter((x) => typeOf(x) !== 'flow');
      return `
      <div class="field"><label>Título</label>
        <input class="input" name="shortcut" value="${esc(r.shortcut || '')}" maxlength="40" placeholder="Ex.: boas-vindas com áudio" autocomplete="off" />
        <span class="hint" data-slug>No chat você digita <b>/${esc(r.shortcut || 'nome')}</b>.</span></div>
      <div class="field"><label>Mensagens do fluxo (vão uma atrás da outra)</label>
        <ol class="qf-steps" data-steps></ol>
        <div class="qf-new">
          <button type="button" class="btn btn-sm" data-newtext>${icon('message')} Texto</button>
          ${FILE_KINDS.map((k) => `<button type="button" class="btn btn-sm" data-newfile="${k.id}">${icon(k.ico)} ${k.label}</button>`).join('')}
          <input type="file" hidden data-flowfile />
        </div>
        <div class="qf-text" data-textbox hidden>
          <textarea class="textarea" rows="3" data-newbody placeholder="Digite a mensagem... ({{primeiro_nome}} vira o nome do cliente)"></textarea>
          <div class="qf-text-acts"><button type="button" class="btn btn-sm btn-ghost" data-canceltext>Cancelar</button><button type="button" class="btn btn-sm btn-primary" data-savetext>Adicionar texto</button></div>
        </div>
        ${pool.length ? `<div class="qf-add"><select class="select" data-pick>${pool.map((x) => `<option value="${x.id}">${esc(kindName(x))} · /${esc(x.shortcut)}</option>`).join('')}</select>
          <button type="button" class="btn" data-addstep>${icon('plus')} Usar atalho</button></div>` : ''}
        <span class="hint">Escreva um texto ou envie um áudio, foto, vídeo ou documento aqui mesmo, ou use um atalho que você já criou.</span></div>
      <div class="field"><label>Perfil</label>
        <select class="select" name="profile_id">${profiles.map((p) => `<option value="${p.id}" ${p.id === (r.profile_id || current()?.id) ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div>`;
    };
    // Itens do fluxo aberto: { q: id } ou { body, media_id, media_name, media_mime }.
    let flowItems = [];
    function bindFlowForm(r) {
      const f = document.querySelector('.modal');
      flowItems = r ? parseSteps(r.steps) : [];
      f.shortcut.oninput = () => (f.querySelector('[data-slug] b').textContent = `/${slug(f.shortcut.value) || 'nome'}`);
      const show = (x) => (x.q ? rows.find((y) => y.id === x.q) : x);
      const draw = () => {
        f.querySelector('[data-steps]').innerHTML = flowItems.map((x, i) => {
          const it = show(x);
          const kind = !it ? 'removido' : x.q ? `Atalho · ${kindName(it)}` : it.media_id ? 'Arquivo enviado aqui' : 'Texto escrito aqui';
          return `<li><span class="qf-n">${i + 1}</span><span class="qf-t"><b>${esc(it ? stepLabel(it) : '?')}</b><small>${esc(kind)}</small></span>
            <button type="button" class="btn btn-sm btn-ghost" data-up="${i}" title="Subir" ${i ? '' : 'disabled'}>${icon('chevUp')}</button>
            <button type="button" class="btn btn-sm btn-ghost btn-danger" data-rm="${i}" title="Tirar">${icon('x')}</button></li>`;
        }).join('') || '<li class="qf-empty">Nenhuma mensagem ainda.</li>';
      };
      const full = () => flowItems.length >= 10 && (toast('Até 10 mensagens por fluxo.', 'error'), true);
      const fileIn = f.querySelector('[data-flowfile]');
      let fileKind = 'audio';
      fileIn.onchange = async () => {
        const file = fileIn.files[0];
        fileIn.value = '';
        if (!file) return;
        const tp = TYPES.find((x) => x.id === fileKind);
        const ext = `.${file.name.split('.').pop().toLowerCase()}`;
        if (!tp.exts.includes(ext)) return toast(`Formato não aceito aqui. Use: ${tp.exts.join(', ')}`, 'error');
        if (file.size > 16 * 1024 * 1024) return toast('Arquivo grande demais (máximo 16 MB).', 'error');
        const btn = f.querySelector(`[data-newfile="${fileKind}"]`);
        btn.disabled = true;
        try {
          const res = await fetch(apiUrl(`/api/media?name=${encodeURIComponent(file.name)}`), {
            method: 'POST',
            headers: { 'Content-Type': mimeOf(file), Authorization: `Bearer ${auth.token}` },
            body: file,
          });
          const m = await res.json();
          if (!res.ok) throw new Error(m.error || 'Não foi possível enviar.');
          flowItems.push({ body: '', media_id: m.id, media_name: m.original_name, media_mime: m.mime || mimeOf(file) });
          draw();
        } catch (err) {
          toast(err.message, 'error');
        } finally {
          btn.disabled = false;
        }
      };
      f.addEventListener('click', (e) => {
        const t = e.target;
        if (t.closest('[data-newtext]')) {
          if (full()) return;
          f.querySelector('[data-textbox]').hidden = false;
          f.querySelector('[data-newbody]').focus();
          return;
        }
        if (t.closest('[data-canceltext]')) {
          f.querySelector('[data-textbox]').hidden = true;
          return;
        }
        if (t.closest('[data-savetext]')) {
          const v = f.querySelector('[data-newbody]').value;
          if (!v.trim()) return f.querySelector('[data-newbody]').focus();
          flowItems.push({ body: v, media_id: null });
          f.querySelector('[data-newbody]').value = '';
          f.querySelector('[data-textbox]').hidden = true;
        } else if (t.closest('[data-newfile]')) {
          if (full()) return;
          fileKind = t.closest('[data-newfile]').dataset.newfile;
          fileIn.accept = TYPES.find((x) => x.id === fileKind).exts.join(',');
          fileIn.click();
          return;
        } else if (t.closest('[data-addstep]')) {
          if (full()) return;
          flowItems.push({ q: Number(f.querySelector('[data-pick]').value) });
        } else if (t.closest('[data-rm]')) flowItems.splice(Number(t.closest('[data-rm]').dataset.rm), 1);
        else if (t.closest('[data-up]')) {
          const i = Number(t.closest('[data-up]').dataset.up);
          [flowItems[i - 1], flowItems[i]] = [flowItems[i], flowItems[i - 1]];
        } else return;
        draw();
      });
      draw();
    }

    const form = (r = {}, t = type) => {
      const needsFile = t !== 'text';
      const tp = TYPES.find((x) => x.id === t);
      return `
      <div class="field"><label>Título</label>
        <input class="input" name="shortcut" value="${esc(r.shortcut || '')}" maxlength="40" placeholder="Digite o nome aqui..." autocomplete="off" />
        <span class="hint" data-slug>No chat você digita <b>/${esc(r.shortcut || 'nome')}</b>.</span></div>
      ${needsFile ? `
      <input type="hidden" name="media_id" value="${r.media_id || ''}" />
      <label class="qr-drop ${r.media_id ? 'has-file' : ''}" data-drop>
        <input type="file" hidden data-up accept="${tp.exts.join(',')}" />
        <span class="qr-drop-ico">${icon(t === 'audio' ? 'mic' : 'file')}</span>
        <b data-drop-title>${r.media_id ? esc(r.media_name || 'Arquivo escolhido') : `Clique aqui para escolher ${tp.pick}.`}</b>
        <span class="small" data-drop-sub>${r.media_id ? 'Clique para trocar o arquivo.' : `Formatos aceitos: <span class="qr-exts">${tp.exts.join(', ')}</span>`}</span>
      </label>` : `
      <div class="field"><label>Conteúdo</label>
        <textarea class="textarea" name="body" rows="6" placeholder="Digite a mensagem aqui...">${esc(r.body || '')}</textarea>
        <div class="var-chips">${VARS.map((v) => `<button type="button" class="chip" data-var="${v}">{{${v}}}</button>`).join('')}</div>
        <span class="hint">As variáveis são trocadas pelos dados do contato.</span>
        <span class="hint">Para um atalho com arquivo, use as abas <b>Áudios</b>, <b>Fotos e vídeos</b> ou <b>Documentos</b>.</span></div>`}
      <div class="field"><label>Perfil</label>
        <select class="select" name="profile_id">${profiles.map((p) => `<option value="${p.id}" ${p.id === (r.profile_id || current()?.id) ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div>`;
    };

    function bindForm(t) {
      const f = document.querySelector('.modal');
      const tp = TYPES.find((x) => x.id === t);
      f.shortcut.oninput = () => (f.querySelector('[data-slug] b').textContent = `/${slug(f.shortcut.value) || 'nome'}`);
      f.addEventListener('click', (e) => {
        const b = e.target.closest('[data-var]');
        if (!b) return;
        const ta = f.body;
        const pos = ta.selectionStart ?? ta.value.length;
        const ins = `{{${b.dataset.var}}}`;
        ta.value = ta.value.slice(0, pos) + ins + ta.value.slice(ta.selectionEnd ?? pos);
        ta.focus();
        ta.setSelectionRange(pos + ins.length, pos + ins.length);
      });
      const drop = f.querySelector('[data-drop]');
      if (!drop) return;
      const upload = async (file) => {
        if (!file) return;
        const ext = `.${file.name.split('.').pop().toLowerCase()}`;
        if (!tp.exts.includes(ext)) return toast(`Formato não aceito aqui. Use: ${tp.exts.join(', ')}`, 'error');
        if (file.size > 16 * 1024 * 1024) return toast('Arquivo grande demais (máximo 16 MB).', 'error');
        drop.classList.add('busy');
        f.querySelector('[data-drop-title]').textContent = 'Enviando…';
        try {
          const res = await fetch(apiUrl(`/api/media?name=${encodeURIComponent(file.name)}`), {
            method: 'POST',
            headers: { 'Content-Type': mimeOf(file), Authorization: `Bearer ${auth.token}` },
            body: file,
          });
          const m = await res.json();
          if (!res.ok) throw new Error(m.error || 'Não foi possível enviar.');
          media.unshift(m);
          f.media_id.value = String(m.id);
          drop.classList.add('has-file');
          f.querySelector('[data-drop-title]').textContent = m.original_name;
          f.querySelector('[data-drop-sub]').textContent = 'Clique para trocar o arquivo.';
          if (!f.shortcut.value.trim()) { f.shortcut.value = m.original_name.replace(/\.[^.]+$/, '').slice(0, 40); f.shortcut.oninput(); }
        } catch (err) {
          f.querySelector('[data-drop-title]').textContent = f.media_id.value ? 'Arquivo escolhido' : `Clique aqui para escolher ${tp.pick}.`;
          toast(err.message, 'error');
        } finally {
          drop.classList.remove('busy');
        }
      };
      f.querySelector('[data-up]').onchange = (e) => upload(e.target.files[0]);
      drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
      drop.addEventListener('dragleave', () => drop.classList.remove('over'));
      drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); upload(e.dataTransfer.files[0]); });
    }

    function openForm(r) {
      const t = r ? typeOf(r) : type;
      if (t === 'flow') {
        const pf = modal({
          title: r ? 'Editar fluxo' : 'Criar fluxo',
          body: flowForm(r || {}),
          confirm: r ? 'Salvar' : 'Adicionar',
          onConfirm: async (f) => {
            if (!slug(f.shortcut.value)) { f.shortcut.focus(); throw new Error('Dê um título ao fluxo.'); }
            const steps = flowItems.map((x) => (x.q ? { q: x.q } : { body: x.body || '', media_id: x.media_id || null }));
            if (steps.length < 2) throw new Error('Junte pelo menos duas mensagens (ex.: um texto e um áudio).');
            const body = { shortcut: f.shortcut.value, steps, profile_id: Number(f.profile_id.value) };
            await api(r ? `/quick-replies/${r.id}` : '/quick-replies', { method: r ? 'PATCH' : 'POST', body });
            profileId = body.profile_id;
            toast(r ? 'Fluxo salvo.' : 'Fluxo criado.');
            await load();
          },
        });
        bindFlowForm(r);
        return pf;
      }
      const pending = modal({
        title: r ? 'Editar atalho' : 'Criar atalho',
        body: form(r, t),
        confirm: r ? 'Salvar' : 'Adicionar',
        onConfirm: async (f) => {
          if (!slug(f.shortcut.value)) { f.shortcut.focus(); throw new Error('Dê um título ao atalho.'); }
          if (t === 'text' && !f.body.value.trim()) { f.body.focus(); throw new Error('Escreva a mensagem do atalho no campo Conteúdo.'); }
          if (t !== 'text' && !f.media_id.value) throw new Error('Clique na caixa acima para escolher o arquivo.');
          const body = { shortcut: f.shortcut.value, body: t === 'text' ? f.body.value : (r?.body || ''), media_id: f.media_id?.value ? Number(f.media_id.value) : null, profile_id: Number(f.profile_id.value) };
          await api(r ? `/quick-replies/${r.id}` : '/quick-replies', { method: r ? 'PATCH' : 'POST', body });
          profileId = body.profile_id;
          toast(r ? 'Atalho salvo.' : 'Atalho criado.');
          await load();
        },
      });
      bindForm(t);
      return pending;
    }

    async function share(p) {
      const { url } = await api(`/qr-profiles/${p.id}/share`, { method: 'POST' });
      await load();
      const back = modal({
        title: `Compartilhar "${p.name}"`,
        body: `<p class="muted">Quem tiver este link pode importar uma cópia dos atalhos de texto deste perfil na conta dele, em <b>Importar por link</b>.</p>
          <div class="field"><div class="copy-row"><input class="input" readonly value="${esc(url)}" data-noi18n /><button type="button" class="btn" data-copy>${icon('copy')} Copiar</button></div></div>
          <button type="button" class="btn btn-sm btn-ghost btn-danger" data-unshare>${icon('ban')} Parar de compartilhar</button>`,
        confirm: 'Pronto',
      });
      const m = document.querySelector('.modal');
      m.querySelector('[data-copy]').onclick = async () => {
        try { await navigator.clipboard.writeText(url); } catch { m.querySelector('input').select(); document.execCommand('copy'); }
        toast('Link copiado.');
      };
      m.querySelector('[data-unshare]').onclick = async () => {
        await api(`/qr-profiles/${p.id}/share`, { method: 'DELETE' });
        toast('O link deixou de funcionar.');
        m.querySelector('[data-cancel]').click();
        await load();
      };
      return back;
    }

    $('#add').onclick = () => openForm();
    $('#q').oninput = renderList;
    $('#examples').onclick = () => modal({
      title: 'Atalhos prontos para pós-pago',
      body: `<p class="muted" style="margin-top:0">Cria o perfil <b>Pós-pago (exemplos)</b> com 15 atalhos de texto, no roteiro de fechamento e cobrança:</p>
        <ul class="muted small" style="line-height:1.7;margin:0 0 6px;padding-left:18px"><li><b>Fechamento:</b> endereço → CPF → declaração de compra → confirmar → pedido agendado</li><li><b>Entrega:</b> código de rastreio, saiu para entrega, retirar nos Correios</li><li><b>Cobrança:</b> link de pagamento, chave Pix, boleto, pagamento confirmado, cobrar atrasado, aviso de pendência, devolução</li></ul>
        <p class="hint">Troque o que está entre colchetes (ex.: [SUA CHAVE PIX]) pelos seus dados. Os áudios de objeção você sobe na aba Áudios.</p>`,
      confirm: 'Criar atalhos',
      onConfirm: async () => {
        const r = await api('/qr-profiles/examples', { method: 'POST' });
        profileId = r.id;
        type = 'text';
        toast(`${r.imported} atalhos criados em "${r.name}".`);
        await load();
      },
    });
    $('#import').onclick = () => modal({
      title: 'Importar por link',
      body: '<div class="field"><input class="input" name="link" placeholder="Cole o link que te enviaram" autocomplete="off" data-noi18n /></div><span class="hint">Os atalhos chegam num perfil novo. Se algum atalho já existir, ele ganha um número no fim.</span>',
      confirm: 'Continuar',
      onConfirm: async (f) => {
        const r = await api('/qr-profiles/import', { method: 'POST', body: { link: f.link.value } });
        profileId = r.id;
        type = 'text';
        toast(`${r.imported === 1 ? '1 atalho importado' : `${r.imported} atalhos importados`} em "${r.name}".${r.renamed ? ` Atalhos que já existiam ganharam um número: ${r.renamed}.` : ''}`);
        await load();
      },
    });
    $('#types').onclick = (e) => {
      const b = e.target.closest('[data-type]');
      if (!b) return;
      type = b.dataset.type;
      renderTypes();
      renderList();
    };
    $('#profiles').onclick = async (e) => {
      const cur = current();
      try {
        if (e.target.closest('#newProfile')) {
          await modal({
            title: 'Novo perfil',
            body: '<div class="field"><label>Nome</label><input class="input" name="name" maxlength="40" placeholder="Ex.: Curso de inglês" autocomplete="off" /></div>',
            confirm: 'Criar',
            onConfirm: async (f) => {
              const p = await api('/qr-profiles', { method: 'POST', body: { name: f.name.value } });
              profileId = p.id;
              await load();
            },
          });
        } else if (e.target.closest('[data-share]')) await share(cur);
        else if (e.target.closest('[data-pedit]')) {
          await modal({
            title: 'Renomear perfil',
            body: `<div class="field"><label>Nome</label><input class="input" name="name" maxlength="40" value="${esc(cur.name)}" /></div>`,
            confirm: 'Salvar',
            onConfirm: async (f) => { await api(`/qr-profiles/${cur.id}`, { method: 'PATCH', body: { name: f.name.value } }); await load(); },
          });
        } else if (e.target.closest('[data-pdel]')) {
          if (!(await confirmDialog('Excluir perfil?', `Os atalhos de "${cur.name}" passam para o perfil Geral.`))) return;
          await api(`/qr-profiles/${cur.id}`, { method: 'DELETE' });
          profileId = 0;
          toast('Perfil excluído.');
          await load();
        } else {
          const b = e.target.closest('[data-profile]');
          if (!b) return;
          profileId = Number(b.dataset.profile);
          render();
        }
      } catch (err) {
        toast(err.message, 'error');
      }
    };
    $('#list').addEventListener('click', async (e) => {
      const tr = e.target.closest('.qr-item');
      if (!tr) return;
      const r = rows.find((x) => x.id === Number(tr.dataset.id));
      if (e.target.closest('[data-play]')) togglePlay(r);
      else if (e.target.closest('[data-open]')) {
        try { window.open(await fileUrl(r.media_id), '_blank', 'noopener'); } catch (err) { toast(err.message, 'error'); }
      } else if (e.target.closest('[data-edit]')) { stopAudio(); openForm(r); }
      else if (e.target.closest('[data-del]')) {
        if (!(await confirmDialog('Excluir atalho?', `O atalho /${r.shortcut} será apagado.`))) return;
        try {
          await api(`/quick-replies/${r.id}`, { method: 'DELETE' });
          toast('Atalho excluído.');
          await load();
        } catch (err) {
          toast(err.message, 'error');
        }
      }
    });

    load().catch((e) => ($('#list').innerHTML = `<div class="alert" style="margin:16px">${esc(e.message)}</div>`));
    return {
      destroy() {
        stopAudio();
        blobs.forEach((u) => URL.revokeObjectURL(u));
      },
    };
  },
};
