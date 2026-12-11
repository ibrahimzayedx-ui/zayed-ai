// Conversas: chat ao vivo com o WhatsApp (texto, arquivos, voz, respostas prontas e atendimento).
import { api, auth, apiUrl, url } from '../api.js?v=202612102316';
import { icon, esc, initials, contactName, formatPhone, timeLabel, clock, dayLabel, toast, modal, tagChips, parseDate } from '../ui.js?v=202612102316';
import { dispatchFlow } from '../dispatch.js?v=202612102316';

const TABS = [
  ['all', 'Todas'],
  ['mine', 'Minhas'],
  ['unread', 'Não lidas'],
  ['waiting', 'Aguardando'],
  ['open', 'Em atendimento'],
  ['bot', 'Robô'],
  ['archived', 'Arquivadas'],
];
const PERIODS = [
  ['', 'Qualquer data'],
  ['1', 'Hoje'],
  ['7', 'Últimos 7 dias'],
  ['30', 'Últimos 30 dias'],
];
const EDIT_WINDOW_MS = 15 * 60 * 1000;
const NL = String.fromCharCode(10);

/** Situação da conversa: robô, robô pausado, aguardando atendente ou em atendimento. */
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
    const numberName = (id) => (numbers.length > 1 ? numbers.find((n) => n.id === id)?.name || '' : '');
    let openId = params[0] ? Number(params[0]) : null;
    let contact = null;
    let messages = [];
    let hasOlder = false;
    const view = { q: '', tab: 'all', tag: '', period: '', num: Number(localStorage.getItem('zayed_chat_num')) || 0 };
    // Estado do campo de mensagem
    let replyTo = null; // mensagem sendo citada
    let editing = null; // mensagem sendo editada
    let attach = null; // { media_id, name, mime }
    let rec = null; // gravação de voz em andamento
    let qr = { open: false, list: [], index: 0 };

    root.innerHTML = `
      <div class="page page-full">
        <div class="chats" id="wrap">
          <section class="chat-list">
            <div class="chat-list-head">
              <h1>Conversas</h1>
              <div class="search">${icon('search')}<input class="input" id="q" placeholder="Buscar por nome, telefone ou mensagem" /></div>
              <div class="notify-row">
                ${icon('bell')}
                <select class="select select-sm" id="notifyMode" title="Quando avisar com som">
                  <option value="return">quando o lead voltar</option><option value="all">a cada mensagem</option><option value="none">nunca</option>
                </select>
                <button class="btn btn-sm btn-icon notify-mute" id="mute" title="Som"></button>
              </div>
              <div class="chat-tabs" id="tabs"></div>
              <div class="chat-filters">
                <select class="select select-sm" id="fNum" hidden title="Mostrar conversas de qual número"></select>
                <select class="select select-sm" id="fTag"><option value="">Todas as etiquetas</option></select>
                <select class="select select-sm" id="fPeriod">${PERIODS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>
              </div>
            </div>
            <div class="chat-items" id="items"><div class="loading">Carregando…</div></div>
          </section>
          <section class="chat-main" id="mainPane"></section>
          <aside class="chat-info" id="info" hidden></aside>
        </div>
      </div>`;

    const $ = (s) => root.querySelector(s);
    const wrap = $('#wrap');

    // ---------- aviso sonoro de mensagens ----------
    const NKEY = 'zayed_notify';
    const np = (() => {
      try {
        return { mode: 'return', muted: false, ...JSON.parse(localStorage.getItem(NKEY) || '{}') };
      } catch {
        return { mode: 'return', muted: false };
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
      $('#mute').title = off ? 'Escolha quando avisar para poder ligar o som'
        : np.muted ? 'Som desligado (clique para ligar)' : 'Som ligado (clique para silenciar)';
      localStorage.setItem(NKEY, JSON.stringify(np));
    };
    paintNotify();
    $('#notifyMode').onchange = (e) => {
      np.mode = e.target.value;
      paintNotify();
      if (np.mode !== 'none' && !np.muted) beep();
      if (np.mode !== 'none' && 'Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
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
    // "Quando o lead voltar": conversa nova ou que estava parada há mais de 1 hora.
    function notify(c, known) {
      if (np.mode === 'none') return;
      const open = contact && contact.id === c.id && document.hasFocus();
      if (open) return;
      const prev = known?.last_message_at ? parseDate(known.last_message_at) : null;
      const back = !known || !prev || Date.now() - prev.getTime() > 60 * 60 * 1000;
      if (np.mode === 'return' && !back) return;
      if (!np.muted) beep();
      if ('Notification' in window && Notification.permission === 'granted' && !document.hasFocus()) {
        try {
          new Notification(contactName(c), { body: c.last_message || 'Nova mensagem', icon: 'img/logo-mark.svg', tag: `c${c.id}` });
        } catch {}
      }
    }

    // ---------- lista ----------
    function inPeriod(c) {
      if (!view.period) return true;
      const d = parseDate(c.last_message_at);
      if (!d) return false;
      const start = new Date();
      start.setHours(0, 0, 0, 0);
      start.setDate(start.getDate() - (Number(view.period) - 1));
      return d >= start;
    }

    function matchesTab(c, tab) {
      if (tab === 'archived') return !!c.archived;
      if (c.archived) return false;
      if (tab === 'mine') return c.assigned_to === me;
      if (tab === 'unread') return c.unread > 0;
      if (tab === 'waiting' || tab === 'open') return stageOf(c) === tab;
      if (tab === 'bot') return stageOf(c) === 'bot';
      return true;
    }

    function baseFilter(c) {
      const q = view.q.trim().toLowerCase();
      if (q && !(contactName(c).toLowerCase().includes(q) || c.phone.includes(q) || String(c.last_message || '').toLowerCase().includes(q))) return false;
      if (view.num && c.connection_id !== view.num) return false;
      if (view.tag && !String(c.tags || '').split(',').some((t) => t.trim().toLowerCase() === view.tag.toLowerCase())) return false;
      return inPeriod(c);
    }

    function renderTabs() {
      const base = chats.filter(baseFilter);
      $('#tabs').innerHTML = TABS.map(([k, l]) => {
        const n = base.filter((c) => matchesTab(c, k)).length;
        const showCount = n && k !== 'all' && k !== 'bot' && k !== 'archived';
        return `<button class="${view.tab === k ? 'active' : ''}" data-tab="${k}">${l}${showCount ? ` <span class="count ${k === 'waiting' ? 'warn' : ''}">${n}</span>` : ''}</button>`;
      }).join('');
    }

    function renderList() {
      renderTabs();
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
          (c.assigned_to ? `<span class="who-chip">${icon('headset', 'mini')} ${esc(memberName(c.assigned_to))}</span>` : '') +
          (numberName(c.connection_id) ? `<span class="who-chip num" style="--nc:${numbers.find((n) => n.id === c.connection_id)?.color || '#10b981'}"><span class="dot"></span> ${esc(numberName(c.connection_id))}</span>` : '') +
          (c.tags ? `<div class="tags mini-tags">${tagChips(c.tags, tags)}</div>` : '');
        return `
        <div class="chat-item ${c.id === openId ? 'active' : ''}" data-id="${c.id}">
          <div class="avatar">${esc(initials(contactName(c)))}</div>
          <div class="meta">
            <div class="row"><span class="name">${esc(contactName(c))}</span><span class="time">${timeLabel(c.last_message_at)}</span></div>
            <div class="row"><span class="last">${esc(c.last_message || '')}</span>${c.unread ? `<span class="unread">${c.unread}</span>` : ''}</div>
            ${STAGE_BADGE[st] || chips ? `<div class="row-badges">${STAGE_BADGE[st]}${chips}</div>` : ''}
          </div>
        </div>`;
      }).join('');
    }

    // Filtro por número (chip): só aparece quando a conta tem mais de um número.
    function renderNumFilter() {
      const sel = $('#fNum');
      if (!numbers.some((n) => n.id === view.num)) view.num = 0;
      sel.hidden = numbers.length < 2;
      sel.innerHTML = `<option value="0">Todos os números</option>${numbers.map((n) => `<option value="${n.id}">${esc(n.name)}${n.phone ? ` · ${esc(formatPhone(n.phone))}` : ''}</option>`).join('')}`;
      sel.value = String(view.num);
      sel.classList.toggle('on', !!view.num);
    }

    function renderTagFilter() {
      const sel = $('#fTag');
      const cur = sel.value;
      sel.innerHTML = `<option value="">Todas as etiquetas</option>${tags.map((t) => `<option value="${esc(t.name)}">${esc(t.name)}</option>`).join('')}`;
      sel.value = tags.some((t) => t.name === cur) ? cur : '';
    }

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
      if (md.mime.startsWith('audio/')) return `<audio class="msg-audio" src="${url}" controls preload="metadata"></audio>`;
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
      const who = m.direction === 'out' ? (m.source === 'flow' ? `${icon('bot', 'mini')} robô · ` : m.sender_name ? `${esc(m.sender_name)} · ` : '') : '';
      if (m.deleted) {
        return `<div class="msg ${m.direction} deleted" id="m${m.id}">${icon('ban', 'mini')} Mensagem apagada<div class="info">${clock(m.created_at)}</div></div>`;
      }
      const canEdit = m.direction === 'out' && !m.media_id && !contact.is_test && Date.now() - parseDate(m.created_at) < EDIT_WINDOW_MS;
      const text = textOf(m);
      return `<div class="msg ${m.direction} ${m.source === 'flow' ? 'flow' : ''} ${m.media ? 'has-media' : ''}" id="m${m.id}" data-mid="${m.id}">
        <div class="msg-actions">
          <button type="button" data-act="reply" title="Responder">${icon('reply')}</button>
          ${canEdit ? `<button type="button" data-act="edit" title="Editar">${icon('edit')}</button>` : ''}
          ${m.direction === 'out' ? `<button type="button" data-act="delete" title="Apagar para todos">${icon('trash')}</button>` : ''}
        </div>
        ${quoteHtml(m.quoted)}${mediaHtml(m)}${text ? `<div class="msg-text">${waFormat(text)}</div>` : ''}
        <div class="info">${who}${m.edited ? 'editada · ' : ''}${clock(m.created_at)}${ackIcon(m)}</div>
      </div>`;
    }

    function messagesHtml() {
      let lastDay = '';
      const older = hasOlder ? '<button class="btn btn-sm btn-ghost older" id="older">Carregar mensagens anteriores</button>' : '';
      return older + messages.map((m) => {
        const day = dayLabel(m.created_at);
        const sep = day !== lastDay ? `<div class="day-sep">${day}</div>` : '';
        lastDay = day;
        return sep + messageHtml(m);
      }).join('');
    }

    function rerenderMessages(keepScroll = true) {
      const box = $('#msgs');
      if (!box) return;
      const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
      box.innerHTML = messagesHtml();
      if (!keepScroll || atBottom) scrollDown();
    }

    function scrollDown() {
      const box = $('#msgs');
      if (box) box.scrollTop = box.scrollHeight;
    }

    // ---------- conversa aberta ----------
    function stageBar() {
      const st = stageOf(contact);
      if (st === 'waiting') {
        return `<div class="stage-bar warn">${icon('headset')} <span>O cliente pediu um atendente. O robô está pausado.</span><button class="btn btn-sm btn-primary" data-svc="take">Assumir atendimento</button></div>`;
      }
      if (st === 'open') {
        const who = !contact.assigned_to || contact.assigned_to === me ? 'Você está atendendo' : `${esc(memberName(contact.assigned_to))} está atendendo`;
        return `<div class="stage-bar info">${icon('headset')} <span>${who} esta conversa. O robô está pausado.</span><button class="btn btn-sm" data-svc="finish">${icon('check')} Finalizar</button></div>`;
      }
      if (st === 'paused') {
        return `<div class="stage-bar warn">${icon('pause')} <span>Robô pausado nesta conversa.</span><button class="btn btn-sm" id="resumeBot">${icon('play')} Reativar robô</button></div>`;
      }
      return '';
    }

    function headActions() {
      const st = stageOf(contact);
      return `
        ${st === 'open' ? `<button class="btn btn-sm" data-svc="finish">${icon('check')} Finalizar</button>` : `<button class="btn btn-sm btn-primary" data-svc="take">${icon('headset')} Assumir</button>`}
        <button class="btn btn-ghost btn-icon" id="runFlow" title="Disparar automação">${icon('zap')}</button>
        <div class="menu-wrap">
          <button class="btn btn-ghost btn-icon" id="more" title="Mais opções">${icon('more')}</button>
          <div class="dropdown" id="moreMenu" hidden>
            <button type="button" data-m="unread">${icon('mail')} Marcar como não lida</button>
            <button type="button" data-m="archive">${icon('archive')} ${contact.archived ? 'Desarquivar' : 'Arquivar conversa'}</button>
            ${team.length > 1 ? `<button type="button" data-m="assign">${icon('users')} Transferir conversa</button>` : ''}
            <hr />
            <button type="button" data-m="replies">${icon('zap')} Respostas prontas</button>
          </div>
        </div>`;
    }

    function headSub() {
      const parts = [esc(formatPhone(contact.phone))];
      if (numberName(contact.connection_id)) parts.push(`número ${esc(numberName(contact.connection_id))}`);
      if (contact.assigned_to) parts.push(`com ${esc(memberName(contact.assigned_to))}`);
      return parts.join(' · ');
    }

    function renderHead() {
      const el = $('.chat-head .actions');
      if (el) el.innerHTML = headActions();
      const sub = $('#headSub');
      if (sub) sub.innerHTML = headSub();
      const bar = $('#stageBar');
      if (bar) bar.innerHTML = stageBar();
    }

    function renderOpen() {
      wrap.classList.add('has-open');
      wrap.classList.remove('no-info');
      replyTo = editing = attach = null;
      $('#mainPane').innerHTML = `
        <div class="chat-head">
          <button class="btn btn-ghost btn-icon" id="back" aria-label="Voltar">${icon('arrowLeft')}</button>
          <div class="avatar">${esc(initials(contactName(contact)))}</div>
          <div class="meta">
            <div class="name">${esc(contactName(contact))}</div>
            <div class="small muted" id="headSub">${headSub()}</div>
          </div>
          <div class="actions">${headActions()}</div>
        </div>
        <div id="stageBar">${stageBar()}</div>
        <div class="messages" id="msgs">${messagesHtml()}</div>
        <div class="composer-wrap">
          <div class="qr-pop" id="qrPop" hidden></div>
          <div class="composer-bar" id="cBar" hidden></div>
          <form class="composer" id="composer">
            <input type="file" id="fileIn" hidden accept="image/*,video/*,audio/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.zip,.txt,.csv" />
            <button class="btn btn-ghost btn-icon" type="button" id="attachBtn" title="Enviar arquivo">${icon('paperclip')}</button>
            <textarea class="textarea" id="text" rows="1" placeholder="Mensagem… digite / para respostas prontas"></textarea>
            <button class="btn btn-ghost btn-icon" type="button" id="micBtn" title="Gravar áudio">${icon('mic')}</button>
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

      $('#attachBtn').onclick = () => $('#fileIn').click();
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

      $('#micBtn').onclick = startRecording;
      $('#recCancel').onclick = () => stopRecording(false);
      $('#recSend').onclick = () => stopRecording(true);
      ta.focus();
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
              <span>${q.media_name ? `${icon('paperclip', 'mini')} ${esc(q.media_name)} · ` : ''}${esc(fillVars(q.body, contact).slice(0, 90))}</span>
            </button>`).join('')
          : `<div class="qr-empty">${quickReplies.length ? 'Nenhuma resposta com esse atalho.' : 'Você ainda não tem respostas prontas.'}</div>`
      }<a class="qr-manage" href="/app/configuracoes/respostas" data-link>${icon('edit', 'mini')} Gerenciar respostas prontas</a>`;
    }

    function closeQuickReplies() {
      qr.open = false;
      renderQuickReplies();
    }

    function applyQuickReply(q) {
      if (!q) return closeQuickReplies();
      const ta = $('#text');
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
      info.innerHTML = `
        <div class="avatar">${esc(initials(contactName(contact)))}</div>
        <h3>${esc(contactName(contact))}</h3>
        <div class="phone">${esc(formatPhone(contact.phone))}</div>
        <div class="info-row">
          <div><div style="font-weight:600">${stageText}</div><div class="small muted">${contact.is_lead ? 'Marcado como lead · ' : ''}Automações ${contact.bot_paused ? 'pausadas' : 'ativas'}</div></div>
          <label class="switch" title="Robô ativo"><input type="checkbox" id="botToggle" ${contact.bot_paused ? '' : 'checked'} /><span></span></label>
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
      $('#botToggle').onchange = (e) => patch({ bot_paused: !e.target.checked });
      for (const [id, key] of [['#cName', 'name'], ['#cTags', 'tags'], ['#cNotes', 'notes']]) {
        $(id).addEventListener('change', (e) => patch({ [key]: e.target.value }, 'Contato salvo.'));
      }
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
        const before = JSON.stringify([contact.bot_paused, contact.in_service, contact.service_taken, contact.archived, contact.tags, contact.fields, contact.is_lead, contact.assigned_to]);
        contact = { ...contact, ...c };
        const after = JSON.stringify([contact.bot_paused, contact.in_service, contact.service_taken, contact.archived, contact.tags, contact.fields, contact.is_lead, contact.assigned_to]);
        const head = $('.chat-head .name');
        if (head) head.textContent = contactName(contact);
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
        title: take ? 'Assumir atendimento' : 'Finalizar atendimento',
        text: take
          ? 'O robô para de responder esta conversa até você finalizar.'
          : 'A conversa volta para o robô. As automações voltam a responder este contato.',
        body: `<div class="field"><label>Mensagem para o cliente (opcional)</label><textarea class="textarea" name="message" rows="3" placeholder="${take ? 'Olá! Aqui é da equipe, já vou te ajudar.' : 'Obrigado pelo contato! Qualquer coisa, é só chamar.'}"></textarea></div>`,
        confirm: take ? 'Assumir' : 'Finalizar',
        onConfirm: async (f) => {
          const c = await api(`/chats/${contact.id}/service`, { method: 'POST', body: { action, message: fillVars(f.message.value, contact) } });
          applyContact(c);
        },
      });
      if (ok) toast(take ? 'Você assumiu a conversa.' : 'Atendimento finalizado.');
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
        hasOlder = messages.length >= 100;
        renderOpen();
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
    $('#fNum').onchange = (e) => {
      view.num = Number(e.target.value) || 0;
      localStorage.setItem('zayed_chat_num', String(view.num));
      e.target.classList.toggle('on', !!view.num);
      renderList();
    };
    $('#fTag').onchange = (e) => {
      view.tag = e.target.value;
      renderList();
    };
    $('#fPeriod').onchange = (e) => {
      view.period = e.target.value;
      renderList();
    };
    $('#items').addEventListener('click', (e) => {
      const item = e.target.closest('.chat-item');
      if (!item) return;
      const id = Number(item.dataset.id);
      history.pushState({}, '', url(`/app/conversas/${id}`));
      open(id);
    });

    $('#mainPane').addEventListener('click', async (e) => {
      if (!contact) return;
      const t = e.target;
      if (t.closest('#back')) {
        openId = null;
        contact = null;
        history.pushState({}, '', url('/app/conversas'));
        renderList();
        return renderEmptyMain();
      }
      if (t.closest('#older')) return loadOlder().catch((err) => toast(err.message, 'error'));
      if (t.closest('#resumeBot')) return patch({ bot_paused: false });
      const svc = t.closest('[data-svc]');
      if (svc) return service(svc.dataset.svc);
      if (t.closest('#runFlow')) return dispatchFlow(contact);
      if (t.closest('#more')) {
        const menu = $('#moreMenu');
        menu.hidden = !menu.hidden;
        return;
      }
      const mi = t.closest('[data-m]');
      if (mi) {
        $('#moreMenu').hidden = true;
        try {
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
              text: 'A conversa passa a aparecer em "Minhas" para essa pessoa.',
              body: `<div class="field"><label>Para quem</label><select class="input" name="member">
                <option value="">— ninguém (volta para a fila) —</option>
                ${active.map((m) => `<option value="${m.id}" ${m.id === contact.assigned_to ? 'selected' : ''}>${esc(m.name)}${m.id === me ? ' (você)' : ''}</option>`).join('')}</select></div>`,
              confirm: 'Transferir',
              onConfirm: async (f) => {
                applyContact(await api(`/chats/${contact.id}/assign`, { method: 'POST', body: { member_id: Number(f.member.value) || null } }));
                toast('Conversa transferida.');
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
          ta.value = m.body;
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
    ])
      .then(([rows, t, q, tm, cn]) => {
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

    return {
      destroy() {
        document.removeEventListener('click', closeMenus);
        if (rec) stopRecording(false);
      },
      onEvent(name, data) {
        if (name === 'contact') return applyContact(data.contact);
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
