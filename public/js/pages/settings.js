// Seções de Configurações: perfil, segurança, horário e fila, dispositivos e meu plano.
import { api, auth, photoUrl, uploadPhoto } from '../api.js?v=202612281703';
import { icon, esc, toast, confirmDialog, timeLabel } from '../ui.js?v=202612281703';
import { locale, lang, setLang, LANGS } from '../i18n.js?v=202612281703';

const DAYS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
const TZS = [
  [300, 'Acre (UTC−5)'],
  [240, 'Amazonas, Mato Grosso, Rondônia, Roraima (UTC−4)'],
  [180, 'Brasília, São Paulo, Bahia, Nordeste, Sul (UTC−3)'],
  [120, 'Fernando de Noronha (UTC−2)'],
  [0, 'Portugal no inverno (UTC+0)'],
  [-60, 'Portugal no verão (UTC+1)'],
];
const isAdmin = () => auth.user?.role !== 'agent';
// Tema do painel: a cor vale para todos que usam a empresa (ou o produto).
const COLORS = [['padrao', 'Padrão', '#3b82f6'], ['oceano', 'Oceano', '#0891b2'], ['floresta', 'Floresta', '#059669'], ['rubi', 'Rubi', '#e11d48'], ['grafite', 'Grafite', '#64748b'],
  ['preto', 'Preto', '#000000'], ['roxo', 'Roxo', '#7c3aed'], ['ambar', 'Âmbar', '#d97706'], ['rosa', 'Rosa', '#db2777'], ['sol', 'Pôr do sol', '#ea580c']];
const setColor = (k) => {
  if (k && k !== 'padrao') document.documentElement.setAttribute('data-color', k); else document.documentElement.removeAttribute('data-color');
  localStorage.setItem('zayed_color', k && k !== 'padrao' ? k : '');
};
const head = (title, sub, right = '') => `
  <div class="page-head"><div><h1>${title}</h1><p>${sub}</p></div>${right}</div>`;
const showErr = (form, e) => {
  const a = form.querySelector('.alert');
  a.textContent = e.message;
  a.hidden = false;
};
const toggleRow = (name, title, text, on) => `
  <label class="toggle-row"><span><b>${title}</b><span class="muted small">${text}</span></span>
    <span class="switch"><input type="checkbox" name="${name}" ${on ? 'checked' : ''} /><span></span></span></label>`;

