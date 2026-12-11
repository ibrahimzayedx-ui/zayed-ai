// Indique e Ganhe: link pessoal de indicação e quem já se cadastrou por ele.
import { api, url } from '../api.js?v=202612110817';
import { icon, esc, toast, parseDate } from '../ui.js?v=202612110817';
import { locale } from '../i18n.js?v=202612110817';

export default {
  mount(root) {
    root.innerHTML = `<div class="page">
      <div class="page-head"><div><h1>Indique e Ganhe</h1><p>Mande seu link para outros negócios. Cada cadastro feito por ele fica registrado aqui.</p></div></div>
      <div class="ref-hero card card-pad">
        <div class="ref-ico">${icon('gift')}</div>
        <div style="flex:1;min-width:0">
          <h2>Seu link de indicação</h2>
          <p class="muted">Quem criar a conta por este link entra como indicação sua. Você combina a recompensa com quem indicar (desconto, meses grátis, comissão).</p>
          <div class="ref-link"><input class="input" id="link" readonly /><button class="btn btn-primary" id="copy">${icon('copy')} Copiar</button></div>
          <div class="ref-share">
            <a class="btn btn-sm" id="wa" target="_blank" rel="noopener">${icon('whatsapp')} Mandar no WhatsApp</a>
            <span class="muted small">Código: <b id="code"></b></span>
          </div>
        </div>
      </div>
      <div class="grid-3 ref-steps">
        <div class="card card-pad"><div class="step-n">1</div><b>Compartilhe</b><p class="muted small">Mande o link para amigos, clientes e grupos de empreendedores.</p></div>
        <div class="card card-pad"><div class="step-n">2</div><b>A pessoa se cadastra</b><p class="muted small">A conta nova fica ligada à sua indicação automaticamente.</p></div>
        <div class="card card-pad"><div class="step-n">3</div><b>Acompanhe aqui</b><p class="muted small">Veja quantas pessoas entraram pelo seu link e quando.</p></div>
      </div>
      <div class="card card-pad">
        <div class="ref-count"><h2>Indicações</h2><span class="badge badge-green" id="count">0</span></div>
        <div id="list" class="muted">Carregando…</div>
      </div></div>`;
    const $ = (s) => root.querySelector(s);
    api('/referral').then((r) => {
      const link = `${location.origin}${url('/login')}?ref=${r.code}`;
      $('#link').value = link;
      $('#code').textContent = r.code;
      $('#count').textContent = r.count;
      $('#wa').href = `https://wa.me/?text=${encodeURIComponent(`Estou usando o Zayed AI para automatizar meu WhatsApp. Cria sua conta por aqui: ${link}`)}`;
      $('#list').innerHTML = r.referrals.length
        ? r.referrals.map((x) => `<div class="ref-row">${icon('user')}<b>${esc(x.name)}</b><span class="muted" style="margin-left:auto">${parseDate(x.created_at).toLocaleDateString(locale())}</span></div>`).join('')
        : 'Ninguém se cadastrou pelo seu link ainda.';
    });
    $('#copy').onclick = async () => {
      await navigator.clipboard.writeText($('#link').value);
      toast('Link copiado.');
    };
  },
};
