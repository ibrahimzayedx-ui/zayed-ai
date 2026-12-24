// Tour guiado do painel: no primeiro acesso, passa por cada tela destacando onde fica cada coisa.
// Também abre pela Ajuda (botão "Fazer o tour") — qualquer tela pode pedir com dispatchEvent(new Event('zayed:tour')).
import { auth, appPath } from './api.js?v=202612240206';
import { icon, esc } from './ui.js?v=202612240206';

const nav = (p) => `#nav a[href="${p}"], #nav2 a[href="${p}"]`;
const cfg = (k) => `.cfg-nav a[href="/app/configuracoes/${k}"]`;

// admin: só dono e administradores (atendentes não veem essas telas). super: só a administração da plataforma.
const STEPS = [
  { path: '/app', title: 'Bem-vindo ao Zayed AI! 👋', text: 'Vamos fazer um tour rápido por todas as partes do sistema. Leva uns 2 minutos e você pode sair quando quiser. Use as setas do teclado ou os botões abaixo.', admin: true },
  { path: '/app/conversas', title: 'Bem-vindo ao Zayed AI! 👋', text: 'Vamos fazer um tour rápido pelas telas que você vai usar no atendimento. Use as setas do teclado ou os botões abaixo.', agent: true },
  { sel: '#company', title: 'Empresa e produtos', text: 'Aqui fica o nome da sua empresa. Se você vende mais de um produto, crie um <b>produto novo</b>: cada um tem números, automações, conversas e pedidos só dele.' },
  { path: '/app', sel: nav('/app'), title: 'Visão geral', text: 'O resumo do seu negócio: conversas, vendas, pedidos e como o atendimento está indo, tudo numa tela só.', admin: true },
  { path: '/app/configuracoes/conexoes', sel: nav('/app/configuracoes/conexoes'), title: 'Conexões — comece por aqui', text: 'Conecte seu WhatsApp lendo o QR Code com o celular (WhatsApp › Aparelhos conectados). Você pode ligar vários números e escolher quais o robô atende.', admin: true },
  { path: '/app/automacoes', sel: nav('/app/automacoes'), title: 'Automações', text: 'Monte fluxos de conversa arrastando blocos: boas-vindas, menus, perguntas, envio de arquivos. A <b>estrela</b> marca o fluxo padrão de cada número.', admin: true },
  { path: '/app/ia', sel: nav('/app/ia'), title: 'Atendente IA', text: 'Uma inteligência artificial que aprende seus produtos e preços e conversa com os clientes como um vendedor de verdade, por texto e até por áudio. Quando não sabe algo, chama a equipe.' },
  { path: '/app/configuracoes/vozes', sel: cfg('vozes'), title: 'Agentes de voz', text: 'Clone a sua voz (ou grave na hora) e a IA responde os clientes com áudios na sua voz.', admin: true },
  { path: '/app/conversas', sel: nav('/app/conversas'), title: 'Chat ao vivo', text: 'Todas as conversas do WhatsApp em tempo real. Clique em <b>Assumir</b> para pausar o robô e atender você mesmo, e em <b>Devolver ao robô</b> quando terminar.' },
  { path: '/app/contatos', sel: nav('/app/contatos'), title: 'Contatos', text: 'Sua lista de clientes com etiquetas, notas e histórico. Dá para buscar, filtrar e importar contatos.' },
  { path: '/app/metricas', sel: nav('/app/metricas'), title: 'Métricas', text: 'Gráficos de mensagens, tempo de resposta, vendas e desempenho de cada automação e de cada atendente.', admin: true },
  { path: '/app/pedidos', sel: nav('/app/pedidos'), title: 'Pedidos', text: 'As vendas que chegam do seu checkout (Kiwify, Hotmart…) e o rastreio das entregas, com aviso automático para o cliente.', admin: true },
  { path: '/app/configuracoes/respostas', sel: nav('/app/configuracoes/respostas'), title: 'Atalhos', text: 'Respostas prontas para usar no chat: digite <b>/</b> e o atalho no campo de mensagem.' },
  { path: '/app/configuracoes/perfil', sel: '.cfg-nav', title: 'Configurações', text: 'Tudo da sua conta fica neste menu: perfil, equipe, plano, segurança, horários e integrações. Vamos ver os principais.' },
  { path: '/app/configuracoes/equipe', sel: cfg('equipe'), title: 'Equipe', text: 'Convide atendentes e administradores. Cada pessoa tem o próprio acesso e você escolhe o que ela pode ver.', admin: true },
  { path: '/app/configuracoes/atendimento', sel: cfg('atendimento'), title: 'Horário e fila', text: 'Defina o horário de atendimento, a mensagem fora do horário e como as conversas são distribuídas na equipe.', admin: true },
  { path: '/app/configuracoes/etiquetas', sel: cfg('etiquetas'), title: 'Etiquetas', text: 'Crie etiquetas coloridas para organizar os contatos (ex.: "Comprou", "Aguardando pagamento").', admin: true },
  { path: '/app/configuracoes/integracoes', sel: cfg('integracoes'), title: 'Integrações', text: 'Ligue sua plataforma de vendas por webhook: cada venda vira um pedido e pode disparar mensagens automáticas.', admin: true },
  { path: '/app/configuracoes/assinatura', sel: cfg('assinatura'), title: 'Assinatura e créditos', text: 'Veja seu plano, troque de plano e compre créditos para a IA e para os áudios.', admin: true },
  { path: '/app/configuracoes/seguranca', sel: cfg('seguranca'), title: 'Segurança', text: 'Troque sua senha e saia dos aparelhos que você não usa mais.' },
  { path: '/app/indique', sel: nav('/app/indique'), title: 'Indique e Ganhe', text: 'Indique o Zayed AI para outras pessoas e ganhe por cada uma que assinar.', admin: true },
  { path: '/app/novidades', sel: nav('/app/novidades'), title: 'Novidades', text: 'As funções novas do sistema aparecem aqui assim que são lançadas.' },
  { path: '/app/admin', sel: nav('/app/admin'), title: 'Administração', text: 'Área da plataforma: contas, planos, preços e configurações gerais.', super: true },
  { path: '/app/ajuda', sel: nav('/app/ajuda'), title: 'Ajuda', text: 'Respostas para as dúvidas mais comuns. Daqui você pode <b>refazer este tour</b> quando quiser.' },
  { sel: '#userCard', title: 'Sua conta', text: 'Clique no seu nome para abrir o perfil, a segurança, os aparelhos conectados, o tema (claro ou escuro) e para sair.' },
  { path: '/app/configuracoes/conexoes', title: 'Tudo pronto! 🚀', text: 'Agora é com você. O primeiro passo é conectar o seu WhatsApp nesta tela. Qualquer dúvida, abra a <b>Ajuda</b>.', admin: true, last: true },
  { title: 'Tudo pronto! 🚀', text: 'Agora é com você. Qualquer dúvida, abra a <b>Ajuda</b> no menu.', agent: true, last: true },
];

