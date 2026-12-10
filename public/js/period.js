// Seletor de período (Hoje, Ontem, 7, 30, 90 dias ou personalizado), lembrado entre as telas.
const KEY = 'zayed_period';
const PRESETS = [
  ['today', 'Hoje'],
  ['yesterday', 'Ontem'],
  ['7', '7 dias'],
  ['30', '30 dias'],
  ['90', '90 dias'],
  ['custom', 'Personalizado'],
];

const local = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);

function rangeOf(p) {
  const now = new Date();
  const back = (n) => local(new Date(now.getTime() - n * 86400000));
  if (p.preset === 'today') return { from: local(now), to: local(now) };
  if (p.preset === 'yesterday') return { from: back(1), to: back(1) };
  if (p.preset === 'custom' && p.from && p.to) return { from: p.from, to: p.to };
  const n = Number(p.preset) || 30;
  return { from: back(n - 1), to: local(now) };
}

function load() {
  try {
    return JSON.parse(localStorage.getItem(KEY)) || { preset: '30' };
  } catch {
    return { preset: '30' };
  }
}

/** Monta o seletor em `el` e chama onChange({ from, to, tz }) a cada mudança. Devolve o período atual. */
export function periodPicker(el, onChange) {
  const state = load();
  const query = () => {
    const r = rangeOf(state);
    return { ...r, tz: new Date().getTimezoneOffset(), qs: `from=${r.from}&to=${r.to}&tz=${new Date().getTimezoneOffset()}` };
  };
  const render = () => {
    const r = rangeOf(state);
    el.innerHTML = `
      <div class="period">
        <div class="seg">${PRESETS.map(([k, l]) => `<button type="button" data-p="${k}" class="${state.preset === k ? 'active' : ''}">${l}</button>`).join('')}</div>
        ${state.preset === 'custom' ? `<div class="period-custom">
          <input type="date" class="input input-sm" data-d="from" value="${r.from}" max="${local(new Date())}" />
          <span class="muted small">até</span>
          <input type="date" class="input input-sm" data-d="to" value="${r.to}" max="${local(new Date())}" />
        </div>` : ''}
      </div>`;
  };
  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-p]');
    if (!b) return;
    state.preset = b.dataset.p;
    if (state.preset === 'custom' && !state.from) Object.assign(state, rangeOf({ preset: '30' }));
    localStorage.setItem(KEY, JSON.stringify(state));
    render();
    onChange(query());
  });
  el.addEventListener('change', (e) => {
    const d = e.target.closest('[data-d]');
    if (!d || !d.value) return;
    state[d.dataset.d] = d.value;
    if (state.from > state.to) [state.from, state.to] = [state.to, state.from];
    localStorage.setItem(KEY, JSON.stringify(state));
    render();
    onChange(query());
  });
  render();
  return query();
}

/** Texto do período para subtítulos ("últimos 30 dias", "hoje"...). */
export function periodLabel() {
  const p = load();
  if (p.preset === 'today') return 'hoje';
  if (p.preset === 'yesterday') return 'ontem';
  if (p.preset === 'custom' && p.from) return `de ${p.from.split('-').reverse().join('/')} a ${p.to.split('-').reverse().join('/')}`;
  return `últimos ${Number(p.preset) || 30} dias`;
}
