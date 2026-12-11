// Configurações › Webhook: recebe dados de outros sistemas (formulário, CRM, checkout...) e dispara ações.
// Lista com busca → editor com endereço, campos do JSON, "Ligar ao lead", etiquetas e fluxo.
// A aba "Enviar avisos" mostra o webhook de saída (outHooks.js).
import { api, apiUrl } from '../api.js?v=202612110027';
import { icon, esc, toast, modal, confirmDialog, timeLabel } from '../ui.js?v=202612110027';
import outHooks from './outHooks.js?v=202612110027';

const KIND = { automation: 'Automação', orders: 'Pedidos' };
const EXAMPLE = { customer: { name: 'Maria Souza', phone: '5571999990000', email: 'maria@exemplo.com' }, produto: 'Mentoria', valor: 497 };

export default {
  mount(root) {
    let hooks = [];
    let cur = null; // webhook aberto no editor
    let draft = null; // { name, active, config } em edição
    let flows = [];
    let conns = [];
    let tagCatalog = [];
    let tab = 'config';
    let lastPath = null; // último campo de caminho focado (recebe o clique num campo do JSON)
    let timer = null;
    let sub = null; // aba de saída montada
    let view = 'in';

    const $ = (s) => root.querySelector(s);
    const stopPoll = () => timer && (clearInterval(timer), (timer = null));

    // ---------- lista ----------
    function shell() {
      stopPoll();
      sub?.destroy?.();
      sub = null;
      cur = null;
      root.innerHTML = `<div class="page ih">
        <div class="page-head"><div><h1>Webhook</h1><p>Receba dados de outros sistemas e dispare ações automaticamente.</p></div></div>
        <div class="tabs ih-views"><button data-view="in" class="${view === 'in' ? 'active' : ''}">Receber dados</button><button data-view="out" class="${view === 'out' ? 'active' : ''}">Enviar avisos</button></div>
        <div id="ihBody"></div></div>`;
      root.querySelector('.ih-views').onclick = (e) => {
        const b = e.target.closest('[data-view]');
        if (!b || b.dataset.view === view) return;
        view = b.dataset.view;
        shell();
      };
      if (view === 'out') {
        sub = outHooks.mount($('#ihBody')) || null;
        $('#ihBody .page-head h1')?.remove();
        return;
      }
      $('#ihBody').innerHTML = `
        <div class="ih-bar">
          <label class="search ih-search">${icon('search')}<input class="input" id="ihQ" placeholder="Buscar webhook pelo nome..." /></label>
          <button class="btn btn-primary" id="ihAdd">${icon('plus')} Novo webhook</button>
        </div>
        <div id="ihList"><div class="loading">Carregando…</div></div>`;
      $('#ihQ').oninput = drawList;
      $('#ihAdd').onclick = create;
      $('#ihList').onclick = async (e) => {
        const row = e.target.closest('[data-id]');
        if (!row) return;
        const id = Number(row.dataset.id);
        if (e.target.closest('[data-del]')) {
          const h = hooks.find((x) => x.id === id);
          if (!(await confirmDialog('Excluir webhook?', `O endereço de "${h.name}" para de funcionar.`))) return;
          await api(`/in-hooks/${id}`, { method: 'DELETE' }).catch((err) => toast(err.message, 'error'));
          return loadList();
        }
        openEditor(id);
      };
      loadList();
    }

    async function loadList() {
      try {
        hooks = await api('/in-hooks');
        drawList();
      } catch (e) {
        $('#ihList').innerHTML = `<div class="alert">${esc(e.message)}</div>`;
      }
    }

    function drawList() {
      const box = $('#ihList');
      if (!box) return;
      const q = ($('#ihQ')?.value || '').trim().toLowerCase();
      const rows = hooks.filter((h) => h.name.toLowerCase().includes(q));
      if (!hooks.length) {
        box.innerHTML = `<div class="card"><div class="empty"><div><div class="icon-wrap">${icon('split')}</div><h3>Nenhum webhook ainda</h3>
          <div class="small">Crie um endereço, aponte seu formulário, CRM ou checkout para ele e escolha o que acontece com cada dado.</div></div></div></div>`;
        return;
      }
      box.innerHTML = `<div class="card table-wrap"><table class="table ih-table">
        <thead><tr><th>Nome</th><th>Tipo</th><th>Situação</th><th class="num">Disparos no mês</th><th class="num">Ações</th></tr></thead>
        <tbody>${rows.map((h) => `<tr class="clickable" data-id="${h.id}">
          <td><b>${esc(h.name)}</b>${h.last_at ? `<div class="small muted">Último dado ${timeLabel(h.last_at)}</div>` : ''}</td>
          <td><span class="badge">${KIND[h.kind]}</span></td>
          <td><span class="ih-state ${h.active ? 'on' : ''}"><i></i>${h.active ? 'Ativo' : 'Inativo'}</span></td>
          <td class="num">${h.month_hits}</td>
          <td class="num"><button class="btn btn-ghost btn-icon" title="Editar">${icon('edit')}</button><button class="btn btn-ghost btn-icon" data-del title="Excluir">${icon('trash')}</button></td>
        </tr>`).join('') || '<tr><td colspan="5" class="muted">Nenhum webhook com esse nome.</td></tr>'}</tbody></table></div>`;
    }

    async function create() {
      let name = '';
      const ok = await modal({
        title: 'Novo webhook',
        body: '<div class="field"><input class="input" name="name" placeholder="ex.: Pedidos da loja" maxlength="60" /></div>',
        confirm: 'Criar',
        onConfirm: (f) => {
          name = f.name.value.trim();
          if (!name) throw new Error('Dê um nome ao webhook.');
        },
      });
      if (!ok) return;
      let made = null;
      await modal({
        title: 'Para que serve este webhook?',
        body: `<div class="ih-kinds">
          <label class="ih-kind"><input type="radio" name="kind" value="automation" checked /><span><b>Automação</b><small>Identifica o lead, aplica etiquetas e dispara um fluxo.</small></span></label>
          <label class="ih-kind"><input type="radio" name="kind" value="orders" /><span><b>Pedidos</b><small>Só alimenta o quadro de Pedidos, sem mexer nas conversas.</small></span></label>
        </div>`,
        confirm: 'Criar',
        onConfirm: async (f) => {
          made = await api('/in-hooks', { method: 'POST', body: { name, kind: f.kind.value } });
        },
      });
      if (made) openEditor(made.id, made);
    }

    // ---------- editor ----------
    async function openEditor(id, preload = null) {
      stopPoll();
      try {
        const [h, fl, cn, tg] = await Promise.all([
          preload || api(`/in-hooks/${id}`),
          flows.length ? flows : api('/flows').catch(() => []),
          conns.length ? conns : api('/connections').then((r) => r.connections || []).catch(() => []),
          api('/tags').catch(() => []),
        ]);
        cur = h;
        flows = fl.filter((f) => !f.archived);
        conns = cn;
        tagCatalog = tg.map((t) => t.name);
        draft = { name: h.name, active: h.active, config: structuredClone(h.config) };
        tab = 'config';
        drawEditor();
        // Sem dado ainda: confere de tempos em tempos (a ponte PHP pode não repassar os avisos ao vivo).
        timer = setInterval(() => {
          if (!document.hidden && cur && !cur.sample) refreshSample(true);
        }, 5000);
      } catch (e) {
        toast(e.message, 'error');
      }
    }

    const fullUrl = () => location.origin + apiUrl(cur.path);
    const valueAt = (path) => {
      if (!path || !cur.sample) return '';
      let v = cur.sample;
      for (const p of path.split('.')) {
        if (v === null || typeof v !== 'object') return '';
        const k = p in v ? p : Object.keys(v).find((x) => x.toLowerCase() === p.toLowerCase());
        if (k === undefined) return '';
        v = v[k];
      }
      return v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    };
    const preview = (path) => {
      const v = valueAt(path);
      return path && cur.sample ? (v ? `<div class="ih-prev">${icon('check', 'mini')} ${esc(v.slice(0, 60))}</div>` : '<div class="ih-prev bad">Esse campo não veio no último dado.</div>') : '';
    };

    function drawEditor() {
      const c = draft.config;
      const auto = cur.kind === 'automation';
      root.innerHTML = `<div class="page ih">
        <div class="page-head"><div><h1>Webhook</h1><p>Receba dados de outros sistemas e dispare ações automaticamente.</p></div></div>
        <div class="ih-top">
          <button class="btn" data-back>${icon('arrowLeft')} Voltar</button>
          <input class="input ih-name" id="ihName" value="${esc(draft.name)}" maxlength="60" />
          <div class="seg ih-seg"><button data-act="1" class="${draft.active ? 'active' : ''}"><i class="dot-s on"></i> Ativo</button><button data-act="0" class="${draft.active ? '' : 'active'}"><i class="dot-s"></i> Inativo</button></div>
          <div class="ih-more-wrap"><button class="btn btn-icon" data-more title="Mais opções">${icon('more')}</button>
            <div class="ih-menu" hidden>
              <button data-rotate>${icon('refresh')} Gerar novo endereço</button>
              <button data-dup>${icon('copy')} Duplicar</button>
              <button data-delete class="danger">${icon('trash')} Excluir</button>
            </div></div>
          <button class="btn btn-primary" data-save>Salvar</button>
        </div>
        <div class="tabs"><button data-tab="config" class="${tab === 'config' ? 'active' : ''}">Configuração</button><button data-tab="logs" class="${tab === 'logs' ? 'active' : ''}">Requisições</button></div>
        <div id="ihTab"></div></div>`;
      if (tab === 'logs') return drawLogs();
      $('#ihTab').innerHTML = `
        <div class="card card-pad ih-addr">
          <div class="ih-addr-head"><span class="ih-pill">ENDEREÇO</span><span class="muted">Aponte seu sistema para este endereço (POST com JSON). ${auto ? 'Cada dado recebido dispara as ações abaixo.' : 'Cada pedido recebido vai para o quadro de Pedidos.'}</span></div>
          <div class="ih-url"><code>${esc(fullUrl())}</code><button class="btn" data-copy>${icon('copy')} Copiar</button></div>
          <details class="ih-example"><summary>Ver exemplo de envio</summary>
            <pre class="code">curl -X POST '${esc(fullUrl())}' \\
  -H 'Content-Type: application/json' \\
  -d '${esc(JSON.stringify(EXAMPLE))}'</pre>
            <button class="btn btn-sm" data-sendtest>${icon('send')} Enviar este exemplo agora</button>
            <span class="small muted">Bom para ver os campos aparecerem antes de ligar o seu sistema.</span>
          </details>
        </div>

        <div class="ih-grid">
          <div class="card card-pad">
            <h2>Estrutura do JSON recebido</h2>
            <p class="card-sub">Clique num campo para usá-lo no campo que está selecionado ao lado.</p>
            <p class="small muted">Ou arraste o campo até lá. Notação com pontos: <code class="ih-chip-s">customer.name</code></p>
            ${cur.sample ? `<div class="ih-fields">${cur.fields.map((f) => `<button class="ih-field" draggable="true" data-path="${esc(f.path)}"><code>${esc(f.path)}</code><span>${esc(f.value)}</span></button>`).join('') || '<p class="muted small">O último dado veio vazio.</p>'}</div>
              <button class="btn btn-sm btn-ghost" data-reload>${icon('refresh')} Ver o dado mais recente</button>`
              : `<div class="ih-wait"><i></i><span>Aguardando um dado. Envie uma requisição de teste para o endereço acima e os campos aparecem aqui.</span></div>`}
          </div>
          ${auto ? `<div class="card card-pad">
            <h2>Ligar ao lead</h2>
            <p class="card-sub">Diga que campo do JSON é o quê no contato.</p>
            <div class="field"><label>Nome do contato <span class="ih-req">OBRIGATÓRIO</span></label><input class="input mono" data-path-in="name_path" value="${esc(c.name_path)}" placeholder="ex.: customer.name" />${preview(c.name_path)}</div>
            <div class="field"><label>Telefone WhatsApp <span class="ih-req">OBRIGATÓRIO</span></label><input class="input mono" data-path-in="phone_path" value="${esc(c.phone_path)}" placeholder="ex.: customer.phone" />${preview(c.phone_path)}</div>
            <div class="ih-cf-head"><div><b>Campos personalizados</b><p class="small muted">Viram variáveis do lead e podem ser usados nos fluxos como {{nome_do_campo}}.</p></div><button class="btn btn-sm" data-addrow>${icon('plus')} Nova linha</button></div>
            ${c.fields.map((f, i) => `<div class="ih-cf" data-i="${i}">
              <input class="input" data-cf-key value="${esc(f.key)}" placeholder="nome_do_campo" />
              <input class="input mono" data-path-in="field" data-i="${i}" value="${esc(f.path)}" placeholder="caminho no JSON" />
              <button class="btn btn-ghost btn-icon" data-delrow title="Tirar">${icon('x')}</button>
              ${f.path ? `<div class="ih-cf-prev">${preview(f.path)}</div>` : ''}
            </div>`).join('')}
          </div>` : `<div class="card card-pad">
            <h2>Pedidos</h2>
            <p class="card-sub">Cada dado que chega vira um card no quadro de Pedidos e muda de coluna quando o sistema reenviar a situação.</p>
            <p class="small muted">Reconhecemos sozinhos os formatos mais comuns de checkout: situação (pago, pendente, cancelado, reembolsado), valor, produto, nome e telefone do cliente. Nada é enviado no WhatsApp.</p>
          </div>`}
        </div>

        ${auto ? `<div class="card card-pad ih-sec">
          <div class="ih-sec-head"><span class="ih-ico">${icon('tag')}</span><div><b>Etiquetas no contato</b><p class="small muted">Busque, escolha ou crie, como no nó de etiquetas do fluxo.</p></div></div>
          <div class="ih-two">
            <div class="field"><label>Adicionar etiquetas</label><div class="tagpick" data-tags="add_tags"></div><p class="hint">Aplicadas ao lead depois que o dado é processado.</p></div>
            <div class="field"><label>Remover etiquetas</label><div class="tagpick" data-tags="remove_tags"></div><p class="hint">Retiradas do lead no mesmo processamento.</p></div>
          </div>
        </div>

        <div class="card card-pad ih-sec">
          <div class="ih-sec-head"><span class="ih-ico">${icon('zap')}</span><div><b>Disparo de fluxo</b><p class="small muted">O fluxo que roda quando um dado chega, e por qual número.</p></div></div>
          <div class="ih-warn">${icon('alert')} Se o lead já estiver num fluxo, este disparo assume a conversa e substitui o fluxo em andamento.</div>
          <div class="ih-two">
            <div class="field"><label>Fluxo</label><select class="input" data-cfg="flow_id"><option value="">Nenhum fluxo</option>${flows.map((f) => `<option value="${f.id}" ${f.id === c.flow_id ? 'selected' : ''}>${esc(f.name)}${f.active ? '' : ' (inativo)'}</option>`).join('')}</select></div>
            <div class="field"><label>Conexão</label><select class="input" data-cfg="connection_id"><option value="">Escolha o número...</option>${conns.map((x) => `<option value="${x.id}" ${x.id === c.connection_id ? 'selected' : ''}>${esc(x.name)}${x.phone ? ` · ${esc(x.phone)}` : ''}</option>`).join('')}</select></div>
          </div>
          <label class="ih-check"><input type="checkbox" data-cfg="register_order" ${c.register_order ? 'checked' : ''} /><span><b>Registrar pedido no quadro</b><small>Se o dado for um pedido, ele também vira um card na tela de Pedidos e muda de coluna quando o sistema reenviar a situação.</small></span></label>
        </div>` : ''}`;
      root.querySelectorAll('.tagpick').forEach((el) => tagPicker(el, el.dataset.tags));
    }

    // Seletor de etiquetas: chips + busca, Enter cria.
    function tagPicker(el, key) {
      const draw = () => {
        const list = draft.config[key];
        el.innerHTML = `${list.map((t, i) => `<span class="tp-chip">${esc(t)}<button type="button" data-rm="${i}">×</button></span>`).join('')}
          <input class="tp-in" placeholder="${list.length ? '' : 'Buscar ou criar etiqueta...'}" /><div class="tp-drop" hidden></div>`;
        const inp = el.querySelector('.tp-in');
        const drop = el.querySelector('.tp-drop');
        const show = () => {
          const q = inp.value.trim().toLowerCase();
          const opts = tagCatalog.filter((t) => !list.includes(t) && t.toLowerCase().includes(q)).slice(0, 8);
          const canNew = q && !tagCatalog.some((t) => t.toLowerCase() === q) && !list.some((t) => t.toLowerCase() === q);
          drop.innerHTML = opts.map((t) => `<button type="button" data-pick="${esc(t)}">${esc(t)}</button>`).join('') + (canNew ? `<button type="button" data-pick="${esc(inp.value.trim())}">${icon('plus', 'mini')} Criar "${esc(inp.value.trim())}"</button>` : '');
          drop.hidden = !drop.innerHTML;
        };
        inp.onfocus = show;
        inp.oninput = show;
        inp.onblur = () => setTimeout(() => (drop.hidden = true), 150);
        inp.onkeydown = (e) => {
          if (e.key === 'Enter' && inp.value.trim()) {
            e.preventDefault();
            add(inp.value.trim());
          } else if (e.key === 'Backspace' && !inp.value && list.length) {
            list.pop();
            draw();
            el.querySelector('.tp-in').focus();
          }
        };
        const add = (t) => {
          if (!list.some((x) => x.toLowerCase() === t.toLowerCase())) list.push(t.slice(0, 40));
          draw();
          el.querySelector('.tp-in').focus();
        };
        drop.onmousedown = (e) => {
          const b = e.target.closest('[data-pick]');
          if (b) {
            e.preventDefault();
            add(b.dataset.pick);
          }
        };
        el.querySelectorAll('[data-rm]').forEach((b) => (b.onclick = () => (list.splice(Number(b.dataset.rm), 1), draw())));
      };
      draw();
    }

    async function drawLogs() {
      $('#ihTab').innerHTML = '<div class="loading">Carregando…</div>';
      try {
        const logs = await api(`/in-hooks/${cur.id}/logs`);
        $('#ihTab').innerHTML = logs.length
          ? `<div class="card ih-logs">${logs.map((l) => `<details class="ih-log"><summary><i class="dot-s ${l.ok ? 'on' : 'bad'}"></i><span>${esc(l.summary || (l.ok ? 'Recebido' : 'Falhou'))}</span><span class="muted small">${timeLabel(l.created_at)}</span></summary><pre class="code">${esc(pretty(l.body))}</pre></details>`).join('')}</div>`
          : `<div class="card"><div class="empty"><div><div class="icon-wrap">${icon('inbox')}</div><h3>Nenhuma requisição ainda</h3><div class="small">Cada dado que chegar no endereço aparece aqui, com o que foi feito.</div></div></div></div>`;
      } catch (e) {
        $('#ihTab').innerHTML = `<div class="alert">${esc(e.message)}</div>`;
      }
    }
    const pretty = (s) => {
      try {
        return JSON.stringify(JSON.parse(s), null, 2);
      } catch {
        return s;
      }
    };

    async function refreshSample(quiet = false) {
      try {
        const h = await api(`/in-hooks/${cur.id}`);
        const changed = JSON.stringify(h.sample) !== JSON.stringify(cur.sample);
        cur = { ...cur, sample: h.sample, fields: h.fields, month_hits: h.month_hits };
        if (changed && tab === 'config') {
          syncDraft();
          drawEditor();
          if (quiet) toast('Chegou um dado. Os campos já aparecem para escolher.');
        } else if (!quiet) toast('Nenhum dado novo.');
      } catch (e) {
        if (!quiet) toast(e.message, 'error');
      }
    }

    // Lê o que está na tela para o rascunho (antes de redesenhar ou salvar).
    function syncDraft() {
      if (!$('#ihName')) return;
      draft.name = $('#ihName').value;
      const c = draft.config;
      root.querySelectorAll('[data-path-in="name_path"],[data-path-in="phone_path"]').forEach((i) => (c[i.dataset.pathIn] = i.value.trim()));
      root.querySelectorAll('.ih-cf').forEach((row) => {
        const f = c.fields[Number(row.dataset.i)];
        if (!f) return;
        f.key = row.querySelector('[data-cf-key]').value.trim();
        f.path = row.querySelector('[data-path-in="field"]').value.trim();
      });
      const fl = root.querySelector('[data-cfg="flow_id"]');
      if (fl) c.flow_id = Number(fl.value) || null;
      const cn = root.querySelector('[data-cfg="connection_id"]');
      if (cn) c.connection_id = Number(cn.value) || null;
      const ro = root.querySelector('[data-cfg="register_order"]');
      if (ro) c.register_order = ro.checked;
    }

    function usePath(path, input) {
      const remembered = lastPath && root.querySelector(lastPath.i != null ? `[data-path-in="field"][data-i="${lastPath.i}"]` : `[data-path-in="${lastPath.k}"]`);
      const target = input || remembered || [...root.querySelectorAll('[data-path-in]')].find((i) => !i.value) || null;
      if (!target) return toast('Clique antes no campo do lado direito que vai receber este caminho.');
      target.value = path;
      remember(target);
      syncDraft();
      drawEditor();
      toast(`"${path}" escolhido.`);
    }

    async function save() {
      syncDraft();
      const btn = root.querySelector('[data-save]');
      btn.disabled = true;
      try {
        const h = await api(`/in-hooks/${cur.id}`, { method: 'PATCH', body: { name: draft.name, active: draft.active, config: draft.config } });
        cur = h;
        draft = { name: h.name, active: h.active, config: structuredClone(h.config) };
        tagCatalog = [...new Set([...tagCatalog, ...h.config.add_tags, ...h.config.remove_tags])];
        drawEditor();
        toast('Webhook salvo.');
      } catch (e) {
        toast(e.message, 'error');
        btn.disabled = false;
      }
    }

    // ---------- eventos do editor ----------
    // Guarda qual campo está selecionado (não o elemento: a tela é redesenhada).
    const remember = (el) => (lastPath = el.dataset.pathIn === 'field' ? { i: el.dataset.i } : { k: el.dataset.pathIn });
    root.addEventListener('focusin', (e) => e.target.matches('[data-path-in]') && remember(e.target));
    root.addEventListener('mousedown', (e) => e.target.matches?.('[data-path-in]') && remember(e.target));
    root.addEventListener('dragstart', (e) => {
      const f = e.target.closest?.('.ih-field');
      if (f) e.dataTransfer.setData('text/plain', f.dataset.path);
    });
    root.addEventListener('dragover', (e) => e.target.matches?.('[data-path-in]') && e.preventDefault());
    root.addEventListener('drop', (e) => {
      if (!e.target.matches?.('[data-path-in]')) return;
      e.preventDefault();
      usePath(e.dataTransfer.getData('text/plain'), e.target);
    });
    root.addEventListener('click', async (e) => {
      if (!cur) return;
      const t = e.target;
      const menu = root.querySelector('.ih-menu');
      if (menu && !t.closest('.ih-more-wrap')) menu.hidden = true;
      if (t.closest('[data-back]')) return shell();
      if (t.closest('[data-more]')) return (menu.hidden = !menu.hidden);
      if (t.closest('[data-save]')) return save();
      const act = t.closest('[data-act]');
      if (act) {
        syncDraft();
        draft.active = act.dataset.act === '1';
        root.querySelectorAll('[data-act]').forEach((b) => b.classList.toggle('active', b === act));
        return;
      }
      const tb = t.closest('[data-tab]');
      if (tb) {
        syncDraft();
        tab = tb.dataset.tab;
        return drawEditor();
      }
      const fld = t.closest('.ih-field');
      if (fld) return usePath(fld.dataset.path);
      if (t.closest('[data-copy]')) {
        await navigator.clipboard.writeText(fullUrl()).catch(() => {});
        return toast('Endereço copiado.');
      }
      if (t.closest('[data-reload]')) return refreshSample();
      if (t.closest('[data-sendtest]')) {
        try {
          await fetch(apiUrl(cur.path), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(EXAMPLE) });
          await refreshSample(true);
        } catch (err) {
          toast(err.message, 'error');
        }
        return;
      }
      if (t.closest('[data-addrow]')) {
        syncDraft();
        draft.config.fields.push({ key: '', path: '' });
        drawEditor();
        root.querySelector('.ih-cf:last-of-type [data-cf-key]')?.focus();
        return;
      }
      const del = t.closest('[data-delrow]');
      if (del) {
        syncDraft();
        draft.config.fields.splice(Number(del.closest('.ih-cf').dataset.i), 1);
        return drawEditor();
      }
      try {
        if (t.closest('[data-rotate]')) {
          if (!(await confirmDialog('Gerar um endereço novo?', 'O endereço atual para de funcionar. Troque no seu sistema depois.', 'Gerar novo'))) return;
          cur = { ...cur, ...(await api(`/in-hooks/${cur.id}/rotate`, { method: 'POST' })) };
          syncDraft();
          drawEditor();
          toast('Endereço novo gerado.');
        } else if (t.closest('[data-dup]')) {
          const h = await api(`/in-hooks/${cur.id}/duplicate`, { method: 'POST' });
          toast('Cópia criada (inativa).');
          openEditor(h.id, h);
        } else if (t.closest('[data-delete]')) {
          if (!(await confirmDialog('Excluir webhook?', `O endereço de "${cur.name}" para de funcionar.`))) return;
          await api(`/in-hooks/${cur.id}`, { method: 'DELETE' });
          toast('Webhook excluído.');
          shell();
        }
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    shell();
    return {
      destroy() {
        stopPoll();
        sub?.destroy?.();
      },
      onEvent(name, d) {
        if (name === 'webhook' && cur && d?.webhook_id === cur.id) refreshSample(true);
        else if (name === 'webhook' && !cur && view === 'in') loadList();
      },
    };
  },
};
