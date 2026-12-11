// Painel de automações (coluna ao lado do menu): busca, adicionar, importar, fluxos padrão e pastas.
// Usado na lista de automações e no editor, como nos dois prints.
import { api } from '../api.js?v=202612111801';
import { icon, esc, toast, modal } from '../ui.js?v=202612111801';
import { locale } from '../i18n.js?v=202612111801';

const KEY = 'zayed_flow_panel';
const prefs = () => {
  try {
    return { closed: {}, ...JSON.parse(localStorage.getItem(KEY) || '{}') };
  } catch {
    return { closed: {} };
  }
};
const savePrefs = (p) => localStorage.setItem(KEY, JSON.stringify(p));

export const panelState = { q: '', onlyActive: false, onlyDefault: false };

/** Pastas existentes (para sugerir no campo de pasta). */
export const folderNames = (flows) => [...new Set(flows.filter((f) => f.folder && !f.archived).map((f) => f.folder))].sort((a, b) => a.localeCompare(b, locale()));
const datalist = (flows) => `<datalist id="folderList">${folderNames(flows).map((f) => `<option value="${esc(f)}">`).join('')}</datalist>`;

export function createFlow(ctx, flows, folder = '') {
  return modal({
    title: 'Adicionar automação',
    body: `
      <div class="field"><label>Nome</label><input class="input" name="name" placeholder="ex.: Boas-vindas" maxlength="80" /></div>
      <div class="field"><label>Pasta</label><input class="input" name="folder" list="folderList" value="${esc(folder || 'Automação')}" maxlength="40" />${datalist(flows)}</div>
      <div class="field"><label>Começar com</label>
        <select class="select" name="start"><option value="starter">Modelo de boas-vindas (menu + atendente)</option><option value="blank">Fluxo em branco</option></select></div>`,
    confirm: 'Criar e editar',
    onConfirm: async (f) => {
      const flow = await api('/flows', { method: 'POST', body: { name: f.name.value, folder: f.folder.value, blank: f.start.value === 'blank' } });
      ctx.navigate(`/app/automacoes/${flow.id}`);
    },
  });
}

export async function importFlow(ctx, flows, reload) {
  const pending = modal({
    title: 'Importar fluxo',
    body: `
      <div class="field"><label>Link de compartilhamento</label><input class="input" name="link" placeholder="Cole o link do fluxo" /></div>
      <div class="or-sep">ou</div>
      <label class="drop-zone" id="drop">${icon('upload')}<div id="dropText">Escolha ou arraste um arquivo .json exportado do Zayed AI</div>
        <input type="file" accept=".json,application/json" hidden id="importFile" /></label>
      <div class="field" style="margin-top:14px"><label>Colocar na pasta</label><input class="input" name="folder" list="folderList" value="Automação" maxlength="40" />${datalist(flows)}</div>
      <p class="hint">Os fluxos importados chegam como rascunho. Arquivos de mídia não vêm junto: escolha de novo nos blocos de arquivo.</p>`,
    confirm: 'Importar',
    onConfirm: async (f) => {
      const link = f.link.value.trim();
      const fileData = document.getElementById('drop')?._data;
      if (!link && !fileData) throw new Error('Cole um link ou escolha um arquivo.');
      const r = await api('/flows/import', { method: 'POST', body: link ? { link, folder: f.folder.value } : { data: fileData, folder: f.folder.value } });
      const n = r.created.length;
      toast(n === 1 ? `"${r.created[0].name}" importado.` : `${n} fluxos importados.`);
      if (r.skipped.length) toast(`${r.skipped.length} fluxo(s) com erro não foram importados.`, 'error');
      if (n === 1) ctx.navigate(`/app/automacoes/${r.created[0].id}`);
      else await reload?.();
    },
  });
  const input = document.getElementById('importFile');
  const drop = document.getElementById('drop');
  const read = async (file) => {
    try {
      drop._data = JSON.parse(await file.text());
      drop.dataset.loaded = '1';
      document.getElementById('dropText').textContent = `${file.name} pronto para importar`;
    } catch {
      toast('Esse arquivo não é um fluxo válido.', 'error');
    }
  };
  input.onchange = () => input.files[0] && read(input.files[0]);
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); if (e.dataTransfer.files[0]) read(e.dataTransfer.files[0]); };
  await pending;
}

/**
 * Monta o painel em `el`. opts: { ctx, activeId, onFilter(), onChange(flows) }.
 * Devolve { reload(), flows() }.
 */
