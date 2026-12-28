// node scripts/teste-ia-local.mjs — confere os motores próprios contra servidores de mentira.
import assert from 'node:assert/strict';
import http from 'node:http';
let got; let reply; let status = 200;
const srv = http.createServer(async (req, res) => {
  const parts = []; for await (const c of req) parts.push(c);
  got = { url: req.url, body: Buffer.concat(parts).toString('latin1') };
  res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(reply));
});
await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
const url = `http://127.0.0.1:${srv.address().port}`;
const { localAi, localStt, askLocal, transcribeLocal } = await import('../server/aiLocal.js');
delete process.env.OLLAMA_URL; delete process.env.WHISPER_URL;
assert.equal(localAi(), false); assert.equal(localStt(), false);
Object.assign(process.env, { OLLAMA_URL: `${url}/`, OLLAMA_MODEL: 'modelo', WHISPER_URL: url });
assert.equal(localAi(), true); assert.equal(localStt(), true);

const q = { system: 'regras', messages: [{ role: 'user', content: 'oi' }], maxTokens: 3000, schema: { type: 'object' } };
reply = { message: { content: '{"acao":"responder","resposta":"Oi!"}' }, done_reason: 'stop' };
assert.deepEqual(await askLocal(q), { out: { acao: 'responder', resposta: 'Oi!' }, usd: 0 });
const sent = JSON.parse(got.body);
assert.equal(got.url, '/api/chat'); assert.deepEqual(sent.format, q.schema);
assert.deepEqual(sent.messages.map((m) => m.role), ['system', 'user']);
reply = { message: { content: '{"acao":' }, done_reason: 'length' };
await assert.rejects(askLocal(q), { status: 422 });
await assert.rejects(askLocal({ ...q, system: 'x'.repeat(200000) }), /não cabem/);
await assert.rejects(askLocal({ ...q, messages: [{ role: 'user', content: [{ type: 'image' }] }] }), /só lê texto/);

reply = { text: ' qual o preço?\n' };
assert.equal(await transcribeLocal(Buffer.from('som'), 'audio/ogg'), 'qual o preço?');
assert.equal(got.url, '/inference'); assert.match(got.body, /name="language"\r\n\r\npt/);
status = 500; reply = {};
await assert.rejects(transcribeLocal(Buffer.from('som'), 'audio/ogg'), { status: 503 });
await assert.rejects(askLocal(q), { status: 503 });
srv.close();
console.log('ok');
