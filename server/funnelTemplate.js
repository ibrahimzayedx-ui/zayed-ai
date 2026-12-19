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

/**
 * O funil de 4 etapas montado igual ao do vídeo (Syndra), bloco por bloco:
 *  Início → Condição (já é cliente? tem etiqueta de pedido) → sim: Finalizar atendimento / não: Criar lead
 *  → Etapa 1 (2 áudios + texto) → Aguardar resposta 3 h
 *  → Etapa 2 (2 áudios, 2 imagens com atraso entre elas, texto) → Aguardar 1 h
 *  → Etapa 3 (áudios e 2 anexos com atraso sorteado, texto) → Aguardar 1 h
 *  → Etapa 4 / oferta (áudios, tabela de preços, texto) → Aguardar 1 h → sem resposta: promoção de 2 meses.
 * Quem não responde cai na recuperação (Esperar → mensagem curta → Aguardar 29/59 min) e, ao responder, volta para a etapa seguinte.
 */
function syndraFunnel() {
  const nodes = [];
  const edges = [];
  let n = 0;
  let e = 0;
  const add = (type, x, y, data) => {
    const id = `n${++n}`;
    nodes.push({ id, type, x, y, data });
    return id;
  };
  const link = (source, target, sourceHandle = 'out') => edges.push({ id: `e${++e}`, source, sourceHandle, target });
  /** Uma "Mensagem" do Syndra (vários itens em ordem) vira uma coluna de blocos ligados. */
  // Altura de cada tipo de bloco no editor (para empilhar sem sobrepor).
  const H = { message: 290, media: 230, delay: 215, action: 215 };
  const column = (x, y, items) => {
    let cy = y;
    let lastY = y;
    const ids = items.map((it) => {
      lastY = cy;
      const id = add(it.type, x, cy, it.data);
      cy += H[it.type] || 230;
      return id;
    });
    ids.slice(1).forEach((id, k) => link(ids[k], id));
    return { first: ids[0], last: ids[ids.length - 1], lastY };
  };
  const waitReply = (x, y, amount, unit) => add('delay', x, y, { mode: 'reply', timeout_amount: amount, timeout_unit: unit, remind_on: false });
  const pause = (x, y, amount, unit) => add('delay', x, y, { mode: 'time', amount, unit });
  const gap = (a, b) => ({ type: 'delay', data: { mode: 'time', amount: a, amount_max: b, unit: 's' } });
  const file = (hint) => ({ type: 'media', data: { media_id: null, as_voice: false, caption: '', hint } });

  /** Recuperação de quem não respondeu: Esperar → mensagem → Aguardar resposta. Devolve [entrada, aguardar]. */
  const nudge = (x, y, waitAmt, waitUnit, text, replyMin) => {
    const p = pause(x, y, waitAmt, waitUnit);
    const m = add('message', x + 300, y, { text });
    const w = waitReply(x + 600, y, replyMin, 'm');
    link(p, m);
    link(m, w);
    return [p, w];
  };

  const start = add('start', 60, 700, { trigger: 'new_contact', keywords: '', match: 'contains' });
  const cond = add('condition', 360, 700, {
    rule: 'has_tag', field: '', value: '', value2: '',
    tags: 'Pago, Saiu para entrega, Devolução, Pix/Boleto parcelado, Rastreio enviado, Avisado para retirar, Pedido agendado',
  });
  link(start, cond);
  const finish = add('action', 680, 470, { kind: 'end_service', tags: '', variable: '', value: '' }); // já é cliente: não entra no funil
  const lead = add('action', 680, 820, { kind: 'mark_lead', tags: '', variable: '', value: '' });
  link(cond, finish, 'yes');
  link(cond, lead, 'no');

  // Etapa 1
  const s1 = column(1000, 820, [
    audio('Áudio 1: apresentação (quem você é e como vai ajudar)'),
    audio('Áudio 2: o que vai acontecer na avaliação'),
    msg('Pra realizarmos a sua avaliação personalizada 😊\n\nMe informe seu nome\nSua idade\n\nE me diga com detalhes o que mais tem te incomodado ❓'),
  ]);
  link(lead, s1.first);
  const w1 = waitReply(1300, s1.lastY, 3, 'h');
  link(s1.last, w1);

  // Etapa 2
  const s2 = column(1640, 820, [
    audio('Áudio 3: explica o problema do cliente'),
    audio('Áudio 4: como o tratamento age'),
    gap(18, 20),
    image('Imagem: como o tratamento funciona'),
    gap(10, 10),
    image('Imagem: foto do especialista com o produto'),
    gap(20, 20),
    msg('Para finalizarmos o seu Protocolo Personalizado me responde mais uma coisa...\n\nA quanto tempo você sofre com esses problemas?\n\nVocê usa algum remédio ou faz algum tratamento hoje?'),
  ]);
  const w2 = waitReply(1940, s2.lastY, 1, 'h');
  link(s2.last, w2);

  // Etapa 3
  const s3 = column(2280, 820, [
    gap(0, 22), audio('Áudio 5: por que o nosso produto é diferente'),
    gap(0, 24), file('Anexo 1: depoimento ou laudo (PDF, foto ou vídeo)'),
    gap(0, 18), file('Anexo 2: depoimento ou laudo (PDF, foto ou vídeo)'),
    gap(0, 29), audio('Áudio 6: resultado de quem já usou'),
    gap(0, 26),
    msg('Nossa equipe acabou de finalizar o cálculo da dosagem ideal do seu tratamento 😊\n\nEu posso te enviar aqui embaixo junto com as condições especiais que você ganha hoje?'),
  ]);
  const w3 = waitReply(2580, s3.lastY, 1, 'h');
  link(s3.last, w3);

  // Etapa 4: a oferta
  const s4 = column(2920, 820, [
    gap(0, 24), audio('Áudio 7: os tratamentos e qual é o recomendado'),
    gap(0, 34), audio('Áudio 8: garantia e pagamento só na entrega'),
    gap(110, 110),
    image('Imagem: tratamento de 4 meses (ex.: R$ 449,00 ou 12x no cartão)'),
    image('Imagem: tratamento de 5 meses, RECOMENDADO (ex.: R$ 649,00 ou 12x no cartão)'),
    gap(0, 31), audio('Áudio 9: entrega e formas de pagamento'),
    gap(0, 34),
    msg('Você deseja fazer qual tratamento ❓\n\n🟢 5 meses (RECOMENDADO) R$ 649,00\n🟢 4 meses R$ 449,00\n\n💳 Formas de pagamento: PIX à vista, boleto à vista ou até 12x no cartão de crédito'),
  ]);
  const w4 = waitReply(3220, s4.lastY, 1, 'h');
  link(s4.last, w4);
  // Não respondeu à oferta: promoção de 2 meses (o funil termina; a resposta cai em "Voltou do funil").
  const promo = column(3560, s4.lastY, [
    gap(0, 18),
    image('Imagem: SUPER PROMO 2 meses (ex.: de R$ 415,00 por R$ 249,00, 40% de desconto)'),
    audio('Áudio: oferta do tratamento de 2 meses'),
  ]);
  link(w4, promo.first, 'timeout');

  // Respondeu: segue para a próxima etapa.
  link(w1, s2.first);
  link(w2, s3.first);
  link(w3, s4.first);

  // Recuperação de quem não respondeu (fileira de cima).
  const [r1, r1w] = nudge(1000, 330, 1, 'm', 'Oi, {{primeiro_nome}}! Você ainda está por aí? 😊', 59);
  link(w1, r1, 'timeout');
  link(r1w, s2.first);

  const [r2, r2w] = nudge(1640, 0, 30, 'm', 'Você consegue me dizer a quanto tempo você sofre com esses problemas? Assim eu termino o seu protocolo 🙏', 29);
  const [r2b, r2bw] = nudge(2540, 0, 5, 'm', 'Olha, separei um tempo pra fazer a sua avaliação com calma. Me responde aqui que eu continuo de onde paramos 😊', 59);
  link(w2, r2, 'timeout');
  link(r2w, s3.first);
  link(r2w, r2b, 'timeout');
  link(r2bw, s3.first);

  const [r3, r3w] = nudge(2280, 330, 1, 'm', 'Posso te enviar a condição especial que separei pra você hoje?', 29);
  const [r3b, r3bw] = nudge(3180, 330, 1, 'm', 'Posso te passar o valor do tratamento com o desconto de hoje?', 59);
  link(w3, r3, 'timeout');
  link(r3w, s4.first);
  link(r3w, r3b, 'timeout');
  link(r3bw, s4.first);

  return { nodes, edges };
}

export function salesFunnelFlows() {
  const funnel = syndraFunnel();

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
    { name: 'Funil de vendas com recuperação', graph: funnel },
    { name: 'Me envie seu endereço', graph: address },
    { name: 'Declaração de compra pós-paga', graph: declaration },
  ].map((f) => ({ ...f, folder: FOLDER }));
}
