// Relatório da leitura da IA: dúvidas e objeções que os clientes tiveram nas conversas lidas.
// Aparece no Ao vivo (Conversas), na montagem de fluxo e no Atendente IA.
import { api, url } from './api.js?v=202612182258';
import { icon, esc, toast, modal } from './ui.js?v=202612182258';

const plural = (n, um, varios) => `${Number(n).toLocaleString('pt-BR')} ${Number(n) === 1 ? um : varios}`;
const bar = (n, total) => `<span class="rp-bar"><span style="width:${Math.max(6, Math.round((n / Math.max(total, 1)) * 100))}%"></span></span>`;

const full = (r) => !!(r && (r.duvidas?.length || r.objecoes?.length));

function bodyHtml(item) {
  const r = item.report;
  if (!full(r)) {
    if (!item.knows) {
      return `<p>A IA ainda não leu as conversas do WhatsApp deste número.</p><p class="muted">Vá em <b>Atendente IA</b> e clique em <b>Aprender com as conversas</b>. Quando terminar, aqui aparece o relatório com as dúvidas que os clientes mais fazem e as objeções que travam a compra.</p>`;
    }
    return `<p>A IA já leu as conversas deste número, mas o relatório de dúvidas e objeções ainda não foi feito.</p>
      <p class="muted">Ela monta agora, com o que já aprendeu e as conversas mais recentes. Não lê tudo de novo e não gasta créditos.</p>
      <button type="button" class="btn btn-primary" data-gen>${icon('sparkle')} Gerar relatório agora</button>`;
  }
  const total = Number(r.chats) || 0;
  const duvidas = r.duvidas || [];
  const objecoes = r.objecoes || [];
  const dicas = r.dicas_fluxo || [];
  const when = r.at ? new Date(r.at).toLocaleDateString('pt-BR') : '';
  return `
    <p class="muted small" style="margin:0 0 12px">A IA leu ${plural(total, 'conversa', 'conversas')}${when ? ` em ${when}` : ''}. Use isto para montar respostas e fluxos que já resolvem o que o cliente quer saber.</p>
    ${r.resumo ? `<p style="margin:0 0 14px">${esc(r.resumo)}</p>` : ''}
    <h3 class="rp-h">${icon('question')} Dúvidas mais repetidas</h3>
    ${duvidas.length ? `<ol class="rp-list">${duvidas.map((d) => `
      <li><div class="rp-top"><b>${esc(d.duvida)}</b><span class="rp-n">${bar(d.conversas, total)} ${d.conversas} de ${total}</span></div>
        <div class="rp-ans">${esc(d.resposta)}</div></li>`).join('')}</ol>` : '<p class="muted small">Nenhuma dúvida repetida.</p>'}
    <h3 class="rp-h">${icon('alert')} Objeções (o que travou a compra)</h3>
    ${objecoes.length ? `<ol class="rp-list">${objecoes.map((o, i) => `
      <li><div class="rp-top"><b>${esc(o.objecao)}</b><span class="rp-n">${bar(o.conversas, total)} ${o.conversas} de ${total}</span></div>
        <div class="rp-ans"><span class="muted small">Como contornar:</span> ${esc(o.como_contornar)}
          <button type="button" class="btn btn-sm btn-ghost rp-copy" data-copy="${i}" title="Copiar a resposta">${icon('copy')} Copiar</button></div></li>`).join('')}</ol>` : '<p class="muted small">Nenhuma objeção nessas conversas.</p>'}
    ${dicas.length ? `<h3 class="rp-h">${icon('flow')} Dicas para o fluxo ficar mais assertivo</h3>
      <ul class="rp-tips">${dicas.map((t) => `<li>${icon('check', 'mini')} ${esc(t)}</li>`).join('')}</ul>` : ''}`;
}

/** Abre o relatório. connectionId escolhe o número (se houver mais de um com relatório). */
export async function openAiReport(connectionId) {
  let list;
  try {
    list = await api('/ai/reports');
  } catch (err) {
    toast(err.message, 'error');
    return;
  }
  if (!list.length || list.every((x) => !x.knows && !full(x.report))) {
    await modal({
      title: 'Dúvidas e objeções dos clientes',
      body: `<p>A IA ainda não leu as conversas do WhatsApp.</p><p class="muted">Vá em <b>Atendente IA</b> e clique em <b>Aprender com as conversas</b>. Quando terminar, aqui aparece o relatório com as dúvidas que os clientes mais fazem e as objeções que travam a compra.</p>`,
      confirm: 'Ir para o Atendente IA',
      cancel: 'Fechar',
      onConfirm: () => {
        history.pushState({}, '', url('/app/ia'));
        dispatchEvent(new PopStateEvent('popstate'));
        return true;
      },
    });
    return;
  }
  let cur = list.find((x) => x.connection_id === Number(connectionId)) || list.find((x) => full(x.report)) || list[0];
  const pick = list.length > 1
    ? `<div class="field"><label>Número</label><select class="select" id="rpNum">${list.map((x) => `<option value="${x.connection_id}" ${x === cur ? 'selected' : ''}>${esc(x.name)}${x.phone ? ` - ${String(x.phone).slice(-4)}` : ''}</option>`).join('')}</select></div>`
    : '';
  const p = modal({ title: 'Dúvidas e objeções dos clientes', wide: true, body: `${pick}<div id="rpBody" class="rp">${bodyHtml(cur)}</div>`, confirm: 'Fechar', cancel: '' });
  const box = document.querySelector('.modal-back:last-child .modal');
  box.querySelector('#rpNum')?.addEventListener('change', (e) => {
    cur = list.find((x) => x.connection_id === Number(e.target.value)) || cur;
    box.querySelector('#rpBody').innerHTML = bodyHtml(cur);
  });
  box.addEventListener('click', async (e) => {
    const g = e.target.closest('[data-gen]');
    if (g) {
      g.disabled = true;
      g.innerHTML = 'Lendo o que a IA aprendeu… (pode levar até 1 minuto)';
      try {
        cur.report = await api(`/ai/brains/${cur.connection_id}/report`, { method: 'POST' });
        box.querySelector('#rpBody').innerHTML = bodyHtml(cur);
      } catch (err) {
        g.disabled = false;
        g.innerHTML = `${icon('sparkle')} Gerar relatório agora`;
        toast(err.message, 'error');
      }
      return;
    }
    const b = e.target.closest('[data-copy]');
    if (!b) return;
    const o = cur.report.objecoes?.[Number(b.dataset.copy)];
    if (!o) return;
    try {
      await navigator.clipboard.writeText(o.como_contornar);
      toast('Resposta copiada.');
    } catch {
      toast('Não deu para copiar.', 'error');
    }
  });
  return p;
}
