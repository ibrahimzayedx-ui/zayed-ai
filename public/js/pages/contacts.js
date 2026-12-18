import { api, auth, query } from '../api.js?v=202612181954';
import { dispatchFlow } from '../dispatch.js?v=202612181954';
import { icon, esc, initials, contactName, formatPhone, timeLabel, toast, modal, confirmDialog, tagChips } from '../ui.js?v=202612181954';
import { locale } from '../i18n.js?v=202612181954';

export default {
  mount(root, params, ctx) {
    root.innerHTML = `
      <div class="page">
        <div class="page-head">
          <div>
            <h1>Contatos</h1>
            <p>Quem já conversou com seus números, com as etiquetas e as respostas guardadas pelos fluxos.</p>
          </div>
          <div class="toolbar">
            ${auth.user?.role === 'agent' ? '' : `<button class="btn" id="delAll">${icon('trash')} Excluir todos os contatos</button>`}
            <button class="btn btn-primary" id="add">${icon('userPlus')} Adicionar contato</button>
          </div>
        </div>
        <div class="contacts-bar">
          <div class="search" style="width:420px;max-width:100%">${icon('search')}<input class="input" id="q" placeholder="Buscar por nome, número ou etiqueta" /></div>
          <span class="muted" id="total"></span>
        </div>
        <div class="card" id="list"><div class="loading">Carregando…</div></div>
      </div>`;

    const $ = (s) => root.querySelector(s);
    $('#q').value = query().get('etiqueta') || '';
    let rows = [];
    let tags = [];
    let members = [];
    const pg = { page: 1, per: Number(localStorage.getItem('zayed_contacts_per')) || 20, asc: false };
    api('/team').then((t) => {
      members = t.members || [];
      render();
    }).catch(() => {});
    const who = (id) => members.find((m) => m.id === id)?.name;
    const NL = String.fromCharCode(10);
    const fieldsOf = (c) => {
      try {
        return JSON.parse(c.fields || '{}');
      } catch {
        return {};
      }
    };

    function render() {
      $('#total').textContent = `${rows.length} ${rows.length === 1 ? 'contato' : 'contatos'}`;
      const sorted = rows.slice().sort((a, b) => (pg.asc ? 1 : -1) * String(a.created_at).localeCompare(String(b.created_at)));
      const pages = Math.max(1, Math.ceil(sorted.length / pg.per));
      pg.page = Math.min(pg.page, pages);
      const start = (pg.page - 1) * pg.per;
      const slice = sorted.slice(start, start + pg.per);
      const body = slice.length ? slice.map((c) => `
            <tr data-id="${c.id}">
              <td><div class="person"><div class="avatar">${esc(initials(contactName(c)))}</div><div><b>${esc(c.name || 'Sem nome')}</b><div class="muted small">${esc(formatPhone(c.phone))}</div></div></div></td>
              <td><div class="tags">${c.tags ? tagChips(c.tags, tags) : '<span class="muted small">—</span>'}</div></td>
              <td>${c.assigned_to && who(c.assigned_to) ? `<span class="who-chip">${icon('headset', 'mini')} ${esc(who(c.assigned_to))}</span>` : c.bot_paused ? '<span class="muted small">Equipe</span>' : `<span class="muted small">${icon('bot', 'mini')} Robô</span>`}</td>
              <td class="muted small">${new Date(c.created_at.replace(' ', 'T') + 'Z').toLocaleDateString(locale())}</td>
              <td style="text-align:right;white-space:nowrap">
                ${c.last_message_at ? `<a class="btn btn-sm btn-ghost" href="/app/conversas/${c.id}" data-link title="Abrir conversa">${icon('chat')}</a>` : ''}
                <button class="btn btn-sm btn-ghost" data-run title="Disparar automação">${icon('zap')}</button>
                <button class="btn btn-sm btn-ghost" data-edit title="Editar">${icon('edit')}</button>
                ${auth.user?.role === 'agent' ? '' : `<button class="btn btn-sm btn-ghost btn-danger" data-del title="Excluir">${icon('trash')}</button>`}
              </td>
            </tr>`).join('')
        : `<tr><td colspan="5" class="muted" style="text-align:center;padding:40px 16px">${$('#q').value ? 'Nenhum contato com essa busca.' : 'Nenhum contato ainda. Eles aparecem sozinhos quando alguém manda mensagem para um número conectado.'}</td></tr>`;
      const nums = [];
      for (let i = Math.max(1, pg.page - 2); i <= Math.min(pages, pg.page + 2); i++) nums.push(i);
      $('#list').innerHTML = `
        <div class="table-wrap"><table class="table">
          <thead><tr><th>Contato</th><th>Etiquetas</th><th>Atendido por</th><th><button class="th-sort" id="sort">Criado em ${icon(pg.asc ? 'chevUp' : 'chevDown', 'mini')}</button></th><th></th></tr></thead>
          <tbody>${body}</tbody>
        </table></div>
        <div class="pager">
          <label class="muted">Por página <select class="input input-sm" id="per">${[20, 50, 100].map((n) => `<option ${n === pg.per ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
          <span class="muted">${sorted.length ? `${start + 1}–${start + slice.length}` : '0–0'} de ${sorted.length} contatos</span>
          <div class="pages">
            <button class="btn btn-sm btn-icon" data-page="${pg.page - 1}" ${pg.page <= 1 ? 'disabled' : ''}>${icon('chevLeft')}</button>
            ${nums.map((n) => `<button class="btn btn-sm btn-icon ${n === pg.page ? 'cur' : ''}" data-page="${n}">${n}</button>`).join('')}
            <button class="btn btn-sm btn-icon" data-page="${pg.page + 1}" ${pg.page >= pages ? 'disabled' : ''}>${icon('chevRight')}</button>
          </div>
        </div>`;
    }

    root.addEventListener('click', (e) => {
      if (e.target.closest('#sort')) {
        pg.asc = !pg.asc;
        return render();
      }
      const b = e.target.closest('[data-page]');
      if (b && !b.disabled) {
        pg.page = Number(b.dataset.page);
        render();
      }
    });
    root.addEventListener('change', (e) => {
      if (e.target.id !== 'per') return;
      pg.per = Number(e.target.value);
      pg.page = 1;
      localStorage.setItem('zayed_contacts_per', pg.per);
      render();
    });
    $('#delAll')?.addEventListener('click', () =>
      modal({
        title: 'Excluir todos os contatos?',
        danger: true,
        body: `<p class="muted" style="margin-top:0">Apaga <b>todos</b> os contatos e o histórico de mensagens deles. Não dá para desfazer. Pedidos e automações continuam.</p>
          <div class="field"><label>Digite EXCLUIR para confirmar</label><input class="input" name="confirm" autocomplete="off" /></div>`,
        confirm: 'Excluir tudo',
        onConfirm: async (f) => {
          const r = await api('/contacts/delete-all', { method: 'POST', body: { confirm: f.confirm.value } });
          toast(`${r.removed} contato(s) excluído(s).`);
          await load();
          ctx.refreshBadges();
        },
      }));

    let t;
    async function load() {
      [rows, tags] = await Promise.all([api(`/contacts?q=${encodeURIComponent($('#q').value)}`), api('/tags').catch(() => tags)]);
      render();
    }

    $('#q').addEventListener('input', () => {
      pg.page = 1;
      clearTimeout(t);
      t = setTimeout(() => load().catch((e) => toast(e.message, 'error')), 250);
    });

    const form = (c = {}) => `
      <div class="field"><label>Nome</label><input class="input" name="name" value="${esc(c.name || '')}" placeholder="Maria Souza" /></div>
      ${c.id ? '' : '<div class="field"><label>WhatsApp (com DDI e DDD)</label><input class="input" name="phone" placeholder="55 11 99999-8888" inputmode="tel" /></div>'}
      <div class="field"><label>Etiquetas</label><input class="input" name="tags" list="tagOptions" value="${esc(c.tags || '')}" placeholder="lead, cliente" /><span class="hint">Separe por vírgula.</span>
        <datalist id="tagOptions">${tags.map((t) => `<option value="${esc(t.name)}">`).join('')}</datalist></div>
      ${c.id ? `<div class="field"><label>Variáveis guardadas pelos fluxos</label><textarea class="textarea mono" name="fields" rows="4" placeholder="cidade: Salvador">${esc(Object.entries(fieldsOf(c)).map(([k, v]) => `${k}: ${v}`).join(NL))}</textarea><span class="hint">Uma por linha, no formato nome: valor.</span></div>` : ''}`;

    $('#add').onclick = () =>
      modal({
        title: 'Novo contato',
        body: form(),
        confirm: 'Salvar',
        onConfirm: async (f) => {
          await api('/contacts', { method: 'POST', body: { name: f.name.value, phone: f.phone.value, tags: f.tags.value } });
          toast('Contato criado.');
          await load();
        },
      });

    $('#list').addEventListener('click', async (e) => {
      const tr = e.target.closest('tr[data-id]');
      if (!tr) return;
      const c = rows.find((r) => r.id === Number(tr.dataset.id));
      if (e.target.closest('[data-edit]')) {
        modal({
          title: 'Editar contato',
          body: form(c),
          confirm: 'Salvar',
          onConfirm: async (f) => {
            const fields = {};
            for (const line of f.fields.value.split(NL)) {
              const i = line.indexOf(':');
              if (i > 0) fields[line.slice(0, i).trim()] = line.slice(i + 1).trim();
            }
            await api(`/contacts/${c.id}`, { method: 'PATCH', body: { name: f.name.value, tags: f.tags.value, fields } });
            toast('Contato salvo.');
            await load();
          },
        });
      } else if (e.target.closest('[data-run]')) {
        dispatchFlow(c);
      } else if (e.target.closest('[data-del]')) {
        if (!(await confirmDialog('Excluir contato?', `${contactName(c)} e todo o histórico de mensagens serão apagados. Não dá para desfazer.`))) return;
        try {
          await api(`/contacts/${c.id}`, { method: 'DELETE' });
          toast('Contato excluído.');
          await load();
          ctx.refreshBadges();
        } catch (err) {
          toast(err.message, 'error');
        }
      }
    });

    load().catch((e) => ($('#list').innerHTML = `<div class="alert" style="margin:16px">${esc(e.message)}</div>`));
    return { destroy: () => clearTimeout(t) };
  },
};
