// Motores próprios (sem cobrança por mensagem): Ollama escreve as respostas e whisper.cpp transcreve os áudios.
// Ligados só pelo .env. Se falharem, o erro aparece: nunca passam para o Claude ou a ElevenLabs sem avisar.
const base = (v) => String(v || '').trim().replace(/\/+$/, '');
export const localAi = () => !!(base(process.env.OLLAMA_URL) && process.env.OLLAMA_MODEL);
export const localStt = () => !!base(process.env.WHISPER_URL);
const CTX = Number(process.env.OLLAMA_CTX) || 32768; // memória da conversa, em tokens
const fail = (status, message) => Object.assign(new Error(message), { status });

async function post(url, init, what) {
  let r;
  try {
    // O fetch do Node desiste sozinho em 300 s: corta antes, com erro claro.
    r = await fetch(url, { method: 'POST', signal: AbortSignal.timeout(280000), ...init });
    if (r.ok) return await r.json();
    console.error(`[ia local] ${what}:`, r.status, (await r.text()).slice(0, 300));
  } catch (e) {
    console.error(`[ia local] ${what}:`, e.message);
  }
  throw fail(503, `${what} não respondeu agora. Tente de novo em alguns minutos.`);
}

export async function askLocal({ system, messages, maxTokens, schema }) {
  const msgs = [{ role: 'system', content: system }, ...messages.map((m) => {
    if (typeof m.content !== 'string' && m.content.some((b) => b.type !== 'text')) throw fail(422, 'A IA própria só lê texto.');
    return { role: m.role, content: typeof m.content === 'string' ? m.content : m.content.map((b) => b.text).join('\n') };
  })];
  // shortcut: estima 3 caracteres por token; trocar pelo contador do modelo se recusar conversas que caberiam.
  // Sem isto o Ollama corta o começo (as regras e os preços) sem avisar.
  const free = CTX - Math.ceil(msgs.reduce((n, m) => n + m.content.length, 0) / 3);
  if (free < 500) throw fail(422, 'A base de conhecimento e a conversa não cabem na memória da IA própria. Aumente OLLAMA_CTX ou diminua a base.');
  const j = await post(`${base(process.env.OLLAMA_URL)}/api/chat`, {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: process.env.OLLAMA_MODEL, messages: msgs, stream: false, think: false, keep_alive: '1h',
      ...(schema ? { format: schema } : {}),
      options: { num_ctx: CTX, num_predict: Math.min(maxTokens, free), temperature: 0.3 },
    }),
  }, 'A IA própria');
  const text = String(j.message?.content || '').trim();
  if (!text || j.done_reason === 'length') throw fail(422, 'A IA devolveu uma resposta incompleta. Tente de novo.');
  if (!schema) return { out: text, usd: 0 };
  try {
    return { out: JSON.parse(text), usd: 0 };
  } catch {
    throw fail(422, 'A IA devolveu uma resposta incompleta. Tente de novo.');
  }
}

export async function transcribeLocal(buffer, mime) {
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: mime }), 'audio.ogg');
  form.append('language', 'pt');
  form.append('response_format', 'json');
  const j = await post(`${base(process.env.WHISPER_URL)}/inference`, { body: form }, 'A transcrição de áudio');
  if (typeof j.text !== 'string') throw fail(503, 'A transcrição de áudio falhou. Tente de novo.');
  return j.text.trim();
}
