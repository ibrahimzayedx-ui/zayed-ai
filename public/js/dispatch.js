// "Disparar automação": inicia um fluxo agora para um contato, pelo WhatsApp.
import { api } from './api.js?v=202612110710';
import { esc, toast, modal, contactName } from './ui.js?v=202612110710';

export async function dispatchFlow(contact) {
  if (contact.bot_paused) return toast('O robô está pausado nesta conversa. Reative o robô ou finalize o atendimento antes de disparar.', 'error');
  let flows;
  try {
    flows = (await api('/flows')).filter((f) => f.active && !f.archived);
  } catch (e) {
    return toast(e.message, 'error');
  }
  if (!flows.length) return toast('Nenhuma automação ativa para disparar.', 'error');
  flows.sort((a, b) => (b.trigger === 'manual') - (a.trigger === 'manual') || a.name.localeCompare(b.name));
  return modal({
    title: 'Disparar automação',
    text: `Inicia o fluxo agora para ${contactName(contact)}, pelo WhatsApp.`,
    body: `<div class="field"><label>Automação</label><select class="select" name="flow">${flows
      .map((f) => `<option value="${f.id}">${esc(f.name)}${f.trigger === 'manual' ? ' (disparo manual)' : ''}</option>`)
      .join('')}</select></div>`,
    confirm: 'Disparar',
    onConfirm: async (f) => {
      await api(`/flows/${f.flow.value}/run`, { method: 'POST', body: { contact_id: contact.id } });
      toast('Automação disparada.');
    },
  });
}
