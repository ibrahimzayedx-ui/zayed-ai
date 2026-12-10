# Zayed AI

Automação de atendimento no WhatsApp: conecte seu número pelo QR Code, monte fluxos de resposta
num editor visual e acompanhe as conversas ao vivo.

## O que tem nesta versão

- **Conta**: cadastro e login (senha criptografada, sessão com token).
- **Visão geral**: mensagens do dia, contatos, automações ativas e gráfico de 14 dias.
- **Conexão**: conecta o WhatsApp lendo o QR Code (WPPConnect). A sessão fica salva e volta sozinha
  quando o servidor reinicia.
- **Conversas**: chat ao vivo com o WhatsApp:
  - enviar foto, vídeo, documento e **áudio gravado** no navegador (convertido para o formato de voz
    do WhatsApp com o ffmpeg); fotos, áudios e arquivos recebidos aparecem na conversa;
  - **responder citando**, **editar** (até 15 min) e **apagar para todos**; tracinhos de enviada, entregue e lida;
  - **respostas prontas**: digite `/` e o atalho; preenchem `{{primeiro_nome}}` e podem levar um arquivo;
  - **atendimento**: assumir (pausa o robô) e finalizar (devolve ao robô), com mensagem opcional;
    o bloco "Chamar atendente" deixa a conversa em "Aguardando";
  - abas Todas, Não lidas, Aguardando, Em atendimento, Robô e Arquivadas, filtro por etiqueta e por data;
  - arquivar, marcar como não lida, disparar uma automação e editar nome, etiquetas e anotações.
- **Respostas prontas**: tela para criar, editar e excluir os atalhos.
- **Contatos**: lista com busca, etiquetas coloridas, situação (robô, atendimento, lead), variáveis
  guardadas pelos fluxos e botão para **disparar uma automação** na hora.
- **Etiquetas**: catálogo com cores; renomear ou excluir atualiza todos os contatos.
- **Automações**: lista com pastas, busca, filtro (ativas/pausadas), fluxo padrão (estrela),
  duplicar, mover, arquivar, **importar** (link ou arquivo), **exportar** arquivo e **compartilhar** por link.
  Editor visual com blocos ligados por setas:
  - *Início*: palavras-chave, **contato novo** (só na 1ª mensagem) ou **disparo manual**.
  - *Mensagem*, com variáveis como `{{nome}}`, `{{primeiro_nome}}`, `{{telefone}}` e as criadas no fluxo.
  - *Arquivo ou áudio*: imagem, vídeo, PDF ou áudio da biblioteca (até 16 MB), com legenda ou como áudio de voz.
  - *Pergunta*: guarda a resposta numa variável; junta mensagens picadas e tem saída "sem resposta no tempo".
  - *Menu de opções*: cada opção segue um caminho, com tempo limite opcional.
  - *Condição*: compara variáveis (igual, contém, existe, entre) ou confere etiqueta, lead e atendimento.
  - *Esperar*: segundos, minutos, horas ou dias (pausas longas sobrevivem a reinícios).
  - *Ir para outro fluxo*, *Webhook* (GET/POST, guarda a resposta) e *Ação* (etiquetas, variáveis,
    lead, atendimento).
  - *Chamar atendente*: pausa o robô naquela conversa para um humano assumir.
  - **Testar**: um simulador dentro do editor conversa com o fluxo sem precisar de WhatsApp.
- **Visão geral por período**: Hoje, Ontem, 7, 30, 90 dias ou personalizado, sempre comparado ao
  período anterior. Vendas, receita, ticket médio, receita por dia, origem das vendas, produtos, funil
  (conversas → leads → compraram), mensagens por dia e execuções das automações.
- **Pedidos**: quadro com as colunas Pendente, Carrinho abandonado, Pago, Cancelado e Reembolsado.
  Os avisos do checkout mudam os cartões de coluna sozinhos, ao vivo. Dá para arrastar à mão
  (sem disparar regras) e lançar vendas feitas fora do checkout.
