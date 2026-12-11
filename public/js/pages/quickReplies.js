// Respostas prontas: textos (e arquivos) que você chama no chat digitando "/atalho".
import { api, auth, apiUrl } from '../api.js?v=202612102153';
import { icon, esc, toast, modal, confirmDialog } from '../ui.js?v=202612102153';

const VARS = ['nome', 'primeiro_nome', 'telefone'];

export default {
  mount(root) {
    root.innerHTML = `
      <div class="page">
        <div class="page-head">
          <div>
            <h1>Respostas prontas</h1>
            <p>No chat, digite <b>/</b> e o atalho para colar o texto na hora. Pode levar um arquivo junto.</p>
          </div>
          <div class="toolbar">
            <div class="search" style="width:240px">${icon('search')}<input class="input" id="q" placeholder="Buscar" /></div>
            <button class="btn btn-primary" id="add">${icon('plus')} Nova resposta</button>
          </div>
        </div>
        <div class="card" id="list"><div class="loading">Carregando…</div></div>
      </div>`;

    const $ = (s) => root.querySelector(s);
    let rows = [];
    let media = [];

    function render() {
      const q = $('#q').value.trim().toLowerCase();
      const list = rows.filter((r) => !q || r.shortcut.toLowerCase().includes(q) || r.body.toLowerCase().includes(q));
      if (!rows.length) {
        $('#list').innerHTML = `<div class="empty"><div>
          <div class="icon-wrap">${icon('zap')}</div>
          <h3>Nenhuma resposta pronta ainda</h3>
          <div class="small">Crie atalhos para as perguntas que mais chegam: preço, endereço, horário, Pix…</div>
        </div></div>`;
        return;
      }
      $('#list').innerHTML = list.length
        ? `<div class="table-wrap"><table class="table">
            <thead><tr><th>Atalho</th><th>Texto</th><th>Arquivo</th><th></th></tr></thead>
            <tbody>${list.map((r) => `
              <tr data-id="${r.id}">
                <td><code class="shortcut">/${esc(r.shortcut)}</code></td>
                <td class="muted qr-body">${esc(r.body.slice(0, 140))}${r.body.length > 140 ? '…' : ''}</td>
                <td class="muted small">${r.media_name ? `${icon('paperclip', 'mini')} ${esc(r.media_name)}` : '—'}</td>
                <td style="text-align:right;white-space:nowrap">
                  <button class="btn btn-sm btn-ghost" data-edit title="Editar">${icon('edit')}</button>
                  <button class="btn btn-sm btn-ghost btn-danger" data-del title="Excluir">${icon('trash')}</button>
                </td>
              </tr>`).join('')}</tbody></table></div>`
        : '<div class="empty small"><div>Nada encontrado.</div></div>';
    }

    async function load() {
      [rows, media] = await Promise.all([api('/quick-replies'), api('/media').catch(() => [])]);
      render();
    }

    const form = (r = {}) => `
      <div class="field"><label>Atalho</label>
        <div class="prefix-input"><span>/</span><input class="input" name="shortcut" value="${esc(r.shortcut || '')}" maxlength="30" placeholder="preco" autocomplete="off" /></div>
        <span class="hint">Sem espaços. No chat você digita /${esc(r.shortcut || 'preco')}.</span></div>
      <div class="field"><label>Texto</label>
        <textarea class="textarea" name="body" rows="5" placeholder="Oi, {{primeiro_nome}}! O valor é…">${esc(r.body || '')}</textarea>
        <div class="var-chips">${VARS.map((v) => `<button type="button" class="chip" data-var="${v}">{{${v}}}</button>`).join('')}</div>
        <span class="hint">As variáveis são trocadas pelos dados do contato. Variáveis guardadas pelos fluxos também funcionam.</span></div>
      <div class="field"><label>Arquivo (opcional)</label>
        <select class="select" name="media_id"><option value="">Nenhum</option>${media.map((m) => `<option value="${m.id}" ${m.id === r.media_id ? 'selected' : ''}>${esc(m.original_name)}</option>`).join('')}</select>
        <label class="upload-btn btn btn-sm" style="margin-top:8px">${icon('upload')} Enviar arquivo do computador<input type="file" hidden data-up accept="image/*,video/*,audio/*,.pdf,.doc,.docx,.xls,.xlsx,.zip" /></label>
      </div>`;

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
      f.querySelector('[data-up]').onchange = async (e) => {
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
      const pending = modal({
        title: r ? 'Editar resposta pronta' : 'Nova resposta pronta',
        body: form(r),
        confirm: 'Salvar',
        onConfirm: async (f) => {
          const body = { shortcut: f.shortcut.value, body: f.body.value, media_id: f.media_id.value ? Number(f.media_id.value) : null };
          await api(r ? `/quick-replies/${r.id}` : '/quick-replies', { method: r ? 'PATCH' : 'POST', body });
          toast('Resposta salva.');
          await load();
        },
      });
      bindForm();
      return pending;
    }

    $('#add').onclick = () => openForm();
    $('#q').oninput = render;
    $('#list').addEventListener('click', async (e) => {
      const tr = e.target.closest('tr[data-id]');
      if (!tr) return;
      const r = rows.find((x) => x.id === Number(tr.dataset.id));
      if (e.target.closest('[data-edit]')) openForm(r);
      else if (e.target.closest('[data-del]')) {
        if (!(await confirmDialog('Excluir resposta pronta?', `O atalho /${r.shortcut} será apagado.`))) return;
        try {
          await api(`/quick-replies/${r.id}`, { method: 'DELETE' });
          toast('Resposta excluída.');
          await load();
        } catch (err) {
          toast(err.message, 'error');
        }
      }
    });

    load().catch((e) => ($('#list').innerHTML = `<div class="alert" style="margin:16px">${esc(e.message)}</div>`));
  },
};