// ---------- Perfil ----------
export const profile = {
  mount(root) {
    root.innerHTML = `<div class="page">
      ${head('Perfil', 'Seus dados de acesso e, para administradores, o nome da empresa.')}
      <div class="settings-grid">
        <form class="card card-pad" id="me" novalidate>
          <h2>Meus dados</h2>
          <p class="card-sub">Seu nome aparece nas mensagens que você manda pelo chat.</p>
          <div class="profile-row"><div class="avatar big" id="av"></div><div style="flex:1"><b id="nm"></b><div class="muted small" id="rl"></div>
            <div class="photo-btns"><label class="btn btn-sm">${icon('camera')} <span id="phLbl">Enviar foto</span><input type="file" accept="image/*" id="phIn" hidden /></label>
            <button type="button" class="btn btn-sm btn-ghost" id="phDel" hidden>${icon('trash')} Remover</button></div></div></div>
          <p class="hint" style="margin-top:-8px">Sua foto aparece para a equipe no chat e, se a opção estiver ligada em Horário e fila, é enviada ao cliente quando você assume a conversa.</p>
          <div class="field"><label>Nome</label><input class="input" name="name" maxlength="80" /></div>
          <div class="field"><label>Nome que o cliente vê</label><input class="input" name="sign_name" maxlength="60" placeholder="Seu nome de consultor, ex.: Ana" />
            <p class="hint">Aparece quando você assume a conversa. Vazio: usa o nome acima.</p></div>
          <div class="field"><label>Assinar mensagens como</label><select class="input" name="sign_title"><option>Consultor</option><option>Consultora</option><option>Atendente</option></select>
            <p class="hint">O cliente vê isso e o seu nome em cima das mensagens que você manda, em negrito. Ex.: <b>Consultora Ana:</b></p></div>
          <div class="field"><label>E-mail de acesso</label><input class="input" name="email" type="email" /></div>
          <div class="field"><label>Senha atual <span class="hint">(só se for trocar o e-mail)</span></label><input class="input" name="current_password" type="password" autocomplete="current-password" /></div>
          <div class="alert" hidden></div>
          <button class="btn btn-primary" type="submit">${icon('save')} Salvar</button>
        </form>
        ${isAdmin() ? `<form class="card card-pad" id="biz" novalidate>
          <h2>Empresa</h2>
          <p class="card-sub">Aparece no menu, nos convites da equipe e em cima das respostas da IA para o cliente.</p>
          <div class="field"><label>Nome da empresa</label><input class="input" name="business_name" maxlength="80" placeholder="ex.: Doces da Clara" /></div>
          <div class="alert" hidden></div>
          <button class="btn btn-primary" type="submit">${icon('save')} Salvar</button>
        </form>` : ''}
        <div class="card card-pad">
          <h2>Aparência</h2>
          <p class="card-sub">Escolha se o painel fica escuro ou claro.</p>
          <div class="theme-pick">${[['dark', 'Escuro'], ['light', 'Claro'], ['auto', 'Automático']].map(([k, l]) => `<button type="button" class="theme-opt ${(localStorage.getItem('zayed_theme') || 'dark') === k ? 'on' : ''}" data-theme-opt="${k}" aria-pressed="${(localStorage.getItem('zayed_theme') || 'dark') === k}"><span class="theme-prev ${k}"><i></i><i></i></span>${l}</button>`).join('')}</div>
          <p class="hint" style="margin-top:10px">Automático segue o tema do seu computador ou celular. Vale para este navegador.</p>
        </div>
        <div class="card card-pad">
          <h2>Tema do painel</h2>
          <p class="card-sub">Vale para todos que usam esta empresa.${isAdmin() ? '' : ' Só o dono ou um administrador pode trocar.'}</p>
          <div class="ptheme-pick">${COLORS.map(([k, l, c]) => `<button type="button" class="ptheme-opt ${(auth.user?.panel_color || 'padrao') === k ? 'on' : ''}" data-color-opt="${k}" ${isAdmin() ? '' : 'disabled'}><span class="sw" style="background:${c}${k === 'preto' ? ';box-shadow:0 0 0 1px #444' : ''}"><i></i></span>${l}</button>`).join('')}</div>
        </div>
        <div class="card card-pad" data-noi18n>
          <h2>Idioma / Language</h2>
          <p class="card-sub">Escolha o idioma do painel. · Choose the panel language.</p>
          <div class="lang-pick">${LANGS.map(([k, l]) => `<button type="button" class="btn ${lang() === k ? 'btn-primary' : ''}" data-lang="${k}">${k === 'pt' ? '🇧🇷' : '🇺🇸'} ${l}</button>`).join('')}</div>
          <p class="hint" style="margin-top:10px">Vale para este navegador. · Applies to this browser.</p>
        </div>
      </div></div>`;
    root.querySelectorAll('[data-theme-opt]').forEach((b) => (b.onclick = () => {
      const k = b.dataset.themeOpt;
      localStorage.setItem('zayed_theme', k);
      const t = k === 'auto' ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : k;
      document.documentElement.setAttribute('data-theme', t);
      root.querySelectorAll('[data-theme-opt]').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b); });
    }));
    root.querySelectorAll('[data-color-opt]').forEach((b) => (b.onclick = async () => {
      const k = b.dataset.colorOpt;
      const was = auth.user?.panel_color || 'padrao';
      if (k === was) return;
      setColor(k);
      root.querySelectorAll('[data-color-opt]').forEach((x) => x.classList.toggle('on', x === b));
      try {
        await api('/settings', { method: 'PATCH', body: { panel_color: k } });
        auth.save({ token: auth.token, user: { ...auth.user, panel_color: k } });
      } catch (e) {
        setColor(was);
        root.querySelectorAll('[data-color-opt]').forEach((x) => x.classList.toggle('on', x.dataset.colorOpt === was));
        toast(e.message, 'error');
      }
    }));
    root.querySelectorAll('[data-lang]').forEach((b) => (b.onclick = () => b.dataset.lang !== lang() && setLang(b.dataset.lang)));
    const $ = (s) => root.querySelector(s);
    const me = $('#me');
    const paint = (u) => {
      me.name.value = u.name;
      me.email.value = u.email;
      me.sign_name.value = u.sign_name || '';
      me.sign_title.value = u.sign_title || 'Consultor';
      $('#av').textContent = u.name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
      if (u.photo) $('#av').insertAdjacentHTML('beforeend', `<img class="av-img" src="${photoUrl(u.id, u.photo)}" alt="" />`);
      $('#phLbl').textContent = u.photo ? 'Trocar foto' : 'Enviar foto';
      $('#phDel').hidden = !u.photo;
      $('#nm').textContent = u.name;
      $('#rl').textContent = `${u.role_label} · desde ${new Date(u.created_at.replace(' ', 'T') + 'Z').toLocaleDateString(locale())}`;
    };
    api('/me').then(({ user }) => paint(user));
    const savedUser = (user) => {
      auth.save({ token: auth.token, user });
      dispatchEvent(new Event('zayed:user'));
      paint(user);
    };
    $('#phIn').onchange = async (e) => {
      const f = e.target.files[0];
      e.target.value = '';
      if (!f) return;
      try {
        savedUser((await uploadPhoto('/me/photo', f)).user);
        toast('Foto salva.');
      } catch (err) {
        toast(err.message, 'error');
      }
    };
    $('#phDel').onclick = async () => {
      try {
        savedUser((await api('/me/photo', { method: 'DELETE' })).user);
        toast('Foto removida.');
      } catch (err) {
        toast(err.message, 'error');
      }
    };
    me.onsubmit = async (e) => {
      e.preventDefault();
      me.querySelector('.alert').hidden = true;
      try {
        const body = { name: me.name.value, email: me.email.value, sign_title: me.sign_title.value, sign_name: me.sign_name.value };
        if (me.current_password.value) body.current_password = me.current_password.value;
        const { user } = await api('/me', { method: 'PATCH', body });
        auth.save({ token: auth.token, user });
        dispatchEvent(new Event('zayed:user'));
        me.current_password.value = '';
        paint(user);
        toast('Perfil salvo.');
      } catch (err) {
        showErr(me, err);
      }
    };
    const biz = $('#biz');
    if (!biz) return;
    api('/settings').then((s) => (biz.business_name.value = s.business_name));
    biz.onsubmit = async (e) => {
      e.preventDefault();
      biz.querySelector('.alert').hidden = true;
      try {
        await api('/settings', { method: 'PATCH', body: { business_name: biz.business_name.value } });
        const { user } = await api('/auth/me');
        auth.save({ token: auth.token, user });
        dispatchEvent(new Event('zayed:user'));
        toast('Nome da empresa salvo.');
      } catch (err) {
        showErr(biz, err);
      }
    };
  },
};

