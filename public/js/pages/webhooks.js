// Webhooks de venda: o endereço que o checkout chama, regras por situação, histórico e teste.
import { api, apiUrl, appSearch } from '../api.js?v=202612110817';
import { icon, esc, timeLabel, toast, modal, confirmDialog } from '../ui.js?v=202612110817';
import { ORDER_STATUS, money, sourceLabel } from '../charts.js?v=202612110817';
import { openMetaAds } from '../metaAds.js?v=202612110817';

const SAMPLE = {
  order_id: 'TESTE-001',
  order_status: 'paid',
  webhook_event_type: 'order_approved',
  payment_method: 'pix',
  Product: { product_name: 'Produto de teste' },
  Customer: { full_name: 'Cliente Teste', email: 'cliente@example.com', mobile: '71999990000' },
  Commissions: { charge_amount: 9700 },
};
const local = /^(localhost|127\.|\[::1\])/.test(location.host);

// Catálogo de integrações. "soon" = ainda não disponível.
const GROUPS = [
  { key: 'anuncios', label: 'Anúncios', text: 'Junte o gasto com anúncios às vendas, para ver quanto cada campanha trouxe de volta.' },
  { key: 'pedidos', label: 'Pedidos', text: 'Checkouts e plataformas que avisam cada venda por webhook. O pedido cai no quadro e pode disparar etiquetas e automações.' },
];
export const CATALOG = [
  { key: 'meta', group: 'anuncios', name: 'Meta Ads', text: 'Campanhas do Facebook e do Instagram.', mark: 'M', color: '#1877f2', ads: true },
  { key: 'kiwify', group: 'pedidos', name: 'Kiwify', text: 'Vendas, Pix gerado, carrinho abandonado e reembolso.', mark: 'K', color: '#16a34a' },
  { key: 'hotmart', group: 'pedidos', name: 'Hotmart', text: 'Compras aprovadas, boletos e cancelamentos.', mark: 'H', color: '#f04e23' },
  { key: 'eduzz', group: 'pedidos', name: 'Eduzz', text: 'Faturas pagas, abertas e reembolsadas.', mark: 'E', color: '#0d47a1' },
  { key: 'perfectpay', group: 'pedidos', name: 'Perfect Pay', text: 'Status de cada venda lido automaticamente.', mark: 'P', color: '#7c3aed' },
  { key: 'ticto', group: 'pedidos', name: 'Ticto', text: 'Pedidos com oferta, valor e comprador.', mark: 'T', color: '#0ea5e9' },
  { key: 'braip', group: 'pedidos', name: 'Braip', text: 'Vendas, boletos, Pix e chargebacks entram no quadro.', mark: 'B', color: '#6d28d9' },
  { key: 'skale', group: 'pedidos', name: 'Skale', text: 'Cada pedido chega com cliente, produto e valor.', mark: 'S', color: '#0f766e' },
  { key: 'webhook', group: 'pedidos', name: 'Webhook genérico', text: 'Para qualquer sistema que envie um POST com os dados da venda.', mark: '', color: '#334155', generic: true },
];