- **Webhooks de venda**: um endereço secreto por checkout (Kiwify, Hotmart, Eduzz, Perfect Pay, Ticto
  ou outro que mande JSON/formulário). Cada pedido acha ou cria o contato pelo WhatsApp e, quando a
  situação muda, pode pôr etiquetas e disparar uma automação. Tem histórico dos últimos avisos e um
  botão **Testar** que mostra como o conteúdo foi entendido sem gravar nada.
- **Etiqueta com valor**: colocar a etiqueta num contato conta uma venda daquele valor.
- **Métricas por automação**: execuções, concluídas, passadas ao atendente, em andamento, travadas
  (paradas há mais de 24 h), erros e desistências; por bloco, quantas pessoas passaram, onde pararam
  e os erros recentes. Os testes do simulador ficam fora das contas.

- **Equipe**: convide pessoas por link (cada uma cria a própria senha). Papéis: *Administrador*
  (tudo) e *Atendente* (conversas, contatos e respostas prontas). Dá para desativar ou remover.
- **Atendimento em equipe**: "Assumir" deixa a conversa com quem assumiu; aba *Minhas*; transferir
  para outra pessoa; o nome de quem mandou aparece em cada mensagem. Opções: assinar as mensagens,
  distribuir a fila em rodízio quando o robô chama um atendente e atendente ver só as conversas dele.
- **Vários números de WhatsApp** (até 10 por conta, `MAX_CONNECTIONS`; o plano pode limitar menos): cada conversa responde pelo
  número em que chegou, e o bloco Início pode responder em todos ou só em um número.
- **Configurações**: meu perfil (nome, e-mail, senha), nome do negócio e horário de atendimento com
  aviso automático fora do horário (uma vez a cada 12 horas por contato).

### Etapa 6: planos, tokens de voz e Pix

- **Planos** com validade e limites (números de WhatsApp, pessoas na equipe, voz com IA, vozes
  clonadas e tokens por período). Sem plano ativo, o robô para de responder e a voz fica travada.
- **Teste grátis** para contas novas (dias, plano e tokens configuráveis).
- **Tokens de voz**: 1 token = 1 caractere transformado em áudio; clonar uma voz custa um valor fixo.
  Os tokens do plano renovam a cada pagamento; os de pacotes nunca vencem (mas exigem plano ativo).
  Texto repetido reaproveita o áudio sem gastar de novo.
- **Assinatura**, **Créditos** e **checkout com Pix** (Mercado Pago, `MP_ACCESS_TOKEN`). O sistema confere
  o pagamento sozinho enquanto o cliente está na tela; com `PUBLIC_URL` (https) o Mercado Pago também avisa.
- **Administração**: o administrador principal (`PRINCIPAL_ADMIN_EMAIL`) e os administradores que ele nomear
  têm acesso total; só o principal exclui contas, usuários e administradores. Também: clientes, planos, pacotes, pagamentos,
  dar plano/dias/tokens, liberar uma conta, confirmar pagamento recebido por fora e a chave única da ElevenLabs.
- Modo de teste (`WA_FAKE=1` sem `MP_ACCESS_TOKEN`): Pix e ElevenLabs simulados.

### Etapa 5: painel reorganizado

- **Menu lateral** com as seções *Menu* e *Conta*, rolagem própria e modo recolhido (só ícones).
- **Configurações** com submenu (Conta, Atendimento, Avançado): perfil, equipe, plano, segurança,
  respostas rápidas, etiquetas, conexões, horário e fila, dispositivos, integrações, webhook e agentes de voz.
- **Conexões em cartões**: cor por número, robô ligado/desligado por número e histórico de quedas
  (o tempo que separa queda de instabilidade é configurável).
- **Automações** com painel de fluxos ao lado, pastas, fluxo padrão por número, ordem por arrastar e
  números de passagens, alertas e erros em cada bloco do editor.
- **Avisos no topo** (número sem automação ativa, número desconectado, robô desligado).
- **Dispositivos**: onde a conta está aberta, encerrar um ou todos os outros acessos.
- **Webhook de saída** assinado (`X-Zayed-Signature`, HMAC-SHA256) para mensagem recebida/enviada,
  contato e pedido. Endereços da rede interna são recusados (libere com `ALLOW_PRIVATE_HOOKS=1`).
