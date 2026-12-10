// Eventos em tempo real para o painel (Server-Sent Events), separados por usuário.
const listeners = new Map(); // userId -> Set<res>

export function subscribe(userId, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 3000\n\n');

  if (!listeners.has(userId)) listeners.set(userId, new Set());
  listeners.get(userId).add(res);

  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  res.on('close', () => {
    clearInterval(ping);
    listeners.get(userId)?.delete(res);
  });
}

const taps = []; // quem mais quer saber dos eventos (ex.: webhooks de saída)
export function onPublish(fn) {
  taps.push(fn);
}

export function publish(userId, event, data) {
  for (const fn of taps) {
    try {
      fn(userId, event, data);
    } catch (err) {
      console.error('[eventos]', err.message);
    }
  }
  const set = listeners.get(userId);
  if (!set) return;
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of set) res.write(payload);
}
