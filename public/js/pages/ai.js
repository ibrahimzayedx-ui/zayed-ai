// Atendente IA: a IA aprende com as conversas de cada número, responde os clientes e pergunta à equipe quando não sabe.
import { api, auth, query } from '../api.js?v=202612151255';
import { icon, esc, toast, timeLabel, modal, contactName } from '../ui.js?v=202612151255';

const isAgent = () => auth.user?.role === 'agent';
const fmt = (n) => Number(n || 0).toLocaleString('pt-BR');
const msgs = (n) => `${fmt(n)} ${Number(n) === 1 ? 'mensagem' : 'mensagens'}`;

export default {
  mount(root, _params, ctx) {
    const agent = isAgent();
    let tab = agent || query().get('aba') === 'duvidas' ? 'questions' : 'brain';
    let data = null; // { configured, allowed, brains, reply_cost, learn_cost }
    let cid = Number(query().get('numero')) || null;
    let questions = [];
    let dirty = false;
    let packs = [];

    root.innerHTML = `
      <div class="page">
        <div class="page-head">
          <div>
            <h1>Atendente IA</h1>
            <p>Coloque uma IA para responder seus clientes. A IA do WhatsApp já vem grátis no seu plano. Se quiser mais, o Atendente IA Zayed aprende com todas as suas conversas e pergunta para a equipe quando não sabe.</p>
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
      if (j.step === 'import') return `<div class="ai-job">${icon('download')} Importando conversas antigas do WhatsApp… ${j.total ? `${j.done} de ${j.total} conversas` : ''}
        <div class="bar"><span style="width:${j.total ? Math.round((j.done / j.total) * 100) : 5}%"></span></div></div>`;
      if (j.step === 'learn') return `<div class="ai-job">${icon('sparkle')} Aprendendo… parte ${j.done + 1} de ${j.total}${j.imported ? ` · ${fmt(j.imported)} mensagens antigas importadas` : ''}
        <div class="bar"><span style="width:${Math.round(((j.done + 0.5) / j.total) * 100)}%"></span></div></div>`;
      if (j.step === 'done') return `<div class="ai-job ok">${icon('check')} <span>Pronto: leu ${msgs(j.read)}${j.imported ? ` (${fmt(j.imported)} importadas do celular)` : ''}. Confira abaixo o que ela aprendeu.</span></div>`;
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
        ${data.configured ? '' : `<div class="alert-bar" style="margin-bottom:14px">${icon('clock')} <span><b>Em fase de teste.</b> O Atendente IA está em fase de teste e ainda não pode ser comprado. Avisaremos quando estiver liberado.</span></div>`}
        ${packsHtml()}
        <div class="muted small" style="margin-top:10px">Cada resposta que a IA manda para um cliente usa 1 crédito. Aprender com as conversas usa ${fmt(data.learn_cost)} ${data.learn_cost === 1 ? 'crédito' : 'créditos'} a cada 100 mensagens lidas.</div>
      </div>`;
    }
    function bindBuy() {
      root.querySelectorAll('[data-buy]').forEach((b) => (b.onclick = () => ctx.navigate(`/app/checkout?tipo=ia&id=${b.dataset.buy}`)));
    }

    // IA grátis do WhatsApp (Business AI da Meta, no app do celular). Incluída em todos os planos.
    function freeHtml(b) {
      const cloud = b.kind === 'cloud';
      return `<div class="card ai-free" style="padding:18px;margin-bottom:16px">
        <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">
          <label class="muted small" for="conn">Número</label>
          <select class="input" id="conn" style="max-width:320px">${data.brains.map((x) => `<option value="${x.connection_id}" ${x.connection_id === b.connection_id ? 'selected' : ''}>${esc(x.name)}${x.phone ? ` · ${esc(x.phone)}` : ''}${x.enabled ? ' · IA Zayed' : x.wa_ai ? ' · IA do WhatsApp' : ''}</option>`).join('')}</select>
        </div>
        <div class="ai-free-head">
          <div class="ai-free-ico">${icon('whatsapp')}</div>
          <div style="flex:1;min-width:220px">
            <h3 style="margin:0">IA grátis do WhatsApp <span class="badge ok">Incluída no seu plano</span></h3>
            <div class="muted small" style="margin-top:4px">O próprio WhatsApp Business tem uma IA que responde seus clientes, sem custo. Ela aprende com o seu catálogo e o perfil da empresa.</div>
          </div>
          <label class="toggle-row" style="margin:0;border:0;padding:0;gap:10px"><span><b>Este número usa a IA do WhatsApp</b></span>
            <span class="switch"><input type="checkbox" id="waai" ${b.wa_ai ? 'checked' : ''} ${cloud ? 'disabled' : ''} /><span></span></span></label>
        </div>
        ${cloud ? `<div class="muted small" style="margin-top:10px">${icon('alert', 'mini')} Números da API oficial não usam o app WhatsApp Business, então a IA do WhatsApp não funciona neles.</div>` : `
        ${b.wa_ai ? `<div class="alert-bar" style="margin-top:12px">${icon('check')} <span>Marcado: o robô do Zayed AI não responde neste número, para o cliente não receber resposta dupla. O chat ao vivo, a equipe e as etiquetas continuam funcionando.</span></div>` : ''}
        <details class="ai-howto" ${b.wa_ai ? '' : 'open'}>
          <summary>Como ligar a IA no celular</summary>
          <ol>
            <li>Atualize o <b>WhatsApp Business</b> no celular deste número e deixe o app em <b>português</b>.</li>
            <li>Cadastre pelo menos <b>um produto ou serviço no Catálogo</b> (Ferramentas › Catálogo). Quanto mais completo o catálogo e o perfil da empresa, melhor ela responde.</li>
            <li>Vá em <b>Ferramentas</b> e abra a opção de <b>IA / agente de IA</b> da empresa. Siga os passos do app e escolha se ela responde sozinha ou só sugere respostas.</li>
            <li>Volte aqui e marque <b>"Este número usa a IA do WhatsApp"</b>.</li>
          </ol>
          <div class="muted small">A Meta está liberando essa IA aos poucos. Se a opção ainda não aparecer no seu app, ela deve chegar nas próximas atualizações. O nome do menu pode mudar um pouco de uma versão para outra.</div>
        </details>`}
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
        if (w.checked && b.enabled && !confirm('O Atendente IA Zayed está ligado neste número. Usar a IA do WhatsApp desliga o Atendente IA Zayed aqui. Continuar?')) return void (w.checked = false);
        try {
          Object.assign(b, await api(`/ai/whatsapp-ai/${cid}`, { method: 'PUT', body: { on: w.checked } }));
          toast(b.wa_ai ? 'Pronto: a IA do WhatsApp responde por este número e o robô do Zayed fica quieto aqui.' : 'Desmarcado: o robô do Zayed volta a responder neste número.');
          render();
        } catch (err) {
          w.checked = !w.checked;
          toast(err.message, 'error');
        }
      };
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
      const upHead = `<h2 class="ai-up-head">${icon('sparkle')} Atendente IA Zayed <span class="badge">Upgrade</span></h2>
        <p class="muted small" style="margin:-4px 0 14px">Quer mais que a IA do WhatsApp? A nossa IA lê todo o histórico de conversas, aprende como você responde, pergunta para a equipe quando não sabe e monta fluxos.</p>`;
      // Nunca ativou o Zayed: mostra a IA grátis e a oferta do upgrade.
      if (locked && !data.brains.some((x) => x.learned_msgs || x.knowledge.trim())) {
        $('#body').innerHTML = freeHtml(b) + upHead + offerHtml();
        bindBuy();
        return bindTop(b);
      }
      const busy = b.job && (b.job.step === 'import' || b.job.step === 'learn');
      const warn = !data.configured
        ? `<div class="alert-bar" style="margin-bottom:16px">${icon('alert')} A IA ainda não foi ativada na plataforma. ${auth.user?.is_super ? 'Coloque a chave da Anthropic em Administração › Ajustes.' : 'Fale com o suporte do Zayed AI.'}</div>`
        : !data.allowed ? `<div class="alert-bar" style="margin-bottom:16px">${icon('lock')} Seu plano não inclui o Atendente com IA. <a href="/app/configuracoes/assinatura" data-link>Ver planos</a></div>` : '';
      const balance = data.unlimited ? '' : locked ? offerHtml() : `
        <div class="card ai-balance" style="padding:14px 18px;margin-bottom:16px">
          ${icon('sparkle')}<span>Créditos da IA: <b>${fmt(data.credits)}</b> ${data.credits === 1 ? 'resposta' : 'respostas'}</span>
          <button class="btn btn-sm" id="more" style="margin-left:auto">${icon('plus')} Comprar mais</button>
          <div id="morePacks" hidden style="flex-basis:100%;margin-top:12px">${packsHtml()}</div>
        </div>`;
      $('#body').innerHTML = `
        ${freeHtml(b)}
        ${upHead}
        ${warn}
        ${balance}
        <div class="card" style="padding:18px;margin-bottom:16px">
          <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">
            <label class="toggle-row" style="margin:0 0 0 auto;border:0;padding:0;gap:10px"><span><b>O Atendente IA Zayed atende este número</b></span>
              <span class="switch"><input type="checkbox" id="enabled" ${b.enabled && !locked ? 'checked' : ''} ${locked ? 'disabled' : ''} /><span></span></span></label>
          </div>
          <p class="muted small" style="margin:12px 0 0">${b.wa_ai ? 'Ligar aqui desmarca a IA do WhatsApp neste número (desligue também no app do celular). ' : ''}Com a IA ligada, ela responde as mensagens deste número. Fluxos continuam disparando pelas palavras-chave, e quando alguém da equipe responde ou assume a conversa, a IA fica quieta.</p>
        </div>

        <div class="card" style="padding:18px;margin-bottom:16px">
          <div style="display:flex;gap:12px;align-items:flex-start;flex-wrap:wrap">
            <div style="flex:1;min-width:240px">
              <h3 style="margin:0 0 4px">1. Aprender com as conversas</h3>
              <div class="muted small">${b.learned_msgs ? `Já leu ${msgs(b.learned_msgs)}${b.learned_at ? ` · última vez ${timeLabel(b.learned_at)}` : ''}.` : 'Ainda não leu nenhuma conversa deste número.'}
                ${b.pending ? ` ${b.pending === 1 ? '1 mensagem nova' : `${fmt(b.pending)} mensagens novas`} para ler.` : ''}
                ${b.kind === 'cloud' ? ' Números da API oficial não liberam conversas antigas: ela aprende com as que chegarem.' : ' Na primeira vez ela também importa as conversas antigas do celular.'}
                Depois, ela lê as conversas novas sozinha uma vez por dia.</div>
              ${data.unlimited ? '' : `<div class="muted small" style="margin-top:4px">Usa ${fmt(data.learn_cost)} ${data.learn_cost === 1 ? 'crédito' : 'créditos'} a cada 100 mensagens lidas e ${fmt(data.reply_cost)} por resposta.</div>`}
            </div>
            <button class="btn btn-primary" id="learn" ${busy || !data.configured || locked ? 'disabled' : ''}>${icon('sparkle')} ${b.learned_msgs ? 'Aprender de novo' : 'Aprender com as conversas'}</button>
          </div>
          <div id="job">${jobLine(b.job)}</div>
        </div>

        <div class="card" style="padding:18px;margin-bottom:16px">
          <h3 style="margin:0 0 4px">2. O que ela sabe sobre o seu negócio</h3>
          <div class="muted small" style="margin-bottom:10px">Confira e corrija. Pode escrever o que quiser aqui: preços, produtos, regras. É isso que a IA usa para responder.</div>
          <textarea class="input" id="knowledge" rows="16" style="min-height:340px;resize:vertical" maxlength="40000" placeholder="Depois de aprender, o conhecimento aparece aqui. Você também pode escrever à mão.">${esc(b.knowledge)}</textarea>
          <div class="field" style="margin-top:14px"><label>Orientações para a IA (opcional)</label>
            <textarea class="input" id="instructions" rows="3" style="min-height:76px;resize:vertical" maxlength="4000" placeholder="Ex.: sempre ofereça o kit completo; não dê desconto; chame o cliente pelo nome.">${esc(b.instructions)}</textarea></div>
          <div class="field"><label>Avisar dúvidas no WhatsApp (opcional)</label>
            <input class="input" id="notify" inputmode="tel" maxlength="20" placeholder="ex.: 5571999999999" value="${esc(b.notify_phone)}" style="max-width:260px" />
            <div class="hint">Quando a IA não souber responder, ela manda a dúvida para este número. A dúvida também aparece na aba Dúvidas.</div></div>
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
          Object.assign(b, await api(`/ai/brains/${cid}`, { method: 'PUT', body: { enabled: e.target.checked } }));
          toast(b.enabled ? 'A IA passou a atender este número.' : 'A IA parou de atender este número.');
          render();
        } catch (err) {
          e.target.checked = !e.target.checked;
          toast(err.message, 'error');
        }
      };
      $('#save').onclick = async () => {
        try {
          Object.assign(b, await api(`/ai/brains/${cid}`, { method: 'PUT', body: { knowledge: $('#knowledge').value, instructions: $('#instructions').value, notify_phone: $('#notify').value } }));
          dirty = false;
          toast('Salvo.');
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
      $('#test').onclick = () =>
        modal({
          title: 'Testar a IA',
          wide: true,
          body: `<div class="field"><label>Mensagem do cliente</label><textarea class="input" name="text" rows="3" style="min-height:76px" placeholder="Ex.: quanto custa o bronzeamento a jato?"></textarea>
            <div class="hint">Usa o conhecimento salvo. Nada é enviado para ninguém.</div></div><div id="testOut"></div>`,
          confirm: 'Perguntar',
          onConfirm: async (f) => {
            const out = f.closest('.modal').querySelector('#testOut');
            out.innerHTML = '<div class="loading">Pensando…</div>';
            const r = await api(`/ai/brains/${cid}/test`, { method: 'POST', body: { text: f.text.value } });
            const label = { responder: 'Responderia', perguntar_atendente: 'Perguntaria para a equipe', transferir: 'Passaria para um atendente' }[r.acao] || r.acao;
            out.innerHTML = `<div class="ai-test"><div class="muted small">${esc(label)}</div><div class="bubble">${esc(r.resposta).replace(/\*([^*\n]+)\*/g, '<b>$1</b>').replace(/\n/g, '<br>')}</div>
              ${r.duvida ? `<div class="muted small" style="margin-top:8px">Dúvida para a equipe: <b>${esc(r.duvida)}</b></div>` : ''}</div>`;
            return 'keep'; // mantém aberto para testar outras perguntas
          },
        });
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

    function render() {
      paintTabs();
      if (tab === 'questions') return renderQuestions();
      if (data) renderBrain();
    }

    async function loadBrains() {
      if (agent) return;
      const [d, bill] = await Promise.all([api('/ai/brains'), api('/billing').catch(() => ({}))]);
      data = d;
      packs = bill.ai_packs || [];
    }
    async function loadQuestions() {
      questions = await api('/ai/questions');
      render();
    }
    Promise.all([loadBrains(), api('/ai/questions').then((q) => (questions = q))])
      .then(render)
      .catch((err) => ($('#body').innerHTML = `<div class="card"><div class="empty small">${esc(err.message)}</div></div>`));

    return {
      onEvent(name, d) {
        if (name === 'ai' && data) {
          const b = data.brains.find((x) => x.connection_id === d.connection_id);
          if (!b) return;
          b.job = d.job;
          if (d.job?.step === 'done' || d.job?.step === 'error') {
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
