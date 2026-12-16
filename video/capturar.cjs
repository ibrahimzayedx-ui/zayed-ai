// Gera os quadros do vídeo a partir de cinema.html (cada quadro = render2(T)).
// Uso: node capturar.cjs <pasta> [quadros,separados,por,vírgula]
const puppeteer = require('../node_modules/puppeteer');
const path = require('path'); const fs = require('fs');
const out = process.argv[2]; const FPS = 30;
// tempos da narração antiga → tempos em que as animações de cinema.html foram marcadas
const NEW = [0.0,2.32,5.04,7.3,9.94,14.98,16.34,20.68,28.62,31.22,32.98,35.3,39.78,43.06,44.06,47.3,51.46,53.26,53.98,59.79,61.55,64.51,66.63];
const OLD = [0,2.62,4.72,6.94,9.46,14.46,15.98,20.30,27.98,30.98,32.72,35.08,37.60,40.88,42.0,45.10,49.82,51.52,52.32,57.68,59.0,62.32,64.6];
const warp = t => { for (let i = 0; i < NEW.length - 1; i++) if (t <= NEW[i + 1]) return OLD[i] + (t - NEW[i]) / (NEW[i + 1] - NEW[i]) * (OLD[i + 1] - OLD[i]); return OLD.at(-1); };
// narracao-v2: trecho da IA (L s) inserido em C s da narração antiga
const C = 20.65, L = 11.505, AI_AT = 20.2, DUR = 66.63 + L;
const ext = (t) => t < C ? warp(t) * AI_AT / warp(C) : t < C + L ? AI_AT + (t - C) : warp(t - L) + L;
(async () => {
  fs.mkdirSync(out, { recursive: true });
  const b = await puppeteer.launch({ headless: true, executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', args: ['--allow-file-access-from-files'] });
  const pg = await b.newPage(); await pg.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
  await pg.goto('file:///' + path.resolve(__dirname, 'cinema.html').replace(/\\/g, '/'));
  const list = process.argv[3] ? process.argv[3].split(',').map(Number) : [...Array(Math.round(DUR * FPS)).keys()];
  for (const f of list) {
    await pg.evaluate(t => window.render2(t), ext(f / FPS));
    await pg.screenshot({ path: `${out}/f${String(f).padStart(5, '0')}.jpg`, type: 'jpeg', quality: 92 });
  }
  await b.close();
})();
