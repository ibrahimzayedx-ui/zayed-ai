// Agentes de voz: vozes prontas com IA (ElevenLabs), clonagem de voz (MiniMax) e as vozes da conta.
import { api, auth, apiUrl } from '../api.js?v=202612240613';
import { icon, esc, toast, modal, confirmDialog, parseDate } from '../ui.js?v=202612240613';
import { locale } from '../i18n.js?v=202612240613';
import { canUse } from '../plan.js?v=202612240613';

/**
 * Porcentagem no botão enquanto espera. O servidor não informa o progresso real, então é uma estimativa:
 * sobe rápido no começo, desacelera até 95% e só chega a 100% quando termina.
 * prog(true) mostra 100% por um instante; prog(false) só para o contador (erro).
 */
function progress(btn, label, secs) {
  const t0 = Date.now();
  const draw = (p) => (btn.innerHTML = `<span class="spinner sm"></span> ${label} ${p}%`);
  draw(0);
  const timer = setInterval(() => draw(Math.min(95, Math.round(95 * (1 - Math.exp(-(Date.now() - t0) / 1000 / secs))))), 250);
  return (ok) => {
    clearInterval(timer);
    if (!ok) return;
    draw(100);
    return new Promise((r) => setTimeout(r, 400));
  };
}

/** Gera o áudio pelo servidor e devolve o arquivo. Enquanto o servidor responde 202 (ainda gerando), pergunta de novo. */
async function voiceAudio(id, text) {
  for (let i = 0; i < 40; i++) {
    const r = await fetch(apiUrl(`/api/voices/${id}/preview`), { method: 'POST', headers: { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
    if (r.status === 202) continue; // o servidor segura cada pedido uns segundos, então não precisa esperar aqui
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'A conexão caiu enquanto o áudio era gerado. Clique de novo: ele continua sendo feito no servidor.');
    return r.blob();
  }
  throw new Error('O áudio está demorando demais. Tente de novo em instantes.');
}

const LABEL = { female: 'Feminina', male: 'Masculina', neutral: 'Neutra', young: 'jovem', 'middle aged': 'adulta', middle_aged: 'adulta', old: 'madura', brazilian: 'brasileiro', portuguese: 'português', american: 'americano', british: 'britânico' };
const tr = (x) => LABEL[String(x || '').toLowerCase()] || x;

const MAX_FILES = 10;
const MAX_ONE = 11 * 1024 * 1024;
const MAX_ALL = 55 * 1024 * 1024;
const mb = (n) => `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;

export default {
  mount(root, _p, ctx) {
    root.innerHTML = `<div class="page">
      <div class="page-head"><div><h1>Agentes de voz</h1><p>Vozes disponíveis para gerar áudio nas automações.</p></div></div>
      <div id="keyBox"></div>
      <div class="card card-pad" id="aiBox">
        <div class="vg-head"><div><h2>${icon('sparkle')} Vozes com IA</h2><p class="card-sub">Vozes prontas, de pessoas fictícias, para gerar áudios nas automações e no chat. Escolha as que quiser usar.</p></div>
          <input class="input vg-search" id="vgQ" placeholder="Buscar voz" /></div>
        <div id="gallery" class="voice-gallery muted">Carregando…</div>
      </div>
      <div class="voice-grid">
        <form class="card card-pad" id="clone" novalidate>
          <h2>${icon('mic')} Clonar uma voz</h2>
          <p class="card-sub" id="cloneHint">Envie 1 gravação limpa da pessoa, de 10 segundos a 5 minutos, sem música e sem barulho (de preferência MP3, M4A ou WAV). Se mandar várias, usamos a maior.</p>
          <div class="field"><label>Nome da voz</label><input class="input" name="name" maxlength="60" placeholder="Como você vai reconhecer esta voz" /></div>
          <label class="drop-zone voice-drop" id="drop">${icon('mic')}<b>Escolher gravações</b><span class="muted small">MP3, M4A ou WAV, de 10 segundos a 5 minutos</span>
            <input type="file" id="files" accept="audio/*,video/*" multiple hidden /></label>
          <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:10px">
            <button type="button" class="btn" id="rec">${icon('mic')} Gravar minha voz</button>
            <span class="muted small" id="recHint">Ou grave agora pelo microfone: leia um texto em voz alta por 30 segundos a 2 minutos, num lugar silencioso.</span>
          </div>
          <div id="picked" class="picked"></div>
          <label class="check-row" style="margin:12px 0 4px"><input type="checkbox" name="consent" /> <span>Tenho autorização da pessoa dona desta voz para cloná-la.</span></label>
          <div class="alert" hidden></div>
          <button class="btn btn-primary" type="submit" id="go" disabled>${icon('sparkle')} Clonar voz</button>
        </form>
        <div class="card card-pad">
          <h2>Vozes da conta</h2>
          <div id="list" class="muted">Carregando…</div>
        </div>
      </div>
      <form class="card card-pad" id="speak" novalidate style="margin-top:16px">
        <h2>${icon('play')} Gerar áudio com a voz</h2>
        <p class="card-sub">Escolha a voz, digite o texto e ouça como ela fala. Cada caractere gerado gasta 1 token.</p>
        <div class="field"><label>Voz</label><select class="input" name="voice"></select></div>
        <div class="field"><label>Texto</label><textarea class="input" name="text" rows="4" maxlength="1000" placeholder="Digite o que a voz vai falar"></textarea>
          <div class="muted small" id="speakCount">0 / 1.000 caracteres</div></div>
        <div class="alert" hidden></div>
        <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">
          <button class="btn btn-primary" type="submit">${icon('sparkle')} Gerar áudio</button>
          <audio id="speakAudio" controls hidden style="max-width:100%"></audio>
          <a class="btn btn-sm" id="speakDown" download="voz.mp3" hidden>Baixar MP3</a>
        </div>
      </form></div>`;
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
        const svc = (p, name, on, hint, where) => `<div class="voice-key ${on ? 'ok' : ''}">${icon(on ? 'check' : 'alert')}<span><b>${name}</b>: ${on ? `ligada (${esc(hint)})` : `desligada. Pegue a chave em ${where}.`}</span>
            ${on ? `<button class="btn btn-sm" data-key="${p}">Trocar chave</button><button class="btn btn-sm btn-ghost btn-danger" data-unkey="${p}">Desligar</button>`
              : `<button class="btn btn-sm btn-primary" data-key="${p}">Ligar ${name}</button>`}</div>`;
        html = `${state.fake ? `<div class="notice">${icon('flask')}<span>Modo de teste: a ${esc(state.clone_provider_name)} está sendo simulada.</span></div>` : ''}
          <p class="muted small" style="margin:0 0 8px">Uma conta só da plataforma em cada serviço. Os clientes não precisam de conta lá: eles gastam tokens comprados de você. A voz gera áudio no mesmo serviço onde foi clonada.</p>
          ${svc('eleven', 'ElevenLabs · vozes com IA', state.eleven_on || state.from_env, state.key_hint || '.env', 'elevenlabs.io › Developers › API Keys')}
          ${svc('zayedvoz', 'Zayed Voz · clonagem de voz (nosso motor)', state.zayedvoz_on, state.zayedvoz_hint, 'Zayed Voz › Minha conta › Chave de API, entrando como administrador')}
          ${svc('minimax', `MiniMax · clonagem de voz${state.zayedvoz_on ? ' (só as vozes antigas)' : ''}`, state.minimax_on, state.minimax_hint, 'minimax.io › API Keys')}
          ${state.zayedvoz_on && !state.fake ? '<div id="zvBox" class="zv-box muted small">Consultando o saldo no Zayed Voz…</div>' : ''}`;
      } else if (!state.configured) {
        html = `<div class="voice-key">${icon('alert')}<span>A voz com IA ainda não foi ativada nesta plataforma. Fale com o suporte.</span></div>`;
      } else if (!b.active || !b.limits?.voice) {
        html = `<div class="voice-key">${icon('alert')}<span>${!b.active ? 'Sua conta está sem plano ativo.' : 'Seu plano não inclui voz com IA.'} Para clonar vozes e gerar áudios, escolha um plano com voz.</span>
          <a class="btn btn-sm btn-primary" href="/app/configuracoes/assinatura" data-link>Ver planos</a></div>`;
      } else if (!b.unlimited && b.tokens.total < state.clone_cost) {
        html = `<div class="voice-key warn">${icon('alert')}<span><b>${b.tokens.total > 0 ? 'Seus tokens estão acabando.' : 'Seus tokens acabaram.'}</b>
          Você tem ${n(b.tokens.total)} tokens: não dá para clonar uma voz (custa ${n(state.clone_cost)}) ${b.tokens.total > 0 ? 'e dá para gerar só áudios bem curtos' : 'nem gerar áudios'}. Compre um pacote para continuar.</span>
          <button class="btn btn-sm btn-primary" data-buytokens>${icon('money')} Comprar tokens</button></div>`;
      } else {
        html = `<div class="voice-key ok">${icon('sparkle')}<span>${b.unlimited ? 'Tokens ilimitados.' : `Você tem <b>${n(b.tokens.total)} tokens</b>.`} Clonar uma voz custa ${n(state.clone_cost)} tokens e cada caractere de áudio gerado custa 1 token. Seu plano permite ${b.unlimited ? 'vozes sem limite' : `${n(state.max_voices)} ${state.max_voices === 1 ? 'voz clonada' : 'vozes clonadas'}`}.</span>
          ${b.unlimited ? '' : '<button class="btn btn-sm" data-buytokens>Comprar tokens</button>'}</div>`;
      }
      $('#keyBox').innerHTML = html;
      if ($('#zvBox')) drawZv();
      const planVoice = state.super || (b.active && b.limits?.voice);
      // Clonagem (MiniMax) e vozes com IA (ElevenLabs) são liberadas separadamente em cada plano.
      const cloneOk = state.clone_ready && planVoice && canUse('voice_clone');
      state.aiOk = state.ai_ready && planVoice && canUse('ai_voice');
      const can = cloneOk;
      const lockMsg = (k, ready) => (!ready ? 'Ainda não ativado nesta plataforma.' : !planVoice ? '' : !canUse(k) ? `Não está no seu plano. <a href="/app/configuracoes/assinatura" data-link>Ver planos</a>` : '');
      $('#clone').querySelector('.vg-lock')?.remove();
      const cm = lockMsg('voice_clone', state.clone_ready);
      if (cm) $('#clone').insertAdjacentHTML('afterbegin', `<div class="vg-lock">${icon('lock')} <span>Clonagem de voz: ${cm}</span></div>`);
      state.canClone = can;
      $('#clone').classList.toggle('off', !can);
    }
    function drawFiles() {
      const total = files.reduce((a, f) => a + f.size, 0);
      $('#picked').innerHTML = files.map((f, i) => `<div class="pick-row">${icon('mic', 'mini')}<span>${esc(f.name)}</span><span class="muted small">${mb(f.size)}</span>${f.name.startsWith('gravacao-') ? `<audio controls preload="none" src="${URL.createObjectURL(f)}" style="height:32px;max-width:220px"></audio>` : ''}<button type="button" class="btn btn-sm btn-ghost btn-icon" data-rm="${i}">${icon('x')}</button></div>`).join('')
        + (files.length ? `<div class="muted small">${files.length} de ${MAX_FILES} · ${mb(total)} de 55 MB</div>` : '');
      $('#go').disabled = !files.length || !state.canClone;
    }
    function drawList() {
      $('#list').innerHTML = state.voices.length ? state.voices.map((v) => `
        <div class="voice-row" data-id="${v.id}">
          <div class="v-ico">${icon('mic')}</div>
          <div style="flex:1;min-width:0"><b>${esc(v.name)}</b><div class="muted small"><span class="badge">${v.kind === 'ai' ? 'Voz com IA' : `Clonada · ${esc(v.provider_name || 'ElevenLabs')}`}</span> ${parseDate(v.created_at).toLocaleDateString(locale())}</div></div>
          <button class="btn btn-sm" data-play>${icon('play')} Ouvir</button>
          <button class="btn btn-sm btn-ghost btn-icon" data-ren title="Renomear">${icon('edit')}</button>
          <button class="btn btn-sm btn-ghost btn-icon btn-danger" data-del title="Apagar">${icon('trash')}</button>
        </div>`).join('') : 'Nenhuma voz ainda. Escolha uma voz com IA acima ou clone uma ao lado.';
      // Caixa "Gerar áudio com a voz": mesma lista de vozes, mantendo a escolhida.
      const sel = $('#speak').voice;
      const keep = state.pickVoice ?? sel.value;
      sel.innerHTML = state.voices.length ? state.voices.map((v) => `<option value="${v.id}">${esc(v.name)}</option>`).join('') : '<option value="">Clone ou escolha uma voz primeiro</option>';
      if (state.voices.some((v) => String(v.id) === String(keep))) sel.value = String(keep);
      state.pickVoice = null;
      $('#speak').querySelector('button[type=submit]').disabled = !state.voices.length;
    }
    // Galeria de vozes prontas (ElevenLabs).
    let lib = null;
    function drawGallery() {
      const box = $('#gallery');
      if (!state.ai_ready) { box.innerHTML = '<span>As vozes com IA ainda não foram ativadas nesta plataforma.</span>'; return; }
      if (!lib) { box.innerHTML = 'Carregando…'; return; }
      const q = $('#vgQ').value.trim().toLowerCase();
      const mine = new Set(state.voices.filter((v) => v.kind === 'ai').map((v) => v.ref));
      const shown = lib.filter((v) => !q || `${v.name} ${Object.values(v.labels || {}).join(' ')}`.toLowerCase().includes(q));
      const lock = !state.aiOk && state.ai_ready && !state.super;
      box.classList.remove('muted');
      box.innerHTML = (lock ? `<div class="vg-lock">${icon('lock')} <span>Vozes com IA: ${!canUse('ai_voice') ? 'não estão no seu plano.' : 'seu plano não inclui voz com IA.'} <a href="/app/configuracoes/assinatura" data-link>Ver planos</a></span></div>` : '')
        + (shown.map((v) => {
          const l = v.labels || {};
          const tags = [tr(l.gender), tr(l.age), l.accent ? `sotaque ${tr(l.accent)}` : ''].filter(Boolean).join(' · ');
          const has = mine.has(v.id);
          return `<div class="vg-card ${has ? 'on' : ''}" data-ref="${esc(v.id)}">
            <div class="vg-av">${esc(v.name.slice(0, 1))}</div>
            <div class="vg-info"><b>${esc(v.name.split(' - ')[0])}</b><span class="muted small">${esc(tags || 'Voz com IA')}</span></div>
            ${v.preview_url ? `<button class="btn btn-sm btn-ghost btn-icon" data-hear="${esc(v.preview_url)}" title="Ouvir amostra">${icon('play')}</button>` : ''}
            ${has ? `<span class="badge ok">${icon('check', 'mini')} Na conta</span>` : `<button class="btn btn-sm ${lock ? '' : 'btn-primary'}" data-addai="${esc(v.id)}" ${lock ? 'disabled' : ''}>${icon('plus')} Usar</button>`}
          </div>`;
        }).join('') || '<span class="muted">Nenhuma voz encontrada.</span>');
    }
    async function loadGallery() {
      if (!state.ai_ready || lib) return drawGallery();
      try {
        lib = await api('/voices/library');
      } catch (e) {
        $('#gallery').textContent = e.message;
        return;
      }
      drawGallery();
    }
    const load = async () => {
      const [vz, bill] = await Promise.all([api('/voices'), api('/billing').catch(() => null)]);
      state = { ...vz, billing: bill };
      drawKey();
      drawList();
      drawFiles();
      loadGallery();
    };
    $('#vgQ').oninput = drawGallery;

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

    // Gravar pelo microfone: a gravação entra na lista como se fosse um arquivo escolhido.
    let rec = null;
    const recLabel = () => { const s = Math.floor((Date.now() - rec.started) / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
    function stopRec() {
      if (!rec) return;
      clearInterval(rec.timer);
      rec.recorder.stop();
    }
    $('#rec').onclick = async () => {
      if (rec) return stopRec();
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
      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const secs = (Date.now() - rec.started) / 1000;
        rec = null;
        $('#rec').innerHTML = `${icon('mic')} Gravar minha voz`;
        $('#rec').classList.remove('btn-danger');
        if (secs < 10) return toast('Grave pelo menos 10 segundos de fala.', 'error');
        const mime = (recorder.mimeType || 'audio/webm').split(';')[0];
        const ext = { 'audio/ogg': 'ogg', 'audio/mp4': 'm4a' }[mime] || 'webm';
        add([new File(chunks, `gravacao-${new Date().toISOString().slice(11, 19).replace(/:/g, '')}.${ext}`, { type: mime })]);
        toast('Gravação pronta. Ouça na lista abaixo antes de clonar, se quiser.');
      };
      recorder.start(250);
      rec = { recorder, started: Date.now(), timer: setInterval(() => {
        $('#rec').innerHTML = `${icon('stop')} Parar gravação (${recLabel()})`;
        if (Date.now() - rec.started >= 300000) stopRec(); // até 5 minutos
      }, 250) };
      $('#rec').classList.add('btn-danger');
      $('#rec').innerHTML = `${icon('stop')} Parar gravação (0:00)`;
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
        const prog = progress($('#go'), `Clonando ${state.clone_provider === 'zayedvoz' ? 'no' : 'na'} ${esc(state.clone_provider_name || 'ElevenLabs')}…`, 20);
        let nv;
        try {
          const ids = [];
          for (const file of files) {
            const r = await fetch(apiUrl(`/api/media?hidden=1&name=${encodeURIComponent(file.name)}`), { method: 'POST', headers: { Authorization: `Bearer ${auth.token}`, 'Content-Type': file.type }, body: file });
            const j = await r.json();
            if (!r.ok) throw new Error(j.error || 'Falha ao enviar a gravação.');
            ids.push(j.id);
          }
          nv = await api('/voices', { method: 'POST', body: { name: f.name.value, media_ids: ids } });
          await prog(true);
        } finally {
          prog(false);
        }
        state.pickVoice = nv?.id; // já deixa a voz nova escolhida em "Gerar áudio com a voz"
        toast('Voz clonada! Digite um texto em "Gerar áudio com a voz" para ouvir.');
        files = [];
        f.reset();
        await load();
      } catch (err) {
        showErr(al, err);
      } finally {
        $('#go').innerHTML = `${icon('sparkle')} Clonar voz`;
        drawFiles();
      }
    };

    // Administrador: saldo da conta da plataforma no Zayed Voz e tokens grátis pelo cupom do dono.
    async function drawZv(z) {
      const box = $('#zvBox');
      if (!box) return;
      try {
        z = z || (await api('/voices/zv-balance'));
      } catch (err) {
        box.innerHTML = `${icon('alert')} Não consegui ver o saldo no Zayed Voz: ${esc(err.message)}`;
        return;
      }
      const n = (v) => Number(v || 0).toLocaleString(locale());
      box.classList.remove('muted');
      box.innerHTML = `<div class="zv-bal"><b>Saldo da plataforma no Zayed Voz:</b> ${z.unlimited ? 'ilimitado (conta de administrador)' : `<b class="${z.tokens < 1000 ? 'neg' : ''}">${n(z.tokens)} tokens</b>`}
          <span class="muted">É desse saldo que saem as clonagens e os áudios dos clientes daqui.</span></div>
        ${z.unlimited ? '' : `<form class="zv-coupon" id="zvCoupon" novalidate>
          <input class="input" name="code" placeholder="${z.coupon_on ? 'Cupom guardado (ou digite outro)' : 'Cupom do Zayed Voz'}" autocomplete="off" />
          <input class="input" name="tokens" type="number" min="1" max="100000000" step="1" value="1000000" title="Quantos tokens" />
          <button class="btn btn-sm btn-primary" type="submit">${icon('gift')} Liberar tokens grátis</button>
          <label class="check-row"><input type="checkbox" name="save" ${z.coupon_on ? 'checked' : ''} /> <span>Guardar o cupom: completa o saldo sozinho quando acabar e puxa os tokens dos pacotes vendidos aqui</span></label>
          <div class="hint">Crie o cupom em Zayed Voz › Administração › Cupons (entrando como dono).${z.coupon_on ? ' Já há um cupom guardado.' : ''}</div>
        </form>`}`;
      const f = $('#zvCoupon');
      if (f) f.onsubmit = async (e) => {
        e.preventDefault();
        const btn = f.querySelector('button');
        btn.disabled = true;
        try {
          const r = await api('/voices/zv-coupon', { method: 'PUT', body: { code: f.code.value, tokens: Number(f.tokens.value), save: f.save.checked } });
          toast(`Pronto! Agora a plataforma tem ${n(r.tokens)} tokens no Zayed Voz.`);
          drawZv(r);
        } catch (err) {
          toast(err.message, 'error');
          btn.disabled = false;
        }
      };
    }

    // Cliente: comprar tokens sem sair daqui (os pacotes e preços são os do Zayed Voz; paga com Pix no checkout).
    async function buyTokens() {
      let b;
      try {
        b = await api('/billing');
      } catch (err) {
        return toast(err.message, 'error');
      }
      if (!b.active && !b.unlimited) return toast('Assine um plano antes de comprar tokens.', 'error');
      if (!b.packs?.length) return toast('Nenhum pacote de tokens à venda agora. Fale com o suporte.', 'error');
      const n = (v) => Number(v || 0).toLocaleString(locale());
      const pick = b.packs.find((p) => p.featured) || b.packs[0];
      await modal({
        title: 'Comprar tokens de voz',
        body: `<p class="muted small" style="margin-top:0">Você tem ${n(b.tokens?.total)} tokens. Escolha um pacote e pague com Pix: os tokens entram na hora em que o pagamento é confirmado.</p>
          <div class="buy-packs">${b.packs.map((p) => `<label class="buy-pack ${p.featured ? 'featured' : ''}"><input type="radio" name="pack" value="${p.id}" ${p === pick ? 'checked' : ''} />
            <span><b>${n(p.tokens)} tokens</b>${p.name ? `<small class="muted">${esc(p.name)}</small>` : ''}</span><b class="buy-price">${esc(p.price)}</b></label>`).join('')}</div>`,
        confirm: 'Pagar com Pix',
        onConfirm: (f) => ctx.navigate(`/app/checkout?tipo=creditos&id=${f.pack.value}&volta=vozes`),
      });
    }
    const tokenErr = (msg) => /tokens insuficientes/i.test(msg);
    function showErr(al, err) {
      al.innerHTML = esc(err.message) + (tokenErr(err.message) && !state.super ? ` <button type="button" class="btn btn-sm btn-primary" data-buytokens>${icon('money')} Comprar tokens</button>`
        : state.super && /sem saldo/i.test(err.message) ? ' Libere tokens grátis com o cupom no quadro do Zayed Voz, no topo desta página.' : '');
      al.hidden = false;
    }

    root.addEventListener('click', async (e) => {
      if (e.target.closest('[data-buytokens]')) return buyTokens();
      try {
        const kb = e.target.closest('[data-key]');
        if (kb && kb.dataset.key === 'zayedvoz') {
          return modal({
            title: 'Ligar o Zayed Voz',
            body: `<div class="field"><label>Endereço do Zayed Voz</label><input class="input" name="url" placeholder="https://…" /></div>
              <div class="field"><label>Chave de API (da sua conta de administrador lá)</label><input class="input" name="key" type="password" autocomplete="off" placeholder="zv_…" /></div>
              <p class="hint">Com o Zayed Voz ligado, as vozes novas são clonadas nele. Ele não cobra da conta de administrador: o cliente paga em tokens daqui. As vozes antigas continuam na MiniMax.</p>`,
            confirm: 'Ligar',
            onConfirm: async (f) => {
              const r = await api('/voices/key', { method: 'PUT', body: { provider: 'zayedvoz', url: f.url.value, api_key: f.key.value } });
              toast(r.unlimited ? 'Zayed Voz ligado.' : 'Zayed Voz ligado, mas essa conta lá não é de administrador: os áudios vão gastar o saldo dela.');
              await load();
            },
          });
        }
        if (kb) {
          const mm = kb.dataset.key === 'minimax';
          const name = mm ? 'MiniMax' : 'ElevenLabs';
          return modal({
            title: `Ligar ${name}`,
            body: `<div class="field"><label>Chave da API da ${name}</label><input class="input" name="key" type="password" autocomplete="off" placeholder="${mm ? 'eyJ…' : 'sk_…'}" /></div>
              <p class="hint">A chave fica guardada só neste servidor e nunca aparece de novo no painel.</p>`,
            confirm: 'Ligar',
            onConfirm: async (f) => {
              await api('/voices/key', { method: 'PUT', body: { provider: mm ? 'minimax' : 'eleven', api_key: f.key.value } });
              toast(`${name} ligada.`);
              await load();
            },
          });
        }
        const hear = e.target.closest('[data-hear]');
        if (hear) {
          audio?.pause();
          audio = new Audio(hear.dataset.hear);
          return audio.play().catch(() => toast('Não consegui tocar a amostra.', 'error'));
        }
        const addai = e.target.closest('[data-addai]');
        if (addai) {
          addai.disabled = true;
          await api('/voices/library', { method: 'POST', body: { voice_id: addai.dataset.addai } });
          toast('Voz adicionada. Use no bloco "Áudio com voz" das automações ou em "Gerar voz com IA" no chat.');
          return load();
        }
        const uk = e.target.closest('[data-unkey]');
        if (uk && uk.dataset.unkey === 'zayedvoz') {
          if (!(await confirmDialog('Desligar o Zayed Voz?', 'As vozes clonadas no Zayed Voz param de gerar áudios até você ligar de novo. As vozes novas voltam a ser clonadas na MiniMax.', 'Desligar'))) return;
          await api('/voices/key?provider=zayedvoz', { method: 'DELETE' });
          return load();
        }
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
          const prog = progress(b, 'Gerando…', 15);
          let blob;
          try {
            blob = await voiceAudio(v.id, `Olá! Aqui é ${v.name}. Esta é uma amostra da minha voz no Zayed AI.`);
            await prog(true);
          } finally {
            prog(false);
            b.disabled = false;
            b.innerHTML = `${icon('play')} Ouvir`;
          }
          audio?.pause();
          audio = new Audio(URL.createObjectURL(blob));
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
          if (!(await confirmDialog(`Apagar a voz "${v.name}"?`, v.kind === 'ai' ? 'Ela sai da lista da conta (você pode adicionar de novo pela galeria). Blocos que usam esta voz deixam de mandar áudio.' : `Ela também é apagada na ${v.provider_name || 'ElevenLabs'}. Blocos que usam esta voz deixam de mandar áudio.`, 'Apagar'))) return;
          await api(`/voices/${v.id}`, { method: 'DELETE' });
          toast('Voz apagada.');
          await load();
        }
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    // Gerar áudio com a voz escolhida a partir do texto digitado.
    const sp = $('#speak');
    sp.text.addEventListener('input', () => ($('#speakCount').textContent = `${sp.text.value.length.toLocaleString(locale())} / 1.000 caracteres`));
    sp.addEventListener('submit', async (e) => {
      e.preventDefault();
      const al = sp.querySelector('.alert');
      const btn = sp.querySelector('button[type=submit]');
      al.hidden = true;
      const text = sp.text.value.trim();
      if (!sp.voice.value) { al.textContent = 'Clone ou escolha uma voz primeiro.'; al.hidden = false; return; }
      if (!text) { al.textContent = 'Digite o texto que a voz vai falar.'; al.hidden = false; return; }
      btn.disabled = true;
      const prog = progress(btn, 'Gerando…', 12 + text.length / 30);
      try {
        const url = URL.createObjectURL(await voiceAudio(sp.voice.value, text));
        await prog(true);
        audio?.pause();
        const el = $('#speakAudio');
        el.src = url;
        el.hidden = false;
        el.play().catch(() => {});
        const name = state.voices.find((v) => String(v.id) === sp.voice.value)?.name || 'voz';
        Object.assign($('#speakDown'), { href: url, download: `${name}.mp3`.replace(/[\\/:*?"<>|]+/g, '_'), hidden: false });
      } catch (err) {
        showErr(al, err);
      } finally {
        prog(false);
        btn.disabled = false;
        btn.innerHTML = `${icon('sparkle')} Gerar áudio`;
      }
    });

    load().catch((e) => ($('#list').textContent = e.message));
    return { destroy: () => audio?.pause() };
  },
};
