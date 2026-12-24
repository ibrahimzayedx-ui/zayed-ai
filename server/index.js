import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Carrega o .env (se existir) antes de qualquer outro módulo ler process.env.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envFile = path.join(ROOT, '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
process.chdir(ROOT);

const { default: express } = await import('express');
const { authRouter } = await import('./auth.js');
const { api } = await import('./api.js');
const { restoreSessions } = await import('./whatsapp.js');
const { startScheduler } = await import('./flowEngine.js');
const { publicRouter } = await import('./api.js');
const { salesRouter, hookRouter } = await import('./salesApi.js');
const { teamRouter } = await import('./teamApi.js');
const { configRouter } = await import('./configApi.js');
const { voiceRouter } = await import('./voice.js');
const { billingRouter, billingPublic } = await import('./billing.js');
const { adminRouter } = await import('./adminApi.js');
const { metaRouter, metaPublic } = await import('./metaAds.js');
const { gcalRouter, gcalPublic } = await import('./gcal.js');
const { inHookRouter } = await import('./inHooks.js');
const { startTracking } = await import('./tracking.js');
const { cloudPublicRouter } = await import('./waCloud.js');
const { uazPublicRouter } = await import('./waUazapi.js');
const { aiRouter, startAiLearning } = await import('./ai.js');
const { startLicenseNotices } = await import('./notices.js');

const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY) app.set('trust proxy', 1); // atrás do Nginx: IP real do visitante
// Se o Nginx repassar o endereço com a pasta (ex.: /zayed-app/api/...), tira a pasta. BASE_PATH=/zayed-app no .env.
const BASE_PATH = String(process.env.BASE_PATH || '').replace(/\/+$/, '');
if (BASE_PATH) app.use((req, res, next) => {
  if (req.url === BASE_PATH || req.url.startsWith(BASE_PATH + '/') || req.url.startsWith(BASE_PATH + '?')) req.url = req.url.slice(BASE_PATH.length) || '/';
  next();
});
// Avisos da API oficial do WhatsApp: guarda o corpo original para conferir a assinatura da Meta.
app.use(express.json({ limit: '5mb', verify: (req, res, buf) => { if (req.url.includes('wacloud')) req.rawBody = buf; } }));

app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  });
  next();
});

app.use('/api/auth', authRouter);
app.use('/api/public/billing', billingPublic); // aviso de pagamento do Mercado Pago
app.use('/api/public', metaPublic); // volta do login com Facebook (Meta Ads)
app.use('/api/public', gcalPublic); // volta do login com Google (Google Agenda)
app.use('/api/public', cloudPublicRouter); // API oficial do WhatsApp (webhook da Meta)
app.use('/api/public', uazPublicRouter); // uazapi (QR code na nuvem): mensagens, leituras e quedas
app.use('/api/public', publicRouter);
app.use('/api/hooks', hookRouter); // avisos dos checkouts (sem login; o endereço tem um código secreto)
app.use('/api', teamRouter);
app.use('/api', aiRouter);
app.use('/api', configRouter);
app.use('/api', voiceRouter);
app.use('/api', billingRouter);
app.use('/api', adminRouter);
app.use('/api', metaRouter);
app.use('/api', gcalRouter);
app.use('/api', inHookRouter);
app.use('/api', salesRouter);
app.use('/api', api);
app.use('/api', (req, res) => res.status(404).json({ error: 'Rota não encontrada.' }));

const pub = path.join(ROOT, 'public');
// Arquivos pedidos a partir de uma página interna (ex.: /app/conversas/css/style.css) apontam para o arquivo certo.
app.use((req, res, next) => {
  const m = req.path.match(/^\/(?:app|convite)\/(?:.*\/)?((?:css|js|img)\/[^?]+)$/);
  if (m) req.url = '/' + m[1];
  next();
});
app.use(express.static(pub, { extensions: ['html'] }));
app.get('/', (req, res) => res.redirect('login')); // relativo: funciona também dentro de uma pasta
// Link de convite da equipe: a página lê o código da URL.
app.get(/^\/convite\/[a-f0-9]{24,64}$/, (req, res) => res.sendFile(path.join(pub, 'convite.html')));
// Rotas do painel (/app/...) são resolvidas no navegador.
app.get(/^\/app(\/.*)?$/, (req, res) => res.sendFile(path.join(pub, 'app.html')));

const PORT = Number(process.env.PORT) || 3000;
app.listen(PORT, () => {
  console.log(`Zayed AI rodando em http://localhost:${PORT}`);
  restoreSessions();
  startScheduler();
  startTracking(); // confere os rastreios dos Correios de tempos em tempos
  startAiLearning(); // a IA lê as conversas novas uma vez por dia
  startLicenseNotices(); // avisa por e-mail as contas vencidas e desconecta o WhatsApp no fim do prazo
});
