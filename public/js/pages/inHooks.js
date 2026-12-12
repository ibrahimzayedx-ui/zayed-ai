// Configurações › Webhook: recebe dados de outros sistemas (formulário, CRM, checkout...) e dispara ações.
// Lista com busca → editor com endereço, campos do JSON, "Ligar ao lead", etiquetas e fluxo.
// A aba "Enviar avisos" mostra o webhook de saída (outHooks.js).
import { api, apiUrl, query } from '../api.js?v=202612120809';
import { icon, esc, toast, modal, confirmDialog, timeLabel } from '../ui.js?v=202612120809';
import outHooks from './outHooks.js?v=202612120809';
import { CATALOG } from './webhooks.js?v=202612120809';

const KIND = { automation: 'Automação', orders: 'Pedidos' };
const PLATS = CATALOG.filter((c) => c.group === 'pedidos' && !c.generic);
const platName = (k) => PLATS.find((c) => c.key === k)?.name || '';
const PAGE = 20;
// Que ações rodaram, lido do resumo de cada requisição.
const ACTIONS = { flow: ['Fluxo disparado', (s) => s.includes('fluxo disparado')], tags: ['Etiquetas aplicadas', (s) => / [+-]\S/.test(` ${s}`)], order: ['Pedido registrado', (s) => s.includes('pedido registrado') || /^(pago|pendente|cancelado|reembolsado|carrinho)/i.test(s)], none: ['Nenhuma ação', (s) => s.includes('nenhuma ação') || s.startsWith('Sem telefone') || s.startsWith('Não reconheci')] };
const EXAMPLE = { customer: { name: 'Maria Souza', phone: '5571999990000', email: 'maria@exemplo.com' }, produto: 'Mentoria', valor: 497 };