// ---------- Segurança ----------
export const security = {
  mount(root) {
    root.innerHTML = `<div class="page">
      ${head('Segurança', 'Troque sua senha e encerre o acesso em outros aparelhos.')}
      <div class="settings-grid">
        <form class="card card-pad" id="pw" novalidate>
          <h2>Trocar senha</h2>
          <p class="card-sub">Use pelo menos 8 caracteres. Uma senha que você não usa em outros sites é o mais seguro.</p>
          <div class="field"><label>Senha atual</label><input class="input" name="current_password" type="password" autocomplete="current-password" /></div>
          <div class="field"><label>Nova senha</label><input class="input" name="new_password" type="password" autocomplete="new-password" /></div>
          <div class="field"><label>Repita a nova senha</label><input class="input" name="again" type="password" autocomplete="new-password" /></div>
          <div class="alert" hidden></div>
          <button class="btn btn-primary" type="submit">${icon('shield')} Trocar senha</button>
        </form>
        <div class="card card-pad">
          <h2>Acessos abertos</h2>
          <p class="card-sub">Se você entrou num computador que não é seu, ou acha que alguém sabe sua senha, encerre os outros acessos. Quem estiver lá precisa entrar de novo.</p>
          <div class="sec-stat" id="count">…</div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn btn-danger" id="others">${icon('logout')} Sair dos outros aparelhos</button>
            <a class="btn" href="/app/configuracoes/dispositivos" data-link>${icon('laptop')} Ver dispositivos</a>
          </div>
        </div>
      </div></div>`;
    const $ = (s) => root.querySelector(s);
    const count = () => api('/devices').then((l) => ($('#count').innerHTML = `<b>${l.length}</b> ${l.length === 1 ? 'aparelho conectado (este)' : 'aparelhos conectados'}`));
    count();
    const f = $('#pw');
    f.onsubmit = async (e) => {
      e.preventDefault();
      f.querySelector('.alert').hidden = true;
      try {
        if (f.new_password.value !== f.again.value) throw new Error('As duas senhas novas não são iguais.');
        if (!f.current_password.value) throw new Error('Digite a senha atual.');
        await api('/me', { method: 'PATCH', body: { current_password: f.current_password.value, new_password: f.new_password.value } });
        f.reset();
        toast('Senha trocada.');
      } catch (err) {
        showErr(f, err);
      }
    };
    $('#others').onclick = async () => {
      if (!(await confirmDialog('Sair dos outros aparelhos?', 'Só este navegador continua conectado.', 'Sair dos outros'))) return;
      const r = await api('/devices/logout-others', { method: 'POST' });
      toast(r.removed ? `${r.removed} acesso(s) encerrado(s).` : 'Não havia outros aparelhos.');
      count();
    };
  },
};