export function mountPanel(el, { ctx, activeId = null, onFilter, onChange, defaultsPage = false } = {}) {
  let flows = [];
  const p = prefs();
  el.classList.toggle('collapsed', !!p.panelClosed);

  function draw() {
    const live = flows.filter((f) => !f.archived);
    const q = panelState.q.trim().toLowerCase();
    const shown = live.filter((f) => (!q || f.name.toLowerCase().includes(q)) && (!panelState.onlyActive || f.active) && (!panelState.onlyDefault || f.is_default));
    const groups = [...new Set(shown.map((f) => f.folder || 'Sem pasta'))].sort((a, b) => (a === 'Sem pasta') - (b === 'Sem pasta') || a.localeCompare(b, locale()));
    const archived = flows.filter((f) => f.archived).length;
    el.innerHTML = `
      <div class="fp-head">
        <h2>Automações</h2>
        <button class="fp-collapse" data-collapse title="${p.panelClosed ? 'Abrir painel' : 'Recolher painel'}">${icon(p.panelClosed ? 'chevRight' : 'chevLeft')}</button>
      </div>
      <div class="fp-inner">
        <div class="fp-search">${icon('search')}<input class="input" placeholder="Pesquisar" value="${esc(panelState.q)}" data-q />
          <button class="fp-power ${panelState.onlyActive ? 'on' : ''}" data-only-active title="${panelState.onlyActive ? 'Mostrando só as ativas' : 'Mostrar só as ativas'}">${icon('power')}</button></div>
        <button class="btn btn-primary btn-block fp-add" data-add>${icon('plus')} Adicionar automação</button>
        <button class="btn btn-block fp-import" data-import>${icon('download')} Importar fluxo</button>
        <a class="fp-defaults ${defaultsPage ? 'on' : ''}" href="/app/automacoes/padrao" data-link>${icon('star')} <span>Fluxos padrão</span></a>
        <div class="fp-tree">
          ${groups.map((g) => {
            const closed = p.closed[g];
            const items = shown.filter((f) => (f.folder || 'Sem pasta') === g);
            return `<div class="fp-group">
              <button class="fp-folder" data-folder="${esc(g)}"><span>${esc(g)}</span>${icon(closed ? 'chevRight' : 'chevDown')}</button>
              ${closed ? '' : items.map((f) => `
                <a class="fp-item ${f.id === activeId ? 'active' : ''}" href="/app/automacoes/${f.id}" data-link title="${esc(f.name)}">
                  ${icon('flow')}<span class="nm">${esc(f.name)}</span>
                  ${f.is_default ? `<span class="fp-star" title="Fluxo padrão">${icon('star')}</span>` : ''}
                  <button class="fp-toggle ${f.active ? 'on' : ''}" data-toggle="${f.id}" title="${f.active ? 'Ativa: clique para pausar' : 'Rascunho: clique para ativar'}">${icon('power')}</button>
                </a>`).join('')}
            </div>`;
          }).join('') || `<p class="muted small fp-empty">${live.length ? 'Nada encontrado.' : 'Nenhuma automação ainda.'}</p>`}
          ${archived ? `<a class="fp-archived" href="/app/automacoes?arquivadas=1" data-link>${icon('archive')} Arquivadas (${archived})</a>` : ''}
        </div>
      </div>`;
  }

  async function reload() {
    flows = await api('/flows');
    draw();
    onChange?.(flows);
    return flows;
  }

  el.addEventListener('click', async (e) => {
    const t = e.target;
    if (t.closest('[data-collapse]')) {
      p.panelClosed = !p.panelClosed;
      savePrefs(p);
      el.classList.toggle('collapsed', p.panelClosed);
      draw();
      return dispatchEvent(new Event('resize'));
    }
    if (t.closest('[data-add]')) return createFlow(ctx, flows);
    if (t.closest('[data-import]')) return importFlow(ctx, flows, reload);
    if (t.closest('[data-only-active]')) {
      panelState.onlyActive = !panelState.onlyActive;
      draw();
      return onFilter?.();
    }
    if (t.closest('[data-only-default]')) {
      panelState.onlyDefault = !panelState.onlyDefault;
      draw();
      return onFilter?.();
    }
    const folder = t.closest('[data-folder]');
    if (folder) {
      p.closed[folder.dataset.folder] = !p.closed[folder.dataset.folder];
      savePrefs(p);
      return draw();
    }
    const tg = t.closest('[data-toggle]');
    if (tg) {
      e.preventDefault();
      e.stopPropagation();
      const f = flows.find((x) => x.id === Number(tg.dataset.toggle));
      try {
        await api(`/flows/${f.id}`, { method: 'PUT', body: { active: !f.active } });
        toast(f.active ? `"${f.name}" pausada.` : `"${f.name}" ativada.`);
        await reload();
        ctx.refreshAlerts?.();
        dispatchEvent(new CustomEvent('zayed:flow', { detail: { id: f.id } }));
      } catch (err) {
        toast(err.message, 'error');
      }
    }
  });
  el.addEventListener('input', (e) => {
    if (!e.target.matches('[data-q]')) return;
    panelState.q = e.target.value;
    const pos = e.target.selectionStart;
    draw();
    const inp = el.querySelector('[data-q]');
    inp.focus();
    inp.setSelectionRange(pos, pos);
    onFilter?.();
  });

  reload().catch(() => {});
  return { reload, flows: () => flows };
}