export default {
  mount(root, _args, ctx) {
    let plat = PLATS.some((c) => c.key === query().get('platform')) ? query().get('platform') : ''; // filtro vindo de Integrações
    let logF = { q: '', action: '', mode: '', from: '', to: '', page: 1 };
    let logs = [];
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
        ${plat ? `<div class="ih-filter">Mostrando só <b>${esc(platName(plat))}</b><button data-unfilter title="Mostrar todos">×</button></div>` : ''}
        <div class="ih-bar">
          <label class="search ih-search">${icon('search')}<input class="input" id="ihQ" placeholder="Buscar webhook pelo nome..." /></label>
          <button class="btn btn-primary" id="ihAdd">${icon('plus')} Novo webhook</button>
        </div>
        <div id="ihList"><div class="loading">Carregando…</div></div>`;
      $('#ihQ').oninput = drawList;
      $('#ihAdd').onclick = create;
      $('[data-unfilter]')?.addEventListener('click', () => {
        plat = '';
        history.replaceState(history.state, '', location.href.replace(/[?&]platform=[^&#]*/, ''));
        shell();
      });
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
      const mine = plat ? hooks.filter((h) => h.platform === plat) : hooks;
      const rows = mine.filter((h) => h.name.toLowerCase().includes(q));
      if (!mine.length) {
        box.innerHTML = `<div class="card"><div class="empty"><div><div class="icon-wrap">${icon('split')}</div><h3>Nenhum webhook ainda</h3>
          <div class="small">${plat ? `Crie um webhook, cole o endereço na ${esc(platName(plat))} e escolha o que acontece com cada venda.` : 'Crie um endereço, aponte seu formulário, CRM ou checkout para ele e escolha o que acontece com cada dado.'}</div></div></div></div>`;
        return;
      }
      box.innerHTML = `<div class="card table-wrap"><table class="table ih-table">
        <thead><tr><th>Nome</th><th>Tipo</th><th>Situação</th><th class="num">Disparos no mês</th><th class="num">Ações</th></tr></thead>
        <tbody>${rows.map((h) => `<tr class="clickable" data-id="${h.id}">
          <td><b>${esc(h.name)}</b>${h.last_at ? `<div class="small muted">Último dado ${timeLabel(h.last_at)}</div>` : ''}</td>
          <td><span class="badge">${KIND[h.kind]}</span>${h.platform ? ` <span class="badge">${esc(platName(h.platform))}</span>` : ''}</td>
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
          made = await api('/in-hooks', { method: 'POST', body: { name, kind: f.kind.value, platform: plat } });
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
        draft = { name: h.name, active: h.active, platform: h.platform, config: structuredClone(h.config) };
        tab = 'config';
        logF = { q: '', action: '', mode: '', from: '', to: '', page: 1 };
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
          </div>` : ''}
        </div>

        ${auto ? '' : `<div class="card card-pad ih-sec">
          <div class="ih-sec-head"><span class="ih-ico">${icon('zap')}</span><div><b>Quadro de pedidos</b><p class="small muted">O que acontece quando um pedido chega.</p></div></div>
          <div class="ih-info">${icon('inbox')} <span>Este webhook só alimenta o quadro de Pedidos. Cada pedido que chega com um código vira um card e muda de coluna quando a plataforma reenviar a situação. Dado sem código de pedido é ignorado, e nada acontece na conversa do lead.</span></div>
          <div class="field ih-plat"><label>Plataforma</label><select class="input" data-cfg="platform"><option value="">Descobrir sozinho</option>${PLATS.map((c) => `<option value="${c.key}" ${draft.platform === c.key ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
            <p class="hint">Escolher a plataforma faz o quadro ler os campos no formato dela, em vez de adivinhar pelos nomes mais comuns.</p></div>
        </div>`}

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
        logs = await api(`/in-hooks/${cur.id}/logs`);
        paintLogs();
      } catch (e) {
        $('#ihTab').innerHTML = `<div class="alert">${esc(e.message)}</div>`;
      }
    }

    function paintLogs() {
      const n = (f) => logs.filter(f).length;
      const f = logF;
      const day = (s) => String(s || '').slice(0, 10);
      const list = logs.filter((l) => {
        const text = `${l.summary} ${l.body}`.toLowerCase();
        if (f.q && !text.includes(f.q.toLowerCase())) return false;
        if (f.action && !ACTIONS[f.action][1](l.summary || '')) return false;
        if (f.mode === 'real' && l.test) return false;
        if (f.mode === 'test' && !l.test) return false;
        if (f.from && day(l.created_at) < f.from) return false;
        if (f.to && day(l.created_at) > f.to) return false;
        return true;
      });
      const pages = Math.max(1, Math.ceil(list.length / PAGE));
      f.page = Math.min(f.page, pages);
      const shown = list.slice((f.page - 1) * PAGE, f.page * PAGE);
      const state = (l) => (l.ok === 2 ? ['part', 'Parcial'] : l.ok ? ['on', 'Sucesso'] : ['bad', 'Com erro']);
      $('#ihTab').innerHTML = `
        <div class="ih-stats">
          <div class="card ih-stat main"><b>${logs.length}</b><span>Recebidas</span></div>
          <div class="card ih-stat"><b>${n((l) => l.ok === 1)}</b><span>Sucesso</span></div>
          <div class="card ih-stat"><b>${n((l) => l.ok === 2)}</b><span>Parciais</span></div>
          <div class="card ih-stat"><b>${n((l) => !l.ok)}</b><span>Com erro</span></div>
        </div>
        <form class="ih-lfilters" id="logForm">
          <label class="search">${icon('search')}<input class="input" name="q" value="${esc(f.q)}" placeholder="Buscar lead, telefone ou texto" /></label>
          <select class="input" name="action"><option value="">Todas as ações</option>${Object.entries(ACTIONS).map(([k, [l]]) => `<option value="${k}" ${f.action === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
          <select class="input" name="mode"><option value="">Real e teste</option><option value="real" ${f.mode === 'real' ? 'selected' : ''}>Só reais</option><option value="test" ${f.mode === 'test' ? 'selected' : ''}>Só testes</option></select>
          <div class="ih-period">${icon('calendar')}<input class="input" type="date" name="from" value="${f.from}" title="De" /><input class="input" type="date" name="to" value="${f.to}" title="Até" /></div>
          <button class="btn btn-primary" type="submit">${icon('filter')} Filtrar</button>
          <button class="btn" type="button" data-lclear>Limpar</button>
        </form>
        ${shown.length ? `<div class="card ih-logs">${shown.map((l) => { const [cls, lab] = state(l); return `<details class="ih-log"><summary><i class="dot-s ${cls}"></i><span>${esc(l.summary || lab)}</span>${l.test ? '<span class="badge">teste</span>' : ''}<span class="badge ih-b-${cls}">${lab}</span><span class="muted small">${timeLabel(l.created_at)}</span></summary><pre class="code">${esc(pretty(l.body))}</pre></details>`; }).join('')}</div>`
          : `<div class="card"><div class="empty"><div><div class="icon-wrap">${icon('send')}</div><h3>${logs.length ? 'Nenhuma requisição com esses filtros' : 'Nenhuma requisição recebida ainda'}</h3><div class="small">${logs.length ? 'Mude ou limpe os filtros.' : 'Envie um dado para o endereço do webhook para ver aqui o que chegou e o que foi feito.'}</div></div></div></div>`}
        <div class="ih-pager"><button class="btn btn-icon" data-lpage="-1" ${f.page <= 1 ? 'disabled' : ''}>${icon('arrowLeft')}</button><span>${f.page} / ${pages}</span><button class="btn btn-icon" data-lpage="1" ${f.page >= pages ? 'disabled' : ''}>${icon('arrowRight')}</button></div>`;
      const form = $('#logForm');
      form.onsubmit = (e) => {
        e.preventDefault();
        logF = { q: form.q.value.trim(), action: form.action.value, mode: form.mode.value, from: form.from.value, to: form.to.value, page: 1 };
        paintLogs();
      };
      form.querySelector('[data-lclear]').onclick = () => {
        logF = { q: '', action: '', mode: '', from: '', to: '', page: 1 };
        paintLogs();
      };
      root.querySelectorAll('[data-lpage]').forEach((b) => (b.onclick = () => ((logF.page += Number(b.dataset.lpage)), paintLogs())));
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
        const first = !cur.sample;
        cur = { ...cur, sample: h.sample, fields: h.fields, month_hits: h.month_hits };
        if (changed && tab === 'config') {
          syncDraft();
          drawEditor();
          if (quiet && first) toast('Chegou um dado. Os campos já aparecem para escolher.');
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
      const pf = root.querySelector('[data-cfg="platform"]');
      if (pf) draft.platform = pf.value;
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
        const h = await api(`/in-hooks/${cur.id}`, { method: 'PATCH', body: { name: draft.name, active: draft.active, platform: draft.platform, config: draft.config } });
        cur = h;
        draft = { name: h.name, active: h.active, platform: h.platform, config: structuredClone(h.config) };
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
          await fetch(apiUrl(`${cur.path}?teste=1`), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(EXAMPLE) });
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
        if (name === 'webhook' && cur && d?.webhook_id === cur.id) tab === 'logs' ? drawLogs() : refreshSample(true);
        else if (name === 'webhook' && !cur && view === 'in') loadList();
      },
    };
  },
};
