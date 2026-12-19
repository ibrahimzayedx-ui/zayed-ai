// Conexões: os números de WhatsApp da conta, cada um com seu QR Code, cor e robô ligado ou desligado.
import { openExtensionModal } from '../extension.js?v=202612182137';
import { api, url, apiUrl } from '../api.js?v=202612182137';
import { icon, esc, formatPhone, toast, modal, confirmDialog, parseDate, numLabel } from '../ui.js?v=202612182137';
import { locale } from '../i18n.js?v=202612182137';

export const CONN_COLORS = ['#3b82f6', '#10b981', '#8b5cf6', '#ec4899', '#f59e0b', '#ef4444', '#14b8a6', '#64748b'];
const STATUS = {
  connected: ['on', 'Conectado'],
  qr: ['wait', 'Aguardando leitura do QR'],
  starting: ['wait', 'Abrindo o WhatsApp'],
  syncing: ['wait', 'Sincronizando'],
  error: ['off', 'Erro na conexão'],
  disconnected: ['off', 'Desconectado'],
};
const dateBR = (s) => (s ? parseDate(s).toLocaleDateString(locale()) : '');
const since = (s) => parseDate(s).toLocaleString(locale(), { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const when = (s) => parseDate(s).toLocaleString(locale(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

export default {
  mount(root) {
    setTimeout(() => { const b = root.querySelector('[data-ext]'); if (b) b.onclick = () => openExtensionModal(); }); // extensão do Chrome
    root.innerHTML = `
      <div class="page">
        <div class="page-head"><div><h1>Conexões de WhatsApp</h1><p>Conecte um número para automações que funcionam 24h, sem depender do navegador aberto.</p></div></div>
        <div class="conn-head">
          <div>
            <h2>Números registrados <span class="conn-count" id="usage"></span></h2>
            <a class="conn-upsell" id="upsell" href="/app/configuracoes/assinatura" data-link hidden>${icon('plus')} Quer mais números? Veja os planos</a>
          </div>
          <button class="btn" data-ext>${icon('download')} Extensão do Chrome</button>
          <span id="addWrap" class="add-wrap"><button class="btn btn-primary" id="add">${icon('plus')} Conectar número</button></span>
        </div>
        <div class="conn-grid" id="list"><div class="loading">Carregando…</div></div>
        <div class="card card-pad stability" id="stab"></div>
      </div>`;

    const $ = (s) => root.querySelector(s);
    let data = null;
    let stab = { minutes: 10, drops: [] };
    let openMenu = null;

    function card(c) {
      const [cls, label] = STATUS[c.status] || STATUS.disconnected;
      const color = c.color || CONN_COLORS[0];
      let body = '';
      if (c.status === 'qr' && c.qr) {
        body = `<div class="qr-box"><img src="${esc(c.qr)}" alt="QR Code do WhatsApp" /></div>
          <p class="hint qr-help">No celular: WhatsApp › <b>Aparelhos conectados</b> › <b>Conectar um aparelho</b> e aponte para o código.</p>
          <button class="btn btn-sm btn-block" data-disconnect>${icon('x')} Cancelar</button>`;
      } else if (['starting', 'syncing'].includes(c.status)) {
        body = `<div class="qr-placeholder"><div><div class="spinner"></div>${c.status === 'syncing' ? 'Sincronizando as conversas…' : esc(c.note || 'Abrindo o WhatsApp Web…')}</div></div>`;
      } else if (c.status !== 'connected') {
        body = `${c.error ? `<div class="alert">${icon('alert')}<span>${esc(c.error)}</span></div>` : ''}
          ${c.kind === 'cloud'
            ? `<button class="btn btn-primary btn-block" data-cloud>${icon('key')} ${c.cloud?.phone_id ? 'Revisar dados da API' : 'Informar dados da API'}</button>${c.cloud?.phone_id ? `<button class="btn btn-sm btn-block" data-connect style="margin-top:8px">${icon('refresh')} Tentar conectar de novo</button>` : ''}`
            : ''}`;
      } else if (c.kind === 'cloud') {
        const Q = { GREEN: ['ok', 'Alta'], YELLOW: ['warn', 'Média'], RED: ['bad', 'Baixa'] }[c.cloud?.quality] || ['', 'sem dados'];
        body = `<div class="cloud-mini"><span>Qualidade do número: <b class="q-${Q[0]}">${Q[1]}</b></span>${c.cloud?.verified_name ? `<span>Nome na Meta: <b>${esc(c.cloud.verified_name)}</b></span>` : ''}</div>
          <button class="btn btn-sm btn-block" data-hook>${icon('link')} Dados do webhook</button>`;
      }
      return `<div class="conn-card2" data-id="${c.id}" style="--cc:${color}">
        <div class="cc-top">
          <span class="cc-status ${cls}"><span class="dot"></span>${label}</span>
          <a class="cc-wa" href="https://web.whatsapp.com" target="_blank" rel="noopener">whatsapp.com ${icon('external')}</a>
        </div>
        <div class="cc-id">
          <div class="cc-logo">${icon('whatsapp')}</div>
          <div><b>WhatsApp</b>${c.kind === 'cloud' ? ' <span class="badge badge-blue">API oficial</span>' : ''}<div class="muted small">${c.status === 'connected' ? (c.kind === 'cloud' ? 'Conectado pela API oficial da Meta' : 'Conectado pelo WhatsApp Web') : 'Sem conexão no momento'}</div></div>
        </div>
        <h3 class="cc-name"><span class="cc-color"></span>${esc(numLabel(c))}</h3>
        <div class="muted small cc-meta">${c.status === 'connected'
          ? `${c.phone ? `Número ${esc(formatPhone(c.phone))}` : 'Número conectado'}${c.connected_at ? `, conectado desde ${since(c.connected_at)}.` : '.'}`
          : c.kind === 'cloud' ? 'Informe os dados da API oficial para deixar este número respondendo sozinho.' : 'Leia o QR code no celular para deixar este número respondendo sozinho.'}</div>
        ${body ? `<div class="cc-body">${body}</div>` : ''}
        <div class="cc-foot">
          <span class="pop-wrap"><button type="button" class="cc-manage" data-menu>${icon('gear')} Gerenciar</button></span>
          ${c.status === 'connected'
            ? `<label class="switch" title="${c.paused ? 'Robô desligado neste número: só a equipe responde' : 'Respostas automáticas ligadas neste número'}"><input type="checkbox" data-bot ${c.paused ? '' : 'checked'} /><span></span></label>`
            : c.kind === 'cloud' || ['qr', 'starting', 'syncing'].includes(c.status) ? '' : '<button class="btn btn-sm cc-connect" data-connect>Conectar</button>'}
        </div>
      </div>`;
    }

    function drawStab() {
      const drops = stab.drops;
      const quedas = drops.filter((d) => d.kind === 'queda');
      $('#stab').innerHTML = `
        <div class="stab-head">
          <div><h2>Estabilidade</h2>
            <p class="card-sub">Uma <b>queda</b> é quando o número ficou fora do ar por mais tempo que o limite ao lado. Abaixo disso conta como <b>instabilidade</b>: a conexão voltou sozinha.</p></div>
          <label class="stab-limit"><span class="muted small">Considerar queda acima de</span>
            <select class="input input-sm" id="limit">${[2, 5, 10, 15, 30, 60].map((m) => `<option value="${m}" ${m === stab.minutes ? 'selected' : ''}>${m} minutos</option>`).join('')}</select></label>
        </div>
        ${drops.length ? `<div class="stab-sum"><span class="badge badge-red">${quedas.length} queda(s)</span><span class="badge badge-yellow">${drops.length - quedas.length} instabilidade(s)</span><span class="muted small">nos últimos 7 dias</span></div>
          <div class="stab-list">${drops.slice(0, 15).map((d) => `
            <div class="stab-row"><span class="dot" style="color:${d.kind === 'queda' ? 'var(--danger)' : 'var(--warn)'}"></span>
              <b>${esc(d.name)}</b><span class="muted">${d.kind === 'queda' ? 'Queda' : 'Instabilidade'} em ${when(d.down_at)}</span>
              <span class="muted" style="margin-left:auto">${d.up_at ? `${d.minutes} min fora do ar` : 'ainda fora do ar'}</span></div>`).join('')}</div>`
          : '<p class="muted" style="margin:6px 0 0">Nenhuma queda registrada nos últimos 7 dias.</p>'}`;
    }

    function draw() {
      const list = data.connections || [];
      const pad = (n) => String(n).padStart(2, '0');
      const full = list.length >= data.max;
      $('#usage').textContent = data.unlimited ? `(${pad(list.length)})` : `${list.length} de ${data.max} ${data.max === 1 ? 'número' : 'números'} ${data.trial ? 'no teste grátis' : 'do seu plano'}`;
      $('#usage').classList.toggle('full', full);
      $('#usage').title = data.unlimited ? 'Acesso total' : data.plan ? `Limite do plano ${data.plan}` : 'Conta sem plano ativo';
      $('#upsell').hidden = !data.can_upgrade;
      // No limite do plano (ou do teste grátis) o botão fica inativo; o link ao lado leva aos planos.
      $('#add').disabled = full;
      $('#add').title = !full ? ''
        : data.trial ? 'O teste grátis permite 1 número. Assine um plano com mais números para conectar outro.'
        : `Seu plano permite ${data.max} ${data.max === 1 ? 'número' : 'números'}. Veja os planos para conectar mais.`;
      $('#addWrap').title = $('#add').title;
      $('#list').innerHTML = list.length
        ? list.map(card).join('')
        : `<div class="card"><div class="empty"><div><div class="icon-wrap">${icon('whatsapp')}</div><h3>Nenhum número ainda</h3><div class="small">Conecte o número que vai atender seus clientes.</div></div></div></div>`;
    }

    async function load() {
      [data, stab] = await Promise.all([api('/connections'), api('/connections/stability')]);
      draw();
      qrOpen?.paint();
      drawStab();
    }

    const closeMenu = () => {
      openMenu?.remove();
      openMenu = null;
    };
    const rename = (c) =>
      modal({
        title: 'Renomear número',
        body: `<div class="field"><label>Nome</label><input class="input" name="name" maxlength="40" value="${esc(c.name)}" /></div>`,
        confirm: 'Salvar',
        onConfirm: async (f) => {
          await api(`/connections/${c.id}`, { method: 'PATCH', body: { name: f.name.value } });
          await load();
        },
      });
    const pickColor = (c) =>
      modal({
        title: `Cor de "${c.name}"`,
        body: `<p class="muted small" style="margin-top:0">A cor marca as conversas deste número no chat ao vivo.</p>
          <div class="color-pick">${CONN_COLORS.map((x) => `<label><input type="radio" name="color" value="${x}" ${(c.color || CONN_COLORS[0]) === x ? 'checked' : ''} /><span style="background:${x}"></span></label>`).join('')}</div>`,
        confirm: 'Salvar',
        onConfirm: async (f) => {
          await api(`/connections/${c.id}`, { method: 'PATCH', body: { color: f.querySelector('[name=color]:checked')?.value } });
          await load();
        },
      });

    $('#add').onclick = () => {
      const list = data.connections || [];
      if (list.length >= data.max && data.can_upgrade) {
        return modal({
          title: 'Limite de números do seu plano',
          body: `<p>${data.plan ? `O plano <b>${esc(data.plan)}</b> permite` : 'Sem um plano ativo, a conta pode ter'} <b>${data.max} ${data.max === 1 ? 'número' : 'números'}</b> de WhatsApp, e você já está usando ${list.length === 1 ? 'ele' : 'todos'}.</p>
            <p class="muted">Para conectar outro chip, escolha um plano com mais números. A troca vale assim que o Pix for confirmado.</p>`,
          confirm: 'Ver planos',
          onConfirm: () => {
            history.pushState({}, '', url('/app/configuracoes/assinatura'));
            dispatchEvent(new PopStateEvent('popstate'));
          },
        });
      }
      return modal({
        title: 'Nova conexão',
        body: `<div class="field"><label>Nome da conexão</label><input class="input" name="name" maxlength="40" placeholder="ex.: o nome do atendente ou do número" /></div>
          <label class="field" style="margin-bottom:6px">Como conectar</label>
          <div class="conn-ways">
            <label class="conn-way"><input type="radio" name="way" value="qr" checked /><span><b>${icon('qr')} QR Code</b><em>Rápido e sem custo por mensagem. Usa o WhatsApp Web, que não é oficial: há risco de o número ser bloqueado, principalmente com disparos.</em></span></label>
            <label class="conn-way"><input type="radio" name="way" value="cloud" /><span><b>${icon('check')} API oficial da Meta</b><em>Sem risco de bloqueio por automação. Precisa de conta na Meta; respostas são grátis e mensagens de modelo são cobradas pela Meta.</em></span></label>
          </div>`,
        confirm: 'Continuar',
        onConfirm: async (f) => {
          const way = f.querySelector('[name=way]:checked').value;
          const c = await api('/connections', { method: 'POST', body: { name: f.name.value, kind: way } });
          await load();
          if (way === 'cloud') setTimeout(() => cloudModal(c), 50);
          else {
            api(`/connections/${c.id}/connect`, { method: 'POST' }).catch(() => {});
            setTimeout(() => qrModal(c.id), 50);
          }
        },
      });
    };

    // "Conectar seu WhatsApp": janela com o QR Code que se atualiza sozinha e fecha quando o número conecta.
    let qrOpen = null;
    function qrModal(id) {
      qrOpen?.close();
      const back = document.createElement('div');
      back.className = 'modal-back';
      back.innerHTML = `<div class="modal card qr-modal">
          <button type="button" class="btn btn-sm btn-ghost btn-icon qr-x" title="Fechar">${icon('x')}</button>
          <h2>Conectar seu WhatsApp</h2>
          <p class="muted">No celular, abra o WhatsApp e vá em <b>Aparelhos conectados</b> → <b>Conectar um aparelho</b>, e aponte para o código abaixo.</p>
          <div class="qr-modal-box"></div>
          <p class="muted small qr-modal-note"></p>
        </div>`;
      document.body.append(back);
      const close = () => { back.remove(); qrOpen = null; };
      back.querySelector('.qr-x').onclick = close;
      back.addEventListener('mousedown', (e) => e.target === back && close());
      const paint = () => {
        const c = (data.connections || []).find((x) => x.id === id);
        if (!c) return;
        const box = back.querySelector('.qr-modal-box');
        const note = back.querySelector('.qr-modal-note');
        if (c.status === 'connected') {
          box.innerHTML = `<div class="qr-modal-ok">${icon('check')}<b>Conectado!</b><span>${esc(numLabel(c))}</span></div>`;
          note.textContent = 'Pronto: o número já está ativo. Escolha a automação dele em Automações.';
          setTimeout(close, 1800);
        } else if (c.status === 'qr' && c.qr) {
          box.innerHTML = `<img src="${esc(c.qr)}" alt="QR Code do WhatsApp" />`;
          note.textContent = 'O código muda a cada 20 segundos. Se expirar, ele se renova aqui sozinho.';
        } else if (c.status === 'syncing') {
          box.innerHTML = '<div class="qr-modal-wait"><div class="spinner"></div>Sincronizando as conversas…</div>';
          note.textContent = '';
        } else {
          box.innerHTML = '<div class="qr-modal-wait"><div class="spinner"></div>Preparando o código…</div>';
          note.textContent = c.error || 'Criando a conexão no servidor. Isso leva até um minuto na primeira vez.';
        }
      };
      qrOpen = { id, close, paint };
      paint();
    }

    // Endereço que a Meta chama com as mensagens recebidas (passa pela ponte, se houver).
    const hookUrl = () => location.origin + apiUrl('/api/public/wacloud/webhook');
    const copyBtn = (v) => `<button type="button" class="btn btn-sm" data-copy="${esc(v)}">${icon('copy')} Copiar</button>`;
    function hookInfo(c) {
      return modal({
        title: 'Webhook da API oficial',
        wide: true,
        body: `<p class="muted small" style="margin-top:0">No painel da Meta (developers.facebook.com › seu app › WhatsApp › Configuração), em <b>Webhook</b>, clique em <b>Editar</b> e cole:</p>
          <div class="field"><label>URL de retorno de chamada</label><div class="copy-row"><input class="input mono" readonly value="${esc(hookUrl())}" />${copyBtn(hookUrl())}</div></div>
          <div class="field"><label>Token de verificação</label><div class="copy-row"><input class="input mono" readonly value="${esc(c.cloud?.verify_token || '')}" />${copyBtn(c.cloud?.verify_token || '')}</div></div>
          <p class="muted small">Depois, em <b>Campos do webhook</b>, assine o campo <b>messages</b>. Pronto: as mensagens dos clientes começam a chegar no chat do Zayed AI.</p>`,
        confirm: 'Fechar',
        onConfirm: () => {},
      });
    }
    function cloudModal(c) {
      const has = !!c.cloud?.phone_id;
      return modal({
        title: `API oficial · ${c.name}`,
        wide: true,
        body: `<ol class="cloud-steps muted small">
            <li>Em <b>developers.facebook.com</b>, crie um app do tipo <b>Empresa</b> e adicione o produto <b>WhatsApp</b>.</li>
            <li>Em <b>WhatsApp › Configuração da API</b>, adicione e verifique o número da empresa. Copie o <b>ID do número de telefone</b> e o <b>ID da conta do WhatsApp Business</b>.</li>
            <li>No <b>Gerenciador de Negócios › Usuários do sistema</b>, crie um usuário administrador, dê acesso ao app e à conta do WhatsApp e gere um <b>token permanente</b> com as permissões <code>whatsapp_business_messaging</code> e <code>whatsapp_business_management</code>.</li>
          </ol>
          <div class="row-2">
            <div class="field"><label>ID do número de telefone</label><input class="input mono" name="phone_id" inputmode="numeric" value="${esc(c.cloud?.phone_id || '')}" placeholder="ex.: 1234567890123" /></div>
            <div class="field"><label>ID da conta do WhatsApp Business</label><input class="input mono" name="waba_id" inputmode="numeric" value="${esc(c.cloud?.waba_id || '')}" placeholder="ex.: 9876543210987" /></div>
          </div>
          <div class="field"><label>Token de acesso permanente</label><input class="input mono" type="password" name="token" autocomplete="off" placeholder="${has ? 'Deixe vazio para manter o atual' : 'EAA…'}" /></div>
          <div class="field"><label>Chave secreta do app <span class="muted">(opcional, recomendado)</span></label><input class="input mono" type="password" name="app_secret" autocomplete="off" placeholder="${c.cloud?.has_secret ? 'Deixe vazio para manter a atual' : 'Configurações do app › Básico › Chave secreta'}" />
            <span class="hint">Com ela, o sistema só aceita avisos assinados pela Meta.</span></div>`,
        confirm: 'Salvar e conectar',
        onConfirm: async (f) => {
          const r = await api(`/connections/${c.id}/cloud`, { method: 'PUT', body: { phone_id: f.phone_id.value, waba_id: f.waba_id.value, token: f.token.value, app_secret: f.app_secret.value || undefined } });
          await load();
          if (r.status === 'error') throw new Error(r.error || 'Não foi possível conectar.');
          toast('Número oficial conectado. Falta só colar o webhook no painel da Meta.', 'ok');
          setTimeout(() => hookInfo(r), 50);
        },
      });
    }
    root.addEventListener('click', (e) => {
      const b = e.target.closest('[data-copy]');
      if (!b) return;
      navigator.clipboard?.writeText(b.dataset.copy).then(() => toast('Copiado.'), () => {});
    });

    root.addEventListener('click', async (e) => {
      if (!e.target.closest('.conn-menu')) closeMenu();
      const el = e.target.closest('.conn-card2');
      if (!el) return;
      const c = data.connections.find((x) => x.id === Number(el.dataset.id));
      const act = async (fn) => {
        try {
          await fn();
          await load();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
      const mi = e.target.closest('.conn-menu [data-m]');
      if (mi) {
        closeMenu();
        const m = mi.dataset.m;
        if (m === 'rename') rename(c);
        else if (m === 'color') pickColor(c);
        else if (m === 'qr') { act(() => api(`/connections/${c.id}/connect`, { method: 'POST' })); qrModal(c.id); }
        else if (m === 'cloud') cloudModal(c);
        else if (m === 'hook') hookInfo(c);
        else if (m === 'disconnect') {
          if (await confirmDialog(`Desconectar "${c.name}"?`, c.kind === 'cloud' ? 'O sistema para de enviar e receber por este número oficial até você conectar de novo.' : 'As mensagens deste número param de chegar até você ler o QR Code de novo.', 'Desconectar')) act(() => api(`/connections/${c.id}/disconnect`, { method: 'POST' }));
        } else if (m === 'remove') {
          if (await confirmDialog(`Remover "${c.name}"?`, 'O número é desconectado e sai da conta. As conversas continuam guardadas.', 'Remover')) act(() => api(`/connections/${c.id}`, { method: 'DELETE' }));
        }
        return;
      }
      if (e.target.closest('[data-menu]')) {
        const wrap = e.target.closest('.pop-wrap');
        const had = wrap.querySelector('.conn-menu');
        closeMenu();
        if (had) return;
        wrap.insertAdjacentHTML('beforeend', `<div class="conn-menu dropdown">
          <button class="dd-item" data-m="rename">${icon('edit')}<span>Renomear</span></button>
          <button class="dd-item" data-m="color">${icon('palette')}<span>Escolher cor</span></button>
          ${c.kind === 'cloud' ? `<button class="dd-item" data-m="cloud">${icon('key')}<span>Dados da API oficial</span></button><button class="dd-item" data-m="hook">${icon('link')}<span>Dados do webhook</span></button>` : ''}
          ${c.status === 'connected' ? `<button class="dd-item" data-m="disconnect">${icon('logout')}<span>Desconectar</span></button>` : c.kind === 'cloud' ? '' : `<button class="dd-item" data-m="qr">${icon('qr')}<span>Ler QR code</span></button>`}
          <div class="dd-sep"></div>
          <button class="dd-item danger" data-m="remove">${icon('trash')}<span>Remover conexão</span></button>
        </div>`);
        openMenu = wrap.querySelector('.conn-menu');
      } else if (e.target.closest('[data-cloud]')) {
        cloudModal(c);
      } else if (e.target.closest('[data-hook]')) {
        hookInfo(c);
      } else if (e.target.closest('[data-connect]')) {
        e.target.closest('button').disabled = true;
        act(() => api(`/connections/${c.id}/connect`, { method: 'POST' }));
        if (c.kind !== 'cloud') qrModal(c.id);
      } else if (e.target.closest('[data-disconnect]')) {
        act(() => api(`/connections/${c.id}/disconnect`, { method: 'POST' }));
      }
    });

    root.addEventListener('change', async (e) => {
      if (e.target.id === 'limit') {
        await api('/settings', { method: 'PATCH', body: { drop_minutes: Number(e.target.value) } });
        stab = await api('/connections/stability');
        drawStab();
        return toast('Limite de queda salvo.');
      }
      if (e.target.matches('[data-bot]')) {
        const id = e.target.closest('.conn-card2').dataset.id;
        try {
          await api(`/connections/${id}`, { method: 'PATCH', body: { paused: !e.target.checked } });
          toast(e.target.checked ? 'Robô ligado neste número.' : 'Robô desligado: só a equipe responde neste número.');
          await load();
        } catch (err) {
          toast(err.message, 'error');
        }
      }
    });

    let last = {};
    // Aplica um estado novo dos números e avisa quando um acabou de conectar.
    function apply(d) {
      for (const c of d.connections || []) {
        if (c.status === 'connected' && last[c.id] && last[c.id] !== 'connected') toast(`${numLabel(c)} conectado!`, 'ok');
        last[c.id] = c.status;
      }
      data = { ...data, ...d };
      if (!openMenu) draw();
      qrOpen?.paint();
    }

    // Enquanto algum número está abrindo, mostrando QR ou sincronizando, confere a cada 2,5 s.
    // Assim o QR novo (o WhatsApp troca o código a cada ~20 s) e o "Conectado" aparecem mesmo
    // quando o aviso em tempo real não chega (por exemplo, atrás de um proxy).
    const WAITING = ['starting', 'qr', 'syncing'];
    let busy = false;
    async function poll() {
      if (busy || document.hidden || (!qrOpen && !(data.connections || []).some((c) => WAITING.includes(c.status)))) return;
      busy = true;
      try { apply(await api('/connections')); } catch { /* tenta de novo no próximo ciclo */ } finally { busy = false; }
    }
    const timer = setInterval(poll, 2500);
    document.addEventListener('visibilitychange', poll); // voltou para a aba: atualiza na hora

    load().then(() => (data.connections || []).forEach((c) => (last[c.id] = c.status)))
      .catch((e) => ($('#list').innerHTML = `<div class="alert">${esc(e.message)}</div>`));

    return {
      onEvent(name, d) {
        if (name !== 'wa' || !d.connections) return;
        apply(d);
      },
      destroy() {
        clearInterval(timer);
        document.removeEventListener('visibilitychange', poll);
        qrOpen?.close();
      },
    };
  },
};