- **Indique e Ganhe**, **Novidades** e **Ajuda**; contatos com paginação e "excluir todos";
  métricas por número; chat com aviso sonoro "quando o lead voltar".
- **Agentes de voz**: clone vozes (1 a 10 gravações) e use o bloco *Áudio com voz* nas automações.
  Usa a **ElevenLabs** (pago, clonagem exige plano pago lá): ligue a chave na tela ou em
  `ELEVENLABS_API_KEY`. Textos repetidos reaproveitam o áudio. O envio como gravação de voz precisa do `ffmpeg`.

> O checkout só consegue avisar se o Zayed AI estiver publicado na internet. Rodando só no seu
> computador (localhost), use o botão Testar da tela de Webhooks.

## Modo de teste

`WA_FAKE=1` sobe o servidor sem WhatsApp de verdade: os envios só ficam registrados, as confirmações
chegam sozinhas e `POST /api/dev/incoming` simula uma mensagem de cliente. Use com outro `DATA_DIR`.

## Como rodar

Precisa de **Node.js 22.13 ou mais novo** (usa o SQLite que já vem no Node) e do **Google Chrome**
instalado (o WPPConnect abre o WhatsApp Web nele, escondido).

```bash
npm install
npm start
```

Abra http://localhost:3000, crie uma conta e vá em **Conexão** para ler o QR Code.

No Windows, o `npm install` não baixa um Chromium próprio se você definir antes
`PUPPETEER_SKIP_DOWNLOAD=true`; o Zayed AI usa o Chrome que já está instalado.

Configurações opcionais estão em `.env.example`.

## Onde ficam os dados

- `data/zayed.db`: banco SQLite (usuários, contatos, mensagens, automações).
- `data/secret.key`: chave dos logins (gerada sozinha).
- Perfil do navegador do WhatsApp: em `data/` ou, no Windows com caminho longo,
  em `%USERPROFILE%\.zayed-ai`.

Para começar do zero, pare o servidor e apague essas pastas.

## Estrutura

```
server/
  index.js       servidor Express e arquivos do painel
  db.js          banco SQLite e criação das tabelas
  auth.js        cadastro, login e proteção das rotas
  api.js         rotas da API (estatísticas, conversas, contatos, automações, simulador)
  salesApi.js    Visão geral por período, métricas, pedidos e webhooks de venda
  sales.js       leitura dos avisos dos checkouts, pedidos e regras
  metrics.js     registro das execuções e passagens por bloco
  teamApi.js     equipe, convites, perfil, configurações e números de WhatsApp
  chat.js        guardar, enviar e receber mensagens
  flowEngine.js  motor que executa as automações
  whatsapp.js    conexão com o WhatsApp via WPPConnect
  events.js      eventos em tempo real (Server-Sent Events)
public/
  login.html, app.html, css/style.css
  js/app.js      navegação do painel
  js/pages/      uma tela por arquivo (overview, chats, orders, metrics, webhooks, flows, editor…)
  js/charts.js   gráficos e formatação de dinheiro
  js/period.js   seletor de período
```

## Avisos importantes

- O WPPConnect **não é a API oficial da Meta**. Automatizar um número assim pode levar a bloqueio,
  principalmente com disparos em massa. Para volume alto, o caminho seguro é a API oficial
  (WhatsApp Cloud API).
- Para colocar no ar para outras pessoas: use HTTPS, defina `JWT_SECRET` e faça backup da pasta `data/`.
- Cada conta conectada abre um Chrome escondido no servidor (cerca de 300 a 500 MB de memória por número).

### Teste grátis de 48 horas
Toda conta nova ganha um teste grátis (padrão **48 horas**, do plano escolhido em Administração › Ajustes).
Quando o teste acaba (ou o plano vence), **o sistema trava**: o robô para e o servidor recusa chat, contatos,
automações, conexões etc. Ficam abertos só Assinatura, Meu plano, Perfil, Segurança e o checkout. Assim que o Pix
é confirmado, tudo volta, com as conversas e configurações guardadas. As horas de teste mudam em Administração › Ajustes.
