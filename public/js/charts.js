// Gráficos simples em HTML (barras por dia e barras horizontais), com dica ao passar o mouse.
import { esc } from './ui.js?v=202612171106';
import { locale } from './i18n.js?v=202612171106';

// Cores das séries (validadas para daltonismo no fundo escuro do painel).
export const SERIES = { green: '#3b82f6', blue: '#22d3ee' };

export const money = (cents, currency = 'BRL') =>
  (Number(cents || 0) / 100).toLocaleString(locale(), { style: 'currency', currency: currency || 'BRL' });

export const num = (n) => Number(n || 0).toLocaleString(locale());

/** Variação contra o período anterior: "+12% vs anterior" (ou sem comparação). */
export function delta(cur, prev, { invert = false } = {}) {
  if (!prev) return cur ? '<span class="delta">novo no período</span>' : '<span class="delta">sem comparação</span>';
  const p = Math.round(((cur - prev) / prev) * 100);
  if (!p) return '<span class="delta">igual ao anterior</span>';
  const good = invert ? p < 0 : p > 0;
  return `<span class="delta ${good ? 'up' : 'down'}">${p > 0 ? '▲' : '▼'} ${Math.abs(p)}% vs anterior</span>`;
}

/** Lista de dias do período (preenche os dias sem dados com zero). */
export function daysOf(from, to, rows) {
  const by = Object.fromEntries((rows || []).map((r) => [r.day, r]));
  const out = [];
  for (let t = Date.parse(from + 'T00:00:00Z'); t <= Date.parse(to + 'T00:00:00Z'); t += 86400000) {
    const key = new Date(t).toISOString().slice(0, 10);
    out.push({ key, label: `${key.slice(8, 10)}/${key.slice(5, 7)}`, ...(by[key] || {}) });
  }
  return out;
}

const labelEvery = (n) => (n <= 8 ? 1 : n <= 16 ? 2 : n <= 35 ? 5 : n <= 70 ? 10 : 15);

/**
 * Barras verticais por dia. series: [{ key, label, color }]. Uma série = sem legenda (o título já diz).
 */
export function dayBars(days, series, { format = num, height = 180 } = {}) {
  const max = Math.max(1, ...days.flatMap((d) => series.map((s) => Number(d[s.key]) || 0)));
  const every = labelEvery(days.length);
  const legend =
    series.length > 1
      ? `<div class="legend">${series.map((s) => `<span><i style="background:${s.color}"></i>${esc(s.label)}</span>`).join('')}</div>`
      : '';
  const top = format(max);
  return `
    <div class="vchart" style="--h:${height}px">
      <div class="vchart-axis"><span>${esc(top)}</span><span>${esc(format(0))}</span></div>
      <div class="vchart-plot">
        <div class="vchart-grid"><i></i><i></i><i></i></div>
        ${days
          .map((d, i) => {
            const tip = `${d.label}: ${series.map((s) => `${s.label} ${format(Number(d[s.key]) || 0)}`).join(' · ')}`;
            return `<div class="vcol" data-tip="${esc(tip)}">
              <div class="vbars">${series
                .map((s) => {
                  const v = Number(d[s.key]) || 0;
                  const h = v ? Math.max(2, (v / max) * 100) : 0;
                  return `<div class="vbar" style="height:${h}%;background:${s.color}"></div>`;
                })
                .join('')}</div>
              <div class="vday">${i % every === 0 || i === days.length - 1 ? d.label : ''}</div>
            </div>`;
          })
          .join('')}
      </div>
    </div>${legend}`;
}

/** Barras horizontais (funil, origens, produtos). rows: [{ label, value, sub }]. */
export function hBars(rows, { format = num, color = SERIES.green } = {}) {
  const max = Math.max(1, ...rows.map((r) => Number(r.value) || 0));
  return `<div class="hbars">${rows
    .map(
      (r) => `<div class="hrow" data-tip="${esc(`${r.label}: ${format(r.value)}${r.sub ? ' · ' + r.sub : ''}`)}">
        <div class="hlabel"><span>${esc(r.label)}</span><b>${esc(format(r.value))}</b></div>
        <div class="htrack"><div class="hfill" style="width:${r.value ? Math.max(1.5, (r.value / max) * 100) : 0}%;background:${color}"></div></div>
        ${r.sub ? `<div class="hsub">${esc(r.sub)}</div>` : ''}
      </div>`
    )
    .join('')}</div>`;
}

/** Uma dica flutuante para todos os [data-tip] dentro de `root`. */
export function bindTips(root) {
  let tip = document.getElementById('chartTip');
  if (!tip) {
    tip = document.createElement('div');
    tip.id = 'chartTip';
    tip.className = 'chart-tip';
    tip.hidden = true;
    document.body.append(tip);
  }
  const move = (e) => {
    const el = e.target.closest('[data-tip]');
    if (!el || !root.contains(el)) return (tip.hidden = true);
    tip.textContent = el.dataset.tip;
    tip.hidden = false;
    const w = tip.offsetWidth;
    tip.style.left = Math.min(window.innerWidth - w - 8, e.clientX + 12) + 'px';
    tip.style.top = e.clientY - 38 + 'px';
  };
  root.addEventListener('mousemove', move);
  root.addEventListener('mouseleave', () => (tip.hidden = true));
}

export const SOURCE_LABEL = {
  kiwify: 'Kiwify',
  hotmart: 'Hotmart',
  eduzz: 'Eduzz',
  perfectpay: 'Perfect Pay',
  ticto: 'Ticto',
  braip: 'Braip',
  skale: 'Skale',
  webhook: 'Outro checkout',
  manual: 'Lançado à mão',
  etiqueta: 'Etiqueta com valor',
};
export const sourceLabel = (s) => SOURCE_LABEL[s] || s;

export const ORDER_STATUS = [
  { key: 'pending', label: 'Pendente', hint: 'Pix ou boleto gerado' },
  { key: 'abandoned', label: 'Carrinho abandonado', hint: 'Saiu sem pagar' },
  { key: 'paid', label: 'Pago', hint: 'Venda confirmada' },
  { key: 'refused', label: 'Pagamento recusado', hint: 'Cartão ou Pix recusado' },
  { key: 'defaulted', label: 'Inadimplente/Frustrado', hint: 'Recebeu e não pagou, ou voltou' },
  { key: 'canceled', label: 'Cancelado', hint: 'Cancelado ou expirado' },
  { key: 'refunded', label: 'Reembolsado', hint: 'Devolvido ou chargeback' },
];
