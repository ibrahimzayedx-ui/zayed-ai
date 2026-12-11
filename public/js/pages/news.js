// Novidades: o que mudou no Zayed AI, da mais nova para a mais antiga.
import { icon } from '../ui.js?v=202612102246';

const NEWS = [
  { date: '10/12/2026', tag: 'Novo', title: 'Planos e tokens de voz', items: [
    'Assinatura com planos e pagamento por Pix.',
    'Créditos: compre pacotes de tokens para gerar áudio com voz clonada.',
    'Meu plano mostra o que sua conta está usando e quantos tokens restam.',
  ] },
  { date: '10/12/2026', tag: 'Novo', title: 'Painel reorganizado', items: [
    'Menu lateral com as seções Menu e Conta, rolagem própria e modo recolhido (só ícones).',
    'Configurações com submenu: Conta, Atendimento e Avançado.',
    'Conexões em cartões: cor por número, robô ligado/desligado por número e histórico de quedas.',
    'Automações com painel de fluxos ao lado, fluxo padrão por número e ordem por arrastar.',
    'Avisos no topo quando um número está sem automação ativa ou desconectado.',
    'Dispositivos: veja onde sua conta está aberta e encerre acessos.',
    'Webhook de saída: avise outro sistema quando chega mensagem, muda um contato ou um pedido.',
    'Agentes de voz: clone uma voz e mande áudios gerados a partir de texto nas automações.',
    'Chat ao vivo com aviso sonoro quando o lead voltar e números com a cor da conexão.',
  ] },
  { date: '10/12/2026', tag: 'Equipe', title: 'Equipe e vários números', items: [
    'Convide atendentes por link, com papéis de Administrador e Atendente.',
    'Assumir, transferir e aba Minhas no chat; assinatura opcional nas mensagens.',
    'Fila em rodízio e horário de atendimento com aviso automático.',
    'Até 10 números de WhatsApp por conta.',
  ] },
  { date: '10/12/2026', tag: 'Vendas', title: 'Visão geral, métricas e pedidos', items: [
    'Funil de vendas, gráficos por período e métricas por fluxo e por bloco.',
    'Pedidos em quadro, com avisos automáticos de Kiwify, Hotmart, Eduzz e outros checkouts.',
    'Etiquetas com valor para contar vendas feitas no próprio chat.',
  ] },
  { date: '10/12/2026', tag: 'Chat', title: 'Chat ao vivo completo', items: [
    'Áudio, fotos, vídeos e arquivos; responder citando, editar e apagar mensagens.',
    'Respostas rápidas com /atalho, etiquetas e notas por contato.',
  ] },
  { date: '10/12/2026', tag: 'Início', title: 'Editor de automações', items: [
    'Editor visual com blocos de mensagem, pergunta, condição, espera, ação e simulador.',
  ] },
];

export default {
  mount(root) {
    root.innerHTML = `<div class="page news">
      <div class="page-head"><div><h1>Novidades</h1><p>O que chegou de novo no Zayed AI.</p></div></div>
      <div class="timeline">${NEWS.map((n, i) => `
        <article class="card card-pad news-item">
          <div class="news-top"><span class="badge ${i === 0 ? 'badge-green' : ''}">${icon('sparkle', 'mini')} ${n.tag}</span><span class="muted small">${n.date}</span></div>
          <h2>${n.title}</h2>
          <ul>${n.items.map((x) => `<li>${x}</li>`).join('')}</ul>
        </article>`).join('')}</div></div>`;
  },
};
