// Funções que dependem do plano da conta (Administração › Planos decide o que cada plano libera).
import { auth } from './api.js?v=202612182149';
import { icon } from './ui.js?v=202612182149';

export const FEATURE_LABEL = {
  flows: 'Fluxos de automação',
  tags: 'Etiquetas',
  audio: 'Envio de áudios',
  image: 'Envio de imagens e vídeos',
  file: 'Envio de arquivos',
  ai_voice: 'Vozes com IA',
  voice_clone: 'Clonagem de voz',
  ai_agent: 'Atendente com IA',
  sales_funnel: 'Funil de vendas pronto',
};

/** A conta pode usar esta função? */
export const canUse = (key) => auth.user?.features?.[key] !== false;

/** Tela mostrada no lugar de uma página que o plano não libera. */
export function lockedFeature(key) {
  const owner = auth.user?.role !== 'agent';
  return `<div class="page"><div class="card feat-lock">
    <div class="feat-lock-ico">${icon('lock')}</div>
    <h2>${FEATURE_LABEL[key]} não está no seu plano</h2>
    <p class="muted">${owner ? 'Para usar esta função, escolha um plano que a inclua.' : 'Peça ao responsável pela conta para mudar para um plano que inclua esta função.'}</p>
    ${owner ? `<a class="btn btn-primary" href="/app/configuracoes/assinatura" data-link>${icon('card')} Ver planos</a>` : ''}
  </div></div>`;
}
