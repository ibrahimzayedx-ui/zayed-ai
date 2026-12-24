// Ajuda: perguntas frequentes com busca e atalhos para as telas certas.
import { icon, esc } from '../ui.js?v=202612240613';

const FAQ = [
  ['Primeiros passos', 'Como conecto meu WhatsApp?', 'Vá em <b>Configurações › Conexões</b>, clique em <b>Conectar número</b> e leia o QR Code com o celular (WhatsApp › Aparelhos conectados › Conectar um aparelho).', '/app/configuracoes/conexoes'],
  ['Primeiros passos', 'Por que ninguém recebe resposta automática?', 'Um número só responde sozinho se houver uma automação <b>ativa</b> para ele. O aviso amarelo no topo mostra quais números estão sem automação. Ative um fluxo em <b>Automações</b> e marque a estrela para ele virar o padrão.', '/app/automacoes'],
  ['Automações', 'O que é o fluxo padrão (estrela)?', 'É o fluxo que responde quando nenhuma palavra-chave combina. Cada número tem o seu; um padrão marcado para "todos os números" cobre os que não têm um próprio. O primeiro fluxo ativado vira o padrão sozinho.', '/app/automacoes'],
  ['Automações', 'Como faço um fluxo responder só em um número?', 'No editor, escolha o número no seletor do topo (ao lado do nome do fluxo). "Todos os números" responde em qualquer um.', '/app/automacoes'],
  ['Automações', 'Como testo sem mandar mensagem de verdade?', 'No editor, abra o <b>simulador</b>: ele conversa com o fluxo como se fosse um cliente, sem usar o WhatsApp.', '/app/automacoes'],
  ['Agente inteligente', 'O Zayed AI responde sozinho, mesmo sem fluxo?', 'Sim. Em <b>Atendente IA</b>, o agente inteligente lê as conversas do número, aprende seus produtos, preços e o seu jeito de atender, e conversa com os clientes de forma natural, mesmo sem nenhum fluxo criado. Quando não sabe, manda a dúvida para a equipe e aprende com a resposta.', '/app/ia'],
  ['Agente inteligente', 'Em qual plano está o agente inteligente?', 'O atendimento automático com o agente inteligente está disponível <b>a partir do plano Plus</b>. No teste grátis ele funciona em qualquer plano. No Essencial ficam os fluxos de automação, sem o agente.', '/app/configuracoes/assinatura'],
  ['Chat ao vivo', 'Como paro o robô numa conversa?', 'Clique em <b>Assumir</b> na conversa. O robô fica em silêncio até você finalizar o atendimento. Para desligar o robô num número inteiro, use a chave <b>Respostas automáticas</b> em Conexões.', '/app/conversas'],
  ['Chat ao vivo', 'Como uso as respostas rápidas?', 'No campo de mensagem, digite <b>/</b> e o atalho. Cadastre as respostas em <b>Configurações › Respostas rápidas</b>.', '/app/configuracoes/respostas'],
  ['Equipe', 'Como coloco um atendente?', 'Em <b>Configurações › Equipe</b>, clique em <b>Convidar</b> e mande o link. A pessoa cria a própria senha.', '/app/configuracoes/equipe'],
  ['Equipe', 'O atendente vê tudo?', 'Atendentes veem o chat, os contatos e as respostas rápidas. Em <b>Horário e fila</b> você escolhe se eles veem todas as conversas ou só as deles.', '/app/configuracoes/atendimento'],
  ['Vendas', 'Como conto as vendas do checkout?', 'Em <b>Configurações › Integrações</b>, crie um webhook para sua plataforma (Kiwify, Hotmart, Eduzz…) e cole o endereço lá. Cada venda vira um pedido.', '/app/configuracoes/integracoes'],
  ['Segurança', 'Esqueci de sair de um computador. E agora?', 'Em <b>Configurações › Dispositivos</b>, remova o aparelho, ou use <b>Sair dos outros aparelhos</b> em Segurança.', '/app/configuracoes/dispositivos'],
  ['Segurança', 'Meu número pode ser bloqueado?', 'A conexão usa o WhatsApp Web, não a API oficial da Meta. Evite disparos em massa para pessoas que não falaram com você, para não arriscar o número.', null],
];

export default {
  mount(root) {
    root.innerHTML = `<div class="page help">
      <div class="page-head"><div><h1>Ajuda</h1><p>Respostas rápidas para as dúvidas mais comuns.</p></div>
        <button type="button" class="btn btn-primary" id="tour">${icon('sparkle')} Fazer o tour pelo sistema</button></div>
      <div class="search help-search">${icon('search')}<input class="input" id="q" placeholder="Busque por uma dúvida (ex.: QR Code, estrela, atendente)" /></div>
      <div id="faq"></div>
      <div class="card card-pad help-contact">${icon('question')}<div><b>Não achou?</b><div class="muted small">Fale com quem cuida do seu Zayed AI. Conte o que tentou fazer e em qual tela.</div></div></div>
    </div>`;
    const draw = (q = '') => {
      const t = q.trim().toLowerCase();
      const list = FAQ.filter(([g, p, r]) => !t || `${g} ${p} ${r}`.toLowerCase().includes(t));
      const groups = [...new Set(list.map((x) => x[0]))];
      root.querySelector('#faq').innerHTML = groups.length ? groups.map((g) => `
        <div class="faq-group"><div class="cfg-label" style="padding-left:2px">${esc(g)}</div>
        ${list.filter((x) => x[0] === g).map(([, p, r, href]) => `
          <details class="card faq"><summary>${esc(p)}${icon('chevDown')}</summary>
            <div class="faq-body">${r}${href ? `<div><a class="btn btn-sm" href="${href}" data-link>Ir para a tela ${icon('chevRight', 'mini')}</a></div>` : ''}</div></details>`).join('')}</div>`).join('')
        : '<p class="muted">Nada encontrado. Tente outra palavra.</p>';
    };
    root.querySelector('#q').oninput = (e) => draw(e.target.value);
    root.querySelector('#tour').onclick = () => dispatchEvent(new Event('zayed:tour'));
    draw();
  },
};
