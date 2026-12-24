// Janela "Enviar" do chat: escolhe um fluxo, texto, áudio, imagem, vídeo ou documento e manda para o contato.
import { api, url } from './api.js?v=202612240206';
import { icon, esc, toast, modal, contactName } from './ui.js?v=202612240206';

const CATS = [
  ['flow', 'Fluxos', 'flow'],
  ['funnel', 'Funis', 'filter'],
  ['auto', 'Automações', 'zap'],
  ['text', 'Textos', 'message'],
  ['audio', 'Áudios', 'mic'],
  ['image', 'Imagens', 'image'],
  ['video', 'Vídeos', 'video'],
  ['doc', 'Documentos', 'file'],
];

const kindOf = (q) => {
  if (q.steps) return 'flow';
  if (!q.media_id) return 'text';
  const m = q.media_mime || '';
  if (m.startsWith('audio/')) return 'audio';
  if (m.startsWith('image/')) return 'image';
  if (m.startsWith('video/')) return 'video';
  return 'doc';
};

/** Manda as mensagens de um fluxo de atalhos (ex.: texto + áudio), uma atrás da outra, na ordem. */
export async function sendReplyFlow(contact, steps, fill = (t) => t) {
  for (const [i, s] of steps.entries()) {
    if (i) await new Promise((r) => setTimeout(r, 1200));
    if (s.media_id) {
      const audio = String(s.media_mime || '').startsWith('audio/');
      await api(`/chats/${contact.id}/media`, { method: 'POST', body: { media_id: s.media_id, caption: fill(s.body || ''), as_voice: audio } });
    } else {
      await api(`/chats/${contact.id}/messages`, { method: 'POST', body: { body: fill(s.body) } });
    }
  }
}
/** Itens de um fluxo de atalhos: { q: id } (atalho já criado) ou { body, media_id } (mensagem própria). Aceita o formato antigo "12,15". */
export function parseSteps(steps) {
  const s = String(steps || '');
  if (!s) return [];
  if (s.startsWith('[')) {
    try { return JSON.parse(s); } catch { return []; }
  }
  return s.split(',').map(Number).filter(Boolean).map((q) => ({ q }));
}
/** Mensagens prontas para mandar (atalho trocado pelo conteúdo dele). */
export const flowSteps = (q, replies) => parseSteps(q?.steps).map((x) => (x.q ? replies.find((r) => r.id === x.q) : x)).filter(Boolean);
/** Nome curto de um item: "/atalho" ou o tipo (Texto, Áudio, Foto...). */
export function stepLabel(x) {
  if (x.shortcut) return `/${x.shortcut}`;
  const m = x.media_mime || '';
  if (!x.media_id) return `Texto: ${String(x.body || '').replace(/\s+/g, ' ').slice(0, 30)}`;
  return `${m.startsWith('audio/') ? 'Áudio' : m.startsWith('image/') ? 'Foto' : m.startsWith('video/') ? 'Vídeo' : 'Arquivo'}: ${x.media_name || ''}`;
}

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

/**
 * Abre a janela. `fill(text)` troca as variáveis pelo dado do contato;
 * `onInsert(reply)` coloca a resposta no campo de mensagem sem enviar.
 */
