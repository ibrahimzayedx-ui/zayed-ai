// Funil de vendas pronto (plano Escala): o funil de 4 etapas usado na venda pós-paga (After Pay).
// Cada etapa manda áudios, imagens e um texto, e termina numa pergunta: o funil só segue quando o cliente responde.
// A última mensagem (a oferta) não espera resposta: o funil termina ali e, quando o cliente responde,
// a conversa entra em "Voltou do funil" no chat (hora de pegar o endereço e fechar a venda).
// Os blocos de áudio e imagem chegam vazios, com a dica do que colocar: cada cliente sobe os próprios arquivos.

const FOLDER = 'Funil de vendas';

/** Monta o grafo em colunas: cada etapa numa linha, os blocos lado a lado. */
function build(stages, start) {
  const nodes = [{ id: 'start', type: 'start', x: 60, y: 60, data: start }];
  const edges = [];
  let prev = 'start';
  let prevHandle = 'out';
  let n = 0;
  stages.forEach((blocks, row) => {
    blocks.forEach((b, col) => {
      const id = `n${++n}`;
      nodes.push({ id, type: b.type, x: 340 + col * 300, y: 60 + row * 320, data: b.data });
      edges.push({ id: `e${n}`, source: prev, sourceHandle: prevHandle, target: id });
      prev = id;
      prevHandle = 'out';
    });
  });
  return { nodes, edges };
}

const tag = (t) => ({ type: 'action', data: { kind: 'add_tags', tags: t, variable: '', value: '' } });
const audio = (hint) => ({ type: 'media', data: { media_id: null, as_voice: true, caption: '', hint } });
const image = (hint) => ({ type: 'media', data: { media_id: null, as_voice: false, caption: '', hint } });
const wait = (s) => ({ type: 'delay', data: { mode: 'time', amount: s, unit: 's' } });
const msg = (text) => ({ type: 'message', data: { text } });
const ask = (text, variable) => ({
  type: 'question',
  data: {
    text, variable, buffer_seconds: 10, // junta as mensagens que o cliente manda em sequência
    remind_on: true, remind_amount: 2, remind_unit: 'h', remind_text: 'Oi, {{primeiro_nome}}! Conseguiu ver minha mensagem? 😊',
  },
});

export function salesFunnelFlows() {
  const funnel = build(
    [
      // Etapa 1: apresentação + avaliação personalizada.
      [
        tag('Funil: etapa 1'),
        audio('Áudio 1: apresentação (quem você é e como vai ajudar)'),
        wait(4),
        audio('Áudio 2: o que vai acontecer na avaliação'),
        ask('Pra realizarmos a sua avaliação personalizada 😊\n\nMe informe seu nome\nSua idade\n\nE me diga com detalhes o que mais tem te incomodado ❓', 'avaliacao'),
      ],
      // Etapa 2: como o tratamento funciona.
      [
        tag('Funil: etapa 2'),
        audio('Áudio 3: explica o problema do cliente e o tratamento'),
        image('Imagem: como o tratamento funciona'),
        image('Imagem: foto do produto'),
        audio('Áudio 4: por que o produto age diferente'),
        ask('Para finalizarmos o seu Protocolo Personalizado me responde mais uma coisa...\n\nA quanto tempo você sofre com esses problemas?\n\nVocê usa algum remédio ou faz algum tratamento hoje?', 'historico'),
      ],
      // Etapa 3: depoimentos.
      [
        tag('Funil: etapa 3'),
        audio('Áudio 5: por que o nosso produto é diferente de tudo'),
        image('Depoimento 1 (foto ou vídeo de cliente)'),
        image('Depoimento 2 (foto ou vídeo de cliente)'),
        audio('Áudio 6: resultado de quem já usou'),
        ask('Nossa equipe acabou de finalizar o cálculo da dosagem ideal do seu tratamento 😊\n\nEu posso te enviar aqui embaixo junto com as condições especiais que você ganha hoje?', 'quer_condicoes'),
      ],
      // Etapa 4: a oferta (pitch). Termina sem esperar: a resposta do cliente vira "Voltou do funil".
      [
        tag('Funil: oferta'),
        audio('Áudio 7: os dois tratamentos e por que o mais completo é o recomendado'),
        audio('Áudio 8: garantia e pagamento só na entrega'),
        image('Imagem: tabela com os tratamentos e preços'),
        audio('Áudio 9: entrega grátis e formas de pagamento'),
        msg('Você deseja fazer qual tratamento ❓\n\n🟢 6 meses (COMPLETO) R$ 597,00\n🟢 4 meses (INICIAL) R$ 397,00\n\n💳 Formas de pagamento: PIX à vista, boleto à vista ou até 12x no cartão de crédito com uma taxa'),
      ],
    ],
    { trigger: 'new_contact', keywords: '', match: 'contains' }
  );

  const address = build(
    [[
      tag('Pediu endereço'),
      ask('*Me informe o seu endereço* 📍\n\nCEP\nRUA\nBAIRRO\nNÚMERO\nCIDADE\nESTADO', 'endereco'),
      msg('Perfeito, {{primeiro_nome}}! ✅ Já estou separando o seu pedido. Assim que ele for postado eu te mando o código de rastreio por aqui.'),
    ]],
    { trigger: 'manual', keywords: '', match: 'contains' }
  );

  const declaration = build(
    [[
      msg('*DECLARAÇÃO DE CONFIRMAÇÃO DE COMPRA*\n\nEu, {{nome}}, inscrito no CPF ____________, residente no endereço {{endereco}}, telefone {{telefone}}.\n\n* Declaro que realizei o pedido do produto (tratamento de ____ meses), na modalidade "venda pós-paga", junto à empresa [NOME DA SUA EMPRESA], CNPJ [SEU CNPJ].\n\n* Confirmo a compra e me comprometo a realizar o pagamento assim que receber o produto.'),
      ask('Para finalizar, responda *CONFIRMO* com o seu CPF 🙏', 'confirmacao'),
      tag('Pedido confirmado'),
      msg('Pedido confirmado, {{primeiro_nome}}! 🎉 Obrigado pela confiança.'),
    ]],
    { trigger: 'manual', keywords: '', match: 'contains' }
  );

  return [
    { name: 'Funil de vendas (4 etapas)', graph: funnel },
    { name: 'Me envie seu endereço', graph: address },
    { name: 'Declaração de compra pós-paga', graph: declaration },
  ].map((f) => ({ ...f, folder: FOLDER }));
}