export default {
  mount(root, _args, ctx) {
    root.innerHTML = `
      <div class="page">
        <div class="page-head">
          <div>
            <h1>Integrações</h1>
            <p>Ligue o Zayed AI às plataformas que você já usa.</p>
          </div>
        </div>
        <div class="int-tabs" id="intTabs"></div>
        <div class="int-search">${icon('search')}<input class="input" id="intQ" placeholder="Procurar integração" autocomplete="off" /></div>
        <div id="catalog"></div>
        <div class="page-head" style="margin-top:28px" id="mineHead" hidden>
          <div><h2 style="margin:0">Suas conexões de venda</h2>
            <p>O endereço de cada uma vai no seu checkout. Defina o que acontece em cada situação do pedido.</p></div>
          <button class="btn" id="add">${icon('plus')} Nova conexão</button>
        </div>
        ${local ? `<div class="hint-bar" id="localHint">${icon('alert')} <span>O painel está rodando só neste computador (<b>${esc(location.host)}</b>). Para o checkout conseguir avisar, o Zayed AI precisa estar publicado na internet. Até lá, use <b>Testar</b> para conferir.</span></div>` : ''}
        <div id="list"><div class="loading">Carregando…</div></div>
      </div>`;
    const $ = (s) => root.querySelector(s);
    let hooks = [];
    let flows = [];
    let meta = null; // status do Meta Ads
    let inHooks = []; // webhooks da tela Configurações › Webhook
    const open = new Set();
    let tab = 'todas';
    let q = '';
    const platformOf = (w) => w.platform || (w.last_source && w.last_source !== 'webhook' ? w.last_source : '') || '';
    const hooksFor = (key) => hooks.filter((w) => platformOf(w) === key);
    const countFor = (key) => hooksFor(key).length + inHooks.filter((w) => (w.platform || 'webhook') === key).length;

    function renderCatalog() {
      const norm = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
      const items = CATALOG.filter((c) => (tab === 'todas' || c.group === tab) && (!q || norm(`${c.name} ${c.text}`).includes(norm(q))));
      const count = (g) => CATALOG.filter((c) => c.group === g).length;
      $('#intTabs').innerHTML = [['todas', 'Todas', CATALOG.length], ...GROUPS.map((g) => [g.key, g.label, count(g.key)])]
        .map(([k, l, n]) => `<button type="button" class="${tab === k ? 'on' : ''}" data-tab="${k}">${l} <span>${n}</span></button>`).join('');
      const sections = GROUPS.map((g) => {
        const list = items.filter((c) => c.group === g.key);
        if (!list.length) return '';
        return `<section class="int-group"><h2>${g.label} <span class="int-count">${list.length}</span></h2><p class="muted">${g.text}</p>
          <div class="int-grid">${list.map((c) => {
            const n = countFor(c.key);
            return `<div class="card int-card ${c.soon ? 'soon' : ''}">
              <div class="int-logo" style="background:${c.color}">${c.generic ? icon('link') : c.mark}</div>
              <div class="int-info"><b>${esc(c.name)}</b><span>${esc(c.text)}</span></div>
              ${c.ads ? (meta?.connected ? `<button class="btn btn-sm int-on" data-meta>${icon('check', 'mini')} Conectado</button>` : '<button class="btn btn-sm" data-meta>Conectar</button>')
                : c.soon ? '<span class="badge">Em breve</span>'
                : n ? `<button class="btn btn-sm int-on" data-connect="${c.key}">${icon('check', 'mini')} Conectado${n > 1 ? ` (${n})` : ''}</button>`
                : `<button class="btn btn-sm" data-connect="${c.key}">Conectar</button>`}
            </div>`;
          }).join('')}</div></section>`;
      }).join('');
      $('#catalog').innerHTML = sections || '<p class="muted">Nenhuma integração com esse nome.</p>';
    }
    const scrollToHook = (id) => {
      const el = root.querySelector(`.hook[data-id="${id}"]`);
      if (!el) return;
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      el.classList.add('flash');
      setTimeout(() => el.classList.remove('flash'), 1600);
    };
    $('#intTabs').onclick = (e) => { const b = e.target.closest('[data-tab]'); if (b) { tab = b.dataset.tab; renderCatalog(); } };
    $('#intQ').oninput = (e) => { q = e.target.value.trim(); renderCatalog(); };
    $('#catalog').onclick = async (e) => {
      if (e.target.closest('[data-meta]')) return openMetaAds((s) => { meta = s; renderCatalog(); });
      // Cada plataforma abre a tela de Webhook já filtrada por ela (clicar no card inteiro também vale).
      const card = e.target.closest('[data-connect]') || e.target.closest('.int-card')?.querySelector('[data-connect]');
      const c = CATALOG.find((x) => x.key === card?.dataset.connect);
      if (!c) return;
      ctx.navigate(c.generic ? '/app/configuracoes/webhook' : `/app/configuracoes/webhook?platform=${c.key}`);
    };

    const flowOptions = (sel) =>
      `<option value="">— nenhuma —</option>${flows.map((f) => `<option value="${f.id}" ${Number(sel) === f.id ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}`;

    function hookCard(w) {
      const url = location.origin + apiUrl(w.path);
      const isOpen = open.has(w.id);
      return `<div class="card hook" data-id="${w.id}">
        <div class="hook-head">
          <div class="hook-title">
            ${(() => { const c = CATALOG.find((x) => x.key === platformOf(w)); return c ? `<div class="int-logo sm" style="background:${c.color}">${c.generic ? icon('link') : c.mark}</div>` : `<div class="icon-wrap-sm">${icon('link')}</div>`; })()}
            <div><b>${esc(w.name)}</b>
              <div class="small muted">${w.received ? `${w.received} aviso(s) recebidos · último ${timeLabel(w.last_at)} · ${w.orders} pedido(s)` : 'Nenhum aviso recebido ainda'}</div></div>
          </div>
          <div class="toolbar">
            <button class="btn btn-sm" data-test>${icon('flask')} Testar</button>
            <button class="btn btn-sm btn-ghost" data-rename title="Renomear">${icon('edit')}</button>
            <button class="btn btn-sm btn-ghost btn-danger" data-del title="Excluir">${icon('trash')}</button>
          </div>
        </div>
        <div class="field" style="margin-top:14px"><label>Endereço do webhook (cole no checkout)</label>
          <div class="copy-row"><input class="input mono" readonly value="${esc(url)}" /><button class="btn" data-copy="${esc(url)}">${icon('copy')} Copiar</button></div>
          <div class="hint">Mande os eventos de compra aprovada, Pix/boleto gerado, carrinho abandonado, recusada, reembolso e chargeback. Formato JSON ou formulário.</div>
        </div>
        <h3 class="mini-title">O que fazer quando o pedido mudar para…</h3>
        <div class="rules">${ORDER_STATUS.map((s) => {
          const r = w.rules[s.key] || {};
          return `<div class="rule" data-status="${s.key}">
            <div class="rule-name st-${s.key}"><b>${s.label}</b><span class="small muted">${s.hint}</span></div>
            <input class="input input-sm" data-tags placeholder="etiquetas (separe por vírgula)" value="${esc(r.tags || '')}" />
            <select class="input input-sm" data-flow>${flowOptions(r.flow_id)}</select>
          </div>`;
        }).join('')}</div>
        <div class="hook-actions">
          <span class="hint">As regras rodam uma vez por mudança de situação. O contato é achado (ou criado) pelo WhatsApp do comprador.</span>
          <button class="btn btn-primary btn-sm" data-save>${icon('save')} Salvar regras</button>
        </div>
        <button class="link-btn" data-logs>${isOpen ? '▾' : '▸'} Últimos avisos recebidos</button>
        <div class="logs" ${isOpen ? '' : 'hidden'}></div>
      </div>`;
    }

    function render() {
      renderCatalog();
      if (!hooks.length) {
        $('#list').innerHTML = '';
        return;
        $('#list').innerHTML = `<div class="card"><div class="empty"><div>
          <div class="icon-wrap">${icon('link')}</div>
          <h3>Nenhuma conexão de venda ainda</h3>
          <div class="small">Escolha uma plataforma acima e clique em <b>Conectar</b>.</div>
        </div></div></div>`;
        return;
      }
      $('#list').innerHTML = hooks.map(hookCard).join('');
      hooks.forEach((w) => open.has(w.id) && loadLogs(w.id));
    }

    async function load() {
      [hooks, flows, meta, inHooks] = await Promise.all([api('/webhooks'), api('/flows'), api('/meta-ads').catch(() => null), api('/in-hooks').catch(() => [])]);
      // Conexões antigas (feitas antes da tela de Webhook) continuam aqui embaixo.
      $('#mineHead').hidden = !hooks.length;
      $('#localHint')?.toggleAttribute('hidden', !hooks.length);
      flows = flows.filter((f) => !f.archived);
      render();
    }

    async function loadLogs(id) {
      const box = root.querySelector(`.hook[data-id="${id}"] .logs`);
      if (!box) return;
      const logs = await api(`/webhooks/${id}/logs`);
      box.innerHTML = logs.length
        ? logs.map((l) => `<details class="log ${l.ok ? '' : 'bad'}"><summary><span class="badge ${l.ok ? 'badge-green' : 'badge-red'}">${l.ok ? 'ok' : 'ignorado'}</span> ${esc(l.summary)} <span class="muted small">${timeLabel(l.created_at)}</span></summary><pre>${esc(JSON.stringify(JSON.parse(l.body || '{}'), null, 2))}</pre></details>`).join('')
        : '<p class="muted small">Nada recebido ainda.</p>';
    }

    const create = () =>
      modal({
        title: 'Novo webhook',
        body: `<div class="field"><label>Nome</label><input class="input" name="name" maxlength="60" placeholder="ex.: Kiwify — Curso de bolos" /></div>`,
        confirm: 'Criar',
        onConfirm: async (f) => {
          const w = await api('/webhooks', { method: 'POST', body: { name: f.name.value } });
          hooks.push({ ...w, orders: 0 });
          render();
          toast('Webhook criado. Copie o endereço e cole no checkout.');
        },
      });
    $('#add').onclick = create;

    $('#list').addEventListener('click', async (e) => {
      if (e.target.closest('[data-first]')) return create();
      const el = e.target.closest('.hook');
      if (!el) return;
      const w = hooks.find((x) => x.id === Number(el.dataset.id));
      const copy = e.target.closest('[data-copy]');
      if (copy) {
        await navigator.clipboard.writeText(copy.dataset.copy).catch(() => {});
        return toast('Endereço copiado.');
      }
      if (e.target.closest('[data-logs]')) {
        open.has(w.id) ? open.delete(w.id) : open.add(w.id);
        el.querySelector('[data-logs]').textContent = `${open.has(w.id) ? '▾' : '▸'} Últimos avisos recebidos`;
        el.querySelector('.logs').hidden = !open.has(w.id);
        if (open.has(w.id)) loadLogs(w.id).catch((err) => toast(err.message, 'error'));
        return;
      }
      if (e.target.closest('[data-save]')) {
        const rules = {};
        el.querySelectorAll('.rule').forEach((r) => {
          rules[r.dataset.status] = { tags: r.querySelector('[data-tags]').value, flow_id: r.querySelector('[data-flow]').value || null };
        });
        try {
          Object.assign(w, await api(`/webhooks/${w.id}`, { method: 'PATCH', body: { rules } }));
          toast('Regras salvas.');
        } catch (err) {
          toast(err.message, 'error');
        }
        return;
      }
      if (e.target.closest('[data-rename]')) {
        return modal({
          title: 'Renomear webhook',
          body: `<div class="field"><label>Nome</label><input class="input" name="name" maxlength="60" value="${esc(w.name)}" /></div>`,
          confirm: 'Salvar',
          onConfirm: async (f) => {
            Object.assign(w, await api(`/webhooks/${w.id}`, { method: 'PATCH', body: { name: f.name.value } }));
            render();
          },
        });
      }
      if (e.target.closest('[data-del]')) {
        if (!(await confirmDialog('Excluir webhook?', `O endereço de "${w.name}" para de funcionar. Os pedidos já recebidos continuam no quadro.`))) return;
        try {
          await api(`/webhooks/${w.id}`, { method: 'DELETE' });
          hooks = hooks.filter((x) => x.id !== w.id);
          render();
          toast('Webhook excluído.');
        } catch (err) {
          toast(err.message, 'error');
        }
        return;
      }
      if (e.target.closest('[data-test]')) {
        modal({
          title: 'Testar webhook',
          text: 'Cole o conteúdo que o checkout envia (ou use o exemplo) e veja como o Zayed AI entende. Nada é gravado e nenhuma regra roda.',
          body: `<div class="field"><textarea class="input mono" name="payload" rows="10">${esc(JSON.stringify(SAMPLE, null, 2))}</textarea></div><div class="test-out"></div>`,
          confirm: 'Testar',
          onConfirm: async (f) => {
            const r = await api(`/webhooks/${w.id}/test`, { method: 'POST', body: { payload: f.payload.value } });
            const p = r.parsed || {};
            const st = ORDER_STATUS.find((s) => s.key === p.status);
            f.querySelector('.test-out').innerHTML = r.ok
              ? `<div class="test-ok"><b>${icon('check')} Entendido</b>
                  <div class="kv-list">
                    <div class="kv"><span>Checkout</span><b>${esc(sourceLabel(p.platform || 'webhook'))}</b></div>
                    <div class="kv"><span>Situação</span><b>${esc(st?.label || '—')}</b></div>
                    <div class="kv"><span>Valor</span><b>${money(p.amount_cents, p.currency)}</b></div>
                    <div class="kv"><span>Produto</span><b>${esc(p.product || '—')}</b></div>
                    <div class="kv"><span>Cliente</span><b>${esc(p.customer_name || '—')}</b></div>
                    <div class="kv"><span>WhatsApp</span><b>${esc(p.customer_phone || 'não veio — não dá para ligar à conversa')}</b></div>
                  </div><div class="hint">${esc(r.summary)}</div></div>`
              : `<div class="alert">${esc(r.summary)}</div>`;
            return 'keep';
          },
        });
      }
    });

    load().catch((e) => ($('#list').innerHTML = `<div class="alert">${esc(e.message)}</div>`));
    // Voltando do login com Facebook.
    {
      const qs = new URLSearchParams(appSearch());
      if (qs.get('meta') === 'ok') { toast('Meta Ads conectado.'); openMetaAds((s) => { meta = s; renderCatalog(); }); }
      else if (qs.get('meta') === 'erro') toast(`Não deu para conectar o Meta Ads: ${qs.get('msg') || 'tente de novo.'}`, 'error');
    }

    return {
      onEvent(name, d) {
        if (name !== 'webhook') return;
        const w = hooks.find((x) => x.id === d.webhook_id);
        if (!w) return;
        api('/webhooks').then((list) => {
          const fresh = list.find((x) => x.id === w.id);
          if (!fresh) return;
          Object.assign(w, { received: fresh.received, last_at: fresh.last_at, orders: fresh.orders });
          const sub = root.querySelector(`.hook[data-id="${w.id}"] .hook-title .small`);
          if (sub) sub.textContent = `${w.received} aviso(s) recebidos · último ${timeLabel(w.last_at)} · ${w.orders} pedido(s)`;
          if (open.has(w.id)) loadLogs(w.id);
        });
      },
    };
  },
};
