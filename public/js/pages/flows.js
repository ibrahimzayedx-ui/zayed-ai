// Automações: painel de fluxos ao lado e a lista em linhas (arrastar para ordenar, estrela = padrão do número).
import { api, query } from '../api.js?v=202612190042';
import { icon, esc, toast, modal, confirmDialog, parseDate, numLabel } from '../ui.js?v=202612190042';
import { mountPanel, panelState, createFlow, folderNames } from './flowsPanel.js?v=202612190042';
import { locale } from '../i18n.js?v=202612190042';

export default {
  mount(root, params, ctx) {
    const showArchived = query().has('arquivadas');
    root.innerHTML = `
      <div class="auto-layout">
        <aside class="flows-panel" id="panel"></aside>
        <div class="auto-main">
          <div class="page">
            <div class="page-head"><div>
              <h1>${showArchived ? 'Automações arquivadas' : 'Automações'}</h1>
              <p>${showArchived ? 'Fluxos guardados que não respondem mais. Restaure para usar de novo.' : 'Fluxos que respondem sozinhos, 24 horas por dia, mesmo com o painel fechado.'}</p>
            </div>${showArchived ? `<a class="btn" href="/app/automacoes" data-link>${icon('arrowLeft')} Voltar</a>` : ''}</div>
            ${showArchived ? '' : `<div class="tip-card">
              ${icon('star')}
              <div><b>Cada número tem um fluxo padrão.</b>
              <div>O padrão responde tudo que nenhuma palavra-chave pegou. Escolha qual fluxo atende cada número em <a href="/app/automacoes/padrao" data-link>Fluxos padrão</a>; o mesmo fluxo pode atender vários números.</div></div>
            </div>`}
            <div class="auto-bar"><span class="muted" id="count"></span>
              ${showArchived ? '' : `<button class="btn btn-primary" id="new">${icon('plus')} Novo fluxo</button>`}</div>
            <div id="list"><div class="loading">Carregando…</div></div>
          </div>
        </div>
      </div>`;
    const $ = (s) => root.querySelector(s);
    let flows = [];
    let numbers = [];
    let openMenu = null;
    api('/connections').then((r) => {
      numbers = r.connections || [];
      draw();
    }).catch(() => {});

    const numName = (id) => (!id ? 'Todos os números' : numbers.find((n) => n.id === id)?.name || 'Número removido');

    function visible() {
      const q = panelState.q.trim().toLowerCase();
      return flows.filter((f) => (showArchived ? f.archived : !f.archived)
        && (!q || f.name.toLowerCase().includes(q) || f.keywords.toLowerCase().includes(q))
        && (!panelState.onlyActive || f.active) && (!panelState.onlyDefault || f.is_default));
    }

    function row(f) {
      // Igual ao Syndra: ícone verde (ativo) ou laranja (pausado), selo "Padrão em (1234) NOME" e a linha com
      // situação, blocos, número e data da última edição.
      const num = f.connection_id ? numbers.find((n) => n.id === f.connection_id) : null;
      const numText = !f.connection_id ? 'Todos os números' : num ? numLabel(num) : 'Número removido';
      const status = f.archived ? '<span class="fr-pill">Arquivada</span>' : f.active ? '<span class="fr-pill on">Ativo</span>' : '<span class="fr-pill off">Pausado</span>';
      return `<div class="flow-row" data-id="${f.id}" ${showArchived ? '' : 'draggable="true"'}>
        ${showArchived ? '' : `<span class="grip" title="Arraste para ordenar">${icon('grip')}</span>`}
        <div class="fr-ico ${f.archived ? '' : f.active ? 'on' : 'off'}">${icon('flow')}</div>
        <div class="fr-info">
          <div class="fr-title"><a class="fr-name" href="/app/automacoes/${f.id}" data-link>${esc(f.name)}</a>
            ${f.archived ? '' : f.is_default
              ? `<button class="fr-default" data-act="default" title="Padrão do número (clique para tirar)">${icon('star')} Padrão em ${esc(numText)}</button>`
              : `<button class="fr-star" data-act="default" title="Marcar como padrão do número">${icon('star')}</button>`}</div>
          <div class="fr-meta">${status}<span>${f.nodes} ${f.nodes === 1 ? 'bloco' : 'blocos'}</span><span>${esc(numText)}</span>
            <span>Editado em ${parseDate(f.updated_at).toLocaleDateString(locale())}</span></div>
        </div>
        <div class="fr-actions">
          ${f.archived ? `<button class="btn btn-sm" data-act="restore">${icon('refresh')} Restaurar</button>` : `
          <a class="btn btn-sm" href="/app/automacoes/${f.id}" data-link>${icon('edit')} Editar</a>
          <button class="btn btn-sm ${f.active ? '' : 'btn-activate'}" data-act="toggle">${f.active ? 'Pausar' : 'Ativar'}</button>`}
          <button class="btn btn-sm btn-icon" data-act="delete" title="Excluir">${icon('trash')}</button>
          <span class="pop-wrap"><button class="btn btn-sm btn-icon btn-ghost" data-act="menu" title="Mais ações">${icon('more')}</button></span>
        </div>
      </div>`;
    }

    function draw() {
      const list = visible();
      const total = flows.filter((f) => (showArchived ? f.archived : !f.archived)).length;
      $('#count').textContent = `${total} ${total === 1 ? 'fluxo' : 'fluxos'}${list.length !== total ? ` · mostrando ${list.length}` : ''}`;
      if (!total && !showArchived) {
        $('#list').innerHTML = `<div class="card"><div class="empty"><div>
          <div class="icon-wrap">${icon('flow')}</div><h3>Nenhuma automação ainda</h3>
          <div class="small" style="margin-bottom:16px">Crie a primeira com o modelo de boas-vindas, ou importe um fluxo pronto.</div>
          <button class="btn btn-primary" data-new>${icon('plus')} Novo fluxo</button></div></div></div>`;
        return;
      }
      $('#list').innerHTML = list.length ? list.map(row).join('') : `<div class="card"><div class="empty small"><div>${showArchived ? 'Nenhuma automação arquivada.' : 'Nada com esses filtros.'}</div></div></div>`;
    }

    const panel = mountPanel($('#panel'), { ctx, onFilter: draw, onChange: (l) => { flows = l; draw(); } });
    const reload = async () => {
      await panel.reload();
      ctx.refreshAlerts?.();
    };
    $('#new')?.addEventListener('click', () => createFlow(ctx, flows));

    // ----- mais ações -----
    const closeMenu = () => {
      openMenu?.remove();
      openMenu = null;
    };
    async function share(f) {
      const { url } = await api(`/flows/${f.id}/share`, { method: 'POST' });
      const pending = modal({
        title: 'Compartilhar fluxo',
        body: `<p class="small muted" style="margin-top:0">Quem tiver o link pode importar uma cópia deste fluxo. Suas conversas e contatos não vão junto.</p>
          <div class="copy-row"><input class="input" value="${esc(url)}" readonly id="shareUrl" /><button type="button" class="btn" id="copyShare">${icon('copy')} Copiar</button></div>`,
        confirm: 'Parar de compartilhar',
        danger: true,
      });
      document.getElementById('copyShare').onclick = async () => {
        await navigator.clipboard.writeText(url).catch(() => {});
        toast('Link copiado.');
      };
      const cancel = document.querySelector('.modal [data-cancel]');
      if (cancel) cancel.textContent = 'Fechar';
      if (await pending) {
        await api(`/flows/${f.id}/share`, { method: 'DELETE' });
        toast('O link deixou de funcionar.');
      }
      await reload();
    }
    async function exportFile(f) {
      const data = await api(`/flows/${f.id}/export`);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      a.download = `${f.name.replace(/[\\/:*?"<>|]+/g, '_')}.zayed.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }
    const move = (f) =>
      modal({
        title: 'Mover para pasta',
        body: `<div class="field"><label>Pasta</label><input class="input" name="folder" list="folderList" value="${esc(f.folder)}" placeholder="Vazio = sem pasta" maxlength="40" />
          <datalist id="folderList">${folderNames(flows).map((x) => `<option value="${esc(x)}">`).join('')}</datalist></div>`,
        confirm: 'Mover',
        onConfirm: async (form) => {
          await api(`/flows/${f.id}`, { method: 'PUT', body: { folder: form.folder.value } });
          await reload();
        },
      });

    async function action(act, f) {
      if (act === 'default') {
        await api(`/flows/${f.id}`, { method: 'PUT', body: { is_default: !f.is_default } });
        toast(f.is_default ? 'Não é mais o padrão.' : `Agora é o padrão de ${numName(f.connection_id).toLowerCase() === 'todos os números' ? 'todos os números' : `"${numName(f.connection_id)}"`}.`);
      } else if (act === 'toggle') {
        await api(`/flows/${f.id}`, { method: 'PUT', body: { active: !f.active } });
        toast(f.active ? 'Automação pausada.' : 'Automação ativada: já responde no WhatsApp.');
      } else if (act === 'restore' || act === 'archive') {
        await api(`/flows/${f.id}`, { method: 'PUT', body: { archived: act === 'archive' } });
        toast(act === 'archive' ? 'Arquivada: ela parou de responder.' : 'Restaurada como rascunho.');
      } else if (act === 'delete') {
        if (!(await confirmDialog('Excluir automação?', `"${f.name}" será apagada. Não dá para desfazer.`))) return;
        await api(`/flows/${f.id}`, { method: 'DELETE' });
        toast('Automação excluída.');
      } else if (act === 'duplicate') {
        const c = await api(`/flows/${f.id}/duplicate`, { method: 'POST' });
        toast(`"${c.name}" criada como rascunho.`);
      } else if (act === 'move') return move(f);
      else if (act === 'share') return share(f);
      else if (act === 'export') return exportFile(f);
      await reload();
    }

    $('#list').addEventListener('click', async (e) => {
      if (e.target.closest('[data-new]')) return createFlow(ctx, flows);
      const mi = e.target.closest('.flow-menu [data-m]');
      const rowEl = e.target.closest('.flow-row');
      if (!rowEl) return;
      const f = flows.find((x) => x.id === Number(rowEl.dataset.id));
      try {
        if (mi) {
          closeMenu();
          return await action(mi.dataset.m, f);
        }
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'menu') {
          const wrap = e.target.closest('.pop-wrap');
          const had = wrap.querySelector('.flow-menu');
          closeMenu();
          if (had) return;
          wrap.insertAdjacentHTML('beforeend', `<div class="dropdown flow-menu">
            <button class="dd-item" data-m="duplicate">${icon('copy')}<span>Duplicar</span></button>
            <button class="dd-item" data-m="move">${icon('folder')}<span>Mover para pasta</span></button>
            <button class="dd-item" data-m="share">${icon('link')}<span>Compartilhar link</span></button>
            <button class="dd-item" data-m="export">${icon('download')}<span>Baixar arquivo</span></button>
            ${f.archived ? '' : `<div class="dd-sep"></div><button class="dd-item" data-m="archive">${icon('archive')}<span>Arquivar</span></button>`}
          </div>`);
          openMenu = wrap.querySelector('.flow-menu');
          return;
        }
        if (act) await action(act, f);
      } catch (err) {
        toast(err.message, 'error');
      }
    });
    const onDoc = (e) => {
      if (openMenu && !e.target.closest('.flow-row .pop-wrap')) closeMenu();
    };
    document.addEventListener('click', onDoc);

    // ----- arrastar para ordenar -----
    let dragId = null;
    $('#list').addEventListener('dragstart', (e) => {
      const r = e.target.closest('.flow-row');
      if (!r) return;
      dragId = r.dataset.id;
      r.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
    });
    $('#list').addEventListener('dragover', (e) => {
      const over = e.target.closest('.flow-row');
      const dragEl = $(`.flow-row[data-id="${dragId}"]`);
      if (!over || !dragEl || over === dragEl) return;
      e.preventDefault();
      const r = over.getBoundingClientRect();
      over.parentNode.insertBefore(dragEl, e.clientY < r.top + r.height / 2 ? over : over.nextSibling);
    });
    $('#list').addEventListener('dragend', async () => {
      $('.flow-row.dragging')?.classList.remove('dragging');
      if (!dragId) return;
      dragId = null;
      const shownIds = [...root.querySelectorAll('.flow-row')].map((r) => Number(r.dataset.id));
      const rest = flows.filter((f) => !shownIds.includes(f.id)).map((f) => f.id);
      await api('/flows/order', { method: 'POST', body: { ids: [...shownIds, ...rest] } });
      await panel.reload();
    });

    return {
      destroy() {
        document.removeEventListener('click', onDoc);
      },
    };
  },
};
