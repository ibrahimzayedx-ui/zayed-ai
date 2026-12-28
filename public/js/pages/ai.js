// Atendente IA: a IA aprende com as conversas de cada número, responde os clientes e pergunta à equipe quando não sabe.
import { api, auth, query, apiUrl, BASE, url } from '../api.js?v=202612281703';
import { icon, esc, toast, timeLabel, modal, contactName } from '../ui.js?v=202612281703';
import { openAiReport } from '../aiReport.js?v=202612281703';

const isAgent = () => auth.user?.role === 'agent';
const fmt = (n) => Number(n || 0).toLocaleString('pt-BR');
const msgs = (n) => `${fmt(n)} ${Number(n) === 1 ? 'mensagem' : 'mensagens'}`;
const convs = (n) => `${fmt(n)} ${Number(n) === 1 ? 'conversa' : 'conversas'}`;

export default {
  mount(root, _params, ctx) {
    const agent = isAgent();
    let tab = agent || query().get('aba') === 'duvidas' ? 'questions' : 'brain';
    let data = null; // { configured, allowed, brains, reply_cost, learn_cost }
    let gcal = null; // { ready, connected, email } da Google Agenda da conta
    let gcontacts = null; // o mesmo, do Google Contatos
    let importNow = false; // acabou de autorizar os contatos: já carrega
    // Volta do login com Google.
    const gq = query();
    if (gq.get('gcal')) {
      const ok = gq.get('gcal') === 'ok';
      const msg = gq.get('msg');
      history.replaceState(history.state, '', location.href.replace(/([?&])gcal=[^&#]*(&msg=[^&#]*)?&?/, '$1').replace(/[?&](#|$)/, '$1'));
      setTimeout(() => toast(ok ? 'Google Agenda conectada. A IA já consulta e marca horários por ela.' : `Não deu para conectar a Google Agenda: ${msg || 'tente de novo.'}`, ok ? undefined : 'error'), 300);
    }
    if (gq.get('gcontatos')) {
      importNow = gq.get('gcontatos') === 'ok';
      const msg = gq.get('msg');
      history.replaceState(history.state, '', location.href.replace(/([?&])gcontatos=[^&#]*(&msg=[^&#]*)?&?/, '$1').replace(/[?&](#|$)/, '$1'));
      if (!importNow) setTimeout(() => toast(`Não deu para conectar o Google Contatos: ${msg || 'tente de novo.'}`, 'error'), 300);
    }
    let cid = Number(query().get('numero')) || null;
    let questions = [];
    let dirty = false;
    let packs = [];

    root.innerHTML = `
      <div class="page">
        <div class="page-head">
          <div>
            <h1>Atendente IA</h1>
            <p>O Atendente IA Zayed aprende com as suas conversas, responde seus clientes do seu jeito e pergunta para a equipe quando não sabe.</p>
          </div>
        </div>
        ${agent ? '' : `<div class="seg" id="tabs" style="margin-bottom:16px">
          <button type="button" data-tab="brain">${icon('sparkle')} Números</button>
          <button type="button" data-tab="questions">${icon('question')} Dúvidas <span class="badge" id="qcount" hidden></span></button>
        </div>`}
        <div id="body"><div class="card"><div class="loading">Carregando…</div></div></div>
      </div>`;
    const $ = (s) => root.querySelector(s);

    function paintTabs() {
      root.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
      const n = questions.filter((q) => q.status === 'open').length;
      const qc = $('#qcount');
      if (qc) {
        qc.hidden = !n;
        qc.textContent = n;
      }
    }
    root.querySelectorAll('[data-tab]').forEach((b) => (b.onclick = () => {
      if (dirty && !confirm('Há mudanças não salvas no conhecimento. Sair mesmo assim?')) return;
      dirty = false;
      tab = b.dataset.tab;
      render();
    }));

    const brain = () => data?.brains.find((b) => b.connection_id === cid) || null;

    function jobLine(j) {
      if (!j) return '';
      const stopBtn = `<button class="btn btn-sm" data-stoplearn style="margin-left:auto">${icon('x')} Cancelar leitura</button>`;
      if (j.step === 'import') return `<div class="ai-job">${icon('download')} Importando conversas antigas do WhatsApp… ${j.total ? `${j.done} de ${j.total} conversas` : ''} ${stopBtn}
        <div class="bar"><span style="width:${j.total ? Math.round((j.done / j.total) * 100) : 5}%"></span></div></div>`;
      if (j.step === 'learn') return `<div class="ai-job">${icon('sparkle')} Aprendendo… parte ${j.done + 1} de ${j.total}${j.imported ? ` · ${fmt(j.imported)} mensagens antigas importadas` : ''} ${stopBtn}
        <div class="bar"><span style="width:${Math.round(((j.done + 0.5) / j.total) * 100)}%"></span></div></div>`;
      if (j.step === 'report') return `<div class="ai-job">${icon('sparkle')} Leu ${j.chats ? convs(j.chats) : msgs(j.read)}. Agora está escrevendo o que aprendeu e montando o seu fluxo…
        <div class="bar"><span style="width:92%"></span></div></div>`;
      if (j.step === 'done') return `<div class="ai-job ok">${icon('check')} <span>Pronto: leu ${j.chats ? `${convs(j.chats)} (${msgs(j.read)})` : msgs(j.read)}${j.imported ? `, ${fmt(j.imported)} importadas do celular` : ''}. ${j.report ? 'Veja abaixo o que ela aprendeu e teste com perguntas sobre essas conversas.' : 'Confira abaixo o que ela aprendeu.'}</span></div>`;
      if (j.step === 'canceled') return `<div class="ai-job ok">${icon('check')} <span>Leitura cancelada. Ela ficou com o que aprendeu até ali (${msgs(j.read)}). Confira abaixo.</span></div>`;
      if (j.step === 'stopping') return `<div class="ai-job">${icon('sparkle')} Parando a leitura… termina a parte atual e para.</div>`;
      if (j.step === 'error') return `<div class="ai-job err">${icon('alert')}<span>${esc(j.error)}</span></div>`;
      return '';
    }

    // Oferta do adicional: pacotes de respostas pagos por Pix (o custo real fica só com a plataforma).
    function packsHtml() {
      if (!packs.length) return '<div class="muted small">Nenhum pacote disponível no momento. Fale com o suporte.</div>';
      return `<div class="ai-packs">${packs.map((p) => `
        <div class="ai-pack ${p.featured ? 'featured' : ''}">
          ${p.featured ? '<span class="badge badge-green">Mais escolhido</span>' : ''}
          <div class="ai-pack-n">${fmt(p.credits)}</div><div class="muted small">respostas da IA</div>
          <div class="ai-pack-price">${esc(p.price)}</div><div class="muted small">≈ ${esc(p.per_reply)} por resposta</div>
          ${data.configured ? `<button class="btn ${p.featured ? 'btn-primary' : ''}" data-buy="${p.id}">${icon('qr')} ${data.credits ? 'Comprar' : 'Ativar'} com Pix</button>` : `<button class="btn" disabled>${icon('clock')} Em breve</button>`}
        </div>`).join('')}</div>`;
    }
    function offerHtml() {
      return `<div class="card ai-offer" style="padding:22px;margin-bottom:16px">
        <div class="ai-offer-head">${icon('sparkle')}<div>
          <h2 style="margin:0">Ative a inteligência no seu atendimento</h2>
          <p class="muted" style="margin:6px 0 0">O Atendente IA é um adicional opcional. Sem ele, tudo continua funcionando como hoje: fluxos, chat ao vivo e equipe.</p>
        </div></div>
        <ul class="plan-feats" style="margin:14px 0">
          <li>${icon('check', 'mini')} Lê as conversas do seu WhatsApp e aprende produtos, preços e como você responde</li>
          <li>${icon('check', 'mini')} Responde seus clientes a qualquer hora, do seu jeito</li>
          <li>${icon('check', 'mini')} Quando não sabe, pergunta para a sua equipe e aprende a resposta</li>
          <li>${icon('check', 'mini')} Pagamento único por Pix, sem mensalidade. Os créditos não vencem.</li>
        </ul>
        ${data.configured && data.trial_block ? `<div class="alert-bar" style="margin-bottom:14px">${icon('sparkle')} <span>${
          data.trial_block === 'plan' ? `<b>Teste grátis para assinantes.</b> Quem assina um plano ganha ${fmt(data.trial_credits)} respostas de teste, e a IA lê as suas ${convs(data.trial_chats)} mais recentes. <a href="/app/configuracoes/assinatura" data-link>Ver planos</a>`
          : data.trial_block === 'number' ? `<b>Teste grátis.</b> Conecte um número de WhatsApp para ganhar ${fmt(data.trial_credits)} respostas de teste. <a href="/app/configuracoes/conexoes" data-link>Conexões</a>`
          : 'Este número de WhatsApp já usou o teste grátis do Atendente IA em outra conta. Para usar a IA, escolha um pacote abaixo.'}</span></div>` : ''}
        ${data.configured ? '' : `<div class="alert-bar" style="margin-bottom:14px">${icon('clock')} <span><b>Em fase de teste.</b> O Atendente IA está em fase de teste e ainda não pode ser comprado. Avisaremos quando estiver liberado.</span></div>`}
        ${packsHtml()}
        <div class="muted small" style="margin-top:10px">Cada resposta que a IA manda para um cliente usa 1 crédito. Aprender com as conversas usa ${fmt(data.learn_cost)} ${data.learn_cost === 1 ? 'crédito' : 'créditos'} a cada 100 mensagens lidas.</div>
      </div>`;
    }
    function bindBuy() {
      root.querySelectorAll('[data-buy]').forEach((b) => (b.onclick = () => ctx.navigate(`/app/checkout?tipo=ia&id=${b.dataset.buy}`)));
    }

    // Número escolhido + "outra IA ou atendente responde aqui": o robô pausa para não responder em dobro.
    function freeHtml(b) {
      return `<div class="card" style="padding:18px;margin-bottom:16px">
        <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">
          <label class="muted small" for="conn">Número</label>
          <select class="input" id="conn" style="max-width:320px">${data.brains.map((x) => `<option value="${x.connection_id}" ${x.connection_id === b.connection_id ? 'selected' : ''}>${esc(x.name)}${x.phone ? ` · ${esc(x.phone)}` : ''}${x.enabled ? ' · IA Zayed' : x.wa_ai ? ' · robô pausado' : ''}</option>`).join('')}</select>
          <label class="toggle-row" style="margin:0 0 0 auto;border:0;padding:0;gap:10px"><span>Outra IA ou atendente responde neste número</span>
            <span class="switch"><input type="checkbox" id="waai" ${b.wa_ai ? 'checked' : ''} /><span></span></span></label>
        </div>
        ${b.wa_ai ? `<div class="alert-bar" style="margin-top:12px">${icon('check')} <span>O robô do Zayed AI não responde neste número, para o cliente não receber resposta dupla. O chat ao vivo, a equipe e as etiquetas continuam funcionando.</span></div>` : ''}
      </div>`;
    }

    function bindTop(b) {
      $('#conn').onchange = (e) => {
        if (dirty && !confirm('Há mudanças não salvas no conhecimento. Trocar de número mesmo assim?')) return void (e.target.value = cid);
        dirty = false;
        cid = Number(e.target.value);
        render();
      };
      const w = $('#waai');
      if (w) w.onchange = async () => {
        if (w.checked && b.enabled && !confirm('O Atendente IA Zayed está ligado neste número. Marcar esta opção desliga o Atendente IA Zayed aqui. Continuar?')) return void (w.checked = false);
        try {
          Object.assign(b, await api(`/ai/whatsapp-ai/${cid}`, { method: 'PUT', body: { on: w.checked } }));
          toast(b.wa_ai ? 'Pronto: o robô do Zayed fica quieto neste número.' : 'Desmarcado: o robô do Zayed volta a responder neste número.');
          render();
        } catch (err) {
          w.checked = !w.checked;
          toast(err.message, 'error');
        }
      };
    }

    // O que a IA aprendeu na última leitura, com perguntas prontas para testar e o fluxo criado.
    function reportHtml(b) {
      const r = b.report;
      if (!r || (b.job && ['import', 'learn', 'report'].includes(b.job.step))) return '';
      return `<div class="card ai-report" style="padding:18px;margin-bottom:16px">
        <h3 style="margin:0 0 6px">${icon('sparkle')} O que eu aprendi lendo ${convs(r.chats)}</h3>
        ${r.resumo ? `<p style="margin:0 0 10px">${esc(r.resumo)}</p>` : ''}
        ${r.aprendizados.length ? `<ul class="plan-feats" style="margin:0 0 14px">${r.aprendizados.map((a) => `<li>${icon('check', 'mini')} ${esc(a)}</li>`).join('')}</ul>` : ''}
        <div class="alert-bar" style="margin-bottom:12px">${icon('chat')} <span><b>Agora me teste.</b> Pergunte como se fosse um cliente, sobre os assuntos dessas conversas, e veja como eu responderia. Nada é enviado para ninguém.</span></div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          ${r.perguntas.map((q, i) => `<button class="btn btn-sm" data-ask="${i}">${icon('chat')} ${esc(q)}</button>`).join('')}
          <button class="btn btn-sm btn-primary" data-ask="">${icon('edit')} Fazer outra pergunta</button>
        </div>
        ${r.duvidas?.length || r.objecoes?.length ? `<div class="ai-job" style="margin-top:14px">${icon('question')} <span>Separei <b>${r.duvidas?.length || 0} dúvidas</b> e <b>${r.objecoes?.length || 0} objeções</b> dos clientes, com quantas vezes apareceram e como responder. Ficam também no Ao vivo e na montagem de fluxo.</span>
          <button class="btn btn-sm" data-report style="margin-left:auto">${icon('sparkle')} Ver relatório</button></div>` : ''}
        ${r.flow ? `<div class="ai-job ok" style="margin-top:14px">${icon('flow')} <span>${r.flow.created ? 'Criei' : 'Este número já tem'} o fluxo <b>${esc(r.flow.name)}</b> na Automação, com base no que aprendi. Ele está desligado: confira e ative quando quiser.</span>
          <a class="btn btn-sm" href="/app/automacoes/${r.flow.id}" data-link style="margin-left:auto">${icon('flow')} Abrir fluxo</a></div>` : ''}
      </div>`;
    }

    function testModal(question = '') {
      const m = modal({
        title: 'Testar a IA',
        wide: true,
        body: `<div class="field"><label>Mensagem do cliente</label><textarea class="input" name="text" rows="3" style="min-height:76px" placeholder="Ex.: quanto custa o bronzeamento a jato?">${esc(question)}</textarea>
          <div class="hint">Usa o que ela aprendeu. Nada é enviado para ninguém.${data.unlimited ? '' : ` Cada pergunta usa ${fmt(data.reply_cost)} ${data.reply_cost === 1 ? 'crédito' : 'créditos'}.`}</div></div><div id="testOut"></div>`,
        confirm: 'Perguntar',
        onConfirm: async (f) => {
          const out = f.closest('.modal').querySelector('#testOut');
          out.innerHTML = '<div class="loading">Pensando…</div>';
          try {
            const r = await api(`/ai/brains/${cid}/test`, { method: 'POST', body: { text: f.text.value } });
            const label = { responder: 'Responderia', perguntar_atendente: 'Perguntaria para a equipe', transferir: 'Passaria para um atendente' }[r.acao] || r.acao;
            out.innerHTML = `<div class="ai-test"><div class="muted small">${esc(label)}</div><div class="bubble">${esc(r.resposta).replace(/\*([^*\n]+)\*/g, '<b>$1</b>').replace(/\n/g, '<br>')}</div>
              ${r.enviar_localizacao ? `<div class="muted small" style="margin-top:8px">${icon('pin')} E enviaria a localização do estabelecimento.</div>` : ''}${r.duvida ? `<div class="muted small" style="margin-top:8px">Dúvida para a equipe: <b>${esc(r.duvida)}</b></div>` : ''}</div>`;
          } catch (err) {
            out.innerHTML = '';
            throw err;
          }
          return 'keep'; // mantém aberto para testar outras perguntas
        },
      });
      return m;
    }

    function renderBrain() {
      const locked = !data.unlimited && !data.credits;
      if (!data.brains.length) {
        $('#body').innerHTML = `<div class="card"><div class="empty"><div><div class="icon-wrap">${icon('whatsapp')}</div>
          <h3>Conecte um número primeiro</h3><div class="small">A IA aprende com as conversas de cada número de WhatsApp.</div>
          <a class="btn btn-primary" href="/app/configuracoes/conexoes" data-link style="margin-top:12px">${icon('wifi')} Conexões</a></div></div></div>`;
        return;
      }
      if (!brain()) cid = data.brains[0].connection_id;
      const b = brain();
      const upHead = `<h2 class="ai-up-head">${icon('sparkle')} Atendente IA Zayed</h2>`;
      // Nunca ativou o Zayed: mostra o número e a oferta.
      if (locked && !data.brains.some((x) => x.learned_msgs || x.knowledge.trim())) {
        $('#body').innerHTML = freeHtml(b) + upHead + offerHtml();
        bindBuy();
        return bindTop(b);
      }
      const busy = b.job && ['import', 'learn', 'report', 'stopping'].includes(b.job.step);
      const warn = !data.configured
        ? `<div class="alert-bar" style="margin-bottom:16px">${icon('alert')} A IA ainda não foi ativada na plataforma. ${auth.user?.is_super ? 'Coloque a chave da Anthropic em Administração › Ajustes.' : 'Fale com o suporte do Zayed AI.'}</div>`
        : !data.allowed ? `<div class="alert-bar" style="margin-bottom:16px">${icon('lock')} Seu plano não inclui o Atendente com IA. <a href="/app/configuracoes/assinatura" data-link>Ver planos</a></div>` : '';
      const balance = data.unlimited ? '' : locked ? offerHtml() : `
        <div class="card ai-balance" style="padding:14px 18px;margin-bottom:16px">
          ${icon('sparkle')}<span>Créditos da IA: <b>${fmt(data.credits)}</b> ${data.credits === 1 ? 'resposta' : 'respostas'}</span>
          <button class="btn btn-sm" id="more" style="margin-left:auto">${icon('plus')} Comprar mais</button>
          <div id="morePacks" hidden style="flex-basis:100%;margin-top:12px">${packsHtml()}</div>
        </div>`;
      // Teste grátis: avisa que a leitura do histórico é limitada.
      const trialBar = data.trial ? `<div class="alert-bar" style="margin-bottom:16px">${icon('sparkle')} <span><b>Teste grátis do Atendente IA.</b> No teste, a IA lê só as <b>${convs(data.trial_chats)} mais recentes</b> (somando todos os números) e conta o que aprendeu. Depois é só fazer perguntas sobre essas conversas para ver como ela responde. ${data.trial_left ? (data.trial_left < data.trial_chats ? `Ainda pode ler ${convs(data.trial_left)}.` : '') : 'Essa leitura já foi usada.'} Comprando um pacote, ela lê todo o histórico e continua aprendendo sozinha todos os dias.</span></div>` : '';
      $('#body').innerHTML = `
        ${freeHtml(b)}
        ${upHead}
        ${warn}
        ${trialBar}
        ${balance}
        <div class="card" style="padding:18px;margin-bottom:16px">
          <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">
            <label class="toggle-row" style="margin:0 0 0 auto;border:0;padding:0;gap:10px"><span><b>O Atendente IA Zayed atende este número</b></span>
              <span class="switch"><input type="checkbox" id="enabled" ${b.enabled && !locked ? 'checked' : ''} ${locked ? 'disabled' : ''} /><span></span></span></label>
          </div>
          <div class="field" style="margin:14px 0 0"><label>Seu celular principal com WhatsApp <span style="color:#ef4444">*</span></label>
            <input class="input" id="notify" inputmode="tel" maxlength="20" placeholder="ex.: 5571999999999" value="${esc(b.notify_phone)}" style="max-width:260px" />
            ${(b.notify_phone || '').length < 12 ? `<div class="notice" style="margin-top:8px">${icon('alert')}<span><b>Obrigatório para ligar a IA.</b> Quando ela não souber responder, pergunta direto neste WhatsApp. Você responde por lá (texto, foto, documento ou áudio), a resposta vai para o cliente e a IA aprende.</span></div>` : '<div class="hint">A IA acha este WhatsApp, salva como Administrador e se apresenta por lá. Quando ela não souber responder, pergunta direto nele, pelo próprio número da conversa. É só responder por lá (texto, foto, documento ou áudio): a resposta vai para o cliente e a IA aprende.</div>'}</div>
          <div class="field" style="margin:14px 0 0"><label for="aiName">Nome da IA para os seus clientes</label>
            <input class="input" id="aiName" maxlength="40" placeholder="ex.: Ana" value="${esc(b.ai_name)}" style="max-width:260px" />
            <div class="hint">É como ela se apresenta (ex.: "Me chamo Ana"). Em branco, ela diz só que é do atendimento de ${esc(b.business)}.</div></div>
          <div class="field" style="margin:14px 0 0"><label for="signTitle">Quando a IA responde, o cliente vê</label>
            <select class="input" id="signTitle" style="max-width:360px">
              ${['Consultor', 'Consultora', 'Atendente'].map((t) => `<option value="${t}" ${b.sign_title === t ? 'selected' : ''}>${t} ${esc(b.business)}</option>`).join('')}
              <option value="" ${b.sign_title ? '' : 'selected'}>Sem assinatura</option>
            </select>
            <div class="hint">Aparece em negrito em cima das mensagens de texto da IA. O nome da empresa e o nome do consultor que aparece quando uma pessoa assume a conversa ficam em <a href="/app/configuracoes/perfil" data-link>Configurações › Perfil</a>.</div></div>
          ${(data.voices || []).length ? `<div class="voice-cfg">
            <div class="field" style="margin:0"><label>Como a IA responde</label>
              <select class="input" id="voiceMode">
                <option value="auto" ${!['ratio', 'text', 'voice'].includes(b.voice_mode) ? 'selected' : ''}>Texto e voz: a Zayed decide</option>
                <option value="ratio" ${b.voice_mode === 'ratio' ? 'selected' : ''}>Texto e voz: 3 de cada 10 em áudio</option>
                <option value="text" ${b.voice_mode === 'text' ? 'selected' : ''}>Somente texto</option>
                <option value="voice" ${b.voice_mode === 'voice' ? 'selected' : ''}>Somente voz</option>
              </select></div>
            <div class="field" style="margin:0" ${b.voice_mode === 'text' ? 'hidden' : ''}><label>Voz das respostas em áudio</label>
              <select class="input" id="voice">
                ${data.voices.map((v) => `<option value="${v.id}" ${v.id === b.voice_id ? 'selected' : ''}>${esc(v.name)}</option>`).join('')}
              </select></div>
          </div>
          <div class="hint">${{
            ratio: 'De cada 10 respostas da IA para um cliente, 3 vão em áudio nesta voz e o resto em texto. Respostas longas (tabelas, listas) vão sempre em texto. Usa tokens de voz.',
            text: 'A IA responde tudo em texto. Ela continua entendendo os áudios que os clientes mandam.',
            voice: 'A IA responde tudo em áudio nesta voz. Só respostas longas (tabelas, listas) vão em texto. Usa tokens de voz.',
          }[b.voice_mode] || 'Quando o cliente manda áudio, a IA escuta e responde em áudio nesta voz, intercalando com texto para a conversa ficar natural. Respostas longas (tabelas, listas) vão sempre em texto. Usa tokens de voz.'}</div>`
            : `<div class="hint" style="margin-top:14px">${icon('mic')} Clone uma voz em <a href="/app/configuracoes/vozes" data-link>Agentes de voz</a> e a IA passa a responder também em áudio com ela.</div>`}
          ${gcalBlock(b)}
          ${gcontactsBlock()}
          ${placeBlock(b)}
          <p class="muted small" style="margin:12px 0 0">${b.wa_ai ? 'Ligar aqui desmarca "Outra IA ou atendente responde neste número". ' : ''}Com a IA ligada, ela responde as mensagens deste número. Fluxos continuam disparando pelas palavras-chave, e quando alguém da equipe responde ou assume a conversa, a IA fica quieta.</p>
        </div>

        <div class="card" style="padding:18px;margin-bottom:16px">
          <div style="display:flex;gap:12px;align-items:flex-start;flex-wrap:wrap">
            <div style="flex:1;min-width:240px">
              <h3 style="margin:0 0 4px">1. Aprender com as conversas</h3>
              <div class="muted small">${b.learned_msgs ? `Já leu ${msgs(b.learned_msgs)}${b.learned_at ? ` · última vez ${timeLabel(b.learned_at)}` : ''}.` : 'Ainda não leu nenhuma conversa deste número.'}
                ${b.pending ? ` ${b.pending === 1 ? '1 mensagem nova' : `${fmt(b.pending)} mensagens novas`} para ler.` : ''}
                ${b.kind === 'cloud' ? ' Números da API oficial não liberam conversas antigas: ela aprende com as que chegarem.' : ` Na primeira vez ela também importa as conversas antigas do celular.${data.learn_max && !data.trial ? ` Ela lê as ${fmt(data.learn_max)} mensagens mais recentes; as mais antigas ficam de fora.` : ''}`}
                ${data.trial ? `No teste grátis ela lê só as ${convs(data.trial_chats)} mais recentes, leva poucos minutos.` : 'Depois, ela lê as conversas novas sozinha uma vez por dia.'}
                Ao terminar, ela conta o que aprendeu e já cria um fluxo de boas-vindas na Automação.</div>
              ${data.unlimited ? '' : `<div class="muted small" style="margin-top:4px">Usa ${fmt(data.learn_cost)} ${data.learn_cost === 1 ? 'crédito' : 'créditos'} a cada 100 mensagens lidas e ${fmt(data.reply_cost)} por resposta.</div>`}
            </div>
            <button class="btn btn-primary" id="learn" ${busy || !data.configured || locked || (data.trial && !data.trial_left) ? 'disabled' : ''}>${icon('sparkle')} ${b.learned_msgs ? 'Aprender de novo' : 'Aprender com as conversas'}</button>
          </div>
          <div id="job">${jobLine(b.job)}</div>
        </div>
        ${reportHtml(b)}

        <div class="card" style="padding:18px;margin-bottom:16px">
          <h3 style="margin:0 0 4px">2. O que ela sabe sobre o seu negócio</h3>
          <div class="muted small" style="margin-bottom:10px">Confira e corrija. Pode escrever o que quiser aqui: preços, produtos, regras. É isso que a IA usa para responder.</div>
          <div class="owner-audio">
            <div class="owner-audio-text"><b>${icon('mic')} Conte sobre o seu negócio num áudio</b>
              <div class="muted small">Fale à vontade, como se explicasse para um funcionário novo: a empresa, os produtos e preços, formas de pagamento e como você recebe, prazos e entrega, garantia e trocas, e o jeito de atender. A IA ouve, organiza e junta ao que ela já sabe. Até 10 minutos.</div></div>
            <div class="owner-audio-btns">
              <button type="button" class="btn btn-primary" id="oaRec" ${!data.configured || locked ? 'disabled' : ''}>${icon('mic')} Gravar áudio</button>
              <label class="btn ${!data.configured || locked ? 'disabled' : ''}">${icon('upload')} Enviar arquivo<input type="file" id="oaFile" accept="audio/*" hidden ${!data.configured || locked ? 'disabled' : ''} /></label>
            </div>
            <div id="oaStatus" class="small" role="status" aria-live="polite"></div>
          </div>
          <textarea class="input" id="knowledge" rows="16" style="min-height:340px;resize:vertical" maxlength="40000" placeholder="Depois de aprender, o conhecimento aparece aqui. Você também pode escrever à mão.">${esc(b.knowledge)}</textarea>
          <div class="field" style="margin-top:14px"><label>Orientações para a IA (opcional)</label>
            <textarea class="input" id="instructions" rows="3" style="min-height:76px;resize:vertical" maxlength="4000" placeholder="Ex.: sempre ofereça o kit completo; não dê desconto; chame o cliente pelo nome.">${esc(b.instructions)}</textarea></div>
          
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn btn-primary" id="save">${icon('save')} Salvar</button>
            <button class="btn" id="test" ${!data.configured || locked ? 'disabled' : ''}>${icon('chat')} Testar uma pergunta</button>
            <button class="btn" id="flow" ${!data.configured || locked || !b.knowledge.trim() ? 'disabled' : ''}>${icon('flow')} Gerar fluxo de boas-vindas</button>
          </div>
        </div>`;

      bindBuy();
      bindTop(b);
      if ($('#more')) $('#more').onclick = () => ($('#morePacks').hidden = !$('#morePacks').hidden);
      ['#knowledge', '#instructions', '#notify'].forEach((s) => ($(s).oninput = () => (dirty = true)));
      $('#enabled').onchange = async (e) => {
        try {
          Object.assign(b, await api(`/ai/brains/${cid}`, { method: 'PUT', body: { enabled: e.target.checked, notify_phone: $('#notify').value } }));
          toast(b.greeted ? 'Achei o seu WhatsApp e mandei uma mensagem de apresentação. A IA já está atendendo este número.' : b.enabled ? 'A IA passou a atender este número.' : 'A IA parou de atender este número.');
          render();
        } catch (err) {
          e.target.checked = !e.target.checked;
          toast(err.message, 'error');
        }
      };
      const saveVoice = (body, msg) => async () => {
        try {
          Object.assign(b, await api(`/ai/brains/${cid}`, { method: 'PUT', body }));
          toast(msg());
          render();
        } catch (err) {
          toast(err.message, 'error');
          render();
        }
      };
      bindGcal(b, saveVoice);
      bindGcontacts();
      $('#aiName').onchange = (e) => saveVoice({ ai_name: e.target.value }, () => (b.ai_name ? `Pronto: a IA se apresenta como ${b.ai_name}.` : 'Pronto: a IA se apresenta só como atendimento da empresa.'))();
      $('#signTitle').onchange = (e) => saveVoice({ sign_title: e.target.value }, () => (b.sign_title ? `Pronto: a IA assina como ${b.sign_title} ${b.business}.` : 'Pronto: as respostas da IA vão sem assinatura.'))();
      bindPlace(b);
      if ($('#voice')) {
        $('#voice').onchange = (e) => saveVoice({ voice_id: e.target.value }, () => 'Pronto: as respostas em áudio vão nesta voz.')();
        $('#voiceMode').onchange = (e) => saveVoice({ voice_mode: e.target.value }, () => ({ ratio: 'Pronto: 3 de cada 10 respostas vão em áudio.', text: 'Pronto: a IA responde somente em texto.', voice: 'Pronto: a IA responde somente em áudio.' }[b.voice_mode] || 'Pronto: a Zayed decide quando responder em áudio.'))();
      }
      $('#save').onclick = async () => {
        try {
          Object.assign(b, await api(`/ai/brains/${cid}`, { method: 'PUT', body: { knowledge: $('#knowledge').value, instructions: $('#instructions').value, notify_phone: $('#notify').value } }));
          dirty = false;
          toast(b.greeted ? 'Salvo. Achei o seu WhatsApp e mandei uma mensagem de apresentação: é por lá que a IA vai tirar as dúvidas.' : 'Salvo.');
          render();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
      $('#learn').onclick = async () => {
        if (dirty) return toast('Salve o conhecimento antes de aprender de novo.', 'error');
        try {
          await api(`/ai/brains/${cid}/learn`, { method: 'POST', body: {} });
          b.job = { step: b.kind === 'cloud' ? 'learn' : 'import', done: 0, total: 0 };
          render();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
      bindOwnerAudio(b);
      $('#test').onclick = () => testModal();
      root.querySelectorAll('[data-report]').forEach((btn) => (btn.onclick = () => openAiReport(cid)));
      root.querySelectorAll('[data-ask]').forEach((btn) => (btn.onclick = () => testModal(btn.dataset.ask === '' ? '' : b.report.perguntas[Number(btn.dataset.ask)])));
      $('#flow').onclick = async () => {
        const btn = $('#flow');
        btn.disabled = true;
        btn.innerHTML = `${icon('hourglass')} Montando…`;
        try {
          const f = await api(`/ai/brains/${cid}/flow`, { method: 'POST', body: {} });
          toast(`Fluxo "${f.name}" criado como rascunho. Confira e ative em Automações.`);
          ctx.navigate(`/app/automacoes/${f.id}`);
        } catch (err) {
          toast(err.message, 'error');
          btn.disabled = false;
          btn.innerHTML = `${icon('flow')} Gerar fluxo de boas-vindas`;
        }
      };
    }

    function renderQuestions() {
      const open = questions.filter((q) => q.status === 'open');
      if (!open.length) {
        $('#body').innerHTML = `<div class="card"><div class="empty"><div><div class="icon-wrap">${icon('check')}</div>
          <h3>Nenhuma dúvida pendente</h3><div class="small">Quando a IA não souber responder um cliente, a pergunta aparece aqui. A sua resposta vai para o cliente e fica guardada no conhecimento.</div></div></div></div>`;
        return;
      }
      $('#body').innerHTML = open.map((q) => `
        <div class="card ai-q" data-id="${q.id}" style="padding:16px;margin-bottom:12px">
          <div class="muted small">${q.contact ? `<a href="/app/conversas/${q.contact.id}" data-link>${esc(contactName(q.contact))}</a> · ` : ''}${timeLabel(q.created_at)}</div>
          ${q.client_text ? `<div class="small" style="margin:6px 0">Cliente: “${esc(q.client_text)}”</div>` : ''}
          <div style="margin:6px 0 10px"><b>${esc(q.question)}</b></div>
          <textarea class="input" rows="2" style="min-height:64px;resize:vertical" placeholder="Sua resposta (a IA repassa ao cliente e aprende)"></textarea>
          <div style="display:flex;gap:8px;margin-top:8px">
            <button class="btn btn-primary btn-sm" data-answer>${icon('send')} Responder</button>
            <button class="btn btn-ghost btn-sm" data-dismiss>Descartar</button>
          </div>
        </div>`).join('');
      root.querySelectorAll('.ai-q').forEach((el) => {
        const id = el.dataset.id;
        el.querySelector('[data-answer]').onclick = async (e) => {
          const answer = el.querySelector('textarea').value.trim();
          if (!answer) return toast('Escreva a resposta.', 'error');
          e.target.disabled = true;
          try {
            await api(`/ai/questions/${id}/answer`, { method: 'POST', body: { answer } });
            toast('Respondido. A IA avisou o cliente e guardou a informação.');
            await loadQuestions();
          } catch (err) {
            e.target.disabled = false;
            toast(err.message, 'error');
          }
        };
        el.querySelector('[data-dismiss]').onclick = async () => {
          try {
            await api(`/ai/questions/${id}/dismiss`, { method: 'POST', body: {} });
            await loadQuestions();
          } catch (err) {
            toast(err.message, 'error');
          }
        };
      });
    }

    // ---------- o dono conta sobre o negócio num áudio ----------
    let oaTimer = null;
    let oaRec = null;
    const oaSay = (html, cls = 'muted') => { const s = $('#oaStatus'); if (s) { s.className = `small ${cls}`; s.innerHTML = html; } };
    const oaBusy = (on) => ['#oaRec', '#oaFile'].forEach((s) => $(s) && ($(s).disabled = on));
    // busy: acabou de enviar. Sem isso, só avisa o fim se viu o áudio sendo aprendido (abrir a tela não repete o aviso).
    function oaPoll(id, busy = false) {
      clearInterval(oaTimer);
      let seen = busy;
      const tick = async () => {
        let j;
        try { j = await api(`/ai/brains/${id}/owner-audio`); } catch { return; }
        if (id !== cid) return clearInterval(oaTimer);
        if (['transcribing', 'learning'].includes(j.state)) seen = true;
        if (j.state === 'transcribing') { oaBusy(true); oaSay(`${icon('hourglass')} Ouvindo o seu áudio… (se o motor de voz estava parado, leva até 2 minutos)`); }
        else if (j.state === 'learning') { oaBusy(true); oaSay(`${icon('sparkle')} Organizando o que você falou no conhecimento da IA…`); }
        else {
          clearInterval(oaTimer);
          oaBusy(false);
          if (!seen) return;
          if (j.state === 'done') { toast('Pronto! A IA aprendeu com o seu áudio. Confira o conhecimento abaixo.'); await loadBrains(); render(); }
          else if (j.state === 'error') oaSay(esc(j.error || 'Não consegui aprender com o áudio.'), 'error-text');
        }
      };
      tick();
      oaTimer = setInterval(tick, 3000);
    }
    async function oaSend(file) {
      if (!file) return;
      if (!/^audio\//.test(file.type)) return toast('Escolha um arquivo de áudio.', 'error');
      if (file.size > 25 * 1024 * 1024) return toast('O áudio pode ter no máximo 25 MB.', 'error');
      oaBusy(true);
      try {
        // A IA reescreve o conhecimento salvo: guarda antes o que a pessoa editou na caixa.
        if (dirty) { await api(`/ai/brains/${cid}`, { method: 'PUT', body: { knowledge: $('#knowledge').value, instructions: $('#instructions').value } }); dirty = false; }
        oaSay(`${icon('upload')} Enviando o áudio…`);
        const r = await fetch(apiUrl(`/api/media?hidden=1&name=${encodeURIComponent(file.name || 'audio')}`), { method: 'POST', headers: { Authorization: `Bearer ${auth.token}`, 'Content-Type': file.type }, body: file });
        const m = await r.json();
        if (!r.ok) throw new Error(m.error || 'Falha ao enviar o áudio.');
        await api(`/ai/brains/${cid}/owner-audio`, { method: 'POST', body: { media_id: m.id } });
        oaPoll(cid, true);
      } catch (err) {
        oaBusy(false);
        oaSay(esc(err.message), 'error-text');
      }
    }
    function oaStop() {
      if (!oaRec) return;
      clearInterval(oaRec.timer);
      oaRec.recorder.stop();
    }
    function bindOwnerAudio() {
      if (!$('#oaRec')) return;
      $('#oaFile').onchange = (e) => { oaSend(e.target.files[0]); e.target.value = ''; };
      $('#oaRec').onclick = async () => {
        if (oaRec) return oaStop();
        if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') return toast('Este navegador não grava áudio. Use "Enviar arquivo".', 'error');
        let stream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        } catch {
          return toast('Sem acesso ao microfone. Clique no cadeado ao lado do endereço do site, libere o microfone e tente de novo.', 'error');
        }
        const type = ['audio/ogg;codecs=opus', 'audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((t) => MediaRecorder.isTypeSupported(t));
        const recorder = new MediaRecorder(stream, type ? { mimeType: type } : {});
        const chunks = [];
        recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
        recorder.onstop = () => {
          stream.getTracks().forEach((t) => t.stop());
          const secs = (Date.now() - oaRec.started) / 1000;
          oaRec = null;
          if ($('#oaRec')) { $('#oaRec').classList.remove('btn-danger'); $('#oaRec').innerHTML = `${icon('mic')} Gravar áudio`; }
          if (secs < 5) return toast('Fale pelo menos alguns segundos.', 'error');
          const mime = (recorder.mimeType || 'audio/webm').split(';')[0];
          const ext = { 'audio/ogg': 'ogg', 'audio/mp4': 'm4a' }[mime] || 'webm';
          oaSend(new File(chunks, `sobre-o-negocio.${ext}`, { type: mime }));
        };
        recorder.start(250);
        const label = () => { const s = Math.floor((Date.now() - oaRec.started) / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
        oaRec = { recorder, started: Date.now(), timer: setInterval(() => {
          if ($('#oaRec')) $('#oaRec').innerHTML = `${icon('stop')} Parar e enviar (${label()} de 10:00)`;
          if (Date.now() - oaRec.started >= 600000) oaStop(); // até 10 minutos
        }, 250) };
        $('#oaRec').classList.add('btn-danger');
        $('#oaRec').innerHTML = `${icon('stop')} Parar e enviar (0:00 de 10:00)`;
      };
      oaPoll(cid); // continua mostrando se já havia um áudio sendo aprendido
    }

    function render() {
      paintTabs();
      if (tab === 'questions') return renderQuestions();
      if (data) renderBrain();
    }

    // ---------- localização do estabelecimento ----------
    const mapUrl = (p) => p.url || `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(p.lat != null ? `${p.lat},${p.lng}` : p.address)}`;
    function placeBlock(b) {
      const p = b.place;
      const status = !p ? 'Cadastre onde fica o seu estabelecimento. Quando um cliente pedir a localização, a Zayed envia na hora.'
        : p.lat != null ? 'Quando um cliente pedir a localização, a Zayed envia o ponto no mapa. Clique em Ver no mapa e confira se está no lugar certo.'
          : 'Quando um cliente pedir a localização, a Zayed envia o endereço com o link do mapa. Para enviar o ponto no mapa, use "Estou no local agora" quando estiver no estabelecimento.';
      return `<div class="gcal-cfg" id="placeBox">
        <div class="gcal-head">${icon('pin')} <b>Localização do estabelecimento</b>${p ? `<a class="btn btn-sm btn-ghost" style="margin-left:auto" href="${esc(mapUrl(p))}" target="_blank" rel="noopener">${icon('external')} Ver no mapa</a>` : ''}</div>
        <div class="hint">${status}</div>
        <div class="voice-cfg">
          <div class="field" style="margin:0"><label for="placeName">Nome do local</label><input class="input" id="placeName" maxlength="100" placeholder="ex.: Loja Centro" value="${esc(p?.name || '')}" /></div>
          <div class="field" style="margin:0"><label for="placeAddr">Endereço completo</label><input class="input" id="placeAddr" maxlength="300" autocomplete="street-address" placeholder="Rua, número, bairro, cidade" value="${esc(p?.address || '')}" /></div>
          <div class="field" style="margin:0"><label for="placePoint">Link do Google Maps (opcional)</label><input class="input" id="placePoint" maxlength="2000" placeholder="Cole o link do local" value="${esc(p ? p.url || (p.lat != null ? `${p.lat}, ${p.lng}` : '') : '')}" /></div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">
          <button class="btn btn-primary" type="button" id="placeSave">${icon('save')} Salvar localização</button>
          <button class="btn" type="button" id="placeHere">${icon('pin')} Estou no local agora</button>
          ${p ? '<button class="btn btn-ghost" type="button" id="placeOff">Remover</button>' : ''}
        </div></div>`;
    }
    function bindPlace(b) {
      const save = async (btn, place, msg) => {
        btn.disabled = true;
        try {
          b.place = (await api(`/ai/brains/${b.connection_id}`, { method: 'PUT', body: { place } })).place;
          toast(msg);
          // Redesenha só este bloco: o que a pessoa está escrevendo no resto da tela fica.
          if (b.connection_id !== cid || !$('#placeBox')) return;
          $('#placeBox').outerHTML = placeBlock(b);
          bindPlace(b);
        } catch (err) {
          btn.disabled = false;
          toast(err.message, 'error');
        }
      };
      $('#placeSave').onclick = (e) => save(e.currentTarget, { name: $('#placeName').value, address: $('#placeAddr').value, point: $('#placePoint').value }, 'Localização salva. A Zayed envia quando o cliente pedir.');
      if ($('#placeOff')) $('#placeOff').onclick = (e) => {
        if (confirm('Remover a localização? A Zayed para de enviar o mapa aos clientes deste número.')) save(e.currentTarget, null, 'Localização removida.');
      };
      $('#placeHere').onclick = (e) => {
        const btn = e.currentTarget;
        if (!navigator.geolocation) return toast('Este navegador não informa a localização. Cole o link do Google Maps.', 'error');
        btn.disabled = true;
        navigator.geolocation.getCurrentPosition(({ coords }) => {
          btn.disabled = false;
          if (!$('#placePoint')) return;
          $('#placePoint').value = `${coords.latitude.toFixed(6)}, ${coords.longitude.toFixed(6)}`;
          // Computador costuma errar por quilômetros: avisa para conferir.
          if (coords.accuracy > 100) toast(`Localização aproximada (erro de até ${coords.accuracy >= 1000 ? `${Math.round(coords.accuracy / 1000)} km` : `${Math.round(coords.accuracy)} m`}). Tente pelo celular ou cole o link do Google Maps.`, 'error');
          else toast('Ponto encontrado. Agora clique em Salvar localização.');
        }, (err) => {
          btn.disabled = false;
          toast(err.code === 1 ? 'Permita o acesso à localização no navegador e tente de novo.' : 'Não consegui achar a sua localização. Tente pelo celular ou cole o link do Google Maps.', 'error');
        }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
      };
    }

    function gcalBlock(b) {
      if (!gcal) return '';
      const head = `<div class="gcal-head">${icon('calendar')} <b>Google Agenda</b>${gcal.connected ? `<span class="muted small">· ${esc(gcal.email || 'conectada')}</span><button class="btn btn-sm btn-ghost" type="button" id="gcalOff" style="margin-left:auto">Desconectar</button>` : ''}</div>`;
      if (!gcal.connected) return `<div class="gcal-cfg">${head}<div class="hint">${gcal.lost ? `<b>⚠️ O Google encerrou a conexão com ${esc(gcal.email)} e a IA parou de consultar a agenda.</b> Conecte de novo para voltar.` : 'Conecte a agenda do negócio e a IA passa a consultar os horários livres e marcar compromissos direto na conversa.'}</div>
        <button class="btn btn-primary" type="button" id="gcalOn" style="margin-top:8px">${icon('calendar')} Conectar Google Agenda</button>
        ${gcal.ready ? '' : `<div class="hint">${auth.user?.is_super ? 'Falta cadastrar o app do Google da plataforma (uma vez só): o botão leva você para lá.' : 'A plataforma ainda está liberando a conexão com o Google. Se o botão avisar, fale com o suporte do Zayed AI.'}</div>`}</div>`;
      const mins = [15, 20, 30, 40, 45, 60, 90, 120, 180];
      if (!mins.includes(b.cal_minutes)) mins.push(b.cal_minutes);
      return `<div class="gcal-cfg">${head}
        <div class="voice-cfg">
          <label class="toggle-row" style="margin:0;border:0;padding:0;gap:10px"><span>A IA consulta e marca horários</span>
            <span class="switch"><input type="checkbox" id="calOn" ${b.cal_on ? 'checked' : ''} /><span></span></span></label>
          <div class="field" style="margin:0" ${b.cal_on ? '' : 'hidden'}><label>Duração de cada horário</label>
            <select class="input" id="calMin">${mins.sort((x, y) => x - y).map((m) => `<option value="${m}" ${m === b.cal_minutes ? 'selected' : ''}>${m < 60 ? `${m} min` : `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}min` : ''}`}</option>`).join('')}</select></div>
        </div>
        <div class="hint">${b.cal_on ? 'A IA vê só os horários ocupados (nunca o que é cada compromisso), oferece horários livres dentro do horário de funcionamento do conhecimento e, quando o cliente confirma, marca na agenda. Escreva no conhecimento os dias e horários de atendimento.' : '<b>⚠️ Desligado: a IA não consulta nem marca horários neste número.</b> Ligue a chave acima para ela usar a agenda.'}</div></div>`;
    }
    function gcontactsBlock() {
      if (!gcontacts) return '';
      const on = gcontacts.connected;
      return `<div class="gcal-cfg"><div class="gcal-head">${icon('contact')} <b>Google Contatos</b>${on ? `<span class="muted small">· ${esc(gcontacts.email || 'conectado')}</span><button class="btn btn-sm btn-ghost" type="button" id="gctOff" style="margin-left:auto">Desconectar</button>` : ''}</div>
        <div class="hint">${on ? 'Os nomes e telefones da sua conta Google vão para Contatos. Adicionou alguém no Google? Clique em Atualizar contatos.' : 'Autorize a sua conta Google e o sistema carrega os nomes e telefones da sua agenda de contatos. Ele só lê: não muda nada no Google e não manda mensagem para ninguém.'}</div>
        <button class="btn ${on ? '' : 'btn-primary'}" type="button" id="${on ? 'gctSync' : 'gctOn'}" style="margin-top:8px">${on ? `${icon('refresh')} Atualizar contatos` : `${icon('contact')} Conectar Google Contatos`}</button></div>`;
    }
    function bindGcontacts() {
      if ($('#gctOn')) $('#gctOn').onclick = googleLogin('google-contacts');
      if ($('#gctOff')) $('#gctOff').onclick = async () => {
        if (!confirm('Desconectar o Google Contatos? Os contatos já carregados continuam em Contatos.')) return;
        gcontacts = await api('/google-contacts', { method: 'DELETE' }).catch((err) => (toast(err.message, 'error'), gcontacts));
        render();
      };
      const sync = $('#gctSync');
      if (!sync) return;
      sync.onclick = async () => {
        sync.disabled = true;
        sync.innerHTML = `${icon('hourglass')} Carregando contatos…`;
        try {
          const r = await api('/google-contacts/sync', { method: 'POST', body: {} });
          toast(`${r.added === 1 ? '1 contato novo' : `${fmt(r.added)} contatos novos`}, ${fmt(r.existing + r.named)} já estavam no sistema${r.skipped ? ` e ${fmt(r.skipped)} sem DDD ficaram de fora` : ''}.`);
        } catch (err) {
          toast(err.message, 'error');
        }
        sync.disabled = false;
        sync.innerHTML = `${icon('refresh')} Atualizar contatos`;
      };
      if (importNow) { importNow = false; sync.click(); }
    }
    /** Botão Conectar da Google Agenda e do Google Contatos. */
    const googleLogin = (path) => async (e) => {
        // App do Google ainda não cadastrado: o dono da plataforma vai direto para o cadastro.
        if (!gcal?.ready) {
          if (auth.user?.is_super) return (location.href = url('/app/admin?aba=ajustes&google_setup=1'));
          return toast('A conexão com o Google ainda não foi liberada nesta plataforma. Fale com o suporte do Zayed AI.', 'error');
        }
        e.target.disabled = true;
        try {
          const { url } = await api(`/${path}/login`, { method: 'POST', body: { redirect_uri: location.origin + BASE + '/google.html', return_to: location.href } });
          location.href = url;
        } catch (err) {
          toast(err.message, 'error');
          e.target.disabled = false;
        }
    };
    function bindGcal(b, save) {
      if ($('#gcalOn')) $('#gcalOn').onclick = googleLogin('google-calendar');
      if ($('#gcalOff')) $('#gcalOff').onclick = async () => {
        if (!confirm('Desconectar a Google Agenda? A IA para de consultar e marcar horários em todos os números.')) return;
        gcal = await api('/google-calendar', { method: 'DELETE' }).catch((err) => (toast(err.message, 'error'), gcal));
        render();
      };
      if ($('#calOn')) $('#calOn').onchange = (e) => save({ cal_on: e.target.checked }, () => (b.cal_on ? 'Pronto: a IA consulta e marca horários na Google Agenda.' : 'Pronto: a IA não mexe mais na agenda deste número.'))();
      if ($('#calMin')) $('#calMin').onchange = (e) => save({ cal_minutes: Number(e.target.value) }, () => 'Pronto: duração dos horários salva.')();
    }

    async function loadBrains() {
      if (agent) return;
      const [d, bill, g, gc] = await Promise.all([api('/ai/brains'), api('/billing').catch(() => ({})), api('/google-calendar').catch(() => null), api('/google-contacts').catch(() => null)]);
      data = d;
      gcal = g;
      gcontacts = gc;
      packs = bill.ai_packs || [];
    }
    async function loadQuestions() {
      questions = await api('/ai/questions');
      render();
    }
    // Botão "Cancelar leitura" (fica dentro da barra de progresso, que é redesenhada a cada passo).
    $('#body').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-stoplearn]');
      if (!btn) return;
      btn.disabled = true;
      try {
        await api(`/ai/brains/${cid}/learn/cancel`, { method: 'POST', body: {} });
        const b = brain();
        if (b) b.job = { step: 'stopping' };
        if ($('#job')) $('#job').innerHTML = jobLine({ step: 'stopping' });
      } catch (err) {
        btn.disabled = false;
        toast(err.message, 'error');
      }
    });
    Promise.all([loadBrains(), api('/ai/questions').then((q) => (questions = q))])
      .then(render)
      .catch((err) => ($('#body').innerHTML = `<div class="card"><div class="empty small">${esc(err.message)}</div></div>`));

    return {
      destroy() {
        clearInterval(oaTimer);
        if (oaRec) { clearInterval(oaRec.timer); oaRec.recorder.onstop = null; oaRec.recorder.stop(); oaRec.recorder.stream.getTracks().forEach((t) => t.stop()); }
      },
      onEvent(name, d) {
        if (name === 'ai' && data) {
          const b = data.brains.find((x) => x.connection_id === d.connection_id);
          if (!b) return;
          b.job = d.job;
          if (['done', 'error', 'canceled'].includes(d.job?.step)) {
            // Recarrega o conhecimento novo (sem apagar o que a pessoa está digitando).
            if (dirty) return void (tab === 'brain' && b.connection_id === cid && ($('#job').innerHTML = jobLine(b.job)));
            loadBrains().then(render).catch(() => {});
          } else if (tab === 'brain' && b.connection_id === cid && $('#job')) {
            $('#job').innerHTML = jobLine(b.job);
            $('#learn').disabled = true;
          }
        }
        if (name === 'ai_question') loadQuestions().catch(() => {});
      },
    };
  },
};