const SIDEBAR = /^#(nav|company|userCard)/;
const doneKey = () => `zayed_tour_${auth.user?.id || 0}`;
// shortcut: lembra no navegador (localStorage); em outro aparelho o tour aparece de novo uma vez. Guardar no servidor se incomodar.
export const tourSeen = () => !!localStorage.getItem(doneKey());

let el = null;

export function startTour(navigate) {
  if (el) return;
  const u = auth.user || {};
  const agent = u.role === 'agent';
  const steps = STEPS.filter((s) => !(s.admin && agent) && !(s.agent && !agent) && !(s.super && !u.is_super));
  let i = 0;
  let target = null;
  let seq = 0;

  el = document.createElement('div');
  el.className = 'tour';
  el.innerHTML = `<div class="tour-block"></div><div class="tour-spot"></div>
    <div class="tour-card" role="dialog" aria-modal="true" aria-labelledby="tourTitle" aria-live="polite"></div>`;
  document.body.appendChild(el);
  const spot = el.querySelector('.tour-spot');
  const card = el.querySelector('.tour-card');
  const shell = document.getElementById('shell');

  const place = () => {
    const r = target?.getBoundingClientRect();
    const vw = innerWidth, vh = innerHeight, cw = card.offsetWidth, ch = card.offsetHeight, gap = 14;
    el.classList.toggle('no-spot', !r || !r.width);
    if (!r || !r.width) {
      spot.hidden = true;
      card.style.left = `${Math.max(12, (vw - cw) / 2)}px`;
      card.style.top = `${Math.max(12, (vh - ch) / 2)}px`;
      return;
    }
    spot.hidden = false;
    Object.assign(spot.style, { left: `${r.left - 6}px`, top: `${r.top - 6}px`, width: `${r.width + 12}px`, height: `${r.height + 12}px` });
    // À direita do destaque; se não couber, embaixo; se não, em cima.
    let left = r.right + gap, top = r.top;
    if (left + cw > vw - 12) {
      left = Math.min(Math.max(12, r.left), vw - cw - 12);
      top = r.bottom + gap + ch < vh ? r.bottom + gap : r.top - gap - ch;
    }
    card.style.left = `${left}px`;
    card.style.top = `${Math.min(Math.max(12, top), vh - ch - 12)}px`;
  };

  const find = async (sel, n) => {
    for (let t = 0; t < 30; t++) {
      if (n !== seq) return null;
      const x = sel && document.querySelector(sel);
      if (x && x.getBoundingClientRect().width) return x;
      if (!sel) return null;
      await new Promise((ok) => setTimeout(ok, 100));
    }
    return null;
  };

  const show = async () => {
    const n = ++seq;
    const s = steps[i];
    if (s.path && appPath().replace(/\/$/, '') !== s.path) navigate(s.path);
    // No celular o menu lateral fica escondido: abre quando o destaque está nele.
    if (matchMedia('(max-width: 960px)').matches) setTimeout(() => shell?.classList.toggle('nav-open', !!s.sel && SIDEBAR.test(s.sel)), 0);
    target = await find(s.sel, n);
    if (n !== seq || !el) return;
    target?.scrollIntoView({ block: 'nearest' });
    const last = i === steps.length - 1;
    card.innerHTML = `
      <div class="tour-top"><span class="tour-count">${i + 1} de ${steps.length}</span>
        <button type="button" class="btn btn-sm btn-ghost btn-icon" data-tour="close" title="Sair do tour" aria-label="Sair do tour">${icon('x')}</button></div>
      <h3 id="tourTitle">${esc(s.title)}</h3>
      <p>${s.text}</p>
      <div class="tour-bar"><span style="width:${((i + 1) / steps.length) * 100}%"></span></div>
      <div class="tour-actions">
        ${last ? '' : '<button type="button" class="btn btn-sm btn-ghost" data-tour="close">Pular tour</button>'}
        <span class="grow"></span>
        ${i ? `<button type="button" class="btn btn-sm" data-tour="back">${icon('chevLeft', 'mini')} Voltar</button>` : ''}
        <button type="button" class="btn btn-sm btn-primary" data-tour="next">${last ? 'Concluir' : `Próximo ${icon('chevRight', 'mini')}`}</button>
      </div>`;
    place();
    card.querySelector('[data-tour="next"]').focus({ preventScroll: true });
  };

  const close = () => {
    localStorage.setItem(doneKey(), '1');
    removeEventListener('resize', place);
    removeEventListener('scroll', place, true);
    document.removeEventListener('keydown', onKey, true);
    shell?.classList.remove('nav-open');
    el.remove();
    el = null;
  };
  const go = (d) => {
    if (i + d >= steps.length) return close();
    i = Math.max(0, i + d);
    show();
  };
  function onKey(e) {
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowRight') go(1);
    else if (e.key === 'ArrowLeft') go(-1);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }
  card.addEventListener('click', (e) => {
    const b = e.target.closest('[data-tour]');
    if (!b) return;
    ({ close, back: () => go(-1), next: () => go(1) })[b.dataset.tour]();
  });
  addEventListener('resize', place);
  addEventListener('scroll', place, true);
  document.addEventListener('keydown', onKey, true);
  show();
}
