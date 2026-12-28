// Equipe: quem acessa o painel, com que papel, e os convites esperando resposta.
import { api, BASE, HASH, photoUrl, uploadPhoto } from '../api.js?v=202612281703';
import { icon, esc, initials, timeLabel, toast, modal, confirmDialog } from '../ui.js?v=202612281703';

const ROLE = { owner: 'Dono', admin: 'Administrador', agent: 'Atendente' };
const ROLE_HINT = {
  admin: 'Faz tudo: automações, vendas, números, equipe e configurações.',
  agent: 'Atende as conversas, vê contatos e usa as respostas prontas.',
};

export default {
  mount(root) {
    root.innerHTML = `
      <div class="page">
        <div class="page-head">
          <div>
            <h1>Equipe</h1>
            <p>Convide atendentes para responder as conversas junto com você.</p>
          </div>
          <button class="btn btn-primary" id="invite">${icon('plus')} Convidar pessoa</button>
        </div>
        <div id="box"><div class="loading">Carregando…</div></div>
      </div>`;
    const $ = (s) => root.querySelector(s);
    let data;
    const linkOf = (inv) => (HASH ? `${location.origin}${BASE}/convite.html#${inv.token}` : `${location.origin}${BASE}/convite/${inv.token}`);

    function render() {
      const { members, invites, me } = data;
      $('#box').innerHTML = `
        <div class="card"><div class="table-wrap"><table class="table">
          <thead><tr><th>Pessoa</th><th>Papel</th><th title="Como a pessoa aparece embaixo das mensagens no WhatsApp do cliente">Assina como</th><th class="num">Conversas com ela</th><th>Desde</th><th></th></tr></thead>
          <tbody>${members.map((m) => `
            <tr data-id="${m.id}" class="${m.active ? '' : 'inactive'}">
              <td><div class="person"><label class="avatar ph-pick" title="${m.photo ? 'Trocar a foto' : 'Enviar foto'}">${esc(initials(m.name))}${m.photo ? `<img class="av-img" src="${photoUrl(m.id, m.photo)}" alt="" />` : ''}<span class="ph-cam">${icon('camera', 'mini')}</span><input type="file" accept="image/*" data-photo hidden /></label><div><b>${esc(m.name)}</b>${m.id === me ? ' <span class="muted small">(você)</span>' : ''}<div class="muted small">${esc(m.email)}</div></div></div></td>
              <td>${m.role === 'owner' ? `<span class="badge badge-green">${ROLE.owner}</span>` : `<select class="input input-sm" data-role style="min-width:140px" ${m.id === me ? 'disabled' : ''}><option value="agent" ${m.role === 'agent' ? 'selected' : ''}>Atendente</option><option value="admin" ${m.role === 'admin' ? 'selected' : ''}>Administrador</option></select>`}
                ${m.active ? '' : ' <span class="badge badge-red">Desativado</span>'}</td>
              <td><select class="input input-sm" data-sign style="min-width:130px">${['Consultor', 'Consultora', 'Atendente'].map((t) => `<option ${m.sign_title === t ? 'selected' : ''}>${t}</option>`).join('')}</select>
                <input class="input input-sm" data-signname maxlength="60" style="min-width:130px;margin-top:6px" aria-label="Nome que o cliente vê" title="Nome que o cliente vê" placeholder="${esc(m.name)}" value="${esc(m.sign_name)}" /></td>
              <td class="num">${m.open_chats}</td>
              <td class="muted small">${timeLabel(m.created_at)}</td>
              <td style="text-align:right;white-space:nowrap">${m.role === 'owner' || m.id === me ? '' : `
                <button class="btn btn-sm btn-ghost" data-toggle>${m.active ? `${icon('ban')} Desativar` : `${icon('check')} Reativar`}</button>
                <button class="btn btn-sm btn-ghost btn-danger" data-remove title="Remover">${icon('trash')}</button>`}</td>
            </tr>`).join('')}</tbody></table></div></div>
        ${invites.length ? `<div class="card card-pad" style="margin-top:14px">
          <h2>Convites esperando</h2>
          <p class="card-sub">Mande o link para a pessoa. Cada link vale para uma pessoa só.</p>
          ${invites.map((i) => `<div class="invite-row" data-inv="${i.id}">
            <div style="min-width:0;flex:1"><b>${esc(i.name || 'Convite')}</b> <span class="badge">${ROLE[i.role]}</span>
              <div class="copy-row" style="margin-top:6px"><input class="input input-sm mono" readonly value="${esc(linkOf(i))}" /><button class="btn btn-sm" data-copy="${esc(linkOf(i))}">${icon('copy')} Copiar</button></div></div>
            <button class="btn btn-sm btn-ghost btn-danger" data-cancel title="Cancelar convite">${icon('x')}</button>
          </div>`).join('')}
        </div>` : ''}
        <div class="card card-pad" style="margin-top:14px">
          <h2>O que cada papel pode fazer</h2>
          <div class="kv-list">
            <div class="kv"><span>Administrador</span><b>${ROLE_HINT.admin}</b></div>
            <div class="kv"><span>Atendente</span><b>${ROLE_HINT.agent}</b></div>
          </div>
          <p class="hint">Distribuição da fila, assinatura nas mensagens e se o atendente vê todas as conversas ficam em <a href="/app/configuracoes/atendimento" data-link>Configurações › Horário e fila</a>.</p>
        </div>`;
    }

    async function load() {
      data = await api('/team');
      render();
    }

    $('#invite').onclick = () =>
      modal({
        title: 'Convidar pessoa',
        text: 'Gera um link de convite. Você manda o link (WhatsApp, e-mail…) e a pessoa cria a própria senha.',
        body: `
          <div class="field"><label>Nome (opcional)</label><input class="input" name="name" maxlength="80" placeholder="ex.: Ana" /></div>
          <div class="field"><label>Papel</label><select class="input" name="role"><option value="agent">Atendente — ${ROLE_HINT.agent}</option><option value="admin">Administrador — ${ROLE_HINT.admin}</option></select></div>`,
        confirm: 'Gerar link',
        onConfirm: async (f) => {
          const inv = await api('/team/invites', { method: 'POST', body: { name: f.name.value, role: f.role.value } });
          await navigator.clipboard.writeText(linkOf(inv)).catch(() => {});
          toast('Link do convite copiado. Mande para a pessoa.');
          await load();
        },
      });

    $('#box').addEventListener('change', async (e) => {
      const ph = e.target.closest('[data-photo]');
      if (ph) {
        // Foto da pessoa (você mesmo: pelo perfil também).
        const id = Number(ph.closest('tr').dataset.id);
        const f = ph.files[0];
        ph.value = '';
        if (!f) return;
        try {
          await uploadPhoto(id === data.me ? '/me/photo' : `/team/${id}/photo`, f);
          toast('Foto salva.');
          await load();
        } catch (err) {
          toast(err.message, 'error');
        }
        return;
      }
      const sg = e.target.closest('[data-sign], [data-signname]');
      if (sg) {
        // Como a pessoa assina no WhatsApp (você mesmo: pelo perfil).
        const id = Number(sg.closest('tr').dataset.id);
        try {
          const body = { [sg.matches('[data-sign]') ? 'sign_title' : 'sign_name']: sg.value };
          await api(id === data.me ? '/me' : `/team/${id}`, { method: 'PATCH', body });
          toast('Assinatura salva.');
        } catch (err) {
          toast(err.message, 'error');
          await load();
        }
        return;
      }
      const sel = e.target.closest('[data-role]');
      if (!sel) return;
      const id = sel.closest('tr').dataset.id;
      try {
        await api(`/team/${id}`, { method: 'PATCH', body: { role: sel.value } });
        toast('Papel alterado.');
        await load();
      } catch (err) {
        toast(err.message, 'error');
        await load();
      }
    });

    $('#box').addEventListener('click', async (e) => {
      const copy = e.target.closest('[data-copy]');
      if (copy) {
        await navigator.clipboard.writeText(copy.dataset.copy).catch(() => {});
        return toast('Link copiado.');
      }
      const inv = e.target.closest('[data-inv]');
      if (inv && e.target.closest('[data-cancel]')) {
        try {
          await api(`/team/invites/${inv.dataset.inv}`, { method: 'DELETE' });
          toast('Convite cancelado. O link não funciona mais.');
          await load();
        } catch (err) {
          toast(err.message, 'error');
        }
        return;
      }
      const tr = e.target.closest('tr[data-id]');
      if (!tr) return;
      const m = data.members.find((x) => x.id === Number(tr.dataset.id));
      try {
        if (e.target.closest('[data-toggle]')) {
          if (m.active && !(await confirmDialog(`Desativar ${m.name}?`, 'A pessoa perde o acesso na hora e as conversas dela voltam para a fila. Dá para reativar depois.', 'Desativar'))) return;
          await api(`/team/${m.id}`, { method: 'PATCH', body: { active: !m.active } });
          toast(m.active ? 'Acesso desativado.' : 'Acesso reativado.');
        } else if (e.target.closest('[data-remove]')) {
          if (!(await confirmDialog(`Remover ${m.name} da equipe?`, 'O acesso é apagado e as conversas dela voltam para a fila. As mensagens que ela mandou continuam no histórico. Não dá para desfazer.', 'Remover'))) return;
          await api(`/team/${m.id}`, { method: 'DELETE' });
          toast('Pessoa removida.');
        } else return;
        await load();
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    load().catch((e) => ($('#box').innerHTML = `<div class="alert">${esc(e.message)}</div>`));
  },
};
