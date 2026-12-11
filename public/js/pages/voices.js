// Agentes de voz: ligar a ElevenLabs, clonar vozes e ouvir uma amostra.
import { api, auth, apiUrl } from '../api.js?v=202612110725';
import { icon, esc, toast, modal, confirmDialog, parseDate } from '../ui.js?v=202612110725';
import { locale } from '../i18n.js?v=202612110725';

const MAX_FILES = 10;
const MAX_ONE = 11 * 1024 * 1024;
const MAX_ALL = 55 * 1024 * 1024;
const mb = (n) => `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;

export default {
  mount(root) {
    root.innerHTML = `<div class="page">
      <div class="page-head"><div><h1>Agentes de voz</h1><p>Vozes disponíveis para gerar áudio nas automações.</p></div></div>
      <div id="keyBox"></div>
      <div class="voice-grid">
        <form class="card card-pad" id="clone" novalidate>
          <h2>Clonar uma voz</h2>
          <p class="card-sub" id="cloneHint">Envie de 1 a 10 gravações limpas da mesma pessoa, sem música e sem barulho. Quanto melhor o áudio, mais natural fica.</p>
          <div class="field"><label>Nome da voz</label><input class="input" name="name" maxlength="60" placeholder="Como você vai reconhecer esta voz" /></div>
          <label class="drop-zone voice-drop" id="drop">${icon('mic')}<b>Escolher gravações</b><span class="muted small">até 10 arquivos, 11 MB cada e 55 MB no total</span>
            <input type="file" id="files" accept="audio/*,video/*" multiple hidden /></label>
          <div id="picked" class="picked"></div>
          <label class="check-row" style="margin:12px 0 4px"><input type="checkbox" name="consent" /> <span>Tenho autorização da pessoa dona desta voz para cloná-la.</span></label>
          <div class="alert" hidden></div>
          <button class="btn btn-primary" type="submit" id="go" disabled>${icon('sparkle')} Clonar voz</button>
        </form>
        <div class="card card-pad">
          <h2>Vozes da conta</h2>
          <div id="list" class="muted">Carregando…</div>
        </div>
      </div></div>`;
    const $ = (s) => root.querySelector(s);
    let state = { configured: false, voices: [] };
    let files = [];
    let audio = null;

    function drawKey() {
      const n = (v) => Number(v || 0).toLocaleString(locale());
      const b = state.billing || {};
      let html;
      if (state.super) {
        // Administrador: as duas contas da plataforma (ElevenLabs e MiniMax) e qual delas clona as vozes novas.
        const svc = (p, name, on, hint, where) => `<div class="voice-key ${on ? 'ok' : ''}">${icon(on ? 'check' : 'alert')}<span><b>${name}</b>: ${on ? `ligada (${esc(hint)})${state.clone_provider === p ? ' · <b>clona as vozes novas</b>' : ''}` : `desligada. Pegue a chave em ${where}.`}</span>
            ${on ? `${state.clone_provider === p ? '' : `<button class="btn btn-sm" data-useclone="${p}">Clonar com ${name}</button>`}<button class="btn btn-sm" data-key="${p}">Trocar chave</button><button class="btn btn-sm btn-ghost btn-danger" data-unkey="${p}">Desligar</button>`
              : `<button class="btn btn-sm btn-primary" data-key="${p}">Ligar ${name}</button>`}</div>`;
        html = `${state.fake ? `<div class="notice">${icon('flask')}<span>Modo de teste: a ${esc(state.clone_provider_name)} está sendo simulada.</span></div>` : ''}
          <p class="muted small" style="margin:0 0 8px">Uma conta só da plataforma em cada serviço. Os clientes não precisam de conta lá: eles gastam tokens comprados de você. A voz gera áudio no mesmo serviço onde foi clonada.</p>
          ${svc('eleven', 'ElevenLabs', state.eleven_on || state.from_env, state.key_hint || '.env', 'elevenlabs.io › Developers › API Keys')}
          ${svc('minimax', 'MiniMax', state.minimax_on, state.minimax_hint, 'minimax.io › API Keys')}`;
      } else if (!state.configured) {
        html = `<div class="voice-key">${icon('alert')}<span>A voz com IA ainda não foi ativada nesta plataforma. Fale com o suporte.</span></div>`;
      } else if (!b.active || !b.limits?.voice) {
        html = `<div class="voice-key">${icon('alert')}<span>${!b.active ? 'Sua conta está sem plano ativo.' : 'Seu plano não inclui voz com IA.'} Para clonar vozes e gerar áudios, escolha um plano com voz.</span>
          <a class="btn btn-sm btn-primary" href="/app/configuracoes/assinatura" data-link>Ver planos</a></div>`;
      } else {
        html = `<div class="voice-key ok">${icon('sparkle')}<span>${b.unlimited ? 'Tokens ilimitados.' : `Você tem <b>${n(b.tokens.total)} tokens</b>.`} Clonar uma voz custa ${n(state.clone_cost)} tokens e cada caractere de áudio gerado custa 1 token. Seu plano permite ${b.unlimited ? 'vozes sem limite' : `${n(state.max_voices)} ${state.max_voices === 1 ? 'voz' : 'vozes'}`}.</span>
          ${b.unlimited ? '' : '<a class="btn btn-sm" href="/app/configuracoes/creditos" data-link>Comprar tokens</a>'}</div>`;
      }
      $('#keyBox').innerHTML = html;
      const mm = state.clone_provider === 'minimax';
      $('#cloneHint').textContent = mm
        ? 'Envie 1 gravação limpa da pessoa, de 10 segundos a 5 minutos, sem música e sem barulho (de preferência MP3, M4A ou WAV). Se mandar várias, usamos a maior.'
        : 'Envie de 1 a 10 gravações limpas da mesma pessoa, sem música e sem barulho. Quanto melhor o áudio, mais natural fica.';
      const can = state.configured && (state.super || (b.active && b.limits?.voice));
      state.canClone = can;
      $('#clone').classList.toggle('off', !can);
    }
    function drawFiles() {
      const total = files.reduce((a, f) => a + f.size, 0);
      $('#picked').innerHTML = files.map((f, i) => `<div class="pick-row">${icon('mic', 'mini')}<span>${esc(f.name)}</span><span class="muted small">${mb(f.size)}</span><button type="button" class="btn btn-sm btn-ghost btn-icon" data-rm="${i}">${icon('x')}</button></div>`).join('')
        + (files.length ? `<div class="muted small">${files.length} de ${MAX_FILES} · ${mb(total)} de 55 MB</div>` : '');
      $('#go').disabled = !files.length || !state.canClone;
    }
    function drawList() {
      $('#list').innerHTML = state.voices.length ? state.voices.map((v) => `
        <div class="voice-row" data-id="${v.id}">
          <div class="v-ico">${icon('mic')}</div>
          <div style="flex:1;min-width:0"><b>${esc(v.name)}</b><div class="muted small"><span class="badge">${esc(v.provider_name || 'ElevenLabs')}</span> ${v.samples} gravação(ões) · ${parseDate(v.created_at).toLocaleDateString(locale())}</div></div>
          <button class="btn btn-sm" data-play>${icon('play')} Ouvir</button>
          <button class="btn btn-sm btn-ghost btn-icon" data-ren title="Renomear">${icon('edit')}</button>
          <button class="btn btn-sm btn-ghost btn-icon btn-danger" data-del title="Apagar">${icon('trash')}</button>
        </div>`).join('') : 'Nenhuma voz ainda. Clone a primeira ao lado.';
    }
    const load = async () => {
      const [vz, bill] = await Promise.all([api('/voices'), api('/billing').catch(() => null)]);
      state = { ...vz, billing: bill };
      drawKey();
      drawList();
      drawFiles();
    };

    const add = (list) => {
      for (const f of list) {
        if (files.length >= MAX_FILES) { toast('No máximo 10 gravações.', 'error'); break; }
        if (!/^(audio|video)\//.test(f.type)) { toast(`${f.name}: não é áudio.`, 'error'); continue; }
        if (f.size > MAX_ONE) { toast(`${f.name}: passa de 11 MB.`, 'error'); continue; }
        if (files.reduce((a, x) => a + x.size, 0) + f.size > MAX_ALL) { toast('As gravações passariam de 55 MB.', 'error'); break; }
        files.push(f);
      }
      drawFiles();
    };
    $('#files').onchange = (e) => { add([...e.target.files]); e.target.value = ''; };
    const drop = $('#drop');
    drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
    drop.ondragleave = () => drop.classList.remove('over');
    drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); add([...e.dataTransfer.files]); };
    $('#picked').onclick = (e) => {
      const b = e.target.closest('[data-rm]');
      if (!b) return;
      files.splice(Number(b.dataset.rm), 1);
      drawFiles();
    };

    $('#clone').onsubmit = async (e) => {
      e.preventDefault();
      const f = e.target;
      const al = f.querySelector('.alert');
      al.hidden = true;
      try {
        if (!f.name.value.trim()) throw new Error('Dê um nome para a voz.');
        if (!f.consent.checked) throw new Error('Confirme que você tem autorização para clonar esta voz.');
        $('#go').disabled = true;
        $('#go').innerHTML = `<span class="spinner sm"></span> Enviando gravações…`;
        const ids = [];
        for (const file of files) {
          const r = await fetch(apiUrl(`/api/media?hidden=1&name=${encodeURIComponent(file.name)}`), { method: 'POST', headers: { Authorization: `Bearer ${auth.token}`, 'Content-Type': file.type }, body: file });
          const j = await r.json();
          if (!r.ok) throw new Error(j.error || 'Falha ao enviar a gravação.');
          ids.push(j.id);
        }
        $('#go').innerHTML = `<span class="spinner sm"></span> Clonando na ${esc(state.clone_provider_name || 'ElevenLabs')}…`;
        await api('/voices', { method: 'POST', body: { name: f.name.value, media_ids: ids } });
        toast('Voz clonada! Use no bloco "Áudio com voz" das automações.');
        files = [];
        f.reset();
        await load();
      } catch (err) {
        al.textContent = err.message;
        al.hidden = false;
      } finally {
        $('#go').innerHTML = `${icon('sparkle')} Clonar voz`;
        drawFiles();
      }
    };

    root.addEventListener('click', async (e) => {
      try {
        const kb = e.target.closest('[data-key]');
        if (kb) {
          const mm = kb.dataset.key === 'minimax';
          const name = mm ? 'MiniMax' : 'ElevenLabs';
          return modal({
            title: `Ligar ${name}`,
            body: `<div class="field"><label>Chave da API da ${name}</label><input class="input" name="key" type="password" autocomplete="off" placeholder="${mm ? 'eyJ…' : 'sk_…'}" /></div>
              ${mm ? '<label class="check-row"><input type="checkbox" name="clone" checked /> <span>Usar a MiniMax para clonar as vozes novas</span></label>' : ''}
              <p class="hint">A chave fica guardada só neste servidor e nunca aparece de novo no painel.</p>`,
            confirm: 'Ligar',
            onConfirm: async (f) => {
              await api('/voices/key', { method: 'PUT', body: { provider: mm ? 'minimax' : 'eleven', api_key: f.key.value, use_for_clone: mm ? f.clone.checked : undefined } });
              toast(`${name} ligada.`);
              await load();
            },
          });
        }
        const uc = e.target.closest('[data-useclone]');
        if (uc) {
          await api('/admin/settings', { method: 'PUT', body: { clone_provider: uc.dataset.useclone } });
          toast(`As vozes novas serão clonadas na ${uc.dataset.useclone === 'minimax' ? 'MiniMax' : 'ElevenLabs'}.`);
          return load();
        }
        const uk = e.target.closest('[data-unkey]');
        if (uk) {
          const mm = uk.dataset.unkey === 'minimax';
          const name = mm ? 'MiniMax' : 'ElevenLabs';
          if (!(await confirmDialog(`Desligar a ${name}?`, `As vozes clonadas na ${name} param de gerar áudios até você ligar de novo.`, 'Desligar'))) return;
          await api(`/voices/key${mm ? '?provider=minimax' : ''}`, { method: 'DELETE' });
          return load();
        }
        const row = e.target.closest('.voice-row');
        if (!row) return;
        const v = state.voices.find((x) => x.id === Number(row.dataset.id));
        if (e.target.closest('[data-play]')) {
          const b = e.target.closest('[data-play]');
          b.disabled = true;
          b.innerHTML = '<span class="spinner sm"></span> Gerando…';
          const r = await fetch(apiUrl(`/api/voices/${v.id}/preview`), { method: 'POST', headers: { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ text: `Olá! Aqui é ${v.name}. Esta é uma amostra da minha voz no Zayed AI.` }) });
          b.disabled = false;
          b.innerHTML = `${icon('play')} Ouvir`;
          if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Não consegui gerar a amostra.');
          audio?.pause();
          audio = new Audio(URL.createObjectURL(await r.blob()));
          audio.play();
        } else if (e.target.closest('[data-ren]')) {
          modal({
            title: 'Renomear voz',
            body: `<div class="field"><label>Nome</label><input class="input" name="name" maxlength="60" value="${esc(v.name)}" /></div>`,
            confirm: 'Salvar',
            onConfirm: async (f) => {
              await api(`/voices/${v.id}`, { method: 'PATCH', body: { name: f.name.value } });
              await load();
            },
          });
        } else if (e.target.closest('[data-del]')) {
          if (!(await confirmDialog(`Apagar a voz "${v.name}"?`, `Ela também é apagada na ${v.provider_name || 'ElevenLabs'}. Blocos que usam esta voz deixam de mandar áudio.`, 'Apagar'))) return;
          await api(`/voices/${v.id}`, { method: 'DELETE' });
          toast('Voz apagada.');
          await load();
        }
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    load().catch((e) => ($('#list').textContent = e.message));
    return { destroy: () => audio?.pause() };
  },
};
