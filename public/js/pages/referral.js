// Indique e Ganhe: pedido para virar parceiro, aprovação pelo administrador, link e comissões.
import { api, url } from '../api.js?v=202612182245';
import { icon, esc, toast, parseDate } from '../ui.js?v=202612182245';
import { locale } from '../i18n.js?v=202612182245';

const brl = (c) => (c / 100).toLocaleString(locale(), { style: 'currency', currency: 'BRL' });
const date = (s) => (s ? parseDate(s).toLocaleDateString(locale()) : '');

// Material para divulgar: o vídeo da página principal, para baixar ou compartilhar (Instagram, WhatsApp…).
const V = new URL(import.meta.url).searchParams.get('v') || '';
const VIDEO = `media/zayed-ai-video.mp4?v=${V}`;
const POSTER = `media/zayed-ai-poster.jpg?v=${V}`;
const promoHtml = () => `<section class="card promo-card">
    <div class="promo-head"><div><h2>${icon('video')} Material para divulgar</h2>
      <p>O vídeo de apresentação do Zayed AI, para postar no Instagram, mandar no WhatsApp ou onde quiser.</p></div></div>
    <video class="promo-video" controls playsinline preload="none" poster="${POSTER}" src="${VIDEO}"></video>
    <div class="promo-actions">
      <a class="btn btn-primary" href="${VIDEO}" download="zayed-ai-video.mp4">${icon('download')} Baixar vídeo</a>
      <button class="btn" type="button" data-share hidden>${icon('send')} Compartilhar</button>
    </div>
    <p class="promo-note">Formato horizontal (16:9), MP4, cerca de 1 min e 25 s. No celular, use Compartilhar para mandar direto no WhatsApp ou no Instagram.</p>
  </section>`;

function bindPromo(root) {
  const btn = root.querySelector('[data-share]');
  const probe = typeof File === 'function' && new File([''], 'v.mp4', { type: 'video/mp4' });
  if (!btn || !navigator.canShare?.({ files: [probe] })) return;
  btn.hidden = false;
  btn.onclick = async () => {
    btn.disabled = true;
    try {
      toast('Preparando o vídeo…');
      const blob = await (await fetch(VIDEO)).blob();
      await navigator.share({ files: [new File([blob], 'zayed-ai-video.mp4', { type: 'video/mp4' })], title: 'Zayed AI', text: 'Atendimento e vendas no WhatsApp, no automático.' });
    } catch (e) {
      if (e.name !== 'AbortError') toast('Não deu para compartilhar daqui. Use Baixar vídeo.', 'error');
    } finally {
      btn.disabled = false;
    }
  };
}

