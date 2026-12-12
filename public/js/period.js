// Seletor de período: botão com o período atual que abre atalhos (Hoje, Ontem, Últimos 7 dias…),
// um calendário de dois meses para escolher o intervalo e a opção de comparar. Lembrado entre as telas.
const KEY = 'zayed_period';
const PRESETS = [
  ['today', 'Hoje'],
  ['yesterday', 'Ontem'],
  ['today_yesterday', 'Hoje e ontem'],
  ['7', 'Últimos 7 dias'],
  ['14', 'Últimos 14 dias'],
  ['28', 'Últimos 28 dias'],
  ['30', 'Últimos 30 dias'],
  ['90', 'Últimos 90 dias'],
  ['this_week', 'Esta semana'],
  ['last_week', 'Semana passada'],
  ['this_month', 'Este mês'],
  ['last_month', 'Mês passado'],
  ['max', 'Máximo'],
  ['custom', 'Personalizado'],
];
const LABEL = Object.fromEntries(PRESETS);
const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const MONTHS_FULL = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const WEEK = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];

const local = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const parse = (s) => new Date(`${s}T12:00:00`);
const addDays = (s, n) => local(new Date(parse(s).getTime() + n * 86400000));
const today = () => local(new Date());
const nice = (s) => `${Number(s.slice(8, 10))} de ${MONTHS[Number(s.slice(5, 7)) - 1]} de ${s.slice(0, 4)}`;
const short = (s) => `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`;

function rangeOf(p) {
  const t = today();
  const dow = (parse(t).getDay() + 6) % 7; // segunda = 0
  const ym = t.slice(0, 7);
  switch (p.preset) {
    case 'today': return { from: t, to: t };
    case 'yesterday': return { from: addDays(t, -1), to: addDays(t, -1) };
    case 'today_yesterday': return { from: addDays(t, -1), to: t };
    case 'this_week': return { from: addDays(t, -dow), to: t };
    case 'last_week': return { from: addDays(t, -dow - 7), to: addDays(t, -dow - 1) };
    case 'this_month': return { from: `${ym}-01`, to: t };
    case 'last_month': {
      const end = addDays(`${ym}-01`, -1);
      return { from: `${end.slice(0, 7)}-01`, to: end };
    }
    case 'max': return { from: `${Number(t.slice(0, 4)) - 3}${t.slice(4, 7)}-01`, to: t };
    case 'custom': if (p.from && p.to) return { from: p.from, to: p.to };
    // falls through
    default: {
      const n = Number(p.preset) || 30;
      return { from: addDays(t, -(n - 1)), to: t };
    }
  }
}
/** Período anterior do mesmo tamanho (para comparar). */
function prevOf(r) {
  const days = Math.round((parse(r.to) - parse(r.from)) / 86400000) + 1;
  return { from: addDays(r.from, -days), to: addDays(r.from, -1) };
}

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY)) || {};
    return { preset: LABEL[s.preset] ? s.preset : '30', from: s.from, to: s.to, compare: s.compare !== false, cmpMode: s.cmpMode || 'prev', cmpFrom: s.cmpFrom, cmpTo: s.cmpTo };
  } catch {
    return { preset: '30', compare: true, cmpMode: 'prev' };
  }
}
const save = (s) => localStorage.setItem(KEY, JSON.stringify(s));

function compareOf(s, r) {
  if (!s.compare) return null;
  if (s.cmpMode === 'custom' && s.cmpFrom && s.cmpTo) return { from: s.cmpFrom, to: s.cmpTo };
  return prevOf(r);
}