export async function openSendPicker({ contact, fill = (t) => t, onInsert, onSent }) {
  if (document.querySelector('.sp-back')) return;
  const st = {
    field: localStorage.getItem('zayed_sp_field') === '1',
    confirm: localStorage.getItem('zayed_sp_confirm') !== '0',
    profile: localStorage.getItem('zayed_sp_profile') || '',
    cat: localStorage.getItem('zayed_sp_cat') || '',
    q: '',
    index: 0,
    items: [],
    profiles: [],
  };

  const back = document.createElement('div');
  back.className = 'modal-back sp-back';
  back.innerHTML = `
    <div class="sp card" role="dialog" aria-label="Enviar">
      <div class="sp-head">
        <h2>Enviar <span class="muted">(Ctrl+Enter)</span></h2>
        <label class="sp-opt"><input type="checkbox" id="spField" ${st.field ? 'checked' : ''} /> Texto vai para o campo, sem enviar</label>
        <label class="sp-opt"><input type="checkbox" id="spConfirm" ${st.confirm ? 'checked' : ''} /> Confirmar antes de enviar</label>
        <button type="button" class="btn btn-ghost btn-icon" id="spClose" aria-label="Fechar">${icon('x')}</button>
      </div>
      <div class="sp-bar">
        <div class="search"><span>${icon('search')}</span><input class="input" id="spSearch" placeholder="Buscar texto, áudio, fluxo..." autocomplete="off" /></div>
        <label class="sp-prof">${icon('user')}<select class="select" id="spProfile"><option value="">Todos os perfis</option></select></label>
      </div>
      <div class="sp-body">
        <div class="sp-side">
          <nav class="sp-nav" id="spNav"></nav>
          <div class="sp-keys"><span>↑↓ navegar</span><span>⏎ enviar · esc fechar</span></div>
        </div>
        <div class="sp-list" id="spList"><div class="loading">Carregando…</div></div>
      </div>
    </div>`;
  document.body.appendChild(back);
  const $ = (s) => back.querySelector(s);
  const close = () => back.remove();

  try {
    const [replies, flows, profiles] = await Promise.all([
      api('/quick-replies'),
      api('/flows').catch(() => []),
      api('/qr-profiles').catch(() => []),
    ]);
    st.profiles = profiles;
    st.items = [
      // Automações (ativas e rascunhos): as da pasta de funil vão em "Funis", o resto em "Automações".
      ...flows.filter((f) => !f.archived).sort((a, b) => b.active - a.active).map((f) => ({
        kind: /funil|funis|funnel/i.test(f.folder || '') ? 'funnel' : 'auto',
        id: f.id,
        title: f.name,
        sub: [f.active ? 'Ativo' : 'Pausado', `${f.nodes} blocos`, f.own_of ? f.own_of.label : f.connection_id ? '' : 'Todos os números'].filter(Boolean).join(' · '),
        flow: f,
      })),
      // "Fluxos" são os atalhos que juntam várias mensagens (ex.: texto + áudio) mandadas de uma vez.
      ...replies.map((q) => ({
        kind: kindOf(q),
        id: q.id,
        title: `/${q.shortcut}`,
        sub: q.steps
          ? `${flowSteps(q, replies).length} mensagens de uma vez: ${flowSteps(q, replies).map(stepLabel).join(' + ')}`
          : q.media_id ? [q.media_name, q.body].filter(Boolean).join(' · ') : q.body,
        steps: q.steps ? flowSteps(q, replies) : [],
        profile: q.profile_id,
        reply: q,
      })),
    ];
  } catch (e) {
    $('#spList').innerHTML = `<div class="alert">${esc(e.message)}</div>`;
    return;
  }
  if (st.profile && !st.profiles.some((p) => String(p.id) === st.profile)) st.profile = '';
  $('#spProfile').innerHTML += st.profiles.map((p) => `<option value="${p.id}" ${String(p.id) === st.profile ? 'selected' : ''}>${esc(p.name)}</option>`).join('');

  const visible = () => {
    const term = norm(st.q);
    return st.items.filter((it) =>
      (it.kind === 'auto' || it.kind === 'funnel' || !st.profile || String(it.profile) === st.profile) &&
      (!term || norm(it.title).includes(term) || norm(it.sub).includes(term)));
  };

  function render() {
    const all = visible();
    const count = Object.fromEntries(CATS.map(([k]) => [k, all.filter((it) => it.kind === k).length]));
    // Na busca, pula para a primeira categoria que tem resultado.
    if (!st.cat || (st.q && !count[st.cat])) st.cat = (CATS.find(([k]) => count[k]) || CATS[0])[0];
    $('#spNav').innerHTML = CATS.map(([k, label, ic]) => `
      <button type="button" data-cat="${k}" class="${k === st.cat ? 'active' : ''}">${icon(ic)}<span>${label}</span>${count[k] ? `<small>${count[k]}</small>` : ''}</button>`).join('');
    const list = all.filter((it) => it.kind === st.cat);
    st.list = list;
    st.index = Math.min(st.index, Math.max(0, list.length - 1));
    const ic = CATS.find(([k]) => k === st.cat)[2];
    $('#spList').innerHTML = list.length
      ? list.map((it, i) => `
        <button type="button" class="sp-item ${i === st.index ? 'active' : ''}" data-i="${i}">
          <span class="sp-ico">${icon(ic)}</span>
          <span class="sp-txt"><b>${esc(it.title)}</b><span>${esc(String(it.sub || '').slice(0, 140))}</span></span>
          <span class="sp-go">${icon('send')}</span>
        </button>`).join('')
      : `<div class="sp-empty">${st.q ? 'Nada encontrado com essa busca.' : 'Nada aqui ainda.'}${
        ['text', 'audio', 'image', 'video', 'doc'].includes(st.cat) && !st.q ? '<br /><a href="#" data-manage>Criar em Respostas rápidas</a>' : ''}</div>`;
    $('#spList .sp-item.active')?.scrollIntoView({ block: 'nearest' });
  }

  async function confirmIt(text) {
    if (!st.confirm) return true;
    const p = modal({ title: 'Enviar agora?', text, confirm: 'Enviar' });
    setTimeout(() => document.querySelector('.modal-back:not(.sp-back):last-of-type [type=submit]')?.focus(), 0);
    return p;
  }

  async function pick(it) {
    if (!it) return;
    const who = contactName(contact);
    try {
      if (it.kind === 'auto' || it.kind === 'funnel') {
        if (contact.bot_paused) throw new Error('O robô está pausado nesta conversa. Reative o robô ou finalize o atendimento antes de disparar.');
        if (!(await confirmIt(`Disparar ${it.kind === 'funnel' ? 'o funil' : 'a automação'} "${it.title}" para ${who}?`))) return $('#spSearch').focus();
        await api(`/flows/${it.id}/run`, { method: 'POST', body: { contact_id: contact.id } });
        toast(it.kind === 'funnel' ? 'Funil disparado.' : 'Automação disparada.');
        setTimeout(() => onSent?.(), 1500);
        return close();
      }
      const q = it.reply;
      if (it.kind === 'flow') {
        if (!it.steps.length) throw new Error('Este fluxo está vazio. Edite em Respostas rápidas.');
        if (!(await confirmIt(`Enviar o fluxo ${it.title} (${it.steps.length} mensagens) para ${who}?`))) return $('#spSearch').focus();
        close();
        await sendReplyFlow(contact, it.steps, fill);
        toast('Fluxo enviado.');
        onSent?.();
        return;
      }
      if (it.kind === 'text' && st.field) {
        onInsert?.(q);
        return close();
      }
      if (!(await confirmIt(`Enviar ${it.title} para ${who}?`))) return $('#spSearch').focus();
      if (q.media_id) {
        await api(`/chats/${contact.id}/media`, { method: 'POST', body: { media_id: q.media_id, caption: fill(q.body || ''), as_voice: it.kind === 'audio' } });
      } else {
        await api(`/chats/${contact.id}/messages`, { method: 'POST', body: { body: fill(q.body) } });
      }
      toast('Enviado.');
      close();
      onSent?.();
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  $('#spClose').onclick = close;
  back.addEventListener('mousedown', (e) => e.target === back && close());
  $('#spField').onchange = (e) => { st.field = e.target.checked; localStorage.setItem('zayed_sp_field', st.field ? '1' : '0'); };
  $('#spConfirm').onchange = (e) => { st.confirm = e.target.checked; localStorage.setItem('zayed_sp_confirm', st.confirm ? '1' : '0'); };
  $('#spProfile').onchange = (e) => { st.profile = e.target.value; localStorage.setItem('zayed_sp_profile', st.profile); st.index = 0; render(); };
  $('#spSearch').oninput = (e) => { st.q = e.target.value; st.index = 0; render(); };
  $('#spNav').onclick = (e) => {
    const b = e.target.closest('[data-cat]');
    if (!b) return;
    st.cat = b.dataset.cat;
    localStorage.setItem('zayed_sp_cat', st.cat);
    st.index = 0;
    render();
    $('#spSearch').focus();
  };
  $('#spList').onclick = (e) => {
    if (e.target.closest('[data-manage]')) {
      e.preventDefault();
      close();
      history.pushState({}, '', url('/app/configuracoes/respostas'));
      dispatchEvent(new PopStateEvent('popstate'));
      return;
    }
    const b = e.target.closest('[data-i]');
    if (b) pick(st.list[Number(b.dataset.i)]);
  };
  $('#spList').onmousemove = (e) => {
    const b = e.target.closest('[data-i]');
    if (b && Number(b.dataset.i) !== st.index) {
      st.index = Number(b.dataset.i);
      back.querySelectorAll('.sp-item').forEach((x, i) => x.classList.toggle('active', i === st.index));
    }
  };
  back.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); return close(); }
    if (e.target.closest('select')) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!st.list.length) return;
      st.index = (st.index + (e.key === 'ArrowDown' ? 1 : -1) + st.list.length) % st.list.length;
      render();
    } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && e.target.id !== 'spSearch') {
      const i = CATS.findIndex(([k]) => k === st.cat);
      st.cat = CATS[(i + (e.key === 'ArrowRight' ? 1 : -1) + CATS.length) % CATS.length][0];
      st.index = 0;
      render();
    } else if (e.key === 'Enter' && !e.target.closest('input[type=checkbox]')) {
      e.preventDefault();
      pick(st.list[st.index]);
    }
  });
  render();
  $('#spSearch').focus();
}
