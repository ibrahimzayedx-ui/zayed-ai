// Conversas: chat ao vivo com o WhatsApp (texto, arquivos, voz, respostas prontas e atendimento).
import { api, auth, apiUrl, url, photoUrl } from '../api.js?v=202612281251';
import { icon, esc, initials, contactName, formatPhone, timeLabel, clock, dayLabel, toast, modal, tagChips, parseDate, numLabel } from '../ui.js?v=202612281251';
import { dispatchFlow } from '../dispatch.js?v=202612281251';
import { openSendPicker, sendReplyFlow, flowSteps, stepLabel } from '../sendPicker.js?v=202612281251';
import { openAiReport } from '../aiReport.js?v=202612281251';
import { canUse, FEATURE_LABEL } from '../plan.js?v=202612281251';

const TABS = [
  ['all', 'Todas'],
  ['mine', 'Minhas'],
  ['unread', 'Não lidas'],
  ['funnel', 'Voltou do funil'],
  ['waiting', 'Aguardando'],
  ['open', 'Em atendimento'],
  ['bot', 'Robô'],
];
// Etapa (painel "Filtrar"): em que ponto da automação o lead está.
const STAGES = [
  ['', 'Qualquer um'],
  ['running', 'No funil (automação rodando)'],
  ['done', 'Finalizadas (terminou o funil)'],
  ['back', 'Voltou depois do funil'],
  ['waiting', 'Aguardando atendente'],
  ['open', 'Em atendimento'],
];
const NO_FILTER = { stage: '', num: 0, flow: 0, from: '', to: '', tags: [], today: false, unread: false };
const PERIODS = [
  ['', 'Qualquer data'],
  ['1', 'Hoje'],
  ['7', 'Últimos 7 dias'],
  ['30', 'Últimos 30 dias'],
];
// Terminou o funil (automação concluída ou passada para a equipe) e mandou mensagem depois: é hora de fechar a venda.
const afterFunnel = (c) => !c.archived && !!c.funnel_done_at && !!c.last_in_at && c.last_in_at > c.funnel_done_at;
const EDIT_WINDOW_MS = 15 * 60 * 1000;
const NL = String.fromCharCode(10);

/** Situação da conversa: robô, robô pausado, aguardando atendente ou em atendimento. */
const parseTagList = (v) => String(v || '').split(',').map((t) => t.trim()).filter(Boolean);
const firstName = (c) => (contactName(c) || '').split(/\s+/)[0];

export function stageOf(c) {
  if (c.in_service && c.service_taken) return 'open';
  if (c.in_service) return 'waiting';
  if (c.bot_paused) return 'paused';
  return 'bot';
}
const STAGE_BADGE = {
  waiting: '<span class="badge badge-yellow">Aguardando</span>',
  open: '<span class="badge badge-blue">Em atendimento</span>',
  paused: '<span class="badge">Robô pausado</span>',
  bot: '',
};

// Foto de perfil do WhatsApp por cima das iniciais (se a foto falhar, ficam as iniciais).
const avatarImg = (c) => (c?.avatar ? `<img class="av-img" src="${apiUrl(`/api/contacts/${c.id}/avatar?v=${encodeURIComponent(c.avatar_at || '')}&token=${encodeURIComponent(auth.token || '')}`)}" alt="" loading="lazy" onerror="this.remove()" />` : '');
// Status do contato no WhatsApp: online, digitando, ou visto por último.
function presenceOf(c) {
  const at = parseDate(c?.presence_at)?.getTime() || 0;
  const age = Date.now() - at;
  if ((c?.presence === 'composing' || c?.presence === 'recording') && age < 25000) {
    return { on: true, text: c.presence === 'recording' ? 'gravando áudio…' : 'digitando…' };
  }
  if (c?.presence && c.presence !== 'offline' && age < 10 * 60 * 1000) return { on: true, text: 'online' };
  const seen = parseDate(c?.last_seen);
  if (!seen) return null;
  const hm = seen.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const today = new Date();
  const yest = new Date(today);
  yest.setDate(today.getDate() - 1);
  const day = seen.toDateString() === today.toDateString()
    ? 'hoje'
    : seen.toDateString() === yest.toDateString()
      ? 'ontem'
      : seen.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
  return { on: false, text: `visto por último ${day} às ${hm}` };
}
const presenceHtml = (c) => {
  const p = presenceOf(c);
  return p ? `<span class="pres ${p.on ? 'on' : ''}">${p.on ? '<span class="pres-dot"></span>' : ''}${esc(p.text)}</span>` : '';
};
const mediaUrl = (id) => apiUrl(`/api/media/${id}/file?token=${encodeURIComponent(auth.token || '')}`);

function fieldsOf(c) {
  try {
    return JSON.parse(c.fields || '{}');
  } catch {
    return {};
  }
}

/** Preenche {{nome}}, {{primeiro_nome}}, {{telefone}} e as variáveis do contato. */
function fillVars(text, c) {
  const name = c.name || '';
  const vars = { nome: name, primeiro_nome: name.split(/\s+/)[0] || '', telefone: c.phone, ...fieldsOf(c) };
  return String(text || '').replace(/\{\{\s*([^{}\s]+)\s*\}\}/g, (m, k) => vars[k] ?? '');
}

