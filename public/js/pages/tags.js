// Etiquetas: criar, renomear, trocar a cor e excluir.
import { api } from '../api.js?v=202612102138';
import { icon, esc, timeLabel, toast, modal, confirmDialog } from '../ui.js?v=202612102138';

const brl = (c) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const COLORS = ['#10b981', '#3b82f6', '#a855f7', '#f59e0b', '#ef4444', '#ec4899', '#14b8a6', '#64748b'];

export default {
  mount(root) {
    root.innerHTML = `
      <div class="page">
        <div class="page-head">
          <div>
            <h1>Etiquetas</h1>
            <p>Organize seus contatos. Uma etiqueta com valor conta como venda quando é colocada em alguém.</p>
          </div>
          <div class="toolbar">
            <div class="search" style="width:240px">${icon('search')}<input class="input" id="q" placeholder="Buscar etiqueta" /></div>
            <button class="btn btn-primary" id="add">${icon('plus')} Nova etiqueta</button>
          </div>
        </div>
        <div class="card" id="list"><div class="loading">Carregando…</div></div>
      </div>`;

    const $ = (s) => root.querySelector(s);
    let tags = [];

    function render() {
      const q = $('#q').value.trim().toLowerCase();
      const list = tags.filter((t) => !q || t.name.toLowerCase().includes(q));
      if (!tags.length) {
        $('#list').innerHTML = `<div class="empty"><div>
          <div class="icon-wrap">${icon('tag')}</div>
          <h3>Nenhuma etiqueta ainda</h3>
          <div class="small">Crie aqui, nos contatos ou com o bloco Ação dentro de uma automação.</div>
        </div></div>`;
        return;
      }
      $('#list').innerHTML = list.length
        ? `<div class="table-wrap"><table class="table">
            <thead><tr><th>Etiqueta</th><th>Valor da venda</th><th>Contatos</th><th>Criada</th><th></th></tr></thead>
            <tbody>${list.map((t) => `
              <tr data-id="${t.id}">
                <td><span class="tag-chip" style="background:${t.color}22;color:${t.color};border-color:${t.color}44"><span class="tag-dot" style="background:${t.color}"></span>${esc(t.name)}</span></td>
                <td>${t.value_cents ? `<b>${brl(t.value_cents)}</b>` : '<span class="muted">—</span>'}</td>
                <td class="muted">${t.contacts}</td>
                <td class="muted small">${timeLabel(t.created_at)}</td>
                <td style="text-align:right;white-space:nowrap">
                  <a class="btn btn-sm btn-ghost" href="/app/contatos?etiqueta=${encodeURIComponent(t.name)}" data-link title="Ver contatos">${icon('users')}</a>
                  <button class="btn btn-sm btn-ghost" data-edit title="Editar">${icon('edit')}</button>
                  <button class="btn btn-sm btn-ghost btn-danger" data-del title="Excluir">${icon('trash')}</button>
                </td>
              </tr>`).join('')}</tbody></table></div>`
        : '<div class="empty small"><div>Nenhuma etiqueta com esse nome.</div></div>';
    }

    async function load() {
      tags = await api('/tags');
      render();
    }

    const form = (t = {}) => `
      <div class="field"><label>Nome</label><input class="input" name="name" value="${esc(t.name || '')}" maxlength="40" placeholder="ex.: cliente vip" /></div>
      <div class="field"><label>Cor</label><div class="color-pick">${COLORS.map((c, i) => `
        <label><input type="radio" name="color" value="${c}" ${(t.color || COLORS[tags.length % COLORS.length]) === c || (!t.color && i === tags.length % COLORS.length) ? 'checked' : ''} /><span style="background:${c}"></span></label>`).join('')}</div></div>
      <div class="field"><label>Valor da venda (opcional)</label>
        <input class="input" name="value" inputmode="decimal" placeholder="ex.: 197,00" value="${t.value_cents ? (t.value_cents / 100).toFixed(2).replace('.', ',') : ''}" />
        <div class="hint">Cada vez que esta etiqueta for colocada em um contato, conta uma venda deste valor na Visão geral e em Pedidos.</div></div>`;

    $('#add').onclick = () =>
      modal({
        title: 'Nova etiqueta',
        body: form(),
        confirm: 'Criar',
        onConfirm: async (f) => {
          await api('/tags', { method: 'POST', body: { name: f.name.value, color: f.color.value, value: f.value.value.replace(/\./g, '') || 0 } });
          toast('Etiqueta criada.');
          await load();
        },
      });

    $('#q').oninput = render;

    $('#list').addEventListener('click', async (e) => {
      const tr = e.target.closest('tr[data-id]');
      if (!tr) return;
      const t = tags.find((x) => x.id === Number(tr.dataset.id));
      if (e.target.closest('[data-edit]')) {
        modal({
          title: 'Editar etiqueta',
          text: t.contacts ? `Ao renomear, os ${t.contacts} contato(s) com esta etiqueta são atualizados. Confira também as automações que usam o nome antigo.` : '',
          body: form(t),
          confirm: 'Salvar',
          onConfirm: async (f) => {
            await api(`/tags/${t.id}`, { method: 'PATCH', body: { name: f.name.value, color: f.color.value, value: f.value.value.replace(/\./g, '') || 0 } });
            toast('Etiqueta salva.');
            await load();
          },
        });
      } else if (e.target.closest('[data-del]')) {
        const extra = t.contacts ? ` Ela sai de ${t.contacts} contato(s).` : '';
        if (!(await confirmDialog('Excluir etiqueta?', `"${t.name}" será apagada.${extra} Não dá para desfazer.`))) return;
        try {
          await api(`/tags/${t.id}`, { method: 'DELETE' });
          toast('Etiqueta excluída.');
          await load();
        } catch (err) {
          toast(err.message, 'error');
        }
      }
    });

    load().catch((e) => ($('#list').innerHTML = `<div class="alert" style="margin:16px">${esc(e.message)}</div>`));
  },
};