// ---------- Dispositivos ----------
export const devices = {
  mount(root) {
    root.innerHTML = `<div class="page">
      ${head('Dispositivos', 'Os navegadores e celulares em que você entrou no Zayed AI.')}
      <div class="device-grid" id="list"><div class="loading">Carregando…</div></div></div>`;
    const list = root.querySelector('#list');
    const load = async () => {
      const l = await api('/devices');
      list.innerHTML = l.map((d) => `
        <div class="card device-card" data-id="${d.id}">
          <div class="dev-ico">${icon(/Android|iPhone/.test(d.device) ? 'phone' : 'laptop')}</div>
          <div class="dev-info">
            <b>${esc(d.device)}</b> ${d.current ? '<span class="badge badge-green">Este aparelho</span>' : ''}
            <div class="muted small">Entrou em ${new Date(d.created_at.replace(' ', 'T') + 'Z').toLocaleDateString(locale())}${d.ip ? ` · IP ${esc(d.ip)}` : ''}</div>
            <div class="muted small">Último uso: ${timeLabel(d.last_seen).toLowerCase()}</div>
          </div>
          <button class="btn btn-sm btn-danger" data-remove>${icon('trash')} ${d.current ? 'Sair' : 'Remover'}</button>
        </div>`).join('') || '<div class="muted">Nenhum aparelho.</div>';
    };
    list.onclick = async (e) => {
      const b = e.target.closest('[data-remove]');
      if (!b) return;
      const id = b.closest('[data-id]').dataset.id;
      const r = await api(`/devices/${id}`, { method: 'DELETE' });
      if (r.current) return auth.logout();
      toast('Aparelho removido.');
      load();
    };
    load();
  },
};