async function uploadBlob(blob, name) {
  const type = (blob.type || 'application/octet-stream').split(';')[0];
  const res = await fetch(apiUrl(`/api/media?hidden=1&name=${encodeURIComponent(name)}`), {
    method: 'POST',
    headers: { 'Content-Type': type, Authorization: `Bearer ${auth.token}` },
    body: blob,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Não foi possível enviar o arquivo.');
  return data;
}

export default {
  mount(root, params, ctx) {
    let chats = [];
    let tags = [];
    let quickReplies = [];
    let team = []; // pessoas da equipe (para mostrar quem atende e transferir)
    let numbers = []; // números de WhatsApp da conta
    const me = auth.user?.id;
    const memberName = (id) => (id === me ? 'Você' : team.find((m) => m.id === id)?.name || 'Alguém da equipe');
    // Histórico de atendimento: quem já atendeu o cliente (quem está agora em destaque) e as passagens entre pessoas.
    async function showHistory(id) {
      try {
        const h = await api(`/chats/${id}/history`);
        const c = chats.find((x) => x.id === id) || contact;
        const day = (d) => parseDate(d)?.toLocaleString([], { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) || '';
        const pic = (p) => `<span class="avatar">${esc(initials(p.name))}${p.photo ? `<img class="av-img" src="${photoUrl(p.id, p.photo)}" alt="" />` : ''}</span>`;
        await modal({
          title: `Histórico de atendimento${c ? ` · ${contactName(c)}` : ''}`,
          body: `
            ${h.people.length ? `<div class="hist-people">${h.people.map((p) => `
              <div class="hist-p ${p.id === h.current ? 'now' : ''}">${pic(p)}
                <div><b>${esc(p.id === me ? `${p.name} (você)` : p.name)}</b>${p.id === h.current ? ' <span class="svc-tag other">Atendendo agora</span>' : ''}
                <div class="muted small">${p.messages} mensage${p.messages === 1 ? 'm' : 'ns'} · de ${day(p.first_at)} até ${day(p.last_at)}</div></div>
              </div>`).join('')}</div>` : '<p class="muted">Ninguém da equipe respondeu este cliente ainda.</p>'}
            ${h.events.length ? `<h4 class="hist-h">Passagens de atendimento</h4><div class="hist-ev">${h.events.map((e) => `<div><span class="muted small">${day(e.created_at)}</span> ${esc(e.text)}${e.note ? `<i>“${esc(e.note)}”</i>` : ''}</div>`).join('')}</div>` : ''}`,
          confirm: 'Fechar',
          cancel: false,
          onConfirm: () => {},
        });
      } catch (err) {
        toast(err.message, 'error');
      }
    }

    // Foto pequena da pessoa da equipe (ou o ícone, se ela não tiver foto).
    const memberPic = (id, fallback = 'headset') => {
      const m = team.find((x) => x.id === id);
      return m?.photo ? `<img class="mini-ph" src="${photoUrl(m.id, m.photo)}" alt="" />` : icon(fallback, 'mini');
    };
    // Etiqueta de atendimento: quem está atendendo, quem atendeu ou "Cliente sem atendimento".
    function svcTag(c, big = false) {
      const cls = big ? 'svc-tag big' : 'svc-tag';
      // Robô (automação) cuidando da conversa: as etiquetas da equipe valem só quando passa para uma pessoa.
      if (c.bot_on && !c.in_service && !c.bot_paused) return `<span class="${cls} bot">${icon('bot', 'mini')} Robô atendendo</span>`;
      // Em atendimento sem responsável gravado (conversa antiga): vale quem respondeu por último.
      const who = c.assigned_to || (stageOf(c) === 'open' ? c.last_agent : null);
      if (who === me) return `<span class="${cls} me">${memberPic(who)} Você está atendendo</span>`;
      if (who) return `<span class="${cls} other">${memberPic(who)} ${esc(memberName(who))}</span>`;
      if (stageOf(c) === 'open') return `<span class="${cls} other">${icon('headset', 'mini')} Em atendimento</span>`;
      if (c.last_agent && !(c.in_service && !c.service_taken)) return `<span class="${cls} done">${icon('check', 'mini')} Atendido por ${esc(c.last_agent === me ? 'você' : memberName(c.last_agent))}</span>`;
      return `<span class="${cls} none">${icon('alert', 'mini')} Cliente sem atendimento</span>`;
    }
    const numberName = (id) => numLabel(numbers.find((n) => n.id === id));
    let openId = params[0] ? Number(params[0]) : null;
    let contact = null;
    let messages = [];
    let events = []; // registros da equipe na conversa (transferências)
    let hasOlder = false;
    const view = { q: '', tab: 'all', ...NO_FILTER, num: Number(localStorage.getItem('zayed_chat_num')) || 0 };
    let flowsList = []; // automações (filtro por fluxo)
    // Estado do campo de mensagem
    let replyTo = null; // mensagem sendo citada
    let editing = null; // mensagem sendo editada
    let attach = null; // { media_id, name, mime }
    let rec = null; // gravação de voz em andamento
    let infoOpen = localStorage.getItem('zayed_chat_info') === '1'; // detalhes do lead abertos?
    let qr = { open: false, list: [], index: 0 };

    root.innerHTML = `
      <div class="page page-full">
        <div class="chats" id="wrap">
          <section class="chat-list">
            <div class="chat-list-head">
              <div class="chat-title-row"><h1>Conversas</h1><button class="btn btn-sm" id="aiReportBtn" title="O que os clientes mais perguntam e o que trava a compra, segundo a leitura da IA">${icon('sparkle')} Dúvidas e objeções</button></div>
              <div class="search">${icon('search')}<input class="input" id="q" placeholder="Buscar por nome, telefone ou mensagem" /></div>
              <div class="notify-row">
                ${icon('bell')}
                <span class="notify-lbl">Avisar</span>
                <select class="select select-sm" id="notifyMode" title="Quando avisar com som">
                  <option value="funnel">quando o lead voltar depois do funil</option><option value="return">quando o lead voltar</option><option value="all">a cada mensagem</option><option value="none">nunca</option>
                </select>
                <button class="btn btn-sm notify-on" id="notifyOn" hidden title="Deixe o navegador mostrar o aviso mesmo com o painel em outra aba">Ativar avisos</button>
                <button class="btn btn-sm btn-icon notify-mute" id="mute" title="Som"></button>
              </div>
              <div class="chat-tabs" id="tabs"></div>
              <div class="chat-filterbar">
                <button class="btn btn-sm" id="filterBtn">${icon('filter')} Filtrar <span class="count" id="filterCount" hidden></span></button>
                <button class="btn btn-sm btn-ghost" id="filterClear" hidden>Limpar</button>
                <button class="btn btn-sm" id="archBtn">${icon('archive')} Arquivadas <span class="count" id="archCount"></span></button>
              </div>
              <div class="filter-pop card" id="filterPop" hidden></div>
            </div>
            <div class="chat-items" id="items"><div class="loading">Carregando…</div></div>
          </section>
          <section class="chat-main" id="mainPane"></section>
          <aside class="chat-info" id="info" hidden></aside>
        </div>
      </div>`;

    const $ = (s) => root.querySelector(s);
    const wrap = $('#wrap');

    // "Transcrever áudio": mostra o texto do áudio embaixo do player (cobra tokens só na primeira vez).
    wrap.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-transcribe]');
      if (!b || !contact) return;
      const id = Number(b.dataset.transcribe);
      b.disabled = true;
      b.innerHTML = '<span class="spinner sm"></span> Transcrevendo…';
      try {
        const r = await api(`/chats/${contact.id}/messages/${id}/transcribe`, { method: 'POST' });
        const i = messages.findIndex((x) => x.id === id);
        if (i >= 0) {
          messages[i] = { ...messages[i], transcript: r.transcript };
          const el = $(`#m${id}`);
          if (el) el.outerHTML = messageHtml(messages[i]);
        }
      } catch (err) {
        toast(err.message, 'error');
        b.disabled = false;
        b.innerHTML = `${icon('file', 'mini')} Transcrever áudio`;
      }
    });

    // ---------- aviso sonoro de mensagens ----------
    const NKEY = 'zayed_notify';
    const np = (() => {
      try {
        return { mode: 'funnel', muted: false, ...JSON.parse(localStorage.getItem(NKEY) || '{}') };
      } catch {
        return { mode: 'funnel', muted: false };
      }
    })();
    // O som só pode ser ligado quando há aviso ("quando o lead voltar" ou "a cada mensagem").
    const paintNotify = () => {
      const off = np.mode === 'none';
      const silent = off || np.muted;
      $('#notifyMode').value = np.mode;
      $('#mute').innerHTML = icon(silent ? 'bellOff' : 'bell');
      $('#mute').classList.toggle('on', silent);
      $('#mute').disabled = off;
      $('#notifyOn').hidden = off || !('Notification' in window) || Notification.permission === 'granted';
      $('#mute').title = off ? 'Escolha quando avisar para poder ligar o som'
        : np.muted ? 'Som desligado (clique para ligar)' : 'Som ligado (clique para silenciar)';
      localStorage.setItem(NKEY, JSON.stringify(np));
    };
    paintNotify();
    $('#aiReportBtn').onclick = () => openAiReport(view.num);
    $('#notifyMode').onchange = (e) => {
      np.mode = e.target.value;
      paintNotify();
      if (np.mode !== 'none' && !np.muted) beep();
      if (np.mode !== 'none' && 'Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
    };
    $('#notifyOn').onclick = async () => {
      try {
        const r = await Notification.requestPermission();
        toast(r === 'granted' ? 'Avisos ativados. O navegador avisa mesmo com o painel em outra aba.' : 'O navegador bloqueou os avisos. Libere nas permissões do site (cadeado ao lado do endereço).', r === 'granted' ? 'ok' : 'error');
      } catch {}
      paintNotify();
    };
    $('#mute').onclick = () => {
      if (np.mode === 'none') return;
      np.muted = !np.muted;
      paintNotify();
      if (!np.muted) beep(); // ligou: toca uma vez para a pessoa ouvir como é
    };
    let actx = null;
    // O navegador só deixa tocar som depois de um clique na página: prepara o áudio no primeiro clique.
    const unlock = () => {
      try { actx ||= new AudioContext(); actx.resume?.(); } catch {}
    };
    document.addEventListener('pointerdown', unlock, { once: true });
    // Aviso curto em duas notas ("ding-dong"), no estilo do aviso de chegada do metrô.
    function beep() {
      try {
        actx ||= new AudioContext();
        if (actx.state === 'suspended') actx.resume?.();
        const t0 = actx.currentTime + 0.02;
        const out = actx.createGain();
        out.gain.value = 0.22;
        out.connect(actx.destination);
        const bell = (freq, at, len) => {
          // Som de sino: a nota mais dois harmônicos fracos, ataque rápido e queda suave.
          for (const [mult, vol] of [[1, 1], [2, 0.28], [3.01, 0.08]]) {
            const o = actx.createOscillator();
            const g = actx.createGain();
            o.type = 'sine';
            o.frequency.value = freq * mult;
            g.gain.setValueAtTime(0.0001, at);
            g.gain.exponentialRampToValueAtTime(vol, at + 0.015);
            g.gain.exponentialRampToValueAtTime(0.0001, at + len);
            o.connect(g).connect(out);
            o.start(at);
            o.stop(at + len + 0.05);
          }
        };
        bell(659.25, t0, 0.55); // mi
        bell(523.25, t0 + 0.26, 0.75); // dó
      } catch {}
    }
    // Aviso no canto da tela: "Fulana voltou a falar depois de terminar a automação." (clique abre a conversa).
    function funnelToast(c) {
      let box = document.getElementById('funnelToasts');
      if (!box) document.body.append(box = Object.assign(document.createElement('div'), { id: 'funnelToasts', className: 'funnel-toasts' }));
      box.querySelector(`[data-c="${c.id}"]`)?.remove();
      const t = document.createElement('div');
      t.className = 'funnel-toast';
      t.dataset.c = c.id;
      t.innerHTML = `${icon('bell')}<span><b>${esc(contactName(c))}</b> voltou a falar depois de terminar a automação.</span><button type="button" class="ft-x" title="Fechar">${icon('x')}</button>`;
      t.onclick = (e) => {
        t.remove();
        if (e.target.closest('.ft-x')) return;
        history.pushState({}, '', url(`/app/conversas/${c.id}`));
        dispatchEvent(new PopStateEvent('popstate'));
      };
      box.append(t);
      setTimeout(() => t.remove(), 12000);
    }

    // "Quando o lead voltar": conversa nova ou que estava parada há mais de 1 hora.
    function notify(c, known) {
      if (np.mode === 'none') return;
      const open = contact && contact.id === c.id && document.hasFocus();
      if (open) return;
      const prev = known?.last_message_at ? parseDate(known.last_message_at) : null;
      const back = !known || !prev || Date.now() - prev.getTime() > 60 * 60 * 1000;
      if (np.mode === 'return' && !back) return;
      if (np.mode === 'funnel' && !afterFunnel(c)) return;
      if (!np.muted) beep();
      if (afterFunnel(c)) funnelToast(c);
      if ('Notification' in window && Notification.permission === 'granted' && !document.hasFocus()) {
        try {
          new Notification(contactName(c), { body: c.last_message || 'Nova mensagem', icon: 'img/logo-mark.svg', tag: `c${c.id}` });
        } catch {}
      }
    }

    // ---------- lista ----------
    function inPeriod(c) {
      if (!view.from && !view.to) return true;
      const d = parseDate(c.last_message_at);
      if (!d) return false;
      if (view.from && d < new Date(`${view.from}T00:00:00`)) return false;
      if (view.to && d > new Date(`${view.to}T23:59:59`)) return false;
      return true;
    }

    function matchesTab(c, tab) {
      if (tab === 'archived') return !!c.archived;
      if (c.archived) return false;
      if (tab === 'mine') return c.assigned_to === me;
      if (tab === 'unread') return c.unread > 0;
      if (tab === 'funnel') return afterFunnel(c);
      if (tab === 'waiting' || tab === 'open') return stageOf(c) === tab;
      if (tab === 'bot') return stageOf(c) === 'bot';
      return true;
    }

    const tagList = (v) => String(v || '').split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
    function matchesStage(c) {
      if (!view.stage) return true;
      if (view.stage === 'running') return !!c.run_flow_id;
      if (view.stage === 'done') return !!c.funnel_done_at && !c.run_flow_id;
      if (view.stage === 'back') return afterFunnel(c);
      return stageOf(c) === view.stage;
    }
    function baseFilter(c) {
      const q = view.q.trim().toLowerCase();
      if (q && !(contactName(c).toLowerCase().includes(q) || c.phone.includes(q) || String(c.last_message || '').toLowerCase().includes(q))) return false;
      if (view.num && c.connection_id !== view.num) return false;
      if (view.flow && c.last_flow_id !== view.flow && c.run_flow_id !== view.flow) return false;
      if (!matchesStage(c)) return false;
      if (view.unread && !(c.unread > 0)) return false;
      if (view.tags.length) {
        const have = tagList(view.today ? c.tags_today : c.tags);
        if (!view.tags.some((t) => have.includes(t.toLowerCase()))) return false;
      } else if (view.today && !c.tags_today) return false;
      return inPeriod(c);
    }
    const activeFilters = () => [view.stage, view.num, view.flow, view.from || view.to, view.tags.length, view.today, view.unread].filter(Boolean).length;

    function renderTabs() {
      const base = chats.filter(baseFilter);
      const arch = base.filter((c) => c.archived).length;
      $('#archCount').textContent = arch || '';
      $('#archCount').hidden = !arch;
      $('#archBtn').classList.toggle('active', view.tab === 'archived');
      const n = activeFilters();
      $('#filterCount').textContent = n;
      $('#filterCount').hidden = !n;
      $('#filterBtn').classList.toggle('active', !!n);
      $('#filterClear').hidden = !n;
      $('#tabs').innerHTML = TABS.map(([k, l]) => {
        const n = base.filter((c) => matchesTab(c, k)).length;
        const showCount = n && k !== 'all' && k !== 'bot' && k !== 'archived';
        return `<button class="${view.tab === k ? 'active' : ''}" data-tab="${k}">${l}${showCount ? ` <span class="count ${k === 'waiting' ? 'warn' : ''}">${n}</span>` : ''}</button>`;
      }).join('');
    }

    function renderList() {
      renderTabs();
      paintRunBar();
      const rows = chats.filter((c) => baseFilter(c) && matchesTab(c, view.tab));
      if (!rows.length) {
        const any = chats.length > 0;
        $('#items').innerHTML = `<div class="empty" style="padding:40px 20px"><div>
          <div class="icon-wrap">${icon('inbox')}</div>
          <h3>${any ? 'Nada por aqui' : 'Nenhuma conversa ainda'}</h3>
          <div class="small">${any ? 'Nenhuma conversa com esses filtros.' : 'Quando alguém mandar mensagem para o seu WhatsApp, ela aparece aqui.'}</div>
        </div></div>`;
        return;
      }
      $('#items').innerHTML = rows.map((c) => {
        const st = stageOf(c);
        const chips =
          svcTag(c) +
          (numberName(c.connection_id) ? `<span class="who-chip num" style="--nc:${numbers.find((n) => n.id === c.connection_id)?.color || '#10b981'}"><span class="dot"></span> ${esc(numberName(c.connection_id))}</span>` : '') +
          (c.tags ? `<div class="tags mini-tags">${tagChips(c.tags, tags)}</div>` : '');
        return `
        <div class="chat-item ${c.id === openId ? 'active' : ''}" data-id="${c.id}">
          <div class="avatar">${esc(initials(contactName(c)))}${avatarImg(c)}${presenceOf(c)?.on ? '<span class="online-dot"></span>' : ''}</div>
          <div class="meta">
            <div class="row"><span class="name">${esc(contactName(c))}</span><span class="time">${timeLabel(c.last_message_at)}</span></div>
            <div class="row"><span class="last">${/…$/.test(presenceOf(c)?.text || '') ? presenceHtml(c) : esc(c.last_message || '')}</span>${c.unread ? `<span class="unread">${c.unread}</span>` : ''}</div>
            ${presenceOf(c) && !/…$/.test(presenceOf(c).text) ? `<div class="row pres-row">${presenceHtml(c)}</div>` : ''}
            <div class="row-badges">${st === 'paused' ? STAGE_BADGE[st] : ''}${chips}${c.last_agent || c.assigned_to ? `<button type="button" class="hist-btn" data-hist="${c.id}" title="Histórico de atendimento: quem já atendeu este cliente">${icon('clock', 'mini')} Histórico</button>` : ''}</div>
          </div>
        </div>`;
      }).join('');
    }

    // Filtro por número (chip): só aparece quando a conta tem mais de um número.
    function renderNumFilter() {
      if (!numbers.some((n) => n.id === view.num)) view.num = 0;
    }
    function renderTagFilter() {
      view.tags = view.tags.filter((t) => tags.some((x) => x.name.toLowerCase() === t.toLowerCase()));
    }

    // Painel "Filtrar": etapa, número, fluxo, período, etiquetas, marcadas hoje e não lidas.
    function renderFilterPop() {
      const pop = $('#filterPop');
      const opt = (v, l, cur) => `<option value="${esc(v)}" ${String(cur) === String(v) ? 'selected' : ''}>${esc(l)}</option>`;
      pop.innerHTML = `
        <div class="fpop-head"><b>Filtrar</b><span class="fpop-acts"><button type="button" class="fpop-btn" data-fp-close title="Minimizar">${icon('minus')}</button><button type="button" class="fpop-btn" data-fp-close title="Fechar">${icon('x')}</button></span></div>
        <label class="fp-lbl">Etapa</label>
        <select class="select select-sm" data-fp="stage">${STAGES.map(([v, l]) => opt(v, l, view.stage)).join('')}</select>
        <label class="fp-lbl">Número</label>
        <select class="select select-sm" data-fp="num">${opt(0, 'Qualquer um', view.num)}${numbers.map((n) => opt(n.id, `${numLabel(n)}${n.phone ? ` · ${formatPhone(n.phone)}` : ''}`, view.num)).join('')}</select>
        <label class="fp-lbl">Fluxo</label>
        <select class="select select-sm" data-fp="flow">${opt(0, 'Qualquer um', view.flow)}${flowsList.map((f) => opt(f.id, f.name, view.flow)).join('')}</select>
        <label class="fp-lbl">Período</label>
        <div class="fp-dates"><input type="date" class="input input-sm" data-fp="from" value="${esc(view.from)}" /><span class="muted small">até</span><input type="date" class="input input-sm" data-fp="to" value="${esc(view.to)}" /></div>
        <label class="fp-lbl">Etiquetas</label>
        <div class="fp-tags">${tags.length ? tags.map((t) => `<button type="button" class="fp-tag ${view.tags.some((x) => x.toLowerCase() === t.name.toLowerCase()) ? 'on' : ''}" data-fp-tag="${esc(t.name)}" style="--tc:${esc(t.color || '#64748b')}"><span class="dot"></span>${esc(t.name)}</button>`).join('') : '<span class="muted small">Nenhuma etiqueta criada.</span>'}</div>
        <label class="fp-check fp-check-cap"><input type="checkbox" data-fp="today" ${view.today ? 'checked' : ''} /> Só as marcadas hoje</label>
        <p class="hint fp-hint">Vale pela data em que a etiqueta entrou, não pela data da conversa. Sem etiqueta escolhida, mostra quem recebeu qualquer uma hoje.</p>
        <label class="fp-check"><input type="checkbox" data-fp="unread" ${view.unread ? 'checked' : ''} /> Só conversas com mensagem não lida</label>`;
    }
    const openFilter = (show) => {
      const pop = $('#filterPop');
      if (show) renderFilterPop();
      pop.hidden = !show;
    };

    function renderEmptyMain() {
      wrap.classList.remove('has-open');
      wrap.classList.add('no-info');
      $('#info').hidden = true;
      $('#mainPane').innerHTML = `<div class="empty chat-pick"><div class="card pick-card">
        <img src="img/logo-mark.svg" alt="" />
        <h3>Escolha uma conversa</h3>
        <div class="small muted">Aqui você vê tudo o que o cliente escreveu e o que a automação respondeu, e pode entrar na conversa quando quiser.</div>
      </div></div>`;
    }

    // ---------- mensagens ----------
    function ackIcon(m) {
      if (m.direction !== 'out' || m.deleted) return '';
      if (m.ack < 0) return `<span class="ack fail" title="Não foi enviada">${icon('alert', 'mini')}</span>`;
      if (m.ack === 0) return `<span class="ack" title="Enviando">${icon('clock', 'mini')}</span>`;
      if (m.ack === 1) return `<span class="ack" title="Enviada">${icon('check', 'mini')}</span>`;
      return `<span class="ack ${m.ack >= 3 ? 'read' : ''}" title="${m.ack >= 3 ? 'Lida' : 'Entregue'}">${icon('checks', 'mini')}</span>`;
    }

    function mediaHtml(m) {
      const md = m.media;
      if (!md) return '';
      const url = mediaUrl(md.id);
      if (md.mime.startsWith('image/')) return `<a href="${url}" target="_blank" rel="noopener"><img class="msg-img" src="${url}" alt="${esc(md.original_name)}" loading="lazy" /></a>`;
      if (md.mime.startsWith('video/')) return `<video class="msg-video" src="${url}" controls preload="metadata"></video>`;
      if (md.mime.startsWith('audio/')) {
        // Áudio recebido: a foto de quem mandou ao lado do player, com o microfone.
        const who = m.direction === 'in' && contact
          ? `<span class="avatar audio-av">${esc(initials(contactName(contact)))}${avatarImg(contact)}<span class="audio-mic">${icon('mic')}</span></span>`
          : '';
        const tr = m.transcript
          ? `<div class="msg-transcript">${icon('file', 'mini')}<span>${esc(m.transcript)}</span></div>`
          : `<button type="button" class="msg-transcribe" data-transcribe="${m.id}">${icon('file', 'mini')} Transcrever áudio</button>`;
        return `<div class="msg-voice">${who}<audio class="msg-audio" src="${url}" controls preload="metadata"></audio></div>${tr}`;
      }
      return `<a class="msg-file" href="${url}" target="_blank" rel="noopener">${icon('file')}<span>${esc(md.original_name)}</span><small>${Math.max(1, Math.round(md.size / 1024))} KB</small></a>`;
    }

    /** Texto sem o rótulo "[imagem: nome]" quando o arquivo já aparece na bolha. */
    // Formatação do WhatsApp: *negrito*, _itálico_ e ~riscado~ (o texto já vem escapado).
    const waFormat = (t) =>
      esc(t)
        .replace(/\*([^*\n]+)\*/g, '<b>$1</b>')
        .replace(/(^|\s)_([^_\n]+)_(?=\s|$)/g, '$1<i>$2</i>')
        .replace(/~([^~\n]+)~/g, '<s>$1</s>');

    function textOf(m) {
      if (!m.media) return m.body;
      const lines = m.body.split(NL);
      return /^\[[^\]]+\]$/.test(lines[0]) ? lines.slice(1).join(NL) : m.body;
    }

    function quoteHtml(q) {
      if (!q) return '';
      const who = q.direction === 'out' ? 'Você' : contactName(contact);
      const txt = q.deleted ? 'Mensagem apagada' : q.body;
      return `<div class="msg-quote" data-goto="${q.id}"><b>${esc(who)}</b><span>${esc(txt.slice(0, 160))}</span></div>`;
    }

    function messageHtml(m) {
      const who = m.direction === 'out' ? (m.source === 'ai' ? `${icon('sparkle', 'mini')} IA · ` : m.source === 'flow' ? `${icon('bot', 'mini')} robô · ` : m.sender_name ? `${m.sent_by ? memberPic(m.sent_by, 'user') : ''} ${esc(m.sender_name)} · ` : '') : '';
      if (m.deleted) {
        return `<div class="msg ${m.direction} deleted" id="m${m.id}">${icon('ban', 'mini')} Mensagem apagada<div class="info">${clock(m.created_at)}</div></div>`;
      }
      const canEdit = m.direction === 'out' && !m.media_id && !contact.is_test && Date.now() - parseDate(m.created_at) < EDIT_WINDOW_MS;
      const text = textOf(m);
      return `<div class="msg ${m.direction} ${m.source === 'flow' || m.source === 'ai' ? 'flow' : ''} ${m.media ? 'has-media' : ''}" id="m${m.id}" data-mid="${m.id}">
        <div class="msg-actions">
          <button type="button" data-act="reply" title="Responder">${icon('reply')}</button>
          ${canEdit ? `<button type="button" data-act="edit" title="Editar">${icon('edit')}</button>` : ''}
          ${m.direction === 'out' && auth.user?.role !== 'agent' ? `<button type="button" data-act="delete" title="Apagar para todos">${icon('trash')}</button>` : ''}
        </div>
        ${quoteHtml(m.quoted)}${mediaHtml(m)}${text ? `<div class="msg-text">${waFormat(text)}</div>` : ''}
        <div class="info">${who}${m.edited ? 'editada · ' : ''}${clock(m.created_at)}${ackIcon(m)}</div>
      </div>`;
    }

    function messagesHtml() {
      let lastDay = '';
      const older = hasOlder ? '<button class="btn btn-sm btn-ghost older" id="older">Carregar mensagens anteriores</button>' : '';
      const evs = [...events].sort((a, b) => a.id - b.id);
      let k = 0;
      const evHtml = (e) => `<div class="chat-event">${icon('users', 'mini')}<span>${esc(e.text)} · ${timeLabel(e.created_at)}</span>${e.note ? `<p>“${esc(e.note)}”</p>` : ''}</div>`;
      // O registro entra logo depois da mensagem que era a última quando ele foi feito.
      const flush = (m) => {
        let h = '';
        while (k < evs.length && (!m || (evs[k].after_msg != null ? evs[k].after_msg < m.id : evs[k].created_at < m.created_at))) h += evHtml(evs[k++]);
        return h;
      };
      return older + messages.map((m) => {
        const day = dayLabel(m.created_at);
        const sep = day !== lastDay ? `<div class="day-sep">${day}</div>` : '';
        lastDay = day;
        return flush(m) + sep + messageHtml(m);
      }).join('') + flush(null);
    }

    function rerenderMessages(keepScroll = true) {
      const box = $('#msgs');
      if (!box) return;
      const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
      box.innerHTML = messagesHtml();
      if (!keepScroll || atBottom) scrollDown();
    }

    // Busca as últimas mensagens da conversa aberta e mostra o que for novo ou mudou.
    // Garante que o que você envia aparece na hora, mesmo se os avisos em tempo real não chegarem.
    let syncing = null;
    // Números da API oficial: a janela de 24 horas (fora dela, só modelo aprovado).
    let win = null;
    function drawWin() {
      const box = $('#winBar');
      if (!box) return;
      if (!win) return void (box.innerHTML = '');
      const until = win.closes_at ? new Date(win.closes_at) : null;
      box.innerHTML = win.open
        ? `<div class="win-bar open">${icon('clock')}<span>API oficial: pode responder livremente até <b>${until.toLocaleString([], { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</b> (24 h após a última mensagem do cliente).</span></div>`
        : `<div class="win-bar">${icon('alert')}<span>${until ? 'A janela de 24 horas fechou.' : 'Este cliente ainda não mandou mensagem.'} Pela API oficial, só dá para chamar com um <b>modelo aprovado</b>.</span><button type="button" class="btn btn-sm btn-primary" data-tpl>${icon('send')} Enviar modelo</button></div>`;
      const b = box.querySelector('[data-tpl]');
      if (b) b.onclick = templateModal; // preso ao botão: vale só para a conversa aberta
    }
    async function templateModal() {
      let list;
      try {
        ({ templates: list } = await api(`/connections/${win.connection_id}/templates`));
      } catch (e) {
        return toast(e.message, 'error');
      }
      if (!list.length) return toast('Nenhum modelo aprovado nesta conta. Crie um no Gerenciador do WhatsApp da Meta e espere a aprovação.', 'error');
      const c = contact;
      const fields = (t) => Array.from({ length: t.vars }, (_, i) => `<div class="field"><label>Campo {{${i + 1}}}</label><input class="input" name="p${i}" ${i === 0 && c.name ? `value="${esc(c.name.split(' ')[0])}"` : ''} /></div>`).join('');
      modal({
        title: 'Enviar modelo aprovado',
        wide: true,
        text: 'Modelos são mensagens aprovadas pela Meta. Quando o cliente responder, a janela de 24 horas abre de novo e você conversa normalmente.',
        body: `<div class="tpl-list">${list.map((t, i) => `<label class="tpl-item"><input type="radio" name="tpl" value="${i}" ${i === 0 ? 'checked' : ''} /><div><b>${esc(t.name)}</b> <span class="muted small">${esc(t.language)} · ${esc(t.category === 'MARKETING' ? 'Marketing' : t.category === 'UTILITY' ? 'Utilidade' : t.category)}</span><p>${esc(t.body)}</p></div></label>`).join('')}</div>
          <div id="tplFields" style="margin-top:12px">${fields(list[0])}</div>`,
        confirm: 'Enviar',
        onConfirm: async (f) => {
          const t = list[Number(f.querySelector('[name=tpl]:checked').value)];
          const params = Array.from({ length: t.vars }, (_, i) => f[`p${i}`]?.value || '');
          await api(`/chats/${c.id}/template`, { method: 'POST', body: { name: t.name, language: t.language, params, body: t.body } });
          toast('Modelo enviado.');
          syncOpen();
        },
      });
      const back = [...document.querySelectorAll('.modal-back')].pop();
      back?.querySelector('.tpl-list')?.addEventListener('change', (e) => {
        back.querySelector('#tplFields').innerHTML = fields(list[Number(e.target.value)]);
      });
    }
    function syncOpen() {
      if (!contact || syncing) return syncing;
      const id = contact.id;
      syncing = api(`/chats/${id}/messages`)
        .then((data) => {
          if (!contact || contact.id !== id) return;
          if (JSON.stringify(win) !== JSON.stringify(data.window || null)) {
            win = data.window || null;
            drawWin();
          }
          const pos = new Map(messages.map((m, i) => [m.id, i]));
          const lastId = messages.length ? messages[messages.length - 1].id : 0;
          let changed = false, newOut = false, newIn = false;
          for (const m of data.messages) {
            const i = pos.get(m.id);
            if (i === undefined) {
              if (m.id > lastId) { messages.push(m); changed = true; m.direction === 'out' ? (newOut = true) : (newIn = true); }
            } else if (JSON.stringify(messages[i]) !== JSON.stringify(m)) {
              messages[i] = m;
              changed = true;
            }
          }
          const evIds = new Set(events.map((e) => e.id));
          for (const e of data.events || []) if (!evIds.has(e.id)) { events.push(e); changed = true; }
          if (changed) {
            messages.sort((a, b) => a.id - b.id);
            rerenderMessages(!newOut);
          }
          applyContact(data.contact);
          if (newIn) markRead();
        })
        .catch(() => {})
        .finally(() => { syncing = null; });
      return syncing;
    }

    // Lista de conversas: pega mensagens novas de outros contatos (e toca o aviso, se ligado).
    async function syncList() {
      const rows = await api('/chats').catch(() => null);
      if (!rows) return;
      const before = new Map(chats.map((c) => [c.id, c]));
      for (const c of rows) {
        const known = before.get(c.id);
        if (c.unread > (known?.unread || 0) && c.last_message_at !== known?.last_message_at) notify(c, known);
      }
      chats = rows;
      renderList();
    }

    function scrollDown() {
      const box = $('#msgs');
      if (box) box.scrollTop = box.scrollHeight;
    }

    // ---------- conversa aberta ----------
    function stageBar() {
      const st = stageOf(contact);
      if (st === 'waiting') {
        return `<div class="stage-bar warn">${icon('headset')} <span>O cliente pediu um atendente. O robô está pausado.</span><button class="btn btn-sm" data-svc="finish">${icon('bot')} Devolver ao robô</button><button class="btn btn-sm btn-primary" data-svc="take">Assumir atendimento</button></div>`;
      }
      if (st === 'open') {
        const resp = contact.assigned_to || contact.last_agent;
        const who = !resp ? 'Em atendimento, sem responsável definido:' : resp === me ? 'Você está atendendo' : `${esc(memberName(resp))} está atendendo`;
        return `<div class="stage-bar info">${icon('headset')} <span>${who} esta conversa. O robô está pausado.</span><button class="btn btn-sm" data-svc="finish">${icon('bot')} Devolver ao robô</button></div>`;
      }
      if (st === 'paused') {
        return `<div class="stage-bar warn">${icon('pause')} <span>Robô pausado nesta conversa.</span><button class="btn btn-sm" id="resumeBot">${icon('play')} Reativar robô</button></div>`;
      }
      return '';
    }

    function headActions() {
      const st = stageOf(contact);
      const mine = new Set(parseTagList(contact.tags).map((t) => t.toLowerCase()));
      return `
        <div class="menu-wrap">
          <button class="btn btn-icon chat-round" id="more" title="Mais opções" aria-label="Mais opções">${icon('more')}</button>
          <div class="dropdown chat-menu" id="moreMenu" hidden>
            ${st !== 'open' ? `<button type="button" data-svc="take">${icon('headset')} Assumir conversa</button>` : ''}
            ${st === 'open' || st === 'waiting' ? `<button type="button" data-svc="finish">${icon('bot')} Devolver ao robô</button>` : ''}
            <button type="button" data-m="tags" class="has-sub">${icon('tag')} Adicionar à etiqueta <span class="chev">${icon('chevronDown', 'mini')}</span></button>
            <div class="chat-submenu" id="tagSub" hidden>
              ${tags.length ? tags.map((t) => `<button type="button" data-tag="${esc(t.name)}" class="${mine.has(t.name.toLowerCase()) ? 'on' : ''}">
                <span class="tag-dot" style="background:${esc(t.color || '#3b82f6')}"></span>${esc(t.name)}${mine.has(t.name.toLowerCase()) ? icon('check', 'mini') : ''}</button>`).join('')
                : '<div class="muted small" style="padding:6px 10px">Nenhuma etiqueta criada ainda.</div>'}
              <button type="button" data-m="newtag">${icon('plus', 'mini')} Nova etiqueta</button>
            </div>
            <button type="button" data-m="details">${icon('user')} ${infoOpen ? 'Ocultar detalhes do lead' : 'Ver detalhes do lead'}</button>
            <button type="button" data-m="flow">${icon('zap')} Disparar automação</button>
            <button type="button" data-m="history">${icon('clock')} Histórico de atendimento</button>
            ${team.length > 1 ? `<button type="button" data-m="assign">${icon('users')} Transferir conversa</button>` : ''}
            <button type="button" data-m="unread">${icon('mail')} Marcar como não lida</button>
            <button type="button" data-m="archive">${icon('archive')} ${contact.archived ? 'Desarquivar conversa' : 'Arquivar conversa'}</button>
            <hr />
            <button type="button" data-m="leave">${icon('logout')} Sair da conversa</button>
          </div>
        </div>
        <button class="btn btn-icon chat-round" id="closeChat" title="Fechar conversa" aria-label="Fechar conversa">${icon('x')}</button>`;
    }

    function headSub() {
      const parts = [];
      const pres = presenceHtml(contact);
      if (pres) parts.push(pres);
      if (numberName(contact.connection_id)) parts.push(esc(numberName(contact.connection_id)));
      parts.push(esc(formatPhone(contact.phone)));
      return parts.join(' · ');
    }

    // Atualiza o status (online / visto por último) e a bolinha verde do topo.
    function paintHeadStatus() {
      const sub = $('#headSub');
      if (sub) sub.innerHTML = headSub();
      const ha = $('#headAvatar');
      if (!ha) return;
      const on = !!presenceOf(contact)?.on;
      const dot = ha.querySelector('.online-dot');
      if (on && !dot) ha.insertAdjacentHTML('beforeend', '<span class="online-dot"></span>');
      if (!on && dot) dot.remove();
    }

    // Faixa acima do campo: qual automação está conduzindo este lead agora, com o botão Interromper.
    function paintRunBar() {
      const el = $('#runBar');
      if (!el || !contact) return;
      const row = chats.find((c) => c.id === contact.id);
      if (!row?.run_flow_id) return void (el.innerHTML = '');
      const num = numberName(row.connection_id);
      el.innerHTML = `<div class="run-bar">${icon('bot')}<span>A automação <b>${esc(row.run_flow_name || 'Fluxo')}${num ? ` ${esc(num.replace(/^\((\d{4})\)\s*/, '($1) '))}` : ''}</b> está atendendo este lead. Responder não interrompe; para parar, use <b>Interromper</b>.</span>
        <button type="button" class="btn btn-sm" id="stopRun">${icon('stop')} Interromper</button></div>`;
      $('#stopRun').onclick = async () => {
        try {
          await api(`/chats/${contact.id}/stop-flow`, { method: 'POST' });
          row.run_flow_id = null;
          paintRunBar();
          toast('Automação interrompida para este lead.');
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    }

    function renderHead() {
      const el = $('.chat-head .actions');
      if (el) el.innerHTML = headActions();
      const sub = $('#headSub');
      if (sub) sub.innerHTML = headSub();
      const bar = $('#stageBar');
      if (bar) bar.innerHTML = stageBar();
      const svc = $('#headSvc');
      if (svc) svc.innerHTML = svcTag(contact, true);
      paintRunBar();
    }

    // Fecha a conversa aberta e volta para a lista.
    function leaveChat() {
      if (rec) stopRecording(false);
      openId = null;
      contact = null;
      history.pushState({}, '', url('/app/conversas'));
      wrap.classList.add('no-info');
      $('#info').hidden = true;
      renderList();
      renderEmptyMain();
    }

    function renderOpen() {
      wrap.classList.add('has-open');
      wrap.classList.toggle('no-info', !infoOpen);
      replyTo = editing = attach = null;
      $('#mainPane').innerHTML = `
        <div class="chat-head">
          <button class="btn btn-ghost btn-icon" id="back" aria-label="Voltar">${icon('arrowLeft')}</button>
          <div class="avatar chat-avatar" id="headAvatar">${esc(initials(contactName(contact)))}${avatarImg(contact)}${presenceOf(contact)?.on ? '<span class="online-dot"></span>' : ''}</div>
          <div class="meta">
            <div class="name">${esc(contactName(contact))} <span id="headSvc">${svcTag(contact, true)}</span></div>
            <div class="small muted" id="headSub">${headSub()}</div>
          </div>
          <div class="actions">${headActions()}</div>
        </div>
        <div id="stageBar">${stageBar()}</div>
        <div class="messages" id="msgs">${messagesHtml()}</div>
        <div class="composer-wrap">
          <div id="runBar"></div>
          <div id="winBar"></div>
          <div class="qr-pop" id="qrPop" hidden></div>
          <div class="composer-bar" id="cBar" hidden></div>
          <div class="attach-menu" id="attachMenu" hidden>
            <button type="button" data-pick="doc" class="${canUse('file') ? '' : 'am-off'}"><span class="am-ico am-doc">${icon('file')}</span> Documento${canUse('file') ? '' : icon('lock')}</button>
            <button type="button" data-pick="media" class="${canUse('image') ? '' : 'am-off'}"><span class="am-ico am-media">${icon('image')}</span> Fotos e vídeos${canUse('image') ? '' : icon('lock')}</button>
            <button type="button" data-pick="camera" class="${canUse('image') ? '' : 'am-off'}"><span class="am-ico am-cam">${icon('camera')}</span> Câmera${canUse('image') ? '' : icon('lock')}</button>
            <button type="button" data-pick="audio" class="${canUse('audio') ? '' : 'am-off'}"><span class="am-ico am-audio">${icon('headset')}</span> Áudio${canUse('audio') ? '' : icon('lock')}</button>
            <button type="button" data-pick="tts"><span class="am-ico am-tts">${icon('sparkle')}</span> Gerar voz com IA</button>
            <button type="button" data-pick="contact"><span class="am-ico am-contact">${icon('user')}</span> Contato</button>
          </div>
          <form class="composer" id="composer">
            <input type="file" id="fileIn" hidden />
            <button class="btn btn-ghost btn-icon composer-zap" type="button" id="qrBtn" title="Respostas rápidas">${icon('zap')}</button>
            <button class="btn btn-icon chat-round composer-plus" type="button" id="attachBtn" title="Anexar" aria-label="Anexar">${icon('plus')}</button>
            <textarea class="textarea" id="text" rows="1" placeholder="Digite uma mensagem"></textarea>
            <button class="btn btn-ghost btn-icon ${canUse('audio') ? '' : 'am-off'}" type="button" id="micBtn" title="${canUse('audio') ? 'Gravar áudio' : 'Envio de áudios não está no seu plano'}">${icon('mic')}</button>
            <button class="btn btn-primary btn-icon" type="submit" id="sendBtn" aria-label="Enviar">${icon('send')}</button>
          </form>
          <div class="rec-bar" id="recBar" hidden>
            <span class="rec-dot"></span><span id="recTime">0:00</span><span class="muted small">Gravando áudio…</span>
            <button class="btn btn-sm btn-ghost" type="button" id="recCancel">${icon('trash')} Descartar</button>
            <button class="btn btn-sm btn-primary" type="button" id="recSend">${icon('send')} Enviar</button>
          </div>
        </div>`;
      renderInfo();
      scrollDown();
      bindComposer();
    }

    function renderComposerBar() {
      const bar = $('#cBar');
      if (!bar) return;
      let html = '';
      if (editing) {
        html = `<div class="cb-item">${icon('edit')}<div><b>Editando mensagem</b><span>${esc(editing.body.slice(0, 120))}</span></div><button type="button" class="btn btn-ghost btn-icon" data-cb="edit">${icon('x')}</button></div>`;
      } else {
        if (replyTo) {
          const who = replyTo.direction === 'out' ? 'Você' : contactName(contact);
          html += `<div class="cb-item">${icon('reply')}<div><b>Respondendo a ${esc(who)}</b><span>${esc(replyTo.body.slice(0, 120))}</span></div><button type="button" class="btn btn-ghost btn-icon" data-cb="reply">${icon('x')}</button></div>`;
        }
        if (attach) {
          const thumb = attach.uploading
            ? `<span class="cb-thumb">${icon('upload')}</span>`
            : attach.mime?.startsWith('image/')
              ? `<img class="cb-thumb" src="${mediaUrl(attach.media_id)}" alt="" />`
              : `<span class="cb-thumb">${icon('file')}</span>`;
          html += `<div class="cb-item">${thumb}<div><b>${attach.uploading ? 'Enviando arquivo…' : esc(attach.name)}</b><span>${attach.uploading ? '' : 'O texto vai como legenda.'}</span></div><button type="button" class="btn btn-ghost btn-icon" data-cb="attach">${icon('x')}</button></div>`;
        }
      }
      bar.innerHTML = html;
      bar.hidden = !html;
    }

    function bindComposer() {
      const ta = $('#text');
      const autosize = () => {
        ta.style.height = '42px';
        ta.style.height = Math.min(ta.scrollHeight, 160) + 'px';
      };
      ta.addEventListener('input', () => {
        autosize();
        updateQuickReplies();
      });
      ta.addEventListener('keydown', (e) => {
        if (qr.open) {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            qr.index = (qr.index + (e.key === 'ArrowDown' ? 1 : -1) + qr.list.length) % qr.list.length;
            renderQuickReplies();
            return;
          }
          if (e.key === 'Enter' || e.key === 'Tab') {
            e.preventDefault();
            applyQuickReply(qr.list[qr.index]);
            return;
          }
          if (e.key === 'Escape') {
            closeQuickReplies();
            return;
          }
        }
        if (e.key === 'Escape' && (editing || replyTo)) {
          editing = replyTo = null;
          if (!editing) ta.value = ta.value;
          renderComposerBar();
        }
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          return openPicker();
        }
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          $('#composer').requestSubmit();
        }
      });

      $('#composer').onsubmit = async (e) => {
        e.preventDefault();
        if (attach?.uploading) return toast('Espere o arquivo terminar de enviar.', 'error');
        const body = ta.value.trim();
        if (!body && !attach) return;
        const sending = { body, replyTo, editing, attach };
        ta.value = '';
        autosize();
        closeQuickReplies();
        replyTo = editing = attach = null;
        renderComposerBar();
        try {
          if (sending.editing) {
            if (!body) throw new Error('A mensagem está vazia.');
            await api(`/messages/${sending.editing.id}`, { method: 'PATCH', body: { body } });
          } else if (sending.attach) {
            await api(`/chats/${contact.id}/media`, {
              method: 'POST',
              body: { media_id: sending.attach.media_id, caption: body, quoted_id: sending.replyTo?.id },
            });
          } else {
            await api(`/chats/${contact.id}/messages`, { method: 'POST', body: { body, quoted_id: sending.replyTo?.id } });
          }
          syncOpen();
        } catch (err) {
          ta.value = body;
          ({ replyTo, editing, attach } = sending);
          renderComposerBar();
          autosize();
          toast(err.message, 'error');
        }
      };

      $('#cBar').onclick = (e) => {
        const b = e.target.closest('[data-cb]');
        if (!b) return;
        if (b.dataset.cb === 'edit') {
          editing = null;
          ta.value = '';
        }
        if (b.dataset.cb === 'reply') replyTo = null;
        if (b.dataset.cb === 'attach') attach = null;
        renderComposerBar();
        ta.focus();
      };

      const PICK = {
        doc: { accept: '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.zip' },
        media: { accept: 'image/*,video/*' },
        camera: { accept: 'image/*', capture: 'environment' },
        audio: { accept: 'audio/*' },
      };
      const menu = $('#attachMenu');
      $('#attachBtn').onclick = (e) => {
        e.stopPropagation();
        menu.hidden = !menu.hidden;
        $('#attachBtn').classList.toggle('on', !menu.hidden);
      };
      $('#qrBtn').onclick = openPicker;
      menu.onclick = (e) => {
        const b = e.target.closest('[data-pick]');
        if (!b) return;
        menu.hidden = true;
        $('#attachBtn').classList.remove('on');
        const k = b.dataset.pick;
        const need = { doc: 'file', media: 'image', camera: 'image', audio: 'audio' }[k];
        if (need && !canUse(need)) return toast(`${FEATURE_LABEL[need]} não está no seu plano. Veja os planos em Configurações › Assinatura.`, 'error');
        if (k === 'tts') return sayWithAi();
        if (k === 'contact') return shareContact();
        const fi = $('#fileIn');
        fi.accept = PICK[k].accept;
        if (PICK[k].capture) fi.setAttribute('capture', PICK[k].capture);
        else fi.removeAttribute('capture');
        fi.click();
      };
      $('#fileIn').onchange = async (e) => {
        const file = e.target.files[0];
        e.target.value = '';
        if (!file) return;
        if (file.size > 16 * 1024 * 1024) return toast('Arquivo grande demais (máximo 16 MB).', 'error');
        editing = null;
        attach = { uploading: true, name: file.name };
        renderComposerBar();
        try {
          const m = await uploadBlob(file, file.name);
          if (!attach?.uploading) return; // cancelado
          attach = { media_id: m.id, name: m.original_name, mime: m.mime };
        } catch (err) {
          attach = null;
          toast(err.message, 'error');
        }
        renderComposerBar();
        ta.focus();
      };

      $('#micBtn').onclick = () => (canUse('audio') ? startRecording() : toast('Envio de áudios não está no seu plano. Veja os planos em Configurações › Assinatura.', 'error'));
      $('#recCancel').onclick = () => stopRecording(false);
      $('#recSend').onclick = () => stopRecording(true);
      ta.focus();
    }

    // ---------- gerar voz com IA e enviar como áudio ----------
    async function sayWithAi() {
      let v;
      try { v = await api('/voices'); } catch (err) { return toast(err.message, 'error'); }
      if (!v.voices?.length) {
        return modal({
          title: 'Gerar voz com IA',
          text: 'Você ainda não tem uma voz criada. Crie uma em Configurações › Agentes de voz e volte aqui.',
          confirm: 'Abrir Agentes de voz',
          onConfirm: () => { history.pushState({}, '', url('/app/configuracoes/vozes')); dispatchEvent(new PopStateEvent('popstate')); },
        });
      }
      const c = contact;
      await modal({
        title: 'Gerar voz com IA',
        body: `<div class="field"><label>Voz</label><select class="select" name="voice">${v.voices.map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join('')}</select></div>
          <div class="field"><label>O que a voz vai falar</label><textarea class="textarea" name="text" rows="4" maxlength="1000" placeholder="Oi, ${esc(firstName(c))}! Tudo bem?">${esc($('#text')?.value || '')}</textarea>
          <span class="hint">Cada caractere gasta 1 token de áudio. O áudio vai como mensagem de voz.</span></div>`,
        confirm: 'Gerar e enviar',
        onConfirm: async (f) => {
          const text = fillVars(f.text.value, c).trim();
          if (!text) throw new Error('Escreva o que a voz vai falar.');
          let r = { pending: true };
          for (let i = 0; r.pending && i < 40; i++) r = await api(`/voices/${f.voice.value}/say`, { method: 'POST', body: { text } }); // 202 = ainda gerando
          if (r.pending) throw new Error('O áudio está demorando demais. Tente de novo em instantes.');
          const { media_id } = r;
          await api(`/chats/${c.id}/media`, { method: 'POST', body: { media_id, as_voice: true } });
          if ($('#text')) $('#text').value = '';
          toast('Áudio enviado.');
          syncOpen();
        },
      });
    }

    // ---------- enviar um contato (nome e telefone) ----------
    async function shareContact() {
      const c = contact;
      await modal({
        title: 'Enviar contato',
        body: `<div class="field"><label>Nome</label><input class="input" name="name" maxlength="60" placeholder="Ex.: Suporte da loja" /></div>
          <div class="field"><label>Telefone</label><input class="input" name="phone" maxlength="20" placeholder="(71) 99999-0000" inputmode="tel" /></div>
          <span class="hint">O contato vai como mensagem de texto, com o nome e o número para o cliente tocar e salvar.</span>`,
        confirm: 'Enviar',
        onConfirm: async (f) => {
          const digits = f.phone.value.replace(/\D/g, '');
          if (!f.name.value.trim() || digits.length < 10) throw new Error('Informe o nome e um telefone com DDD.');
          const full = digits.length <= 11 ? `55${digits}` : digits;
          await api(`/chats/${c.id}/messages`, { method: 'POST', body: { body: `📇 *${f.name.value.trim()}*\n${formatPhone(full)}\nhttps://wa.me/${full}` } });
          toast('Contato enviado.');
          syncOpen();
        },
      });
    }

    // ---------- respostas prontas ----------
    function updateQuickReplies() {
      const v = $('#text').value;
      if (!v.startsWith('/') || v.includes(NL) || editing) return closeQuickReplies();
      const term = v.slice(1).toLowerCase().trim();
      qr.list = quickReplies
        .filter((q) => !term || q.shortcut.toLowerCase().includes(term) || q.body.toLowerCase().includes(term))
        .slice(0, 8);
      qr.index = Math.min(qr.index, Math.max(0, qr.list.length - 1));
      qr.open = true;
      renderQuickReplies();
    }

    function renderQuickReplies() {
      const pop = $('#qrPop');
      if (!pop) return;
      pop.hidden = !qr.open;
      if (!qr.open) return;
      pop.innerHTML = `${
        qr.list.length
          ? qr.list.map((q, i) => `
            <button type="button" class="qr-item ${i === qr.index ? 'active' : ''}" data-qr="${q.id}">
              <b>/${esc(q.shortcut)}</b>
              <span>${q.steps ? `${icon('flow', 'mini')} Fluxo: ${esc(flowSteps(q, quickReplies).map(stepLabel).join(' + '))}` : `${q.media_name ? `${icon('paperclip', 'mini')} ${esc(q.media_name)} · ` : ''}${esc(fillVars(q.body, contact).slice(0, 90))}`}</span>
            </button>`).join('')
          : `<div class="qr-empty">${quickReplies.length ? 'Nenhuma resposta com esse atalho.' : 'Você ainda não tem respostas prontas.'}</div>`
      }<a class="qr-manage" href="/app/configuracoes/respostas" data-link>${icon('edit', 'mini')} Gerenciar respostas prontas</a>`;
    }

    function closeQuickReplies() {
      qr.open = false;
      renderQuickReplies();
    }

    // Janela "Enviar" (botão ⚡ ou Ctrl+Enter).
    function openPicker() {
      closeQuickReplies();
      openSendPicker({ contact, fill: (t) => fillVars(t, contact), onInsert: applyQuickReply, onSent: syncOpen });
    }

    function applyQuickReply(q) {
      if (!q) return closeQuickReplies();
      const ta = $('#text');
      // Fluxo (várias mensagens juntas): manda tudo na hora, na ordem.
      if (q.steps) {
        const steps = flowSteps(q, quickReplies);
        ta.value = '';
        ta.dispatchEvent(new Event('input'));
        closeQuickReplies();
        if (!steps.length) return toast('Este fluxo está vazio. Edite em Respostas rápidas.', 'error');
        sendReplyFlow(contact, steps, (t) => fillVars(t, contact)).then(() => { toast('Fluxo enviado.'); syncOpen(); }).catch((e) => toast(e.message, 'error'));
        return;
      }
      ta.value = fillVars(q.body, contact);
      ta.dispatchEvent(new Event('input'));
      closeQuickReplies();
      if (q.media_id) {
        attach = { media_id: q.media_id, name: q.media_name || 'arquivo', mime: q.media_mime || '' };
        renderComposerBar();
      }
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    }

    // ---------- gravação de voz ----------
    async function startRecording() {
      if (rec) return;
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        return toast('Este navegador não grava áudio.', 'error');
      }
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch {
        return toast('Sem acesso ao microfone. Libere o microfone para este site no navegador.', 'error');
      }
      const type = ['audio/ogg;codecs=opus', 'audio/webm;codecs=opus', 'audio/webm'].find((t) => MediaRecorder.isTypeSupported(t));
      const recorder = new MediaRecorder(stream, type ? { mimeType: type } : {});
      const chunks = [];
      recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      recorder.start(250);
      const started = Date.now();
      rec = { recorder, stream, chunks, started, timer: setInterval(() => {
        const s = Math.floor((Date.now() - started) / 1000);
        const el = $('#recTime');
        if (el) el.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
        if (s >= 300) stopRecording(true); // até 5 minutos
      }, 250) };
      $('#composer').hidden = true;
      $('#recBar').hidden = false;
    }

    function stopRecording(send) {
      if (!rec) return;
      const { recorder, stream, chunks, timer, started } = rec;
      rec = null;
      clearInterval(timer);
      const target = contact;
      const quoted = replyTo;
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        if (!send) return;
        if (Date.now() - started < 800) return toast('Áudio curto demais.', 'error');
        const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
        const ext = blob.type.includes('ogg') ? 'ogg' : 'webm';
        try {
          const m = await uploadBlob(blob, `audio-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.${ext}`);
          await api(`/chats/${target.id}/media`, { method: 'POST', body: { media_id: m.id, as_voice: true, quoted_id: quoted?.id } });
          syncOpen();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
      recorder.stop();
      if ($('#composer')) {
        $('#composer').hidden = false;
        $('#recBar').hidden = true;
      }
      if (send && quoted) {
        replyTo = null;
        renderComposerBar();
      }
    }

    // ---------- painel lateral ----------
    function renderInfo() {
      const info = $('#info');
      info.hidden = false;
      const st = stageOf(contact);
      const stageText = { bot: 'Robô respondendo', paused: 'Robô pausado', waiting: 'Aguardando atendente', open: 'Em atendimento' }[st];
      const fields = Object.entries(fieldsOf(contact));
      info.hidden = !infoOpen;
      info.innerHTML = `
        <button class="btn btn-ghost btn-icon info-close" id="infoClose" title="Fechar detalhes" aria-label="Fechar detalhes">${icon('x')}</button>
        <div class="avatar">${esc(initials(contactName(contact)))}${avatarImg(contact)}</div>
        <h3>${esc(contactName(contact))}</h3>
        <div class="phone">${esc(formatPhone(contact.phone))}</div>
        <div class="info-row">
          <div><div style="font-weight:600">${stageText}</div><div class="small muted">${contact.is_lead ? 'Marcado como lead · ' : ''}Automações ${contact.bot_paused || contact.in_service ? 'pausadas' : 'ativas'}</div></div>
          <label class="switch" title="Robô ativo"><input type="checkbox" id="botToggle" ${contact.bot_paused || contact.in_service ? '' : 'checked'} /><span></span></label>
        </div>
        <div class="info-row" style="display:block">
          <div class="field"><label for="cName">Nome</label><input class="input" id="cName" value="${esc(contact.name || '')}" placeholder="Nome do contato" /></div>
          <div class="field"><label for="cTags">Etiquetas</label>
            ${contact.tags ? `<div class="tags" style="margin-bottom:6px">${tagChips(contact.tags, tags)}</div>` : ''}
            <input class="input" id="cTags" list="chatTagList" value="${esc(contact.tags)}" placeholder="ex.: lead, cliente" /><span class="hint">Separe por vírgula.</span>
            <datalist id="chatTagList">${tags.map((t) => `<option value="${esc(t.name)}">`).join('')}</datalist>
          </div>
          <div class="field" style="margin:0"><label for="cNotes">Anotações</label><textarea class="textarea" id="cNotes" placeholder="Algo importante sobre este cliente…">${esc(contact.notes)}</textarea></div>
        </div>
        ${fields.length ? `<div class="info-row" style="display:block">
          <div style="font-weight:600;margin-bottom:8px">Variáveis dos fluxos</div>
          <dl class="vars">${fields.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
        </div>` : ''}`;
      $('#infoClose').onclick = () => setInfo(false);
      $('#botToggle').onchange = (e) => patch({ bot_paused: !e.target.checked });
      for (const [id, key] of [['#cName', 'name'], ['#cTags', 'tags'], ['#cNotes', 'notes']]) {
        $(id).addEventListener('change', (e) => patch({ [key]: e.target.value }, 'Contato salvo.'));
      }
    }

    // Detalhes do lead: abrem pelo menu ⋯ e a escolha fica guardada.
    function setInfo(on) {
      infoOpen = on;
      localStorage.setItem('zayed_chat_info', on ? '1' : '0');
      wrap.classList.toggle('no-info', !on);
      $('#info').hidden = !on;
      renderHead();
    }

    async function patch(body, okMsg) {
      try {
        const c = await api(`/contacts/${contact.id}`, { method: 'PATCH', body });
        applyContact(c);
        if (okMsg) toast(okMsg);
        else if ('bot_paused' in body) toast(c.bot_paused ? 'Robô pausado nesta conversa.' : 'Robô reativado.');
      } catch (e) {
        toast(e.message, 'error');
      }
    }

    function applyContact(c) {
      const i = chats.findIndex((x) => x.id === c.id);
      if (i >= 0) chats[i] = { ...chats[i], ...c };
      else if (c.last_message_at && !c.is_test) chats.unshift(c);
      if (contact && contact.id === c.id) {
        const before = JSON.stringify([contact.bot_paused, contact.in_service, contact.service_taken, contact.archived, contact.tags, contact.fields, contact.is_lead, contact.assigned_to, contact.last_agent]);
        const oldAvatar = `${contact.avatar}|${contact.avatar_at}`;
        contact = { ...contact, ...c };
        if (oldAvatar !== `${contact.avatar}|${contact.avatar_at}`) {
          // A foto de perfil chegou ou mudou: atualiza o topo, o painel e os áudios.
          const ha = $('#headAvatar');
          if (ha) { ha.querySelector('.av-img')?.remove(); ha.insertAdjacentHTML('beforeend', avatarImg(contact)); }
          if (!$('#info').hidden && !$('#info').contains(document.activeElement)) renderInfo();
          if (messages.some((m) => m.direction === 'in' && m.media?.mime?.startsWith('audio/'))) rerenderMessages(true);
        }
        const after = JSON.stringify([contact.bot_paused, contact.in_service, contact.service_taken, contact.archived, contact.tags, contact.fields, contact.is_lead, contact.assigned_to, contact.last_agent]);
        const head = $('.chat-head .name');
        if (head) head.innerHTML = `${esc(contactName(contact))} <span id="headSvc">${svcTag(contact, true)}</span>`;
        paintHeadStatus();
        if (before !== after) {
          renderHead();
          // Não redesenha o painel enquanto a pessoa digita nele.
          if (!$('#info').contains(document.activeElement)) renderInfo();
        }
      }
      renderList();
    }

    async function service(action) {
      const take = action === 'take';
      const ok = await modal({
        title: take ? 'Assumir atendimento' : 'Devolver ao robô',
        text: take
          ? 'O robô para de responder esta conversa até você finalizar.'
          : 'A conversa volta para o robô. As automações voltam a responder este contato.',
        body: `<div class="field"><label>Mensagem para o cliente (opcional)</label><textarea class="textarea" name="message" rows="3" placeholder="${take ? 'Olá! Aqui é da equipe, já vou te ajudar.' : 'Obrigado pelo contato! Qualquer coisa, é só chamar.'}"></textarea></div>`,
        confirm: take ? 'Assumir' : 'Devolver ao robô',
        onConfirm: async (f) => {
          const c = await api(`/chats/${contact.id}/service`, { method: 'POST', body: { action, message: fillVars(f.message.value, contact) } });
          applyContact(c);
        },
      });
      if (ok) toast(take ? 'Você assumiu a conversa.' : 'O robô voltou a atender esta conversa.');
    }

    async function open(id) {
      openId = id;
      if (rec) stopRecording(false);
      renderList();
      $('#mainPane').innerHTML = '<div class="loading">Carregando conversa…</div>';
      try {
        const data = await api(`/chats/${id}/messages`);
        if (openId !== id) return;
        contact = data.contact;
        messages = data.messages;
        events = data.events || [];
        win = data.window || null;
        hasOlder = messages.length >= 100;
        renderOpen();
        drawWin();
        markRead();
      } catch (e) {
        toast(e.message, 'error');
        renderEmptyMain();
      }
    }

    async function loadOlder() {
      if (!messages.length) return;
      const box = $('#msgs');
      const fromBottom = box.scrollHeight - box.scrollTop;
      const data = await api(`/chats/${contact.id}/messages?before=${messages[0].id}`);
      messages = [...data.messages, ...messages];
      events = [...(data.events || []), ...events.filter((e) => !(data.events || []).some((x) => x.id === e.id))];
      hasOlder = data.messages.length >= 100;
      box.innerHTML = messagesHtml();
      box.scrollTop = box.scrollHeight - fromBottom;
    }

    async function markRead() {
      if (!contact) return;
      const c = chats.find((x) => x.id === contact.id);
      if (c?.unread) {
        c.unread = 0;
        renderList();
      }
      await api(`/chats/${contact.id}/read`, { method: 'POST' }).catch(() => {});
      ctx.refreshBadges();
    }

    // ---------- eventos da tela ----------
    $('#q').addEventListener('input', (e) => {
      view.q = e.target.value;
      renderList();
    });
    $('#tabs').onclick = (e) => {
      const b = e.target.closest('[data-tab]');
      if (!b) return;
      view.tab = b.dataset.tab;
      renderList();
    };
    $('#filterBtn').onclick = () => openFilter($('#filterPop').hidden);
    $('#filterClear').onclick = () => {
      Object.assign(view, NO_FILTER);
      localStorage.setItem('zayed_chat_num', '0');
      if (!$('#filterPop').hidden) renderFilterPop();
      renderList();
    };
    $('#archBtn').onclick = () => {
      view.tab = view.tab === 'archived' ? 'all' : 'archived';
      renderList();
    };
    $('#filterPop').addEventListener('click', (e) => {
      if (e.target.closest('[data-fp-close]')) return openFilter(false);
      const t = e.target.closest('[data-fp-tag]');
      if (!t) return;
      const name = t.dataset.fpTag;
      const has = view.tags.some((x) => x.toLowerCase() === name.toLowerCase());
      view.tags = has ? view.tags.filter((x) => x.toLowerCase() !== name.toLowerCase()) : [...view.tags, name];
      t.classList.toggle('on', !has);
      renderList();
    });
    $('#filterPop').addEventListener('change', (e) => {
      const k = e.target.dataset.fp;
      if (!k) return;
      if (k === 'today' || k === 'unread') view[k] = e.target.checked;
      else if (k === 'num' || k === 'flow') view[k] = Number(e.target.value) || 0;
      else view[k] = e.target.value;
      if (k === 'num') localStorage.setItem('zayed_chat_num', String(view.num));
      renderList();
    });
    document.addEventListener('mousedown', (e) => {
      if (!$('#filterPop') || $('#filterPop').hidden) return;
      if (!e.target.closest('#filterPop, #filterBtn')) openFilter(false);
    });
    $('#items').addEventListener('click', (e) => {
      const hb = e.target.closest('[data-hist]');
      if (hb) return showHistory(Number(hb.dataset.hist));
      const item = e.target.closest('.chat-item');
      if (!item) return;
      const id = Number(item.dataset.id);
      history.pushState({}, '', url(`/app/conversas/${id}`));
      open(id);
    });

    $('#mainPane').addEventListener('click', async (e) => {
      if (!contact) return;
      const t = e.target;
      if (t.closest('#back')) return leaveChat();
      if (t.closest('#older')) return loadOlder().catch((err) => toast(err.message, 'error'));
      if (t.closest('#resumeBot')) return patch({ bot_paused: false });
      const svc = t.closest('[data-svc]');
      if (svc) return service(svc.dataset.svc);
      if (t.closest('#runFlow')) return dispatchFlow(contact);
      if (t.closest('#closeChat')) return leaveChat();
      if (t.closest('#more')) {
        const menu = $('#moreMenu');
        menu.hidden = !menu.hidden;
        $('#tagSub').hidden = true;
        return;
      }
      const tg = t.closest('[data-tag]');
      if (tg) {
        const list = parseTagList(contact.tags);
        const has = list.some((x) => x.toLowerCase() === tg.dataset.tag.toLowerCase());
        const next = has ? list.filter((x) => x.toLowerCase() !== tg.dataset.tag.toLowerCase()) : [...list, tg.dataset.tag];
        await patch({ tags: next.join(', ') }, has ? `Etiqueta "${tg.dataset.tag}" removida.` : `Etiqueta "${tg.dataset.tag}" adicionada.`);
        return;
      }
      const mi = t.closest('[data-m]');
      if (mi) {
        if (mi.dataset.m === 'tags') {
          $('#tagSub').hidden = !$('#tagSub').hidden;
          mi.classList.toggle('open', !$('#tagSub').hidden);
          return;
        }
        $('#moreMenu').hidden = true;
        try {
          if (mi.dataset.m === 'details') return setInfo(!infoOpen);
          if (mi.dataset.m === 'flow') return dispatchFlow(contact);
          if (mi.dataset.m === 'leave') return leaveChat();
          if (mi.dataset.m === 'history') return showHistory(contact.id);
          if (mi.dataset.m === 'newtag') {
            return modal({
              title: 'Nova etiqueta',
              body: '<div class="field"><label>Nome</label><input class="input" name="name" maxlength="30" placeholder="Ex.: comprou" /></div>',
              confirm: 'Criar e adicionar',
              onConfirm: async (f) => {
                const name = f.name.value.trim();
                if (!name) throw new Error('Dê um nome à etiqueta.');
                await patch({ tags: [...parseTagList(contact.tags), name].join(', ') }, `Etiqueta "${name}" adicionada.`);
                tags = await api('/tags').catch(() => tags);
                renderHead();
              },
            });
          }
          if (mi.dataset.m === 'unread') {
            applyContact(await api(`/chats/${contact.id}/unread`, { method: 'POST' }));
            toast('Marcada como não lida.');
            openId = null;
            contact = null;
            history.pushState({}, '', url('/app/conversas'));
            renderList();
            renderEmptyMain();
            ctx.refreshBadges();
          } else if (mi.dataset.m === 'archive') {
            const arch = !contact.archived;
            applyContact(await api(`/chats/${contact.id}/archive`, { method: 'POST', body: { archived: arch } }));
            toast(arch ? 'Conversa arquivada. Ela volta sozinha se o cliente mandar mensagem.' : 'Conversa desarquivada.');
          } else if (mi.dataset.m === 'assign') {
            const active = team.filter((m) => m.active);
            await modal({
              title: 'Transferir conversa',
              text: 'A pessoa recebe um pedido e escolhe aceitar ou recusar. Se aceitar, a conversa vai com todo o histórico: tudo o que já foi falado, as mídias e os arquivos.',
              body: `<div class="field"><label>Para quem</label><select class="input" name="member">
                <option value="">— ninguém (volta para a fila) —</option>
                ${active.map((m) => `<option value="${m.id}" ${m.id === contact.assigned_to ? 'selected' : ''}>${esc(m.name)}${m.id === me ? ' (você)' : ''}</option>`).join('')}</select></div>
                <div class="field"><label>Recado para quem vai receber <span class="hint">(opcional)</span></label><textarea class="textarea" name="note" rows="3" maxlength="500" placeholder="Ex.: cliente quer o kit azul, já mandei a tabela de preços."></textarea></div>`,
              confirm: 'Transferir',
              onConfirm: async (f) => {
                const r = await api(`/chats/${contact.id}/assign`, { method: 'POST', body: { member_id: Number(f.member.value) || null, note: f.note.value } });
                applyContact(r);
                syncOpen();
                if (r.pending) return void toast(`Pedido enviado para ${r.to_name}. A conversa continua com você até a pessoa aceitar.`);
                toast(Number(f.member.value) ? 'Conversa com você.' : 'Conversa devolvida para a fila.');
              },
            });
          } else if (mi.dataset.m === 'replies') {
            history.pushState({}, '', url('/app/configuracoes/respostas'));
            dispatchEvent(new PopStateEvent('popstate'));
          }
        } catch (err) {
          toast(err.message, 'error');
        }
        return;
      }
      const goto = t.closest('[data-goto]');
      if (goto) {
        const el = $(`#m${goto.dataset.goto}`);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          el.classList.add('flash');
          setTimeout(() => el.classList.remove('flash'), 1200);
        } else toast('Essa mensagem é mais antiga. Carregue as anteriores para ver.');
        return;
      }
      const act = t.closest('[data-act]');
      if (act) {
        const m = messages.find((x) => x.id === Number(act.closest('[data-mid]').dataset.mid));
        if (!m) return;
        const ta = $('#text');
        if (act.dataset.act === 'reply') {
          replyTo = m;
          editing = null;
          renderComposerBar();
          ta.focus();
        } else if (act.dataset.act === 'edit') {
          editing = m;
          replyTo = attach = null;
          ta.value = String(m.body || '').replace(/^\*(?:Consultora?|Atendente) [^\n]+:\*\n/, '').replace(/\n\n_(?:Consultora?|Atendente) [^\n]+_$/, '');
          ta.dispatchEvent(new Event('input'));
          renderComposerBar();
          ta.focus();
        } else if (act.dataset.act === 'delete') {
          const ok = await modal({
            title: 'Apagar mensagem?',
            text: 'Ela some para você e para o cliente. O WhatsApp só deixa apagar para todos por um tempo depois do envio.',
            confirm: 'Apagar para todos',
            danger: true,
            onConfirm: () => api(`/messages/${m.id}`, { method: 'DELETE' }),
          });
          if (ok) toast('Mensagem apagada.');
        }
      }
    });

    const closeMenus = (e) => {
      if (!e.target.closest('.menu-wrap')) $('#moreMenu') && ($('#moreMenu').hidden = true);
      if (!e.target.closest('#attachMenu, #attachBtn') && $('#attachMenu')) { $('#attachMenu').hidden = true; $('#attachBtn')?.classList.remove('on'); }
      if (qr.open && !e.target.closest('.composer-wrap')) closeQuickReplies();
    };
    document.addEventListener('click', closeMenus);
    $('#mainPane').addEventListener('click', (e) => {
      const q = e.target.closest('[data-qr]');
      if (q) applyQuickReply(quickReplies.find((x) => x.id === Number(q.dataset.qr)));
    });

    Promise.all([
      api('/chats'),
      api('/tags').catch(() => []),
      api('/quick-replies').catch(() => []),
      api('/team').catch(() => ({ members: [] })),
      api('/connections').catch(() => ({ connections: [] })),
      api('/flows').catch(() => []),
    ])
      .then(([rows, t, q, tm, cn, fl]) => {
        flowsList = (Array.isArray(fl) ? fl : fl?.flows || []).filter((f) => !f.archived).map((f) => ({ id: f.id, name: f.name }));
        chats = rows;
        tags = t;
        quickReplies = q;
        team = tm.members;
        numbers = cn.connections || [];
        renderNumFilter();
        renderTagFilter();
        renderList();
        if (openId) open(openId);
        else renderEmptyMain();
      })
      .catch((e) => ($('#items').innerHTML = `<div class="alert" style="margin:16px">${esc(e.message)}</div>`));

    // Conferência periódica (conversa aberta a cada 4 s, lista a cada 12 s), só com a aba visível.
    let tick = 0;
    const poll = setInterval(() => {
      if (document.hidden) return;
      tick++;
      if (contact) syncOpen();
      if (tick % 3 === 0) syncList();
      if (contact) paintHeadStatus();
    }, 4000);
    const onVisible = () => { if (!document.hidden) { syncOpen(); syncList(); } };
    document.addEventListener('visibilitychange', onVisible);

    return {
      destroy() {
        clearInterval(poll);
        document.removeEventListener('visibilitychange', onVisible);
        document.removeEventListener('click', closeMenus);
        if (rec) stopRecording(false);
      },
      onEvent(name, data) {
        if (name === 'contact') return applyContact(data.contact);
        if (name === 'contact_event') {
          if (contact && data.event.contact_id === contact.id && !events.some((e) => e.id === data.event.id)) {
            events.push(data.event);
            rerenderMessages(false);
          }
          return;
        }
        if (name === 'ack') {
          const m = contact && data.contact_id === contact.id && messages.find((x) => x.id === data.id);
          if (m) {
            m.ack = data.ack;
            const el = $(`#m${m.id} .ack`);
            if (el) el.outerHTML = ackIcon(m);
          }
          return;
        }
        if (name === 'message_update') {
          const i = contact ? messages.findIndex((x) => x.id === data.message.id) : -1;
          if (i >= 0) {
            messages[i] = data.message;
            const el = $(`#m${data.message.id}`);
            if (el) el.outerHTML = messageHtml(data.message);
          }
          return;
        }
        if (name === 'presence') {
          const i = chats.findIndex((x) => x.id === data.id);
          if (i >= 0) chats[i] = { ...chats[i], ...data };
          if (contact && contact.id === data.id) {
            contact = { ...contact, ...data };
            paintHeadStatus();
          }
          return renderList();
        }
        if (name !== 'message' || data.contact.is_test) return;
        const { message, contact: c } = data;
        const known = chats.find((x) => x.id === c.id);
        if (message.direction === 'in') notify(c, known);
        chats = [{ ...known, ...c }, ...chats.filter((x) => x.id !== c.id)];
        if (contact && c.id === contact.id) {
          contact = { ...contact, ...c };
          if (!messages.some((m) => m.id === message.id)) {
            messages.push(message);
            rerenderMessages(message.direction !== 'out');
          }
          if (message.direction === 'in') markRead();
          else renderList();
        } else {
          renderList();
        }
      },
    };
  },
};
