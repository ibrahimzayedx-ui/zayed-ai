// Editor visual de automações: blocos arrastáveis ligados por setas, com teste ao vivo.
import { api, auth, apiUrl } from '../api.js?v=202612222134';
import { icon, esc, clock, toast, confirmDialog, formatPhone } from '../ui.js?v=202612222134';
import { mountPanel } from './flowsPanel.js?v=202612222134';
import { openAiReport } from '../aiReport.js?v=202612222134';
import { canUse } from '../plan.js?v=202612222134';

const DEFS = {
  start: { label: 'Início', icon: 'target', desc: 'Define quando este fluxo começa.' },
  message: { label: 'Mensagem', icon: 'message', desc: 'Envia um texto e segue para o próximo bloco.' },
  media: { label: 'Arquivo ou áudio', icon: 'paperclip', desc: 'Envia uma imagem, vídeo, documento ou áudio da sua biblioteca.' },
  tts: { label: 'Áudio com voz', icon: 'mic', desc: 'Grave um áudio pelo microfone, ou transforme um texto em áudio com uma voz clonada. Chega no WhatsApp como gravação de voz.' },
  options: { label: 'Menu de opções', icon: 'list', desc: 'Mostra opções numeradas. Cada opção segue um caminho diferente.' },
  question: { label: 'Pergunta', icon: 'question', desc: 'Envia uma pergunta, espera a resposta e guarda numa variável do contato.' },
  condition: { label: 'Condição', icon: 'split', desc: 'Confere uma informação do contato e segue pelo caminho "Sim" ou "Não".' },
  delay: { label: 'Esperar', icon: 'clock', desc: 'Faz uma pausa antes do próximo bloco. Pausas longas (horas ou dias) ficam agendadas.' },
  goto: { label: 'Ir para outro fluxo', icon: 'jump', desc: 'Continua a conversa no início de outra automação.' },
  action: { label: 'Ação', icon: 'zap', desc: 'Marca etiquetas, guarda variáveis ou muda a situação do atendimento.' },
  webhook: { label: 'Webhook', icon: 'globe', desc: 'Envia os dados do contato para outro sistema e pode guardar a resposta.' },
  ai: { label: 'Zayed AI', icon: 'sparkle', desc: 'Lê a mensagem do cliente e a IA responde sozinha com o que aprendeu nas suas conversas do WhatsApp: dúvidas, preços, objeções.' },
  handoff: { label: 'Chamar atendente', icon: 'headset', desc: 'Pausa o robô nesta conversa e marca como em atendimento para um humano assumir.' },
};
const PALETTE = [
  ['Mensagens', ['message', 'media', 'tts', 'options', 'question']],
  ['Inteligência', ['ai']],
  ['Lógica', ['condition', 'delay', 'goto']],
  ['Ações', ['action', 'webhook', 'handoff']],
];
const BASE_VARS = ['nome', 'primeiro_nome', 'telefone'];
const UNITS = { s: 'segundos', m: 'minutos', h: 'horas', d: 'dias' };
const TRIGGERS = { keyword: 'Mensagem com palavra-chave', new_contact: 'Contato novo (primeira mensagem)', manual: 'Disparo manual' };
const RULES = {
  equals: 'Campo é igual a',
  contains: 'Campo contém',
  exists: 'Campo está preenchido',
  between: 'Campo (número) está entre',
  has_tag: 'Contato tem a etiqueta',
  is_lead: 'Contato é lead',
  in_service: 'Conversa está em atendimento',
};
const ACTIONS = {
  add_tags: 'Adicionar etiquetas',
  remove_tags: 'Remover etiquetas',
  set_variable: 'Definir variável',
  mark_lead: 'Marcar como lead',
  clear_lead: 'Apagar dados do lead (etiquetas e variáveis)',
  start_service: 'Iniciar atendimento',
  end_service: 'Finalizar atendimento (reativa o robô)',
};

// Dados de apoio carregados ao abrir o editor (fluxos, etiquetas, arquivos).
const refs = { flows: [], tags: [], media: [] };

const uid = (p) => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const hasTimeout = (d) => Number(d.timeout_amount) > 0;
const HANDOFF_AI_TEXT = '{{primeiro_nome}}, já já alguém da equipe vai falar com você! 😊 Enquanto isso, se quiser, pode me perguntar qualquer dúvida que eu te respondo agora.';
const REMIND_TEXT = '{{primeiro_nome}}, ainda está aí? Ficou com alguma dúvida que eu possa te ajudar?';
const remindNote = (d) => (d.remind_on ? `lembrete depois de ${unitLabel(d.remind_amount ?? 5, d.remind_unit || 'm')} sem resposta` : '');
const unitLabel = (amount, unit) => `${Number(amount) || 0} ${UNITS[unit] || 'segundos'}`;

function outputs(node) {
  const d = node.data || {};
  switch (node.type) {
    case 'handoff':
    case 'goto':
      return [];
    case 'options':
      return [
        ...(d.options || []).map((o, i) => ({ id: o.id, label: `${i + 1}. ${o.label || 'Opção'}`, opt: true })),
        { id: 'invalid', label: 'Resposta inválida', opt: true },
        ...(hasTimeout(d) ? [{ id: 'timeout', label: 'Sem resposta no tempo', opt: true }] : []),
      ];
    case 'question':
      return [{ id: 'out', label: 'Depois da resposta' }, ...(hasTimeout(d) ? [{ id: 'timeout', label: 'Sem resposta no tempo' }] : [])];
    case 'condition':
      return [{ id: 'yes', label: 'Sim', cls: 'yes' }, { id: 'no', label: 'Não', cls: 'no' }];
    case 'delay':
      return d.mode === 'reply'
        ? [{ id: 'out', label: 'Cliente respondeu', cls: 'yes' }, ...(hasTimeout(d) ? [{ id: 'timeout', label: 'Não respondeu no tempo', cls: 'no' }] : [])]
        : [{ id: 'out', label: 'Próximo' }];
    case 'ai':
      return [
        { id: 'out', label: Number(d.turns ?? 1) === 0 ? 'Respondeu' : 'Depois de responder', cls: 'yes' },
        { id: 'handoff', label: 'Precisa de atendente', cls: 'no' },
        ...(hasTimeout(d) ? [{ id: 'timeout', label: 'Sem resposta no tempo' }] : []),
      ];
    case 'webhook':
      return [{ id: 'ok', label: 'Deu certo', cls: 'yes' }, { id: 'error', label: 'Falhou', cls: 'no' }];
    default:
      return [{ id: 'out', label: 'Próximo' }];
  }
}

function preview(node) {
  const d = node.data || {};
  const ph = (t) => `<span class="ph">${t}</span>`;
  const note = (t) => `\n<span class="ph">${t}</span>`;
  switch (node.type) {
    case 'start': {
      const t = d.trigger || 'keyword';
      if (t === 'new_contact') return 'Quando alguém fala pela primeira vez';
      if (t === 'manual') return 'Quando você disparar para um contato';
      return d.keywords ? `${d.match === 'exact' ? 'Mensagem igual a' : 'Contém'}: ${esc(d.keywords)}` : ph('Sem palavras-chave (só como padrão)');
    }
    case 'handoff':
      return (d.text ? esc(d.text) : ph('Sem mensagem de aviso')) +
        (d.ai_wait_on !== false && canUse('ai_agent') ? note(`${icon('sparkle', 'mini')} sem resposta da equipe em ${unitLabel(d.ai_wait_amount ?? 5, d.ai_wait_unit || 'm')}, a Zayed AI avisa e tira as dúvidas`) : '');
    case 'message':
      return d.text ? esc(d.text) : ph('Mensagem vazia');
    case 'media': {
      const m = refs.media.find((x) => x.id === d.media_id);
      if (!m) return ph(d.missing ? 'Arquivo não veio na importação: escolha outro' : d.hint ? `Escolha o arquivo: ${esc(d.hint)}` : 'Escolha um arquivo');
      return `${icon('paperclip', 'mini')} ${esc(m.original_name)}${d.as_voice ? note('enviado como gravação de voz') : d.caption ? `\n${esc(d.caption)}` : ''}`;
    }
    case 'tts': {
      const v = (refs.voices || []).find((x) => x.id === Number(d.voice_id));
      return `${icon('mic', 'mini')} ${v ? esc(v.name) : ph('Escolha uma voz')}\n${d.text ? esc(d.text) : ph('Texto do áudio')}`;
    }
    case 'ai': {
      const t = Number(d.turns ?? 1);
      return `${icon('sparkle', 'mini')} ${(d.mode || 'wait') === 'wait' ? 'Espera o cliente responder' : 'Responde a última mensagem do cliente'}${note(t === 0 ? 'conversa até precisar de atendente' : t === 1 ? 'responde 1 vez e segue' : `responde até ${t} mensagens e segue`)}${d.instructions ? note(esc(d.instructions)) : ''}${d.remind_on ? note(remindNote(d)) : ''}`;
    }
    case 'question':
      return (d.text ? esc(d.text) : ph('Pergunta vazia')) + (d.variable ? note(`→ guarda em {{${esc(d.variable)}}}`) : '') +
        (hasTimeout(d) ? note(`espera até ${unitLabel(d.timeout_amount, d.timeout_unit)}`) : '') +
        (Number(d.buffer_seconds) > 0 ? note(`junta mensagens por ${Number(d.buffer_seconds)} s`) : '') + (d.remind_on ? note(remindNote(d)) : '');
    case 'options':
      return d.text ? esc(d.text) : ph('Texto do menu');
    case 'delay':
      if (d.mode === 'reply') return `Esperar até o cliente responder${hasTimeout(d) ? note(`no máximo ${unitLabel(d.timeout_amount, d.timeout_unit)}`) : ''}${d.remind_on ? note(remindNote(d)) : ''}`;
      if (Number(d.amount_max) > Number(d.amount || 0)) return `Esperar de ${Number(d.amount) || 0} a ${unitLabel(d.amount_max, d.unit)}${note('sorteado a cada envio')}`;
      return d.amount === undefined && d.seconds !== undefined ? `Esperar ${Number(d.seconds) || 0} segundos` : `Esperar ${unitLabel(d.amount, d.unit)}`;
    case 'condition': {
      const r = d.rule || 'equals';
      if (r === 'has_tag') return d.tags ? `Tem a etiqueta: ${esc(d.tags)}` : ph('Escolha as etiquetas');
      if (r === 'is_lead' || r === 'in_service') return RULES[r];
      if (!d.field) return ph('Escolha o campo');
      if (r === 'exists') return `{{${esc(d.field)}}} está preenchido`;
      if (r === 'between') return `{{${esc(d.field)}}} entre ${esc(d.value || '?')} e ${esc(d.value2 || '?')}`;
      return `{{${esc(d.field)}}} ${r === 'contains' ? 'contém' : '='} "${esc(d.value || '')}"`;
    }
    case 'action': {
      const k = d.kind || 'add_tags';
      if (k === 'add_tags' || k === 'remove_tags') return `${ACTIONS[k]}: ${d.tags ? esc(d.tags) : ph('nenhuma')}`;
      if (k === 'set_variable') return d.variable ? `{{${esc(d.variable)}}} = ${esc(d.value || '')}` : ph('Escolha a variável');
      return ACTIONS[k];
    }
    case 'goto': {
      const f = refs.flows.find((x) => x.id === Number(d.flow_id));
      return f ? `→ ${esc(f.name)}` : ph('Escolha o fluxo de destino');
    }
    case 'webhook':
      return d.url ? `${d.method === 'GET' ? 'GET' : 'POST'} ${esc(d.url)}${d.save_as ? note(`resposta em {{${esc(d.save_as)}}}`) : ''}` : ph('Informe a URL');
    default:
      return '';
  }
}

