// Gera os quadros do vídeo a partir de cinema.html (cada quadro = render(t)).
const puppeteer = require('../node_modules/puppeteer');
const path = require('path'); const fs = require('fs');
const out = process.argv[2]; const FPS = 30, DUR = 62.9;
// tempos da narração atual → tempos em que as animações de cinema.html foram marcadas
const NEW = [0,4.5,6.7,9.26,14.22,15.82,20.14,27.86,30.54,32.34,34.54,37.22,40.30,41.30,44.42,48.42,50.06,50.82,56.37,57.51,60.57,62.9];
const OLD = [0,4.66,6.9,9.46,14.46,15.98,20.3,27.98,30.98,32.72,35.08,37.6,40.88,42.0,45.1,49.82,51.52,52.32,57.7,59.0,62.32,64.6];
const warp = t => { for (let i = 0; i < NEW.length - 1; i++) if (t <= NEW[i + 1]) return OLD[i] + (t - NEW[i]) / (NEW[i + 1] - NEW[i]) * (OLD[i + 1] - OLD[i]); return OLD.at(-1); };
(async () => {
  fs.mkdirSync(out, { recursive: true });
  const b = await puppeteer.launch({ headless: true, executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', args: ['--allow-file-access-from-files'] });
  const pg = await b.newPage(); await pg.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
  await pg.goto('file:///' + path.resolve(__dirname, 'cinema.html').replace(/\\/g, '/'));
  const list = process.argv[3] ? process.argv[3].split(',').map(Number) : [...Array(Math.round(DUR * FPS)).keys()];
  for (const f of list) {
    await pg.evaluate(t => window.render(t), warp(f / FPS));
    await pg.screenshot({ path: `${out}/f${String(f).padStart(5, '0')}.jpg`, type: 'jpeg', quality: 92 });
  }
  await b.close();
})();