/** Monta o seletor em `el` e chama onChange({ from, to, tz, qs }) a cada mudança. Devolve o período atual. */
export function periodPicker(el, onChange) {
  let state = load();
  const query = () => {
    const r = rangeOf(state);
    const c = compareOf(state, r);
    const tz = new Date().getTimezoneOffset();
    return { ...r, tz, compare: c, qs: `from=${r.from}&to=${r.to}&tz=${tz}${c ? `&cmp_from=${c.from}&cmp_to=${c.to}` : '&cmp=0'}` };
  };

  // Rascunho enquanto o painel está aberto (só vale ao clicar em Atualizar).
  let draft = null;
  let pick = null; // primeiro clique no calendário (início do intervalo)
  let view = null; // mês da direita no calendário (AAAA-MM)
  let open = false;

  const btnText = () => {
    const r = rangeOf(state);
    const name = state.preset === 'custom' ? 'Personalizado' : LABEL[state.preset];
    return `${name}: ${r.from === r.to ? nice(r.from) : `${nice(r.from)} a ${nice(r.to)}`}`;
  };

  function month(ym, r) {
    const [y, m] = ym.split('-').map(Number);
    const first = new Date(y, m - 1, 1);
    const lead = (first.getDay() + 6) % 7;
    const total = new Date(y, m, 0).getDate();
    const t = today();
    let cells = '';
    for (let i = 0; i < lead; i++) cells += '<span></span>';
    for (let d = 1; d <= total; d++) {
      const iso = `${ym}-${String(d).padStart(2, '0')}`;
      const inR = iso >= r.from && iso <= r.to;
      const edge = iso === r.from || iso === r.to;
      const fut = iso > t;
      cells += `<button type="button" class="pk-day ${inR ? 'in' : ''} ${edge ? 'edge' : ''} ${iso === t ? 'today' : ''} ${pick === iso ? 'pick' : ''}" data-day="${iso}" ${fut ? 'disabled' : ''}>${d}</button>`;
    }
    return `<div class="pk-month"><div class="pk-mtitle">${MONTHS_FULL[m - 1]} ${y}</div>
      <div class="pk-grid">${WEEK.map((w) => `<b>${w}</b>`).join('')}${cells}</div></div>`;
  }

  function panel() {
    const r = draft.preset === 'custom' && pick ? { from: pick, to: pick } : rangeOf(draft);
    if (!view) view = r.to.slice(0, 7);
    const left = local(new Date(parse(`${view}-01`).getFullYear(), parse(`${view}-01`).getMonth() - 1, 15)).slice(0, 7);
    const c = compareOf(draft, rangeOf(draft));
    return `<div class="pk-pop" role="dialog" aria-label="Escolher período">
      <div class="pk-presets">${PRESETS.map(([k, l]) => `<label class="pk-radio"><input type="radio" name="pkp" value="${k}" ${draft.preset === k ? 'checked' : ''} /><span>${l}</span></label>`).join('')}</div>
      <div class="pk-side">
        <div class="pk-cal">
          <button type="button" class="pk-nav" data-nav="-1" aria-label="Mês anterior">‹</button>
          ${month(left, r)}${month(view, r)}
          <button type="button" class="pk-nav" data-nav="1" aria-label="Próximo mês" ${view >= today().slice(0, 7) ? 'disabled' : ''}>›</button>
        </div>
        <div class="pk-range"><span>${short(r.from)}</span><span class="muted">até</span><span>${short(r.to)}</span></div>
        <label class="pk-cmp"><input type="checkbox" data-cmp ${draft.compare ? 'checked' : ''} /> <span>Comparar</span></label>
        ${draft.compare ? `<div class="pk-cmp-row">
          <select class="input input-sm" data-cmpmode><option value="prev" ${draft.cmpMode !== 'custom' ? 'selected' : ''}>Período anterior</option><option value="custom" ${draft.cmpMode === 'custom' ? 'selected' : ''}>Personalizado</option></select>
          ${draft.cmpMode === 'custom'
            ? `<input type="date" class="input input-sm" data-cmpd="cmpFrom" value="${c?.from || ''}" max="${today()}" /><input type="date" class="input input-sm" data-cmpd="cmpTo" value="${c?.to || ''}" max="${today()}" />`
            : `<span class="muted small">${c ? `${short(c.from)} a ${short(c.to)}` : ''}</span>`}
        </div>` : ''}
        <div class="pk-foot"><span class="muted small">Fuso das datas: ${Intl.DateTimeFormat().resolvedOptions().timeZone || 'do seu computador'}</span>
          <div><button type="button" class="btn btn-sm" data-cancel>Cancelar</button> <button type="button" class="btn btn-sm btn-primary" data-apply>Atualizar</button></div></div>
      </div>
    </div>`;
  }

  const render = () => {
    el.innerHTML = `<div class="pk">
      <button type="button" class="pk-btn" data-toggle aria-expanded="${open}">
        <svg viewBox="0 0 24 24" class="icon" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>
        <span>${btnText()}</span><span class="pk-caret">▾</span></button>
      ${open ? panel() : ''}</div>`;
  };
  const close = () => {
    open = false;
    draft = null;
    pick = null;
    render();
  };

  el.addEventListener('click', (e) => {
    if (e.target.closest('[data-toggle]')) {
      if (open) return close();
      open = true;
      draft = { ...state };
      view = null;
      pick = null;
      return render();
    }
    if (!open) return;
    if (e.target.closest('[data-cancel]')) return close();
    if (e.target.closest('[data-apply]')) {
      if (draft.preset === 'custom' && pick) Object.assign(draft, { from: pick, to: pick });
      state = { ...draft };
      save(state);
      close();
      return onChange(query());
    }
    const nav = e.target.closest('[data-nav]');
    if (nav) {
      const d = parse(`${view}-01`);
      view = local(new Date(d.getFullYear(), d.getMonth() + Number(nav.dataset.nav), 15)).slice(0, 7);
      return render();
    }
    const day = e.target.closest('[data-day]');
    if (day) {
      const iso = day.dataset.day;
      if (!pick) {
        pick = iso;
        draft.preset = 'custom';
      } else {
        const [a, b] = pick <= iso ? [pick, iso] : [iso, pick];
        Object.assign(draft, { preset: 'custom', from: a, to: b });
        pick = null;
      }
      return render();
    }
  });
  el.addEventListener('change', (e) => {
    if (!open) return;
    if (e.target.name === 'pkp') {
      draft.preset = e.target.value;
      pick = null;
      if (draft.preset === 'custom' && !draft.from) Object.assign(draft, rangeOf({ preset: '30' }));
      view = rangeOf(draft).to.slice(0, 7);
      return render();
    }
    if (e.target.matches('[data-cmp]')) {
      draft.compare = e.target.checked;
      return render();
    }
    if (e.target.matches('[data-cmpmode]')) {
      draft.cmpMode = e.target.value;
      if (draft.cmpMode === 'custom' && !draft.cmpFrom) Object.assign(draft, (({ from, to }) => ({ cmpFrom: from, cmpTo: to }))(prevOf(rangeOf(draft))));
      return render();
    }
    const cd = e.target.closest('[data-cmpd]');
    if (cd && cd.value) {
      draft[cd.dataset.cmpd] = cd.value;
      if (draft.cmpFrom && draft.cmpTo && draft.cmpFrom > draft.cmpTo) [draft.cmpFrom, draft.cmpTo] = [draft.cmpTo, draft.cmpFrom];
      return render();
    }
  });
  // Fecha ao clicar fora ou com Esc.
  document.addEventListener('mousedown', (e) => {
    if (open && el.isConnected && !el.contains(e.target)) close();
  });
  document.addEventListener('keydown', (e) => {
    if (open && e.key === 'Escape') close();
  });
  render();
  return query();
}

/** Texto do período para subtítulos ("últimos 30 dias", "hoje"...). */
export function periodLabel() {
  const p = load();
  const r = rangeOf(p);
  if (p.preset === 'custom') return `de ${short(r.from)} a ${short(r.to)}`;
  const name = LABEL[p.preset] || 'Últimos 30 dias';
  return name.charAt(0).toLowerCase() + name.slice(1);
}