export default {
  mount(root) {
    root.innerHTML = `<div class="page">
      <div class="page-head"><div><h1>Indique e Ganhe</h1><p>Indique outros negócios com o seu link e receba comissão quando eles assinarem pela primeira vez.</p></div></div>
      ${promoHtml()}
      <div id="body"><div class="loading">Carregando…</div></div></div>`;
    const $ = (s) => root.querySelector(s);
    bindPromo(root);
    let r = null;

    const perks = () => `<ul class="aff-perks">
        <li>${icon('check')}<span>Link exclusivo seu, liberado assim que o pedido for aprovado</span></li>
        <li>${icon('check')}<span>Comissão de ${r.pct}% gerada sozinha na primeira assinatura de cada indicado</span></li>
        <li>${icon('check')}<span>Veja aqui quem entrou, quem assinou e o que já foi pago</span></li>
      </ul>`;

    function draw() {
      const body = $('#body');
      if (r.status === 'none' || r.status === 'rejected') {
        body.innerHTML = `<form class="card aff-card" id="apply" novalidate>
          <div class="aff-ico">${icon('gift')}</div>
          <h2>Seja parceiro Zayed AI</h2>
          <p class="aff-sub">Mande o seu link para quem pode usar o Zayed AI. Quando a pessoa contratar um plano pela primeira vez através dele, você recebe uma parte do valor em dinheiro.</p>
          ${perks()}
          ${r.status === 'rejected' ? `<div class="notice">${icon('alert')}<span>Seu pedido anterior não foi aprovado. Se quiser, envie de novo.</span></div>` : ''}
          <div class="field"><label>Chave Pix para receber (opcional, dá para colocar depois)</label>
            <input class="input" name="pix" maxlength="120" placeholder="CPF, e-mail, celular ou chave aleatória" value="${esc(r.pix || '')}" /></div>
          <button class="btn btn-primary aff-btn" type="submit">${icon('send')} Pedir para participar</button>
        </form>`;
        $('#apply').onsubmit = async (e) => {
          e.preventDefault();
          const b = e.target.querySelector('[type=submit]');
          b.disabled = true;
          try {
            await api('/referral/apply', { method: 'POST', body: { pix: e.target.pix.value } });
            toast('Pedido enviado! Avisaremos por aqui quando for aprovado.');
            await load();
          } catch (er) {
            toast(er.message, 'error');
            b.disabled = false;
          }
        };
        return;
      }
      if (r.status === 'pending') {
        body.innerHTML = `<div class="card aff-card">
          <div class="aff-ico wait">${icon('clock')}</div>
          <h2>Pedido em análise</h2>
          <p class="aff-sub">Recebemos o seu pedido em ${date(r.requested_at)}. Assim que for aprovado, o seu link de indicação aparece aqui.</p>
          ${perks()}
          ${pixForm()}
        </div>`;
        bindPix();
        return;
      }
      // Aprovado
      const link = `${location.origin}${url('/login')}?ref=${r.code}`;
      body.innerHTML = `<div class="aff-grid">
        <div class="card card-pad aff-link-card">
          <div class="aff-head"><div class="aff-ico sm">${icon('gift')}</div><div><h2>Você é parceiro Zayed AI</h2><p class="muted small">Comissão de ${r.pct}% na primeira assinatura de cada indicado.</p></div></div>
          <label class="muted small">Seu link de indicação</label>
          <div class="ref-link"><input class="input" id="link" readonly value="${esc(link)}" /><button class="btn btn-primary" id="copy">${icon('copy')} Copiar</button></div>
          <div class="ref-share"><a class="btn btn-sm" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(`Estou usando o Zayed AI para automatizar meu WhatsApp. Crie sua conta por aqui: ${link}`)}">${icon('whatsapp')} Mandar no WhatsApp</a><span class="muted small">Código: <b>${esc(r.code)}</b></span></div>
        </div>
        <div class="aff-kpis">
          <div class="card card-pad"><div class="muted small">Cadastros pelo link</div><div class="kpi-v">${r.count}</div></div>
          <div class="card card-pad"><div class="muted small">Assinaram</div><div class="kpi-v">${r.converted}</div></div>
          <div class="card card-pad"><div class="muted small">A receber</div><div class="kpi-v">${brl(r.pending_cents)}</div></div>
          <div class="card card-pad"><div class="muted small">Já pago</div><div class="kpi-v aff-paid">${brl(r.paid_cents)}</div></div>
        </div>
      </div>
      <div class="card card-pad">${pixForm()}</div>
      <div class="card card-pad">
        <div class="ref-count"><h2>Suas indicações</h2><span class="badge">${r.count}</span></div>
        ${r.referrals.length ? r.referrals.map((x) => `<div class="ref-row">${icon('user')}<b>${esc(x.name)}</b>
            <span class="muted small">entrou em ${date(x.created_at)}</span>
            <span style="margin-left:auto">${x.commission_status === 'paid' ? `<span class="badge ok">Pago · ${brl(x.commission_cents)}</span>`
              : x.commission_status === 'pending' ? `<span class="badge warn">Pendente · ${brl(x.commission_cents)}</span>`
              : x.commission_status === 'canceled' ? '<span class="badge">Cancelada</span>' : '<span class="muted small">Ainda não assinou</span>'}</span></div>`).join('')
          : '<div class="muted">Ninguém se cadastrou pelo seu link ainda. Comece mandando para alguns contatos.</div>'}
      </div>`;
      $('#copy').onclick = async () => {
        await navigator.clipboard.writeText(link);
        toast('Link copiado.');
      };
      bindPix();
    }
    const pixForm = () => `<form class="aff-pix" id="pixForm"><div class="field" style="flex:1;margin:0"><label>Chave Pix para receber as comissões</label>
        <input class="input" name="pix" maxlength="120" placeholder="CPF, e-mail, celular ou chave aleatória" value="${esc(r.pix || '')}" /></div>
        <button class="btn" type="submit">Salvar chave</button></form>`;
    function bindPix() {
      $('#pixForm').onsubmit = async (e) => {
        e.preventDefault();
        try {
          await api('/referral/pix', { method: 'PUT', body: { pix: e.target.pix.value } });
          toast('Chave Pix salva.');
        } catch (er) {
          toast(er.message, 'error');
        }
      };
    }
    const load = async () => {
      r = await api('/referral');
      draw();
    };
    load().catch((e) => ($('#body').textContent = e.message));
  },
};