const DEFAULT_DATA = {
  message: () => ({ text: '' }),
  media: () => ({ media_id: null, caption: '', as_voice: false }),
  tts: () => ({ voice_id: null, text: '' }),
  ai: () => ({ mode: 'wait', turns: 1, instructions: '', timeout_amount: 0, timeout_unit: 'm' }),
  question: () => ({ text: '', variable: '', timeout_amount: 0, timeout_unit: 'm', buffer_seconds: 0 }),
  options: () => ({ text: '', variable: '', options: [{ id: uid('o'), label: 'Opção 1' }, { id: uid('o'), label: 'Opção 2' }], timeout_amount: 0, timeout_unit: 'm' }),
  delay: () => ({ amount: 3, unit: 's' }),
  condition: () => ({ rule: 'equals', field: '', value: '', value2: '', tags: '' }),
  action: () => ({ kind: 'add_tags', tags: '', variable: '', value: '' }),
  goto: () => ({ flow_id: null }),
  webhook: () => ({ method: 'POST', url: '', body: '', save_as: '', response_path: '' }),
  handoff: () => ({ text: 'Vou te transferir para um atendente. Só um instante!', ai_wait_on: true, ai_wait_amount: 5, ai_wait_unit: 'm' }),
};

export default {
  mount(root, params, ctx) {
    let numbers = []; // números de WhatsApp (o Início pode responder só em um)
    let panel = null;
    api('/connections').then((r) => {
      numbers = r.connections || [];
      const el = root.querySelector('#numLabel');
      if (el) el.textContent = numLabel();
      instWarn();
    }).catch(() => {});
    const flowId = Number(params[0]);
    let flow = null;
    let graph = { nodes: [], edges: [] };
    let view = { x: 40, y: 40, scale: 1 };
    let selected = null; // { kind: 'node' | 'edge', id }
    let saveTimer = null;
    let saving = Promise.resolve();
    let dirty = false;
    let simOpen = false;
    let simMessages = [];
    const cleanups = [];

    root.innerHTML = '<div class="loading">Carregando automação…</div>';

    const on = (target, ev, fn, opts) => {
      target.addEventListener(ev, fn, opts);
      cleanups.push(() => target.removeEventListener(ev, fn, opts));
    };

    function numLabel() {
      const cid = Number(startOf()?.data?.connection_id) || 0;
      const n = numbers.find((x) => x.id === cid);
      if (!cid || !n) return 'Todos os números';
      const d = String(n.phone || '').replace(/\D/g, '').slice(-4);
      return d ? `(${d}) ${n.name.toUpperCase()} - ${d}` : n.name;
    }
    // Aviso no topo do editor quando o número do fluxo (ou nenhum número da conta) está conectado.
    function instWarn() {
      const box = root.querySelector('#instWarn');
      if (!box) return;
      const cid = Number(startOf()?.data?.connection_id) || 0;
      const n = numbers.find((x) => x.id === cid);
      const off = cid && n ? n.status !== 'connected' : !numbers.some((x) => x.status === 'connected');
      box.hidden = !off || startOf()?.data?.trigger === 'manual' && !cid;
    }
    const startOf = () => graph?.nodes.find((n) => n.type === 'start');

    function layout() {
      root.innerHTML = `
        <div class="auto-layout in-editor">
          <aside class="flows-panel" id="fpanel"></aside>
          <div class="page page-full">
          <div class="editor">
            <div class="editor-top">
              <a class="btn btn-icon ed-back" href="/app/automacoes" data-link title="Voltar">${icon('arrowLeft')}</a>
              <input class="name-input" id="name" value="${esc(flow.name)}" maxlength="80" aria-label="Nome da automação" />
              <div class="spacer"></div>
              <span class="pop-wrap"><button class="num-pill" id="numPill" title="Em qual número este fluxo responde">${icon('whatsapp')}<span id="numLabel">${esc(numLabel())}</span>${icon('chevDown')}</button></span>
              <div class="spacer"></div>
              <span class="small muted" id="saveState">salvo</span>
              <span class="pop-wrap"><button class="btn btn-sm btn-icon" id="moreBtn" title="Mais opções">${icon('more')}</button></span>
              <div class="sep"></div>
              <button class="btn btn-sm" id="reportBtn" title="Dúvidas e objeções dos clientes, segundo a leitura da IA: use para montar um fluxo mais assertivo">${icon('sparkle')}<span class="hide-narrow">Dúvidas e objeções</span></button>
              <button class="btn btn-sm" id="testBtn">${icon('flask')} Testar</button>
              <span class="status-pill ${flow.active ? 'on' : ''}" id="statusPill"><span class="dot"></span><span>${flow.active ? 'Ativo' : 'Rascunho'}</span></span>
              <button class="btn btn-sm btn-activate ${flow.active ? 'is-on' : ''}" id="activeBtn">${flow.active ? 'Pausar' : 'Ativar'}</button>
            </div>
            <div class="inst-warn" id="instWarn" hidden>${icon('alert')}<span>Esta instância não está conectada. Conecte um número para ativar este fluxo. Você pode continuar editando, mas ele não vai funcionar enquanto o número estiver desconectado.</span><a class="btn btn-sm" href="/app/configuracoes/conexoes" data-link>Conectar número</a></div>
            <div class="editor-body" id="body">
              <div class="canvas-wrap" id="wrap">
                <div class="palette" id="palette">
                  <button class="pal-collapse" id="palToggle" title="Recolher blocos">${icon('chevLeft')}</button>
                  ${PALETTE.map(([title, types]) => `
                    <div class="pal-title">${title}</div>
                    ${types.map((t) => `<button data-add="${t}" class="t-${t}" title="${esc(DEFS[t].desc)}"><span class="sw">${icon(DEFS[t].icon)}</span><span class="pl">${DEFS[t].label}</span></button>`).join('')}`).join('')}
                </div>
                <div class="canvas" id="canvas">
                  <svg class="edges" id="edges" width="8000" height="8000" style="left:-2000px;top:-2000px"><g transform="translate(2000,2000)"></g></svg>
                </div>
                <div class="zoom-ctl">
                  <button class="btn btn-sm btn-ghost btn-icon" id="zoomOut" title="Diminuir">${icon('minus')}</button>
                  <span id="zoomLevel">100%</span>
                  <button class="btn btn-sm btn-ghost btn-icon" id="zoomIn" title="Aumentar">${icon('plus')}</button>
                  <button class="btn btn-sm btn-ghost btn-icon" id="fit" title="Centralizar">${icon('target')}</button>
                </div>
              </div>
              <aside class="inspector" id="inspector"></aside>
              <aside class="sim" id="sim" hidden></aside>
            </div>
          </div>
          </div>
        </div>`;
    }

    const $ = (s) => root.querySelector(s);

    // ---------- desenho ----------
    function applyView() {
      $('#canvas').style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
      $('#zoomLevel').textContent = `${Math.round(view.scale * 100)}%`;
    }

    function nodeHtml(n) {
      const def = DEFS[n.type] || { label: n.type, icon: 'zap' };
      const outs = outputs(n);
      return `
        <div class="node-head"><span class="sw">${icon(def.icon)}</span><span class="title">${def.label}</span></div>
        ${n.type !== 'start' ? '<div class="port in" data-in></div>' : ''}
        <div class="node-body">${preview(n)}</div>
        ${outs.length ? `<div class="node-outs">${outs.map((o) => `
          <div class="node-out ${o.opt ? 'opt' : ''} ${o.cls || ''}">${o.opt ? `<span>${esc(o.label)}</span>` : `<span class="small">${esc(o.label)}</span>`}
            <div class="port out" data-handle="${esc(o.id)}"></div>
          </div>`).join('')}</div>` : '<div style="height:8px"></div>'}
        ${statsHtml(n)}`;
    }

    // Números dos últimos 30 dias em cada bloco: passagens, paradas (alertas) e erros.
    let nodeStats = {};
    function statsHtml(n) {
      const st = nodeStats[n.id] || { visits: 0, stopped: 0, errors: 0 };
      return `<div class="node-stats" title="Últimos 30 dias">
        <div><b>${st.visits}</b><span class="ok">Passagens</span></div>
        <div><b>${st.stopped}</b><span class="warn">Alertas</span></div>
        <div><b>${st.errors}</b><span class="bad">Erros</span></div></div>`;
    }
    function loadStats() {
      const d = new Date();
      const iso = (x) => new Date(x.getTime() - x.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
      const from = iso(new Date(d.getTime() - 29 * 86400000));
      api(`/metrics/flows/${flow.id}?from=${from}&to=${iso(d)}&tz=${d.getTimezoneOffset()}`)
        .then((r) => {
          nodeStats = Object.fromEntries(r.nodes.map((x) => [x.id, x]));
          graph.nodes.forEach((n) => {
            const el = root.querySelector(`.node[data-node="${n.id}"] .node-stats`);
            if (el) el.outerHTML = statsHtml(n);
          });
        })
        .catch(() => {});
    }

    function renderNodes() {
      const canvas = $('#canvas');
      canvas.querySelectorAll('.node').forEach((el) => el.remove());
      for (const n of graph.nodes) {
        const el = document.createElement('div');
        el.className = `node t-${n.type} ${selected?.kind === 'node' && selected.id === n.id ? 'selected' : ''}`;
        el.dataset.node = n.id;
        el.style.left = `${n.x}px`;
        el.style.top = `${n.y}px`;
        el.innerHTML = nodeHtml(n);
        canvas.append(el);
      }
      renderEdges();
    }

    function refreshNode(n) {
      // Saídas que deixaram de existir (ex.: tirou o tempo limite) perdem as ligações.
      const handles = outputs(n).map((o) => o.id);
      graph.edges = graph.edges.filter((e) => e.source !== n.id || handles.includes(e.sourceHandle || 'out'));
      const el = $(`.node[data-node="${n.id}"]`);
      if (el) el.innerHTML = nodeHtml(n);
      renderEdges();
    }

    function portCenter(nodeId, handle, dir) {
      const canvas = $('#canvas');
      const sel = dir === 'in' ? `.node[data-node="${nodeId}"] .port.in` : `.node[data-node="${nodeId}"] .port.out[data-handle="${CSS.escape(handle)}"]`;
      const el = canvas.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const c = canvas.getBoundingClientRect();
      return { x: (r.left + r.width / 2 - c.left) / view.scale, y: (r.top + r.height / 2 - c.top) / view.scale };
    }

    function curve(a, b) {
      const dx = Math.max(60, Math.abs(b.x - a.x) / 2);
      return `M ${a.x} ${a.y} C ${a.x + dx} ${a.y}, ${b.x - dx} ${b.y}, ${b.x} ${b.y}`;
    }

    /** Blocos que o fluxo nunca alcança saindo do Início (sem ligação chegando, ou só de outros blocos soltos). */
    function looseNodes() {
      const seen = new Set(graph.nodes.filter((n) => n.type === 'start').map((n) => n.id));
      const todo = [...seen];
      while (todo.length) {
        const id = todo.pop();
        for (const e of graph.edges) if (e.source === id && !seen.has(e.target)) { seen.add(e.target); todo.push(e.target); }
      }
      return new Set(graph.nodes.filter((n) => !seen.has(n.id)).map((n) => n.id));
    }

    function renderEdges(draft) {
      const g = $('#edges g');
      // Bolinha de entrada com ligação: dá para puxar e levar a ligação para outro bloco.
      const linked = new Set(graph.edges.map((e) => e.target));
      // Bloco que não é alcançado a partir do Início nunca roda: fica marcado como solto.
      const loose = looseNodes();
      root.querySelectorAll('.node[data-node]').forEach((el) => {
        const off = loose.has(el.dataset.node);
        el.classList.toggle('loose', off);
        el.title = off ? 'Bloco solto: nenhuma ligação chega até ele a partir do Início, então ele nunca roda.' : '';
      });
      root.querySelectorAll('.node[data-node] .port.in').forEach((p) => {
        const id = p.closest('.node').dataset.node;
        p.classList.toggle('linked', linked.has(id));
        p.title = linked.has(id) ? 'Arraste para levar esta ligação a outro bloco (solte no vazio para tirar)' : '';
      });
      const paths = graph.edges.map((e) => {
        const a = portCenter(e.source, e.sourceHandle || 'out', 'out');
        const b = portCenter(e.target, null, 'in');
        if (!a || !b) return '';
        const sel = selected?.kind === 'edge' && selected.id === e.id ? 'selected' : '';
        return `<path d="${curve(a, b)}" data-edge="${esc(e.id)}" class="${sel}"><title>Clique para selecionar · Delete remove</title></path>`;
      });
      if (draft) paths.push(`<path class="draft" d="${curve(draft.a, draft.b)}"></path>`);
      g.innerHTML = paths.join('');
    }

    // ---------- painel lateral ----------
    function knownVars() {
      const vars = new Set(BASE_VARS);
      for (const n of graph.nodes) {
        const d = n.data || {};
        if (d.variable) vars.add(d.variable);
        if (n.type === 'webhook' && d.save_as) vars.add(d.save_as);
      }
      return [...vars];
    }

    function varChips(target = 'text') {
      return `<div class="var-chips" data-target="${target}">${knownVars().map((v) => `<button type="button" data-var="${esc(v)}">{{${esc(v)}}}</button>`).join('')}</div>`;
    }

    const opt = (value, label, current) => `<option value="${esc(value)}" ${String(current) === String(value) ? 'selected' : ''}>${esc(label)}</option>`;
    const unitSelect = (field, current) => `<select class="select" data-f="${field}">${Object.entries(UNITS).map(([k, v]) => opt(k, v, current || 's')).join('')}</select>`;
    const field = (label, inner, hint = '') => `<div class="field"><label>${label}</label>${inner}${hint ? `<span class="hint">${hint}</span>` : ''}</div>`;
    const timeoutFields = (d) => field(
      'Tempo máximo esperando a resposta',
      `<div class="row-2"><input class="input" type="number" min="0" data-f="timeout_amount" data-rerender value="${Number(d.timeout_amount) || 0}" />${unitSelect('timeout_unit', d.timeout_unit || 'm')}</div>`,
      '0 = espera para sempre. Com tempo, aparece a saída "Sem resposta no tempo".'
    );
    // Lembrete: se o cliente não responder no tempo, manda uma mensagem (e continua esperando).
    const remindFields = (d) => `
      <label class="check-row"><input type="checkbox" data-f="remind_on" data-rerender ${d.remind_on ? 'checked' : ''} /> Mandar um lembrete se o cliente não responder</label>
      ${d.remind_on ? `
        ${field('Mandar o lembrete depois de', `<div class="row-2"><input class="input" type="number" min="1" data-f="remind_amount" data-rerender value="${Number(d.remind_amount ?? 5)}" />${unitSelect('remind_unit', d.remind_unit || 'm')}</div>`)}
        ${field('Texto do lembrete', `<textarea class="textarea" data-f="remind_text" rows="3" maxlength="1000">${esc(d.remind_text ?? REMIND_TEXT)}</textarea>${varChips('remind_text')}`, 'Depois do lembrete, continua esperando a resposta até o tempo máximo.')}` : ''}`;

    function mediaPicker(n) {
      const d = n.data;
      const current = refs.media.find((m) => m.id === d.media_id);
      const isAudio = current?.mime.startsWith('audio/');
      return `
        ${field('Arquivo', `
          <select class="select" data-f="media_id" data-num data-rerender>
            <option value="">Escolha da biblioteca…</option>
            ${refs.media.map((m) => opt(m.id, `${m.original_name} (${Math.max(1, Math.round(m.size / 1024))} KB)`, d.media_id)).join('')}
          </select>
          <label class="btn btn-sm upload-btn">${icon('upload')} Enviar arquivo do computador
            <input type="file" id="upload" hidden accept="image/*,video/*,audio/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.zip" />
          </label>`, 'Até 16 MB: imagem, vídeo, áudio, PDF ou documento.')}
        ${!current || isAudio ? recBlock() : ''}
        ${current?.mime.startsWith('image/') ? `<img class="media-thumb" src="${apiUrl(`/api/media/${current.id}/file?token=${encodeURIComponent(auth.token)}`)}" alt="" />` : ''}
        ${isAudio ? `<div style="display:flex;align-items:center;gap:6px;margin:4px 0 10px"><audio controls preload="none" style="flex:1;min-width:0" src="${apiUrl(`/api/media/${current.id}/file?token=${encodeURIComponent(auth.token)}`)}"></audio>
          <button class="btn btn-ghost btn-icon btn-danger" id="delAudio" title="Excluir este áudio do bloco">${icon('x')}</button></div>` : ''}
        ${isAudio ? `<label class="check-row"><input type="checkbox" data-f="as_voice" data-rerender ${d.as_voice ? 'checked' : ''} /> Enviar como gravação de voz (aparece como áudio gravado na hora)</label>` : ''}
        ${!(isAudio && d.as_voice) ? field('Legenda (opcional)', `<textarea class="textarea" data-f="caption" rows="3" placeholder="Texto que vai junto do arquivo">${esc(d.caption || '')}</textarea>${varChips('caption')}`) : ''}`;
    }

    function nodeFields(n) {
      const d = n.data;
      switch (n.type) {
        case 'start': {
          const t = d.trigger || 'keyword';
          return `
            ${field('Começa quando', `<select class="select" data-f="trigger" data-rerender>${Object.entries(TRIGGERS).map(([k, v]) => opt(k, v, t)).join('')}</select>`)}
            ${t === 'keyword' ? `
              ${field('Palavras-chave', `<textarea class="textarea" data-f="keywords" placeholder="oi, olá, quero saber mais">${esc(d.keywords || '')}</textarea>`, 'Separe por vírgula. Maiúsculas e acentos não importam.')}
              ${field('Quando disparar', `<select class="select" data-f="match">${opt('contains', 'A mensagem contém a palavra', d.match || 'contains')}${opt('exact', 'A mensagem é exatamente a palavra', d.match)}</select>`)}
              <label class="info-row" style="cursor:pointer"><div><div style="font-weight:600">Fluxo padrão</div><div class="small muted">Responde quando nenhuma palavra-chave combinar</div></div>
                <span class="switch"><input type="checkbox" id="isDefault" ${flow.is_default ? 'checked' : ''} /><span></span></span></label>` : ''}
            ${t === 'new_contact' ? '<p class="hint">Roda uma única vez por pessoa, na primeira mensagem que ela mandar. Tem prioridade sobre as palavras-chave.</p>' : ''}
            ${t === 'manual' ? '<p class="hint">Não responde sozinho. Dispare pela tela de Contatos (botão de raio) para quem você escolher.</p>' : ''}
            ${numbers.length > 1 && t !== 'manual' ? field('Responder no número', `<select class="select" data-f="connection_id" data-num><option value="0">Todos os números</option>${numbers.map((c) => `<option value="${c.id}" ${Number(d.connection_id) === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>`, 'Escolha um número para este fluxo só responder as conversas que chegarem nele.') : ''}`;
        }
        case 'handoff': {
          const on = d.ai_wait_on !== false;
          const warn = `${field('Mensagem de aviso (opcional)', `<textarea class="textarea" data-f="text" rows="5" placeholder="Digite o texto…">${esc(d.text || '')}</textarea>${varChips()}`)}`;
          if (!canUse('ai_agent')) return `${warn}<p class="hint">${icon('lock', 'mini')} Com o plano Plus ou acima, a Zayed AI também pode avisar o cliente e tirar as dúvidas dele enquanto a equipe não responde.</p>`;
          return `${warn}
            <label class="check-row"><input type="checkbox" data-f="ai_wait_on" data-rerender ${on ? 'checked' : ''} /> Se ninguém da equipe responder, a Zayed AI avisa o cliente e tira as dúvidas dele</label>
            ${on ? `
              ${field('Esperar a equipe por', `<div class="row-2"><input class="input" type="number" min="1" data-f="ai_wait_amount" data-rerender value="${Number(d.ai_wait_amount ?? 5)}" />${unitSelect('ai_wait_unit', d.ai_wait_unit || 'm')}</div>`)}
              ${field('Mensagem da Zayed AI', `<textarea class="textarea" data-f="ai_wait_text" rows="4" maxlength="1000">${esc(d.ai_wait_text ?? HANDOFF_AI_TEXT)}</textarea>${varChips('ai_wait_text')}`,
                'Depois disso, a IA responde as mensagens do cliente com o que aprendeu, até alguém da equipe assumir ou responder a conversa. Usa 1 crédito da IA por resposta. Precisa que a IA já tenha lido as conversas do número (Atendente IA).')}` : ''}`;
        }
        case 'message':
          return field('Mensagem', `<textarea class="textarea" data-f="text" rows="5" placeholder="Digite o texto…">${esc(d.text || '')}</textarea>${varChips()}`);
        case 'media':
          return mediaPicker(n);
        case 'tts': {
          const vs = refs.voices || [];
          const rec1 = `${field('Gravar sua voz', recBlock(), 'Grave pelo microfone do notebook ou do celular. O áudio chega no WhatsApp como gravação de voz.')}
            <div class="muted small" style="margin:14px 0 8px;font-weight:600">Ou use uma voz clonada</div>`;
          if (!vs.length) return `${rec1}<div class="notice">${icon('mic')}<span>Nenhuma voz clonada ainda. Clone uma em <a href="/app/configuracoes/vozes" data-link>Configurações › Agentes de voz</a> para transformar texto em áudio.</span></div>`;
          return `${rec1}
            ${field('Voz', `<select class="select" data-f="voice_id" data-num data-rerender><option value="">Escolha…</option>${vs.map((v) => opt(v.id, v.name, d.voice_id)).join('')}</select>`)}
            ${field('Texto do áudio', `<textarea class="textarea" data-f="text" rows="5" maxlength="5000" placeholder="Oi {{primeiro_nome}}! Aqui é a Clara…">${esc(d.text || '')}</textarea>${varChips()}`, 'O áudio é gerado na ElevenLabs a cada texto diferente (usa créditos da sua conta lá). Textos iguais reaproveitam o áudio.')}`;
        }
        case 'ai':
          return `
            <div class="notice" style="margin-bottom:12px">${icon('sparkle')}<span>Ela usa o que aprendeu em <a href="/app/ia" data-link>Atendente IA</a> e gasta 1 crédito da IA por resposta. Quando não souber ou o cliente pedir uma pessoa, segue por "Precisa de atendente" e a dúvida vai para a aba Dúvidas.</span></div>
            ${field('Qual mensagem ela responde', `<select class="select" data-f="mode" data-rerender>${opt('wait', 'A próxima mensagem do cliente (espera ele escrever)', d.mode || 'wait')}${opt('last', 'A última mensagem que o cliente mandou', d.mode)}</select>`, 'Use "a última" logo depois de um bloco Pergunta ou Menu.')}
            ${field('Quantas mensagens do cliente ela responde', `<input class="input" type="number" min="0" max="50" data-f="turns" data-rerender value="${Number(d.turns ?? 1)}" />`, '1 = responde uma vez e segue para o próximo bloco. 0 = continua conversando até precisar de atendente.')}
            ${field('Orientação para este momento (opcional)', `<textarea class="textarea" data-f="instructions" rows="3" maxlength="1000" placeholder="Ex.: quebre a objeção de preço mostrando o kit; convide para agendar.">${esc(d.instructions || '')}</textarea>`)}
            ${(d.mode || 'wait') === 'wait' || Number(d.turns ?? 1) !== 1 ? timeoutFields(d) + remindFields(d) : ''}`;
        case 'question':
          return `
            ${field('Pergunta', `<textarea class="textarea" data-f="text" placeholder="Qual é o seu nome?">${esc(d.text || '')}</textarea>${varChips()}`)}
            ${field('Guardar resposta na variável', `<input class="input" data-f="variable" list="varList" value="${esc(d.variable || '')}" placeholder="ex.: cidade" />`, `Fica salva no contato. Use {{${esc(d.variable || 'variavel')}}} nas mensagens. Usar "nome" atualiza o nome do contato.`)}
            ${timeoutFields(d)}
            ${remindFields(d)}
            ${field('Juntar mensagens seguidas (segundos)', `<input class="input" type="number" min="0" max="600" data-f="buffer_seconds" value="${Number(d.buffer_seconds) || 0}" />`, 'Espera o cliente parar de digitar por esse tempo e junta tudo numa resposta só. 0 = usa a primeira mensagem.')}`;
        case 'options':
          return `
            ${field('Texto do menu', `<textarea class="textarea" data-f="text" placeholder="Como posso ajudar?">${esc(d.text || '')}</textarea>${varChips()}`)}
            <div class="field"><label>Opções</label>
              <div id="opts">${(d.options || []).map((o, i) => `
                <div class="opt-row"><textarea class="input" rows="1" data-opt="${esc(o.id)}" placeholder="Opção ${i + 1}">${esc(o.label)}</textarea>
                <button class="btn btn-ghost btn-icon btn-danger" data-delopt="${esc(o.id)}" title="Remover">${icon('x')}</button></div>`).join('')}
              </div>
              <button class="btn btn-sm" id="addOpt" ${(d.options || []).length >= 10 ? 'disabled' : ''}>${icon('plus')} Adicionar opção</button>
              <span class="hint">O cliente responde com o número ou o texto da opção.</span>
            </div>
            ${field('Guardar a escolha na variável (opcional)', `<input class="input" data-f="variable" list="varList" value="${esc(d.variable || '')}" placeholder="ex.: assunto" />`)}
            ${timeoutFields(d)}
            ${remindFields(d)}`;
        case 'delay':
          if (d.mode === 'reply') {
            return `${field('Esperar', `<select class="select" data-f="mode" data-rerender>${opt('time', 'Um tempo fixo', d.mode)}${opt('reply', 'Até o cliente responder', d.mode)}</select>`)}
              ${field('Tempo máximo esperando', `<div class="row-2"><input class="input" type="number" min="0" data-f="timeout_amount" data-rerender value="${Number(d.timeout_amount) || 0}" />${unitSelect('timeout_unit', d.timeout_unit || 'm')}</div>`, '0 = espera para sempre. Com tempo, aparece a saída "Não respondeu no tempo".')}
              ${remindFields(d)}`;
          }
          return field('Esperar', `<select class="select" data-f="mode" data-rerender>${opt('time', 'Um tempo fixo', d.mode || 'time')}${opt('reply', 'Até o cliente responder', d.mode)}</select>`) + field('Quanto tempo esperar', `<div class="row-2"><input class="input" type="number" min="0" data-f="amount" value="${Number(d.amount ?? d.seconds) || 0}" />${unitSelect('unit', d.unit || 's')}</div>`, 'Até 20 segundos a pausa é na hora. Mais que isso fica agendada, e o fluxo continua sozinho (até 30 dias).')
            + field('Até (opcional)', `<input class="input" type="number" min="0" data-f="amount_max" value="${Number(d.amount_max) || ''}" placeholder="ex.: 22" />`, 'Com um valor aqui, a pausa é sorteada entre os dois tempos a cada envio, como uma pessoa digitando.');
        case 'condition': {
          const r = d.rule || 'equals';
          const needsField = ['equals', 'contains', 'exists', 'between'].includes(r);
          return `
            ${field('Verificar se', `<select class="select" data-f="rule" data-rerender>${Object.entries(RULES).map(([k, v]) => opt(k, v, r)).join('')}</select>`)}
            ${needsField ? field('Campo', `<input class="input" data-f="field" list="varList" value="${esc(d.field || '')}" placeholder="ex.: cidade" />`, 'Uma variável do contato, como nome, telefone ou uma que o fluxo guardou.') : ''}
            ${r === 'equals' || r === 'contains' ? field('Valor', `<input class="input" data-f="value" value="${esc(d.value || '')}" placeholder="ex.: Salvador" />`, 'Maiúsculas e acentos não importam.') : ''}
            ${r === 'between' ? field('Entre', `<div class="row-2"><input class="input" data-f="value" value="${esc(d.value || '')}" placeholder="mínimo" /><input class="input" data-f="value2" value="${esc(d.value2 || '')}" placeholder="máximo" /></div>`) : ''}
            ${r === 'has_tag' ? field('Etiquetas', `<input class="input" data-f="tags" list="tagList" value="${esc(d.tags || '')}" placeholder="ex.: cliente, vip" />`, 'Separe por vírgula. Basta ter uma delas.') : ''}`;
        }
        case 'action': {
          const k = d.kind || 'add_tags';
          return `
            ${field('O que fazer', `<select class="select" data-f="kind" data-rerender>${Object.entries(ACTIONS).map(([key, v]) => opt(key, v, k)).join('')}</select>`)}
            ${k === 'add_tags' || k === 'remove_tags' ? field('Etiquetas', `<input class="input" data-f="tags" list="tagList" value="${esc(d.tags || '')}" placeholder="ex.: interessado, vip" />`, 'Separe por vírgula. Etiquetas novas são criadas sozinhas.') : ''}
            ${k === 'set_variable' ? `
              ${field('Variável', `<input class="input" data-f="variable" list="varList" value="${esc(d.variable || '')}" placeholder="ex.: etapa" />`)}
              ${field('Valor', `<input class="input" data-f="value" value="${esc(d.value || '')}" placeholder="ex.: proposta enviada" />${varChips('value')}`, 'Deixe vazio para apagar a variável.')}` : ''}
            ${k === 'clear_lead' ? '<p class="hint">Tira todas as etiquetas e variáveis deste contato e desmarca como lead. As mensagens continuam.</p>' : ''}
            ${k === 'start_service' ? '<p class="hint">A conversa aparece como "em atendimento". O robô continua respondendo; para pausar, use o bloco Chamar atendente.</p>' : ''}`;
        }
        case 'goto': {
          const others = refs.flows.filter((f) => f.id !== flow.id && !f.archived);
          return `
            ${field('Fluxo de destino', `<select class="select" data-f="flow_id" data-num data-rerender><option value="">Escolha…</option>${others.map((f) => opt(f.id, `${f.name}${f.active ? '' : ' (pausado)'}`, d.flow_id)).join('')}</select>`)}
            <p class="hint">A conversa continua do início do outro fluxo, mesmo que ele esteja pausado. As variáveis do contato continuam valendo.</p>`;
        }
        case 'webhook':
          return `
            ${field('Método', `<select class="select" data-f="method" data-rerender>${opt('POST', 'POST (envia dados)', d.method || 'POST')}${opt('GET', 'GET (só consulta)', d.method)}</select>`)}
            ${field('URL', `<input class="input" data-f="url" value="${esc(d.url || '')}" placeholder="https://seu-sistema.com/webhook" />`, 'Pode usar variáveis, ex.: ?telefone={{telefone}}')}
            ${(d.method || 'POST') === 'POST' ? field('Corpo em JSON (opcional)', `<textarea class="textarea mono" data-f="body" rows="5" placeholder='{"nome": "{{nome}}", "cidade": "{{cidade}}"}'>${esc(d.body || '')}</textarea>${varChips('body')}`, 'Vazio = envia nome, telefone, etiquetas e todas as variáveis do contato.') : ''}
            ${field('Guardar a resposta na variável (opcional)', `<input class="input" data-f="save_as" list="varList" value="${esc(d.save_as || '')}" placeholder="ex.: pedido" />`)}
            ${d.save_as ? field('Campo da resposta (opcional)', `<input class="input" data-f="response_path" value="${esc(d.response_path || '')}" placeholder="ex.: dados.status" />`, 'Se a resposta for JSON, pega só este campo. Vazio = guarda a resposta inteira.') : ''}
            <p class="hint">Espera até 10 segundos. Resposta 2xx segue por "Deu certo"; erro ou demora segue por "Falhou".</p>`;
        default:
          return '';
      }
    }

    // ---------- gravar áudio pelo microfone (bloco Áudio com voz / Arquivo ou áudio) ----------
    // O gravador fica num quadro fixo sobre o editor (não some ao clicar em outro bloco). Depois de parar,
    // dá para ouvir e escolher: adicionar ao fluxo, gravar de novo ou descartar.
    let rec = null; // { nodeId, phase: 'ready' | 'recording' | 'review' | 'saving', recorder, stream, chunks, started, timer, blob, url, mime, error }
    const recTime = () => {
      const t = Math.floor(((rec.ended || Date.now()) - rec.started) / 1000);
      return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
    };
    function recBlock() {
      if (rec) return `<div class="hint" style="margin-bottom:10px">${icon('mic')} Use o gravador aberto na parte de baixo do editor.</div>`;
      return `<button class="btn btn-block" id="recOpen" style="margin-bottom:10px">${icon('mic')} Gravar áudio pelo microfone</button>`;
    }
    function drawRec() {
      let box = $('#recPanel');
      if (!rec) return box?.remove();
      if (!box) {
        box = document.createElement('div');
        box.id = 'recPanel';
        box.className = 'rec-panel card';
        box.style.cssText = 'position:absolute;left:50%;bottom:16px;transform:translateX(-50%);z-index:8;padding:12px 14px;width:min(420px,calc(100% - 24px));box-shadow:0 10px 30px rgba(0,0,0,.45)';
        $('#wrap').append(box);
      }
      if (rec.phase === 'ready') {
        box.innerHTML = `<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap"><span style="font-weight:600">${icon('mic')} Gravar um áudio</span>
          <button class="btn btn-sm btn-primary" data-rec="start" style="margin-left:auto"><span class="rec-dot" style="animation:none"></span> Começar a gravar</button>
          <button class="btn btn-sm btn-ghost btn-icon" data-rec="discard" title="Fechar">${icon('x')}</button></div>
          <div class="muted small" style="margin-top:6px">Clique em Começar a gravar e fale. Na primeira vez, o navegador pede para usar o microfone: clique em Permitir.</div>`;
      } else if (rec.phase === 'recording') {
        box.innerHTML = `<div style="display:flex;align-items:center;gap:10px"><span class="rec-dot"></span><b id="recTime">${recTime()}</b><span class="muted small">Gravando…</span>
          <button class="btn btn-sm btn-primary" data-rec="stop" style="margin-left:auto">${icon('check')} Parar</button>
          <button class="btn btn-sm btn-ghost" data-rec="discard" title="Cancelar">${icon('x')}</button></div>`;
      } else {
        const saving = rec.phase === 'saving';
        box.innerHTML = `<div style="display:flex;align-items:center;gap:8px;margin-bottom:8px"><span class="small" style="font-weight:600">${icon('mic')} Áudio gravado (${recTime()}). Ouça antes de usar:</span>
            <button class="btn btn-sm btn-ghost btn-icon" data-rec="discard" title="Excluir este áudio" style="margin-left:auto" ${saving ? 'disabled' : ''}>${icon('x')}</button></div>
          <audio controls src="${rec.url}" style="width:100%;margin-bottom:10px"></audio>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn btn-sm btn-primary" data-rec="add" ${saving ? 'disabled' : ''}>${icon(saving ? 'hourglass' : 'plus')} ${saving ? 'Adicionando…' : 'Adicionar ao fluxo'}</button>
            <button class="btn btn-sm" data-rec="again" ${saving ? 'disabled' : ''}>${icon('mic')} Gravar de novo</button>
            <button class="btn btn-sm btn-ghost btn-danger" data-rec="discard" ${saving ? 'disabled' : ''} style="margin-left:auto">${icon('trash')} Excluir áudio</button>
          </div>
          ${saving ? '<div class="muted small" style="margin-top:8px">Enviando o áudio para a sua biblioteca…</div>' : ''}
          ${rec.error ? `<div class="alert" style="margin-top:8px">${esc(rec.error)} Clique em Adicionar ao fluxo para tentar de novo.</div>` : ''}`;
      }
      box.querySelectorAll('[data-rec]').forEach((btn) => (btn.onclick = (e) => {
        e.stopPropagation();
        const k = btn.dataset.rec;
        if (k === 'start') startRec({ id: rec.nodeId });
        else if (k === 'stop') stopRec();
        else if (k === 'discard') discardRec();
        else if (k === 'again') {
          const id = rec.nodeId;
          discardRec();
          startRec({ id });
        } else if (k === 'add') addRec();
      }));
    }
    /** Abre o gravador, parado: a gravação só começa no botão "Começar a gravar". */
    function openRec(n) {
      if (rec) return;
      rec = { nodeId: n?.id, phase: 'ready' };
      drawRec();
      renderInspector();
    }
    async function startRec(n) {
      if (rec && rec.phase !== 'ready') return;
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') return toast('Este navegador não grava áudio. Envie um arquivo de áudio.', 'error');
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch {
        return toast('Sem acesso ao microfone. Clique no cadeado ao lado do endereço do site, libere o microfone e tente de novo.', 'error');
      }
      const type = ['audio/ogg;codecs=opus', 'audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((t) => MediaRecorder.isTypeSupported(t));
      const recorder = new MediaRecorder(stream, type ? { mimeType: type } : {});
      const chunks = [];
      recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      recorder.start(250);
      rec = { nodeId: n?.id, phase: 'recording', recorder, stream, chunks, started: Date.now(), timer: setInterval(() => {
        const el = $('#recTime');
        if (el) el.textContent = recTime();
        if (Date.now() - rec.started >= 300000) stopRec(); // até 5 minutos
      }, 250) };
      drawRec();
      renderInspector();
    }
    function stopRec() {
      if (rec?.phase !== 'recording') return;
      const r = rec;
      clearInterval(r.timer);
      r.ended = Date.now();
      r.recorder.onstop = () => {
        r.stream.getTracks().forEach((t) => t.stop());
        if (rec !== r) return;
        if (r.ended - r.started < 800) {
          toast('Áudio curto demais.', 'error');
          return discardRec();
        }
        r.mime = (r.recorder.mimeType || 'audio/webm').split(';')[0];
        r.blob = new Blob(r.chunks, { type: r.mime });
        r.url = URL.createObjectURL(r.blob);
        r.phase = 'review';
        drawRec();
      };
      r.recorder.stop();
    }
    function discardRec() {
      if (!rec) return;
      const r = rec;
      rec = null;
      clearInterval(r.timer);
      if (r.recorder && r.recorder.state !== 'inactive') {
        r.recorder.onstop = () => r.stream.getTracks().forEach((t) => t.stop());
        r.recorder.stop();
      }
      if (r.url) URL.revokeObjectURL(r.url);
      drawRec();
      renderInspector();
    }
    async function addRec() {
      const r = rec;
      r.phase = 'saving';
      r.error = '';
      drawRec();
      const ext = r.mime.includes('ogg') ? 'ogg' : r.mime.includes('mp4') ? 'm4a' : 'webm';
      let m = null;
      try {
        m = await uploadMedia(r.blob, `audio-gravado-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.${ext}`, { quiet: true });
      } catch (err) {
        r.error = err.message;
      }
      if (rec !== r) return;
      if (!m) {
        r.phase = 'review';
        return drawRec();
      }
      // Usa o bloco de onde a gravação começou (se ainda existir); senão cria um bloco novo.
      let n = graph.nodes.find((x) => x.id === r.nodeId && ['tts', 'media'].includes(x.type));
      if (!n) {
        addNode('media');
        n = graph.nodes.at(-1);
      }
      // O áudio gravado vira um bloco "Arquivo ou áudio" enviado como gravação de voz.
      n.type = 'media';
      n.data = { media_id: m.id, caption: '', as_voice: true };
      rec = null;
      URL.revokeObjectURL(r.url);
      drawRec();
      renderNodes();
      select({ kind: 'node', id: n.id });
      changed();
      toast('Áudio adicionado ao fluxo. Ele vai como gravação de voz.');
    }
    /** Envia um arquivo para a biblioteca. Com quiet, não mostra avisos e devolve o erro (para o gravador mostrar). */
    async function uploadMedia(file, name, { quiet = false } = {}) {
      try {
        if (file.size > 16 * 1024 * 1024) throw new Error('Arquivo maior que 16 MB.');
        if (!quiet) toast('Enviando arquivo…');
        const ctl = new AbortController();
        const t = setTimeout(() => ctl.abort(), 90000);
        let res;
        try {
          res = await fetch(apiUrl(`/api/media?name=${encodeURIComponent(name)}`), {
            method: 'POST',
            headers: { Authorization: `Bearer ${auth.token}`, 'Content-Type': (file.type || 'application/octet-stream').split(';')[0] },
            body: file,
            signal: ctl.signal,
          });
        } catch (e) {
          throw new Error(e.name === 'AbortError' ? 'O envio demorou demais e foi cancelado.' : 'Sem conexão com o servidor.');
        } finally {
          clearTimeout(t);
        }
        const m = await res.json().catch(() => null);
        if (!res.ok || !m?.id) throw new Error(m?.error || `O servidor não aceitou o arquivo (erro ${res.status}).`);
        refs.media.unshift(m);
        return m;
      } catch (err) {
        if (quiet) throw err;
        toast(err.message, 'error');
        return null;
      }
    }

    function renderInspector() {
      const box = $('#inspector');
      if (selected?.kind === 'edge') {
        box.innerHTML = `
          <h3>${icon('flow')} Ligação</h3>
          <p class="desc">Liga a saída de um bloco ao próximo. Também dá para apagar com a tecla Delete.</p>
          <button class="btn btn-danger btn-block" id="delEdge">${icon('trash')} Remover ligação</button>`;
        $('#delEdge').onclick = () => deleteSelected();
        return;
      }
      const n = selected?.kind === 'node' && graph.nodes.find((x) => x.id === selected.id);
      if (!n) {
        box.innerHTML = `
          <h3>${icon('flow')} Como montar</h3>
          <p class="desc">Clique num bloco para editar. Arraste pela barra de título para mover.</p>
          <ol class="steps small">
            <li>Adicione blocos pela paleta à esquerda.</li>
            <li>Arraste da <b>bolinha verde</b> de saída até outro bloco para ligar.</li>
            <li>Para trocar uma ligação, arraste a <b>bolinha de entrada</b> (à esquerda do bloco) até outro bloco. Soltando no vazio, a ligação sai.</li>
            <li>Use <b>{{nome}}</b> nos textos para personalizar.</li>
            <li>Clique em <b>Testar</b> para conversar com o robô aqui mesmo.</li>
            <li>Ative a automação para ela responder no WhatsApp.</li>
          </ol>
          <p class="hint">Arraste o fundo para navegar e use a roda do mouse para dar zoom. Ctrl+S salva, Delete apaga o selecionado.</p>`;
        return;
      }

      const d = n.data;
      const def = DEFS[n.type] || { label: n.type, icon: 'zap', desc: '' };
      box.innerHTML = `
        <h3 class="t-${n.type}"><span class="sw" style="width:26px;height:26px;border-radius:7px;display:grid;place-items:center">${icon(def.icon)}</span> ${def.label}</h3>
        <p class="desc">${def.desc}</p>
        ${nodeFields(n)}
        <datalist id="varList">${knownVars().map((v) => `<option value="${esc(v)}">`).join('')}</datalist>
        <datalist id="tagList">${refs.tags.map((t) => `<option value="${esc(t.name)}">`).join('')}</datalist>
        ${n.type !== 'start' ? `<div class="insp-actions">
          <button class="btn btn-sm" id="dupNode">${icon('copy')} Duplicar</button>
          <button class="btn btn-sm btn-danger" id="delNode">${icon('trash')} Excluir bloco</button></div>` : ''}`;

      box.querySelectorAll('[data-f]').forEach((el) => {
        const apply = () => {
          const k = el.dataset.f;
          if (el.type === 'checkbox') d[k] = el.checked;
          else if (el.type === 'number' || el.dataset.num !== undefined) d[k] = el.value === '' ? null : Number(el.value);
          else d[k] = el.value;
          refreshNode(n);
          changed();
          if (n.type === 'start' && k === 'connection_id') numberChanged();
        };
        el.addEventListener(el.tagName === 'SELECT' || el.type === 'checkbox' ? 'change' : 'input', apply);
        if (el.dataset.rerender !== undefined) el.addEventListener('change', () => renderInspector());
      });
      box.querySelectorAll('[data-var]').forEach((b) =>
        b.addEventListener('click', () => {
          const target = b.closest('.var-chips').dataset.target;
          const ta = box.querySelector(`[data-f="${target}"]`);
          if (!ta) return;
          const pos = ta.selectionStart ?? ta.value.length;
          const ins = `{{${b.dataset.var}}}`;
          ta.value = ta.value.slice(0, pos) + ins + ta.value.slice(ta.selectionEnd ?? pos);
          ta.focus();
          ta.selectionStart = ta.selectionEnd = pos + ins.length;
          ta.dispatchEvent(new Event('input'));
        })
      );
      // Opções do menu: a caixa cresce com o texto, para nada ficar escondido.
      const grow = (el) => {
        el.style.height = 'auto';
        el.style.height = `${el.scrollHeight + 2}px`;
      };
      box.querySelectorAll('textarea[data-opt]').forEach((el) => {
        requestAnimationFrame(() => grow(el));
        el.addEventListener('input', () => grow(el));
        el.addEventListener('keydown', (e) => e.key === 'Enter' && e.preventDefault()); // opção é uma linha só
      });
      box.querySelectorAll('[data-opt]').forEach((el) =>
        el.addEventListener('input', () => {
          const o = d.options.find((x) => x.id === el.dataset.opt);
          if (o) o.label = el.value;
          refreshNode(n);
          changed();
        })
      );
      box.querySelectorAll('[data-delopt]').forEach((b) =>
        b.addEventListener('click', () => {
          d.options = d.options.filter((x) => x.id !== b.dataset.delopt);
          refreshNode(n);
          renderInspector();
          changed();
        })
      );
      $('#addOpt')?.addEventListener('click', () => {
        d.options = [...(d.options || []), { id: uid('o'), label: '' }];
        refreshNode(n);
        renderInspector();
        box.querySelector('#opts .opt-row:last-child textarea')?.focus();
        changed();
      });
      $('#upload')?.addEventListener('change', async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        const m = await uploadMedia(file, file.name);
        if (!m) return;
        d.media_id = m.id;
        delete d.missing;
        if (!m.mime.startsWith('audio/')) d.as_voice = false;
        refreshNode(n);
        renderInspector();
        changed();
        toast('Arquivo enviado.');
      });
      $('#recOpen')?.addEventListener('click', () => openRec(n));
      $('#delAudio')?.addEventListener('click', async () => {
        const m = refs.media.find((x) => x.id === d.media_id);
        if (!(await confirmDialog('Excluir áudio?', 'Tirar este áudio do bloco? Depois você pode gravar outro.'))) return;
        d.media_id = null;
        d.as_voice = false;
        // Áudio gravado aqui no editor e que nenhum outro bloco usa: apaga também da biblioteca.
        if (m && /^audio-gravado-/.test(m.original_name) && !graph.nodes.some((x) => x !== n && x.data?.media_id === m.id)) {
          api(`/media/${m.id}`, { method: 'DELETE' }).then(() => (refs.media = refs.media.filter((x) => x.id !== m.id))).catch(() => {});
        }
        refreshNode(n);
        renderInspector();
        changed();
      });
      $('#delNode')?.addEventListener('click', () => deleteSelected());
      $('#dupNode')?.addEventListener('click', () => {
        const copy = { id: uid('n'), type: n.type, x: n.x + 40, y: n.y + 40, data: JSON.parse(JSON.stringify(n.data)) };
        if (copy.type === 'options') copy.data.options = copy.data.options.map((o) => ({ ...o, id: uid('o') }));
        graph.nodes.push(copy);
        renderNodes();
        select({ kind: 'node', id: copy.id });
        changed();
      });
      $('#isDefault')?.addEventListener('change', async (e) => {
        try {
          await api(`/flows/${flow.id}`, { method: 'PUT', body: { is_default: e.target.checked } });
          flow.is_default = e.target.checked ? 1 : 0;
          toast(e.target.checked ? 'Agora é o fluxo padrão.' : 'Não é mais o fluxo padrão.');
        } catch (err) {
          e.target.checked = !e.target.checked;
          toast(err.message, 'error');
        }
      });
    }

    function select(sel) {
      selected = sel;
      root.querySelectorAll('.node.selected').forEach((el) => el.classList.remove('selected'));
      if (sel?.kind === 'node') $(`.node[data-node="${sel.id}"]`)?.classList.add('selected');
      renderEdges();
      renderInspector();
      $('#body').classList.toggle('show-panel', !!sel);
    }

    async function deleteSelected() {
      if (!selected) return;
      if (selected.kind === 'edge') {
        graph.edges = graph.edges.filter((e) => e.id !== selected.id);
      } else {
        const n = graph.nodes.find((x) => x.id === selected.id);
        if (!n || n.type === 'start') return;
        graph.nodes = graph.nodes.filter((x) => x.id !== n.id);
        graph.edges = graph.edges.filter((e) => e.source !== n.id && e.target !== n.id);
      }
      selected = null;
      renderNodes();
      renderInspector();
      changed();
    }

    function addNode(type) {
      const wrap = $('#wrap').getBoundingClientRect();
      const cx = (wrap.width / 2 - view.x) / view.scale - 125;
      const cy = (wrap.height / 2 - view.y) / view.scale - 60;
      const offset = (graph.nodes.length % 5) * 24;
      const data = DEFAULT_DATA[type]();
      // Procura um espaço livre perto do centro, para o bloco novo não cobrir outro.
      let x = Math.round(cx + offset);
      let y = Math.round(cy + offset);
      const overlaps = () => graph.nodes.some((o) => Math.abs(o.x - x) < 270 && Math.abs(o.y - y) < 150);
      for (let i = 0; i < 30 && overlaps(); i++) y += 60;
      const n = { id: uid('n'), type, x, y, data };
      graph.nodes.push(n);
      renderNodes();
      select({ kind: 'node', id: n.id });
      changed();
      if (type === 'tts') openRec(n); // "Áudio com voz": abre o gravador (a gravação começa no botão)
    }

    function fit() {
      if (!graph.nodes.length) return;
      const wrap = $('#wrap').getBoundingClientRect();
      const xs = graph.nodes.map((n) => n.x);
      const ys = graph.nodes.map((n) => n.y);
      const minX = Math.min(...xs), maxX = Math.max(...xs) + 250;
      const minY = Math.min(...ys), maxY = Math.max(...ys) + 160;
      const scale = Math.min(1.1, Math.max(0.35, Math.min((wrap.width - 260) / (maxX - minX), (wrap.height - 80) / (maxY - minY))));
      view = { scale, x: 230 + (wrap.width - 230 - (maxX - minX) * scale) / 2 - minX * scale, y: (wrap.height - (maxY - minY) * scale) / 2 - minY * scale };
      applyView();
      renderEdges();
    }

    function zoomAt(factor, cx, cy) {
      const s = Math.min(1.6, Math.max(0.3, view.scale * factor));
      view.x = cx - ((cx - view.x) * s) / view.scale;
      view.y = cy - ((cy - view.y) * s) / view.scale;
      view.scale = s;
      applyView();
      renderEdges();
    }

    // ---------- salvar ----------
    function setSaveState(text) {
      const el = $('#saveState');
      if (el) el.textContent = text;
    }

    // Trocou o número do fluxo (no topo ou no bloco Início): mostra na hora, salva já e atualiza a lista.
    function numberChanged() {
      $('#numLabel').textContent = numLabel();
      instWarn();
      save().then(() => panel?.reload());
    }

    function changed() {
      dirty = true;
      setSaveState('Alterações não salvas');
      clearTimeout(saveTimer);
      saveTimer = setTimeout(save, 1200);
    }

    function save() {
      clearTimeout(saveTimer);
      if (!dirty) return saving;
      dirty = false;
      setSaveState('Salvando…');
      const body = { name: $('#name').value, graph };
      saving = saving
        .then(() => api(`/flows/${flow.id}`, { method: 'PUT', body }))
        .then((f) => {
          flow.name = f.name;
          if (!dirty) setSaveState('salvo');
        })
        .catch((err) => {
          dirty = true;
          setSaveState('Erro ao salvar');
          toast(err.message, 'error');
        });
      return saving;
    }

    // ---------- simulador ----------
    function renderSim() {
      const sim = $('#sim');
      sim.hidden = !simOpen;
      $('#body').classList.toggle('with-sim', simOpen);
      $('#testBtn').classList.toggle('btn-primary', simOpen);
      if (!simOpen) return requestAnimationFrame(() => renderEdges());
      sim.innerHTML = `
        <div class="sim-head">
          ${icon('flask')}<span class="t">Testar automação</span>
          <button class="btn btn-sm btn-ghost" id="simReset" title="Recomeçar">${icon('refresh')}</button>
          <button class="btn btn-sm btn-ghost btn-icon" id="simClose" title="Fechar">${icon('x')}</button>
        </div>
        <div class="messages" id="simMsgs"></div>
        <form class="composer" id="simForm">
          <input class="input" id="simText" placeholder="Escreva como se fosse o cliente…" autocomplete="off" />
          <button class="btn btn-primary btn-icon" type="submit" aria-label="Enviar">${icon('send')}</button>
        </form>`;
      drawSimMessages();
      $('#simClose').onclick = () => {
        simOpen = false;
        renderSim();
      };
      $('#simReset').onclick = async () => {
        await api('/simulator/reset', { method: 'POST' });
        simMessages = [];
        drawSimMessages();
        $('#simText').focus();
      };
      $('#simForm').onsubmit = async (e) => {
        e.preventDefault();
        const text = $('#simText').value.trim();
        if (!text) return;
        $('#simText').value = '';
        await save();
        try {
          await api('/simulator/message', { method: 'POST', body: { text, flow_id: flow.id } });
        } catch (err) {
          toast(err.message, 'error');
        }
      };
      $('#simText').focus();
      requestAnimationFrame(() => renderEdges());
    }

    function drawSimMessages() {
      const box = $('#simMsgs');
      if (!box) return;
      box.innerHTML = simMessages.length
        ? simMessages.map((m) => `<div class="msg ${m.direction === 'in' ? 'out' : 'in'}">${esc(m.body)}<div class="info">${clock(m.created_at)}</div></div>`).join('')
        : `<div class="empty small"><div>Mande qualquer mensagem: neste teste ela inicia <b>este</b> fluxo, mesmo pausado.<br/><br/>Você faz o papel do cliente (balões verdes).</div></div>`;
      box.scrollTop = box.scrollHeight;
    }

    // ---------- interação no quadro ----------
    function bindCanvas() {
      const wrap = $('#wrap');
      let drag = null; // { type: 'pan' | 'node' | 'link', ... }

      const toCanvas = (e) => {
        const r = wrap.getBoundingClientRect();
        return { x: (e.clientX - r.left - view.x) / view.scale, y: (e.clientY - r.top - view.y) / view.scale };
      };

      on(wrap, 'mousedown', (e) => {
        if (e.button !== 0 || e.target.closest('.palette, .zoom-ctl, .rec-panel')) return;
        const port = e.target.closest('.port.out');
        const nodeEl = e.target.closest('.node');
        const edgeEl = e.target.closest('path[data-edge]');

        if (port) {
          const nodeId = port.closest('.node').dataset.node;
          drag = { type: 'link', source: nodeId, handle: port.dataset.handle, a: portCenter(nodeId, port.dataset.handle, 'out') };
          e.preventDefault();
          return;
        }
        // Bolinha de entrada ligada: puxa a ponta da ligação para levar a outro bloco (ou soltar no vazio para tirar).
        const inPort = e.target.closest('.port.in');
        if (inPort) {
          const nodeId = inPort.closest('.node').dataset.node;
          const ins = graph.edges.filter((x) => x.target === nodeId);
          if (ins.length) {
            const edge = (selected?.kind === 'edge' && ins.find((x) => x.id === selected.id)) || ins.at(-1);
            graph.edges = graph.edges.filter((x) => x !== edge);
            if (selected?.kind === 'edge' && selected.id === edge.id) select(null);
            const handle = edge.sourceHandle || 'out';
            drag = { type: 'link', source: edge.source, handle, a: portCenter(edge.source, handle, 'out'), old: edge };
            renderEdges({ a: drag.a, b: toCanvas(e) });
            e.preventDefault();
            return;
          }
        }
        if (edgeEl) {
          select({ kind: 'edge', id: edgeEl.dataset.edge });
          return;
        }
        if (nodeEl) {
          const n = graph.nodes.find((x) => x.id === nodeEl.dataset.node);
          if (selected?.kind !== 'node' || selected.id !== n.id) select({ kind: 'node', id: n.id });
          if (e.target.closest('.node-head')) {
            const p = toCanvas(e);
            drag = { type: 'node', node: n, el: nodeEl, dx: p.x - n.x, dy: p.y - n.y, moved: false };
            e.preventDefault();
          }
          return;
        }
        drag = { type: 'pan', sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y, moved: false };
        wrap.classList.add('panning');
      });

      on(window, 'mousemove', (e) => {
        if (!drag) return;
        if (drag.type === 'pan') {
          view.x = drag.vx + e.clientX - drag.sx;
          view.y = drag.vy + e.clientY - drag.sy;
          drag.moved = drag.moved || Math.abs(e.clientX - drag.sx) + Math.abs(e.clientY - drag.sy) > 3;
          applyView();
        } else if (drag.type === 'node') {
          const p = toCanvas(e);
          drag.node.x = Math.round(p.x - drag.dx);
          drag.node.y = Math.round(p.y - drag.dy);
          drag.el.style.left = `${drag.node.x}px`;
          drag.el.style.top = `${drag.node.y}px`;
          drag.moved = true;
          renderEdges();
        } else if (drag.type === 'link') {
          root.querySelectorAll('.port.in.target').forEach((p) => p.classList.remove('target'));
          const over = document.elementFromPoint(e.clientX, e.clientY)?.closest('.node');
          if (over && over.dataset.node !== drag.source) over.querySelector('.port.in')?.classList.add('target');
          renderEdges({ a: drag.a, b: toCanvas(e) });
        }
      });

      on(window, 'mouseup', (e) => {
        if (!drag) return;
        const d = drag;
        drag = null;
        wrap.classList.remove('panning');
        if (d.type === 'pan' && !d.moved) select(null);
        if (d.type === 'node' && d.moved) changed();
        if (d.type === 'link') {
          root.querySelectorAll('.port.in.target').forEach((p) => p.classList.remove('target'));
          const over = document.elementFromPoint(e.clientX, e.clientY)?.closest('.node');
          const target = over && graph.nodes.find((n) => n.id === over.dataset.node);
          if (target && target.id !== d.source && target.type !== 'start') {
            // Cada saída leva a um único bloco: a ligação nova substitui a antiga.
            graph.edges = graph.edges.filter((x) => !(x.source === d.source && (x.sourceHandle || 'out') === d.handle));
            graph.edges.push({ id: uid('e'), source: d.source, sourceHandle: d.handle, target: target.id });
            changed();
          } else if (d.old) {
            if (target && target.id === d.source) graph.edges.push(d.old); // soltou no próprio bloco de origem: desfaz
            else changed(); // soltou no vazio: a ligação foi tirada
          }
          renderEdges();
        }
      });

      on(wrap, 'wheel', (e) => {
        e.preventDefault();
        const r = wrap.getBoundingClientRect();
        zoomAt(e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX - r.left, e.clientY - r.top);
      }, { passive: false });

      on(window, 'keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
          e.preventDefault();
          dirty = true;
          save().then(() => toast('Automação salva.'));
          return;
        }
        const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
        if (!typing && (e.key === 'Delete' || e.key === 'Backspace') && selected) {
          e.preventDefault();
          deleteSelected();
        }
        if (!typing && e.key === 'Escape') select(null);
      });

      on(window, 'beforeunload', (e) => {
        if (dirty) {
          e.preventDefault();
          e.returnValue = '';
        }
      });

      root.querySelectorAll('[data-add]').forEach((b) => {
        // Zayed AI só nos planos que incluem o Atendente com IA (o Essencial não inclui).
        const locked = b.dataset.add === 'ai' && !canUse('ai_agent');
        if (locked) { b.classList.add('locked'); b.title = 'Não está no seu plano. Disponível a partir do plano Plus.'; b.insertAdjacentHTML('beforeend', icon('lock', 'mini')); }
        b.addEventListener('click', () => (locked ? toast('O bloco Zayed AI não está no seu plano. Ele está disponível a partir do plano Plus.', 'error') : addNode(b.dataset.add)));
      });
      $('#zoomIn').onclick = () => { const r = wrap.getBoundingClientRect(); zoomAt(1.2, r.width / 2, r.height / 2); };
      $('#zoomOut').onclick = () => { const r = wrap.getBoundingClientRect(); zoomAt(1 / 1.2, r.width / 2, r.height / 2); };
      $('#fit').onclick = fit;
      $('#name').addEventListener('input', changed);
      $('#reportBtn').onclick = () => openAiReport(Number(startOf()?.data?.connection_id) || 0);
      $('#testBtn').onclick = async () => {
        simOpen = !simOpen;
        if (simOpen) {
          const data = await api('/simulator').catch(() => ({ messages: [] }));
          simMessages = data.messages;
        }
        renderSim();
      };
      const paintActive = () => {
        $('#statusPill').classList.toggle('on', !!flow.active);
        $('#statusPill').lastElementChild.textContent = flow.active ? 'Ativo' : 'Rascunho';
        $('#activeBtn').textContent = flow.active ? 'Pausar' : 'Ativar';
        $('#activeBtn').classList.toggle('is-on', !!flow.active);
      };
      $('#activeBtn').onclick = async () => {
        await save();
        try {
          const f = await api(`/flows/${flow.id}`, { method: 'PUT', body: { active: !flow.active } });
          flow.active = f.active;
          paintActive();
          panel?.reload();
          ctx.refreshAlerts?.();
          toast(f.active ? `Automação ativada: já responde no WhatsApp${f.is_default ? ' (é o fluxo padrão deste número)' : ''}.` : 'Automação pausada.');
          const n = looseNodes().size;
          if (f.active && n) toast(`Atenção: ${n === 1 ? '1 bloco está solto' : `${n} blocos estão soltos`} (marcados em laranja). Nenhuma ligação chega até ${n === 1 ? 'ele' : 'eles'}, então ${n === 1 ? 'não roda' : 'não rodam'}.`, 'error');
        } catch (err) {
          toast(err.message, 'error');
        }
      };
      on(window, 'zayed:flow', (e) => {
        if (e.detail?.id !== flow.id) return;
        api(`/flows/${flow.id}`).then((f) => {
          flow.active = f.active;
          paintActive();
        });
      });
      $('#palToggle').onclick = () => {
        const c = $('#palette').classList.toggle('closed');
        $('#palToggle').innerHTML = icon(c ? 'chevRight' : 'chevLeft');
        localStorage.setItem('zayed_pal_closed', c ? '1' : '0');
      };
      if (localStorage.getItem('zayed_pal_closed') === '1') $('#palToggle').click();

      const closePops = () => root.querySelectorAll('.ed-pop').forEach((x) => x.remove());
      on(document, 'click', (e) => {
        if (!e.target.closest('.ed-pop, #numPill, #moreBtn')) closePops();
      });
      $('#numPill').onclick = () => {
        const had = root.querySelector('.ed-pop.num');
        closePops();
        if (had) return;
        const cur = Number(startOf()?.data?.connection_id) || 0;
        const item = (id, name, sub, off) => `<button class="dd-item ${cur === id ? 'current' : ''}" data-num="${id}">${icon(id ? 'whatsapp' : 'globe')}<span>${esc(name)}${sub ? ` <span class="muted small">${esc(sub)}</span>` : ''}${off ? ' <span class="num-off">desconectado</span>' : ''}</span>${cur === id ? icon('check', 'ok') : ''}</button>`;
        $('#numPill').parentElement.insertAdjacentHTML('beforeend', `<div class="dropdown ed-pop num">
          ${item(0, 'Todos os números', '')}${numbers.map((n) => { const d = String(n.phone || '').replace(/\D/g, '').slice(-4); return item(n.id, d ? `(${d}) ${n.name}` : n.name, n.phone ? formatPhone(n.phone) : '', n.status !== 'connected'); }).join('')}
          ${startOf()?.data?.trigger === 'manual' ? '<p class="hint" style="padding:6px 10px;margin:0">Disparo manual: responde no número da conversa.</p>' : ''}</div>`);
        root.querySelector('.ed-pop.num').onclick = (e) => {
          const b = e.target.closest('[data-num]');
          if (!b) return;
          const st = startOf();
          st.data = { ...(st.data || {}), connection_id: Number(b.dataset.num) || 0 };
          closePops();
          refreshNode(st);
          if (selected?.kind === 'node' && selected.id === st.id) renderInspector();
          changed();
          numberChanged();
        };
      };
      $('#moreBtn').onclick = () => {
        const had = root.querySelector('.ed-pop.more');
        closePops();
        if (had) return;
        $('#moreBtn').parentElement.insertAdjacentHTML('beforeend', `<div class="dropdown ed-pop more">
          <button class="dd-item" data-m="save">${icon('save')}<span>Salvar agora</span></button>
          <button class="dd-item" data-m="duplicate">${icon('copy')}<span>Duplicar</span></button>
          <button class="dd-item" data-m="metrics">${icon('chart')}<span>Ver métricas</span></button>
          <div class="dd-sep"></div>
          <button class="dd-item danger" data-m="delete">${icon('trash')}<span>Excluir</span></button></div>`);
        root.querySelector('.ed-pop.more').onclick = async (e) => {
          const m = e.target.closest('[data-m]')?.dataset.m;
          if (!m) return;
          closePops();
          try {
            if (m === 'save') {
              dirty = true;
              await save();
              toast('Automação salva.');
            } else if (m === 'duplicate') {
              await save();
              const c = await api(`/flows/${flow.id}/duplicate`, { method: 'POST' });
              ctx.navigate(`/app/automacoes/${c.id}`);
            } else if (m === 'metrics') ctx.navigate(`/app/metricas/${flow.id}`);
            else if (m === 'delete') {
              if (!(await confirmDialog('Excluir automação?', `"${flow.name}" será apagada. Não dá para desfazer.`))) return;
              await api(`/flows/${flow.id}`, { method: 'DELETE' });
              dirty = false;
              ctx.navigate('/app/automacoes');
            }
          } catch (err) {
            toast(err.message, 'error');
          }
        };
      };
    }

    Promise.all([
      api(`/flows/${flowId}`),
      api('/flows').catch(() => []),
      api('/tags').catch(() => []),
      api('/media').catch(() => []),
      api('/voices').catch(() => ({ voices: [] })),
    ])
      .then(([f, flows, tags, media, vz]) => {
        Object.assign(refs, { flows, tags, media, voices: vz.voices || [] });
        flow = f;
        graph = f.graph;
        layout();
        instWarn();
        panel = mountPanel($('#fpanel'), { ctx, activeId: flow.id });
        applyView();
        renderNodes();
        renderInspector();
        bindCanvas();
        requestAnimationFrame(fit);
        loadStats();
      })
      .catch((e) => {
        root.innerHTML = `<div class="page"><div class="alert">${esc(e.message)}</div><a class="btn" href="/app/automacoes" data-link>Voltar</a></div>`;
      });

    return {
      onEvent(name, data) {
        if (name === 'message' && data.contact.is_test && simOpen) {
          if (!simMessages.some((m) => m.id === data.message.id)) simMessages.push(data.message);
          drawSimMessages();
        }
      },
      destroy() {
        if (rec) discardRec();
        if (dirty) save();
        cleanups.forEach((fn) => fn());
      },
    };
  },
};
