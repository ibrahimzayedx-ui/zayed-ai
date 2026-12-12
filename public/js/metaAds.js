// Janela "Meta Ads": entrar com o Facebook (app da plataforma) e escolher a conta de anúncios. Token e app próprio ficam no avançado.
import { api, auth, url, BASE } from './api.js?v=202612121013';
import { icon, esc, toast, confirmDialog } from './ui.js?v=202612121013';

const META_LOGO = '<svg class="meta-logo" viewBox="0 0 36 24" aria-hidden="true"><path d="M8.2 2C4 2 1 7.3 1 12.4 1 16.9 3.3 21 7.2 21c2.8 0 4.7-2.1 7.1-6.2l1.5-2.6c.4-.7.8-1.3 1.1-1.9.4.7.8 1.4 1.2 2.1l1.6 2.7C22.5 19.4 24.6 21 27.6 21c4.2 0 7.4-4 7.4-9 0-5.3-2.9-10-7.2-10-2.8 0-5 2.2-7.3 5.8L19 9.7l-1.1-1.8C15.4 3.9 12.9 2 8.2 2Zm-.3 4c2.1 0 3.7 1.6 5.9 5.2l.5.8-1.6 2.6C10.6 18 9.2 17 8 17c-1.9 0-3-2-3-4.8C5 8.9 6.4 6 7.9 6Zm19.9 0C29.7 6 31 9 31 12.3c0 2.8-1.2 4.7-3.2 4.7-1.4 0-2.6-.9-4.4-4l-1.8-3c1.9-2.9 3.9-4 6.2-4Z" fill="currentColor"/></svg>';

// Endereço de retorno do Facebook: página fixa, sem "?" (o Facebook exige que seja idêntico na troca do código).
export const callbackUrl = () => location.origin + BASE + '/fb.html';

