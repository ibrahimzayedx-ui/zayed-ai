// Conexões: os números de WhatsApp da conta, cada um com seu QR Code, cor e robô ligado ou desligado.
import { openExtensionModal } from '../extension.js?v=202612221256';
import { api, url, apiUrl } from '../api.js?v=202612221256';
import { icon, esc, formatPhone, toast, modal, confirmDialog, parseDate, numLabel } from '../ui.js?v=202612221256';
import { locale } from '../i18n.js?v=202612221256';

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
// Endereço público para o uazapi avisar das mensagens (passa pela ponte, se houver).
const uazHook = () => location.origin + apiUrl('/api/public/uazapi/webhook');
const connectBody = (c, extra = {}) => (c.kind === 'uazapi' ? { hook_base: uazHook(), ...extra } : undefined);
const UAZ_LOGO = '<svg viewBox="0 0 32 32" class="uaz-logo" aria-hidden="true"><rect width="32" height="32" rx="8" fill="#2f6fde"/><path d="M16 6.5v3" stroke="#fff" stroke-width="2" stroke-linecap="round"/><circle cx="16" cy="6" r="1.6" fill="#fff"/><rect x="7.5" y="10" width="17" height="13" rx="4.5" fill="#fff"/><circle cx="12.5" cy="16.5" r="2" fill="#2f6fde"/><circle cx="19.5" cy="16.5" r="2" fill="#2f6fde"/><path d="M12 23.5l-2 3 4.5-3" fill="#fff"/></svg>';
const META_LOGO = '<svg viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="8" fill="#0866ff"/><path d="M9.5 20.5c0-4.5 2-8.5 4.2-8.5 1.8 0 3 2.4 4.6 5.2 1.4 2.4 2.4 3.6 3.6 3.6 1.4 0 2.1-1.4 2.1-3.4 0-3.1-1.5-5.4-3.2-5.4-1.4 0-2.6 1.6-3.8 3.6M9.5 20.5c0 1.6.7 2.4 1.7 2.4 1.4 0 2.6-1.8 4.6-5.4" fill="none" stroke="#fff" stroke-width="2.1" stroke-linecap="round"/></svg>';
const WA_LOGO = '<svg viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="8" fill="#22c55e"/><path d="M16 7.5a8.5 8.5 0 0 0-7.4 12.7L7.5 24.5l4.4-1.1A8.5 8.5 0 1 0 16 7.5z" fill="none" stroke="#fff" stroke-width="1.9" stroke-linejoin="round"/><path d="M13 12.6c.2-.5.5-.5.8-.5h.5c.2 0 .4 0 .5.4l.7 1.6c.1.2 0 .4-.1.6l-.5.6c.6 1.2 1.6 2.1 2.8 2.7l.6-.6c.2-.2.4-.2.6-.1l1.6.8c.3.1.3.3.3.5 0 .9-.7 1.8-1.7 1.8-2.9 0-6.4-3.4-6.4-6.3 0-.6.1-1.1.3-1.5z" fill="#fff"/></svg>';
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
          ${c.kind === 'uazapi' && !c.uazapi?.ready
            ? `<button class="btn btn-primary btn-block" data-uaz>${icon('key')} Informar dados do uazapi</button>`
            : c.kind === 'cloud'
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
          ${c.kind === 'uazapi'
            ? `<div class="cc-logo uaz">${UAZ_LOGO}</div><div><b>uazapi</b><div class="muted small">QR code na nuvem</div></div>`
            : `<div class="cc-logo">${icon('whatsapp')}</div>
          <div><b>WhatsApp</b>${c.kind === 'cloud' ? ' <span class="badge badge-blue">API oficial</span>' : ''}<div class="muted small">${c.status === 'connected' ? (c.kind === 'cloud' ? 'Conectado pela API oficial da Meta' : 'Conectado pelo WhatsApp Web') : 'Sem conexão no momento'}</div></div>`}
        </div>
        <h3 class="cc-name"><span class="cc-color"></span>${esc(numLabel(c))}</h3>
        <div class="muted small cc-meta">${c.status === 'connected'
          ? `${c.phone ? `Número ${esc(formatPhone(c.phone))}` : 'Número conectado'}${c.connected_at ? `, conectado desde ${since(c.connected_at)}.` : '.'}`
          : c.kind === 'cloud' ? 'Informe os dados da API oficial para deixar este número respondendo sozinho.' : c.kind === 'uazapi' && !c.uazapi?.ready ? 'Informe o servidor e o token da sua instância uazapi para conectar este número.' : 'Leia o QR code no celular para deixar este número respondendo sozinho.'}</div>
        ${body ? `<div class="cc-body">${body}</div>` : ''}
        <div class="cc-foot">
          <span class="pop-wrap"><button type="button" class="cc-manage" data-menu>${icon('gear')} Gerenciar</button></span>
          ${c.status === 'connected'
            ? `<label class="switch" title="${c.paused ? 'Robô desligado neste número: só a equipe responde' : 'Respostas automáticas ligadas neste número'}"><input type="checkbox" data-bot ${c.paused ? '' : 'checked'} /><span></span></label>`
            : c.kind === 'cloud' || (c.kind === 'uazapi' && !c.uazapi?.ready) || ['qr', 'starting', 'syncing'].includes(c.status) ? '' : '<button class="btn btn-sm cc-connect" data-connect>Conectar</button>'}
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
      return chooseWay();
    };

    // "Como você quer conectar?": as três formas lado a lado; clicar numa já cria a conexão.
    function chooseWay() {
      const back = document.createElement('div');
      back.className = 'modal-back';
      const ways = [
        ['cloud', META_LOGO, 'API Oficial da Meta', 'Recomendado', 'Você autoriza pelo Facebook e o número passa a ser oficial, sem risco de bloqueio por automação. A Meta cobra por conversa, direto no cartão cadastrado na sua conta WhatsApp Business.',
          [['ok', icon('shield'), 'Sem risco de banimento'], ['', icon('clock'), 'Responde em até 24h após o contato'], ['', icon('card'), 'Pago por conversa']]],
        ['qr', WA_LOGO, 'QR code', 'Como no WhatsApp Web', 'Você lê um QR code no celular, como faz para abrir o WhatsApp Web. Não passa pela Meta e não tem custo por mensagem.',
          [['warn', icon('alert'), 'Risco de bloqueio do número'], ['', icon('chat'), 'Sem limite de janela'], ['', icon('money'), 'Sem custo por mensagem']]],
        ['uazapi', UAZ_LOGO, 'uazapi', 'QR code na nuvem', 'Também por QR code, mas quem mantém a conexão é o servidor da uazapi. Não ocupa memória da sua máquina e continua ligado sozinho.',
          [['warn', icon('alert'), 'Risco de bloqueio do número'], ['', icon('chat'), 'Sem limite de janela'], ['', icon('cloud'), 'Servidor externo']]],
      ];
      back.innerHTML = `<div class="modal card way-modal">
          <button type="button" class="btn btn-sm btn-ghost btn-icon way-x" title="Fechar">${icon('x')}</button>
          <h2>Como você quer conectar?</h2>
          <p class="muted small">As duas formas enviam e recebem mensagens pelo seu número. A diferença está em quem responde pelo envio.</p>
          <div class="way-grid">${ways.map(([k, logo, t, sub, txt, pts]) => `
            <button type="button" class="way-card" data-way="${k}">
              <span class="way-top"><span class="way-logo">${logo}</span><span><b>${t}</b><em>${sub}</em></span></span>
              <span class="way-txt">${txt}</span>
              <span class="way-pts">${pts.map(([c, ic, l]) => `<span class="${c}">${ic}${l}</span>`).join('')}</span>
            </button>`).join('')}</div>
          <div class="way-warn">${icon('alert')}<div><b>Vai conectar por QR code? Use um número dedicado.</b><span>Automação por QR é feita por fora do aplicativo oficial e pode levar o número a ser bloqueado pelo WhatsApp, principalmente em envios para quem nunca falou com você.</span></div></div>
        </div>`;
      document.body.append(back);
      const close = () => back.remove();
      back.querySelector('.way-x').onclick = close;
      back.addEventListener('mousedown', (e) => e.target === back && close());
      back.querySelectorAll('[data-way]').forEach((b) => (b.onclick = async () => {
        const way = b.dataset.way;
        back.querySelectorAll('[data-way]').forEach((x) => (x.disabled = true));
        try {
          const c = await api('/connections', { method: 'POST', body: { kind: way } });
          close();
          await load();
          if (way === 'cloud') cloudModal(c);
          else if (way === 'uazapi' && !c.uazapi?.ready) uazModal(c); // sem uazapi no servidor: informa a instância própria
          else {
            api(`/connections/${c.id}/connect`, { method: 'POST', body: connectBody(c) }).catch((e) => toast(e.message, 'error'));
            qrModal(c.id);
          }
        } catch (e) {
          back.querySelectorAll('[data-way]').forEach((x) => (x.disabled = false));
          toast(e.message, 'error');
        }
      }));
    }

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
      let hold = false; // digitando o telefone do código de pareamento: não redesenha por cima
      const paint = () => {
        const c = (data.connections || []).find((x) => x.id === id);
        if (!c || (hold && c.status === 'qr')) return;
        const box = back.querySelector('.qr-modal-box');
        const note = back.querySelector('.qr-modal-note');
        if (c.status === 'connected') {
          box.innerHTML = `<div class="qr-modal-ok">${icon('check')}<b>Conectado!</b><span>${esc(numLabel(c))}</span></div>`;
          note.textContent = 'Pronto: o número já está ativo. Escolha a automação dele em Automações.';
          setTimeout(close, 1800);
        } else if (c.status === 'qr' && c.paircode) {
          box.innerHTML = `<div class="qr-pair"><span class="muted small">Código de conexão</span><b>${esc(c.paircode)}</b><span class="muted small">No celular: WhatsApp › Aparelhos conectados › Conectar um aparelho › <b>Conectar com número de telefone</b>, e digite o código.</span></div>`;
          note.textContent = 'O código vale por poucos minutos.';
        } else if (c.status === 'qr' && c.qr) {
          box.innerHTML = `<img src="${esc(c.qr)}" alt="QR Code do WhatsApp" />${c.kind === 'uazapi' ? '<button type="button" class="btn btn-sm btn-ghost qr-pair-btn">Não consegue ler? Conectar com o número de telefone</button>' : ''}`;
          note.textContent = 'O código muda a cada 20 segundos. Se expirar, ele se renova aqui sozinho.';
          box.querySelector('.qr-pair-btn')?.addEventListener('click', () => {
            box.innerHTML = `<form class="qr-pair-form"><label class="muted small">Número do WhatsApp com DDI e DDD</label><input class="input" name="phone" inputmode="numeric" placeholder="5511999999999" required /><button class="btn btn-primary btn-sm">Gerar código</button></form>`;
            hold = true;
            box.querySelector('form').onsubmit = async (ev) => {
              ev.preventDefault();
              hold = false;
              try { await api(`/connections/${c.id}/connect`, { method: 'POST', body: connectBody(c, { phone: ev.target.phone.value }) }); await load(); } catch (e2) { toast(e2.message, 'error'); }
            };
          });
        } else if (c.status === 'syncing') {
          box.innerHTML = '<div class="qr-modal-wait"><div class="spinner"></div>Sincronizando as conversas…</div>';
          note.textContent = '';
        } else {
          box.innerHTML = c.error && !['starting'].includes(c.status) ? `<div class="alert">${icon('alert')}<span>${esc(c.error)}</span></div>` : '<div class="qr-modal-wait"><div class="spinner"></div>Preparando o código…</div>';
          note.textContent = c.error ? '' : c.kind === 'uazapi' ? 'Criando a conexão no uazapi. Leva alguns segundos.' : 'Criando a conexão no servidor. Isso leva até um minuto na primeira vez.';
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
    function uazModal(c) {
      return modal({
        title: `uazapi · ${c.name}`,
        body: `<p class="muted small" style="margin-top:0">No painel do uazapi, abra a instância e copie o endereço do servidor e o token dela. ${c.uazapi?.server ? `Hoje: <b>${esc(c.uazapi.server)}</b>.` : ''}</p>
          <div class="field"><label>Servidor uazapi</label><input class="input mono" name="url" placeholder="https://suaempresa.uazapi.com" /></div>
          <div class="field"><label>Token da instância</label><input class="input mono" type="password" name="token" autocomplete="off" /></div>`,
        confirm: 'Salvar e conectar',
        onConfirm: async (f) => {
          const r = await api(`/connections/${c.id}/uazapi`, { method: 'PUT', body: { url: f.url.value, token: f.token.value } });
          await load();
          api(`/connections/${c.id}/connect`, { method: 'POST', body: connectBody(r) }).catch((e) => toast(e.message, 'error'));
          setTimeout(() => qrModal(c.id), 50);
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
        else if (m === 'qr') { act(() => api(`/connections/${c.id}/connect`, { method: 'POST', body: connectBody(c) })); qrModal(c.id); }
        else if (m === 'uaz') uazModal(c);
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
          ${c.kind === 'uazapi' ? `<button class="dd-item" data-m="uaz">${icon('key')}<span>Dados do uazapi</span></button>` : ''}
          ${c.kind === 'cloud' ? `<button class="dd-item" data-m="cloud">${icon('key')}<span>Dados da API oficial</span></button><button class="dd-item" data-m="hook">${icon('link')}<span>Dados do webhook</span></button>` : ''}
          ${c.status === 'connected' ? `<button class="dd-item" data-m="disconnect">${icon('logout')}<span>Desconectar</span></button>` : c.kind === 'cloud' ? '' : `<button class="dd-item" data-m="qr">${icon('qr')}<span>Ler QR code</span></button>`}
          <div class="dd-sep"></div>
          <button class="dd-item danger" data-m="remove">${icon('trash')}<span>Remover conexão</span></button>
        </div>`);
        openMenu = wrap.querySelector('.conn-menu');
      } else if (e.target.closest('[data-uaz]')) {
        uazModal(c);
      } else if (e.target.closest('[data-cloud]')) {
        cloudModal(c);
      } else if (e.target.closest('[data-hook]')) {
        hookInfo(c);
      } else if (e.target.closest('[data-connect]')) {
        e.target.closest('button').disabled = true;
        act(() => api(`/connections/${c.id}/connect`, { method: 'POST', body: connectBody(c) }));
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
