// Respostas rápidas: atalhos ("/atalho" no chat) organizados em perfis (um por produto, por exemplo).
// Cada perfil pode ser compartilhado por link e importado em outra conta.
import { api, auth, apiUrl } from '../api.js?v=202612102227';
import { icon, esc, toast, modal, confirmDialog } from '../ui.js?v=202612102227';

const VARS = ['nome', 'primeiro_nome', 'telefone'];
const TYPES = [
  { id: 'text', label: 'Textos', ico: 'message', accept: '' },
  { id: 'audio', label: 'Áudios', ico: 'mic', accept: 'audio/*' },
  { id: 'visual', label: 'Fotos e vídeos', ico: 'file', accept: 'image/*,video/*' },
  { id: 'doc', label: 'Documentos', ico: 'paperclip', accept: '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.zip' },
];
const typeOf = (r) => {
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
            <button class="btn" id="import">${icon('link')} Importar por link</button>
            <button class="btn btn-primary" id="add">${icon('plus')} Novo atalho</button>
          </div>
        </div>
        <div class="qr-profiles" id="profiles"></div>
        <div class="qr-bar">
          <div class="int-tabs" id="types"></div>
          <div class="search" style="width:260px">${icon('search')}<input class="input" id="q" placeholder="Buscar atalhos" /></div>
        </div>
        <div class="card" id="list"><div class="loading">Carregando…</div></div>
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
      const q = $('#q').value.trim().toLowerCase();
      const list = rows.filter((r) => r.profile_id === current()?.id && typeOf(r) === type
        && (!q || r.shortcut.toLowerCase().includes(q) || r.body.toLowerCase().includes(q) || (r.media_name || '').toLowerCase().includes(q)));
      if (!list.length) {
        $('#list').innerHTML = `<div class="empty"><div>
          <div class="icon-wrap">${icon('folder')}</div>
          <h3>${q ? 'Nada encontrado' : 'Nenhum atalho aqui'}</h3>
          <div class="small">${q ? 'Tente outra busca.' : 'Crie o primeiro atalho deste perfil.'}</div>
        </div></div>`;
        return;
      }
      $('#list').innerHTML = `<div class="table-wrap"><table class="table">
        <thead><tr><th>Atalho</th><th>${type === 'text' ? 'Mensagem' : 'Arquivo e legenda'}</th><th></th></tr></thead>
        <tbody>${list.map((r) => `
          <tr data-id="${r.id}">
            <td><code class="shortcut">/${esc(r.shortcut)}</code></td>
            <td class="muted qr-body">${r.media_name ? `<div>${icon('paperclip', 'mini')} ${esc(r.media_name)}</div>` : ''}${esc(r.body.slice(0, 140))}${r.body.length > 140 ? '…' : ''}</td>
            <td style="text-align:right;white-space:nowrap">
              <button class="btn btn-sm btn-ghost" data-edit title="Editar">${icon('edit')}</button>
              <button class="btn btn-sm btn-ghost btn-danger" data-del title="Excluir">${icon('trash')}</button>
            </td>
          </tr>`).join('')}</tbody></table></div>`;
    }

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

    const form = (r = {}, t = type) => {
      const needsFile = t !== 'text';
      const tp = TYPES.find((x) => x.id === t);
      const files = media.filter((m) => !needsFile || typeOf({ media_id: 1, media_mime: m.mime }) === t);
      return `
      <div class="field"><label>Título</label>
        <div class="prefix-input"><span>/</span><input class="input" name="shortcut" value="${esc(r.shortcut || '')}" maxlength="30" placeholder="Digite o nome aqui..." autocomplete="off" /></div>
        <span class="hint">Sem espaços. No chat você digita /${esc(r.shortcut || 'nome')}.</span></div>
      ${needsFile ? `<div class="field"><label>Arquivo</label>
        <select class="select" name="media_id"><option value="">Escolha um arquivo</option>${files.map((m) => `<option value="${m.id}" ${m.id === r.media_id ? 'selected' : ''}>${esc(m.original_name)}</option>`).join('')}</select>
        <label class="upload-btn btn btn-sm" style="margin-top:8px">${icon('upload')} Enviar do computador<input type="file" hidden data-up accept="${tp.accept}" /></label>
      </div>` : ''}
      <div class="field"><label>${needsFile ? 'Legenda (opcional)' : 'Conteúdo'}</label>
        <textarea class="textarea" name="body" rows="${needsFile ? 3 : 6}" placeholder="Digite a mensagem aqui...">${esc(r.body || '')}</textarea>
        <div class="var-chips">${VARS.map((v) => `<button type="button" class="chip" data-var="${v}">{{${v}}}</button>`).join('')}</div>
        <span class="hint">As variáveis são trocadas pelos dados do contato.</span></div>
      <div class="field"><label>Perfil</label>
        <select class="select" name="profile_id">${profiles.map((p) => `<option value="${p.id}" ${p.id === (r.profile_id || current()?.id) ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div>`;
    };

    function bindForm() {
      const f = document.querySelector('.modal');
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
      const up = f.querySelector('[data-up]');
      if (up) up.onchange = async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        if (file.size > 16 * 1024 * 1024) return toast('Arquivo grande demais (máximo 16 MB).', 'error');
        toast('Enviando arquivo…');
        try {
          const res = await fetch(apiUrl(`/api/media?name=${encodeURIComponent(file.name)}`), {
            method: 'POST',
            headers: { 'Content-Type': file.type || 'application/octet-stream', Authorization: `Bearer ${auth.token}` },
            body: file,
          });
          const m = await res.json();
          if (!res.ok) throw new Error(m.error || 'Não foi possível enviar.');
          media.unshift(m);
          f.media_id.insertAdjacentHTML('beforeend', `<option value="${m.id}">${esc(m.original_name)}</option>`);
          f.media_id.value = String(m.id);
          toast('Arquivo enviado.');
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    }

    function openForm(r) {
      const t = r ? typeOf(r) : type;
      const pending = modal({
        title: r ? 'Editar atalho' : 'Criar atalho',
        body: form(r, t),
        confirm: r ? 'Salvar' : 'Adicionar',
        onConfirm: async (f) => {
          if (t !== 'text' && !f.media_id.value) throw new Error('Escolha ou envie um arquivo.');
          const body = { shortcut: f.shortcut.value, body: f.body.value, media_id: f.media_id?.value ? Number(f.media_id.value) : null, profile_id: Number(f.profile_id.value) };
          await api(r ? `/quick-replies/${r.id}` : '/quick-replies', { method: r ? 'PATCH' : 'POST', body });
          profileId = body.profile_id;
          toast(r ? 'Atalho salvo.' : 'Atalho criado.');
          await load();
        },
      });
      bindForm();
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
      const tr = e.target.closest('tr[data-id]');
      if (!tr) return;
      const r = rows.find((x) => x.id === Number(tr.dataset.id));
      if (e.target.closest('[data-edit]')) openForm(r);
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
  },
};