export async function openMetaAds(onChange) {
  let st;
  try {
    st = await api('/meta-ads');
  } catch (e) {
    return toast(e.message, 'error');
  }
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `<div class="card meta-modal" role="dialog" aria-label="Meta Ads">
    <div class="meta-head">${META_LOGO}<h2>Meta Ads</h2><button type="button" class="btn btn-ghost btn-icon" data-close aria-label="Fechar">${icon('x')}</button></div>
    <div class="meta-body" id="metaBody"></div>
  </div>`;
  document.body.appendChild(back);
  const $ = (s) => back.querySelector(s);
  const close = () => back.remove();
  back.addEventListener('mousedown', (e) => e.target === back && close());
  back.addEventListener('keydown', (e) => e.key === 'Escape' && close());

  const changed = (s) => {
    st = s;
    render();
    onChange?.(s);
  };

  function render() {
    const a = st.app;
    const exp = st.expires_at ? new Date(st.expires_at) : null;
    const chosen = st.accounts.filter((x) => x.selected);
    const pick = st.connected && st.accounts.length > 0 && !chosen.length;
    const advanced = `<details class="meta-sec meta-adv">
        <summary>Outras formas de conectar (avançado)</summary>
        <h3 class="meta-h3">Colar um token</h3>
        <p class="muted small meta-p">Token de usuário do sistema do Gerenciador de Negócios (<b>Configurações › Usuários do sistema › Gerar token</b>), com a permissão <b>ads_read</b>.</p>
        <form data-form="token">
          <div class="field"><label>Token</label><input class="input" name="token" placeholder="EAA..." autocomplete="off" spellcheck="false" /></div>
          <div class="field"><label>ID da conta de anúncios (opcional)</label><input class="input" name="account" placeholder="act_123456789" autocomplete="off" /></div>
          <button class="btn" type="submit">Conferir e salvar</button>
        </form>
        <h3 class="meta-h3">Usar o meu próprio app da Meta</h3>
        <p class="muted small meta-p">Só se você quiser o login pelo seu app em vez do app da plataforma. URI de redirecionamento: <button type="button" class="btn btn-sm" data-copy>${icon('copy', 'mini')} Copiar</button></p>
        <form data-form="app">
          <div class="field"><label>ID do app</label><input class="input" name="app_id" value="${esc(a.app_id)}" placeholder="1234567890123456" inputmode="numeric" autocomplete="off" /></div>
          <div class="field"><label>Chave secreta do app</label><input class="input" name="app_secret" type="password" placeholder="${a.has_secret ? '•••••••• (guardada; deixe em branco para manter)' : ''}" autocomplete="new-password" /></div>
          <div class="field"><label>Config ID do login (opcional)</label><input class="input" name="config_id" value="${esc(a.config_id)}" placeholder="opcional" autocomplete="off" /></div>
          <button class="btn" type="submit">Salvar app</button>
        </form>
      </details>`;

    if (pick) {
      $('#metaBody').innerHTML = `<div class="meta-pick">
        <span class="badge badge-ok">${icon('check', 'mini')} Facebook conectado · ${esc(st.name || '')}</span>
        <h3>Qual conta de anúncios você quer acompanhar?</h3>
        <p class="muted small">Encontramos ${st.accounts.length} contas. Escolha uma ou mais. Dá para trocar depois.</p>
        <div class="meta-cards">${st.accounts.map((x) => `<button type="button" class="meta-card" data-pick="${esc(x.id)}"><span class="meta-radio"></span><span><b>${esc(x.name)}</b><small>ID ${esc(x.id.replace('act_', ''))} · ${esc(x.currency)}</small></span></button>`).join('')}</div>
        <button type="button" class="btn btn-primary btn-block" data-use disabled>Escolha uma conta</button>
        <button type="button" class="btn btn-ghost btn-sm" data-disconnect>Entrar com outro Facebook</button>
      </div>`;
      return;
    }

    $('#metaBody').innerHTML = st.connected ? `<div class="meta-status">
          <span class="badge badge-ok">${icon('check', 'mini')} Conectado</span>
          <div><b>${esc(st.name || 'Conta da Meta')}</b><span class="small muted">${exp ? `O acesso vence em ${exp.toLocaleDateString('pt-BR')}. Entre de novo antes disso.` : 'Acesso sem data para vencer.'}</span></div>
          <button type="button" class="btn btn-sm btn-ghost" data-disconnect>Desconectar</button>
        </div>
        <div class="meta-accounts">
          <b>Contas de anúncio acompanhadas</b>
          ${st.accounts.length ? st.accounts.map((x) => `<label class="meta-acc"><input type="checkbox" value="${esc(x.id)}" ${x.selected ? 'checked' : ''} /> <span>${esc(x.name)}</span><small>${esc(x.id.replace('act_', ''))} · ${esc(x.currency)}</small></label>`).join('')
            : '<p class="small muted">Esse Facebook não administra nenhuma conta de anúncio. Entre com outro, ou peça acesso à conta no Gerenciador de Negócios.</p>'}
          <p class="small muted">Os números aparecem na <b>Visão geral › Tráfego pago</b>.</p>
        </div>${advanced}` : `<div class="meta-login">
          <h3>Conecte seus anúncios em 1 minuto</h3>
          <ol class="meta-easy"><li><b>1</b>Entre com o Facebook que administra seus anúncios</li><li><b>2</b>Autorize o Zayed AI a ver o desempenho</li><li><b>3</b>Escolha a conta de anúncios</li></ol>
          ${st.login_ready || !auth.user?.is_super ? `<button type="button" class="btn btn-fb" data-login ${st.login_ready ? '' : 'disabled'}>${icon('facebook')} Entrar com o Facebook</button>` : `<button type="button" class="btn btn-fb" data-setup>${icon('facebook')} Entrar com o Facebook</button>`}
          <p class="muted small">${st.login_ready ? 'O Zayed AI só lê os números. Não cria, não muda e não pausa nenhum anúncio.' : auth.user?.is_super ? 'Falta só um passo seu, uma vez: registrar o Zayed AI no Facebook. Clique no botão para ver como.' : 'O login com Facebook ainda não foi liberado nesta plataforma. Avise o suporte, ou use uma das formas avançadas abaixo.'}</p>
        </div>${advanced}`;
  }

  back.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const btn = f.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      if (f.dataset.form === 'token') {
        changed(await api('/meta-ads/token', { method: 'POST', body: { token: f.token.value.trim(), account_id: f.account.value.trim() } }));
        toast('Meta Ads conectado.');
      } else {
        changed(await api('/meta-ads/app', { method: 'PUT', body: { app_id: f.app_id.value, app_secret: f.app_secret.value, config_id: f.config_id.value } }));
        toast('App salvo. Agora clique em Entrar com o Facebook.');
        $('#metaBody').scrollTop = 0;
      }
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      if (btn.isConnected) btn.disabled = false;
    }
  });

  back.addEventListener('click', async (e) => {
    if (e.target.closest('[data-close]')) return close();
    const card = e.target.closest('[data-pick]');
    if (card) {
      card.classList.toggle('on');
      const n = back.querySelectorAll('.meta-card.on').length;
      const use = $('[data-use]');
      use.disabled = !n;
      use.textContent = n ? (n === 1 ? 'Usar esta conta' : `Usar estas ${n} contas`) : 'Escolha uma conta';
      return;
    }
    if (e.target.closest('[data-use]')) {
      const ids = [...back.querySelectorAll('.meta-card.on')].map((c) => c.dataset.pick);
      try {
        changed(await api('/meta-ads/accounts', { method: 'PUT', body: { ids } }));
        toast('Pronto! Os números já aparecem em Visão geral › Tráfego pago.');
        close();
      } catch (err) {
        toast(err.message, 'error');
      }
      return;
    }
    if (e.target.closest('[data-setup]')) {
      location.href = url('/app/admin?aba=ajustes&meta_setup=1');
      return;
    }
    if (e.target.closest('[data-copy]')) {
      await navigator.clipboard.writeText(callbackUrl()).catch(() => {});
      return toast('Endereço copiado. Cole no app da Meta.');
    }
    if (e.target.closest('[data-login]')) {
      try {
        const { url } = await api('/meta-ads/login', { method: 'POST', body: { redirect_uri: callbackUrl(), return_to: location.href.replace(/[?&]meta=[^&#]*(&msg=[^&#]*)?/, '') } });
        location.href = url;
      } catch (err) {
        toast(err.message, 'error');
      }
      return;
    }
    if (e.target.closest('[data-disconnect]')) {
      if (st.accounts.some((x) => x.selected) && !(await confirmDialog('Desconectar o Meta Ads?', 'Os números do tráfego somem da Visão geral até você entrar de novo.', 'Desconectar'))) return;
      try {
        changed(await api('/meta-ads', { method: 'DELETE' }));
        toast('Meta Ads desconectado.');
      } catch (err) {
        toast(err.message, 'error');
      }
    }
  });

  back.addEventListener('change', async (e) => {
    if (!e.target.closest('.meta-acc')) return;
    const ids = [...back.querySelectorAll('.meta-acc input:checked')].map((i) => i.value);
    try {
      changed(await api('/meta-ads/accounts', { method: 'PUT', body: { ids } }));
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  render();
}