// ---------- Horário e fila ----------
export const service = {
  mount(root) {
    root.innerHTML = `<div class="page">
      ${head('Horário e fila', 'Como a equipe atende: assinatura, distribuição das conversas e horário de funcionamento.')}
      <form class="card card-pad" id="account" novalidate><div class="loading">Carregando…</div></form>
      <form class="card card-pad" id="hours" novalidate style="margin-top:14px"><div class="loading">Carregando…</div></form></div>`;
    const $ = (s) => root.querySelector(s);
    let s;
    function renderAccount() {
      $('#account').innerHTML = `
        <h2>Atendimento em equipe</h2>
        <p class="card-sub">Vale para todos que atendem nesta conta.</p>
        ${toggleRow('signature', 'Assinar as mensagens', 'Em cima de cada mensagem da equipe, em negrito, o cliente vê "Consultor" ou "Consultora" e o nome de quem está atendendo (ex.: Consultora Ana:). Cada pessoa pode trocar em Equipe ou no Perfil. Quando é a IA, aparece o nome da empresa. Desligado: ninguém assina, nem a IA.', s.signature)}
        ${toggleRow('intro_photo', 'Apresentar quem vai atender', 'Quando alguém assume a conversa (ou recebe uma transferência), o cliente recebe a foto dessa pessoa com "A partir de agora quem vai te atender é a Consultora Ana". Só para quem tem foto no perfil.', s.intro_photo)}
        ${toggleRow('auto_assign', 'Distribuir a fila automaticamente', 'Quando o robô chama um atendente, a conversa vai para quem recebeu conversa há mais tempo.', s.auto_assign)}
        ${toggleRow('agents_see_all', 'Atendentes veem todas as conversas', 'Desligado: cada atendente vê só as conversas dele e as que estão sem responsável.', s.agents_see_all)}
        <div class="alert" hidden></div>
        <button class="btn btn-primary" type="submit">${icon('save')} Salvar</button>`;
    }
    function renderHours() {
      const h = s.hours;
      $('#hours').innerHTML = `
        <div class="hours-head">
          <div><h2>Horário de atendimento</h2>
            <p class="card-sub">Fora do horário, quem mandar mensagem recebe um aviso (uma vez a cada 12 horas). As automações continuam funcionando.</p></div>
          <span class="switch"><input type="checkbox" name="enabled" ${h.enabled ? 'checked' : ''} /><span></span></span>
        </div>
        <div class="hours-body" ${h.enabled ? '' : 'data-off'}>
          <div class="field"><label>Fuso horário</label><select class="input" name="tz">${TZS.map(([v, l]) => `<option value="${v}" ${h.tz === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
          <div class="days">${DAYS.map((d, i) => {
            const span = h.days[i];
            return `<div class="day-row" data-day="${i}">
              <label class="day-name"><input type="checkbox" data-open ${span ? 'checked' : ''} /> ${d}</label>
              <input class="input input-sm" type="time" data-from value="${span?.[0] || '08:00'}" ${span ? '' : 'disabled'} />
              <span class="muted small">às</span>
              <input class="input input-sm" type="time" data-to value="${span?.[1] || '18:00'}" ${span ? '' : 'disabled'} />
              ${span ? '' : '<span class="muted small closed-tag">fechado</span>'}
            </div>`;
          }).join('')}</div>
          <div class="field"><label>Mensagem de fora do horário</label><textarea class="input" name="message" rows="3" maxlength="1000">${esc(h.message)}</textarea></div>
        </div>
        <div class="alert" hidden></div>
        <button class="btn btn-primary" type="submit">${icon('save')} Salvar horário</button>`;
    }
    api('/settings').then((r) => {
      s = r;
      renderAccount();
      renderHours();
    });
    $('#account').onsubmit = async (e) => {
      e.preventDefault();
      const f = e.target;
      f.querySelector('.alert').hidden = true;
      try {
        s = await api('/settings', { method: 'PATCH', body: { signature: f.signature.checked, intro_photo: f.intro_photo.checked, auto_assign: f.auto_assign.checked, agents_see_all: f.agents_see_all.checked } });
        toast('Configurações salvas.');
      } catch (err) {
        showErr(f, err);
      }
    };
    $('#hours').addEventListener('change', (e) => {
      if (e.target.name === 'enabled') $('.hours-body').toggleAttribute('data-off', !e.target.checked);
      const row = e.target.closest('.day-row');
      if (row && e.target.matches('[data-open]')) {
        row.querySelectorAll('input[type=time]').forEach((i) => (i.disabled = !e.target.checked));
        row.querySelectorAll('.closed-tag').forEach((x) => x.remove());
        if (!e.target.checked) row.insertAdjacentHTML('beforeend', '<span class="muted small closed-tag">fechado</span>');
      }
    });
    $('#hours').onsubmit = async (e) => {
      e.preventDefault();
      const f = e.target;
      f.querySelector('.alert').hidden = true;
      const days = {};
      f.querySelectorAll('.day-row').forEach((r) => {
        if (r.querySelector('[data-open]').checked) days[r.dataset.day] = [r.querySelector('[data-from]').value, r.querySelector('[data-to]').value];
      });
      try {
        s = await api('/settings', { method: 'PATCH', body: { hours: { enabled: f.enabled.checked, tz: Number(f.tz.value), days, message: f.message.value } } });
        toast('Horário salvo.');
      } catch (err) {
        showErr(f, err);
      }
    };
  },
};

// ---------- Meu plano (uso da conta) ----------
export const plan = {
  mount(root) {
    root.innerHTML = `<div class="page">
      ${head('Meu plano', 'O que sua conta está usando e os limites deste servidor.')}
      <div class="plan-hero card card-pad">
        <div class="plan-badge">${icon('sparkle')} Zayed AI · servidor próprio</div>
        <h2>Tudo liberado</h2>
        <p class="muted">Este Zayed AI roda no seu próprio servidor: não há mensalidade nem cobrança por mensagem. Os limites abaixo protegem o servidor e podem ser mudados no arquivo <code>.env</code>.</p>
      </div>
      <div class="usage-grid" id="usage"><div class="loading">Carregando…</div></div></div>`;
    Promise.all([api('/connections'), api('/team'), api('/flows'), api('/contacts').catch(() => null)]).then(([c, t, f, ct]) => {
      const members = t.members.length;
      const bar = (label, ic, used, max, note) => `
        <div class="card card-pad usage">
          <div class="u-top">${icon(ic)}<span>${label}</span></div>
          <div class="u-num"><b>${used}</b>${max ? ` <span class="muted">de ${max}</span>` : ''}</div>
          ${max ? `<div class="u-bar"><span style="width:${Math.min(100, (used / max) * 100)}%"></span></div>` : ''}
          <div class="muted small">${note}</div>
        </div>`;
      root.querySelector('#usage').innerHTML = [
        bar('Números de WhatsApp', 'whatsapp', c.connections.length, c.max, 'Mude com MAX_CONNECTIONS.'),
        bar('Pessoas na equipe', 'headset', members, 0, 'Sem limite de atendentes.'),
        bar('Automações', 'flow', f.filter((x) => !x.archived).length, 0, `${f.filter((x) => x.active && !x.archived).length} ativas agora.`),
        bar('Contatos', 'contact', Array.isArray(ct) ? ct.length : '—', 0, 'Sem limite de contatos.'),
      ].join('');
    });
  },
};
