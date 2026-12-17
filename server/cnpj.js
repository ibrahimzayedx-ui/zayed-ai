// CNPJ do cliente: quando o lead manda um CNPJ na conversa, o sistema confere os dígitos e consulta a
// situação na Receita (BrasilAPI, pública e gratuita). O resultado fica nos campos do contato (cnpj,
// cnpj_situacao, cnpj_empresa) e é mostrado para a IA, que só trata o cliente como empresa/revenda verificada
// quando o CNPJ foi conferido aqui.
import { db } from './db.js';
import { getFields, setField } from './leads.js';

const FAKE = !!process.env.WA_FAKE; // testes locais: não consulta a internet

/** Dígitos verificadores do CNPJ conferem? */
export function cnpjValid(raw) {
  const d = String(raw || '').replace(/\D/g, '');
  if (d.length !== 14 || /^(\d)\1{13}$/.test(d)) return false;
  const calc = (len) => {
    const w = len === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const s = w.reduce((acc, x, i) => acc + x * Number(d[i]), 0) % 11;
    return s < 2 ? 0 : 11 - s;
  };
  return calc(12) === Number(d[12]) && calc(13) === Number(d[13]);
}

export const fmtCnpj = (d) => d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');

/** Situação na Receita: { situacao, empresa } ou null se não deu para consultar. */
async function lookup(d) {
  if (FAKE) return { situacao: 'ATIVA', empresa: 'EMPRESA TESTE LTDA' };
  try {
    const r = await fetch(`https://brasilapi.com.br/api/cnpj/v1/${d}`, { signal: AbortSignal.timeout(8000), headers: { 'User-Agent': 'zayed-ai' } });
    if (r.status === 404) return { situacao: 'NÃO ENCONTRADO', empresa: '' };
    if (!r.ok) return null;
    const j = await r.json();
    return { situacao: String(j.descricao_situacao_cadastral || '').toUpperCase() || 'DESCONHECIDA', empresa: j.razao_social || j.nome_fantasia || '' };
  } catch {
    return null;
  }
}

const CNPJ_RE = /\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g;

/** Confere o CNPJ mais recente que o cliente mandou (se ainda não conferido) e devolve o texto para a IA. */
export async function cnpjContext(userId, contactId) {
  const contact = db.prepare('SELECT * FROM contacts WHERE id = ? AND user_id = ?').get(contactId, userId);
  if (!contact) return '';
  const rows = db.prepare("SELECT body FROM messages WHERE contact_id = ? AND direction = 'in' ORDER BY id DESC LIMIT 15").all(contactId);
  let sent = null;
  for (const r of rows) {
    const m = String(r.body || '').match(CNPJ_RE);
    if (m) { sent = m.at(-1).replace(/\D/g, ''); break; }
  }
  let f = getFields(contact);
  if (sent && sent !== f.cnpj) {
    let situacao, empresa = '';
    if (!cnpjValid(sent)) situacao = 'INVÁLIDO';
    else {
      const r = await lookup(sent);
      situacao = r ? r.situacao : 'NÃO CONSULTADO';
      empresa = r?.empresa || '';
    }
    let c = setField(userId, contact, 'cnpj', sent);
    c = setField(userId, c, 'cnpj_situacao', situacao);
    setField(userId, c, 'cnpj_empresa', empresa);
    f = { ...f, cnpj: sent, cnpj_situacao: situacao, cnpj_empresa: empresa };
  }
  const rule = 'Só trate o cliente como empresa/revenda com CNPJ verificado quando aparecer aqui "VERIFICADO". Para pedir o CNPJ, peça apenas o CNPJ (não fale em verdadeiro, real, consulta ou Receita). Nunca diga ao cliente que o CNPJ é conferido.';
  const ASK_VALID = 'Responda exatamente: "Me informa por gentileza um CNPJ válido, que já dou continuidade no seu atendimento".';
  if (!f.cnpj) return `\nCNPJ DO CLIENTE: ainda não informado. ${rule}`;
  const n = fmtCnpj(f.cnpj);
  if (f.cnpj_situacao === 'ATIVA') return `\nCNPJ DO CLIENTE: ${n}, VERIFICADO na Receita (situação ATIVA${f.cnpj_empresa ? `, ${f.cnpj_empresa}` : ''}). ${rule}`;
  if (f.cnpj_situacao === 'INVÁLIDO') return `\nCNPJ DO CLIENTE: ${n} é INVÁLIDO. ${ASK_VALID} ${rule}`;
  if (f.cnpj_situacao === 'NÃO CONSULTADO') return `\nCNPJ DO CLIENTE: ${n} tem números válidos, mas a consulta à Receita falhou agora. Diga que vai confirmar o cadastro e use "perguntar_atendente". ${rule}`;
  return `\nCNPJ DO CLIENTE: ${n} NÃO está ativo na Receita (situação: ${f.cnpj_situacao}). Não é cliente de revenda verificado. ${ASK_VALID} ${rule}`;
}
