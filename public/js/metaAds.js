// Janela "Meta Ads": colar um token ou entrar com Facebook pelo seu app da Meta, e escolher as contas.
import { api, apiUrl } from './api.js?v=202612110612';
import { icon, esc, toast, confirmDialog } from './ui.js?v=202612110612';

const META_LOGO = '<svg class="meta-logo" viewBox="0 0 36 24" aria-hidden="true"><path d="M8.2 2C4 2 1 7.3 1 12.4 1 16.9 3.3 21 7.2 21c2.8 0 4.7-2.1 7.1-6.2l1.5-2.6c.4-.7.8-1.3 1.1-1.9.4.7.8 1.4 1.2 2.1l1.6 2.7C22.5 19.4 24.6 21 27.6 21c4.2 0 7.4-4 7.4-9 0-5.3-2.9-10-7.2-10-2.8 0-5 2.2-7.3 5.8L19 9.7l-1.1-1.8C15.4 3.9 12.9 2 8.2 2Zm-.3 4c2.1 0 3.7 1.6 5.9 5.2l.5.8-1.6 2.6C10.6 18 9.2 17 8 17c-1.9 0-3-2-3-4.8C5 8.9 6.4 6 7.9 6Zm19.9 0C29.7 6 31 9 31 12.3c0 2.8-1.2 4.7-3.2 4.7-1.4 0-2.6-.9-4.4-4l-1.8-3c1.9-2.9 3.9-4 6.2-4Z" fill="currentColor"/></svg>';

const callbackUrl = () => location.origin + apiUrl('/api/public/meta-ads/callback');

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
    $('#metaBody').innerHTML = `
      ${st.connected ? `<div class="meta-status">
          <span class="badge badge-ok">${icon('check', 'mini')} Conectado</span>
          <div><b>${esc(st.name || 'Conta da Meta')}</b><span class="small muted">${exp ? `O acesso vence em ${exp.toLocaleDateString('pt-BR')}. Conecte de novo antes disso.` : 'Acesso sem data para vencer.'}</span></div>
          <button type="button" class="btn btn-sm btn-ghost" data-disconnect>Desconectar</button>
        </div>
        <div class="meta-accounts">
          <b>Contas de anúncio usadas nas métricas</b>
          ${st.accounts.length ? st.accounts.map((x) => `<label class="meta-acc"><input type="checkbox" value="${esc(x.id)}" ${x.selected ? 'checked' : ''} /> <span>${esc(x.name)}</span><small>${esc(x.id.replace('act_', ''))} · ${esc(x.currency)}</small></label>`).join('')
            : '<p class="small muted">Esse acesso não enxerga nenhuma conta de anúncio.</p>'}
          <p class="small muted">O gasto de cada campanha aparece na <b>Visão geral</b>, junto das vendas que chegaram com a UTM da campanha.</p>
        </div>` : `<div class="meta-login">
          <span class="meta-dot"></span>
          <button type="button" class="btn btn-fb" data-login ${a.app_id && a.has_secret ? '' : 'disabled title="Cadastre o app da Meta abaixo para liberar o login."'}>${icon('facebook')} Entrar com o Facebook</button>
          <p class="muted small">${a.app_id && a.has_secret ? 'Entre com a conta do Facebook que administra seus anúncios.' : 'Cadastre o app abaixo para liberar o login. Sem app, use a opção de colar o token.'}</p>
        </div>`}

      <details class="meta-sec" ${st.connected ? '' : 'open'}>
        <summary>Colar um token, sem login</summary>
        <p class="muted small meta-p">Para quem ainda não tem app aprovado: gere um token de usuário do sistema no Gerenciador de Negócios (<b>Configurações › Usuários do sistema › Gerar token</b>), com a permissão <b>ads_read</b>, e cole aqui. Esse token não vence.</p>
        <form data-form="token">
          <div class="field"><label>Token</label><input class="input" name="token" placeholder="EAA..." autocomplete="off" spellcheck="false" /></div>
          <div class="field"><label>ID da conta de anúncios (opcional)</label><input class="input" name="account" placeholder="act_123456789" autocomplete="off" /></div>
          <button class="btn btn-primary" type="submit">Conferir e salvar</button>
        </form>
      </details>

      <details class="meta-sec" ${!st.connected && a.app_id ? 'open' : ''}>
        <summary>App da Meta, para o login com Facebook</summary>
        <ol class="meta-steps">
          <li>Em developers.facebook.com, crie um app do tipo <b>Empresa</b> e adicione o produto "Login do Facebook para empresas".</li>
          <li>Em URIs de redirecionamento válidos do OAuth, cole: <button type="button" class="btn btn-sm" data-copy>${icon('copy', 'mini')} Copiar</button></li>
          <li>Opcional: crie uma configuração do login e cole o Config ID abaixo. Com ele o acesso não vence; sem ele, vale 60 dias.</li>
          <li>Enquanto o app não passa na análise da Meta, só entra quem tem função nele (você e sua equipe).</li>
        </ol>
        <form data-form="app">
          <div class="field"><label>ID do app</label><input class="input" name="app_id" value="${esc(a.app_id)}" placeholder="1234567890123456" inputmode="numeric" autocomplete="off" /></div>
          <div class="field"><label>Chave secreta do app</label><input class="input" name="app_secret" type="password" placeholder="${a.has_secret ? '•••••••• (guardada; deixe em branco para manter)' : ''}" autocomplete="new-password" /></div>
          <div class="field"><label>Config ID do login (opcional)</label><input class="input" name="config_id" value="${esc(a.config_id)}" placeholder="opcional" autocomplete="off" /></div>
          <div class="meta-actions">
            <button class="btn btn-primary" type="submit">Salvar app</button>

          </div>
        </form>
      </details>`;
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
        toast('App da Meta salvo. Agora clique em Entrar com o Facebook.');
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
      if (!(await confirmDialog('Desconectar o Meta Ads?', 'O gasto das campanhas some da Visão geral até você conectar de novo.', 'Desconectar'))) return;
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
