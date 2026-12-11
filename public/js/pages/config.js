// Configurações: submenu à esquerda (Conta, Atendimento, Avançado) e a seção escolhida à direita.
import { auth } from '../api.js?v=202612110801';
import { icon } from '../ui.js?v=202612110801';
import { canUse, lockedFeature } from '../plan.js?v=202612110801';
import team from './team.js?v=202612110801';
import tags from './tags.js?v=202612110801';
import quickReplies from './quickReplies.js?v=202612110801';
import connection from './connection.js?v=202612110801';
import webhooks from './webhooks.js?v=202612110801';
import inHooks from './inHooks.js?v=202612110801';
import voices from './voices.js?v=202612110801';
import { profile, security, devices, service } from './settings.js?v=202612110801';
import { myPlan, subscription, credits } from './billing.js?v=202612110801';

const GROUPS = [
  { label: 'Conta', items: [
    { key: 'perfil', label: 'Perfil', icon: 'user', page: profile },
    { key: 'equipe', label: 'Equipe', icon: 'headset', page: team, admin: true },
    { key: 'plano', label: 'Meu plano', icon: 'chart', page: myPlan, admin: true },
    { key: 'assinatura', label: 'Assinatura', icon: 'card', page: subscription, admin: true },
    { key: 'creditos', label: 'Créditos', icon: 'sparkle', page: credits, admin: true },
    { key: 'seguranca', label: 'Segurança', icon: 'shield', page: security },
  ] },
  { label: 'Atendimento', items: [
    { key: 'respostas', label: 'Respostas rápidas', icon: 'zap', page: quickReplies },
    { key: 'etiquetas', label: 'Etiquetas', icon: 'tag', page: tags, admin: true, feature: 'tags' },
    { key: 'conexoes', label: 'Conexões', icon: 'wifi', page: connection, admin: true },
    { key: 'atendimento', label: 'Horário e fila', icon: 'clock', page: service, admin: true },
    { key: 'dispositivos', label: 'Dispositivos', icon: 'laptop', page: devices },
  ] },
  { label: 'Avançado', items: [
    { key: 'integracoes', label: 'Integrações', icon: 'plug', page: webhooks, admin: true },
    { key: 'webhook', label: 'Webhook', icon: 'split', page: inHooks, admin: true },
    { key: 'vozes', label: 'Agentes de voz', icon: 'mic', page: voices, admin: true },
  ] },
];

export default {
  mount(root, [section], ctx) {
    const agent = auth.user?.role === 'agent';
    const locked = auth.user?.locked && !auth.user?.is_super; // conta travada: só planos, perfil e senha
    const OPEN = ['perfil', 'plano', 'assinatura', 'seguranca'];
    const groups = GROUPS.map((g) => ({ ...g, items: g.items.filter((i) => !(i.admin && agent) && !(locked && !OPEN.includes(i.key))) })).filter((g) => g.items.length);
    const all = groups.flatMap((g) => g.items);
    const cur = all.find((i) => i.key === section);
    if (!cur) return ctx.navigate(`/app/configuracoes/${all[0].key}`, { replace: true });

    root.innerHTML = `
      <div class="cfg">
        <aside class="cfg-nav">
          <h1>Configurações</h1>
          ${groups.map((g) => `
            <div class="cfg-label">${g.label}</div>
            ${g.items.map((i) => `<a href="/app/configuracoes/${i.key}" data-link class="${i === cur ? 'active' : ''}">${icon(i.icon)}<span>${i.label}</span>${i.feature && !canUse(i.feature) ? `<span class="nav-lock">${icon('lock')}</span>` : ''}</a>`).join('')}`).join('')}
        </aside>
        <div class="cfg-body" id="cfgBody"></div>
      </div>`;
    // No celular o menu vira uma faixa que rola para o lado: deixa o item aberto à vista.
    const nav = root.querySelector('.cfg-nav');
    const on = nav.querySelector('a.active');
    if (on && nav.scrollWidth > nav.clientWidth) nav.scrollLeft = on.offsetLeft - (nav.clientWidth - on.offsetWidth) / 2;
    if (cur.feature && !canUse(cur.feature)) {
      root.querySelector('#cfgBody').innerHTML = lockedFeature(cur.feature);
      return {};
    }
    const sub = cur.page.mount(root.querySelector('#cfgBody'), [], ctx) || {};
    return {
      destroy: () => sub.destroy?.(),
      onEvent: (n, d) => sub.onEvent?.(n, d),
    };
  },
};
